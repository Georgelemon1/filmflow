#!/usr/bin/env node
/**
 * migrate-keys.mjs —— P1 地基迁移：给每个节点加**稳定 key**，依赖改按 key 记
 *
 * ══ 为什么 ════════════════════════════════════════════════════════════
 *
 * 现在节点的身份就是它的**编号**（1.2 / 1.3 / 2）。而 `.film/project.json` 里
 * `dependsOn: ["1.3"]` 指的就是编号。于是：
 *
 *   · 在 1.2 和 1.3 之间插一个节点 → 后面全部重编号 → 依赖悄悄换了人
 *   · 删掉 1.3 → 1.5 的 dependsOn 指向一个不存在的编号
 *
 * 用户要"画布上增删节点"，这条路必须先通：**key 一旦写进文件就永不改，
 * 编号降级成显示用**。
 *
 * ══ 做什么 ════════════════════════════════════════════════════════════
 *
 *   1. project.json：每个节点补 `key`（`k1-3` 这种），`dependsOn` 里的编号换成 key
 *   2. .film/sync.json：记录从"按编号存"改成"按 key 存"，里面依赖也换成 key
 *   3. 改动前备份到 .film/backups/keys-<时间戳>/
 *
 * 幂等：已经有 key 的节点不动；跑第二遍不会有任何变化。
 *
 * ══ 用法 ══════════════════════════════════════════════════════════════
 *
 *   node tools/migrate-keys.mjs                 # 迁移（默认带备份）
 *   node tools/migrate-keys.mjs --dry           # 只报告，不写
 *   node tools/migrate-keys.mjs --check         # 检查是否还有未迁移的（CI 用，有则 exit 1）
 *   node tools/migrate-keys.mjs --root E:\filmflow
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');
const CHECK = argv.includes('--check');
const i = argv.indexOf('--root');
const ROOT = resolve(i >= 0 && argv[i + 1] ? argv[i + 1] : 'E:\\filmflow');

/** 由编号派生 key：`1.3` → `k1-3`（和宿主里 deriveKey 保持一致）。 */
const deriveKey = (no) => {
  const s = String(no ?? '').trim();
  return s ? 'k' + s.replace(/[^\w\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '') : 'k';
};

/** 找出所有片子（含 .film/project.json 的目录）。 */
function films(root) {
  const out = [];
  let names = [];
  try { names = readdirSync(root); } catch { return out; }
  for (const name of names) {
    const dir = join(root, name);
    try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
    if (existsSync(join(dir, '.film', 'project.json'))) out.push(dir);
  }
  return out;
}

/**
 * 迁移一棵工序树：补 key，把 dependsOn 的编号换成 key。
 * @returns {changed, added, deps}
 */
function migrateTree(stages) {
  // 第一遍：补 key（先补齐，才能把依赖查过去）
  const byNo = new Map();
  const byKey = new Map();
  let added = 0;
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.key == null || String(n.key).trim() === '') {
      n.key = deriveKey(n.no);
      added++;
    }
    n.key = String(n.key);
    if (n.no != null) byNo.set(String(n.no), n);
    byKey.set(n.key, n);
    for (const c of n.children || []) walk(c);
  };
  for (const s of stages || []) walk(s);

  // 第二遍：依赖换成 key
  let deps = 0;
  const fix = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n.dependsOn)) {
      n.dependsOn = n.dependsOn.map((d) => {
        const s = String(d);
        if (byKey.has(s)) return s;                 // 已经是 key
        const t = byNo.get(s);                      // 老写法：编号
        if (t) { deps++; return t.key; }
        return s;                                   // 查不到就留着，让错别字显形
      });
    }
    for (const c of n.children || []) fix(c);
  };
  for (const s of stages || []) fix(s);

  return { added, deps };
}

/** 迁移 sync.json：键从编号换成 key，里面依赖也换成 key。 */
function migrateSync(sync, byNoKey) {
  const out = {};
  let n = 0;
  for (const [k, rec] of Object.entries(sync || {})) {
    const key = byNoKey.get(String(k)) || String(k);
    if (key !== String(k)) n++;
    const deps = {};
    for (const [d, h] of Object.entries((rec && rec.deps) || {})) {
      const dk = byNoKey.get(String(d)) || String(d);
      deps[dk] = h;
    }
    out[key] = { ...rec, deps };
  }
  return { sync: out, renamed: n };
}

let bad = 0;
const list = films(ROOT);
console.log('片子根：' + ROOT + '（找到 ' + list.length + ' 部）\n');

for (const dir of list) {
  const pj = join(dir, '.film', 'project.json');
  const sy = join(dir, '.film', 'sync.json');
  const raw = readFileSync(pj, 'utf8');
  let decl;
  try {
    decl = JSON.parse(raw);
  } catch (e) {
    console.log('✗ ' + dir + '：project.json 不是合法 JSON（' + e.message + '），跳过');
    bad++;
    continue;
  }

  const { added, deps } = migrateTree(decl.stages);

  // sync.json
  let syncChanged = 0;
  let syncObj = null;
  if (existsSync(sy)) {
    try {
      const old = JSON.parse(readFileSync(sy, 'utf8'));
      // 建 no → key 表（迁移后的树）
      const map = new Map();
      const walk = (n) => { if (n && n.no != null) map.set(String(n.no), String(n.key)); for (const c of (n && n.children) || []) walk(c); };
      for (const s of decl.stages || []) walk(s);
      const r = migrateSync(old, map);
      syncObj = r.sync;
      syncChanged = r.renamed;
    } catch (e) {
      console.log('  ! ' + dir + '：sync.json 读不了（' + e.message + '），只迁 project.json');
    }
  }

  const touched = added > 0 || deps > 0 || syncChanged > 0;
  if (!touched) {
    console.log('  ✓ ' + dir.split(/[\\/]/).pop() + '：已迁移，无需改动');
    continue;
  }
  if (CHECK) {
    console.log('  ✗ ' + dir.split(/[\\/]/).pop() + '：还有 ' + added + ' 个节点没 key、' + deps + ' 条依赖是编号写法');
    bad++;
    continue;
  }
  if (DRY) {
    console.log('  · ' + dir.split(/[\\/]/).pop() + '：将补 ' + added + ' 个 key，改 ' + deps + ' 条依赖，sync 改 ' + syncChanged + ' 条');
    continue;
  }

  // 备份
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const bak = join(dir, '.film', 'backups', 'keys-' + stamp);
  mkdirSync(bak, { recursive: true });
  copyFileSync(pj, join(bak, 'project.json'));
  if (existsSync(sy)) copyFileSync(sy, join(bak, 'sync.json'));

  writeFileSync(pj, JSON.stringify(decl, null, 2) + '\n', 'utf8');
  if (syncObj) writeFileSync(sy, JSON.stringify(syncObj, null, 2) + '\n', 'utf8');
  console.log('  ✓ ' + dir.split(/[\\/]/).pop() + '：补 ' + added + ' 个 key，改 ' + deps + ' 条依赖，sync 改 ' + syncChanged + ' 条（备份 → ' + bak + '）');
}

if (CHECK && bad) {
  console.log('\n有 ' + bad + ' 部片还没迁移');
  process.exit(1);
}
console.log('\n完成' + (DRY ? '（dry-run，没有写任何文件）' : ''));

/**
 * 迁移：把老项目里的音频节点模型统一到 Seed Audio 1.5（2026-12-02 用户定）
 *
 * 背景：
 *   音频节点以前默认 `seed-audio-1.0`（豆包语音《音频生成》），后来菜单只上架
 *   `seed-audio-1.5`（火山方舟）。老节点存的值不在目录里，画布下拉会显示
 *   「原值：seed-audio-1.0」，点生成还是走老线 —— 用户说的"接 1.5"就没落地。
 *
 * 做什么：
 *   扫描已发现项目的 `.film/project.json`，把 kind=media + media.type=audio 且
 *   model ∈ {seed-audio-1.0, seed-tts-3.0, 空} 的节点改成 seed-audio-1.5。
 *   改前写 `.film/project.json.bak-audio15`（每个项目一份，覆盖式）。
 *
 * 用法：
 *   node plugins/dsh-filmflow/tools/migrate-audio-model.mjs            # 预演（只打印）
 *   node plugins/dsh-filmflow/tools/migrate-audio-model.mjs --write    # 真改
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';

const WRITE = process.argv.includes('--write');
const TARGET = 'seed-audio-1.5';
const OLD = new Set(['seed-audio-1.0', 'seed-tts-3.0', 'seed-audio-1.5'.replace('1.5', '1.0'), '']);

/** 项目根：E:\filmflow 下每个一级目录，有 .film/project.json 就算一个片子。 */
const BASE = process.env.FILMFLOW_PROJECTS || 'E:\\filmflow';
const projects = [];
if (existsSync(BASE)) {
  for (const name of readdirSync(BASE)) {
    const decl = join(BASE, name, '.film', 'project.json');
    if (existsSync(decl)) projects.push({ name, decl });
  }
}
if (!projects.length) {
  console.log('没找到任何项目（' + BASE + '）');
  process.exit(0);
}

let touched = 0;
for (const p of projects) {
  let decl;
  try { decl = JSON.parse(readFileSync(p.decl, 'utf8')); } catch (e) {
    console.log('· ' + p.name + '：project.json 读不了，跳过（' + String(e && e.message || e) + '）');
    continue;
  }
  const hits = [];
  const walk = (list) => {
    for (const n of list || []) {
      if (!n) continue;
      const mt = String((n.media && n.media.type) || '');
      if (String(n.kind || '') === 'media' && mt === 'audio') {
        const cur = String((n.media && n.media.model) || '');
        if (OLD.has(cur)) hits.push({ n, cur });
      }
      walk(n.children);
    }
  };
  walk(decl.stages);
  if (!hits.length) continue;
  touched += hits.length;
  console.log('· ' + p.name + '：' + hits.length + ' 个音频节点');
  for (const h of hits) console.log('    ' + String(h.n.title || h.n.key) + '：' + (h.cur || '(空)') + ' → ' + TARGET);
  if (WRITE) {
    if (!existsSync(p.decl + '.bak-audio15')) copyFileSync(p.decl, p.decl + '.bak-audio15');
    for (const h of hits) h.n.media.model = TARGET;
    writeFileSync(p.decl, JSON.stringify(decl, null, 2) + '\n', 'utf8');
    console.log('    已写入（备份 .film/project.json.bak-audio15）');
  }
}
console.log(WRITE ? ('改了 ' + touched + ' 个节点') : ('预演：共 ' + touched + ' 个节点要改（加 --write 真改）'));

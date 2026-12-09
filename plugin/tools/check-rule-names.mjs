#!/usr/bin/env node
/*
 * check-rule-names.mjs —— 「规则共用，项目知识不共用」的自检
 *
 * 用户 2026-11-11 定的底线：
 *   「agent 共用不可变的规则及能力，但不共享也无法共享任何项目知识。」
 *
 * 违反它的典型形态，正是这次踩到的（测试5 的 agent 老是提「空白4」）：
 *   ① 分镜模板的规则里写着「（空白4 实测 31 行里 5 行就只写了一个字）」——
 *      一条对所有片通用的规矩，带上了**一部片的名字和它的数据**；
 *   ② 规则里的例子借的是某部片的角色/场景（「`A室｜唐老板，搓着手笑`」、
 *      「`{name:"唐老板"…},{name:"A室"…}`」）—— 等于把别人的角色表塞进所有片子的上下文。
 * 于是每部片的 agent 一睁眼就知道片库里还有别的片、还有别人的角色。
 *
 * 这个脚本扫两类东西：
 *   A. 共享层（templates / default-project / node-rules / index.js 的可见文案 / docs / guides / CONSTITUTION）
 *      —— 出现任何片名、任何一部片的私有素材名都算泄漏。
 *   B. 每部片的 .film/project.json —— 只扫 doctrine / note 两个字段（规则文本），
 *      且只许出现本片自己的片名和素材名；正文、提示词、风格串这些「内容」不算规则。
 *
 * 用法：
 *   node tools/check-rule-names.mjs
 *   node tools/check-rule-names.mjs --root "E:\filmflow"
 * 退出码：0 = 干净；1 = 有泄漏；2 = 片库路径不对。
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, basename, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(HERE, '..');

const argv = process.argv.slice(2);
const argOf = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const PROJECTS_ROOT = argOf('--root', 'E:\\filmflow');

/** 片名清单 = 片库里每个带 .film/project.json 的一级目录。 */
const names = (() => {
  if (!existsSync(PROJECTS_ROOT)) return [];
  return readdirSync(PROJECTS_ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .filter((n) => existsSync(join(PROJECTS_ROOT, n, '.film', 'project.json')));
})();
if (!names.length) {
  console.error('没发现任何项目（root=' + PROJECTS_ROOT + '）—— 先确认路径');
  process.exit(2);
}
names.sort((a, b) => b.length - a.length); // 长的先查，「测试5」不会被「测试」吃掉
/*
 * 片名如果本身就是素材代号（用户把片子命名成「图片1」），它跟提示词里的 `@图片1` 撞词，
 * 报出来全是假阳性 —— 这种名字跳过（2026-11-25 实测：60 处泄漏里 57 处是它）。
 */
const PLACEHOLDER_NAME = /^@?(图片|视频|音频|素材|图)\s*\d*$/;
const nameHits = names.filter((n) => !PLACEHOLDER_NAME.test(n));

/* 结构标签 / 声音文字轨 / 通用词：它们不是谁的私有素材 */
const STOP = new Set([
  '警察', '医生', '律师', '老师', '记者', '司机', '保安', '男人', '女人', '老人', '声音',
  '字幕', '音效', '台词', '旁白', '配乐', '音乐', '环境音', '画面', 'BGM', 'bgm',
]);
/*
 * 通用名词（2026-11-25 加）：元素库里本来就会收「光线 / 卧室 / 门口 / 设备」这种词，
 * 它们不是任何一部片的私有素材。不加这一层，检查器会把 docs 里的正常示例也报成泄漏
 * （实测 107 处里九成是这类），于是没人再看它的输出。
 * 只收「放在任何一部片里都成立」的名词；人名、机构名、专有物名不要往里放。
 */
const GENERIC = new Set([
  '光线', '光影', '画面里', '画面中', '设备', '卧室', '客厅', '走廊', '厨房', '卫生间', '浴室',
  '门口', '里间', '外间', '阳台', '楼梯', '电梯', '天台', '停车场', '街道', '巷子', '路口',
  '办公室', '会议室', '教室', '医院', '学校', '舞台', '店', '家',
  '床', '桌子', '椅子', '沙发', '书架', '柜子', '抽屉', '门', '门铃', '窗', '窗户', '镜子',
  '手机', '电脑', '电视', '屏幕', '灯', '台灯', '开关', '钥匙', '文件', '照片', '箱子', '背包',
  '包裹', '硬币', '杯子', '碗', '筷子', '笔', '纸', '信封', '磁带', '录音笔', '镜头', '地面', '墙上', '天花板',
]);
try {
  const tpl = JSON.parse(readFileSync(join(PLUGIN, 'templates.json'), 'utf8'));
  for (const t of tpl.templates || []) {
    if (t && t.title) STOP.add(String(t.title).trim()); // 单个角色 / 单个场景 / …
    if (t && t.id) STOP.add(String(t.id).trim());
  }
} catch { /* 没有模板就跳过这条豁免 */ }
/*
 * 2026-12-07 改名（单个角色 / 单个场景 / 单个道具 / 单套画风）：
 * 旧标题仍写在 node-rules 的 LEGACY_TITLES 里给老片兜底 —— 那是结构名，不是谁的私有素材，
 * 从同一份表里取出来豁免，免得检查器把它当成"别人的素材名"报警。
 */
try {
  const { LEGACY_TITLES } = await import(pathToFileURL(join(PLUGIN, 'host', 'node-rules.js')).href);
  for (const t of Object.keys(LEGACY_TITLES || {})) STOP.add(t);
} catch { /* 读不到就不豁免 */ }
/*
 * 2026-12-08：`人物·单人` 是改名前的结构名（模板已删、老片节点还叫这个），
 * migrate-module 的代码里还得拿它做一次"是不是占位标题"的比较 —— 同样不是私有素材。
 */
STOP.add('人物·单人');

/**
 * 素材名清单：从每部片的 refs.json（元素库）＋ project.json 里的主体节点标题现取。
 * 只查「只属于一两只手片子」的名字 —— 在 3 部以上都出现的，是行业通用词。
 */
const SUBJ = /^(character-module|scene-one|prop-one|look-one)$/;
const assetOwners = new Map();
const ownNames = new Map();
const ownBlobs = new Map();
for (const n of names) {
  const owned = new Set();
  const refsP = join(PROJECTS_ROOT, n, '.film', 'refs.json');
  /* ownedAssets = 会被当成「别人素材」查的名字；owned = 自己的一切（跳过用，范围更宽） */
  const ownedAssets = new Set();
  if (existsSync(refsP)) {
    try {
      const j = JSON.parse(readFileSync(refsP, 'utf8'));
      for (const el of j.elements || []) {
        const name = String((el && (el.base || el.name)) || '').trim();
        ownedAssets.add(name);
        owned.add(name);
      }
    } catch { /* 坏了就当没有 */ }
  }
  const declP = join(PROJECTS_ROOT, n, '.film', 'project.json');
  let ownBlob = '';
  if (existsSync(declP)) {
    try {
      const d = JSON.parse(readFileSync(declP, 'utf8'));
      const walk = (node) => {
        if (!node) return;
        if (SUBJ.test(String(node.template || '')) && node.title) {
          ownedAssets.add(String(node.title).trim());
          owned.add(String(node.title).trim());
        }
        /* 自己的节点标题也算自己的（≥3 字，免得「模型」「风格」这类通用标题把检查搞成噪音） */
        if (node.title && String(node.title).trim().length >= 3) owned.add(String(node.title).trim());
        for (const c of node.children || []) walk(c);
      };
      for (const s of d.stages || []) walk(s);
      /* 自己的结构里提过的名字（章节标题、产物路径）也算自己的 —— 别把「自己的章节名」当成别人的素材 */
      ownBlob = JSON.stringify(d);
    } catch { /* 坏了就当没有 */ }
  }
  ownBlobs.set(n, ownBlob);
  ownNames.set(n, owned);
  for (const name of ownedAssets) {
    if (!name || name.length < 2 || STOP.has(name)) continue;
    if (!assetOwners.has(name)) assetOwners.set(name, new Set());
    assetOwners.get(name).add(n);
  }
}
const assetNames = [...assetOwners.keys()]
  .filter((k) => assetOwners.get(k).size <= 2)
  /* 通用名词、素材代号不是「别人的私有素材」（2026-11-25：不加这层，检查器全是假阳性） */
  .filter((k) => !STOP.has(k) && !GENERIC.has(k) && !/^@?(图片|视频|音频|素材)\d*$/.test(k))
  .sort((a, b) => b.length - a.length);

/** 代码文件只查会被模型看见的文案：先去掉注释（注释里提某部片做例子没关系）。 */
const stripComments = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n');

const SHARED = ['templates.json', 'host/default-project.js', 'host/node-rules.js', 'index.js', 'CONSTITUTION.md'];

const walkDir = (dir, out) => {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkDir(p, out);
    else if (/\.(md|json|js|mjs)$/.test(e.name)) {
      /*
       * 2026-12-07：跳过**官方原文**（厂商文档/skill 的转储）。
       * 它们里面有 Lily、Leo 这类示例人名，会被误判成"规则里写了别人的片名/素材名"。
       * 判据不写死文件名：开头写着来源是厂商文档的，一律不扫。
       */
      let head = '';
      try { head = readFileSync(p, 'utf8').slice(0, 800); } catch { head = ''; }
      const vendored = /来源[：:][\s\S]{0,80}(docs\.volcengine\.com|arkdocs\.|www\.volcengine\.com)/.test(head);
      if (!vendored) out.push(p);
    }
  }
};

/* A. 共享层：整份文本扫 */
const sharedFiles = SHARED.map((f) => join(PLUGIN, f));
for (const sub of ['docs', 'guides']) {
  const buf = [];
  walkDir(join(PLUGIN, sub), buf);
  sharedFiles.push(...buf);
}

/* B. 每部片：只扫 doctrine / note */
const doctrineFiles = names.map((n) => ({ project: n, abs: join(PROJECTS_ROOT, n, '.film', 'project.json') }));

let leaks = 0;
const report = (label, name, text, i) => {
  leaks++;
  const a = Math.max(0, i - 60);
  const b = Math.min(text.length, i + name.length + 60);
  console.log('泄漏 ' + label + '\n   「' + name + '」 …' + text.slice(a, b).replace(/\s+/g, ' ') + '…');
};
const where = (abs) => abs.replace(PLUGIN, '<plugin>').replace(PROJECTS_ROOT, '<片库>');

for (const abs of sharedFiles) {
  if (!existsSync(abs) || statSync(abs).isDirectory()) continue;
  const raw = readFileSync(abs, 'utf8');
  const text = /\.(js|mjs|cjs)$/.test(abs) ? stripComments(raw) : raw;
  for (const n of nameHits) {
    let i = 0;
    while ((i = text.indexOf(n, i)) !== -1) {
      /* 两字片名（新片 / 测试）前后挨着汉字就别算 —— 会撞上「新片段」「表驱动测试」这种正常词 */
      if (n.length <= 2) {
        const prev = text[i - 1] || '';
        const next = text[i + n.length] || '';
        if (/[\u4e00-\u9fff]/.test(prev) || /[\u4e00-\u9fff]/.test(next)) { i += n.length; continue; }
      }
      report(where(abs), n, text, i);
      i += n.length;
    }
  }
  for (const n of assetNames) {
    /*
     * 结构名（当前模板标题、改名前的旧标题）不是谁的私有素材 ——
     * 2026-12-08：`人物·单人` 改名后仍要留在代码里给老片兜底，却被当成"别人的素材名"报了。
     */
    if (STOP.has(n)) continue;
    let i = 0;
    while ((i = text.indexOf(n, i)) !== -1) {
      /* 素材名也得看边界：「店里」这种会撞上「咖啡店里」「餐厅里」 —— 前后挨着汉字就不算 */
      const prev = text[i - 1] || '';
      const next = text[i + n.length] || '';
      if (/[\u4e00-\u9fff]/.test(prev) || /[\u4e00-\u9fff]/.test(next)) { i += n.length; continue; }
      report(where(abs), n + '（素材名）', text, i);
      i += n.length;
    }
  }
}

for (const { project, abs } of doctrineFiles) {
  if (!existsSync(abs)) continue;
  let decl;
  try { decl = JSON.parse(readFileSync(abs, 'utf8')); } catch { continue; }
  const owned = ownNames.get(project) || new Set();
  const visit = (node, path) => {
    if (!node || typeof node !== 'object') return;
    for (const k of ['doctrine', 'note']) {
      const s = node[k];
      if (typeof s !== 'string' || !s) continue;
      const label = where(abs) + ':' + path + '.' + k;
      for (const n of nameHits) {
        if (n === project) continue;
        /* 自己的片名里本来就含别人的片名（「就一次-判据全读」含「就一次-判据」）—— 不算串台 */
        if (project && String(project).includes(n)) continue;
        let i = 0;
        while ((i = s.indexOf(n, i)) !== -1) {
          /* 「测试」不该匹配到「测试2」；两字片名前后挨着汉字也跳过 */
          if (/[0-9１-９]/.test(s[i + n.length] || '') && !/[0-9１-９]$/.test(n)) { i += n.length; continue; }
          if (n.length <= 2) {
            const prev = s[i - 1] || '';
            const next = s[i + n.length] || '';
            if (/[\u4e00-\u9fff]/.test(prev) || /[\u4e00-\u9fff]/.test(next)) { i += n.length; continue; }
          }
          report(label, n, s, i);
          i += n.length;
        }
      }
      for (const n of assetNames) {
        if (owned.has(n)) continue;
        /* 自己的结构里本来就写着这个名字（章节标题 / 产物路径）—— 那是本片自己的东西 */
        if ((ownBlobs.get(project) || '').includes(n)) continue;
        let i = 0;
        while ((i = s.indexOf(n, i)) !== -1) {
          report(label, n + '（素材名）', s, i);
          i += n.length;
        }
      }
    }
    for (const c of node.children || []) visit(c, path + '/' + (c.key || c.title || '?'));
  };
  visit(decl, '');
  for (const s of decl.stages || []) visit(s, (s && (s.key || s.title)) || '?');
}

console.log(
  leaks === 0
    ? '\n✓ 0 命中：共享层里没有任何片名或别人的素材名；各片的规则只提自己。'
    : '\n✗ 共 ' + leaks + ' 处：规则里出现了片名 / 别人的素材名 → 换成中性占位（角色名、场景名），实证只写「实测」。',
);
process.exit(leaks === 0 ? 0 : 1);

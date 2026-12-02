#!/usr/bin/env node
/**
 * line-options.mjs —— 生成「导线风格」对比页（一个 HTML，5 个方案并排）
 *
 * 用户 2026-10-21：「导图的导线没法看，你多找几种方案我来选。」
 *
 * 做法：从**真实的工序数据**里取一小棵树（根 + 5 道工序 + 几个子层/条目），
 * 用同一份数据渲染 5 种连线，只改 CSS —— 这样选的是风格，不是内容。
 *
 * 输出：tools/line-options.html（用真浏览器打开看，或者跑 cdp-shot 截图）
 *
 * 用法：node tools/line-options.mjs [--port 3211] [--out line-options.html]
 */

import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const optOf = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const PORT = Number(optOf('--port', '3211'));
const OUT = resolve(HERE, optOf('--out', 'line-options.html'));

// ── 取一棵真实的子树 ──────────────────────────────────────────────────
let project = null;
try {
  const res = await fetch(`http://127.0.0.1:${PORT}/filmflow/state`);
  const state = await res.json();
  project = (state.projects || [])[0] || null;
} catch {
  /* 没起服务就用内置样例 */
}

/**
 * 把真实节点压成"显示用"的极简结构（只要 no/title/kind/children）。
 * 每道工序只留前 3 个子节点，子树只留两层 —— 对比页要看得清，不要真画全图。
 */
function slim(n, depth = 0) {
  const kids = [...(n.children || []), ...(n.content || [])];
  return {
    label: (n.no ? n.no + ' ' : '') + (n.title || ''),
    kind: n.kind || (kids.length ? 'stage' : 'leaf'),
    kids: depth >= 2 ? [] : kids.slice(0, depth === 0 ? 3 : 2).map((c) => slim(c, depth + 1)),
  };
}

const sample = project
  ? {
    label: project.title || '片子',
    kind: 'root',
    kids: (project.stages || []).map((s) => slim(s, 0)),
  }
  : {
    label: '新片 · 对白悬疑片',
    kind: 'root',
    kids: [
      {
        label: '1 设计故事', kind: 'stage',
        kids: [
          { label: '1.1 人物', kind: 'stage', kids: [{ label: '某角色', kind: 'leaf' }, { label: '某角色', kind: 'leaf' }] },
          { label: '1.2 世界观', kind: 'stage', kids: [{ label: '记忆校验是强制的', kind: 'leaf' }, { label: '与备份对不上会被标红', kind: 'leaf' }] },
          { label: '1.3 事实层', kind: 'stage', kids: [] },
        ],
      },
      { label: '2 写剧本', kind: 'stage', kids: [] },
      { label: '3 分镜脚本', kind: 'stage', kids: [] },
    ],
  };

// ── 5 种连线 ──────────────────────────────────────────────────────────
const OPTIONS = [
  {
    id: 'A',
    name: 'A · 直角折线（加粗加深）',
    note: '现在的问题是线太细太淡。改成直角肘 + 2px，主脊比分支深一档。',
    css: `
.opt-A .tree{display:flex;align-items:center;gap:18px}
.opt-A .kids{position:relative;display:flex;flex-direction:column;gap:12px;padding-left:34px}
.opt-A .kids::before{content:'';position:absolute;left:0;top:6px;bottom:6px;width:2px;background:#2f6d5e;border-radius:1px}
.opt-A .kids>.tree{position:relative}
.opt-A .kids>.tree::before{content:'';position:absolute;left:-34px;top:50%;width:34px;height:2px;background:#2f6d5e}
.opt-A .tree:has(>.kids)>.node::after{content:'';position:absolute;right:-18px;top:50%;width:18px;height:2px;background:#2f6d5e}
.opt-A .tree:has(>.kids)>.node{position:relative}
`,
  },
  {
    id: 'B',
    name: 'B · 大圆角曲线',
    note: '和 A 同一套结构，但肘部圆角放大到 16px、线 2px —— 分叉是柔和弧线，不是折角。',
    css: `
.opt-B .tree{display:flex;align-items:center;gap:20px}
.opt-B .kids{position:relative;display:flex;flex-direction:column;gap:14px;padding-left:34px}
.opt-B .kids::before{content:'';position:absolute;left:0;top:6px;bottom:6px;width:2px;background:#2f6d5e;border-radius:1px}
.opt-B .kids>.tree{position:relative}
.opt-B .kids>.tree::before{content:'';position:absolute;left:-34px;top:50%;width:34px;height:20px;
  box-sizing:border-box;border-left:2px solid #2f6d5e;border-bottom:2px solid #2f6d5e;
  border-bottom-left-radius:16px;transform:translateY(-100%)}
.opt-B .tree:has(>.kids)>.node{position:relative}
.opt-B .tree:has(>.kids)>.node::after{content:'';position:absolute;right:-20px;top:50%;width:20px;height:2px;background:#2f6d5e}
`,
  },
  {
    id: 'C',
    name: 'C · 主干 + 短枝（不用肘）',
    note: '一条贯穿竖脊，子节点只从中点伸出一小截横线。最干净，层级靠缩进看。',
    css: `
.opt-C .tree{display:flex;align-items:center;gap:20px}
.opt-C .kids{position:relative;display:flex;flex-direction:column;gap:10px;padding-left:26px}
.opt-C .kids::before{content:'';position:absolute;left:0;top:0;bottom:0;width:2px;background:#79a89b}
.opt-C .kids>.tree{position:relative}
.opt-C .kids>.tree::before{content:'';position:absolute;left:-26px;top:50%;width:16px;height:2px;background:#79a89b}
.opt-C .tree:has(>.kids)>.node{position:relative}
.opt-C .tree:has(>.kids)>.node::after{content:'';position:absolute;right:-20px;top:50%;width:20px;height:2px;background:#2f6d5e}
`,
  },
  {
    id: 'E',
    name: 'E · 不要连线（缩进 + 字号）',
    note: '干净到极致：靠缩进和字号/字重分层，根和工序加一条左侧竖色条标记范围。',
    css: `
.opt-E .tree{display:flex;align-items:center;gap:0}
.opt-E .kids{display:flex;flex-direction:column;gap:8px;padding-left:22px;margin-left:6px;
  border-left:1px solid rgba(47,109,94,.18)}
.opt-E .node{position:relative}
.opt-E .tree:has(>.kids)>.node{font-weight:700}
`,
  },
];

// ── 渲染 ──────────────────────────────────────────────────────────────
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/** 一棵树 → HTML。 */
function render(n) {
  const kids = n.kids || [];
  const cls = 'node ' + (n.kind || '');
  const text = `<div class="${cls}">${esc(n.label)}</div>`;
  if (!kids.length) return `<div class="tree">${text}</div>`;
  return `<div class="tree">${text}<div class="kids">${kids.map(render).join('')}</div></div>`;
}

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>片场 · 导线方案对比</title>
<style>
  body{margin:0;padding:24px 28px 40px;background:#fff;color:#0f1115;
    font:14px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
  h1{font-size:18px;margin:0 0 4px}
  .lead{font-size:12.5px;color:#61666b;margin:0 0 22px}
  .row{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px}
  .card{border:1px solid rgba(0,0,0,.14);border-radius:12px;padding:14px 16px;overflow:hidden}
  .card h2{font-size:13.5px;margin:0 0 3px}
  .card p.note{font-size:11.5px;color:#61666b;margin:0 0 12px;line-height:1.6}
  .canvas{overflow:auto;padding:6px 2px 2px}
  .tree{display:flex;align-items:center;gap:16px}
  .node{white-space:nowrap;padding:1px 3px;border-radius:5px}
  .node.root{font-size:15px;font-weight:700}
  .node.stage{font-size:13.5px;font-weight:600}
  .node.leaf{font-size:12.5px;color:#43454a}
  ${OPTIONS.map((o) => o.css).join('\n')}
</style></head><body>
<h1>导线方案对比</h1>
<p class="lead">同一棵真实的工序树，只换连线。选一个字母告诉我就行（也可以说"B 的线 + E 的间距"这种组合）。</p>
<div class="row">
${OPTIONS.slice(0, 4).map((o) => `
  <div class="card opt-${o.id}">
    <h2>${o.name}</h2>
    <p class="note">${o.note}</p>
    <div class="canvas">${render(sample)}</div>
  </div>`).join('')}
</div>
${OPTIONS.slice(4).map((o) => `
<div class="card opt-${o.id}">
  <h2>${o.name}</h2>
  <p class="note">${o.note}</p>
  <div class="canvas">${render(sample)}</div>
</div>`).join('')}
<p class="lead" style="margin-top:16px">
  另外还有一条方向性的备选：**竖向树**（根在上、工序横排）。那条我这版 CSS 没画对，
  想要的话我单独做一版给你看。
</p>
</body></html>`;

writeFileSync(OUT, html, 'utf8');
console.log('✓ 已生成 ' + OUT + '（' + OPTIONS.length + ' 个方案）');

#!/usr/bin/env node
/**
 * verify-edit.mjs —— `applyEdit` 的回归测试（防"每保存一次多一个标题"回来）
 *
 * ══ 为什么单为这个写测试 ══════════════════════════════════════════════
 *
 * 2026-10-20 抓到一个**静默数据损坏**：
 *
 *   节点 1.3 的正文 = 整个文件（含第一行 `# 事实层`）。
 *   `whole` 模式又把文件原有标题拼回去 ⇒ 落盘成两行标题。
 *   每保存一次多一行；agent 读到之后反复提"删掉重复标题"的提案，
 *   用户点了确认，**又被加回来** —— 永远修不好，而且没人报错 ✗
 *
 *   已经写脏了 7 个文件（用 tools/fix-dup-headings.mjs 收回来的）。
 *
 * ⇒ 这种"不报错、但每次都悄悄改坏一点"的 bug，必须用测试钉住：
 *   同一个文件、同样的正文，保存一次和保存十次，结果必须**一模一样**。
 *
 * 用法：node tools/verify-edit.mjs
 */

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyEdit } from '../index.js';

const pass = [];
const fail = [];
const ok = (name, cond, extra) => (cond ? pass : fail).push(name + (cond ? '' : '  ← ' + extra));

/** 数一下某个标题行出现了几次。 */
const countHead = (text, head) => text.split(/\r?\n/).filter((l) => l.trim() === head).length;

const root = mkdtempSync(join(tmpdir(), 'ff-edit-'));
try {
  mkdirSync(join(root, '.film'), { recursive: true });
  writeFileSync(join(root, '.film', 'project.json'), JSON.stringify({
    title: '测试片',
    stages: [{ no: '1', title: '设定', md: ['设定/事实层.md'] }],
  }, null, 2));

  const abs = join(root, '设定', '事实层.md');
  mkdirSync(join(root, '设定'), { recursive: true });
  const withHead = '# 事实层\n\n某角色做过十二年校准师。\n';

  // ── ① whole 模式：正文自带标题 → 不该再加一个 ──────────────────────
  writeFileSync(abs, withHead, 'utf8');
  applyEdit(root, { src: '设定/事实层.md', whole: true, title: '事实层', via: 'md', text: withHead });
  let got = readFileSync(abs, 'utf8');
  ok('whole：正文自带标题时只剩 1 个标题', countHead(got, '# 事实层') === 1, '实际 ' + countHead(got, '# 事实层') + ' 个');

  // ── ② 幂等：连存 5 次，标题数不变 ────────────────────────────────
  for (let i = 0; i < 5; i++) {
    applyEdit(root, { src: '设定/事实层.md', whole: true, title: '事实层', via: 'md', text: readFileSync(abs, 'utf8') });
  }
  got = readFileSync(abs, 'utf8');
  ok('whole：连存 5 次仍然只有 1 个标题', countHead(got, '# 事实层') === 1, '实际 ' + countHead(got, '# 事实层') + ' 个');

  // ── ③ whole 模式：正文不带标题 → 补回原有标题（这条行为要保住）────
  writeFileSync(abs, withHead, 'utf8');
  applyEdit(root, { src: '设定/事实层.md', whole: true, title: '事实层', via: 'md', text: '某角色做过十二年校准师。\n' });
  got = readFileSync(abs, 'utf8');
  ok('whole：正文不带标题时补回 1 个标题', countHead(got, '# 事实层') === 1, '实际 ' + countHead(got, '# 事实层') + ' 个');
  ok('whole：正文内容没丢', got.includes('十二年校准师'), got.slice(0, 80));

  // ── ④ section 模式（有行号、只换这一节）──────────────────────────
  const multi = '# 事实层\n\n第一段。\n\n## 小节\n\n小节内容。\n';
  writeFileSync(abs, multi, 'utf8');
  applyEdit(root, { src: '设定/事实层.md', line: 1, title: '事实层', via: 'md', text: '# 事实层\n\n第二段。\n' });
  got = readFileSync(abs, 'utf8');
  ok('section：正文自带标题时不重复', countHead(got, '# 事实层') === 1, '实际 ' + countHead(got, '# 事实层') + ' 个');
  ok('section：新正文写进去了', got.includes('第二段'), got.replace(/\n/g, '|'));
  ok('section：后面的小节还在', got.includes('## 小节') && got.includes('小节内容'), got.replace(/\n/g, '|'));
  ok('section：旧正文被替换掉了', !got.includes('第一段'), got.replace(/\n/g, '|'));

  // ── ⑤ 文件不存在时创建：正文自带标题 → 不要写成两个 ──────────────
  const abs2 = join(root, '设定', '新建.md');
  applyEdit(root, { src: '设定/新建.md', via: 'md', title: '新建', text: '# 新建\n\n内容。\n' });
  got = readFileSync(abs2, 'utf8');
  ok('created：新建时只用正文自带的标题', countHead(got, '# 新建') === 1, '实际 ' + countHead(got, '# 新建') + ' 个');

  // ── ⑥ 结构化写回：正文以 `## 条目` 开头时，文件的 `# 大标题` 必须留着 ──
  //
  // 这条抓过一次"修过头"：一开始我见到标题就跳过，结果 list/table 形态写回时
  // （渲染出来以 `## 某角色` 开头）把文件的 `# 人物` 大标题吞掉了 ✗
  // 正确规则是"**同一个标题**才跳过"。
  const abs3 = join(root, '设定', '人物表.md');
  writeFileSync(abs3, '# 人物\n\n## 某角色\n\n旧内容\n', 'utf8');
  applyEdit(root, { src: '设定/人物表.md', whole: true, title: '人物表', via: 'md', text: '## 某角色\n\n新内容\n' });
  got = readFileSync(abs3, 'utf8');
  ok('whole：以 ## 开头的结构化正文保留 # 大标题', got.trimStart().startsWith('# 人物'), got.slice(0, 40).replace(/\n/g, '|'));
  ok('whole：结构化正文本身写进去了', got.includes('## 某角色') && got.includes('新内容'), got.slice(0, 60).replace(/\n/g, '|'));
} finally {
  try { rmSync(root, { recursive: true, force: true }); } catch { /* 忽略 */ }
}

for (const name of pass) console.log('✓ ' + name);
for (const name of fail) console.log('✗ ' + name);
console.log(fail.length ? ('\n' + fail.length + ' 条失败 / 共 ' + (pass.length + fail.length)) : ('\n全部通过（' + pass.length + ' 条）'));
process.exit(fail.length ? 1 : 0);

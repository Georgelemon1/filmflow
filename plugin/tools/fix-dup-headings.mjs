#!/usr/bin/env node
/**
 * fix-dup-headings.mjs —— 收拾 `applyEdit` 那个 bug 留下的重复标题
 *
 * ══ 症状 ══════════════════════════════════════════════════════════════
 *
 * 文件开头连着两行一模一样的标题：
 *
 *     # 事实层
 *
 *     # 事实层
 *
 *     周衍在记忆校验所做了十二年…
 *
 * ══ 根因 ══════════════════════════════════════════════════════════════
 *
 * 片场里节点 1.3 的「正文」就是**整个文件的内容**（含第一行标题）。
 * 而 `applyEdit` 的 `whole` / `section` 两条路都会**自己再补一个标题行** ——
 * 于是每保存一次就多一行。详见 `index.js` 里 `startsWithHeading()` 的注释。
 *
 * 代码已经修好（正文自带标题时不再补）。这个脚本负责**修数据**：
 * 把已经写脏的文件收回来。
 *
 * ══ 做什么 ════════════════════════════════════════════════════════════
 *
 * 只在**文件开头**处理：把「同一个标题连续出现」压成一个。
 * 正文中间哪怕有两行一样的标题也**不动** —— 那可能是作者真的写了两节同名内容，
 * 不该由脚本替他决定。
 *
 * 每个被改动的文件先存一份 `<文件名>.bak-duphead-<时间>`。
 *
 * 用法：
 *   node tools/fix-dup-headings.mjs [项目目录...] [--dry]
 *   不给目录 ⇒ 用 FILMFLOW_ROOTS（默认 E:\filmflow）下发现的所有片
 */

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, copyFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';

const argv = process.argv.slice(2);
const dry = argv.includes('--dry');
const dirs = argv.filter((a) => !a.startsWith('--'));

/** 默认根目录：跟插件一样的取法。 */
const ROOTS = String(process.env.FILMFLOW_ROOTS || 'E:\\filmflow')
  .split(';')
  .map((x) => x.trim())
  .filter(Boolean);

/**
 * 列出一个片子里所有 markdown 文件（跳过 .film 和 node_modules）。
 * @param dir 项目根
 * @returns 绝对路径数组
 */
function listMd(dir) {
  const out = [];
  const walk = (d) => {
    let names = [];
    try { names = readdirSync(d); } catch { return; }
    for (const name of names) {
      if (name === '.film' || name === 'node_modules' || name.startsWith('.git')) continue;
      const p = join(d, name);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else if (/\.(md|txt)$/i.test(name) && !/\.bak/i.test(name)) out.push(p);
    }
  };
  walk(dir);
  return out;
}

/**
 * 把开头的连续重复标题压成一个，并收掉标题后多余的空行。
 * @param text 原文件内容
 * @returns { text: string, removed: number, squeezed: boolean, title: string|null }
 */
function collapseHead(text) {
  let out = text;
  let removed = 0;
  let title = null;
  // 最多循环 8 次 —— 防呆；正常最多两三行
  for (let i = 0; i < 8; i++) {
    const m = /^\s*(#{1,6}[ \t]+([^\n]+))\n(?:[ \t]*\n)*\1\n/.exec(out);
    if (!m) break;
    title = m[2].trim();
    out = out.replace(m[0], m[1] + '\n\n');
    removed++;
  }
  /*
   * 收尾：标题后面连着 3 个以上换行（压缩之后常见的残留）收到两个 ——
   * 也就是「一行标题 + 一个空行」，跟项目里其他文件一致。
   */
  let squeezed = false;
  const sq = out.replace(/^(#{1,6}[ \t]+[^\n]+)\n{3,}/, (all, head) => {
    squeezed = true;
    return head + '\n\n';
  });
  if (squeezed) out = sq;
  if (title === null) {
    const m = /^\s*#{1,6}[ \t]+([^\n]+)/.exec(out);
    if (m) title = m[1].trim();
  }
  return { text: out, removed, squeezed, title };
}

const targets = [];
if (dirs.length) {
  for (const d of dirs) targets.push(resolve(d));
} else {
  for (const r of ROOTS) {
    if (!existsSync(r)) continue;
    // 根本身就是一部片（有 .film/project.json）？那就是它；否则按子目录找
    if (existsSync(join(r, '.film', 'project.json'))) { targets.push(r); continue; }
    let names = [];
    try { names = readdirSync(r); } catch { continue; }
    for (const name of names) {
      const p = join(r, name);
      if (existsSync(join(p, '.film', 'project.json'))) targets.push(p);
    }
  }
}

if (!targets.length) {
  console.error('没找到任何片子（找的是带 .film/project.json 的目录）');
  process.exit(1);
}

let touched = 0;
for (const dir of targets) {
  const files = listMd(dir);
  for (const f of files) {
    let raw;
    try { raw = readFileSync(f, 'utf8'); } catch { continue; }
    const { text, removed, squeezed, title } = collapseHead(raw);
    if (!removed && !squeezed) continue;
    touched++;
    const rel = f.slice(dir.length + 1);
    const what = [
      removed ? '删掉 ' + removed + ' 个重复标题「' + title + '」' : '',
      squeezed ? '收掉标题后多余的空行' : '',
    ].filter(Boolean).join('；');
    console.log((dry ? '[dry] ' : '[fix] ') + dir.split(/[\\/]/).pop() + '/' + rel + '  ← ' + what);
    if (dry) continue;
    const bak = f + '.bak-duphead-' + Date.now().toString(36);
    copyFileSync(f, bak);
    writeFileSync(f, text, 'utf8');
  }
}

console.log(dry ? ('共 ' + touched + ' 个文件需要修（dry run，没动）') : ('共修好 ' + touched + ' 个文件'));

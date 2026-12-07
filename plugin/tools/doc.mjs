#!/usr/bin/env node
/**
 * doc.mjs —— 两个会话共用同一份文档时的**安全写**工具（2026-12-02）
 *
 * ══ 为什么要有它 ══════════════════════════════════════════════════
 *
 * 用户现在让**两条会话**（片厂设计程序 5 和 6，后者是前者的 fork）都能改片厂、
 * 都能读写同一份 `项目导读.md`。两条线各写各的，谁也不通知谁，于是：
 *
 *   · 整份覆盖 = 后写的把先写的**全部抹掉**（不是"改"，是"回到我上次读到的样子"）；
 *   · 追加 = 天然不冲突（两边都在文件末尾加，最多顺序不同）；
 *   · 定点替换 = 只要目标串唯一，两边改不同段落就不会互相吞。
 *
 * 所以规矩做成工具，不靠自觉：
 *   · 改已有段落 → `patch`（唯一字面替换，带锁 + 冲突检测）
 *   · 加新内容   → `append`（只往末尾加，永不覆盖别人的东西）
 *   · 看一下现状 → `state`
 *
 * 锁：`<file>.lock`（`wx` 独占创建，120 秒算过期，超时可接管）。
 * 写盘：先写 `<file>.tmp-<pid>` 再 `renameSync` —— 同卷 rename 是原子的，
 *       不会出现"写了一半的文件"。
 *
 * 用法：
 *   node tools/doc.mjs state  <file>
 *   node tools/doc.mjs append <file> "<小标题>"  [--by=5]   ← 正文从 stdin 读
 *   node tools/doc.mjs patch  <file> <oldFile> <newFile>    ← old 必须在文件里唯一
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const [, , cmd, fileArg, ...rest] = process.argv;
const file = fileArg ? path.resolve(fileArg) : '';
const by = (process.argv.find((a) => a.startsWith('--by=')) || '--by=?').slice(5);

function die(msg, code = 1) {
  /* ⚠ 走人之前**必须把手里的锁还回去** —— 第一版忘了这条，
     一次失败的 patch 就把锁留在盘上，对面会话要等 120 秒才能接管。 */
  try {
    const lockPath = file + '.lock';
    const j = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (Number(j.pid) === process.pid) fs.unlinkSync(lockPath);
  } catch { /* 没锁就算了 */ }
  console.error(msg);
  process.exit(code);
}
if (!cmd || !file) die('用法：node tools/doc.mjs <state|append|patch> <file> …');
if (!fs.existsSync(file)) die('没有这个文件：' + file);

const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
};

/* ── 锁 ─────────────────────────────────────────────────────────── */
const LOCK = file + '.lock';
const STALE_MS = 120_000;

function acquire() {
  for (let i = 0; i < 50; i++) {
    try {
      fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, by, at: Date.now() }), { flag: 'wx' });
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const j = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
        if (Date.now() - Number(j.at || 0) > STALE_MS) {
          console.error('· 锁过期了（' + Math.round((Date.now() - j.at) / 1000) + 's，写入者会话' + j.by + '），接管');
          fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, by, at: Date.now() }));
          return;
        }
      } catch { /* 锁文件坏了一半：当作过期 */ fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, by, at: Date.now() })); return; }
      const start = Date.now();
      while (Date.now() - start < 100) { /* 忙等 100ms */ }
    }
  }
  die('拿不到锁（另一个会话正在写：' + LOCK + '）',' 2');
}
function release() { try { fs.unlinkSync(LOCK); } catch { /* 已没 */ } }

/* ── 原子写 ─────────────────────────────────────────────────────── */
function writeAtomic(text) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

/* ── 状态标记：文件里有一行 `<!-- doc-state … -->`，谁写谁更新 ────── */
const MARK_RE = /^<!-- doc-state:.*-->$/m;
function bumpMarker(text) {
  const marker = '<!-- doc-state: at=' + stamp() + ' by=会话' + by + ' bytes=' + Buffer.byteLength(text, 'utf8') + ' -->';
  if (MARK_RE.test(text)) return text.replace(MARK_RE, marker);
  /* 没有就插在第一个标题后面 */
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.startsWith('# '));
  lines.splice(i >= 0 ? i + 1 : 0, 0, marker);
  return lines.join('\n');
}

/* ── 读 stdin（整段）────────────────────────────────────────────── */
async function readStdin() {
  const chunks = [];
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) chunks.push(line);
  return chunks.join('\n');
}

/* ── 命令 ───────────────────────────────────────────────────────── */
if (cmd === 'state') {
  const st = fs.statSync(file);
  const text = fs.readFileSync(file, 'utf8');
  const m = text.match(MARK_RE);
  console.log('文件：' + file);
  console.log('大小：' + st.size + ' 字节');
  console.log('改动：' + st.mtime.toLocaleString('zh-CN'));
  console.log('标记：' + (m ? m[0] : '（没有 doc-state 标记 —— 说明有人在用旧办法整份覆盖）'));
  process.exit(0);
}

if (cmd === 'append') {
  const title = String(rest.filter((a) => !a.startsWith('--by='))[0] || '').trim() || '（无标题）';
  const body = (await readStdin()).replace(/\s+$/, '');
  if (!body) die('append 的正文是空的（要从 stdin 喂）');
  acquire();
  try {
    let text = fs.readFileSync(file, 'utf8');
    const entry = '\n### ' + stamp() + ' · 会话' + by + ' · ' + title + '\n\n' + body + '\n';
    /*
     * 只在**没有** §14 时补一次小标题（原来查的是 `## 13. 变更记录`，永远不命中，
     * 于是每次 append 都多贴一行「## 14. 变更记录」——2026-12-07 实测贴了 17 行）。
     */
    if (!/^## 14\.\s*变更记录/m.test(text)) {
      text = text.replace(/\s*$/, '') + '\n\n---\n\n## 14. 变更记录（两个会话共用，只许 append）\n';
    }
    text = text.replace(/\s*$/, '') + '\n' + entry.replace(/^\n/, '\n');
    writeAtomic(bumpMarker(text));
    console.log('✓ 已追加「' + title + '」（' + body.length + ' 字）到 ' + path.basename(file));
  } finally { release(); }
  process.exit(0);
}

if (cmd === 'patch') {
  const [oldFile, newFile] = rest.filter((a) => !a.startsWith('--by='));
  if (!oldFile || !newFile) die('用法：patch <file> <oldFile> <newFile>');
  const oldStr = fs.readFileSync(path.resolve(oldFile), 'utf8').replace(/^\uFEFF/, '');
  const newStr = fs.readFileSync(path.resolve(newFile), 'utf8').replace(/^\uFEFF/, '');
  if (!oldStr) die('old 是空文件');
  acquire();
  try {
    const text = fs.readFileSync(file, 'utf8');
    const n = text.split(oldStr).length - 1;
    if (n !== 1) die('✗ 目标串在文件里出现 ' + n + ' 次（必须唯一）—— 有人改过这段，先重新读文件', 3);
    writeAtomic(bumpMarker(text.replace(oldStr, newStr)));
    console.log('✓ 已替换（' + oldStr.length + ' → ' + newStr.length + ' 字）');
  } finally { release(); }
  process.exit(0);
}

die('不认识的命令：' + cmd);

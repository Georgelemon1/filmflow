/**
 * read-session.mjs —— 把某份会话的 zstd 事件日志解开，按顺序输出真实对话。
 *
 * ⚠️ 关键：这份日志是**多个 zstd 帧拼接**的（实测 133 帧，每追加一批压一帧）。
 *    · 一次性 `zstdDecompress(整份)` 只解第一帧 ⇒ 只能拿到 1 条事件 ✗
 *    · 流式解码器同样只解第一帧 ✗
 *   ⇒ 所以按 magic（28 B5 2F FD）找帧起点，**逐帧解**，再按 seq 排序 ✓
 *
 * 用法：node read-session.mjs <sessionDir> [all|user|assistant|system|tools|summary]
 */
import { readFileSync } from 'node:fs';
import { zstdDecompress } from 'node:zlib';
import { join } from 'node:path';
import { promisify } from 'node:util';

const unzstd = promisify(zstdDecompress);
const dir = process.argv[2];
const mode = process.argv[3] || 'all';
if (!dir) { console.log('用法: node read-session.mjs <sessionDir> [all|user|assistant|system|tools|summary]'); process.exit(1); }

const buf = readFileSync(join(dir, 'session.v4.jsonl.zstd'));
const MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

/* 找所有可能的帧起点 */
const starts = [];
for (let i = 0; i <= buf.length - 4; i++) {
  if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) starts.push(i);
}

/* 逐帧解，只要解出来是合法 JSON 就收 */
const rows = [];
const seen = new Set();
for (const off of starts) {
  let out;
  try { out = await unzstd(buf.subarray(off)); } catch { continue; }
  const txt = out.toString('utf8');
  for (const ln of txt.split('\n')) {
    const s = ln.trim();
    if (!s.startsWith('{')) continue;
    let obj;
    try { obj = JSON.parse(s); } catch { continue; }
    const key = obj.seq != null ? obj.seq + '|' + obj.type : s.slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(obj);
  }
}
rows.sort((a, b) => (a.seq || 0) - (b.seq || 0));

console.log('帧起点 ' + starts.length + ' 个　去重后事件 ' + rows.length + ' 条');
const types = {};
for (const r of rows) types[r.type] = (types[r.type] || 0) + 1;
console.log('类型分布: ' + JSON.stringify(types));
console.log('');

const textOf = (blocks) =>
  (Array.isArray(blocks) ? blocks : [])
    .map((b) => (b && typeof b.text === 'string' ? b.text : b && b.content && typeof b.content === 'string' ? b.content : ''))
    .join('\n');

for (const r of rows) {
  const d = r.data || {};
  const seq = String(r.seq != null ? r.seq : '?').padStart(4);

  if (r.type === 'request/header') {
    if (mode === 'all' || mode === 'tools') {
      const tools = (d.header && d.header.tools) || [];
      const names = tools.map((x) => x && (x.name || (x.function && x.function.name))).filter(Boolean);
      console.log('[' + seq + '] ★ 工具(' + names.length + '): ' + names.join(', '));
    }
    continue;
  }
  if (r.type === 'system/message') {
    if (mode === 'all' || mode === 'system') {
      const t = textOf(d.content) || String(d.text || '');
      console.log('[' + seq + '] ═══ 系统提示词（' + t.length + ' 字符）═══');
      console.log(t);
      console.log('═══ 系统提示词结束 ═══');
    }
    continue;
  }
  if (r.type === 'user/message' || r.type === 'assistant/message') {
    const role = r.type === 'user/message' ? 'user' : 'assistant';
    if (mode !== 'all' && mode !== role) continue;
    const blocks = (d.message && d.message.content) || d.content || [];
    const t = textOf(blocks).replace(/\n/g, ' ⏎ ');
    const tools = (Array.isArray(blocks) ? blocks : [])
      .filter((b) => b && /tool/i.test(String(b.type || '')))
      .map((b) => (b.name || (b.function && b.function.name) || '?') + (b.input ? '(' + JSON.stringify(b.input).slice(0, 120) + ')' : ''));
    console.log('[' + seq + '] ' + role.toUpperCase() + ' (' + t.length + ')：' + t.slice(0, 800));
    if (tools.length) tools.forEach((x) => console.log('        ↳ 调工具: ' + x));
    continue;
  }
  if (mode === 'summary') console.log('[' + seq + '] ' + r.type);
}

/**
 * table-merge.mjs —— 表格节点的「列级写入」（2026-11-26）
 *
 * 为什么：第④步「画面加浓」本来规定只改「画面内容」，模型却整份重写，把
 * 四行台词清空了（实测）。提示词管不住这个，得让程序只接受指定的列 ——
 * 其余列一律从**旧文件**按镜号搬回来，模型根本没机会改。
 *
 * 约定：
 *   · 新表里的镜号集合必须和旧表**完全一致**（列级更新不能增删行）；
 *   · 允许改的列按表头 label 或 shape 的 key 指定；
 *   · 表头之外的内容（文件开头的 `# 分镜脚本` 之类）保留旧文件的。
 */

/** 把 markdown 拆成「表前 / 表 / 表后」 */
function splitBlock(text) {
  const lines = String(text || '').split(/\r?\n/);
  let s = -1;
  let e = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\|/.test(lines[i])) { if (s < 0) s = i; e = i; }
    else if (s >= 0 && lines[i].trim() !== '') break;
  }
  if (s < 0) return null;
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((x) => x.trim());
  const isSep = (l) => /^\s*\|?[\s:|-]+\|?\s*$/.test(l) && /-/.test(l);
  const head = cells(lines[s]);
  const sepIdx = s + 1;
  const sep = isSep(lines[sepIdx]) ? lines[sepIdx] : '|' + head.map(() => '---').join('|') + '|';
  const rows = [];
  for (let i = sepIdx + 1; i <= e; i++) {
    if (isSep(lines[i])) continue;
    const c = cells(lines[i]);
    if (c.every((x) => x === '')) continue;
    rows.push(c);
  }
  return { before: lines.slice(0, s), head, sep, rows, after: lines.slice(e + 1) };
}

/**
 * 列级合并。
 * @param {string} prevText - 旧文件全文
 * @param {string} nextText - 这次提交的表
 * @param {string[]} allowed - 允许改的列（表头 label 或 shape key）
 * @param {Array<{key:string,label:string}>} columns - shape 的列声明
 * @returns {{ok:true,text:string,note:string}|{ok:false,error:string}}
 */
export function mergeColumns(prevText, nextText, allowed, columns) {
  const prev = splitBlock(prevText);
  const next = splitBlock(nextText);
  if (!prev) return { ok: false, error: '这个节点现在还不是表格（没有可合并的列）—— 第一次写表请整份交' };
  if (!next) return { ok: false, error: '这次提交里没有能识别的表格' };
  if (prev.head.length !== next.head.length) {
    return { ok: false, error: '列数对不上：原来 ' + prev.head.length + ' 列，这次 ' + next.head.length + ' 列' };
  }
  for (let i = 0; i < prev.head.length; i++) {
    if (prev.head[i] !== next.head[i]) {
      return { ok: false, error: '表头对不上：第 ' + (i + 1) + ' 列原来叫「' + prev.head[i] + '」，这次叫「' + next.head[i] + '」' };
    }
  }

  const cols = (Array.isArray(columns) ? columns : []).map((c) => ({
    key: String(c.key || ''), label: String(c.label || c.key || ''),
  }));
  const labelOf = (x) => {
    const hit = cols.find((c) => c.key === x || c.label === x);
    return hit ? hit.label : x;
  };
  const allow = new Set((Array.isArray(allowed) ? allowed : [allowed]).map((x) => labelOf(String(x))));
  for (const a of allow) {
    if (!prev.head.includes(a)) return { ok: false, error: '没有「' + a + '」这一列：' + prev.head.join(' / ') };
  }

  const noIdx = Math.max(0, prev.head.findIndex((h) => /镜号|编号/.test(h)));
  const keyOf = (row) => String(row[noIdx] || '').trim();
  const prevRows = new Map(prev.rows.map((r) => [keyOf(r), r]));
  const seen = new Set();
  const out = [];
  for (const r of next.rows) {
    const k = keyOf(r);
    if (!k) return { ok: false, error: '有一行没有镜号' };
    const old = prevRows.get(k);
    if (!old) return { ok: false, error: '镜号 ' + k + ' 原来没有 —— 列级写入只能改、不能加行' };
    seen.add(k);
    out.push(prev.head.map((h, i) => (allow.has(h) ? String(r[i] ?? '') : String(old[i] ?? ''))));
  }
  const lost = [...prevRows.keys()].filter((k) => !seen.has(k));
  if (lost.length) return { ok: false, error: '这些镜号没出现在这次的提交里：' + lost.slice(0, 10).join('、') + ' —— 列级写入不能删行' };

  const changed = {};
  for (const r of out) {
    const old = prevRows.get(keyOf(r));
    prev.head.forEach((h, i) => { if (allow.has(h) && String(old[i] ?? '') !== String(r[i] ?? '')) changed[h] = (changed[h] || 0) + 1; });
  }

  const body = out.map((r) => '| ' + r.join(' | ') + ' |');
  const lines = [...prev.before, '| ' + prev.head.join(' | ') + ' |', '| ' + prev.head.map(() => '---').join(' | ') + ' |', ...body, ...prev.after];
  const note = '列级写入：只接受 ' + [...allow].join(' / ') + ' 这 ' + allow.size + ' 列（其余列按旧值保留）'
    + '；改动 ' + (Object.keys(changed).length ? Object.entries(changed).map(([k, v]) => k + ' ' + v + ' 行').join('、') : '0 行');
  return { ok: true, text: lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') + '\n', note };
}

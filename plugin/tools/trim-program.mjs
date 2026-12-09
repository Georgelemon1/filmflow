/**
 * trim-program.mjs —— 删掉程序侧的冗余文件（不碰任何项目数据）
 *
 * 只动「没有任何东西引用」的文件：
 *   · impl.mjs（和 index.js 同源旧版，0 引用）
 *   · index.js.bak-*、templates.json.bak-*（手工备份）
 *   · entry-v4…v70（只有 entry-v71 被 runtime.patch.yml 引用）
 *   · 三份部署副本里的说明 md（运行时不读；工作区里那份保留）
 *
 * 做法：先挪到工作区 `_trash/` 下（可回滚），确认没问题再手工清。
 */
import fs from 'node:fs';
import path from 'node:path';

const WS = 'E:\\deepseek harness workspace1';
const PLUG = path.join(WS, 'plugins', 'dsh-filmflow');
const TRASH = path.join(WS, '_trash', '2026-11-27-program-trim');
const LOCALAPPDATA = process.env.LOCALAPPDATA;
const COPIES = [
  path.join(PLUG, 'standalone', 'plugin'),
  path.join(LOCALAPPDATA, 'Programs', 'FilmFlow', 'resources', 'standalone', 'plugin'),
  'E:\\ff-portable-dist2\\win-unpacked\\resources\\standalone\\plugin',
];

const moved = [];
const move = (abs, tag) => {
  if (!fs.existsSync(abs)) return;
  const st = fs.statSync(abs);
  if (st.isDirectory()) return;
  const rel = abs.replace(/[:\\]/g, '_');
  const dst = path.join(TRASH, tag, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try { fs.renameSync(abs, dst); } catch (e) { if (e.code !== 'EXDEV') throw e; fs.copyFileSync(abs, dst); fs.unlinkSync(abs); }
  moved.push({ from: abs, size: st.size, tag });
};

/* ① 插件根：同源旧版与备份 */
move(path.join(PLUG, 'impl.mjs'), 'root');
for (const f of fs.readdirSync(PLUG)) {
  if (/^index\.js\.bak/.test(f) || /^templates\.json\.bak/.test(f)) move(path.join(PLUG, f), 'root');
}

/* ② entry-v*：只留 v71 */
for (const dir of [PLUG, ...COPIES]) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) {
    if (/^entry-v\d+\.mjs$/.test(f) && f !== 'entry-v71.mjs') move(path.join(dir, f), 'entries');
  }
}

/* ③ 部署副本里的说明 md（工作区那份不动） */
const DOC_KEEP = new Set(['CONSTITUTION.md', 'CONSTITUTION-NOTES.md']);
for (const dir of COPIES) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.md')) continue;
    if (DOC_KEEP.has(f)) continue;
    move(path.join(dir, f), 'deploy-docs');
  }
}

const total = moved.reduce((a, b) => a + b.size, 0);
console.log('挪走 ' + moved.length + ' 个文件，共 ' + (total / 1048576).toFixed(2) + ' MB → ' + TRASH);
const byTag = {};
for (const m of moved) byTag[m.tag] = (byTag[m.tag] || 0) + 1;
console.log('分类：' + JSON.stringify(byTag));
console.log('\n抽查（前 8 个）：');
for (const m of moved.slice(0, 8)) console.log('  ' + (m.size / 1024).toFixed(0).padStart(6) + ' KB  ' + path.basename(m.from));

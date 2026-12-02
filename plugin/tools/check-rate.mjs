/**
 * check-rate.mjs —— 语速算法的「只许一处」守卫（2026-11-26）
 *
 * 背景：这条规则在 4 / 4.5 / 6 字/秒之间漂过三次，每次都是抄了第二份。
 * 现在规定：
 *   · 代码里只有 host/storyboard-lint.js 的 neededSeconds() 一处实现；
 *   · doctrine（templates.json）里只有一句给人看的下限；
 *   · 判据库 docs/craft/*.md 只许引用，不许出现公式。
 *
 * 用法：node tools/check-rate.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..');
const FORMULA = /字数\s*[÷/]\s*\d|\/\s*4\s*\+\s*\d|4\s*字\s*\/\s*秒/g;

let bad = 0;
const log = (m) => { console.log(m); };

/* ① 实现必须还在、且只有一处 */
const implFile = path.join(ROOT, 'host', 'storyboard-lint.js');
const impl = fs.readFileSync(implFile, 'utf8');
if (!/export function neededSeconds/.test(impl)) { log('✗ host/storyboard-lint.js 里找不到 neededSeconds()'); bad++; }
const implHits = (impl.match(/Math\.ceil\(\s*c\s*\/\s*4/g) || []).length;
if (implHits !== 1) { log('✗ neededSeconds 里的除法出现 ' + implHits + ' 次（应 1）'); bad++; }

/* ② doctrine 里**不许**出现公式：doctrine 只说目标，数字归程序 */
const tplRaw = fs.readFileSync(path.join(ROOT, 'templates.json'), 'utf8');
const tpl = JSON.parse(tplRaw);
const list = Array.isArray(tpl) ? tpl : (tpl.templates || Object.values(tpl));
const sb = String(list.find((x) => x && x.id === 'storyboard')?.doctrine || '');
const dHits = (sb.match(/字数\s*[÷/]\s*4/g) || []).length;
if (dHits !== 0) { log('✗ doctrine 里出现了语速公式（应 0 处，数字只在程序里）'); bad++; }
if (/10\s*个字至少要\s*2\s*秒/.test(sb)) { log('✗ doctrine 里还有和下限打架的「10 个字至少要 2 秒」'); bad++; }

/* ③ 判据库不许抄公式 */
const craftDir = path.join(ROOT, 'docs', 'craft');
for (const f of fs.readdirSync(craftDir).filter((x) => x.endsWith('.md'))) {
  const text = fs.readFileSync(path.join(craftDir, f), 'utf8');
  const m = text.match(FORMULA);
  if (m) { log('✗ 判据库 ' + f + ' 抄了语速公式：' + m.slice(0, 3).join(' / ')); bad++; }
}

/* ④ 单元校验必须调用的那份实现，不许自己再算一遍 */
const idx = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
if (!/neededSeconds\(/.test(idx)) { log('✗ index.js 没有调用 neededSeconds()'); bad++; }
const idxHits = (idx.match(/Math\.ceil\([^)]*\/\s*4\s*\+/g) || []).length;
if (idxHits) { log('✗ index.js 里还有自己算的台词时长（应全走 neededSeconds）'); bad++; }

if (bad) { log('\n✗ 语速算法不只一处：' + bad + ' 个问题'); process.exit(1); }
log('✓ 语速算法只有一处：neededSeconds()（doctrine 一句、判据库只引用）');

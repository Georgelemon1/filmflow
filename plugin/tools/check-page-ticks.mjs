/**
 * check-page-ticks.mjs —— 查「页面模板里的裸反引号」。
 *
 * 为什么需要它：`index.js` 里两个页面（`/filmflow/app`、`/filmflow/project`）
 * 都是 `return \`<!doctype html>…\`` 这种**模板字符串**。
 * 在模板里面写反引号，会**提前截断模板** ⇒ 语法错误或内容丢失。
 *
 * 而 `node --check` 只报一个含糊的 `Invalid or unexpected token` ——
 * 我因为这个坑反复栽了十来次。
 *
 * 这个工具直接指出**行号和那一行**，并且区分：
 *   · 模板定界符（两条，合法）
 *   · 转义过的 \`（合法 —— 页面里 markdown 解析要用）
 *   · **裸反引号（违规）**
 *
 * 用法：node tools/check-page-ticks.mjs
 * 退出码：0 = 干净，1 = 发现问题
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const file = join(here, '..', 'index.js');
const lines = readFileSync(file, 'utf8').split('\n');

/** 找模板区段：`return \`<!doctype html>` … `</body></html>\`;` */
const ranges = [];
for (let i = 0; i < lines.length; i++) {
  if (/return\s*`<!doctype html>/.test(lines[i])) {
    const start = i;
    let end = -1;
    for (let j = i; j < lines.length; j++) {
      if (/<\/body><\/html>`\s*;/.test(lines[j])) {
        end = j;
        break;
      }
    }
    ranges.push({ start, end });
    if (end > 0) i = end;
  }
}

if (!ranges.length) {
  console.log('✗ 没找到页面模板区段（index.js 结构变了吗？）');
  process.exit(1);
}

let bad = 0;
for (const r of ranges) {
  if (r.end < 0) {
    console.log('✗ 第 ' + (r.start + 1) + ' 行的模板没有闭合（找不到 </body></html>`;）');
    bad++;
    continue;
  }
  for (let i = r.start; i <= r.end; i++) {
    const s = lines[i];
    // 去掉转义的 \` 和模板定界符本身
    const stripped = s.replace(/\\`/g, '');
    const ticks = (stripped.match(/`/g) || []).length;
    if (!ticks) continue;
    const isStart = i === r.start && ticks === 1;
    const isEnd = i === r.end && ticks === 1;
    if (isStart || isEnd) continue;
    /*
     * ★ 第二类坑：**模板里单个反斜杠的转义**。
     *   页面 HTML 是外层模板字符串 ⇒ 里面写 `'\n'` 会被外层先解释成**真换行**
     *   ⇒ 页面 JS 变成 `'<真换行>'` ⇒ `Invalid or unexpected token` ✗
     *   （今天栽了四次：正则断掉、字符串断行、join 断行…）
     *
     *   正确写法是 **`'\\n'`**（双写）。这里查的就是**单写的那些**：
     *     \n  \t  \r  出现在字符串里、而没有成对反斜杠的。
     */
    const singles = s.match(/(?<!\\)\\([ntr])/g);
    if (singles && singles.length) {
      console.log('✗ 模板里的单反斜杠转义：第 ' + (i + 1) + ' 行');
      console.log('    ' + s.trim().slice(0, 120));
      console.log('    找到 ' + singles.length + ' 处（' + singles.join(' ') + '）—— 要写成双反斜杠');
      bad++;
    }
    console.log('✗ 裸反引号：第 ' + (i + 1) + ' 行（模板 ' + (r.start + 1) + '–' + (r.end + 1) + '）');
    console.log('    ' + s.trim().slice(0, 120));
    bad++;
  }
}

if (bad) {
  console.log('');
  console.log('共 ' + bad + ' 处。页面模板里的反引号必须写成 \\` 或者干脆别用。');
  process.exit(1);
}
console.log('✓ 两个页面模板里没有裸反引号（' + ranges.length + ' 个模板）');

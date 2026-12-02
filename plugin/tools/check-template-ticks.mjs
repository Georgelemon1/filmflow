#!/usr/bin/env node
/**
 * check-template-ticks.mjs —— 检查**模板字符串里有没有裸反引号**
 *
 * ══ 为什么需要这个工具 ════════════════════════════════════════════════
 *
 * `client-plugin/client.js` 里有一大段 CSS 写在模板字符串里：
 *
 *     const CSS = `
 *     .foo{ ... }
 *     `;
 *
 * 这段模板的注释里只要出现一个反引号，模板就被提前截断 ——
 * 后面的 CSS 变成 JavaScript，浏览器报
 *   `SyntaxError: Unexpected identifier '首'`
 * 前端整个插件 `import failed`（页面直接 "Failed to load plugins"）。
 *
 * 而 `node --check` **是过的**：截断后的残骸在语法上常常不报错。
 * 这个坑我已经踩了三次（2026-10-21 两次、前一天一次），所以做成脚本。
 *
 * ══ 怎么判 ════════════════════════════════════════════════════════════
 *
 * 找形如 `const X = \`` 的开始，和位于行首的结束反引号 `\`;`，
 * 中间区间里**不允许有反引号**（一个都不行）。
 *
 * ⚠️ 用 charCode 1060 之外的正常字符判断，别在代码里写反引号本身 ——
 *    上一版检查脚本就是因为 PowerShell 里反引号是转义符而"检查通过"了 ✗
 *
 * 用法：node tools/check-template-ticks.mjs [文件...]
 *   默认检查 client-plugin/client.js 和 index.js
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(HERE, '..');

const TICK = String.fromCharCode(96);   // `
const START = 'const ' + 'CSS' + ' = ' + TICK;

const files = process.argv.slice(2).length
  ? process.argv.slice(2).map((p) => resolve(p))
  : [join(PLUGIN, 'client-plugin', 'client.js'), join(PLUGIN, 'index.js')];

let bad = 0;
for (const file of files) {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    console.log('✗ 读不到 ' + file);
    bad++;
    continue;
  }
  const lines = text.split(/\r?\n/);
  let i = 0;
  let found = 0;
  while (i < lines.length) {
    if (!lines[i].includes(START)) { i++; continue; }
    const startLine = i;
    // 找"行首只有一个反引号（可带 ;）"的结束行
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() === TICK + ';' || lines[j].trim() === TICK) { end = j; break; }
    }
    if (end < 0) {
      console.log('✗ ' + file + ':' + (startLine + 1) + ' 模板没有结束行');
      bad++;
      break;
    }
    for (let j = startLine + 1; j < end; j++) {
      if (lines[j].includes(TICK)) {
        console.log('✗ ' + file + ':' + (j + 1) + ' 模板内有反引号 —— 会截断 CSS：');
        console.log('    ' + lines[j].trim());
        found++;
      }
    }
    i = end + 1;
  }
  if (!found) console.log('✓ ' + file.split(/[\\/]/).pop() + '：模板内没有裸反引号');
  bad += found;
}

if (bad) {
  console.log('\n共 ' + bad + ' 处问题 —— 删掉模板注释里的反引号（改成「」或引号）');
  process.exit(1);
}
console.log('\n全部通过');

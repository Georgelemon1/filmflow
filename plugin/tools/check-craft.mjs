#!/usr/bin/env node
/**
 * check-craft.mjs —— 分镜判据库自检（2026-11-25）
 *
 * 查四件能机械判的事：
 *   ① docs/ 里每篇（除 00-索引）都被索引提到
 *   ② 每篇都有「依据」行与「出处」（或明确标 ⚠ 内部规则）
 *   ③ 每篇不超过 12000 字
 *   ④ 每张卡都有编号（G/L/K/M/T-xx）与「用在哪 / 判断 / 落表」
 *
 * 用法：node tools/check-craft.mjs [docs目录]
 * 退出码：0 = 干净；1 = 有问题。
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIR = resolve(process.argv[2] || join(HERE, '..', 'docs'));

if (!existsSync(DIR)) {
  console.error('✗ 找不到目录：' + DIR);
  process.exit(1);
}

const files = readdirSync(DIR).filter((f) => /\.md$/i.test(f)).sort();
const index = files.find((f) => /^00-/.test(f));
const arts = files.filter((f) => f !== index);
const title = (f) => f.replace(/^\d+-/, '').replace(/\.md$/i, '');

let bad = 0;
const fail = (m) => { bad++; console.log('✗ ' + m); };

const indexText = index ? readFileSync(join(DIR, index), 'utf8') : '';
if (!index) fail('缺 00-索引.md');

for (const f of arts) {
  const body = readFileSync(join(DIR, f), 'utf8');
  if (!indexText.includes(title(f))) fail('索引里没列「' + title(f) + '」');
  if (!/依据[:：]/.test(body)) fail(f + '：缺「依据」行（写清楚这些判据从哪来）');
  if (!/出处|⚠/.test(body)) fail(f + '：缺「出处」（或标注 ⚠ 内部规则）');
  if (body.length > 12000) fail(f + '：超过 12000 字（' + body.length + '）');
  /* 范例篇是判据的派生物，不要求按卡片格式写 */
  const isExamples = /范例/.test(title(f));
  if (isExamples) continue;
  const cards = body.match(/^##\s+[GLKMT]-\d+/gm) || [];
  if (!cards.length) fail(f + '：没有识别到判据卡（## G-01 这种）');
  for (const need of ['用在哪', '判断', '落表']) {
    const hits = (body.match(new RegExp(need, 'g')) || []).length;
    if (hits < cards.length) fail(f + '：「' + need + '」少了几条（卡 ' + cards.length + '，该字段 ' + hits + '）');
  }
}

const pending = (indexText.match(/（待补）/g) || []).length;
console.log(bad
  ? '✗ 共 ' + bad + ' 处问题'
  : '✓ 判据库自检通过：' + arts.length + ' 篇 / ' + arts.map(title).join(' / ')
    + (pending ? '；索引里还有 ' + pending + ' 处「待补」' : ''));
process.exit(bad ? 1 : 0);

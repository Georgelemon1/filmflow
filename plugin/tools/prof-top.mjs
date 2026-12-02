#!/usr/bin/env node
/**
 * prof-top.mjs —— 把 V8 的 .cpuprofile 汇总成"谁最耗 CPU"
 *
 * 用户 2026-10-21 问启动慢的原因。`--dump-config` 只要 0.5s，
 * 但真正启动要 15s 纯 CPU ⇒ 慢在**挂载插件**，不在装配配置。
 * 这个脚本用来定位具体是哪个模块/函数在烧时间。
 *
 * .cpuprofile 结构：nodes[{id, callFrame:{functionName,url,lineNumber}, children[]}]
 *                   samples[nodeId...]、timeDeltas[µs...]
 * 自底向上把每个 sample 的时间归给它的节点，按 (url, function) 汇总。
 *
 * 用法：node tools/prof-top.mjs <profile.cpuprofile> [topN]
 */

import { readFileSync } from 'node:fs';

const file = process.argv[2];
const TOP = Number(process.argv[3] || 25);

const prof = JSON.parse(readFileSync(file, 'utf8'));
const byId = new Map();
for (const n of prof.nodes) byId.set(n.id, n);

/** 每个 node 自己的时间（µs）。 */
const self = new Map();
for (let i = 0; i < prof.samples.length; i++) {
  const id = prof.samples[i];
  const dt = prof.timeDeltas[i] || 0;
  self.set(id, (self.get(id) || 0) + dt);
}

/** 按 (url, function) 汇总。 */
const agg = new Map();
for (const [id, us] of self) {
  const n = byId.get(id);
  if (!n) continue;
  const cf = n.callFrame || {};
  const url = (cf.url || '(native)').replace(/^file:\/\/\//, '').replace(/\\/g, '/');
  // 只留包名 + 文件尾，太长没法看
  const short = url.length > 70 ? '…' + url.slice(-70) : url;
  const key = (cf.functionName || '(anonymous)') + '  @  ' + short;
  agg.set(key, (agg.get(key) || 0) + us);
}

const total = [...agg.values()].reduce((a, b) => a + b, 0);
const rows = [...agg.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOP);

console.log('总采样时间: ' + (total / 1e6).toFixed(1) + 's\n');
console.log('占比   耗时     函数 @ 文件');
for (const [k, us] of rows) {
  console.log(((100 * us) / total).toFixed(1).padStart(5) + '%  ' + (us / 1e6).toFixed(2).padStart(6) + 's  ' + k);
}

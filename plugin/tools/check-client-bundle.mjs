#!/usr/bin/env node
/*
 * check-client-bundle.mjs —— 部署前的最后一道闸：片场的浏览器半边能不能被加载。
 *
 * 2026-12-09 事故：client.js 多了一个 `)`（node --check 那次没截住），部署重启后
 * 整个 DSH 客户端插件包加载失败，用户看到的就是「Failed to load plugins / dsh-filmflow-ui」。
 * 浏览器是按 bundle 里的 __ModuleLoader__.load({id:...}) 注册的 —— 这里就在 Node 的 vm 里
 * 真跑一遍，只要它抛错、或者没注册出 `dsh-filmflow-ui`，都退出 1。
 *
 * 用法：node tools/check-client-bundle.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = join(HERE, '..', 'client-plugin', 'client.js');

let code;
try { code = readFileSync(FILE, 'utf8'); } catch (e) {
  console.log('✗ 读不到 client.js：' + String((e && e.message) || e));
  process.exit(1);
}

const ids = [];
const windowObj = {};
windowObj.__ModuleLoader__ = { load(arg) { ids.push(arg && arg.id); } };
const sandbox = { window: windowObj, document: { createElement() { return {}; } }, self: {}, console, process: { env: {} }, setTimeout, clearTimeout };
sandbox.globalThis = sandbox;

try {
  vm.runInNewContext(code, sandbox, { filename: 'client.js', timeout: 8000 });
} catch (e) {
  const stack = String((e && e.stack) || e).split('\n').slice(0, 4).join('\n');
  console.log('✗ client.js 加载抛错（部署后整个客户端插件都会挂）：\n' + stack);
  process.exit(1);
}

if (!ids.includes('dsh-filmflow-ui')) {
  console.log('✗ client.js 没注册出 dsh-filmflow-ui（注册到的是：' + JSON.stringify(ids) + '）');
  process.exit(1);
}
console.log('✓ client.js 可加载（注册 dsh-filmflow-ui）');

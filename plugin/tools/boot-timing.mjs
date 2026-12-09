#!/usr/bin/env node
/**
 * boot-timing.mjs —— 量 dsh 的启动耗时，拆成三段
 *
 * 用户 2026-10-21 问：「为什么启动速度那么慢？cordis 的原因吗？」
 * 猜没有意义 —— 启动慢可能来自很多层：
 *   · Node 进程本身冷启动（704 MB 的 node_modules 在 E 盘，杀毒软件会扫）
 *   · Cordis 装配整棵插件树（profile 解析 + 每个 plugin 单独 import）
 *   · 插件激活（required-entry audit）
 *   · web server 绑端口
 *
 * 这个脚本量三个时刻：
 *   t0   spawn
 *   t1   端口开始 listen（webServer 挂上）
 *   t2   打印 `dsh web:` 那一行（= 整棵树装配完、可以开窗口了）
 *
 * 用法：
 *   node tools/boot-timing.mjs                 # 量片场（带自己的插件）
 *   node tools/boot-timing.mjs --no-plugin     # 量"关掉片场插件"的同一棵树（A/B 对照）
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(HERE, '..');
const STANDALONE = join(PLUGIN, 'standalone');
const BIN = join(STANDALONE, 'runtime', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
const PATCH = join(PLUGIN, 'filmflow.patch.yml');

const argv = process.argv.slice(2);
const NO_PLUGIN = argv.includes('--no-plugin');
const PORT = Number((argv[argv.indexOf('--port') + 1]) || 3213);

/** 端口有没有在 listen。 */
function listening(port) {
  return new Promise((done) => {
    const srv = createServer();
    srv.once('error', () => done(true));
    srv.once('listening', () => srv.close(() => done(false)));
    srv.listen(port, '127.0.0.1');
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { readFileSync } = await import('node:fs');
  const q = (p) => "'" + p.replace(/\\/g, '/').replace(/'/g, "''") + "'";
  let body = readFileSync(PATCH, 'utf8')
    .replaceAll('__FF_ENTRY__', q(join(PLUGIN, 'entry-v71.mjs')))
    .replaceAll('__FF_CLIENT__', q(join(PLUGIN, 'client-plugin', 'index.js')));

  // A/B：关掉片场那两行，剩下的是**同一棵官方树**，只差这两个插件
  if (NO_PLUGIN) {
    body += '\n- id: filmflow\n  disabled: true\n- id: filmflow-ui\n  disabled: true\n';
  }

  const dir = mkdtempSync(join(tmpdir(), 'ff-boot-'));
  const patchPath = join(dir, 'overlay.yml');
  writeFileSync(patchPath, body, 'utf8');

  const env = {
    ...process.env,
    DSH_HOME: join(STANDALONE, 'dsh-home'),
    FILMFLOW_ROOTS: 'E:\\filmflow',
    DSH_FILMFLOW_TRACE: '',           // 静默，别干扰
    FILMFLOW_IDLE_EXIT_MIN: '0',
  };

  // 端口先清干净
  for (let i = 0; i < 40 && (await listening(PORT)); i++) await sleep(100);

  const t0 = Date.now();
  const child = spawn(process.execPath, [
    BIN, '--profile', 'filmflow', '--patch', patchPath, '--port', String(PORT), '--no-open',
  ], { cwd: STANDALONE, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

  let t1 = 0;
  let t2 = 0;
  let buf = '';
  const scan = (s) => {
    buf += s;
    if (!t2 && /dsh web:\s*http/.test(buf)) t2 = Date.now();
  };
  child.stdout.on('data', (d) => scan(d.toString('utf8')));
  child.stderr.on('data', (d) => scan(d.toString('utf8')));

  // 轮询端口
  const poll = setInterval(async () => {
    if (!t1 && (await listening(PORT))) t1 = Date.now();
  }, 100);

  // 最多等 180 秒
  while (!t2 && Date.now() - t0 < 180000) await sleep(100);
  clearInterval(poll);

  child.kill();
  await sleep(300);
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }

  const r = (x) => (x ? ((x - t0) / 1000).toFixed(1) + 's' : '—');
  console.log((NO_PLUGIN ? '【关掉片场插件】' : '【片场（含插件）】'));
  console.log('  0 → 端口 listen : ' + r(t1));
  console.log('  端口 → 打印地址 : ' + (t1 && t2 ? ((t2 - t1) / 1000).toFixed(1) + 's' : '—'));
  console.log('  0 → 打印地址   : ' + r(t2));
  if (!t2) console.log('  ⚠️ 180 秒没打印地址，可能起不来');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

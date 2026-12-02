#!/usr/bin/env node
/**
 * cdp-shot.mjs —— **真浏览器**验证器（CDP 直连，不靠 --screenshot 那些会骗人的开关）
 *
 * ══ 为什么不用 headless Chrome 的 `--screenshot` / `--dump-dom` ══════════
 *
 * 实测过的两个坑（都在本会话里踩过）：
 *   · `--virtual-time-budget` 会**冻结网络** ⇒ 异步数据永远到不了 ⇒ 截出来是空白页
 *   · `--timeout` 根本不是浏览器开关 ⇒ 立刻出图，等于截了个空壳
 * ⇒ 结论：那种截图**不能作为"页面正常"的证据**。
 *
 * 这个工具走 DevTools Protocol：
 *   1. 起 Chrome（真渲染、真网络）
 *   2. WebSocket 连上调试端口
 *   3. `Page.navigate` 到目标 URL，等 `Page.loadEventFired`
 *   4. **再等一段**让 React / 插件挂载、fetch 返回
 *   5. `Runtime.evaluate` 把 DOM 真相捞回来（文本、节点数、控制台错误）
 *   6. `Page.captureScreenshot` 出图
 *
 * 用法：
 *   node tools/cdp-shot.mjs --url "http://127.0.0.1:3211/?token=..." --out shot.png
 *        [--wait 6000] [--width 1600] [--height 1000] [--eval "document.title"]
 *
 * 退出码 0 = 拿到了 DOM；1 = 连不上 / 超时。
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

/** 读命令行参数。 */
function args() {
  const out = { wait: 6000, width: 1600, height: 1000, port: 9333 };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) continue;
    const name = k.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) { out[name] = true; continue; }
    out[name] = /^\d+$/.test(val) ? Number(val) : val;
    i++;
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 轮询调试端口直到 Chrome 起来。 */
async function waitForDevtools(port, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
    } catch { /* 还没起来 */ }
    await sleep(250);
  }
  throw new Error(`Chrome 调试端口 ${port} 在 ${timeoutMs}ms 内没起来`);
}

/** 一个极小的 CDP 会话：发消息、等响应、收事件。 */
class Session {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    this.listeners = [];
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          msg.error ? p.reject(new Error(msg.error.message || 'CDP error')) : p.resolve(msg.result);
        }
        return;
      }
      this.events.push(msg);
      for (const l of this.listeners.slice()) l(msg);
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP 超时：${method}`));
      }, 30000);
    });
  }

  /** 等某个事件（或立刻返回已经收到过的）。 */
  waitEvent(method, timeoutMs = 15000) {
    const hit = this.events.find((e) => e.method === method);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), timeoutMs);
      const l = (msg) => {
        if (msg.method !== method) return;
        clearTimeout(timer);
        this.listeners = this.listeners.filter((x) => x !== l);
        resolve(msg);
      };
      this.listeners.push(l);
    });
  }
}

async function main() {
  const opt = args();
  if (!opt.url) {
    console.error('用法：node tools/cdp-shot.mjs --url <URL> [--out shot.png] [--wait 6000]');
    process.exit(1);
  }
  const chrome = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!chrome) {
    console.error('找不到 Chrome / Edge');
    process.exit(1);
  }

  const profileDir = mkdtempSync(join(tmpdir(), 'cdp-shot-'));
  const child = spawn(chrome, [
    '--headless=new',
    `--remote-debugging-port=${opt.port}`,
    `--user-data-dir=${profileDir}`,
    `--window-size=${opt.width},${opt.height}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--hide-scrollbars',
    'about:blank',
  ], { stdio: 'ignore', detached: false });

  let exitCode = 1;
  try {
    await waitForDevtools(opt.port);
    const list = await (await fetch(`http://127.0.0.1:${opt.port}/json/list`)).json();
    const page = list.find((t) => t.type === 'page');
    if (!page) throw new Error('没有可用的页面目标');

    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('WebSocket 连不上')), { once: true });
    });
    const s = new Session(ws);

    await s.send('Page.enable');
    await s.send('Runtime.enable');
    await s.send('Log.enable');
    await s.send('Network.enable');
    await s.send('Emulation.setDeviceMetricsOverride', {
      width: opt.width, height: opt.height, deviceScaleFactor: 1, mobile: false,
    });

    await s.send('Page.navigate', { url: opt.url });
    await s.waitEvent('Page.loadEventFired', 20000);
    await sleep(opt.wait);

    /** 在页面里求值（真正跑在浏览器上下文中）。 */
    const evalIn = async (expression) => {
      const r = await s.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
      return r.result.value;
    };

    // ★ 先做动作（点按钮 / 切面板 / 打字发消息），再抓 DOM 和截图
    let action = null;
    if (opt.eval) {
      action = await evalIn(opt.eval);
      await sleep(Number(opt.evalwait) || 2500);
    }

    // 在真实输入通道里打字：contenteditable 的输入框不能用改 value 的办法
    if (opt.focus) {
      action = { ...(typeof action === "object" && action ? action : { eval: action }),
        focus: await evalIn(`(() => { const e = document.querySelector(${JSON.stringify(opt.focus)}); if (!e) return 'not-found'; e.focus(); return e.tagName + (e.isContentEditable ? ':ce' : ''); })()`) };
      await sleep(300);
    }
    if (opt.type) {
      await s.send("Input.insertText", { text: String(opt.type) });
      await sleep(500);
    }
    if (opt.enter) {
      for (const type of ["keyDown", "keyUp"]) {
        await s.send("Input.dispatchKeyEvent", {
          type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
        });
        await sleep(60);
      }
    }
    // 等某段文字出现（比固定 sleep 可靠）——用于等 agent 的回复落地
    if (opt.waittext) {
      const started = Date.now();
      const limit = Number(opt.waittextms) || 60000;
      let seen = false;
      while (Date.now() - started < limit) {
        const hit = await evalIn(`document.body.innerText.includes(${JSON.stringify(opt.waittext)})`);
        if (hit) { seen = true; break; }
        await sleep(700);
      }
      action = { ...(typeof action === "object" && action ? action : { eval: action }), waittext: seen };
      await sleep(1200);
    }

    // ① 控制台错误 / 失败请求
    const consoleErrors = s.events
      .filter((e) => e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
      .map((e) => (e.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' '));
    const exceptions = s.events
      .filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => e.params.exceptionDetails?.exception?.description
        ?? e.params.exceptionDetails?.text ?? '?');
    const failed = s.events
      .filter((e) => e.method === 'Network.loadingFailed')
      .map((e) => e.params.errorText + ' ' + (e.params.blockedReason || ''));

    // ② DOM 真相（★ 在动作之后抓 —— 否则拿到的是点击前的页面）
    const info = await evalIn(`(() => {
      const q = (sel) => document.querySelectorAll(sel).length;
      const text = (document.body && document.body.innerText || '').slice(0, 4000);
      return {
        url: location.href.replace(/token=[^&]+/, 'token=<hidden>'),
        title: document.title,
        rootChildren: document.getElementById('root') ? document.getElementById('root').childElementCount : -1,
        bodyChars: (document.body && document.body.innerText || '').length,
        text,
        filmflowToken: typeof globalThis.__FILMFLOW_TOKEN__ === 'string' ? globalThis.__FILMFLOW_TOKEN__.length : -1,
        icons: q('svg'),
        buttons: q('button'),
        textareas: q('textarea'),
      };
    })()`);

    // ③ 截图
    if (opt.out) {
      const shot = await s.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      writeFileSync(opt.out, Buffer.from(shot.data, 'base64'));
    }

    const report = { info, consoleErrors, exceptions, failed };
    if (action !== null) report.action = action;
    console.log(JSON.stringify(report, null, 2));
    exitCode = 0;
    ws.close();
  } catch (err) {
    console.error('CDP 失败：' + (err && err.message || err));
  } finally {
    try { child.kill(); } catch { /* 忽略 */ }
    await sleep(400);
    try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
  process.exit(exitCode);
}

main();

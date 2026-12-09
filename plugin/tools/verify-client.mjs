/**
 * dsh-filmflow 客户端半端到端验证 —— 不用浏览器，证明「客户端半被组合进启动载荷」。
 *
 * 为什么需要它：宿主半注册的路由可以用 probe.mjs 直接打，但客户端半有没有被
 * dsh-client-modules 发现，只有启动载荷（window.__DSH_BOOT__）能证明。
 * 而 /plugins/<id>/<file>?rev=<hash> 对「未知 id」和「rev 不匹配」都回 404
 * （dsh-client-modules/lib/index.js:971），所以必须从载荷里拿到真实 URL。
 *
 * 步骤：
 *   1. 从 C:\Users\PC\.dsh\dsh-web.log 读启动令牌
 *   2. GET /?token=… 拿签名 cookie（authorizeIndex 会写 cookie 并重定向到 ./）
 *   3. 带 cookie GET / → 取 index.html
 *   4. 在 HTML 里找 'dsh-filmflow' 与其 bundle URL
 *   5. 取那个 bundle URL → 确认 200 且含本插件的代码标记
 *
 * 用法：node plugins/dsh-filmflow/tools/verify-client.mjs [base]
 * 退出码：0 = 客户端半已上线；1 = 没找到
 */
import { readFileSync } from 'node:fs';

const base = process.argv[2] || 'http://127.0.0.1:3080';
const LOG = 'C:\\Users\\PC\\.dsh\\dsh-web.log';
const PKG = 'dsh-filmflow';

let bad = 0;
const fail = (msg) => {
  bad++;
  console.log('  ✗ ' + msg);
};
const pass = (msg) => console.log('  ✓ ' + msg);

console.log('客户端半验证 base = ' + base + '\n');

// ---- 1) 令牌 ----
console.log('[1] 从 dsh-web.log 读启动令牌');
let token = '';
try {
  const log = readFileSync(LOG, 'utf8');
  const m = log.match(/token=([A-Za-z0-9_-]+)/);
  if (m) {
    token = m[1];
    pass('拿到令牌（' + token.slice(0, 6) + '…）');
  } else fail('日志里没找到 token=…');
} catch (e) {
  fail('读不到 ' + LOG + '：' + e.message);
}

// ---- 2) 换 cookie ----
let cookie = '';
if (token) {
  console.log('\n[2] GET /?token=… 换签名 cookie');
  try {
    const r = await fetch(base + '/?token=' + token, { redirect: 'manual' });
    const raw =
      typeof r.headers.getSetCookie === 'function'
        ? r.headers.getSetCookie()
        : [r.headers.get('set-cookie')].filter(Boolean);
    const first = raw[0] || '';
    cookie = first.split(';')[0];
    if (cookie) pass('HTTP ' + r.status + '，cookie = ' + cookie.slice(0, 24) + '…');
    else fail('HTTP ' + r.status + '，但没拿到 Set-Cookie');
  } catch (e) {
    fail('请求失败：' + e.message);
  }
}

// ---- 3) 取 index.html ----
console.log('\n[3] 带 cookie GET / 取启动载荷');
let html = '';
if (cookie) {
  try {
    const r = await fetch(base + '/', { headers: { cookie } });
    html = await r.text();
    if (r.status === 200 && html.length > 0) pass('HTTP 200，' + html.length + ' 字节');
    else fail('HTTP ' + r.status + '，' + html.length + ' 字节');
  } catch (e) {
    fail('请求失败：' + e.message);
  }
}

// ---- 4) 在载荷里找本包 ----
console.log('\n[4] 在启动载荷里找 ' + PKG);
const idx = html.indexOf(PKG);
let bundleUrl = '';
if (idx < 0) {
  fail('载荷里没有 ' + PKG + ' —— 客户端半没被 dsh-client-modules 发现');
  console.log('      要查的三处：');
  console.log('        · package.json 的 exports["./client"] 是否存在');
  console.log('        · package.json 的 dsh.client.platform 是否为 "web"');
  console.log('        · 宿主行旁边有没有 package.json（nearestPackage 按目录往上找）');
} else {
  pass('命中，偏移 ' + idx);

  /*
   * 载荷里给的是 **combo** 形式：多个包逗号拼在同一个 URL 里共用**一个** rev
   *   plugins/??…,dsh-filmflow/client.js&rev=d707a692ecc1
   * 那个 rev 是 comboRevision（由各行的 rev 归并而来），**不是**本包的 entry rev，
   * 所以不能拿它去拼单包 URL /plugins/dsh-filmflow/client.js?rev=… —— 会 404。
   *
   * 正确做法：把浏览器真正会请求的那个 combo URL 原样取出来打一遍。这也更忠实 ——
   * 测的就是实际下发的那串字节。HTML 属性里 & 写成 &amp;，要还原。
   *
   * 属性名不固定：同一个 combo 先出现一次 `<link rel="preload" href="…">`，
   * 然后才是 `<script src="…">`（实测本包先命中 preload 那条）。所以不猜属性名，
   * 直接取「本包名之前最近的一个引号」到「之后最近的一个引号」之间的内容。
   */
  const at = html.indexOf(PKG + '/client.js');
  const open = html.lastIndexOf('"', at);
  const close = html.indexOf('"', at);
  if (at >= 0 && open >= 0 && close > open + 1) {
    const raw = html.slice(open + 1, close).replace(/&amp;/g, '&');
    bundleUrl = raw.startsWith('/') ? raw : '/' + raw;
    const attr = html.slice(Math.max(0, open - 12), open).replace(/.*\s/, '');
    pass('组合进启动图（属性 ' + attr + '"）');
    console.log('      URL 长度 ' + bundleUrl.length + ' 字符');
    console.log(
      '      含本包：' + bundleUrl.includes(PKG + '/client.js') +
        '；combo 形式：' + bundleUrl.includes('??'),
    );
  } else {
    fail('提不出属性值（at=' + at + ', open=' + open + ', close=' + close + '）');
  }
}

// ---- 5) 取 bundle ----
if (bundleUrl) {
  console.log('\n[5] GET ' + bundleUrl);
  try {
    const r = await fetch(base + bundleUrl);
    const body = await r.text();
    console.log('      HTTP ' + r.status + '，' + body.length + ' 字节');
    if (r.status !== 200) fail('期望 200');
    else {
      pass('bundle 可取');
      const marker = '片场 · 工序看板';
      if (body.includes(marker)) pass('含本插件代码标记「' + marker + '」');
      else if (body.includes('/filmflow/state')) pass('含端点引用 /filmflow/state');
      else fail('bundle 里既没有代码标记也没有端点引用 —— 可能伺服了别的东西');

      /*
       * 再验一次「伺服的就是当前源码」，而不是旧缓存。
       * 拿几个只在最新版里出现的字面量。改了 client.js 却没换 rev 时这里会红 ——
       * 那说明要硬刷新 / 重新组合。
       */
      const fresh = [
        ['缺 ', '产物有缺时的提示前缀'],
        ['全部朝右长', '单侧布局（节点都朝右长）'],
        ['CARD_W', '详情卡贴节点定位'],
        ['overflowX', '滚动修复（SCROLL 那层）'],
        ['滚轮按下拖动', '中键平移 + 思维导图版'],
        ['userSelect', '禁文字选中（治「画布黏鼠标」那个 bug）'],
        ['remote.commands', '命名空间注入（「点节点开工」的命门）'],
      ];
      for (const [needle, what] of fresh) {
        if (body.includes(needle)) pass('含最新版字面量 ' + JSON.stringify(needle) + '（' + what + '）');
        else fail('bundle 里没有 ' + JSON.stringify(needle) + '（' + what + '）—— 伺服的是旧版，需要硬刷新');
      }
    }
  } catch (e) {
    fail('请求失败：' + e.message);
  }
}

console.log('\n' + (bad === 0 ? '客户端半已上线 ✓  现在刷新页面就能看到「工序」标签页' : bad + ' 项失败 ✗'));
process.exitCode = bad === 0 ? 0 : 1;

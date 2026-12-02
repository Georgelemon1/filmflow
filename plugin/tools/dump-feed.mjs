/**
 * dump-feed.mjs —— 把【页面的真脚本】配上【服务端的真数据】跑一遍，
 * 把 drawFeed 实际画出来的节点顺序 dump 出来。
 *
 * 为什么要有它：我连着两轮靠"读代码推断"下结论，两次都错 ✗。
 * 这个脚本给的是**实测输出**，不是推断。
 *
 * 用法：node dump-feed.mjs [项目标题片段]
 */
const base = process.env.FF_BASE || 'http://127.0.0.1:3080';
const want = process.argv[2] || '新片';

/* ---------- 极简 DOM ---------- */
function mk(tag) {
  const e = {
    tagName: tag, children: [], _t: '', _h: '', style: {}, dataset: {},
    classList: { add() {}, remove() {}, contains: () => false },
    scrollHeight: 100, clientHeight: 50, scrollTop: 0, value: '', disabled: false,
    set textContent(v) { this._t = String(v); }, get textContent() { return this._t; },
    set innerHTML(v) { this._h = String(v); this.children = []; }, get innerHTML() { return this._h; },
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.push(c); return c; },
    addEventListener() {}, removeEventListener() {}, setAttribute() {}, focus() {}, blur() {},
    querySelectorAll() { return []; }, querySelector() { return null; },
    getBoundingClientRect() { return { width: 800, height: 600, left: 0, top: 0 }; },
    get firstChild() { return this.children[0] || mk('span'); },
  };
  return e;
}

const byId = {};
globalThis.document = {
  getElementById: (id) => (byId[id] = byId[id] || mk('div')),
  createElement: mk,
  createTextNode: (t) => ({ _t: String(t), children: [] }),
  querySelectorAll: () => [], querySelector: () => null,
  addEventListener() {}, body: mk('body'), documentElement: mk('html'),
};
globalThis.window = { addEventListener() {}, location: { href: '' } };
globalThis.location = { href: '', search: '', hash: '' };
globalThis.alert = (m) => console.log('  [alert] ' + m);
/* ⚠️ setTimeout / setInterval 的桩**必须放在 fetch 之后** ——
 *   undici 内部用它们做连接超时，提前换掉会让 fetch 直接抛
 *   `fastNowTimeout?.unref is not a function` ✗（实测踩过）。 */

/* ---------- 取真页面 + 真数据 ---------- */
const html = await (await fetch(base + '/filmflow/project')).text();
const state = await (await fetch(base + '/filmflow/state')).json();

const mm = html.match(/<script>([\s\S]*?)<\/script>/);
if (!mm) { console.log('✗ 页面里找不到 <script>'); process.exit(1); }
// 把关心的函数暴露出来，再跑
const js = mm[1] + '\n;globalThis.__F = { drawFeed: drawFeed, drawHead: drawHead, drawExtras: drawExtras, draw: draw, load: load };';

/**
 * ★ **严格 fetch 桩** —— 记录页面真实请求的每个 URL，并按 URL 返回对应的数据。
 *
 * 之前的桩**无视 URL 一律返回 state** ✗ ⇒ 页面里任何"请求打错了"的 bug
 * 都会被它掩盖过去，"通过"是假的 ✓（这正是我上一轮的错）。
 *
 * 现在：URL 带 root 的按 root 过滤 ✓；不认识的 URL 明确报出来 ✓。
 */
const HIT = [];
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  HIT.push((opts && opts.method ? opts.method + ' ' : 'GET ') + u);
  const ok = (v) => ({ ok: true, status: 200, json: async () => v, text: async () => JSON.stringify(v) });
  const no = (code, msg) => ({ ok: false, status: code, json: async () => ({ ok: false, error: msg }), text: async () => msg });

  if (u.includes('/filmflow/state')) {
    // 页面若按 root 过滤，这里就照做 —— 跟真宿主一样
    const q = u.match(/[?&]root=([^&]*)/);
    if (q) {
      const want = decodeURIComponent(q[1]).toLowerCase();
      const one = state.projects.filter((x) => String(x.root).toLowerCase() === want);
      if (!one.length) return no(404, 'root 不在已发现的项目里');
      return ok({ projects: one });
    }
    return ok(state);
  }
  if (u.includes('/filmflow/proposals')) return ok({ proposals: [] });
  if (u.includes('/filmflow/agent')) return ok({ ok: true });
  if (u.includes('/filmflow/')) return ok({ ok: true });
  return no(404, '我的桩不认识这个 URL：' + u);
};
// ★ 数据都取完了，这时才把定时器换成桩（页面脚本里有轮询，别让它真的跑起来）
globalThis.setTimeout = () => 0;
globalThis.setInterval = () => 0;

const p = state.projects.find((x) => String(x.title || '').includes(want));
if (!p) { console.log('✗ 没找到项目：' + want + '　有的是：' + state.projects.map((x) => x.title).join(' / ')); process.exit(1); }

try {
  new Function('ROOT', 'post', 'load', js)(p.root, () => Promise.resolve({}), () => Promise.resolve());
} catch (e) {
  console.log('✗ 页面脚本求值就抛了：' + e.message);
  process.exit(1);
}

/* ---------- 数据概况 ---------- */
const who = {};
for (const x of p.feed || []) who[x.who] = (who[x.who] || 0) + 1;
const role = {};
for (const x of p.agentMsgs || []) role[x.role] = (role[x.role] || 0) + 1;
console.log('项目：' + p.title);
console.log('  feed 条数      = ' + (p.feed || []).length + '　who 分布 = ' + JSON.stringify(who));
console.log('  agentMsgs 条数 = ' + (p.agentMsgs || []).length + '　role 分布 = ' + JSON.stringify(role));
if ((p.feed || []).length) {
  console.log('  feed 前 6 条（who / at / 开头）:');
  for (const x of p.feed.slice(0, 6)) {
    console.log('    ' + String(x.who).padEnd(6) + String(x.at || '').slice(11, 19) + '  ' + String(x.text || '').replace(/\n/g, ' ').slice(0, 60));
  }
}

/* ---------- 跑 drawFeed，dump 顺序 ---------- */
globalThis.__F.drawFeed(p);
const host = document.getElementById('lfeed');
function walk(n, d, out) {
  if (d > 6) return;
  const cls = (n.className || '') + '';
  const t = (n._t || '').trim();
  /* ⚠️ 必须**同时**读 textContent(_t) 和 innerHTML(_h) ——
   *   assistant 的正文是走 `d.innerHTML = md(m.text)` 塞进去的，
   *   只读 _t 会把它的回答全漏掉，看起来像"一个字都没画" ✗（我踩过）。 */
  const h = (n._h || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const show = (t || h).slice(0, 70);
  if (show) out.push({ cls: cls, text: show, kind: t ? 'text' : 'html' });
  for (const c of n.children || []) walk(c, d + 1, out);
}
const out = [];
walk(host, 0, out);
console.log('');
console.log('=== drawFeed 实际画出来的顺序（共 ' + out.length + " 个文本节点）===");
out.slice(0, 45).forEach((x, i) => console.log('  ' + String(i).padStart(2) + ' | ' + (x.cls || '-').padEnd(10) + ' | ' + x.text));
if (out.length > 45) console.log('  … 还有 ' + (out.length - 45) + ' 个');

/* ---------- 跑真正的入口路径 load() → draw()，抓运行期错误 ---------- */
console.log('');
console.log('=== 走真入口 load() → draw() ===');
try {
  const host2 = document.getElementById('lfeed');
  host2.children = [];
  await globalThis.__F.load();
  const out2 = [];
  walk(host2, 0, out2);
  console.log('  load 之后 #lfeed 里有 ' + out2.length + ' 个文本节点');
  out2.slice(0, 8).forEach((x) => console.log('    | ' + (x.cls || '-').padEnd(10) + ' | ' + x.text.slice(0, 60)));
  console.log('  ⇒ ' + (out2.length ? '真入口路径也能画出内容 ✓' : '★ 真入口路径什么都没画出来 ✗✗'));
  console.log('');
  console.log('=== 页面真实请求过的 URL（' + HIT.length + ' 个）===');
  HIT.forEach((x) => console.log('  ' + x));
} catch (e) {
  console.log('  ★ load()/draw() 抛了：' + e.message);
}

/* ---------- 关键判断 ---------- */
const firstUser = out.findIndex((x) => /lrow-u|bub/.test(x.cls));
const firstAgent = out.findIndex((x) => /lrow-a/.test(x.cls));
console.log('');
console.log('=== 结论 ===');
console.log('  第一个用户气泡在第 ' + firstUser + ' 位');
console.log('  第一个 agent 回复在第 ' + firstAgent + ' 位');
console.log('  ⇒ ' + (firstAgent >= 0 && firstUser > firstAgent ? '顺序正常（agent 回复在前）✓' : firstUser >= 0 && firstAgent < 0 ? '★ 只有用户气泡、没有 agent 回复 ✗' : firstUser >= 0 && firstUser < firstAgent ? '★ 用户气泡排在 agent 回复之前 ✗✗' : '（没找到气泡）'));

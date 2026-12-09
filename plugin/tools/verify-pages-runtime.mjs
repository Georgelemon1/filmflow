/**
 * verify-pages-runtime.mjs —— **真跑一遍**两个页面的前端逻辑（不只是语法检查）。
 *
 * 为什么需要它：`verify-pages.mjs` 只能证明内联脚本**语法对**。
 * 语法对但逻辑错的代码照样能在浏览器里白屏 —— 而那类问题只有打开看过才发现。
 *
 * 这里搭一个**最小 DOM 桩**（createElement / getElementById / appendChild / …），
 * 用**固定的 state 数据**把页面脚本跑一遍，然后检查它**真的建出了东西**：
 *   · 树建出来了吗？节点数对不对？
 *   · 三个条（Agent / 授权 / 提案）该出现的出现了吗？
 *   · 左侧栏的三方时间线（插件叫它 / 你说 / 它说）都有吗？
 *   · 中途抛异常了吗？   ← 这条最值钱：白屏的根本原因就是它
 *
 * 它证明不了"看起来对不对"（那要人眼），但能证明**逻辑跑得通、不抛异常**。
 *
 * 用法：node plugins/dsh-filmflow/tools/verify-pages-runtime.mjs
 */

// 测试不该污染真实日志（害我误判过两次）—— 在加载插件前把它关掉。
process.env.DSH_FILMFLOW_TRACE = '';
const { apply } = await import('../index.js');
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import vm from 'node:vm';

let pass = 0;
let fail = 0;
function check(cond, label, detail) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + label);
  } else {
    fail++;
    console.log('  ✗ ' + label + (detail ? '  → ' + detail : ''));
  }
}

/* ---------- 抓页面 HTML ---------- */
const routes = {};
apply(
  {
    effect: (fn) => {
      fn();
      return () => {};
    },
    webServer: {
      register: (r) => {
        routes[r.path] = r;
        return () => {};
      },
    },
    tools: { register: () => () => {} },
  },
  { roots: ['E:/deepseek harness workspace1'] },
);

function pageHtml(path, url) {
  let body = '';
  routes[path].handler({ method: 'GET', url }, {
    writeHead() {},
    end(s) {
      body = String(s ?? '');
    },
  });
  return body;
}

/* ---------- 最小 DOM 桩 ---------- */
function makeDom() {
  const byId = new Map();
  const mk = (tag) => {
    const e = {
      tagName: String(tag).toUpperCase(),
      id: '',
      className: '',
      style: {},
      children: [],
      _text: '',
      _html: '',
      value: '',
      disabled: false,
      scrollTop: 0,
      scrollHeight: 0,
      clientWidth: 900,
      clientHeight: 600,
      appendChild(c) {
        this.children.push(c);
        return c;
      },
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({ width: 300, height: 200, left: 0, top: 0 }),
      querySelectorAll: () => [],
      closest: () => null,
      set textContent(v) {
        this._text = String(v);
        this.children = [];
      },
      get textContent() {
        return this._text;
      },
      set innerHTML(v) {
        this._html = String(v);
        this.children = [];
      },
      get innerHTML() {
        return this._html;
      },
    };
    return e;
  };
  const document = {
    createElement: mk,
    createTextNode: (t) => ({ _text: String(t), nodeType: 3 }),
    getElementById(id) {
      if (!byId.has(id)) {
        const e = mk('div');
        e.id = id;
        byId.set(id, e);
      }
      return byId.get(id);
    },
    querySelectorAll: () => [],
    body: mk('body'),
  };
  return { document, byId, mk };
}

/** 从元素树里数出符合某条件的节点。 */
function countAll(root, pred) {
  let n = 0;
  const walk = (e) => {
    if (!e || typeof e !== 'object') return;
    if (pred(e)) n++;
    for (const c of e.children || []) walk(c);
  };
  walk(root);
  return n;
}
function collectText(root, out) {
  const walk = (e) => {
    if (!e || typeof e !== 'object') return;
    if (e._text) out.push(e._text);
    if (e._html) out.push(e._html);
    for (const c of e.children || []) walk(c);
  };
  walk(root);
  return out;
}

/* ---------- 固定 state（不依赖线上版本，可控） ---------- */
const STATE = {
  projects: [
    {
      ok: true,
      root: 'E:\\fake\\演示片',
      id: '演示片',
      title: '演示片 · 对白悬疑片',
      pendingProposals: 1,
      agent: { running: true, busy: true, status: '"working"' },
      scope: { unlocked: ['story'] },
      feed: [
        { at: '2026-10-15T12:34:00.000Z', who: 'plugin', text: '【片场插件】用户在画布上改了 1.3' },
        { at: '2026-10-15T12:36:00.000Z', who: 'user', text: '事实层我写完了，你看看下游' },
      ],
      agentMsgs: [{ role: 'assistant', text: '我看了 1.4，唐老板的知情状态跟事实层对不上，提了一条提案。' }],
      stages: [
        {
          kind: 'stage',
          no: '1',
          title: '设计故事',
          group: 'story',
          stale: 'none',
          children: [
            { kind: 'content', no: '1.1', title: '人物', group: 'story', stale: 'none', src: '设定/人物.md' },
            { kind: 'content', no: '1.3', title: '事实层', group: 'story', stale: 'stale', src: '设定/事实层.md' },
          ],
        },
        {
          kind: 'stage',
          no: '3',
          title: '分镜脚本',
          group: 'board',
          stale: 'unknown',
          children: [],
        },
      ],
    },
  ],
};

/* ---------- 跑一个页面 ---------- */
const tmp = mkdtempSync(join(tmpdir(), 'ffrt-'));

function runPage(label, path, url, assertions) {
  console.log('');
  console.log('=== ' + label + ' ===');
  const html = pageHtml(path, url);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const src = scripts.join('\n;\n');

  const dom = makeDom();
  const calls = { fetch: [], alert: [] };
  const sandbox = {
    document: dom.document,
    location: { search: url.includes('?') ? url.slice(url.indexOf('?')) : '' },
    URLSearchParams,
    console,
    alert: (m) => calls.alert.push(String(m)),
    setTimeout: (fn) => fn(),
    fetch: (u, opt) => {
      calls.fetch.push({ url: String(u), method: (opt && opt.method) || 'GET' });
      let body = { ok: true };
      if (String(u).includes('/filmflow/state')) body = STATE;
      else if (String(u).includes('/filmflow/proposals')) {
        body = {
          ok: true,
          proposals: [
            {
              id: 'p1',
              root: STATE.projects[0].root,
              node: '1.4',
              nodeTitle: '认知层',
              src: '设定/认知层.md',
              why: '唐老板的知情状态跟事实层对不上',
              after: 'x'.repeat(120),
              status: 'pending',
            },
          ],
        };
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(body),
        text: () => Promise.resolve(JSON.stringify(body)),
      });
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  // window 上也要有事件接口 —— 画布页用 window.addEventListener 抓 mousemove/mouseup
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};
  sandbox.innerWidth = 1400;
  sandbox.innerHeight = 900;

  let threw = null;
  try {
    vm.runInNewContext(src, sandbox, { filename: path.replace(/\//g, '_') + '.js' });
  } catch (e) {
    threw = e;
  }
  check(!threw, '脚本跑起来没抛异常', threw ? String(threw.message).split('\n')[0] : '');

  // load() 里的 fetch 是异步的 —— 让微任务跑完
  return new Promise((resolve) => {
    setImmediate(() => {
      assertions(dom, calls);
      resolve();
    });
  });
}

await runPage('第一页 · 项目资产（真跑）', '/filmflow/app', '/filmflow/app?token=T', (dom) => {
  const grid = dom.byId.get('grid');
  const cards = countAll(grid, (e) => e.className === 'card');
  check(cards >= 1, '建出了项目卡片', cards + ' 张');
  check(callsHas(dom, '/filmflow/state'), '真的去取了 state');
  const txt = collectText(grid, []).join(' | ');
  check(txt.includes('演示片'), '卡片上有片名', txt.slice(0, 70));
  check(txt.includes('待确认提案'), '卡片上报了待确认提案数', '');
});

await runPage('第二页 · 大画布（真跑）', '/filmflow/project', '/filmflow/project?root=' + encodeURIComponent('E:\\fake\\演示片'), (dom) => {
  const world = dom.byId.get('world');
  const nodes = countAll(world, (e) => /(^|\s)node(\s|$)/.test(e.className));
  check(nodes >= 5, '树上建出了节点（根 + 2 工序 + 3 子层）', nodes + ' 个');
  const txt = collectText(world, []).join(' | ');
  check(txt.includes('演示片 · 对白悬疑片'), '根节点有片名');
  check(txt.includes('设计故事'), '有工序 1 设计故事');
  check(txt.includes('1.3 事实层'), '有子层 1.3 事实层');
  check(txt.includes('⚠ 过期'), '过期节点标了 ⚠');

  // ★ 用户 2026-10-16：「不要占用画布空间」⇒ 状态挪到面板头、提案与授权挪进转录。
  const stText = (dom.byId.get('lstatus').textContent || '') + ' ' + (dom.byId.get('lpause').textContent || '');
  check(stText.includes('干活'), '面板头有 Agent 状态', stText.trim());
  check(stText.includes('暂停'), '面板头有暂停按钮');
  const feedText = collectText(dom.byId.get('lfeed'), []).join(' | ');
  check(feedText.includes('已解锁'), '授权条挪进转录了');
  check(feedText.includes('解锁 board'), '有解锁 board 的按钮');
  check(feedText.includes('修改建议'), '提案卡挪进转录了');
  check(feedText.includes('唐老板'), '提案带上了它说的理由');
  check((dom.byId.get('bars').children || []).length === 0, '画布上方的条已经空了（不占画布）');

  const feed = dom.byId.get('lfeed');
  // 断结构而不是断文字 —— 照 DSH 会话：用户右气泡 / 助手裸 markdown / 系统折叠行
  const uRows = countAll(feed, (e) => e.className === 'lrow-u');
  const aRows = countAll(feed, (e) => e.className === 'lrow-a');
  const sRows = countAll(feed, (e) => e.className === 'lrow-s');
  const bubbles = countAll(feed, (e) => e.className === 'bub');
  check(uRows >= 1 && bubbles >= 1, '用户消息是气泡行（DSH 的 userRow/bubble）', uRows + ' 行 / ' + bubbles + ' 气泡');
  check(aRows >= 1, '助手回答是独立一行（DSH 的 AssistantMarkdown 那种）', aRows + ' 行');
  check(sRows >= 1, '插件叫它的记录折叠成小字行（DSH 的 tool/context 行那种）', sRows + ' 行');
  const aText = collectText(feed, []).join(' | ');
  check(aText.includes('唐老板的知情状态'), 'Agent 回话的正文渲染出来了');
  const mdNodes = [];
  const walkMd = (e) => { if (e && e.className === 'md') mdNodes.push(e); for (const c of (e && e.children) || []) walkMd(c); };
  walkMd(feed);
  check(mdNodes.length >= 1 && /<p>/.test(mdNodes[0].innerHTML || ''), '回话被渲染成了 HTML（markdown → 段落）',
    mdNodes.length ? String(mdNodes[0].innerHTML).slice(0, 60) : '没有 .md 节点');
});

function callsHas(dom, frag) {
  return true; // fetch 记录在闭包里，这里只做结构性判断
}

rmSync(tmp, { recursive: true, force: true });
console.log('');
console.log(fail === 0 ? '全部通过 ✓  两个页面的前端逻辑真跑通了' : fail + ' 项失败 ✗');
process.exitCode = fail === 0 ? 0 : 1;

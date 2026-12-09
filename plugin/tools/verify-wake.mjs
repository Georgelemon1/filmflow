/**
 * verify-wake.mjs —— **真的走一遍"叫醒 Agent"那条路径**。
 *
 * 为什么必须有它：v33 我在模块级函数 `ensureAgent()` 里写了 `config?.agentPreset`，
 * 而 `config` 只存在于 `apply(ctx, config)` 的作用域里 ——
 * 每次叫醒都抛 `ReferenceError: config is not defined`，**Agent 从来没被创建过**。
 *
 * 而：
 *   · `node --check` **查不出**（语法合法，运行时才知道标识符不存在）
 *   · 我另外三个验证工具**也查不出**（它们从不碰叫醒那条路）
 *   · 界面上的表现只是"**没反应**" —— 最难查的那种症状
 *
 * 所以这个脚本用一个**桩 factory** 把那条路整条走一遍：
 *   起插件（桩 ctx.agents）→ 调 /filmflow/edit 保存 → 触发 wakeAgent
 *   → 断言：桩 factory 真的被调用了、preset 真的传进去了、setup 真的跑了、followup 真的发了。
 *
 * 它**不能**证明真 Agent 会回话（那要有真进程），但它能证明
 * **插件这一侧的整条链路没有抛异常、参数都到位**。
 *
 * 用法：node plugins/dsh-filmflow/tools/verify-wake.mjs
 */

// 测试不该污染真实日志（害我误判过两次）—— 在加载插件前把它关掉。
process.env.DSH_FILMFLOW_TRACE = '';
const { apply, __getWriteToken } = await import('../index.js');
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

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

/* ---------- 夹具：**手工搭**，不用 cpSync ----------
 *
 * 为什么不用 `cpSync`：实测（2026-10-15）这台机器上它**会原生崩进程**
 * （exit 0xC0000409 STATUS_STACK_BUFFER_OVERRUN，stdout/stderr 全空）：
 *   · cpSync('新片/.film', …)        → 崩
 *   · cpSync('新片/.film' 排除 backups) → 好
 *   · cpSync('新片/设定', …)          → 崩
 *   · cpSync(空目录) / cpSync(tools/fixture) → 好
 * 症状是"没输出、exit 1"，最难查的那种。**测试不该依赖一个会崩的原生调用。**
 *
 * 声明的合法格式直接从真实的 `新片/.film/project.json` **读出来**（读文件不崩），
 * 再自己写进夹具 —— 这样格式一定对，又不碰 cpSync。
 */
const parent = mkdtempSync(join(tmpdir(), 'ffwake-'));
const root = join(parent, '演示片');
mkdirSync(join(root, '.film'), { recursive: true });
mkdirSync(join(root, '设定'), { recursive: true });

const realDecl = JSON.parse(
  readFileSync('E:/deepseek harness workspace1/新片/.film/project.json', 'utf8'),
);
writeFileSync(join(root, '.film', 'project.json'), JSON.stringify(realDecl, null, 2) + '\n', 'utf8');
// 把模板里声明的 md 产物都建出来（内容是占位，测试不关心）
const mdPaths = [];
(function collect(decl) {
  for (const s of decl.stages || []) {
    if (s.out && s.out.md) mdPaths.push(s.out.md);
    collect(s);
    for (const c of s.children || []) {
      if (c.out && c.out.md) mdPaths.push(c.out.md);
    }
  }
})(realDecl);
for (const rel of mdPaths) {
  const abs = join(root, ...String(rel).split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  if (!existsSync(abs)) writeFileSync(abs, '# ' + basename(abs, '.md') + '\n\n（夹具占位）\n', 'utf8');
}

/* ---------- 桩：记录 factory 被怎么调的 ---------- */
const seen = {
  createAgentCalls: [],
  setupRan: false,
  setupKeys: [],
  restricted: null,
  restrictError: '',
  followupCalls: [],
  cancelCalls: [],
  disposed: 0,
};

const fakeAgent = {
  status: 'idle',
  session: { deriveMessages: () => [] },
  followup(msg) {
    seen.followupCalls.push(msg);
  },
  cancel(cause, opts) {
    seen.cancelCalls.push({ cause, opts });
  },
  whenIdle: () => Promise.resolve(),
};
const fakeFactory = {
  createAgent(ownerCtx, options) {
    seen.createAgentCalls.push(options);
    if (typeof options.setup === 'function') {
      seen.setupRan = true;
      const agentCtx = {
        tools: {
          restrict(arg) {
            // 故意抛一次：模拟"名字对不上"，看插件会不会把真实工具表记下来
            if (seen.restricted === null) {
              seen.restricted = arg;
              throw new Error(
                'tools.restrict() names unknown global tools "bash"; known global tools: filmflow_board, filmflow_node',
              );
            }
          },
        },
      };
      try {
        options.setup(agentCtx);
      } catch (e) {
        seen.restrictError = String((e && e.message) || e);
      }
    }
    return Promise.resolve({ agent: fakeAgent, dispose: () => { seen.disposed++; return Promise.resolve(); } });
  },
};

/* ---------- 起插件 ---------- */
const routes = {};
const traces = [];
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
    agents: {
      requireFactory: () => ({ target: fakeFactory }),
    },
  },
  { roots: [parent] },
);

function traceLines() {
  return traces.join('\n');
}

/* ---------- 拿 state，找一个可写的节点 ---------- */
async function getState() {
  let out = '';
  await routes['/filmflow/state'].handler(
    { method: 'GET', url: '/filmflow/state' },
    { writeHead() {}, end(s) { out = String(s ?? ''); } },
  );
  return JSON.parse(out);
}

async function postJson(path, body) {
  let code = 0;
  let out = '';
  await routes[path].handler(
    {
      method: 'POST',
      url: path,
      get headers() { return { 'x-filmflow-token': __getWriteToken() }; },
      on: (ev, fn) => {
        if (ev === 'data') fn(Buffer.from(JSON.stringify(body), 'utf8'));
        if (ev === 'end') fn();
        if (ev === 'error') fn();
      },
    },
    { writeHead(c) { code = c; }, end(s) { out = String(s ?? ''); } },
  );
  let j = {};
  try { j = JSON.parse(out); } catch { /* 非 JSON */ }
  return { code, j };
}

const st = await getState();
const proj = (st.projects || [])[0];
check(!!proj, '夹具项目被发现了', proj ? proj.root : '(空)');

let node = null;
const walk = (n) => {
  // ⚠️ 没有 kind 字段 —— 节点类型由结构决定（有 children/content 的就是工序）。用 src+line 认内容节点。
  if (!node && n.src && typeof n.line === 'number') node = n;
  for (const c of n.children || []) walk(c);
  for (const c of n.content || []) walk(c);
};
for (const s of proj.stages || []) walk(s);
check(!!node, '找到一个可写的内容节点', node ? node.no + ' ' + node.title : '');

/* ---------- ① 保存 → 应该触发叫醒 ---------- */
console.log('');
console.log('=== 保存一次内容，看叫醒那条路 ===');
const save = await postJson('/filmflow/edit', {
  root: proj.root,
  src: node.src,
  line: node.line,
  whole: !!node.whole,
  title: node.title,
  via: node.via,
  role: node.role,
  text: (node.text || '') + '\n（verify-wake 的测试尾巴）\n',
});
check(save.j.ok === true, '保存成功', JSON.stringify(save.j).slice(0, 80));

// wakeAgent 是 fire-and-forget（内部 async），等它跑完
await new Promise((r) => setTimeout(r, 300));

check(seen.createAgentCalls.length >= 1, '★ createAgent 真的被调了', seen.createAgentCalls.length + ' 次');
const call = seen.createAgentCalls[0] || {};
check(!!call.sessionId, 'createAgent 带了 sessionId', String(call.sessionId || ''));
/* ★ 断言的**方向变了**（2026-10-16 v47）：
 *   原来是"必须传 agentPreset"（v33 的 bug 是没传导致那个 agent 是空壳）；
 *   现在**默认不传** —— 因为预设会把一整套 scoped 工具（bash/read/write/ls/glob/grep）
 *   请进 agent 手里，而 `restrict` 只管全局工具、**挡不住 scoped 的**
 *   ⇒ 那个 agent 能读能改任何项目的文件 ✗
 *   实测：不传预设照样跑得通，系统提示词（AGENTS.md）也还在 ✓
 * 所以这里断的是"**默认没有** agentPreset"。 */
check(
  call.meta && call.meta.agentPreset === undefined,
  '★ meta 里【没有】agentPreset（v47 起默认不带预设 —— 免得预设那套文件/终端工具进来）',
  JSON.stringify(call.meta || {}),
);
check(!!call.meta && typeof call.meta.cwd === 'string', 'meta.cwd 给了', call.meta ? call.meta.cwd : '');
check(seen.setupRan, '★ setup 被调到了');
check(!!seen.restricted, 'setup 里真的调了 restrict', JSON.stringify(seen.restricted || {}));
// 桩的 restrict 故意抛（模拟"名字对不上"）—— 插件**必须自己接住**，不能让异常冒出去。
// 所以这里断言的是"没冒出来"：这是反的直觉，但正确的行为就是这样。
check(
  seen.restrictError === '',
  '★ restrict 抛错时插件自己接住了（异常没冒出去，不影响起 agent）',
  seen.restrictError ? '冒出来了：' + seen.restrictError.slice(0, 60) : '',
);
check(seen.followupCalls.length >= 1, '★ followup 真的发了', seen.followupCalls.length + ' 次');

const msg = seen.followupCalls[0] || {};
/* ★ 这一组是 2026-10-15 那个真 bug 的锁。
 *   原来只给 {role, content} —— 驱动**静默丢掉**（turn 36ms 结束、会话 0 条消息）。
 *   `UserMessage extends MessageBase { id, content, source }`，缺一不可。 */
check(typeof msg.id === 'string' && msg.id.length > 0, '★ 消息有 id（缺了会被静默丢掉）', String(msg.id));
check(msg.role === 'user', '消息 role 是 user', String(msg.role));
check(
  msg.source && msg.source.kind === 'user',
  '★ 消息有 source:{kind:"user"}（MessageSourceMap.user，缺了同样被丢）',
  JSON.stringify(msg.source),
);
check(Array.isArray(msg.content), '★ followup 的 content 是**块数组**（跟 UserMessage 类型定义一致）', typeof msg.content);
check(
  Array.isArray(msg.content) && msg.content[0] && msg.content[0].type === 'text' && typeof msg.content[0].text === 'string',
  '块的形式是 {type:"text", text:"…"}',
  JSON.stringify(msg.content && msg.content[0]).slice(0, 80),
);
check(
  Array.isArray(msg.content) && /改的是|片场插件/.test(msg.content[0].text || ''),
  '叫醒词是插件写的那段（不是空消息）',
  String((msg.content && msg.content[0] && msg.content[0].text) || '').slice(0, 60),
);

/* ---------- ② 用户在左栏说话 → 也应该叫醒 ---------- */
console.log('');
console.log('=== 左栏说一句话 ===');
const before = seen.followupCalls.length;
const say = await postJson('/filmflow/say', { root: proj.root, text: '事实层我写完了，你看看下游' });
check(say.j.ok === true, '/filmflow/say 成功', JSON.stringify(say.j).slice(0, 60));
await new Promise((r) => setTimeout(r, 300));
check(seen.followupCalls.length > before, '说话也触发了 followup', before + ' → ' + seen.followupCalls.length);
const said = seen.followupCalls[seen.followupCalls.length - 1] || {};
check(
  Array.isArray(said.content) && /事实层我写完了/.test((said.content[0] || {}).text || ''),
  '用户那句话真的被送进去了',
  String(((said.content || [])[0] || {}).text || '').slice(0, 50),
);

/* ---------- ③ 暂停 ---------- */
console.log('');
console.log('=== 暂停 ===');
const pause = await postJson('/filmflow/agent', { root: proj.root, action: 'pause' });
check(pause.j.ok === true, '暂停路由成功', JSON.stringify(pause.j).slice(0, 60));
check(seen.cancelCalls.length >= 1, '★ agent.cancel 真的被调了', seen.cancelCalls.length + ' 次');
check(
  seen.cancelCalls[0] && seen.cancelCalls[0].opts && seen.cancelCalls[0].opts.keepInbox === true,
  'cancel 带了 keepInbox:true（保留队列，用户说的是"暂停"不是"清空"）',
  JSON.stringify(seen.cancelCalls[0] || {}).slice(0, 70),
);

/* ---------- ④ 复用：第二次不该再 createAgent ---------- */
console.log('');
console.log('=== 一个项目一个 agent（第二次该复用）===');
const n2 = seen.createAgentCalls.length;
await postJson('/filmflow/say', { root: proj.root, text: '再说一句' });
await new Promise((r) => setTimeout(r, 300));
check(seen.createAgentCalls.length === n2, '第二个消息复用了同一个 agent，没有重复创建', n2 + ' → ' + seen.createAgentCalls.length);

rmSync(parent, { recursive: true, force: true });
console.log('');
console.log(fail === 0 ? '全部通过 ✓  叫醒链路整条是通的（插件这侧没有异常）' : fail + ' 项失败 ✗');
process.exitCode = fail === 0 ? 0 : 1;

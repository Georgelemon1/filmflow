// 片场 · 浏览器半边
//
// ══ 这是什么 ══════════════════════════════════════════════════════════
//
// 一个**普通 DSH Web UI 的客户端插件**。它不是自建页面：DSH 官方的
// AppFrame（三栏框架）、Conversation（对话）、Composer（输入框）、
// Tool 卡片、思考链、流式输出 —— 全部照旧由官方包渲染，本插件只往槽位里加东西：
//
//   1. `sidebar` 槽放一条 **56px 控制条**（项目菜单 / 节点）—— **不是侧边栏**：
//      没有"新会话"、没有会话列表（一个项目只绑一个会话）
//   2. `main`/`projects` = **项目菜单**（第一个页面）
//   3. `main`/`canvas`   = **工作台**：左画布、右官方会话框
//   4. `shell.overlay`/`filmflow.dock` = 待确认提案面板（钉在会话框一侧；
//      内联 `tool.call.toolview` 卡已停用 —— 它被折叠进「已调用的工具」步骤里，用户找不到）
//
// 用户 2026-10-20 定的页面流（原话）：
//   「第一个页面是项目菜单，点进项目之后是画布，右边栏是 Agent 会话框。
//     一个项目绑定一个会话，因此项目里的 Agent 只要图一的这个会话框，
//     不要图 2 会话框旁边的项目选择侧边栏。」
//
// 右边那个会话框**不是重写的**：一句
//   renderSlot('main', {}, { entryKey: 'conversation' })
// 就是官方渲染对话的方式（ui-layout 的 MainPanel 干的正是这一句）。
//
// 另一条用户定的开发逻辑（2026-10-20）：
//   「给一个普通的 dsh 加上一些特定的功能，然后再去掉一些特定的功能」
//   —— 而不是「在某个程序上再加一个类似 dsh 的会话框」。
//
// ══ 为什么能不用构建 ══════════════════════════════════════════════════
//
// DSH 的客户端模块系统是 lazy-CJS：`window.__ModuleLoader__.load({id,factory})`
// 只登记工厂，`require(...)` 走平台种子表
// （react / react-dom / @deepseek-ai/cordis / dsh-client-ui-slots /
//   dsh-client-ui-primitives / dsh-client-store / dsh-client-ui-dockkit / zod …）。
// ⇒ 手写这个文件即可，不需要 tsdown / 不需要 node_modules。
//   （机制见 @deepseek-ai/dsh-client-modules 的 README「Lazy-CJS model」）

/*
 * 品牌（R60，2026-10-30）：窗口/标签页标题不出现「DeepSeek Harness」。
 *
 * 页面标题由官方 web app 写成「会话名 — DeepSeek Harness」；Electron 主进程另外
 * 拦了 page-title-updated（见 desktop/main.js），这里是**浏览器直开时的兜底**：
 * 把后缀换成「片场」，并在标题被改写时持续纠正。
 */
(function fixFilmflowTitle() {
  const clean = () => {
    const t = String(document.title || "");
    let next = t;
    if (/^DeepSeek\s*Harness\s*$/i.test(t.trim())) next = "片场";
    else next = t
      .replace(/\s*[—\-|·]\s*DeepSeek\s*Harness\s*$/i, " — 片场")
      .replace(/\s*[—\-|·]\s*Harness\s*$/i, " — 片场");
    if (next !== t) document.title = next;
  };
  try {
    clean();
    const titleEl = document.querySelector("title");
    if (titleEl) new MutationObserver(clean).observe(titleEl, { childList: true, characterData: true, subtree: true });
    new MutationObserver(clean).observe(document.head, { childList: true, subtree: true });
  } catch { /* 忽略 */ }
})();

window.__ModuleLoader__.load({
	id: "dsh-filmflow-ui",
	factory: (require) => {

/** 客户端 → 宿主日志（/filmflow/diag → filmflow-trace.log）。点一下没反应时靠它读栈。 */
function ccDiag(msg) {
  try {
    fetch("/filmflow/diag", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ msg: "[客户端] " + msg, src: "client-plugin" }),
    }).catch(() => { /* 记不上就算了 */ });
  } catch { /* 忽略 */ }
}
try {
  window.addEventListener("error", (ev) => ccDiag("未捕获异常：" + String((ev && ev.message) || "") + " @" + String((ev && ev.filename) || "") + ":" + String((ev && ev.lineno) || "")));
  window.addEventListener("unhandledrejection", (ev) => { const r = ev && ev.reason; ccDiag("未处理拒绝：" + String((r && (r.stack || r.message)) || r)); });
} catch { /* 环境不对就跳过 */ }

/* ══ 剪辑节点（2026-11-30 用户定）══════════════════════════════════════════
 *
 * 口径（用户的话，别改）：
 *   · 分镜表、单元、素材都是现成的 —— **不做任何分析**，点「导入分镜」直接排轨；
 *   · 一半单元只有一个镜：单镜直接落轨，**只拆多镜单元**（按镜数均分，切点可拖）；
 *   · 顺序锁死（真源是分镜表）；剪辑是合成工具，**不归 agent 管**。
 *
 * 这是画布上的**一个节点**（不是新页面、不是侧栏入口），节点可以很宽。
 * 交互要点：
 *   · 节点内部的 mousedown/click/wheel 全部 stopPropagation —— 画布的
 *     「左键拖=平移」「滚轮=缩放」不许抢这里的手势；
 *   · 拖片段两端 = trim；两个同源相邻片段之间的那条缝是**共用切点**，拖它两边一起动；
 *   · 播放头 + 「✂ 切」= 在播放头处把一段切成两段（拆多镜单元的兜底手段）。
 */

const EDIT_NODES = new Map(); // root → element（同一个 root 只建一次，避免状态被重画冲掉）

function ensureEditCss() {
  if (document.getElementById('ff-edit-css')) return;
  const st = document.createElement('style');
  st.id = 'ff-edit-css';
  st.textContent = `
.ff-edit{padding:0;display:flex;flex-direction:column;gap:0;min-width:0;background:#0b0b0d;overflow:hidden}
.ff-edit-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;padding:6px 8px;border-bottom:1px solid rgba(255,255,255,.08)}
.ff-edit-bar .b{font:inherit;font-size:12px;color:#d8d8dd;background:#1a1a1f;border:1px solid rgba(255,255,255,.14);border-radius:5px;padding:3px 9px;cursor:pointer}
.ff-edit-bar .b:hover{background:#24242b;color:#fff}
.ff-edit-bar .b.on{background:#2d2d36;color:#fff;border-color:rgba(255,255,255,.3)}
.ff-edit-bar .b:disabled{opacity:.4;cursor:default}
.ff-edit-bar .sp{flex:1}
.ff-edit-main{display:flex;gap:8px;padding:8px;align-items:flex-start;flex-wrap:wrap}
.ff-edit-left{width:392px;flex:none;display:flex;flex-direction:column;gap:4px}
.ff-edit-prev{width:392px;height:220px;background:#000;border-radius:6px;border:1px solid rgba(255,255,255,.12);overflow:hidden}
.ff-edit-prev video{width:100%;height:100%;object-fit:contain;display:block}
.ff-edit-trans{display:flex;align-items:center;gap:8px;font-size:11.5px;color:#9aa;font-variant-numeric:tabular-nums}
.ff-edit-trans .pb{font:inherit;font-size:12px;color:#ddd;background:#1a1a1f;border:1px solid rgba(255,255,255,.16);border-radius:5px;padding:2px 10px;cursor:pointer}
.ff-edit-trans .pb:hover{background:#24242b;color:#fff}
.ff-edit-insp{flex:1;min-width:180px;display:flex;flex-direction:column;gap:6px;font-size:11.5px;color:#b9b9c0}
.ff-edit-insp .hd{font-size:12px;color:#e6e6ea;font-weight:600}
.ff-edit-insp .kv{display:flex;gap:6px}
.ff-edit-insp .kv b{color:#8d8d96;font-weight:400;min-width:52px}
.ff-edit-insp .acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:2px}
.ff-edit-insp .b{font:inherit;font-size:11.5px;color:#d8d8dd;background:#1a1a1f;border:1px solid rgba(255,255,255,.14);border-radius:5px;padding:3px 8px;cursor:pointer}
.ff-edit-insp .b:hover{background:#24242b;color:#fff}
.ff-edit-msg{font-size:11px;color:#8a8f96;line-height:1.5;word-break:break-all}
.ff-edit-msg.err{color:#f85149}
.ff-edit-tl{display:flex;border-top:1px solid rgba(255,255,255,.08);background:#0e0e11;max-height:140px}
.ff-edit-gut{width:38px;flex:none;border-right:1px solid rgba(255,255,255,.08);font-size:10px;color:#7a7a84;text-align:center}
.ff-edit-gut .r0{height:20px}
.ff-edit-gut .rv{height:40px;line-height:40px}
.ff-edit-gut .ra{height:22px;line-height:22px}
.ff-edit-scroll{flex:1;overflow-x:auto;overflow-y:hidden;cursor:default}
.ff-edit-content{position:relative;padding:0 0 4px}
.ff-edit-ruler{position:relative;height:20px;border-bottom:1px solid rgba(255,255,255,.07)}
.ff-edit-tick{position:absolute;top:0;height:20px;border-left:1px solid rgba(255,255,255,.09);font-size:9.5px;color:#6f747c;padding-left:3px;line-height:20px;white-space:nowrap}
.ff-edit-row{position:relative;height:40px}
.ff-edit-row.a{height:22px}
.ff-edit-clip{position:absolute;top:3px;height:34px;box-sizing:border-box;border-radius:4px;
  background:linear-gradient(180deg,#33465f,#22303f);border:1px solid rgba(130,180,240,.45);
  color:#dfeaf8;font-size:10px;line-height:1.1;padding:3px 5px;overflow:hidden;user-select:none;
  box-shadow:inset 0 -14px 12px -12px rgba(0,0,0,.6)}
.ff-edit-clip .no{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ff-edit-clip .du{opacity:.55;font-size:9px;font-variant-numeric:tabular-nums}
.ff-edit-clip.sel{outline:2px solid #6aa8ff;outline-offset:-2px;background:linear-gradient(180deg,#3b5372,#26374a)}
.ff-edit-clip.est{border-style:dashed;border-color:rgba(255,214,102,.6)}
.ff-edit-clip.est .no::before{content:"";display:inline-block;width:4px;height:4px;border-radius:2px;background:#ffd666;margin-right:3px;vertical-align:middle}
.ff-edit-clip.miss{background:repeating-linear-gradient(45deg,#3a1d1d,#3a1d1d 6px,#2a1414 6px,#2a1414 12px);border-color:rgba(248,81,73,.55);color:#ffb3ae}
.ff-edit-clip.skip{width:14px;background:#1b1b20;border:1px dashed rgba(255,255,255,.4);color:#c9c9d0;padding:0;text-align:center}
.ff-edit-clip.skip .no{line-height:30px;font-size:10px}
.ff-edit-hand{position:absolute;top:0;width:7px;height:100%;cursor:ew-resize;z-index:3}
.ff-edit-hand.l{left:-3px}.ff-edit-hand.r{right:-3px}
.ff-edit-addmenu .b{font:inherit;font-size:11.5px;color:#d8d8dd;background:#1a1a1f;border:1px solid rgba(255,255,255,.14);border-radius:5px;padding:3px 8px;cursor:pointer}
.ff-edit-addmenu .b:hover{background:#24242b;color:#fff}
.ff-edit-ins{position:absolute;top:0;bottom:0;width:2px;background:#6aa8ff;pointer-events:none;z-index:6;box-shadow:0 0 6px rgba(106,168,255,.9)}
.ff-edit-play{position:absolute;top:0;bottom:0;width:1px;background:#ff4d4f;pointer-events:none;z-index:5}
.ff-edit-play::before{content:"";position:absolute;top:0;left:-4px;border:4px solid transparent;border-top-color:#ff4d4f}
.ff-edit-a1{position:absolute;top:3px;left:0;height:16px;border-radius:3px;background:rgba(255,255,255,.04);
  border:1px dashed rgba(255,255,255,.12);color:#5f646c;font-size:9.5px;line-height:16px;padding:0 6px;white-space:nowrap;overflow:hidden}
.ff-edit-empty{padding:16px 12px;color:#889;font-size:12px;line-height:1.7}
`;
  document.head.append(st);
}

/** 挂一个剪辑节点到画布（同一个 root 复用同一个 DOM，状态不被重画冲掉）。 */
function mountEditNode(root) {
  const key = String(root || '');
  if (EDIT_NODES.has(key)) return EDIT_NODES.get(key);
  let el0;
  try {
    el0 = buildEditNode(key);
  } catch (e) {
    const d = document.createElement('div');
    d.className = 'ff-node';
    d.textContent = '剪辑节点没建出来：' + String((e && e.message) || e);
    el0 = d;
  }
  /* 跟 stage 一样用 .ff-tree 包一层：画布的布局/连线都按这个结构找节点 */
  const wrap = document.createElement('div');
  wrap.className = 'ff-tree';
  /* 横向布局里 .ff-kids.row > .ff-tree 会被压成 320px —— 剪辑节点要按内容撑开 */
  wrap.style.width = 'auto';
  wrap.style.flex = '0 0 auto';
  /* .ff-kids 是 column + align-items:stretch，不写这行节点会被拉成整列宽（实测 1803px） */
  wrap.style.alignSelf = 'flex-start';
  wrap.append(el0);
  EDIT_NODES.set(key, wrap);
  try { ccDiag('[剪辑] 节点已挂载：' + key); } catch { /* 忽略 */ }


  return wrap;
}

function buildEditNode(root) {
  ensureEditCss();
  const mk = (tag, cls, txt) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  };
  const api = async (body) => {
    const tok = await (await fetch('/filmflow/token', { headers: { accept: 'application/json' } })).json();
    const r = await fetch('/filmflow/cut', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-filmflow-token': String((tok && tok.token) || '') },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
    return j;
  };
  const getJson = async (qs) => {
    const r = await fetch('/filmflow/cut?' + qs, { headers: { accept: 'application/json' } });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
    return j;
  };

  /* ── 状态 ─────────────────────────────────────────────────────────── */
  let T = { clips: [], fps: 24, size: [1920, 1080] };
  let pps = 32;          // 每秒多少像素（默认让 2 秒的镜 ≈ 64px，看得见镜号）
  let t = 0;
  let sel = -1;
  let playing = false;
  let raf = 0;
  let baseT = 0;
  let baseAt = 0;
  let vidIdx = -1;
  let undoStack = [];
  let redoStack = [];
  let saveT = 0;
  let jobTimer = 0;
  let job = null;
  let jobRunning = false;
  let wide = false;
  let dragMoveAt = -1;   // 拖动时目标插入位（-1 = 没在拖）
  let clipClip = null;   // 片段剪贴板（Ctrl+C / Ctrl+X 存这里）

  /* ── DOM ──────────────────────────────────────────────────────────── */
  const node = mk('div', 'ff-node edit');
  /*
   * 宽度跟着**画布可视区**走：节点固定 1200 在窄面板里会被裁掉右半边（实测 1536 屏上
   * 只能看到 60%），工具栏的「出片/定版/EDL」直接被切没。这里按 stage 可视宽度 ÷ 画布缩放算。
   */
  const fitNodeWidth = () => {
    if (!left || !prev) return;
    /* 2026-12-02：节点被摆到画布最右边之后，"右侧剩余空间"没有意义，按固定宽度 */
    if (node.dataset.farRight === '1') {
      node.style.width = (wide ? 1400 : 1100) + 'px';
      left.style.width = '392px';
      prev.style.width = '392px';
      prev.style.height = '221px';
      return;
    }
    const world = document.querySelector('.ff-world');
  /*
   * 悬停高亮（2026-12-02 用户）：「鼠标移到某个节点上方时，跟那个节点相关的线就要变成绿色」。
   * 委托挂在 world 上：mouseover 时找最近的 .ff-node[data-node-key]，
   * 把它的 key + 它下面所有节点（图片节点在这种结构里是子节点）的 key 收集起来，
   * 然后给 ff-links 里 data-node 命中的、ff-lines 里 data-from/data-to 命中的 path 加 .hl。
   */
  const FFN = '.ff-node[data-ffkey]';
  const hlClear = () => {
    if (!world) return;
    for (const p of world.querySelectorAll('svg.ff-lines path.hl, svg.ff-links path.hl')) p.classList.remove('hl');
  };
  let hlLast = null;
  const hlApply = (node) => {
    hlClear();
    if (!world || !node) return;
    const keys = new Set();
    const push = (e) => { const k = e && e.dataset && e.dataset.ffkey; if (k) keys.add(String(k)); };
    push(node);
    const host = node.closest ? node.closest(FFN) : null;
    if (host) push(host);
    /* 图片节点是主体的**子节点**（不在 .ff-node 里面，而在同级的 .ff-kids 里）
       ⇒ 从最近的 .ff-tree 往上找整条分支，这样悬停「林」也点亮「林·参考图」的线 */
    const br = node.closest ? node.closest('.ff-tree') : null;
    if (br) { for (const m of br.querySelectorAll(FFN)) push(m); }
    else { for (const m of node.querySelectorAll(FFN)) push(m); }
    if (!keys.size) return;
    for (const p of world.querySelectorAll('svg.ff-links path[data-node]')) {
      if (keys.has(String(p.dataset.node))) p.classList.add('hl');
    }
    for (const p of world.querySelectorAll('svg.ff-lines path[data-from]')) {
      if (keys.has(String(p.dataset.from)) || keys.has(String(p.dataset.to))) p.classList.add('hl');
    }
  };
  if (world) {
    world.addEventListener('mouseover', (e) => {
      const n = e.target && e.target.closest ? e.target.closest(FFN) : null;
      if (n === hlLast) return;
      hlLast = n;
      hlApply(n);
    });
    world.addEventListener('mouseout', (e) => {
      if (hlLast && (!e.relatedTarget || !world.contains(e.relatedTarget))) {
        hlLast = null;
        hlClear();
      }
    });
  }
    const stageEl = world && world.parentElement;
    let scale = 1;
    if (world && world.offsetWidth > 0) scale = world.getBoundingClientRect().width / world.offsetWidth;
    if (!(scale > 0)) scale = 1;
    /*
     * 按**节点自己露出来的那截**算宽度：只看 stage 宽度会算大 ——
     * 节点在树里的 x 可能是 820px，右边只剩 700 可用，按 896 算就会被裁掉（实测）。
     */
    let avail = 0;
    try {
      const r = node.getBoundingClientRect();
      const sr = stageEl ? stageEl.getBoundingClientRect() : null;
      if (sr && r.width > 0) avail = (sr.right - r.left - 20) / scale;
    } catch { /* 忽略 */ }
    if (wide) {
      /* 宽屏就是要更宽：允许超出可视区，用户平移看（fit 只在非宽屏时生效） */
      node.style.width = '1400px';
      left.style.width = '480px';
      prev.style.width = '480px';
      prev.style.height = '270px';
      return;
    }
    const stageW = stageEl && stageEl.clientWidth ? stageEl.clientWidth / scale : 980;
    const want = Math.min(avail > 40 ? avail : stageW - 40, stageW - 80);
    node.style.width = Math.max(620, Math.min(wide ? 1400 : 1100, Math.round(want))) + 'px';
    /* 窄的时候预览列收一档，给右侧检查器留地方（628 宽时 392+220 会挤） */
    const wNow = parseInt(node.style.width, 10) || 980;
    const pw = wide ? 480 : (wNow < 780 ? 320 : 392);
    left.style.width = pw + 'px';
    prev.style.width = pw + 'px';
    prev.style.height = Math.round(pw * 9 / 16) + 'px';
  };
  /*
   * 挂上去之后树还会再排版（我的节点一插进去，整列会平移），所以**量几次**：
   * 只量一次的话拿到的还是没排完的位置，宽度会算大（实测 842 宽、左边 632，但最终左边跑到 793）。
   */
  [400, 1200, 2500].forEach((ms) => setTimeout(() => { try { fitNodeWidth(); } catch { /* 忽略 */ } }, ms));
  try {
    window.addEventListener('resize', () => { try { fitNodeWidth(); } catch { /* 忽略 */ } });
  } catch { /* 忽略 */ }

  const hd = mk('div', 'ff-node-hd');
  const title = mk('span', 'ff-node-t', '剪辑');
  const sub = mk('span', 'ff-sub', '');
  hd.append(title, sub);
  const bd = mk('div', 'ff-node-bd ff-edit');

  const bar = mk('div', 'ff-edit-bar');
  const bImport = mk('button', 'b', '导入分镜');
  bImport.title = '导入分镜';
  const bSplit = mk('button', 'b', '✂ 切');
  bSplit.title = '切开';
  const bPlay = mk('button', 'b', '▶');
  bPlay.title = '播放';
  const bUndo = mk('button', 'b', '撤回');
  bUndo.title = '撤回';
  const bRedo = mk('button', 'b', '恢复');
  bRedo.title = '恢复';
  const bCopy = mk('button', 'b', '复制');
  bCopy.title = '复制';
  const bPaste = mk('button', 'b', '粘贴');
  bPaste.title = '粘贴';
  const bZoomOut = mk('button', 'b', '−');
  const bZoomIn = mk('button', 'b', '+');
  const bWide = mk('button', 'b', '⤢');
  bWide.title = '拉宽';
  const bRender = mk('button', 'b', '出片');
  const bEdl = mk('button', 'b', 'EDL');
  bEdl.title = '导出 EDL';
  bUndo.disabled = true;
  bRedo.disabled = true;
  bar.append(bImport, bSplit, bPlay, bUndo, bRedo, bCopy, bPaste, bZoomOut, bZoomIn, bWide, mk('span', 'sp'), bRender, bEdl);

  /* 预览 + 传输条 */
  const left = mk('div', 'ff-edit-left');
  const prev = mk('div', 'ff-edit-prev');
  const video = mk('video');
  video.playsInline = true;
  video.preload = 'metadata';
  prev.append(video);
  const trans = mk('div', 'ff-edit-trans');
  const bPlay2 = mk('button', 'pb', '▶');
  const tEl = mk('span', 't', '0:00.0 / 0:00.0');
  trans.append(bPlay2, tEl);
  left.append(prev, trans);

  /* 选中信息（右侧检查器） */
  const insp = mk('div', 'ff-edit-insp');
  const inspHd = mk('div', 'hd', '未选中片段');
  const inspKv = mk('div');
  const inspActs = mk('div', 'acts');

  const bAdd = mk('button', 'b', '+ 添素材');
  bAdd.title = '加素材';
  inspActs.append(bAdd);
  const msg = mk('div', 'ff-edit-msg', '');
  insp.append(inspHd, inspKv, inspActs, msg);

  const main = mk('div', 'ff-edit-main');
  main.append(left, insp);

  /* 时间轴：左轨道名 + 右可滚内容 */
  const tl = mk('div', 'ff-edit-tl');
  const gut = mk('div', 'ff-edit-gut');
  gut.append(mk('div', 'r0', ''), mk('div', 'rv', 'V1'), mk('div', 'ra', 'A1'));
  const scroll = mk('div', 'ff-edit-scroll');
  const content = mk('div', 'ff-edit-content');
  scroll.append(content);
  tl.append(gut, scroll);

  bd.append(bar, main, tl);
  node.append(hd, bd);
  fitNodeWidth();

  /* 节点内部手势全部自留（画布左键拖=平移、滚轮=缩放，不许抢） */
  for (const ev of ['mousedown', 'click', 'dblclick', 'pointerdown']) {
    node.addEventListener(ev, (e) => {
      const tg = e.target;
      if (tg && tg.closest && tg.closest('input, textarea, select')) return;
      e.stopPropagation();
    });
  }
  node.addEventListener('wheel', (e) => {
    e.stopPropagation();
    if (e.ctrlKey) { e.preventDefault(); setPps(pps * (e.deltaY < 0 ? 1.12 : 1 / 1.12)); }
  }, { passive: false });

  /* ── 小工具 ───────────────────────────────────────────────────────── */
  const total = () => T.clips.reduce((a, c) => a + lenOf(c), 0);
  const lenOf = (c) => (c && c.skip ? 0 : c && c.missing ? 1 : Math.max(0.02, Number(c.out) - Number(c.in)));
  const startOf = (i) => { let s = 0; for (let k = 0; k < i; k++) s += lenOf(T.clips[k]); return s; };
  const idxAt = (time) => {
    let s = 0;
    for (let i = 0; i < T.clips.length; i++) {
      const L = lenOf(T.clips[i]);
      if (time < s + L || i === T.clips.length - 1) return i;
      s += L;
    }
    return -1;
  };
  const snapFrame = (x) => {
    const fps = Number(T.fps) || 24;
    return Math.round(Number(x) * fps) / fps;
  };
  const fmt = (sec) => {
    const s = Math.max(0, sec);
    const m = Math.floor(s / 60);
    const r = s - m * 60;
    return m + ':' + (r < 10 ? '0' : '') + r.toFixed(1);
  };
  const urlOf = (rel) => '/filmflow/assets?action=file&root=' + encodeURIComponent(root) + '&p=' + encodeURIComponent(rel);
  const setMsg = (s, isErr) => { msg.textContent = s || ''; msg.className = 'ff-edit-msg' + (isErr ? ' err' : ''); };

  const refreshUndoBtns = () => {
    bUndo.disabled = !undoStack.length;
    bRedo.disabled = !redoStack.length;
  };
  const pushUndo = () => {
    undoStack.push(JSON.stringify(T.clips));
    if (undoStack.length > 30) undoStack.shift();
    redoStack = [];                 // 新操作一发生，重做栈作废（和办公软件一致）
    refreshUndoBtns();
  };
  const applySnap = (json, msgText) => {
    T.clips = JSON.parse(json);
    if (sel >= T.clips.length) sel = T.clips.length - 1;
    saveSoon();
    lastSig = '';
    paint(true);
    syncVideo(true);
    refreshUndoBtns();
    if (msgText) setMsg(msgText);
  };
  const doUndo = () => {
    const s = undoStack.pop();
    if (!s) return;
    redoStack.push(JSON.stringify(T.clips));
    applySnap(s, '已撤回');
  };
  const doRedo = () => {
    const s = redoStack.pop();
    if (!s) return;
    undoStack.push(JSON.stringify(T.clips));
    applySnap(s, '已恢复');
  };

  const saveSoon = () => {
    clearTimeout(saveT);
    saveT = setTimeout(async () => {
      try { await api({ action: 'save', root, clips: T.clips, fps: T.fps, size: T.size }); }
      catch (e) { setMsg('存盘失败：' + String((e && e.message) || e), true); }
    }, 350);
  };

  const setPps = (v) => { pps = Math.max(3, Math.min(80, Math.round(v * 10) / 10)); lastSig = ''; paint(true); };
  /** 按可用宽度铺满（双击刻度尺用） */
  const fitPps = () => {
    const w = Math.max(200, (scroll.clientWidth || 900) - 12);
    const tot = total();
    if (tot > 0.1) setPps(w / tot);
  };

  /* ── 画 ───────────────────────────────────────────────────────────── */
  let lastSig = '';
  let playEl = null;
  /**
   * 播放头跑到可视区边缘就自动滚（2026-12-01 用户要）。
   * 判据用**布局像素**：headX 和 scrollLeft 都是布局像素，不受画布缩放影响。
   * 越过右边界 → 把它挪到视口 35% 处（翻页式），越过左边同理往左退回。
   */
  let followHead = true;   // 用户手动横向滚动时临时让开，避免"刚滚走又被拉回"
  const FOLLOW = { margin: 56, maxStep: 14 };

  /** 离散定位（点刻度尺、键盘、Home/End）：越界就贴过去，只跳一次 */
  function snapFollow() {
    const vw = scroll.clientWidth || 0;
    if (!(vw > 0) || !followHead) return;
    const headX = Math.min(t, total()) * pps;
    const left = scroll.scrollLeft || 0;
    if (headX > left + vw - FOLLOW.margin) scroll.scrollLeft = Math.max(0, Math.round(headX - vw * 0.45));
    else if (headX < left + FOLLOW.margin) scroll.scrollLeft = Math.max(0, Math.round(headX - FOLLOW.margin));
  }

  /**
   * 播放时每帧逼近目标位置（比例步进 → 有起步和收尾，不是瞬移）。
   * 上限 maxStep/帧（≈840px/s），左右同一套公式。
   */
  function stepFollow() {
    const vw = scroll.clientWidth || 0;
    if (!(vw > 0) || !followHead) return;
    const headX = Math.min(t, total()) * pps;
    const left = scroll.scrollLeft || 0;
    let target = null;
    if (headX > left + vw - FOLLOW.margin) target = headX - vw * 0.45;
    else if (headX < left + FOLLOW.margin) target = Math.max(0, headX - FOLLOW.margin);
    if (target == null) return;
    const d = target - left;
    const step = Math.min(FOLLOW.maxStep, Math.max(1.5, Math.abs(d) * 0.25));
    scroll.scrollLeft = Math.max(0, left + Math.sign(d) * step);
  }

  scroll.addEventListener('wheel', () => {
    /* 用户自己在横向滚：暂停跟随，2 秒后恢复 */
    followHead = false;
    clearTimeout(scroll._ffFollowT);
    scroll._ffFollowT = setTimeout(() => { followHead = true; }, 2000);
  }, { passive: true });

  function paintHead() {
    if (playEl && playEl.style) playEl.style.left = (Math.min(t, total()) * pps) + 'px';
    tEl.textContent = fmt(t) + ' / ' + fmt(total());
  }

  function paint(force) {
    const sig = JSON.stringify([T.clips, pps, sel]);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    const W = Math.max(240, total() * pps + 12);
    content.innerHTML = '';
    content.style.width = W + 'px';

    if (!T.clips.length) {
      content.append(mk('div', 'ff-edit-empty', '还没有时间轴：点「导入分镜」'));
      paintHead();
      sub.textContent = '';
      inspHd.textContent = '未选中片段';
      inspKv.innerHTML = '';
      return;
    }

    /* 刻度：步长自动选，保证两个标签至少隔 64px */
    const ruler = mk('div', 'ff-edit-ruler');
    const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    let step = steps[steps.length - 1];
    for (const s of steps) { if (s * pps >= 64) { step = s; break; } }
    const lab = (s) => {
      const m = Math.floor(s / 60);
      const r = s - m * 60;
      if (step < 1) return m + ':' + (r < 10 ? '0' : '') + r.toFixed(1);
      return m + ':' + String(Math.round(r)).padStart(2, '0');
    };
    for (let s = 0; s <= total() + step; s += step) {
      const tk = mk('div', 'ff-edit-tick', lab(s));
      tk.style.left = (s * pps) + 'px';
      ruler.append(tk);
    }
    content.append(ruler);

    /* V1 */
    const rowV = mk('div', 'ff-edit-row');
    let x = 0;
    T.clips.forEach((c, i) => {
      const L = lenOf(c);
      const w = Math.max(6, L * pps);
      const b = mk('div', 'ff-edit-clip'
        + (i === sel ? ' sel' : '')
        + (c.skip ? ' skip' : '')
        + (c.missing ? ' miss' : (c.cutSrc === 'est' ? ' est' : '')));
      b.style.left = x + 'px';
      b.style.width = (c.skip ? 14 : w) + 'px';
      if (c.skip) b.style.marginLeft = '-7px';
      b.dataset.i = String(i);
      b.title = String(c.row || '') + (c.skip ? '（已跳过）' : (c.missing ? '（缺素材）' : '  ' + L.toFixed(2) + 's'));
      if (c.skip || w >= 30) b.append(mk('div', 'no', c.skip ? '⊘' : String(c.row || '')));
      if (!c.skip && !c.missing && w >= 78) b.append(mk('div', 'du', L.toFixed(2) + 's'));
      if (!c.missing && !c.skip) b.append(mk('div', 'ff-edit-hand l'), mk('div', 'ff-edit-hand r'));
      rowV.append(b);
      x += c.skip ? 0 : w;
    });
    content.append(rowV);

    /* A1：占位（旁白/BGM 下一批） */
    const rowA = mk('div', 'ff-edit-row a');
    const a1 = mk('div', 'ff-edit-a1', 'A1 旁白/BGM');
    a1.style.width = Math.min(220, Math.max(120, total() * pps)) + 'px';
    rowA.append(a1);
    content.append(rowA);

    const ph = mk('div', 'ff-edit-play');
    ph.style.left = (Math.min(t, total()) * pps) + 'px';
    content.append(ph);
    playEl = ph;

    paintHead();
    sub.textContent = T.clips.length + ' 段 · ' + fmt(total());

    /* 拖动时的插入线 */
    if (dragMoveAt >= 0) {
      let ax = 0;
      for (let k = 0; k < dragMoveAt && k < T.clips.length; k++) ax += lenOf(T.clips[k]) * pps;
      const ins = mk('div', 'ff-edit-ins');
      ins.style.left = ax + 'px';
      content.append(ins);
    }

    /* 选中信息 */
    const c = T.clips[sel];
    if (c) {
      inspHd.textContent = (c.row || '') + (c.missing ? '（缺素材）' : (c.skip ? '（已跳过）' : ''));
      const kv = [];
      kv.push('单元　' + (c.unit || '—'));
      if (!c.missing) kv.push('入出　' + Number(c.in).toFixed(2) + ' – ' + Number(c.out).toFixed(2) + 's');
      if (!c.missing) kv.push('时长　' + L2(c) + 's' + (c.cutSrc === 'est' ? '（估计切点）' : ''));
      inspKv.innerHTML = '';
      for (const line of kv) inspKv.append(mk('div', 'kv', line));
      /* 选中信息（选择跟随播放头） */
    } else {
      inspHd.textContent = '未选中片段';
      inspKv.innerHTML = '';
    }
    function L2(cc) { return (Number(cc.out) - Number(cc.in)).toFixed(2); }
  }

  /* ── 预览 / 播放 ──────────────────────────────────────────────────── */
  function syncVideo(force) {
    const i = idxAt(t);
    if (i < 0) return;
    const c = T.clips[i];
    if (!c || c.missing || c.skip || !c.src) {
      if (vidIdx !== -1) { try { video.pause(); } catch { /* 忽略 */ } vidIdx = -1; }
      return;
    }
    const local = t - startOf(i) + Number(c.in);
    if (force || vidIdx !== i) {
      if (vidIdx !== i) { video.src = urlOf(c.src); vidIdx = i; }
      try { video.currentTime = Math.max(0, local); } catch { /* metadata 未就绪 */ }
    } else if (Math.abs(video.currentTime - local) > 0.35) {
      try { video.currentTime = Math.max(0, local); } catch { /* 忽略 */ }
    }
  }

  function tick() {
    if (!playing) return;
    t = baseT + (performance.now() - baseAt) / 1000;
    const T2 = total();
    if (t >= T2) {
      t = T2; playing = false;
      bPlay.textContent = '▶'; bPlay2.textContent = '▶'; bPlay.classList.remove('on');
      try { video.pause(); } catch { /* 忽略 */ }
      paintHead();
      return;
    }
    const cur = idxAt(t);
    if (cur !== sel) { sel = cur; lastSig = ''; syncVideo(true); paint(true); }
    else { syncVideo(false); paintHead(); }
    stepFollow();
    raf = requestAnimationFrame(tick);
  }

  function play() {
    if (playing || !T.clips.length) return;
    if (t >= total() - 0.01) t = 0;
    playing = true; baseT = t; baseAt = performance.now();
    bPlay.textContent = '⏸'; bPlay2.textContent = '⏸'; bPlay.classList.add('on');
    syncVideo(true);
    const p = video.play();
    if (p && p.catch) p.catch(() => { /* 自动播放被拦，时钟照走 */ });
    raf = requestAnimationFrame(tick);
  }
  function pause() {
    playing = false;
    cancelAnimationFrame(raf);
    bPlay.textContent = '▶'; bPlay2.textContent = '▶'; bPlay.classList.remove('on');
    try { video.pause(); } catch { /* 忽略 */ }
  }
  function seek(time, force, noFollow) {
    t = Math.max(0, Math.min(total(), time));
    if (dragMoveAt < 0) sel = idxAt(t);   // 播放头指到哪，就选中哪段
    if (playing) { baseT = t; baseAt = performance.now(); }
    syncVideo(force !== false);
    paintHead();
    if (!noFollow) snapFollow();
  }

  /* ── 拖拽：seek / trim / 移动片段 ───────────────────────────────── */
  /** 拖动时算"该插到第几个片段之前"（0..n） */
  const insertIndexAt = (time) => {
    let acc = 0;
    for (let k = 0; k < T.clips.length; k++) {
      const L = lenOf(T.clips[k]);
      if (time < acc + L / 2) return k;
      acc += L;
    }
    return T.clips.length;
  };
  /** 把第 from 个片段挪到第 to 个位置之前 */
  const moveClip = (from, to) => {
    if (to > from) to -= 1;
    if (to === from) return false;
    const [c] = T.clips.splice(from, 1);
    T.clips.splice(to, 0, c);
    sel = to;
    return true;
  };

  scroll.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const rect = content.getBoundingClientRect();
    /* 画布是 transform:scale 缩放的：rect 是缩放后的，pps 是布局像素 */
    const scale = (content.offsetWidth > 0 ? rect.width / content.offsetWidth : 1) || 1;
    /*
     * ⚠ 每次都要现量 rect：播放头跟随时 scrollLeft 会变，拿按下那一刻的 rect
     * 换算，滚动之后就会偏（边缘拖动时最明显）。
     */
    const at = (ev) => {
      const r = content.getBoundingClientRect();
      const sc = (content.offsetWidth > 0 ? r.width / content.offsetWidth : 1) || 1;
      return (ev.clientX - r.left) / (pps * sc);
    };
    const clipEl = e.target.closest && e.target.closest('.ff-edit-clip');
    const isHand = e.target.classList && e.target.classList.contains('ff-edit-hand');
    if (!clipEl) {
      e.preventDefault();
      pause();
      seek(at(e), true, true);
      let lastX = e.clientX;
      let rafEdge = 0;
      /*
       * 拖到边缘才滚，速度跟"探进边缘多深"成正比（深度²），左右完全对称。
       * 1.5px/帧起步 → 11.5px/帧封顶（≈90–690px/s），带加速感，不会一下甩出去。
       */
      const edgeScroll = () => {
        const r = scroll.getBoundingClientRect();
        const zone = 64;
        let dir = 0;
        let depth = 0;
        if (lastX > r.right - zone) { dir = 1; depth = Math.min(1, (lastX - (r.right - zone)) / zone); }
        else if (lastX < r.left + zone) { dir = -1; depth = Math.min(1, ((r.left + zone) - lastX) / zone); }
        if (dir) {
          const v = 1.5 + 10 * depth * depth;
          const before = scroll.scrollLeft || 0;
          scroll.scrollLeft = Math.max(0, before + dir * v);
          if (scroll.scrollLeft !== before) seek(at({ clientX: lastX }), true, true);
        }
        rafEdge = requestAnimationFrame(edgeScroll);
      };
      const mv = (ev) => { lastX = ev.clientX; seek(at(ev), true, true); };
      const up = () => {
        window.removeEventListener('mousemove', mv);
        window.removeEventListener('mouseup', up);
        cancelAnimationFrame(rafEdge);
      };
      window.addEventListener('mousemove', mv);
      window.addEventListener('mouseup', up);
      rafEdge = requestAnimationFrame(edgeScroll);
      return;
    }
    const i = Number(clipEl.dataset.i);
    sel = i;
    paint(true);
    const c = T.clips[i];
    if (!c || c.missing) { syncVideo(true); return; }
    if (!isHand) {
      /*
       * 片段主体：先当"点选"，横向拖过 6px 才升级成"移动"（主流编辑器的手感）。
       * 移动 = 改时间轴顺序；分镜表不动（再点「导入分镜」会按表重排）。
       */
      syncVideo(true);
      const x0 = e.clientX;
      let moving = false;
      let snapped = false;
      const mv = (ev) => {
        if (!moving) {
          if (Math.abs(ev.clientX - x0) < 6) return;
          moving = true;
          pause();
          pushUndo();
        }
        dragMoveAt = insertIndexAt(at(ev));
        lastSig = '';
        paint(true);
      };
      const up = () => {
        window.removeEventListener('mousemove', mv);
        window.removeEventListener('mouseup', up);
        if (moving) {
          const to = dragMoveAt;
          dragMoveAt = -1;
          const moved = to >= 0 ? moveClip(i, to) : false;
          if (moved) { saveSoon(); setMsg('已移动：' + (c.row || '') + ' → 第 ' + (sel + 1) + ' 段'); }
          lastSig = '';
          paint(true);
          syncVideo(true);
        } else {
          dragMoveAt = -1;
        }
      };
      window.addEventListener('mousemove', mv);
      window.addEventListener('mouseup', up);
      return;
    }

    e.preventDefault();
    pause();
    pushUndo();
    const side0 = e.target.classList.contains('ff-edit-hand l') ? 'l' : 'r';
    const x0 = e.clientX;
    const in0 = Number(c.in);
    const out0 = Number(c.out);
    const dur0 = Number(c.dur) || out0;
    const nb = side0 === 'r' ? T.clips[i + 1] : T.clips[i - 1];
    const shared = nb && !nb.missing && !nb.skip && String(nb.src) === String(c.src)
      && (side0 === 'r' ? Math.abs(Number(nb.in) - out0) < 0.02 : Math.abs(Number(nb.out) - in0) < 0.02);
    const mv = (ev) => {
      const dt = (ev.clientX - x0) / (pps * scale);
      if (side0 === 'r') {
        let v = Math.min(dur0, Math.max(in0 + 0.05, out0 + dt));
        c.out = Math.round(snapFrame(v) * 1e6) / 1e6;
        c.cutSrc = 'manual';
        if (shared) {
          const d = c.out - Number(nb.in);
          nb.in = Math.round(Math.max(0, Number(nb.in) + d) * 1e6) / 1e6;
          if (nb.in > Number(nb.out) - 0.05) nb.in = Math.max(0, Number(nb.out) - 0.05);
        }
      } else {
        let v = Math.max(0, Math.min(out0 - 0.05, in0 + dt));
        c.in = Math.round(snapFrame(v) * 1e6) / 1e6;
        c.cutSrc = 'manual';
        if (shared) {
          const d = c.in - Number(nb.out);
          nb.out = Math.round(Math.min(Number(nb.dur) || Number(nb.out), Number(nb.out) + d) * 1e6) / 1e6;
          if (nb.out < Number(nb.in) + 0.05) nb.out = Number(nb.in) + 0.05;
        }
      }
      lastSig = '';
      paint(true);
    };
    const up = () => {
      window.removeEventListener('mousemove', mv);
      window.removeEventListener('mouseup', up);
      saveSoon();
      syncVideo(true);
    };
    window.addEventListener('mousemove', mv);
    window.addEventListener('mouseup', up);
  });

  /* 双击刻度尺 = 铺满 */
  scroll.addEventListener('dblclick', (e) => {
    if (e.target.classList && e.target.classList.contains('ff-edit-ruler')) { fitPps(); return; }
    const clipEl = e.target.closest && e.target.closest('.ff-edit-clip');
    if (!clipEl) return;
    const i = Number(clipEl.dataset.i);
    const c = T.clips[i];
    if (!c || c.missing || c.skip) return;
    const rect = content.getBoundingClientRect();
    const scale = (content.offsetWidth > 0 ? rect.width / content.offsetWidth : 1) || 1;
    const atTime = (e.clientX - rect.left) / (pps * scale);
    const local = atTime - startOf(i);
    const src = snapFrame(Number(c.in) + local);
    if (src - Number(c.in) < 0.06 || Number(c.out) - src < 0.06) { setMsg('离边界太近，切不动', true); return; }
    pushUndo();
    const right = JSON.parse(JSON.stringify(c));
    right.in = Math.round(src * 1e6) / 1e6;
    right.cutSrc = 'manual';
    c.out = Math.round(src * 1e6) / 1e6;
    c.cutSrc = 'manual';
    T.clips.splice(i + 1, 0, right);
    sel = i + 1;
    saveSoon();
    lastSig = '';
    paint(true);
    setMsg('在 ' + fmt(atTime) + ' 处切开：' + (c.row || ''));
  });

  /* ── 按钮 ─────────────────────────────────────────────────────────── */
  bImport.addEventListener('click', async () => {
    bImport.disabled = true;
    setMsg('正在按分镜表排轨…');
    try {
      const j = await api({ action: 'build', root });
      T = j.timeline;
      sel = -1; t = 0; vidIdx = -1;
      undoStack = []; redoStack = []; refreshUndoBtns();
      setMsg('导入完成：' + T.clips.length + ' 段，' + (T.total ? Number(T.total).toFixed(1) + 's' : '')
        + (T.missingCount ? '，缺 ' + T.missingCount + ' 段' : '')
        + (T.splitCount ? '，估计切点 ' + T.splitCount + ' 处（黄色虚线，可拖）' : '')
        + '');
      lastSig = '';
      paint(true);
      syncVideo(true);
    } catch (e) {
      setMsg('导入失败：' + String((e && e.message) || e), true);
    } finally {
      bImport.disabled = false;
    }
  });

  bSplit.addEventListener('click', () => {
    const i = idxAt(t);
    const c = T.clips[i];
    if (!c || c.missing || c.skip) { setMsg('播放头这一段没有可切的素材', true); return; }
    const local = t - startOf(i);
    const src = snapFrame(Number(c.in) + local);
    if (src - Number(c.in) < 0.06 || Number(c.out) - src < 0.06) { setMsg('切不动', true); return; }
    pushUndo();
    const right = JSON.parse(JSON.stringify(c));
    right.in = Math.round(src * 1e6) / 1e6;
    right.cutSrc = 'manual';
    c.out = Math.round(src * 1e6) / 1e6;
    c.cutSrc = 'manual';
    T.clips.splice(i + 1, 0, right);
    sel = i + 1;
    saveSoon();
    lastSig = '';
    paint(true);
    setMsg('在 ' + fmt(t) + ' 处切开：' + c.row);
  });

  const togglePlay = () => { if (playing) pause(); else play(); };
  bPlay.addEventListener('click', togglePlay);
  bPlay2.addEventListener('click', togglePlay);

  bUndo.addEventListener('click', doUndo);
  bRedo.addEventListener('click', doRedo);

  bZoomOut.addEventListener('click', () => setPps(pps / 1.25));
  bZoomIn.addEventListener('click', () => setPps(pps * 1.25));
  bWide.addEventListener('click', () => {
    wide = !wide;
    fitNodeWidth();
    left.style.width = wide ? '480px' : '392px';
    prev.style.width = left.style.width;
    prev.style.height = wide ? '270px' : '220px';
    bWide.textContent = wide ? '⤡' : '⤢';
    bWide.classList.toggle('on', wide);
    paint(true);
  });

  bRender.addEventListener('click', async () => {
    if (jobRunning) {
      bRender.disabled = true;
      try { await api({ action: 'cancel', root }); setMsg('已停止'); }
      catch (e) { setMsg('停止失败：' + String((e && e.message) || e), true); }
      finally { bRender.disabled = false; }
      pollJob();
      return;
    }
    if (!T.clips.length) { setMsg('先点「导入分镜」', true); return; }
    setMsg('出片中…');
    try {
      await api({ action: 'render', root });
      jobRunning = true;
      bRender.textContent = '停止';
      bRender.classList.add('on');
      pollJob();
    } catch (e) {
      setMsg('出片失败：' + String((e && e.message) || e), true);
    }
  });

  bEdl.addEventListener('click', async () => {
    bEdl.disabled = true;
    try {
      const r = await api({ action: 'export', root });
      setMsg('已导出 ' + (r.file || '') + '（' + r.clips + ' 条 / ' + r.seconds + 's）');
    } catch (e) {
      setMsg('导出失败：' + String((e && e.message) || e), true);
    } finally {
      bEdl.disabled = false;
    }
  });

  function pollJob() {
    clearTimeout(jobTimer);
    jobTimer = setTimeout(async () => {
      try {
        const j = await getJson('action=status&root=' + encodeURIComponent(root));
        job = j.job || null;
        if (!job) {
          jobRunning = false; bRender.textContent = '出片'; bRender.classList.remove('on');
          return;
        }
        if (job.status === 'running') {
          jobRunning = true;
          bRender.textContent = '停止';
          bRender.classList.add('on');
          setMsg(job.progress || '出片中…');
          pollJob();
          return;
        }
        jobRunning = false;
        bRender.textContent = '出片';
        bRender.classList.remove('on');
        if (job.status === 'done') {
          setMsg(job.progress || '出片完成');
          video.src = urlOf(job.out);
          vidIdx = -1;
        } else if (job.status === 'cancelled') {
          setMsg('已停止');
        } else {
          setMsg('出片失败：' + String(job.error || ''), true);
        }
      } catch (e) {
        bRender.textContent = '出片';
        bRender.classList.remove('on');
        jobRunning = false;
        setMsg('查进度失败：' + String((e && e.message) || e), true);
      }
    }, 1200);
  }

  /* ── 复制 / 剪切 / 粘贴（2026-12-01，照主流编辑器的习惯）────────────── */
  const copySel = (cut) => {
    const c = T.clips[sel];
    if (!c) { setMsg('先点选一段', true); return false; }
    clipClip = JSON.parse(JSON.stringify(c));
    if (!cut) { setMsg('已复制：' + (c.row || '') + ''); return true; }
    pushUndo();
    T.clips.splice(sel, 1);
    sel = Math.min(sel, T.clips.length - 1);
    saveSoon();
    lastSig = '';
    paint(true);
    syncVideo(true);
    setMsg('已剪切：' + (c.row || ''));
    return true;
  };
  const pasteClip = () => {
    if (!clipClip) { setMsg('剪贴板是空的：先点选一段按 Ctrl+C', true); return; }
    pushUndo();
    const c = JSON.parse(JSON.stringify(clipClip));
    const at = sel >= 0 && sel < T.clips.length ? sel + 1 : T.clips.length;
    T.clips.splice(at, 0, c);
    sel = at;
    saveSoon();
    lastSig = '';
    paint(true);
    syncVideo(true);
    setMsg('已粘贴：' + (c.row || '') + ' → 第 ' + (at + 1) + ' 段');
  };
  /** Backspace：把选中片段从时间轴删掉（可撤销） */
  const removeSel = () => {
    const c = T.clips[sel];
    if (!c) { setMsg('播放头下没有片段', true); return; }
    pushUndo();
    T.clips.splice(sel, 1);
    if (sel >= T.clips.length) sel = T.clips.length - 1;
    t = sel >= 0 ? Math.min(t, startOf(sel) + 0.0001) : 0;
    saveSoon();
    lastSig = '';
    paint(true);
    syncVideo(true);
    setMsg('已删除：' + (c.row || c.src || ''));
  };

  /** 把一个素材插到"离播放头最近的接缝"处 */
  const insertAsset = async (src, name) => {
    try {
      const j = await api({ action: 'probe', root, srcs: [src] });
      const dur = Number((j.dur || {})[src]) || 0;
      if (!(dur > 0)) { setMsg('探不到时长：' + src, true); return; }
      pushUndo();
      const at = insertIndexAt(t);
      const rel = String(src);
      const c = {
        row: String(name || rel.split('/').pop() || '素材').replace(/\.[^.]+$/, '').slice(0, 24),
        src: rel,
        dur: Math.round(dur * 1e3) / 1e3,
        in: 0,
        out: Math.round(dur * 1e3) / 1e3,
        cutSrc: 'single',
        fromLocal: true,
      };
      T.clips.splice(at, 0, c);
      sel = at;
      t = startOf(at) + 0.0001;
      saveSoon();
      lastSig = '';
      paint(true);
      syncVideo(true);
      setMsg('已添加：' + c.row + '（' + dur.toFixed(2) + 's）→ 第 ' + (at + 1) + ' 段');
    } catch (e) {
      setMsg('添加失败：' + String((e && e.message) || e), true);
    }
  };

  bCopy.addEventListener('click', () => copySel(false));
  bPaste.addEventListener('click', () => pasteClip());


  /* 节点内快捷键（只在节点拿到焦点时生效） */
  /* ── 「+ 添素材」：本地文件 / 素材库，插到离播放头最近的接缝 ───────── */
  const addMenu = mk('div', 'ff-edit-addmenu');
  addMenu.style.cssText = 'position:absolute;z-index:30;background:#17171b;border:1px solid rgba(255,255,255,.2);'
    + 'border-radius:6px;padding:4px;display:none;min-width:180px;max-height:260px;overflow:auto;box-shadow:0 8px 24px rgba(0,0,0,.6)';
  const filePicker = mk('input');
  filePicker.type = 'file';
  filePicker.accept = 'video/*';
  filePicker.style.display = 'none';
  node.append(addMenu, filePicker);

  const closeAddMenu = () => { addMenu.style.display = 'none'; };
  const openAddMenu = () => {
    addMenu.innerHTML = '';
    const b1 = mk('button', 'b', '本地文件…');
    b1.style.cssText = 'display:block;width:100%;text-align:left;margin:2px 0';
    b1.addEventListener('click', () => { closeAddMenu(); try { filePicker.click(); } catch { /* 忽略 */ } });
    const b2 = mk('button', 'b', '素材库…');
    b2.style.cssText = 'display:block;width:100%;text-align:left;margin:2px 0';
    b2.addEventListener('click', async () => {
      addMenu.innerHTML = '';
      addMenu.append(mk('div', null, '读取素材库…'));
      try {
        const r = await fetch('/filmflow/assets?action=list&root=' + encodeURIComponent(root), { headers: { accept: 'application/json' } });
        const j = await r.json();
        const vids = (j.items || []).filter((x) => x && x.type === 'video' && x.src);
        addMenu.innerHTML = '';
        if (!vids.length) { addMenu.append(mk('div', null, '素材库里没有视频')); return; }
        for (const v of vids.slice(0, 40)) {
          const it = mk('button', 'b', String(v.nodeTitle || v.node || '') + ' · ' + String(v.src).split('/').pop());
          it.style.cssText = 'display:block;width:100%;text-align:left;margin:2px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
          it.title = String(v.src);
          it.addEventListener('click', () => { closeAddMenu(); void insertAsset(String(v.src), String(v.nodeTitle || '')); });
          addMenu.append(it);
        }
      } catch (e) {
        addMenu.innerHTML = '';
        addMenu.append(mk('div', null, '读不到素材库：' + String((e && e.message) || e)));
      }
    });
    addMenu.append(b1, b2);
    const r = bAdd.getBoundingClientRect();
    const nr = node.getBoundingClientRect();
    addMenu.style.left = Math.max(4, Math.round(r.left - nr.left)) + 'px';
    addMenu.style.top = Math.round(r.bottom - nr.top + 4) + 'px';
    addMenu.style.display = 'block';
  };
  bAdd.addEventListener('click', () => {
    if (addMenu.style.display === 'block') { closeAddMenu(); return; }
    openAddMenu();
  });
  document.addEventListener('mousedown', (ev) => {
    if (addMenu.style.display !== 'block') return;
    if (addMenu.contains(ev.target) || ev.target === bAdd) return;
    closeAddMenu();
  }, true);

  filePicker.addEventListener('change', () => {
    const f = filePicker.files && filePicker.files[0];
    filePicker.value = '';
    if (!f) return;
    if (f.size > 180 * 1024 * 1024) { setMsg('视频太大', true); return; }
    setMsg('正在导入本地素材：' + f.name + '…');
    const fr = new FileReader();
    fr.onload = async () => {
      try {
        const dataUrl = String(fr.result || '');
        const j = await api({ action: 'addLocal', root, name: f.name, dataUrl });
        await insertAsset(String(j.src), f.name);
      } catch (e) {
        setMsg('导入失败：' + String((e && e.message) || e), true);
      }
    };
    fr.onerror = () => setMsg('读文件失败', true);
    fr.readAsDataURL(f);
  });

  node.tabIndex = 0;
  node.style.outline = 'none';
  node.addEventListener('keydown', (e) => {
    const tg = e.target;
    if (tg && tg.closest && tg.closest('input, textarea, select, [contenteditable="true"]')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === 'z' || e.key === 'Z') && e.shiftKey) { e.preventDefault(); e.stopPropagation(); doRedo(); return; }
    if (mod && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); e.stopPropagation(); doRedo(); return; }
    if (mod && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); e.stopPropagation(); doUndo(); return; }
    if (mod && (e.key === 'c' || e.key === 'C')) { e.preventDefault(); e.stopPropagation(); copySel(false); return; }
    if (mod && (e.key === 'x' || e.key === 'X')) { e.preventDefault(); e.stopPropagation(); copySel(true); return; }
    if (mod && (e.key === 'v' || e.key === 'V')) { e.preventDefault(); e.stopPropagation(); pasteClip(); return; }
    if (e.code === 'Space') { e.preventDefault(); e.stopPropagation(); togglePlay(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); removeSel(); return; }
    if (e.key === 's' || e.key === 'S') { e.preventDefault(); e.stopPropagation(); bSplit.click(); return; }
    if (e.key === '=' || e.key === '+') { e.preventDefault(); setPps(pps * 1.25); return; }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); setPps(pps / 1.25); return; }
    if (e.key === 'Home') { e.preventDefault(); pause(); seek(0); return; }
    if (e.key === 'End') { e.preventDefault(); pause(); seek(total()); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); pause(); seek(t - 1 / (Number(T.fps) || 24)); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); pause(); seek(t + 1 / (Number(T.fps) || 24)); }
  });
  node.addEventListener('mousedown', () => { try { node.focus({ preventScroll: true }); } catch { /* 忽略 */ } });

  /* ── 初始加载 ─────────────────────────────────────────────────────── */
  (async () => {
    try {
      const j = await getJson('action=timeline&root=' + encodeURIComponent(root));
      if (j.timeline && Array.isArray(j.timeline.clips) && j.timeline.clips.length) {
        T = j.timeline;
        setMsg('已有时间轴：' + T.clips.length + ' 段');
      } else {
        setMsg('还没有时间轴：点「导入分镜」');
      }
      if (j.job && j.job.status === 'running') { jobRunning = true; bRender.textContent = '停止'; pollJob(); }
      else if (j.job && j.job.status === 'done' && j.job.out) {
        setMsg(j.job.progress || '上次出片已完成');
      }
      lastSig = '';
      paint(true);
      syncVideo(true);
    } catch (e) {
      setMsg('读时间轴失败：' + String((e && e.message) || e), true);
      paint(true);
    }
  })();

  paint(true);
  return node;
}

/**
 * 卡里的「图」= 参考图 `images[]` + 成品图 `outImage`（跟宿主 `library.mjs` 的 `cardPics` 同一套口径）。
 * 2026-12-09 用户截图「明明有内容啊」：成品图是新字段，列表/选择器还只数 `images[]`，
 * 于是有图的卡显示「图 0 / 还没有图」。
 */
/** 是不是「元素框」的**框**（不是框里的文字节点）：画盒子、整框引用的认它。 */
function isFrameTpl(n) {
  const t = String((n && n.template) || "");
  return /^frame-(character|look|scene|prop)$/.test(t) || ["look-one", "scene-one", "prop-one"].includes(t);
}

/** 是不是「元素框」（角色框 + 迁移前的角色模块）：入库、＋、改名这些操作认它。 */
function isFrameNode(n) {
  const t = String((n && n.template) || "");
  return t === "character-module" || /^frame-/.test(t);
}

function cardPicsOf(c) {
  const out = Array.isArray(c && c.images) ? c.images.slice() : [];
  const o = c && c.outImage;
  if (o && o.file && !out.some((x) => String(x.file) === String(o.file))) out.push(o);
  return out;
}
/** 一张卡的代表图：成品图优先，其次第一张参考图。 */
function cardCoverOf(c) {
  const o = c && c.outImage;
  if (o && o.file) return o;
  const first = Array.isArray(c && c.images) ? c.images[0] : null;
  return first && first.file ? first : null;
}

/**
 * 卡里的一个文件 → 画布上的媒体记录（2026-12-09 用户：库和画布用同一套记录）。
 * `src` 走库路由（渲染端对 "/" 开头直接当 URL），`file` 留着删除时回传给宿主。
 */
function cardFileIt(card, rec, type) {
  const file = String((rec && rec.file) || "");
  return {
    src: "/filmflow/library?action=file&id=" + encodeURIComponent(card.id) + "&f=" + encodeURIComponent(file),
    file, bytes: 0, type: type || "image", at: String((rec && rec.at) || ""),
  };
}

/**
 * 把一张人物卡折成**项目形状**的 state（2026-11-30 用户：画布格式要跟正常项目完全一样）。
 *
 * 为什么这么做：画布（nodeEl / 连线 / 适应窗口 / 平移缩放）已经是成品，
 * 与其重写一个"像画布"的东西，不如让它以为自己在画一部片 —— 只是这部片
 * 恰好只有一个人和他的五样东西。
 * @param card - /filmflow/library?action=list 里的一张卡
 * @returns 项目对象（root = `card:<id>`）
 */
/** 卡的文字 → `## 文字块`（行号按 md 原文件算，供按行写回）。 */
function cardSectionsOf(text) {
  const out = [];
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^##\s+(.*)$/);
    if (m) { if (cur) out.push(cur); cur = { title: m[1].trim(), body: [], line: i + 1 }; continue; }
    if (cur) cur.body.push(lines[i]);
  }
  if (cur) out.push(cur);
  return out.map((s) => ({ title: s.title, body: s.body.join("\n").trim(), line: s.line }));
}

/**
 * 把一张人物卡折成**项目形状**的 state（2026-11-30 用户：画布格式要跟正常项目完全一样）。
 * 2026-12-08 用户：「库里的交互模式应该和画布上一致」⇒ 卡本身就是一个**角色模块**：
 * 一个节点 + 一个 md（`## 文字块`）+ 图片/音色两个固定媒体子节点。
 * @param card - /filmflow/library?action=list 里的一张卡
 * @returns 项目对象（root = `card:<id>`）
 */
function cardProject(card) {
  const c = card || {};
  const text = String(c.text || "");
  const sections = Array.isArray(c.sections) ? c.sections : cardSectionsOf(text);
  const shape = {
    kind: "list", item: "文字块",
    fields: [
      { key: "title", label: "文字块", type: "line" },
      { key: "body", label: "内容", type: "text" },
    ],
  };
  /*
   * 卡里的图片节点：**只有一张图**（2026-12-10 用户定）。成品图优先，其次第一张参考图。
   * 卡里仍然有 images[]/outImage 两个字段（老数据），但画布上只显示这一张、只给「换图 / 删图」。
   */
  const cover = cardCoverOf(c);
  const imgNode = {
    key: "参考图", title: "参考图",
    kind: "media", template: "media-image", nodeRole: "gen-image",
    media: cover
      ? { type: "image", model: "", prompt: "", status: "idle", latest: cardFileIt(c, cover, "image") }
      : { type: "image", model: "", prompt: "", latest: null, status: "idle" },
    mediaImages: [],
    children: [],
  };
  const voiceNode = {
    key: "音色", title: "音色",
    kind: "media", template: "media-audio", nodeRole: "gen-audio",
    media: {
      type: "audio", model: "", prompt: "", status: "idle",
      latest: c.voice ? cardFileIt(c, c.voice, "audio") : null,
    },
    /* 参考音频（卡的 voiceRefs[]）= 音频节点的 media.refAudios */
    mediaAudios: (Array.isArray(c.voiceRefs) ? c.voiceRefs : []).map((x) => cardFileIt(c, x, "audio")),
    mediaImages: [], children: [],
  };
  /*
   * 文字 = 框里的文字节点（2026-12-10 起跟画布同构：一个文字节点一份 md 小节）。
   * key 用 `sec:<i>` 是为了跟卡片的写回路径（/filmflow/edit 卡片分支按 line 写那一节）继续对得上。
   */
  const textNodes = sections.map((s, i) => ({
    key: "sec:" + i, title: String(s.title || ("文字" + (i + 1))),
    template: "frame-text", nodeRole: "content",
    src: "角色.md", line: Number(s.line) || 0, whole: false, via: "md",
    text: String(s.body || ""),
    shape: { kind: "list", itemLabel: "文字块", fields: shape.fields },
    shapeOk: true,
    doc: { kind: "item", itemLabel: "文字块", fields: shape.fields, values: { title: s.title, body: s.body }, index: i },
    children: [], canAdd: [], kind: "",
  }));
  const moduleNode = {
    key: "card", title: String(c.name || "角色"), no: "",
    template: "frame-character", nodeRole: "content", identity: "frame-character",
    kind: "aggregate", noBody: true,
    children: [imgNode, voiceNode].concat(textNodes),
    canAdd: ["frame-text"],
  };
  /* 老卡 extras 里的图/音节点保留（文字类已经在迁移时并进 md，不再渲染） */
  const extraStages = (Array.isArray(c.extras) ? c.extras : []).map((x) => {
    if (String(x.kind) !== "image" && String(x.kind) !== "audio") return null;
    const base = {
      key: "x:" + x.id, title: String(x.title || "补充"),
      cardExtra: true, src: "x:" + x.id, children: [],
    };
    if (String(x.kind) === "image") {
      return Object.assign(base, {
        kind: "media", template: "media-image", nodeRole: "gen-image",
        media: { type: "image", model: "", prompt: "", latest: null, status: "idle" },
        mediaImages: (Array.isArray(x.images) ? x.images : []).map((im, i) => ({
          id: "e" + i, file: String(im.file || ""), by: "card", at: String(im.at || ""),
          src: "/filmflow/library?action=file&id=" + encodeURIComponent(c.id) + "&f=" + encodeURIComponent(im.file),
        })),
      });
    }
    return Object.assign(base, {
      kind: "media", template: "media-audio", nodeRole: "gen-audio",
      media: {
        type: "audio", model: "", prompt: "", status: "idle",
        latest: x.voice ? cardFileIt(c, x.voice, "audio") : null,
      },
      mediaImages: [],
    });
  }).filter(Boolean);
  return {
    id: "card:" + c.id,
    root: "card:" + c.id,
    title: String(c.name || "角色"),
    declPath: "",
    agent: null, pendingProposals: [], feed: [], agentMsgs: [],
    stages: [moduleNode].concat(extraStages),
  };
}


		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const react = require("react");
		const h = react.createElement;

		const NS = "filmflow";
		/** 工作台面板 key（画布 + 会话）。 */
		const PANEL_ID = "canvas";
		/** 项目菜单面板 key（第一个页面）。 */
		const PANEL_PROJECTS = "projects";
		/** 上次看的是哪部片 —— 只存一个 id，不存路径（片子挪了也不会坏）。 */
		const PICK_KEY = "filmflow.canvas.pick";

		// ══════════════════════════════════════════════════════════════
		// 样式
		// ══════════════════════════════════════════════════════════════
		//
		// ★ 全部前缀 `ff-` 并挂在 `.ff-root` 下面 —— **绝不能污染官方 UI**：
		//   之前那份页面样式用的是 `.node` / `.tree` / `.md` 这种通用选择器，
		//   放进官方界面会直接改掉对话面板的排版 ✗
		//
		// 颜色一律取官方主题别名（`--dsw-alias-*`，由 ui-theme 的 presenter
		// 写到 body 上），所以**深色/浅色主题都自动跟着变** —— 不是我写死的浅色。
		const CSS = `
.ff-root{position:relative;height:100%;min-height:0;display:flex;flex-direction:column;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);
  font-size:var(--dsh-content-font-size,14px);overflow:hidden;
  padding-top:var(--dsh-frame-top-clearance,0px)}
.ff-bar{flex:none;display:flex;align-items:center;gap:10px;flex-wrap:wrap;
  padding:10px 16px 8px;border-bottom:1px solid var(--dsw-alias-border-l1)}
/* 顶栏下的消息条：出错时一直留着，直到人点 ×（2026-11-02） */
.ff-errbar{flex:none;display:none;align-items:flex-start;gap:10px;margin:8px 16px 0;
  padding:9px 12px;border-radius:8px;font-size:13px;line-height:1.65;
  border:1px solid var(--dsw-alias-state-error-primary);
  background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 11%, transparent)}
.ff-errbar.on{display:flex}
.ff-errbar.ok{border-color:var(--dsw-alias-state-success-primary);
  background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 11%, transparent)}
.ff-errbar-tx{flex:1 1 auto;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}
.ff-errbar-x{flex:none;cursor:pointer;font-size:16px;line-height:1.1;padding:0 4px;user-select:none;
  color:var(--dsw-alias-label-secondary)}
.ff-errbar-x:hover{color:var(--dsw-alias-label-primary)}
.ff-sel{font:inherit;font-size:13px;font-weight:600;padding:3px 6px;border-radius:6px;
  border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-primary);
  cursor:pointer;max-width:46vw}
.ff-sel:hover{border-color:var(--dsw-alias-border-l2)}
.ff-focus-sel{font:inherit;font-size:11.5px;padding:3px 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);max-width:180px}\n.ff-focus-sel:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}\n.ff-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.ff-chips{display:flex;gap:6px;align-items:center}
.ff-sp{flex:1 1 auto}
.ff-btn{font-size:11.5px;line-height:1.5;padding:2px 9px;border-radius:6px;cursor:pointer;
  border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);
  background:transparent;user-select:none;white-space:nowrap}
.ff-btn:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l3,var(--dsw-alias-border-l2))}
.ff-btn.p{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.ff-btn.w{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.ff-btn.off{opacity:.35;cursor:default;pointer-events:none}
/* 刷新按钮的即时反馈（2026-11-04）：请求中变淡、成功闪绿、失败闪红 */
.ff-btn.busy{opacity:.55;pointer-events:none}
.ff-btn.ok{color:var(--dsw-alias-state-success-primary,#3fb950);border-color:currentColor}
.ff-btn.bad{color:var(--dsw-alias-state-danger-primary,#f85149);border-color:currentColor}
.ff-stage{flex:1 1 auto;position:relative;overflow:hidden;cursor:grab;min-height:0}
.ff-stage.drag{cursor:grabbing}
.ff-stage.pannable{cursor:grab}
.ff-stage.pannable.drag{cursor:grabbing}
/* 画布滚动条（2026-12-08 用户：「横向和竖向都加上那组拖拽条」）。
 * 横竖各一条，常显：内容超出某轴时那条变亮、可拖；没超出时压暗、滑块满格（拖不动）。
 * 滑块位置与 VIEW 双向同步（见 updateScrollbars / bindScrollBar）。 */
.ff-scroll{position:absolute;z-index:5;display:block;opacity:.3;background:rgba(255,255,255,.06);border-radius:999px;transition:opacity .15s}
.ff-scroll.on{opacity:1}
.ff-scroll-x{left:8px;right:8px;bottom:3px;height:10px}
.ff-scroll-y{top:8px;bottom:13px;right:3px;width:10px}
.ff-scroll-thumb{position:absolute;background:rgba(255,255,255,.22);border-radius:999px;cursor:grab}
.ff-scroll.on .ff-scroll-thumb{background:rgba(255,255,255,.3)}
.ff-scroll-thumb:hover{background:rgba(255,255,255,.45)}
.ff-scroll-thumb:active{cursor:grabbing;background:rgba(255,255,255,.55)}
.ff-scroll-x > .ff-scroll-thumb{left:0;top:0;height:10px;width:100%}
.ff-scroll-y > .ff-scroll-thumb{left:0;top:0;width:10px;height:100%}
.ff-world{position:absolute;left:0;top:0;transform-origin:0 0;padding:32px;width:max-content;height:max-content;
  /* 2026-12-04：**刻意不写常驻 will-change**。
   * 写过的原因：不提升图层时，每次改 transform 都会把 5900 多个元素整片重画
   * （实测 117–198ms/帧 = 4–8fps）。但常驻提升是**拿清晰度换速度**：图层只按某一档缩放
   * 栅格化一次，之后纯贴图缩放，放大超过那档就发糊（用户当天就报「缩放清晰度有问题」）。
   * 现在由 JS 在交互期间临时加、停手 180ms 后撤掉并强制重栅格（见 applyView / promoteWorld）。 */
  }

/* ── 树 + 导线 ────────────────────────────────────────────────────────
 *
 * 横向树：父节点在左，子列在右。
 *
 * ★ 导线按用户 2026-10-21 给的参照图改成**花括号式**：
 *   父节点右边缘直接接上括号的尖，括号向上弯进第一个子节点、向下弯进最后一个，
 *   中间的子节点从括号的竖直段伸一小截横线出来。
 *   （注释里不要写反引号：这一段在模板字符串里，一个反引号就把 CSS 截断了。）
 *
 *   实现（不画 SVG，纯边框 + 圆角）：
 *     上半括号 = 一个盒子：border-left（竖）+ border-top（横）+ 左上圆角
 *     下半括号 = 同一个盒子翻过来：border-left + border-bottom + 左下圆角
 *   两个盒子的左边缘都在 x=0（贴着父节点右边缘），横边末端落在子节点左边缘（x=34）。
 *
 * ⚠️ 括号两臂的**纵向位置必须量**（--ff-b1 / --ff-b2，由 layoutBraces() 写）：
 *   原来写死 top:9px / bottom:9px，假设"首个子节点就在容器顶上"——
 *   错得很明显：每个节点的子树很高（1 设计故事下面还挂着一串），
 *   那个盒子的中心远在下面 ⇒ 括号整个偏上、跟节点对不上 ✗（用户 2026-10-21 截图报的就是这个）
 *   ⇒ 现在按「首/末子节点的 offsetTop + 高度/2」（布局像素，不含缩放）算出来再写进去。
 *
 *   节点本身**不加框不加底**（用户明确说：只参考导线样式，节点别模仿）。
 */
/*
 * 父节点**垂直居中**于子列（2026-10-30 用户改回来，并给出理由）：
 *   「横线要连接在下游竖线的垂直中心，下游的树枝不要只朝下长，要上下均匀」
 * ⇒ 父节点居中 ⇒ 它的出线正好落在子列竖线的中点，各分支向上向下均匀分布。
 *
 * 为什么 10-29 曾经改成顶部对齐：那时导线画在节点**底边**，居中会让
 * 人物看起来"压在身份/性格下面"。底边导线已经废掉（现在接在垂直中心），
 * 居中不再产生那种错觉 —— 所以恢复居中。
 */
.ff-tree{display:flex;align-items:center;gap:0;position:relative}
/* 2026-12-02 用户：「排列方式还是换回去」—— 子节点回到一列竖排（方块排列已撤销） */
.ff-kids{position:relative;display:flex;flex-direction:column;gap:9px;padding-left:34px}
/* 2026-12-07：根节点去掉后顶层不再有父节点 ⇒ 没有那 34px 的缩进 */
.ff-kids.ff-top{padding-left:2px}
/*
 * 导线层：SVG 绝对定位铺在 world 里，**不占布局空间**（否则会把整棵树挤下去）。
 * z-index 0 / 节点 1：线在节点底下穿过。
 */
.ff-lines{position:absolute;left:0;top:0;pointer-events:none;z-index:0;overflow:visible}
/* 连接线（D39）：图片节点 → 生成单元的行。常显、虚线、不进表格、不参与布局 */
.ff-links{position:absolute;left:0;top:0;pointer-events:none;z-index:0;overflow:visible}
.ff-link-line{fill:none;stroke:var(--ff-line);stroke-width:1.2;stroke-opacity:.85;
  stroke-linecap:round;vector-effect:non-scaling-stroke}
.ff-link-dot{fill:#fff;fill-opacity:.9}
/* 图片节点兼容器（D39）：节点里的参考图 */
/* 我们自己的引用胶囊：官方那个文件图标藏起来，位置让给缩略图 */
[data-composer-chip="ffimg"] svg{opacity:0}
[data-composer-chip="ffimg"] span{color:transparent}
.ff-at-inline{position:fixed;z-index:128;width:16px;height:16px;object-fit:cover;border-radius:3px;pointer-events:none;box-shadow:0 0 0 1px rgba(255,255,255,.25)}
.ff-at-th{width:28px;height:28px;object-fit:cover;border-radius:4px;flex:0 0 auto;background:#000}
.ff-at-entry{padding:7px 10px;cursor:pointer;font-size:12px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.ff-at-entry:hover{background:var(--dsw-alias-bg-layer-3)}
.ff-at-plus{position:fixed;z-index:129;display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;cursor:pointer;font-size:14px;line-height:1;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.ff-at-plus:hover{border-color:var(--dsw-alias-brand-primary)}
.ff-at-chip{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 5px 0 2px;margin:0 2px;border-radius:5px;background:rgba(255,255,255,.1);border:1px solid var(--dsw-alias-border-l2);vertical-align:middle;font-size:11px}
.ff-at-chip .ff-at-at{color:var(--dsw-alias-label-secondary);margin-right:1px}
.ff-at-chip img{width:16px;height:16px;object-fit:cover;border-radius:3px;display:block}
.ff-at-chip .ff-at-ic{width:16px;text-align:center}
.ff-at-chip .ff-at-chip-p{max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:10px;margin-left:2px}
.ff-at-chip .ff-at-chip-t{color:var(--dsw-alias-label-primary)}
.ff-at-picker{position:fixed;z-index:130;display:none;max-height:300px;overflow:auto;padding:4px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;box-shadow:0 10px 28px rgba(0,0,0,.35);font-size:11.5px}
.ff-at-hd{font-size:10.5px;color:var(--dsw-alias-label-tertiary);padding:2px 6px 4px}
.ff-at-it{display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:6px;cursor:pointer}
.ff-at-it.on,.ff-at-it:hover{background:var(--dsw-alias-bg-layer-3)}
.ff-at-tag{flex:0 0 auto;font-size:10px;padding:0 4px;border-radius:4px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.ff-at-nm{flex:0 0 auto;font-weight:600}
.ff-at-pa{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary)}
/* 画风主体（look-one）：没有标题行，整段文字按正常字号显示（用户 2026-11-06） */
.ff-node.look{padding:10px 14px}
.ff-node.look .ff-node-bd{font-size:13.5px;line-height:1.65;white-space:pre-wrap;max-height:none;overflow:visible}
/* 图片节点：自动建的「XXX 参考图」不再显示标题，只留一个很淡的编号 */
.ff-node.media.notitle .ff-node-hd{padding:2px 8px 0;min-height:0;border-bottom:0}
.ff-node.media.notitle .ff-node-hd .ff-node-no{opacity:.45;font-size:10px}
/* 图片节点兼容器（D39）：参考图就显示在预览框里，按钮叠在框内底部 */
.ff-media-thumb.hasref{border:1px dashed var(--dsw-alias-border-l1)}
.ff-media-ref-tag{position:absolute;left:4px;top:4px;font-size:10px;padding:0 5px;border-radius:4px;
  background:rgba(0,0,0,.55);color:#fff;pointer-events:none}
/* 参考图/成品图按钮：放在**预览框下面一行**，不再叠在图上
   （2026-11-13 用户：右上角那三个 ↑↓✕ 会挡住「换成品图」） */
.ff-media-refops{position:static;display:flex;justify-content:flex-end;gap:4px;padding:4px 2px 0;z-index:auto}
.ff-media-refops .ff-media-addimg{font-size:10px;padding:1px 6px;background:rgba(0,0,0,.55);color:#fff;
  border:1px solid rgba(255,255,255,.25);border-radius:5px}
.ff-media-imgs-hd{font-size:11px;color:var(--dsw-alias-label-secondary)}
.ff-media-imgs-strip{display:flex;flex-wrap:wrap;gap:6px}
.ff-media-img-cell{position:relative;width:54px;height:54px;border-radius:6px;overflow:hidden;
  border:1px solid var(--dsw-alias-border-l2)}
.ff-media-img-cell img{width:100%;height:100%;object-fit:cover;display:block;cursor:zoom-in}
.ff-media-img-del{position:absolute;right:1px;top:1px;width:14px;height:14px;line-height:13px;text-align:center;
  font-size:10px;border-radius:50%;background:rgba(0,0,0,.6);color:#fff;cursor:pointer}
.ff-media-addimg{font-size:11px;padding:2px 8px;border-radius:6px;cursor:pointer;
  border:1px dashed var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary)}
.ff-media-addimg:hover{border-color:var(--dsw-alias-brand-primary)}
/* 音频节点（2026-12-02）：预览框里的播放器 + 参考音频清单 */
.ff-media-audio{width:100%;height:34px;display:block}
.ff-media-audio.sm{height:28px;flex:0 0 200px;width:200px;min-width:0}
.ff-media-reflist{display:flex;flex-direction:column;gap:4px;padding:4px 2px 0}
.ff-media-refrow{display:flex;align-items:center;gap:4px}
.ff-media-refrow .ff-media-addimg{font-size:10px;padding:0 6px;line-height:18px}
.ff-world > .ff-tree{position:relative;z-index:1}
/* 导线由 drawConnectors() 用 SVG 画（见 layoutBraces），下面这些伪元素规则已废弃 */
.ff-kids > .ff-tree{position:relative}

/*
 * 节点 = 标题 + 正文，都摊在画布上（用户 2026-10-21：不要二级卡片）。
 * 正文按内容折行，最长 9 行，超出裁掉（点进去编辑时 textarea 会自己长高）。
 */
.ff-node{border-radius:6px;padding:2px 4px;width:max-content;max-width:none;cursor:text;
  color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:2px}
.ff-node-hd{display:flex;align-items:baseline;gap:5px;white-space:nowrap}
/*
 * 连线要在节点**下面**（2026-11-11 用户：「连接线的图层要在节点之下」）。
 *
 * 线本来就在 z-index:0、树是 z-index:1 —— 层级没错，但节点卡片一直是**透明底**，
 * 线从字缝里透出来，看着就像压在字上（截图里 117 条素材连线横穿「画风」正文）。
 * ⇒ 给节点**自己的内容**（标题行 / 正文块）一层不透明底色；子节点容器 .ff-kids 不加，
 *   所以真正的树形导线照旧露出来。底色跟随主题的页面底色 ⇒ 深浅色都不突兀。
 */
.ff-node-hd,.ff-node-bd{background:var(--dsw-alias-bg-base,#000)}
.ff-node-no{font-size:11px;color:var(--dsw-alias-label-secondary)}
.ff-node-t{font-size:13.5px;font-weight:600}
/* 参考资料节点的只读文件清单（2026-11-02）：给 agent 看的，画布上没有任何按钮 */
.ff-refs{margin-top:6px;padding:6px 8px;border-radius:7px;border:1px dashed var(--dsw-alias-border-l2);
  font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-secondary);white-space:pre-wrap}
.ff-refs-hd{font-weight:600;color:var(--dsw-alias-label-primary);margin-bottom:2px}
.ff-refs-it{word-break:break-all;display:flex;align-items:flex-start;gap:8px;justify-content:space-between}
.ff-refs-name{flex:1 1 auto;min-width:0;word-break:break-all}
.ff-refs-del{flex:none;cursor:pointer;opacity:.55;padding:0 2px}
.ff-refs-del:hover{opacity:1;color:var(--dsw-alias-state-error-primary)}
/* 标题空着的人名节点：画一个住手就想去填的空白框（2026-11-02） */
/* 空白人名框：要有高度，鼠标才好点（2026-11-03 用户：单击写不了） */
.ff-node.untitled .ff-node-t{display:inline-block;min-width:88px;min-height:20px;padding:2px 6px;
  border:1px dashed var(--dsw-alias-border-l2);border-radius:4px;vertical-align:middle}
.ff-node.untitled .ff-node-t:hover{border-color:var(--dsw-alias-brand-primary)}
/* 空标题框里给一个淡字「未命名」（2026-12-10 用户：「这个是干什么的」——
 * 光一个虚线空框看不出是个还没起名的节点）：只在空着时显示，进改名就消失。 */
.ff-node.untitled .ff-node-t:empty::before{content:"未命名";opacity:.4;font-weight:400}
/* 「选择文件」—— 参考资料唯一的交互入口（2026-11-02） */
.ff-refs-pick{margin-top:6px;padding:4px 8px;border-radius:6px;cursor:pointer;font-size:11.5px;
  border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);display:inline-block}
.ff-refs-pick:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.ff-node-bd{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);
  white-space:pre-wrap;cursor:text;box-sizing:border-box;
  /*
   * 用户 2026-10-22：「节点内容要全展开，不要埋一半」——
   * ⇒ 去掉 max-height / overflow / 渐隐遮罩，正文有多少显示多少。
   * 2026-11-11 用户：「这种文字节点全部都不限横向宽度」—— 横向不再截断，按内容撑开；
   *   纵向改成默认折叠、单击展开、展开后双击才编辑（见下面 .folded/.expanded）。
   */
  max-width:none;
  border-left:2px solid transparent;padding-left:6px}
.ff-node-bd:hover{border-left-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
/* 只读正文（大纲这类派生视图）：右键/单击都不进编辑 */
.ff-node-bd.ro{cursor:default}
.ff-node-bd.ro:hover{border-left-color:transparent;color:var(--dsw-alias-label-secondary)}
.ff-node-bd.empty{color:var(--dsw-alias-label-secondary);opacity:.7;font-style:italic}
/* 紧凑档：正文限高，超出滚动（滚动条细一点，不抢视线） */
/* 正文默认折叠：只露前 140px（约 6 行），单击展开全部；展开后双击才进编辑（2026-11-11） */
.ff-node-bd.folded{max-height:140px;overflow:hidden;position:relative;
  -webkit-mask-image:linear-gradient(#000 72%,transparent);mask-image:linear-gradient(#000 72%,transparent)}
.ff-node-bd.folded::after{content:"单击展开";position:absolute;right:0;bottom:0;
  font-size:10px;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-base,#000);padding:0 3px}
.ff-node-bd.expanded{max-height:none;overflow:visible;-webkit-mask-image:none;mask-image:none}
.ff-node-bd.expanded::after{content:none}

.ff-node-bd.compact{max-height:140px;overflow:auto;scrollbar-width:thin}
.ff-node-bd.compact::-webkit-scrollbar{width:5px}
.ff-node-bd.compact::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border-radius:3px}
/* 模型选择节点（shape.kind === "select"）：正文位置就是一个下拉 */
.ff-node-bd.sel{padding:4px 6px}
.ff-node-sel{font:inherit;font-size:12.5px;width:100%;box-sizing:border-box;padding:3px 6px;
  border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);
  color:var(--dsw-alias-label-primary);cursor:pointer}
.ff-node-sel:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.ff-node-sel-warn{font-size:11px;color:var(--dsw-alias-state-warning-primary);margin-top:4px}
/* 伪节点：布局上像子节点，功能上不独立（无 ＋/✕，改它=改上游文件那一段） */
.ff-node.pseudo .ff-node-t{font-weight:500;font-size:13px}
.ff-node.pseudo .ff-node-bd{/* 同样全展开（用户：不要埋一半） */}
.ff-node-bd.count{font-size:11px;font-style:italic;opacity:.65;max-height:none;
  -webkit-mask-image:none;mask-image:none;border-left-color:transparent}
.ff-node-bd.err{color:var(--dsw-alias-state-error-primary)}
/* 正文编辑框：宽度跟着正文块走（2026-11-13 用户：「编辑状态是全展开的」） */
.ff-node-bd > .ff-inline-edit{width:100%;min-width:320px;max-width:min(78vw,1000px)}
.ff-inline-edit,.ff-inline-rename{width:280px;max-width:100%;box-sizing:border-box;font:inherit;font-size:12px;
  line-height:1.55;padding:2px 4px;border-radius:5px;resize:none;overflow:hidden;
  border:1px solid var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-base);
  color:var(--dsw-alias-label-primary)}
.ff-inline-rename{font-size:13.5px;font-weight:600;padding:1px 4px}
.ff-node:hover{background:var(--dsw-alias-bg-layer-1)}
.ff-node.leaf,.ff-node.content{font-size:12.5px;color:var(--dsw-alias-label-secondary)}
.ff-node.stage{font-weight:600;font-size:13.5px}
.ff-node.root{font-size:15px;font-weight:700}
.ff-node.sel{background:var(--dsw-alias-bg-layer-2);box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}
.ff-node.warn{color:var(--dsw-alias-state-warn-primary)}
.ff-node .ff-sub{font-size:10px;color:var(--dsw-alias-label-secondary);font-weight:400}

/* ── 节点卡片 ──────────────────────────────────────────────────────── */
.ff-card{display:none !important;position:absolute;right:12px;top:12px;width:390px;max-height:calc(100% - 24px);
  display:none;flex-direction:column;gap:7px;overflow:auto;padding:12px;
  border:1px solid var(--dsw-alias-brand-primary);border-radius:10px;
  background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-base));
  box-shadow:0 10px 30px rgba(0,0,0,.16);z-index:5}
.ff-card.on{display:flex}
.ff-card h3{margin:0;font-size:13.5px;font-weight:600}

/* ── 节点上的结构操作按钮（2026-10-21 P2）─────────────────────────────
 * 悬停才出现；按钮本身很小，不抢节点的视觉重心。
 */
/* 表格节点（分镜脚本，2026-11-02）：**横向不限宽**，让表格自己撑开 */
.ff-node.tbl{max-width:none;width:max-content}
.ff-node.tbl .ff-node-bd{width:max-content;max-width:none;overflow-x:visible;white-space:normal}
/* 表格节点永远全览：紧凑档的 140px 限高对它不生效，也不给折叠 */
/* 表格节点：默认折叠成 10 行，可滚；点一下全展开（2026-11-03 用户） */
.ff-node.tbl .ff-node-bd{overflow-y:auto;overflow-x:visible;scrollbar-width:thin}
/* 高度与滚动由 JS 按折叠状态设置（见 renderTableInto），这里不写死 */
.ff-tbl-wrap{max-width:none;overflow-x:visible}
.ff-tbl{border-collapse:collapse;font-size:11.5px;line-height:1.5;white-space:nowrap}
.ff-tbl th,.ff-tbl td{border:1px solid var(--dsw-alias-border-l1);padding:3px 8px;text-align:left;vertical-align:top}
.ff-tbl th{background:var(--dsw-alias-bg-layer-2);font-weight:600}
.ff-tbl td{white-space:pre-wrap;min-width:56px}
.ff-tbl-grp td{background:var(--dsw-alias-bg-layer-2);font-weight:600}
.ff-node{position:relative}
/* 2026-12-08 用户：「大大小小的框，头框太多了，极简、清晰」。
 * 2026-12-02 那条白框是**旧脑图版式**留下的（当时节点直接浮在画布上，没框看不清）；
 * 现在父子关系用面板框表达，格子里再画白框就是一层套一层 ⇒ 面板内一律不画节点框；
 * 只有最外层单独存在的叶子卡（参考资料这类）留一道很淡的边。 */
.ff-node:not(.media):not(.tbl):not(.edit){border:0}
/* 大板块里的普通节点一律不画框；框只画在「板块里的每一个模块」上（.ff-cell） */
.ff-leaf > .ff-node:not(.media):not(.tbl):not(.edit){border:0}
/*
 * 工具按钮：贴着节点右边缘（margin 0），中间那点空隙用 **padding** 给 ——
 * padding 属于按钮容器，鼠标从节点滑向按钮的途中一直在 hover 区里，
 * 不会「一离开节点按钮就消失，离得远还点不着」（用户 2026-11-03）。
 */
/*
 * 按钮条的宽度必须写死成 max-content（2026-12-10 用户：「你是怎么想出这么丑的排版的」）：
 * 绝对定位 + left:100% / right:6px 时 width:auto 是 shrink-to-fit，
 * 可用宽度算出来是 0，于是整条被压到"一个字"宽 —— 单字按钮看着正常，
 * 两个字的「入库」就被挤成竖排两行。
 */
.ff-node-ops{position:absolute;left:100%;margin-left:0;padding-left:8px;top:0;width:max-content;
  display:none;gap:2px;align-items:center;z-index:3}
/* 表格节点太宽：钉在标题行右端，并给标题留出按钮的位置 */
.ff-node.tbl .ff-node-ops{left:auto;right:0;margin-left:0;top:0}
.ff-node.tbl .ff-node-hd{padding-right:108px}
/*
 * 图片节点（2026-11-05 用户报「有图的图片节点鼠标放上去没有工具卡片、删不掉」）：
 * 它 overflow:hidden（为了让图片贴齐圆角），而通用规则把按钮放在节点外面
 * → 被裁掉、点不到。这里把按钮放回节点内部右上角，并盖在图片上面。
 */
.ff-node.media .ff-node-ops{left:auto;right:6px;top:6px;margin-left:0;padding:2px 4px;
  border-radius:6px;background:rgba(0,0,0,.55);z-index:4}
.ff-node.media .ff-node-hd{padding-right:92px}
.ff-node:hover .ff-node-ops,.ff-node.ops-on .ff-node-ops{display:flex}
button.ff-op{font:11px/1 inherit;padding:2px 5px;border-radius:5px;cursor:pointer;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);
  color:var(--dsw-alias-label-secondary);
  /* 一行、不压缩、高度统一（单字 = 20×20 方块，两个字的「入库」按字数变宽） */
  box-sizing:border-box;white-space:nowrap;flex:0 0 auto;min-width:20px;height:20px;padding:0 5px;
  display:inline-flex;align-items:center;justify-content:center}
button.ff-op:hover{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}

/* 「N 个子节点（点开）」折叠开关 —— 子节点太多时的默认形态 */
.ff-more{font-size:12px;color:var(--dsw-alias-brand-primary);cursor:pointer;white-space:nowrap;
  padding:2px 6px;border-radius:6px;border:1px dashed var(--dsw-alias-border-l2)}
.ff-more:hover{background:var(--dsw-alias-bg-layer-2)}

/* 模板菜单（点 ＋ 弹出来） */
.ff-tpl{position:fixed;z-index:40;min-width:210px;max-height:60vh;overflow:auto;
  display:flex;flex-direction:column;gap:2px;padding:8px;
  border:1px solid var(--dsw-alias-border-l2);border-radius:10px;
  background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-base));
  box-shadow:0 12px 32px rgba(0,0,0,.18)}
.ff-tpl-hd{font-size:11px;color:var(--dsw-alias-label-secondary);padding:2px 6px 6px}
button.ff-tpl-it{text-align:left;font:inherit;font-size:12.5px;padding:6px 8px;border-radius:7px;
  border:0;background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}
button.ff-tpl-it:hover{background:var(--dsw-alias-bg-layer-2)}
/* 模板菜单：搜索框 + 分组标题（B5） */
.ff-tpl-search{font:inherit;font-size:12.5px;margin:0 0 6px;padding:5px 8px;border-radius:7px;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.ff-tpl-search:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.ff-tpl-list{display:flex;flex-direction:column;gap:2px;max-height:46vh;overflow:auto}
.ff-tpl-group{font-size:10.5px;color:var(--dsw-alias-label-secondary);padding:6px 6px 2px}
.ff-tpl-empty{font-size:12px;color:var(--dsw-alias-label-secondary);padding:8px 6px}
.ff-tpl-custom{margin:0 0 6px;border:1px dashed var(--dsw-alias-border-secondary,rgba(0,0,0,.18))!important;color:var(--dsw-alias-brand-primary,#2563c4)}
/* 角色库取卡：一行一张卡（缩略图 + 名字），不写说明 */
.ff-tpl-it.ff-cardpick{display:flex;align-items:center;gap:8px}
.ff-cardpick-im{width:22px;height:22px;border-radius:4px;object-fit:cover;flex:none;background:var(--dsw-alias-bg-layer-2)}

/* 删除确认条（替掉原生 confirm） */
.ff-confirm{position:fixed;z-index:41;width:280px;display:flex;flex-direction:column;gap:10px;
  padding:12px 14px;border:1px solid var(--dsw-alias-state-warn-primary);border-radius:10px;
  background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-base));
  box-shadow:0 14px 36px rgba(0,0,0,.22);font-size:13px;color:var(--dsw-alias-label-primary)}
.ff-confirm-row{display:flex;gap:8px;justify-content:flex-end}
.ff-card .ff-mono{font:10.5px/1.5 ui-monospace,Consolas,monospace;color:var(--dsw-alias-label-secondary);
  word-break:break-all}
.ff-card label{font-size:10.5px;color:var(--dsw-alias-label-secondary);margin-top:4px}
.ff-card input,.ff-card textarea{width:100%;box-sizing:border-box;font:inherit;font-size:12.5px;
  padding:6px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);resize:vertical}
.ff-card input:focus,.ff-card textarea:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.ff-card textarea{min-height:200px}
.ff-card .ff-row{display:flex;gap:8px;align-items:center;margin-top:4px}
.ff-msg{font-size:11px;line-height:1.6;color:var(--dsw-alias-label-secondary);white-space:pre-wrap}
.ff-msg.err{color:var(--dsw-alias-state-error-primary)}
.ff-msg.ok{color:var(--dsw-alias-state-success-primary)}
.ff-empty{padding:28px 16px;font-size:12.5px;line-height:1.9;color:var(--dsw-alias-label-secondary)}

/* ── 画布 v2（2026-12-07 定；2026-12-08 两次极简）──────────────────────
 * 用户 2026-12-08：「横向的每个大板块不需要格子，把标题写清楚就行了；
 * 每个板块里面竖着排的每一个模块（比如某一个具体人物的所有信息）才用框子框。」
 * ⇒ 大板块 = **只有标题**（一道下划线），不套外框；
 *   板块里的每一个模块（人物/场景/道具/世界观…）= 一个带框的卡片；
 *   卡片内部是「左标签 / 右正文」的属性行，不再套任何框。
 */
.ff-flow{display:flex;align-items:flex-start;gap:44px}
.ff-unit{position:relative;flex:0 0 auto;display:flex;flex-direction:column;max-width:100%}
.ff-panel{border:0;border-radius:0;padding:0;background:transparent;
  display:flex;flex-direction:column;gap:10px;max-width:1100px}
.ff-panel > .ff-node{width:100%;box-sizing:border-box}
/* 大板块的标题：写清楚，下面一道淡线，不画框 */
.ff-panel > .ff-node > .ff-node-hd{border-bottom:2px solid rgba(255,255,255,.2);padding-bottom:6px}
.ff-panel > .ff-node > .ff-node-hd .ff-node-t{font-size:16px;font-weight:700}
/* 全单元里节点不再有黑底色块（以前为了挡导线才加的，现在没有父子导线了） */
.ff-unit .ff-node-hd,.ff-unit .ff-node-bd{background:transparent}
.ff-unit .ff-node-ops{left:auto;right:0;top:0;padding-left:0}
.ff-unit .ff-node-hd{padding-right:64px}
/* 板块里的每一个模块 = 一个带框的卡片（人物/场景/道具/世界观…） */
.ff-cells{display:flex;flex-direction:column;gap:12px;align-items:stretch}
.ff-cell{flex:0 0 auto;width:400px;box-sizing:border-box;display:flex;flex-direction:column;gap:7px;
  padding:10px 12px 12px;border:2.5px solid rgba(255,255,255,.22);border-radius:10px}
.ff-cell.auto{width:auto;border:0;padding:0}
.ff-cell > .ff-node{width:100%;box-sizing:border-box}
.ff-cell > .ff-node > .ff-node-hd .ff-node-t{font-size:15px;font-weight:700}
/* 属性行：左标签 / 右正文，两列，不画框 */
.ff-fields{display:flex;flex-direction:column;gap:9px}
/* 角色模块里的媒体控件（2026-12-09）：生成/提示词全摊在面上，但统一成同一套尺寸 */
.ff-cell .ff-media-prompt-edit{width:100%;max-width:none;margin:6px 0 0;box-sizing:border-box;
  font:inherit;font-size:11.5px;line-height:1.6}
.ff-cell .ff-media-refops{justify-content:flex-start;gap:6px;padding:4px 0 0}
.ff-cell .ff-media-refops .ff-media-addimg{font-size:11px;padding:3px 10px;border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary)}
.ff-cell .ff-media-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.ff-cell .ff-media-row .ff-media-pick{height:28px;font-size:11.5px;border-radius:7px;max-width:100%}
/* 下拉别被压扁（2026-12-10 用户：「貌似还改不了比例」）：实测这两个 select 被 flex 挤到
 * 13px / 32px，文字只露一截（看着像「169 / 1K」），点开才知道能选。给个最小宽度，装不下就换行。 */
.ff-cell .ff-media-row .ff-media-pick{flex:0 0 auto;min-width:110px}
.ff-cell .ff-media-sel{flex:1 1 120px;min-width:0}
.ff-cell .ff-media-sel-in{min-width:0;width:100%;max-width:none;height:28px;font-size:11.5px}
.ff-cell .ff-media-ctrls{max-width:none}
.ff-cell .ff-media-thumb{border-radius:8px;overflow:hidden}
.ff-field{padding:0;display:flex;flex-direction:column}
/* 元素框：一圈边把"属于同一个主体"的普通节点圈起来；框里节点本身不变 */
.ff-frame{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:8px 8px 10px;background:transparent}
.ff-frame-kids{display:flex;flex-direction:column;gap:10px;margin-top:6px}
.ff-frame-empty{font-size:11.5px;color:var(--dsw-alias-label-secondary);padding:6px 2px}
/* 框的标题卡不画自己的边：整框只有一层轮廓（2026-12-10 用户：多了一层框） */
.ff-frame-hd{border-color:transparent !important;background:transparent !important;box-shadow:none !important}
.ff-frame-hd .ff-node-bd{display:none}
.ff-frame-hd .ff-node-t,.ff-frame-hd .ff-sub,.ff-frame-hd .ff-node-no{display:none}
/* 框外面那层格子不要再画边：框本身已经是那一层（2026-12-10 用户：中间多一层） */
.ff-cell-frame{border:0 !important;padding:0 !important;background:transparent !important;border-radius:0 !important}
.ff-field > .ff-node{display:grid;grid-template-columns:78px minmax(0,1fr);column-gap:12px;align-items:start;
  width:100%;box-sizing:border-box}
.ff-field > .ff-node > .ff-node-hd{grid-column:1;padding-right:0;white-space:normal}
.ff-field > .ff-node > .ff-node-hd .ff-node-t{font-size:11px;font-weight:500;color:var(--dsw-alias-label-tertiary)}
.ff-field > .ff-node > .ff-node-bd{grid-column:2;padding-left:0;border-left:0}
.ff-field > .ff-fields{margin-left:90px}
.ff-field .ff-fields{padding-left:0}
.ff-field .ff-node-hd,.ff-field .ff-node-bd{background:transparent}
/* 属性行不显示编号（名字/序号只在主体和顶层那里有意义） */
.ff-cell .ff-node-no,.ff-field .ff-node-no{display:none}
/* 属性行里的媒体节点：不要外框，图/播放器自己就是内容 */
.ff-field > .ff-node.media{display:flex;flex-direction:column;grid-template-columns:none}
.ff-field .ff-node.media{border-color:transparent;background:transparent}
.ff-cell .ff-node-bd,.ff-field .ff-node-bd{max-height:220px;overflow:auto;scrollbar-width:thin}
/* 空着的文字节点 = 一个白框（2026-12-10 用户：「文字节点也要白框」，
 * 「保持跟其他节点的样式、尺寸都一样」）：虚线 / 圆角 / 内距跟标题那个空框同一套，
 * 底用页面底色（浅色主题就是白的），点一下就能写；不写「空」字。
 * 放在 .ff-field 那几条之后，免得框里那行把边框和底色又抹掉。 */
.ff-node-bd.empty.blankbox,
.ff-field > .ff-node > .ff-node-bd.empty.blankbox{
  display:inline-block;box-sizing:border-box;min-width:88px;min-height:20px;padding:2px 6px;
  border:1px dashed var(--dsw-alias-border-l2) !important;border-radius:4px;
  background:var(--dsw-alias-bg-base,#fff);
  color:var(--dsw-alias-label-secondary);font-style:normal;opacity:1;
  max-height:none;overflow:visible}
.ff-node-bd.empty.blankbox:hover{border-color:var(--dsw-alias-brand-primary) !important;
  color:var(--dsw-alias-label-primary)}
.ff-leaf{flex:0 0 auto;width:300px}
.ff-leaf > .ff-node{width:100%;box-sizing:border-box}
.ff-leaf.media,.ff-leaf.tbl{width:auto}
.ff-leaf.media > .ff-node,.ff-leaf.tbl > .ff-node{width:auto}

/* 导线颜色：参照图那种石板蓝灰；深色主题提亮一档，否则看不见 */
.ff-root{--ff-line:rgba(96,124,148,.85)}
body[data-ds-dark-theme] .ff-root{--ff-line:rgba(158,184,204,.7)}

/* ── 提案卡：长在 agent 调 filmflow_propose 的那张工具卡上 ─────────────
 * 位置由官方工具树决定 —— 就在 agent 说出"我想这么改"的那一刻，
 * 不在画布上抢地方，也不是我在对话流里另塞的一行。
 */
.ff-tool{border:1px solid var(--dsw-alias-state-warn-primary);border-radius:10px;
  background:var(--dsw-alias-bg-layer-1);padding:10px 12px;display:flex;flex-direction:column;gap:7px;
  font-size:13px;color:var(--dsw-alias-label-primary);max-width:100%}
.ff-tool.done{border-color:var(--dsw-alias-border-l2);background:transparent}
.ff-tool-hd{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;font-size:12px;
  color:var(--dsw-alias-state-warn-primary);font-weight:600}
.ff-tool.done .ff-tool-hd{color:var(--dsw-alias-label-secondary)}
.ff-tool-hd b{color:var(--dsw-alias-label-primary);font-weight:600}
.ff-tool-why{font-size:13px;line-height:1.65;color:var(--dsw-alias-label-primary);white-space:pre-wrap;word-break:break-word}
.ff-tool-btns{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.ff-tool-pre{margin:0;font:11.5px/1.6 ui-monospace,Consolas,monospace;white-space:pre-wrap;
  word-break:break-word;max-height:260px;overflow:auto;padding:8px 10px;border-radius:8px;
  background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);
  color:var(--dsw-alias-label-secondary)}
.ff-tool-note{font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.ff-tool-note.err{color:var(--dsw-alias-state-error-primary)}
.ff-tool-note.ok{color:var(--dsw-alias-state-success-primary)}
button.ff-btn{background:transparent;font-family:inherit}

/* ── 布局：56px 控制条 / 项目菜单 / 工作台（画布 + 会话）─────────────────
 *
 * 用户 2026-10-20 定的页面流：
 *   第一个页面 = **项目菜单**（这部片库里有哪几部片）
 *   点进项目 = **画布**，右边是 **Agent 会话框**
 *   一个项目绑一个会话 ⇒ 项目里不要"项目选择侧边栏"
 *
 * 所以左边那条不是侧边栏，是 56px 的**控制条**（官方框架折叠后就是 56px，
 * 它自己的文档也要求 occupant 在折叠时画一条控制轨）。
 */
.ff-rail{height:100%;display:flex;flex-direction:column;align-items:center;gap:4px;
  padding:10px 0 8px;background:var(--dsw-specific-sidebar-fill,transparent);overflow:hidden}
.ff-rail-btn{flex:none;width:38px;height:34px;display:flex;align-items:center;justify-content:center;
  border-radius:8px;cursor:pointer;color:var(--dsw-alias-label-secondary);border:none;background:transparent}
.ff-rail-btn:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.ff-rail-btn.on{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.ff-rail-btn[disabled]{opacity:.35;cursor:default}
.ff-rail-sp{flex:1 1 auto}
.ff-rail-list{width:100%;overflow:auto;padding:0 6px;display:flex;flex-direction:column;gap:2px}
.ff-rail-item{font-size:12.5px;line-height:1.5;padding:5px 8px;border-radius:6px;cursor:pointer;
  color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ff-rail-item:hover{background:var(--dsw-alias-bg-layer-1)}
.ff-rail-head{font-size:11px;color:var(--dsw-alias-label-secondary);padding:6px 8px 2px;width:100%;
  box-sizing:border-box;text-align:left}

/* ── 项目菜单（第一个页面）───────────────────────────────────────────── */
/* 媒体节点的提示词输入框与调节器（用户 2026-10-22 定的位置：预览与提示词下面） */
.ff-media-prompt-edit{width:auto;max-width:280px;margin:6px 8px 0;box-sizing:border-box;font:inherit;font-size:11.5px;line-height:1.5;
  color:var(--dsw-alias-label-secondary);background:transparent;
  border:0;border-bottom:1px solid var(--dsw-alias-border-l2);border-radius:0;padding:2px 0;resize:vertical;min-height:40px}
.ff-media-prompt-edit:focus{outline:none;border-bottom-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary)}
/* 图片节点头上的「风格提示词」框：和画面提示词同款，但底下有一条分隔，别混成一块 */
.ff-media-style-edit{margin-top:2px;border-bottom:2px solid var(--ff-line)}
/* 「引用画风：X」+ 缩略图（2026-11-10） */
.ff-lookref{display:flex;align-items:center;gap:6px;padding:4px 8px 2px;flex-wrap:wrap}
.ff-lookref-t{font-size:11px;color:var(--dsw-alias-label-secondary)}
.ff-lookref-img{width:34px;height:34px;object-fit:cover;border-radius:5px;border:1px solid var(--ff-line)}
/* 依赖线图层（和导线同一套定位规则） */
.ff-deps{position:absolute;left:0;top:0;pointer-events:none;z-index:0;overflow:visible}
.ff-media-ctrls{display:flex;flex-wrap:wrap;gap:6px 8px;width:100%;max-width:300px;margin-top:2px}
.ff-media-sel{display:flex;flex-direction:column;gap:2px}
.ff-media-sel-lb{font-size:10px;color:var(--dsw-alias-label-secondary)}
.ff-media-sel-in{font:inherit;font-size:11px;padding:2px 4px;border-radius:5px;min-width:112px;max-width:150px;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);
  color:var(--dsw-alias-label-primary)}
.ff-media-sel-in:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}

/* 宽度：不限（试验档）—— 解除 360px 上限，长段落少折几行 */
/*
 * 宽模式要点：光把 max-width 设成 none 不够 —— flex 列会把节点**压到最窄**（实测节点只剩 27px，
 * 文字反而更多行）。必须 width:max-content 让它按内容撑开，再用 max-width 兜一个上限，
 * 否则一段两千字会把画布撑成一条横线。
 */
.ff-root.wide .ff-node{width:max-content;max-width:min(1100px, 92vw)}
.ff-root.wide .ff-node-bd{width:max-content;max-width:100%;min-width:0}
.ff-root.wide .ff-node-t{white-space:normal}
.ff-root.wide .ff-node.media{width:auto;max-width:320px}

/* 顶级节点横向并排（版式：横向）
.ff-kids.row{display:flex;flex-direction:row;align-items:flex-start;gap:22px;padding-left:34px;width:max-content;flex:0 0 auto}
.ff-kids.row::before,.ff-kids.row::after{display:none}
.ff-kids.row > .ff-tree{align-items:flex-start;flex:0 0 auto;width:320px}
/* 横向版式里子列不能被压扁：flex 会按可用空间收缩，节点就挤成一团了 */
.ff-kids.row .ff-node{flex-shrink:0}
.ff-kids.row .ff-node-bd{min-width:200px}

/* 画布右上角：积分与生成记录（只读）
.ff-hud{position:absolute;right:12px;top:8px;z-index:6;pointer-events:auto;
  background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);
  border-radius:9px;padding:5px 9px;font-size:11.5px;color:var(--dsw-alias-label-secondary);
  max-width:260px}
.ff-hud-sum{cursor:pointer;font-weight:600;color:var(--dsw-alias-label-primary)}
.ff-hud-list{display:none;flex-direction:column;gap:3px;margin-top:6px;max-height:40vh;overflow:auto}
.ff-hud.open .ff-hud-list{display:flex}
.ff-hud-row{display:flex;gap:6px;align-items:baseline;white-space:nowrap}
.ff-hud-when{opacity:.65;font-variant-numeric:tabular-nums}
.ff-hud-name{flex:1;overflow:hidden;text-overflow:ellipsis}
.ff-hud-st{color:var(--dsw-alias-brand-primary)}
.ff-hud-st.err{color:var(--dsw-alias-state-error-primary)}
.ff-hud-empty{opacity:.6}

/* ── 媒体节点（图片/视频/音频）──────────────────────────────── */
.ff-node.media{max-width:320px;min-width:120px;gap:6px;cursor:default}
/*
 * 极简（用户 2026-11-05 第 3 条：「整个节点你可以全部重新做，极简，不要多余的大框小框」）：
 * 图片节点 = 图 + 一行提示词 + 两个下拉，外面不留框、里面不留框。
 */
.ff-node.media{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);padding:0;border-radius:10px;overflow:hidden;box-shadow:none}
.ff-node.media .ff-node-hd{border:0;background:transparent;padding:6px 8px 0}
/* 缩略框：宽固定，高由 padding-top（比例）决定；图片绝对定位铺满 */
.ff-media-thumb{position:relative;width:100%;max-width:none;height:auto;border-radius:0;overflow:hidden;
  background:transparent;border:0}
.ff-media-thumb img{position:static;display:block;width:100%;height:auto;object-fit:cover}
.ff-media-thumb video{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:contain;background:var(--dsw-alias-bg-base)}
.ff-media-thumb.audio{height:64px;display:flex;align-items:center;justify-content:center}
.ff-media-thumb .ff-media-play{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
  background:rgba(0,0,0,.28);color:#fff;font-size:22px;cursor:pointer;opacity:0;transition:opacity .12s}
.ff-media-thumb:hover .ff-media-play{opacity:1}
.ff-media-empty{width:300px;height:120px;border-radius:8px;border:1px dashed var(--dsw-alias-border-l2);
  display:flex;align-items:center;justify-content:center;font-size:12px;
  color:var(--dsw-alias-label-secondary)}
.ff-media-meta{display:flex;align-items:center;gap:8px;font-size:11.5px;
  color:var(--dsw-alias-label-secondary);flex-wrap:wrap}
.ff-media-prompt{font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-secondary);
  max-width:300px;white-space:pre-wrap;word-break:break-word}
.ff-media-bar{display:flex;align-items:center;gap:6px;margin-top:2px}
.ff-media-prog{font-size:11.5px;color:var(--dsw-alias-brand-primary)}
.ff-media-err{font-size:11.5px;color:var(--dsw-alias-state-error-primary);max-width:300px}

/* 素材库 / 查看器 */
.ff-assets{position:fixed;top:0;right:0;bottom:0;left:var(--ff-rail-w,56px);z-index:62;display:flex;flex-direction:column;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.ff-assets-bar{display:flex;align-items:center;gap:8px;padding:10px 16px;
  border-bottom:1px solid var(--dsw-alias-border-l2);flex-wrap:wrap}
.ff-assets-grid{flex:1;overflow:auto;padding:14px 16px 60px;
  display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px;align-content:start}
/* 角色库新建（2026-12-09）：跟片库那一块同一个样子，只是没有骨架包 */
.ff-assets-new{padding:12px 16px 0}
.ff-assets-new .ff-new{margin:0}
.ff-asset-card{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;overflow:hidden;
  background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;cursor:pointer}
.ff-asset-card:hover{border-color:var(--dsw-alias-brand-primary)}
.ff-asset-card .im{width:100%;height:140px;object-fit:cover;display:block;background:#000}
.ff-asset-card .info{padding:7px 9px;display:flex;flex-direction:column;gap:3px}
.ff-asset-card .t{font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ff-asset-card .m{font-size:11px;color:var(--dsw-alias-label-secondary)}
/* 采用态（2026-11-05）：一个生成单元只有一条被采用，卡片上直接标出来 */
.ff-asset-card.p{border-color:var(--dsw-alias-brand-primary)}
.ff-asset-card .ff-asset-acts{display:flex;gap:6px;margin-top:4px;flex-wrap:wrap}
.ff-asset-card .ff-asset-acts .ff-btn{font-size:10.5px;padding:1px 7px}
.ff-viewer{position:fixed;inset:0;z-index:64;background:rgba(0,0,0,.86);
  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px}
.ff-viewer img,.ff-viewer video{max-width:86vw;max-height:78vh;border-radius:8px;background:#000}
.ff-viewer .bar{display:flex;gap:8px;align-items:center;color:#ddd;font-size:12px}
/* 分镜表：行内删除 + 加一行（这两格是**虚拟列**，不写进 md） */
.ff-tbl-op{width:26px;min-width:26px;max-width:26px;cursor:pointer;text-align:center;
  color:var(--dsw-alias-label-secondary);opacity:.45;user-select:none}
.ff-tbl-op:hover{opacity:1;color:var(--dsw-alias-state-error-primary)}
/* 生成单元标号列（2026-11-15 用户：加在镜号前面）：虚拟列，不写进 md；并组时竖跨整组 */
.ff-tbl-unit{width:46px;min-width:46px;max-width:46px;text-align:center;padding:2px 3px;
  font-size:10.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;
  border-right:1px dashed var(--dsw-alias-border-l2)}
.ff-tbl-unit .ff-unit-id{display:inline-block;padding:0 5px;border-radius:4px;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);
  font-variant-numeric:tabular-nums;letter-spacing:.02em}
.ff-tbl-unit .ff-unit-id:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary)}
th.ff-tbl-unit{color:var(--dsw-alias-label-tertiary)}
/* 行内生成 + 预览两格（虚拟列：只渲染，不写进 md） */
.ff-tbl-gen{width:74px;min-width:74px;max-width:74px;cursor:pointer;text-align:center;
  font-size:11.5px;padding:3px 6px;border-radius:6px;user-select:none;
  border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
.ff-tbl-gen:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.ff-tbl-gen.run{border-style:dashed;color:var(--dsw-alias-brand-primary)}
.ff-tbl-gen.done{color:var(--dsw-alias-label-secondary)}
.ff-tbl-thumb{width:56px;min-width:56px;max-width:56px}
.ff-tbl-thumb-cell{width:56px;text-align:center}
.ff-tbl-gen-cell{text-align:center}
.ff-tbl-thumb-img{width:40px;height:24px;object-fit:cover;border-radius:4px;cursor:pointer;
  border:1px solid var(--dsw-alias-border-l2);display:inline-block;vertical-align:middle}
/* 视频缩略图（2026-11-15 用户：「预览里无法预览，胶囊也太小」）：直接渲染 <video> 首帧，56×32 */
.ff-tbl-thumb-vid{width:56px;height:32px;object-fit:cover;border-radius:4px;cursor:pointer;background:#000;
  border:1px solid var(--dsw-alias-border-l2);display:inline-block;vertical-align:middle}
.ff-tbl-thumb-vid:hover{border-color:var(--dsw-alias-brand-primary)}
.ff-tbl-thumb-tag{width:28px;height:22px;line-height:20px;margin:0 auto;border-radius:4px;cursor:pointer;
  border:1px solid var(--dsw-alias-border-l2);font-size:11px;color:var(--dsw-alias-label-secondary)}
.ff-tbl-thumb-tag:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
td.ff-tbl-span{vertical-align:middle}
/* 生成/预览不是一个"列"：行尾两个窄格的小图标，跟 ✕ 一样是操作，不是数据 */
.ff-tbl-gen-cell{width:34px;min-width:34px;max-width:34px;padding:2px}
.ff-tbl-thumb-cell{width:auto;min-width:54px;max-width:none;padding:2px}
/* 2026-12-02 用户：预览格展示**全部**素材，新素材排右边（一行横向排开） */
.ff-tbl-thumbs{display:flex;gap:3px;align-items:center;flex-wrap:nowrap}
/* 2026-12-02：预览格下面的「编 / 延」 */
.ff-asset-ops{display:flex;gap:3px;margin-top:3px}
.ff-asset-op{font-size:10.5px;line-height:1;padding:2px 5px;border-radius:4px;cursor:pointer;opacity:.8}
.ff-asset-op:hover{opacity:1}
/* 行尾操作格：▶ 生成 + ✕ 删行（都不占"数据列"，表头只有一个空格） */
/* 参数格：一格显示「清晰度 · 模型 · 比例」，点开是三个下拉 */
.ff-tbl-params{width:104px;min-width:104px;max-width:104px;padding:2px 4px;vertical-align:middle}
.ff-params{position:relative}
.ff-params-sum{font-size:11px;line-height:20px;padding:0 4px;border-radius:5px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.ff-params-sum:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary)}
.ff-params-pop{position:absolute;right:0;top:calc(100% + 4px);z-index:80;display:flex;flex-direction:column;gap:8px;padding:9px 10px;width:430px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 28px rgba(0,0,0,.38)}
/* 生成参数四列（清晰度 / 模型 / 比例 / 提示词）+ ▶ + 预览 */
.ff-tbl-p1{width:74px;min-width:74px;max-width:74px}
/* 参考素材（虚拟列，竖跨整组） */
.ff-tbl-prefs{width:150px;min-width:150px;max-width:150px;white-space:normal}
.ff-refs{display:flex;flex-wrap:wrap;gap:3px;align-items:center}
.ff-ref-chip{display:flex;align-items:center;gap:3px;font-size:10.5px;line-height:16px;padding:1px 4px;border-radius:5px;border:1px solid var(--dsw-alias-border-l2);cursor:pointer;max-width:100%}
.ff-ref-chip:hover{border-color:var(--dsw-alias-brand-primary)}
.ff-ref-chip img{width:16px;height:16px;object-fit:cover;border-radius:3px;flex:0 0 auto}
/* 手加素材（素材1、素材2…）：和 agent 提的元素区分开（虚线 + 前缀名），但同样是"参考图" */
.ff-ref-chip.ff-ref-mat{border-style:dashed}
/* 音色参考（2026-11-15）：和图片 chip 同形，但用麦克风前缀 + 蓝边，一眼分得开 */
.ff-ref-chip.ff-ref-voice{border-color:rgba(120,200,255,.55)}
.ff-ref-chip.ff-ref-voice .ff-voice-ic{font-size:11px;line-height:1}
/* 音色连线：浅蓝虚线，和图片实线区分 */
/* 2026-12-02 悬停高亮：鼠标停在节点上，跟它相关的线变绿 */
.ff-lines path.hl, .ff-links path.hl{stroke:#35d06a !important;stroke-opacity:1 !important}
/* 2026-12-02：音色线也并进统一款式，不再单独上色 */
.ff-ref-chip.ff-ref-mat span{color:var(--dsw-alias-label-secondary)}
.ff-ref-chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ff-ref-ghost{font-size:10.5px;line-height:16px;color:var(--dsw-alias-label-tertiary);cursor:pointer;border-bottom:1px dashed var(--dsw-alias-border-l2)}
/* 单元级 opt-out（D39）：这个单元不用它 —— 删除线，点一下恢复 */
.ff-ref-ghost.ff-ref-off{text-decoration:line-through;opacity:.6}
.ff-ref-ghost:hover{color:var(--dsw-alias-label-primary)}
.ff-ref-add{font-size:11px;line-height:16px;padding:0 4px;border-radius:5px;border:1px dashed var(--dsw-alias-border-l2);cursor:pointer;color:var(--dsw-alias-label-secondary)}
.ff-ref-add:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.ff-ref-menu{position:absolute;z-index:90;right:0;top:calc(100% + 3px);min-width:130px;display:flex;flex-direction:column;gap:2px;padding:4px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);box-shadow:0 8px 24px rgba(0,0,0,.28)}
.ff-ref-menu div{font-size:11px;padding:3px 6px;border-radius:5px;cursor:pointer}
.ff-ref-menu div:hover{background:var(--dsw-alias-bg-layer-3)}
.ff-refs-panel{position:fixed;inset:0;z-index:70;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center}
.ff-refs-panel .box{min-width:420px;max-width:70vw;max-height:70vh;overflow:auto;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);padding:12px;display:flex;flex-direction:column;gap:8px}
.ff-refs-panel .row{display:flex;align-items:center;gap:8px;font-size:11.5px;padding:4px 6px;border-radius:6px;background:var(--dsw-alias-bg-layer-2)}
.ff-refs-panel .row img{width:26px;height:26px;object-fit:cover;border-radius:4px}
.ff-refs-panel .grow{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ff-ref-pick-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px}
.ff-ref-pick-item{display:flex;flex-direction:column;gap:4px;padding:4px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);cursor:pointer;background:var(--dsw-alias-bg-layer-2)}
.ff-ref-pick-item:hover{border-color:var(--dsw-alias-brand-primary)}
.ff-ref-pick-item img{width:100%;height:88px;object-fit:cover;border-radius:6px;background:#000}
.ff-ref-pick-item .lab{font-size:10.5px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ff-tbl-p2{width:70px;min-width:70px;max-width:70px}
.ff-tbl-p3{width:66px;min-width:66px;max-width:66px}
.ff-tbl-p4{width:150px;min-width:150px;max-width:150px;position:relative}
.ff-tbl-actsth{width:34px;min-width:34px;max-width:34px}
.ff-tbl-pcell{padding:2px 3px;vertical-align:middle;text-align:center}
.ff-tbl-psel{width:100%;height:22px;font-size:11px;border-radius:5px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:0 2px}
.ff-pcell{position:relative}
.ff-pcell-sum{font-size:11px;line-height:20px;padding:0 5px;border-radius:5px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.ff-pcell-sum:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary)}
.ff-pcell-pop{position:absolute;right:0;top:calc(100% + 4px);z-index:80;display:flex;flex-direction:column;gap:6px;padding:9px 10px;width:380px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 28px rgba(0,0,0,.38);text-align:left}
.ff-pcell-lab{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}
.ff-pcell-ta{width:100%;box-sizing:border-box;resize:vertical;font-size:11.5px;line-height:1.6;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:6px 7px}
.ff-pcell-bar{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ff-pcell-hint{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}
.ff-params-cols{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px}
.ff-params-col{display:flex;flex-direction:column;gap:3px;min-width:0}
.ff-params-prompt{display:flex;flex-direction:column;gap:5px;border-top:1px solid var(--dsw-alias-border-l2);padding-top:7px}
.ff-params-ta{width:100%;box-sizing:border-box;resize:vertical;font-size:11.5px;line-height:1.6;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:6px 7px}
.ff-params-bar{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ff-params-hint{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}
.ff-params-lab{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}
.ff-params-sel{font-size:11.5px;height:24px;border-radius:5px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:0 4px}
.ff-tbl-acts{width:64px;min-width:64px;max-width:64px;text-align:center;white-space:nowrap}
.ff-tbl-acts .ff-tbl-go,.ff-tbl-acts .ff-tbl-del{display:inline-block;vertical-align:middle;margin:0 2px}
.ff-tbl-del{cursor:pointer;font-size:11px;color:var(--dsw-alias-label-tertiary);padding:2px 3px;border-radius:4px}
.ff-tbl-del:hover{color:var(--dsw-alias-state-error-primary)}
/* 「确认生成」待确认态：按钮变宽变黄，跟平时的 ▶ 区分开 */
.ff-tbl-go.confirm{width:auto;padding:0 8px;min-width:56px;font-weight:600;
  background:color-mix(in srgb, var(--dsw-alias-state-warning-primary, #c98a00) 18%, transparent);
  border-color:var(--dsw-alias-state-warning-primary, #c98a00);
  color:var(--dsw-alias-state-warning-primary, #c98a00)}
.ff-tbl-go{width:24px;height:22px;line-height:20px;border-radius:5px;cursor:pointer;text-align:center;font-size:11px;user-select:none;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
td.ff-tbl-span .ff-tbl-gen{margin:0 auto}
.ff-tbl-unitid{font-size:10px;line-height:12px;margin-bottom:2px;color:var(--dsw-alias-brand-primary);font-weight:700;letter-spacing:.4px}
/* 生成单元的"组带"：一行脚本格对一格视频 —— 组首那一条横带管整组 */
  border-top:1px solid var(--dsw-alias-border-l2);border-bottom:1px solid var(--dsw-alias-border-l2);
  font-size:11.5px;font-weight:600;letter-spacing:.2px;color:var(--dsw-alias-label-primary)}
.ff-tbl-no{cursor:pointer}
.ff-tbl-no:hover{color:var(--dsw-alias-brand-primary)}
.ff-tbl-detail td{padding:8px 10px;background:var(--dsw-alias-bg-layer-1)}
.ff-tbl-detail-box{display:flex;flex-direction:column;gap:6px;max-width:760px}
.ff-tbl-detail-lab{font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.ff-tbl-detail-ta{font:12px/1.6 ui-monospace,Consolas,monospace;padding:8px;border-radius:8px;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);
  color:var(--dsw-alias-label-primary);resize:vertical;width:100%;box-sizing:border-box}
.ff-tbl-detail-bar{display:flex;gap:8px}
.ff-tbl-add{margin-top:6px}
.ff-tbl-add .ff-btn{font-size:12px}
.ff-tbl-leftover{margin-top:8px;padding:8px 10px;border-radius:8px;
  border:1px dashed var(--dsw-alias-border-l2);font-size:11.5px;line-height:1.7;
  color:var(--dsw-alias-label-secondary);max-width:520px}
/* 会话历史：找回以前的对话（换过会话时切回去） */
.ff-sess{position:fixed;inset:0;z-index:72;background:rgba(0,0,0,.55);
  display:flex;align-items:center;justify-content:center;padding:24px}
.ff-sess-card{width:min(640px,88vw);max-height:74vh;overflow:auto;
  background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);
  border-radius:12px;padding:16px 18px;display:flex;flex-direction:column;gap:10px}
.ff-sess-hd{display:flex;align-items:center;justify-content:space-between;font-size:13px;font-weight:600}
.ff-sess-note{font-size:11.5px;line-height:1.65;color:var(--dsw-alias-label-secondary)}
.ff-sess-item{border:1px solid var(--dsw-alias-border-l2);border-radius:9px;padding:9px 11px;
  display:flex;align-items:center;gap:12px;justify-content:space-between}
.ff-sess-l{display:flex;flex-direction:column;gap:3px;min-width:0}
.ff-sess-t{font-size:12.5px;font-weight:600}
.ff-sess-id{font:11px/1.5 ui-monospace,Consolas,monospace;color:var(--dsw-alias-label-secondary);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 待确认提案面板：钉在会话框这一侧（不是画布上，也不塞进对话流的折叠步骤里） */
.ff-dock{position:fixed;left:64px;bottom:96px;width:400px;max-height:42vh;overflow:auto;z-index:55;
  pointer-events:auto;   /* shell.overlay 是 click-through 的，这一层必须自己收事件 */
  display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:12px;
  background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);
  box-shadow:0 8px 28px rgba(0,0,0,.28)}
.ff-dock-hd{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.ff-dock-list{display:flex;flex-direction:column;gap:8px}
.ff-dock-item{border:1px solid var(--dsw-alias-border-l2);border-radius:9px;padding:8px 10px;
  display:flex;flex-direction:column;gap:5px;background:var(--dsw-alias-bg-base)}
.ff-dock-t{font-size:12.5px;font-weight:600}
.ff-dock-why{font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.5}
.ff-dock-btns{display:flex;gap:6px}
/* 项目文件阅读器（侧边栏「文档」） */
.ff-docs{position:fixed;top:0;right:0;bottom:0;left:var(--ff-rail-w,56px);z-index:60;display:flex;flex-direction:column;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.ff-docs-bar{display:flex;align-items:center;gap:8px;padding:10px 16px;
  border-bottom:1px solid var(--dsw-alias-border-l2);flex-wrap:wrap}
.ff-docs-hd{font-size:14px;font-weight:600;margin-right:6px}
.ff-docs-tabs{display:flex;gap:6px}
.ff-docs-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,monospace}
.ff-docs-body{flex:1;overflow:auto;padding:18px 22px 60px;font-size:13px;line-height:1.75;
  white-space:pre-wrap;font-family:ui-sans-serif,system-ui;max-width:1000px}
.ff-docs-line.h{font-weight:700;font-size:14px;margin-top:10px}
.ff-docs-line.q{color:var(--dsw-alias-label-secondary);border-left:3px solid var(--dsw-alias-border-l2);padding-left:8px}
.ff-docs-body{scroll-behavior:smooth}.ff-projects{height:100%;overflow:auto;box-sizing:border-box;
  padding:calc(var(--dsh-frame-top-clearance,0px) + 18px) 28px 28px;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.ff-projects h2{margin:0 0 4px;font-size:17px;font-weight:600}
.ff-projects .ff-hint{font-size:12.5px;color:var(--dsw-alias-label-secondary);margin:0 0 20px}
/* 新建片子：片名 + 骨架包 */
.ff-new{margin:0 0 18px;padding:12px 14px;border:1px dashed var(--dsw-alias-border-l2);border-radius:12px;
  display:flex;flex-direction:column;gap:8px}
.ff-new-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.ff-new-name{flex:0 0 200px;box-sizing:border-box;font:inherit;font-size:13px;padding:6px 9px;border-radius:7px;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.ff-new-name:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
/* disabled 必须有可见变化（2026-11-25）：原来输入框禁用后长得跟可用时一模一样，
 * 用户只会觉得"点不进去、没光标"，看不出是在等程序。 */
.ff-new-name:disabled,.ff-new-pack:disabled{opacity:.45;cursor:not-allowed}
.ff-new-pack{font:inherit;font-size:13px;padding:6px 8px;border-radius:7px;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
button.ff-btn:disabled{opacity:.55;cursor:default}
.ff-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}
.ff-proj{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:14px 16px;cursor:pointer;
  position:relative;   /* 删除按钮钉右上角 */
  padding-right:56px;   /* 给删除按钮留位，别压住标题 */
  display:flex;flex-direction:column;gap:8px;background:var(--dsw-alias-bg-base);
  transition:border-color .12s,background .12s}
.ff-proj:hover{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-1)}
.ff-proj-del{position:absolute;right:10px;top:10px;font-size:11px;line-height:1;padding:4px 6px;
  border-radius:6px;color:var(--dsw-alias-label-secondary);opacity:.55;cursor:pointer;user-select:none}
.ff-proj:hover .ff-proj-del{opacity:.9}
.ff-proj-del:hover{background:var(--dsw-alias-state-error-primary);color:#fff;opacity:1}
.ff-proj-del.busy{pointer-events:none;opacity:.35}
.ff-proj .t{font-size:14.5px;font-weight:600;line-height:1.4;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ff-proj .m{font-size:11.5px;color:var(--dsw-alias-label-secondary);display:flex;gap:10px;flex-wrap:wrap}
.ff-proj .m .warn{color:var(--dsw-alias-state-warn-primary)}
.ff-proj .p{font-size:10.5px;font-family:ui-monospace,Consolas,monospace;
  color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ff-proj-empty{border:1px dashed var(--dsw-alias-border-l2);border-radius:12px;padding:28px;
  font-size:12.5px;line-height:1.9;color:var(--dsw-alias-label-secondary)}

/* ── 浮层：项目菜单（盖满）／画布（右，让出左边官方会话的宽度）─────────────
 *
 * shell.overlay 那层本身是 click-through 的（官方的契约），
 * 所以每个浮层自己把 pointer-events 打开，并且自己定位。
 * --ff-chat-right 是**实测**出来的官方中心列右边缘 —— 画布从那里开始。
 */
.ff-layer{position:fixed;pointer-events:auto;box-sizing:border-box;
  background:var(--dsw-alias-bg-base);z-index:20;display:flex;flex-direction:column;
  top:var(--dsh-frame-top-clearance,0px);bottom:0}
.ff-layer-menu{left:56px;right:0;z-index:21}
/* 会话在左、画布在右（用户 2026-10-21）；left 用实测值，别猜 486 */
.ff-layer-work{left:var(--ff-chat-right,486px);right:0;border-left:1px solid var(--dsw-alias-border-l1)}
.ff-pane-canvas{flex:1 1 auto;min-width:0;min-height:0;position:relative;display:flex;flex-direction:column}

/* ── 会话框里两个多余的下拉：一个项目绑一条会话、一个人格，没什么可切的 ──
 *
 * 用户 2026-10-21：「一个 Agent 会话是跟他旁边的项目绑定的，所以 Agent 会话框
 * 不能有如参考图中的文件切换功能和预设切换功能。」
 *
 * · 预设 chip（「片场 ⌄」）→ 直接在叠加层里 disable 掉 ui-agent-preset，没有 DOM
 * · 工作区 chip（「新片 ⌄」）→ 它是 ui-workspace 注册进 conversation.hero.workspace 的，
 *   那个插件**不能 disable**（工作区/会话全靠它），所以只能从样式上收起。
 *   钩子用它的 **aria-label**（"选择工作区"，官方 i18n 串；界面语言已钉死 zh）——
 *   比 class 稳（class 是 hash，升级就变）。
 *   ⚠️ 万一哪天官方改了这句文案，最坏结果就是这个 chip 重新露出来，不影响功能。
 */
/* ── 品牌：把「探索未至之境 / 预览版 / 鲸鱼」从片场去掉 ──────────────
 *
 * 用户 2026-10-28：「把片厂的所有深度求索元素（如参考图）去掉」。
 * 那两个文案是官方 conversation 空态 hero 里**硬编码**的 i18n 串，没有槽位；
 * 鲸鱼logo 有槽位（conversation.hero.brand.mark）。所以：
 *   · 文案整组（headline + previewBadge）用样式收起
 *   · logo 槽位换成片场自己的字标（见 HeroMark）
 * ⚠️ class 是 hash（pXSMma_titleGroup），换 DSH 版本可能变；用「包含」匹配，
 *    最坏结果只是文案重新露出来，不影响功能。
 */
[class*="pXSMma_titleGroup"],[class*="HeroShell"][class*="titleGroup"]{display:none !important}
/* 兜底：万一槽位没占上、官方鲸鱼又露出来，也只露它一个 —— 直接连 svg 一起收掉 */
[class*="pXSMma_fishHitbox"] > svg{display:none !important}
.ff-hero-mark{font-weight:800;letter-spacing:.08em;color:var(--dsw-alias-label-primary);
  display:inline-flex;align-items:center;justify-content:center;user-select:none;line-height:1}

/* ── 节点库（全屏页）────────────────────────────────────────────── */
.ff-lib{position:fixed;top:0;right:0;bottom:0;left:var(--ff-rail-w,56px);z-index:60;display:flex;flex-direction:column;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.ff-lib-bar{display:flex;align-items:center;gap:10px;padding:10px 16px;
  border-bottom:1px solid var(--dsw-alias-border-l2);flex-wrap:wrap}
.ff-lib-body{flex:1;overflow:auto;padding:12px 16px 70px}
.ff-lib-search{font:inherit;font-size:13px;padding:5px 10px;border-radius:7px;min-width:220px;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.ff-lib-search:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.ff-lib-cats{display:flex;gap:6px;flex-wrap:wrap;margin:2px 0 10px}
.ff-lib-cats .ff-btn{font-size:11.5px}
.ff-lib-h{font-size:12.5px;font-weight:700;margin:16px 0 8px;color:var(--dsw-alias-label-secondary)}
.ff-lib-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px}
.ff-lib-card{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:10px 12px;
  background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:5px}
.ff-lib-card:hover{border-color:var(--dsw-alias-brand-primary)}
.ff-lib-t{font-weight:600;font-size:13.5px;display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
.ff-lib-id{font-family:ui-monospace,monospace;font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.ff-lib-tags{display:flex;gap:6px;flex-wrap:wrap}
.ff-lib-tag{font-size:10.5px;padding:1px 7px;border-radius:999px;
  border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.ff-lib-note{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.ff-lib-more{font-size:11.5px;color:var(--dsw-alias-brand-primary);cursor:pointer;user-select:none}
.ff-lib-doc{margin-top:6px;white-space:pre-wrap;font-size:12px;line-height:1.7;
  border-top:1px dashed var(--dsw-alias-border-l1);padding-top:8px}
.ff-lib-packs{font-size:11px;color:var(--dsw-alias-label-secondary);line-height:1.5}

/* ── 素材库：按项目分文件夹 ─────────────────────────────────────── */
.ff-folder-grid{flex:1;overflow:auto;padding:16px;display:grid;
  grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px;align-content:start}
.ff-folder{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:14px;
  background:var(--dsw-alias-bg-layer-1);cursor:pointer;display:flex;flex-direction:column;gap:8px}
.ff-folder:hover{border-color:var(--dsw-alias-brand-primary)}
.ff-folder-ic{font-size:22px;line-height:1}
.ff-folder-t{font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ff-folder-m{font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.ff-crumb{font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;background:none;border:none;font:inherit}
.ff-crumb:hover{color:var(--dsw-alias-brand-primary)}

/* ── API 设置（只配 Agent 的 key / url / model）──────────────────── */
.ff-set-body{flex:1;overflow:auto;padding:22px 26px 70px;max-width:780px}
.ff-set-hd{font-size:14px;font-weight:700;margin:2px 0 2px}
.ff-set-sub{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin:2px 0 4px;max-width:600px;line-height:1.65}
.ff-set-row{display:flex;flex-direction:column;gap:7px;margin:16px 0 4px}
.ff-set-label{font-size:12.5px;color:var(--dsw-alias-label-secondary);display:flex;align-items:center;gap:8px}
.ff-set-line{display:flex;gap:8px}
.ff-set-input{font:inherit;font-size:13px;padding:8px 11px;border-radius:8px;flex:1;min-width:0;max-width:600px;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.ff-set-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.ff-set-badge{font-size:10.5px;padding:1px 8px;border-radius:999px;
  border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.ff-set-badge.ok{color:var(--dsw-alias-state-success-primary,#3fb950);border-color:currentColor}
.ff-set-hint{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin:7px 0;line-height:1.65;max-width:600px}
.ff-set-actions{display:flex;gap:8px;margin:12px 0 18px}
.ff-set-msg{font-size:12px;color:var(--dsw-alias-brand-primary);margin-top:8px}
.ff-set-hr{height:1px;background:var(--dsw-alias-border-l1);margin:20px 0}

[aria-label="选择工作区"]{display:none !important}

/*
 * 2026-11-09 用户：「把片厂 UI 的背景改成全黑」。
 * 只改片厂自己的面（画布 / 项目菜单 / 素材库 / 文档 / 节点库），不碰 DSH 其它区域：
 * 在这些容器里把底色令牌就地重定义成黑；卡片仍略亮一档，保留层次。
 */
.ff-root,
.ff-layer,
.ff-docs,
.ff-assets,
.ff-lib,
.ff-rail{
  --dsw-alias-bg-base:#000;
  --dsw-alias-bg-overlay:#000;
  --dsw-alias-bg-layer-1:#0a0a0a;
  --dsw-alias-bg-layer-2:#121212;
  --dsw-alias-bg-layer-3:#1a1a1a;
  background:#000;
}

/*
 * 2026-11-09 用户：「Agent 框也是（全黑），需要区分的组件就用纯白线」。
 * DSH 的暗色令牌是**在 body 上**声明的（html 上那份会被覆盖），
 * 所以在这里用 !important 就地压黑整站，并把描边令牌换成白线。
 */
body{
  --dsw-alias-bg-base:#000 !important;
  --dsw-alias-bg-overlay:#000 !important;
  --dsw-alias-bg-layer-1:#0a0a0a !important;
  --dsw-alias-bg-layer-2:#121212 !important;
  --dsw-alias-bg-layer-3:#1a1a1a !important;
  --dsw-specific-sidebar-fill:#000 !important;
  --dsw-specific-input-major:#000 !important;
  --dsw-specific-bubble:#080808 !important;
  --dsw-specific-menu:#050505 !important;
  --dsw-alias-border-l1:rgba(255,255,255,.6) !important;
  --dsw-alias-border-l2:rgba(255,255,255,.6) !important;
  background:#000 !important;
  --dsw-alias-border-l3:rgba(255,255,255,.6) !important;
  --ff-line:rgba(255,255,255,.6);
}

/*
 * 2026-11-09 用户：「发送 / ＋ 这两个也是，不要底色，用纯白线，里面的图案也用镂空白线」。
 * 只命中输入框卡片里的圆按钮（用类名后缀匹配，哈希前缀变了也不会失手）。
 */
[class*="_card"] button[class*="_primary"],
[class*="_card"] button[class*="_add"],
[class*="_card"] button[class*="_danger"]{
  background:transparent !important;
  border:1.5px solid #fff !important;
  color:#fff !important;
  box-shadow:none !important;
}
[class*="_card"] button[class*="_primary"]:hover,
[class*="_card"] button[class*="_add"]:hover,
[class*="_card"] button[class*="_danger"]:hover{
  background:rgba(255,255,255,.12) !important;
}
[class*="_card"] button[class*="_primary"]:disabled,
[class*="_card"] button[class*="_add"]:disabled{
  opacity:.45 !important;
}
/* 图标改成镂空描边（原来的箭头是填充的实心） */
[class*="_card"] button[class*="_primary"] svg path,
[class*="_card"] button[class*="_add"] svg path,
[class*="_card"] button[class*="_primary"] svg rect,
[class*="_card"] button[class*="_add"] svg rect,
[class*="_card"] button[class*="_primary"] svg circle,
[class*="_card"] button[class*="_add"] svg circle{
  fill:none !important;
  stroke:currentColor !important;
  stroke-width:1.7 !important;
  stroke-linecap:round !important;
  stroke-linejoin:round !important;
}

/* 2026-11-09 用户：①所有白线深浅/粗细统一 ②加号要镂空、图标与按钮尺寸都对齐发送键 */
[class*="_card"] button[class*="_primary"],
[class*="_card"] button[class*="_add"],
[class*="_card"] button[class*="_danger"]{
  border:1px solid var(--ff-line) !important;
  width:34px !important;
  height:34px !important;
  min-width:34px !important;
  min-height:34px !important;
  padding:0 !important;
  background:transparent !important;
  color:#fff !important;
  box-shadow:none !important;
}
[class*="_card"] button[class*="_primary"] svg,
[class*="_card"] button[class*="_add"] svg,
[class*="_card"] button[class*="_danger"] svg{
  width:16px !important;
  height:16px !important;
}
[class*="_card"] button[class*="_primary"] svg *,
[class*="_card"] button[class*="_add"] svg *,
[class*="_card"] button[class*="_danger"] svg *{
  fill:none !important;
  stroke:currentColor !important;
  stroke-width:1.7 !important;
  stroke-linecap:round !important;
  stroke-linejoin:round !important;
}
[class*="_card"],
[class*="_composer"]{
  border-color:var(--ff-line) !important;
}
.ff-at-inline{
  box-shadow:0 0 0 1px var(--ff-line) !important;
}
`;

		// ══════════════════════════════════════════════════════════════
		// 小工具
		// ══════════════════════════════════════════════════════════════

		/** 建元素。 */
		function el(tag, cls, txt) {
			const e = document.createElement(tag);
			if (cls) e.className = cls;
			if (txt !== undefined) e.textContent = txt;
			return e;
		}

		/**
		 * 写操作令牌。
		 *
		 * 宿主（../index.js）在启动时随机生成，通过 GET /filmflow/token 发给**同源页面**。
		 * 写接口要求请求头带它 —— 这是防 CSRF 的第二道闸（第一道是同源检查）。
		 * @returns {Promise<string>} 令牌；拿不到就空串（写操作会得到明确的 403）。
		 */
		async function fetchToken() {
			const cached = globalThis.__FILMFLOW_TOKEN__;
			if (typeof cached === "string" && cached) return cached;
			try {
				const res = await fetch("/filmflow/token", { headers: { accept: "application/json" } });
				if (!res.ok) return "";
				const j = await res.json();
				globalThis.__FILMFLOW_TOKEN__ = String(j.token || "");
				return globalThis.__FILMFLOW_TOKEN__;
			} catch {
				return "";
			}
		}

		/** 发一个写请求（自动带令牌）。 */
		async function post(url, body) {
			const token = await fetchToken();
			const res = await fetch(url, {
				method: "POST",
				headers: { "Content-Type": "application/json", "x-filmflow-token": token },
				body: JSON.stringify(body),
			});
			let j = null;
			try { j = await res.json(); } catch { /* 空响应 */ }
			if (!res.ok || !j || !j.ok) throw new Error((j && j.error) || "HTTP " + res.status);
			return j;
		}

		/**
		 * 给任意 Promise 加一个上限（2026-11-25）。
		 *
		 * 为什么需要：DSH 网关调用（`remote.workspace.create/delete`）在某些时候**一直不返回**
		 * （宿主被全量 state 堵住时会排很久，实测 22 部片时一次 state 6–24 秒）。
		 * 调用方如果 `await` 到底才去复位 UI 状态，表单就一直是 disabled ——
		 * 用户看到的就是「点新片名输入框没反应、没光标、打不了字」。
		 * 等不到就放弃（记一行 trace），UI 先活过来比等一个可能永远不来的回复重要。
		 * @param p - 要等的 Promise
		 * @param ms - 上限（毫秒）
		 * @param label - 超时文案里用的名字
		 */
		function withTimeout(p, ms, label) {
			let timer = null;
			const limit = new Promise((_, reject) => {
				timer = setTimeout(() => {
					reject(new Error((label || "操作") + "超过 " + Math.round(ms / 1000) + " 秒没回"));
				}, Math.max(500, Number(ms) || 5000));
			});
			return Promise.race([Promise.resolve(p), limit])
				.finally(() => { if (timer) clearTimeout(timer); });
		}

		/** 读一次全量状态。 */
		/**
		 * @param fresh true = 强制宿主重建（?fresh=1）。轮询发现 rev 变了以后必须用 fresh：
		 *   宿主有"手里有旧值就先给旧值、后台慢慢重建"的快路径（2026-12-03），
		 *   不加 fresh 就会拿着旧 state 画一遍、又把 lastRev 记成新的 ⇒ 画布永远停在旧样子。
		 */
		async function fetchState(fresh) {
			const res = await fetch("/filmflow/state" + (fresh ? "?fresh=1" : ""), { headers: { accept: "application/json" } });
			if (!res.ok) throw new Error("HTTP " + res.status);
			return res.json();
		}

		/**
		 * 读一次**轻量**状态：只在片库列表用（2026-11-10 用户：「为什么每次到片库界面都要加载很久」）。
		 *
		 * 全量 state 要解析每个项目的 md、算过期、跑迁移，实测 2.3–3.1 秒；
		 * 片库其实只要「标题 + 几个节点 + 路径」。走 ?light=1 是纯读 decl 的，
		 * 毫秒级，而且不会跟画布的轮询抢 CPU。
		 */
		async function fetchStateLight() {
			const res = await fetch("/filmflow/state?light=1", { headers: { accept: "application/json" } });
			if (!res.ok) throw new Error("HTTP " + res.status);
			return res.json();
		}

		/**
		 * 页面心跳。
		 *
		 * 宿主的「空闲自退」靠它判断还有没有人在看：关掉窗口之后不再有心跳，
		 * 20 分钟后进程自己退出（也就是"关掉前端 = 关掉服务"）。
		 *
		 * 为什么 20 秒一次：Chrome 会把后台标签页的定时器压到约 1 分钟一次，
		 * 这个频率在被压缩后仍然远小于 20 分钟的超时窗口。
		 * 切回前台时补打一次，避免"刚从长睡眠回来就被判死"。
		 */
		function startHeartbeat() {
			const beat = () => { fetch("/filmflow/keepalive", { method: "POST" }).catch(() => { /* 忽略 */ }); };
			beat();
			const timer = setInterval(beat, 20000);
			const onVisible = () => { if (document.visibilityState === "visible") beat(); };
			document.addEventListener("visibilitychange", onVisible);
			return () => {
				clearInterval(timer);
				document.removeEventListener("visibilitychange", onVisible);
			};
		}

		// ══════════════════════════════════════════════════════════════
		// 画布（命令式 DOM）
		// ══════════════════════════════════════════════════════════════
		// 为什么是命令式而不是 React 组件树：
		//   画布是一大棵会**平移缩放**的树，React 每帧重排反而更糟；
		//   而且这套渲染逻辑（连线、肘、适应窗口）是用户已经认可的成品，
		//   搬进来只改配色、不重写。
		//   React 只负责"把这个画布挂进官方框架，并在卸载时拆掉"。

		/**
		 * 「第一次画完自动适应窗口」只做一次。
		 *
		 * 不放进程级、也不每次挂载都做 —— 那样用户把画布放大看某一支之后，
		 * 切走再切回来会被强行缩回全景，很难用。
		 * @type {boolean}
		 */
		let fittedOnce = false;

		/**
		 * 把画布挂到一个容器里。
		 * @param host - 容器元素。
		 * @param opts - `{ root }`：要显示哪一部片（由项目菜单点进来时给定）；
			 *   `{ onBack }`：点「← 项目菜单」时回调外层。
		 * @returns 卸载函数（清定时器、移出 DOM）。
		 */
		function mountCanvas(host, opts) {
			const wantRoot = String((opts && opts.root) || "");
			const onBack = (opts && opts.onBack) || null;
			/** 人物卡模式：不给结构操作（＋ / ↑ / ↓ / ✕），别的都一样。 */
			const LOCKED = !!(opts && opts.locked);
			/** 人物卡（全屏画布看的那一张）。 */
			let CARD = (opts && opts.card) || null;
			/**
			 * 人物卡模式下把 state 换成"只含这一张卡"的合成项目，并顺手刷新卡内容
			 * （不然刚改完的字在下一拍又会变回旧的）。
			 */
			async function withCard(st) {
				if (!CARD) return st;
				try {
					const j = await (await fetch("/filmflow/library?action=list&t=" + Date.now(), { cache: "no-store", headers: { accept: "application/json" } })).json();
					const fresh = ((j && j.items) || []).find((x) => x.id === CARD.id);
					if (fresh) CARD = fresh;
				} catch { /* 拉不到就用手里这份 */ }
				return Object.assign({}, st, { projects: [cardProject(CARD)], current: "card:" + CARD.id });
			}

			/** 删掉卡片上的一个额外节点。 */
			async function removeCardExtra(n) {
				if (!CARD) return;
				const nodeId = String(n.key || "").replace(/^x:/, "");
				if (!nodeId) return;
				if (!confirm("删掉「" + String(n.title || "") + "」？")) return;
				try {
					await post("/filmflow/library", { action: "removeNode", id: CARD.id, node: nodeId });
					SIG.tree = "";
					await load();
				} catch (e) { showNote("删不掉：" + String((e && e.message) || e)); }
			}
			/** 全量状态。 */
			let S = null;
			/* 2026-12-02：「不要有收起功能」—— COLLAPSE_AT / EXPANDED 已删，子节点永远全展开 */

			/** 模板清单缓存（一次会话只拉一次；宿主改了模板要刷新页面） */
			let TPL_CACHE = null;
			/**
			 * 节点层级规则（宿主下发，R47）：角色 → 能挂哪些子角色。
			 * `menu` 比服务端校验更聚焦：卡片上的 ＋ 只列这一步该用的节点。
			 */
			let ROLE_RULES = null;
			/** 叶子角色（模型 / 生成节点）不再显示 ＋。 */
			const TERMINAL_ROLE = new Set([
				"model-video", "model-image", "model-audio",
				"gen-video", "gen-image", "gen-audio",
			]);
			/** 当前片子 id。 */
			let PICK = "";
			/** 当前选中节点。 */
			let SEL = null;
			/** 视图（平移 + 缩放）。 */
			const VIEW = { x: 32, y: 32, s: 1 };
/* 2026-12-02 用户：「打开一个项目画布位置就要直接是适应窗口」——记住已经适配过的项目（模块级，draw() 要用） */
let FIT_ROOT = '';
			/** 上一次渲染的指纹 —— 内容没变就不重建 DOM（否则每 1.5 秒闪一次）。 */
			const SIG = { tree: "", bar: "", chips: "" };
			/** 已经试过告诉宿主的片（别每轮轮询都重试）。 */
			const selectTried = new Set();
			let pollTimer = null;
			let disposed = false;

			/*
			 * ⚠ 这个声明必须在 mountCanvas 的**最前面**：
			 * 工具栏（btnDensity）在函数上半段就要读它，放晚了就是 TDZ 报错
			 * 「Cannot access 'COMPACT' before initialization」——整块画布直接不渲染。
			 * 我 2026-10-23 就是这么栽的，错误只在浏览器 console 里看得见。
			 */
			/**
			 * 左侧竖条的真实宽度写进 CSS 变量 —— 素材库/文档页要"让出竖条"，否则一进去侧栏就没了。
			 * 用户 2026-10-23：「点进素材库后侧边栏怎么就没了」。
			 */
			function syncRailWidth() {
				try {
					const rail = document.querySelector(".ff-rail");
					if (!rail) return;
					const w = Math.ceil(rail.getBoundingClientRect().right);
					document.documentElement.style.setProperty("--ff-rail-w", w + "px");
				} catch { /* 忽略 */ }
			}

			let COMPACT = true;
			/* 2026-12-02：正文不折叠了（用户：「不要有收起功能」），TEXT_EXPANDED 已删 */
			/*
			 * 聚焦哪一个节点（'' = 全图）。用户 2026-10-23：
			 * 「一个真实工程节点经常会非常多，但级不会无限多」——
			 * 全部展开时 164 行，fit 完就是一根竖线；一次只看一个节点，尺寸天然接近一屏。
			 */
			/*
			 * 媒体兄弟网格（试验档）。用户 2026-10-23：
			 *   「1.生成节点还是按照之前的版型。2.试一下媒体兄弟网格化」
			 * ⇒ **默认关**（= 之前的单列版型不变），工具栏可切换成网格试。
			 */
			/*
			 * 顶级节点版式：'v' = 之前那样竖着堆（默认）；'h' = 6 个节点横向并排。
			 * 用户 2026-10-23：「没区别啊」—— 说明真正该动的是**一级节点的排布**，
			 * 而不是媒体节点（他那几部片一个媒体节点都没有）。
			 */
			/*
			 * 文字节点宽度：true = 不限（按内容自己撑开，长段落一行少折几次 → 卡片更矮）；
			 * false = 之前那样限 360px。用户 2026-10-23：「不限文字节点宽度试试」。
			 */
			let WIDE = false;
			let LAYOUT = "v";
			let GRID = false;
			/** 网格里点「编辑」时，当前在编辑哪个媒体节点的参数。 */
			let MEDIA_EDIT = null;

			let FOCUS = "";

			host.className = "ff-root" + (WIDE ? " wide" : "");
			host.innerHTML = "";

			// ── 骨架 ──────────────────────────────────────────────────
			//
			// 工具栏第一项是「← 项目菜单」而不是片子下拉：导航由项目菜单负责
			// （用户 2026-10-20：第一个页面是项目菜单，点进去才是这一部片的画布）。
			const bar = el("div", "ff-bar");
			const btnBack = el("div", "ff-btn", String((opts && opts.backLabel) || "← 项目菜单"));
			const meta = el("div", "ff-meta");
			const chips = el("div", "ff-chips");
			const sp = el("div", "ff-sp");
			const btnFit = el("div", "ff-btn", "适应窗口");
			/* 紧凑 / 全文：画布利用率不够时的总开关（用户 2026-10-23） */
			/* 节点宽度：限 360 / 不限（不限时正文折行少、卡片矮，但整图更宽） */
			const btnWide = el("div", "ff-btn", WIDE ? "宽度：不限" : "宽度：限360");
			btnWide.title = "宽度";
			btnWide.addEventListener("click", () => {
				WIDE = !WIDE;
				try { localStorage.setItem("ff.wide", WIDE ? "1" : "0"); } catch { /* 忽略 */ }
				btnWide.textContent = WIDE ? "宽度：不限" : "宽度：限360";
				host.className = "ff-root" + (WIDE ? " wide" : "");
				SIG.tree = "";
				load();
			});

			/* 版式：纵向（默认，和之前一样）/ 横向（节点并排，治超长竖条） */
			const btnLayout = el("div", "ff-btn", LAYOUT === "h" ? "版式：横向" : "版式：纵向");
			btnLayout.title = "版式";
			btnLayout.addEventListener("click", () => {
				LAYOUT = LAYOUT === "h" ? "v" : "h";
				try { localStorage.setItem("ff.layout", LAYOUT); } catch { /* 忽略 */ }
				btnLayout.textContent = LAYOUT === "h" ? "版式：横向" : "版式：纵向";
				SIG.tree = "";
				load();
				setTimeout(() => { try { fit(); } catch { /* 忽略 */ } }, 80);
			});

			/* 资产布局：单列（旧版型，默认）/ 网格（试验档） */
			const btnGrid = el("div", "ff-btn", GRID ? "资产：网格" : "资产：单列");
			btnGrid.title = "资产排列";
			btnGrid.addEventListener("click", () => {
				GRID = !GRID;
				try { localStorage.setItem("ff.grid", GRID ? "1" : "0"); } catch { /* 忽略 */ }
				btnGrid.textContent = GRID ? "资产：网格" : "资产：单列";
				SIG.tree = "";
				load();
			});
			/* 2026-12-02：正文不折叠了，「全部展开/全部收起」按钮随之删掉（它本来也没挂到工具条上） */
			/*
			 * 聚焦节点（用户 2026-10-23）：一次只画一个节点的子树，画布利用率才够。
			 * 选「全图」= 原来的完整导图。
			 */
			const focusSel = el("select", "ff-focus-sel");
			focusSel.title = "只看这个节点";
			focusSel.addEventListener("change", () => {
				FOCUS = String(focusSel.value || "");
				try {
					if (FOCUS) localStorage.setItem("ff.focus", FOCUS);
					else localStorage.removeItem("ff.focus");
				} catch { /* 忽略 */ }
				SIG.tree = "";
				load();
				setTimeout(() => { try { fit(); } catch { /* 忽略 */ } }, 60);
			});
			const btnReload = el("div", "ff-btn", "刷新");
			/*
			 * 撤销 / 重做（用户 2026-10-27：要「两个按钮」，像主流软件那样）。
			 * 宿主维护 undo/redo 两个栈；这里只管按钮状态（栈空 = 灰掉）。
			 */
			const btnUndo = el("div", "ff-btn off", "撤销");
			const btnRedo = el("div", "ff-btn off", "重做");
			/*
			 * 顶栏**不再放**「＋ 节点」（2026-11-02 用户）：
			 *   画布最左边的根节点（片名那个）本来就带 ＋，它才是"最上游"的入口；
			 *   两个入口功能完全一样，多一个只会让人犹豫点哪个。
			 */
			/*
			 * 「会话历史」（2026-11-03 用户：「你改完片厂总是把我和agent的历史会话给弄没有」）。
			 * 会话换了以后，老对话还在磁盘上（`.film/session-history.json` 记着），只是界面没入口。
			 * 这里给一个：列出来、点一下就用 openSession 打开，并把绑定改回那条。
			 */
			const btnSess = el("div", "ff-btn", "会话历史");
			btnSess.title = "切换会话";
			btnSess.addEventListener("click", () => { void openSessions(); });

			btnUndo.addEventListener("click", () => { void structure({ type: "undo" }); });
			btnRedo.addEventListener("click", () => { void structure({ type: "redo" }); });

			if (LOCKED) bar.append(btnBack, chips, sp, meta, btnFit, btnReload);
			else bar.append(btnBack, btnSess, chips, sp, meta, btnFit, btnReload, btnUndo, btnRedo);
			/** 问宿主 undo/redo 各有几步；空就灰掉。 */
			async function refreshHist() {
				if (LOCKED) return;
				const r0 = activeRoot();
				if (!r0) return;
				try {
					const j = await post("/filmflow/structure", { root: r0, op: { type: "history" } });
					btnUndo.className = "ff-btn" + (j.undo ? "" : " off");
					btnRedo.className = "ff-btn" + (j.redo ? "" : " off");
				} catch { /* 忽略 */ }
			}

			/** 会话历史：列出这部片用过的会话，点一条就切过去。 */
			let sessEl = null;
			function closeSessions() { if (sessEl) { try { sessEl.remove(); } catch { /* 忽略 */ } sessEl = null; } }
			async function openSessions() {
				const rootNow = String(activeRoot() || "");
				if (!rootNow) { showNote("还没选片子"); return; }
				let cur = "", hist = [], curMeta = null;
				try {
					const r = await fetch("/filmflow/session?root=" + encodeURIComponent(rootNow), { headers: { accept: "application/json" } });
					const j = await r.json();
					if (j && j.ok) { cur = String(j.sessionId || ""); curMeta = j.meta || null; hist = Array.isArray(j.history) ? j.history : []; }
				} catch { /* 读不到就只列空表 */ }
				let wsIds = [];
				try {
					const api = ACTIVE_CTX;
					const w = api && api.remote && api.remote.workspace ? await api.remote.workspace.create({ path: rootNow }) : null;
					const ws2 = w && w.ok ? w.value && w.value.workspace : null;
					wsIds = ((ws2 && ws2.sessionIds) || []).map(String);
				} catch { /* 忽略 */ }
				const seen = new Set();
				const rows = [];
				const push = (id, at, tag, meta) => {
					const k = String(id || "");
					if (!k || seen.has(k)) return;
					seen.add(k);
					rows.push({ id: k, at: String(at || ""), tag, meta: meta || null });
				};
				push(cur, "", "当前绑定", curMeta);
				for (const h of hist) push(h && h.sessionId, h && h.at, "被换掉过：" + String((h && h.reason) || ""), h && h.meta);
				for (const id of wsIds) push(id, "", "工作区里的会话", null);
				/*
				 * 按**最近写入时间**排：会话文件大小/修改时间由宿主 stat 出来（/filmflow/session 的 meta）。
				 * 只按 history 的`at`（= 被换掉的时间）排会误导 —— 用户真正在聊的那条可能早就被换掉、
				 * 但之后一直在写（实测 a8e2e17f：258 条事件、74 次工具调用，写到 14:42）。
				 */
				const tOf = (r) => {
					const v = Date.parse((r.meta && r.meta.mtime) || r.at || "");
					return Number.isFinite(v) ? v : 0;
				};
				rows.sort((a, b) => {
					if (a.id === cur) return -1;
					if (b.id === cur) return 1;
					return tOf(b) - tOf(a);
				});
				if (!rows.length) { showNote("这部片还没有会话记录"); return; }
				closeSessions();
				const box = el("div", "ff-sess");
				box.addEventListener("click", (ev) => { if (ev.target === box) closeSessions(); });
				const card = el("div", "ff-sess-card");
				const hd = el("div", "ff-sess-hd");
				hd.append(el("div", null, "历史（" + rows.length + " 条）"));
				const x = el("div", "ff-btn", "关闭");
				x.addEventListener("click", closeSessions);
				hd.append(x);
				card.append(hd);
				const openIt = async (id) => {
				try { localStorage.setItem("ff.sess." + rootNow, id); } catch { /* 忽略 */ }
					try { await post("/filmflow/session", { root: rootNow, sessionId: id }); }
					catch (e) { showNote("绑定写不进去：" + String((e && e.message) || e)); }
					try {
						if (ACTIVE_CTX && ACTIVE_CTX.uiWorkspace) ACTIVE_CTX.uiWorkspace.openSession(id);
					} catch (e) { showNote("打不开这条会话：" + String((e && e.message) || e)); }
					closeSessions();
					SIG.tree = "";
					await load();
				};
				for (const r of rows) {
				const row = el("div", "ff-sess-item");
				const left = el("div", "ff-sess-l");
				const mt = (r.meta && r.meta.mtime) || r.at || "";
				let when = "";
				if (mt) { try { when = new Date(mt).toLocaleString(); } catch { when = mt; } }
				const kb = r.meta && r.meta.size ? Math.max(1, Math.round(r.meta.size / 1024)) + " KB" : "";
				left.append(el("div", "ff-sess-t", (r.id === cur ? "● " : "") + (when || "—") + (kb ? "　" + kb : "")));
				left.append(el("div", "ff-sess-id", r.id));
				if (r.tag) left.append(el("div", "ff-sess-note", r.tag));
				const open = el("div", "ff-btn" + (r.id === cur ? " off" : ""), r.id === cur ? "当前" : "打开");
				open.addEventListener("click", () => { void openIt(r.id); });
				row.append(left, open);
					card.append(row);
				}
				box.append(card);
				document.body.append(box);
				sessEl = box;
			}
			window.addEventListener("keydown", (ev) => {
				if (!(ev.ctrlKey || ev.metaKey)) return;
				const tag = String((ev.target && ev.target.tagName) || "").toLowerCase();
				if (tag === "input" || tag === "textarea" || (ev.target && ev.target.isContentEditable)) return;
				const k = String(ev.key || "").toLowerCase();
				if (k === "z" && !ev.shiftKey) { ev.preventDefault(); void structure({ type: "undo" }); }
				else if ((k === "z" && ev.shiftKey) || k === "y") { ev.preventDefault(); void structure({ type: "redo" }); }
			});

			/*
			 * 顶栏下的消息条（用户 2026-11-02：「画布上栏的错误信息显示时间太短了，根本看不清楚」）。
			 *
			 * 原来提示都写进顶栏的 meta，而 meta 由 2 秒一次的轮询重画（drawBar）清空 ——
			 * 一条错误最长亮 2 秒，还是 11.5px 的单行小字。现在单独做成一条：
			 *   出错 → 常驻，直到人点 × 或下一条消息覆盖（慢点看不会没）；
			 *   提示 → 8 秒自动收；网络类的「读不到状态」→ 15 秒自动收，恢复了别一直挂着。
			 */
			const errBar = el("div", "ff-errbar");
			const errTx = el("div", "ff-errbar-tx");
			const errX = el("div", "ff-errbar-x", "×");
			errX.title = "关闭";
			errBar.append(errTx, errX);
			let noteTimer = 0;
			function hideNote() {
				if (noteTimer) { clearTimeout(noteTimer); noteTimer = 0; }
				errBar.className = "ff-errbar";
				errTx.textContent = "";
			}
			/**
			 * 在顶栏下面显示一条消息。
			 * @param text - 说给人看的话
			 * @param tone - "ok"（8 秒收）/ "warn"（15 秒收）/ 省略 = 出错常驻
			 */
			function showNote(text, tone) {
				const msg = String(text == null ? "" : text).trim();
				if (!msg) { hideNote(); return; }
				if (noteTimer) { clearTimeout(noteTimer); noteTimer = 0; }
				errTx.textContent = msg;
				errBar.className = "ff-errbar on" + (tone === "ok" ? " ok" : "");
				if (tone === "ok") noteTimer = setTimeout(hideNote, 8000);
				else if (tone === "warn") noteTimer = setTimeout(hideNote, 15000);
			}
			errX.addEventListener("click", hideNote);
			const stage = el("div", "ff-stage");
			const world = el("div", "ff-world");
			stage.append(world);
			/*
			 * 画布滚动条（2026-12-08）：横竖各一条。
			 * 不改成原生 overflow（那会和 transform 缩放打架），而是两条绝对定位的滑块：
			 * 内容超出视口的那一轴才出现，滑块长度 = 可见比例，拖动 = 改 VIEW.x / VIEW.y。
			 * 具体几何在 updateScrollbars()；这里只建元素。
			 */
			const scrollX = el("div", "ff-scroll ff-scroll-x");
			const scrollXThumb = el("div", "ff-scroll-thumb");
			scrollX.append(scrollXThumb);
			const scrollY = el("div", "ff-scroll ff-scroll-y");
			const scrollYThumb = el("div", "ff-scroll-thumb");
			scrollY.append(scrollYThumb);
			stage.append(scrollX, scrollY);

			/*
			 * 节点高度会变（正文变长、折叠/展开、字体加载完）—— 导线必须跟着重画，
			 * 否则线停在旧位置。只观察 world 的尺寸变化，帧级 debounce。
			 */
			let linesRaf = 0;
			/*
			 * ★ 用 setTimeout 防抖，不用 requestAnimationFrame（2026-11-03）。
			 *
			 * 窗口被隐藏/遮挡时（Electron 后台窗、最小化、远程桌面断开），Chromium 把 rAF
			 * 整个掐掉（实测：页面 hidden 时 requestAnimationFrame 回调 0 次，setTimeout 照常）。
			 * 而导线重画全靠这条路径 ⇒ 后台画一次就再也不更新，切回来看到的就是旧线。
			 * 16ms 跟一帧等价，还不用挑可见性。
			 */
			const redrawLines = () => {
				if (linesRaf) return;
				linesRaf = setTimeout(() => {
					linesRaf = 0;
					try {
						/* 画布 v2：父子关系用框表达，这里只剩「图片节点 → 分镜行」的连接线 */
						/* 画布 v2：图片→分镜行的常显连线先不画（跨面板会变成蜘蛛网）；留函数备用 */
					} catch { /* 画失败不该影响别的 */ }
					/* 内容尺寸变了 ⇒ 滚动条的可见比例/滑块长度跟着变（2026-12-08） */
					try { updateScrollbars(); } catch { /* 忽略 */ }
				}, 16);
			};
			let linesRO = null;
			try {
				linesRO = new ResizeObserver(redrawLines);
				linesRO.observe(world);
				window.addEventListener("resize", redrawLines, { passive: true });
			} catch { /* 没有 ResizeObserver 就算了 */ }
			/*
			 * 几何哨兵（2026-10-30）：ResizeObserver 只在 world 自身尺寸变时触发；
			 * 树内部某一段变高、而 world 总尺寸没变（比如同时有别的分支变矮）时，
			 * 线就会停在旧位置。每 2 秒比一次「SVG 尺寸 vs 内容尺寸」，不一致就重画。
			 * 另加：窗口重新获得焦点时补画一次（从别的程序切回来最常见）。
			 */
			try {
				setInterval(() => {
					const svg = world.querySelector("svg.ff-lines");
					if (!svg) return;
					const w = Number(svg.getAttribute("width")) || 0;
					const h = Number(svg.getAttribute("height")) || 0;
					if (Math.abs(w - world.scrollWidth) > 1 || Math.abs(h - world.scrollHeight) > 1) redrawLines();
				}, 2000);
				window.addEventListener("focus", redrawLines);
			} catch { /* 忽略 */ }

			const card = el("div", "ff-card");
			/*
			 * 画布右上角的「积分 HUD」（用户 2026-10-22）：
			 * 实时余额 + 最近生成记录（点一下展开）。只读，不花钱。
			 */
			const hud = el("div", "ff-hud");
			const hudSum = el("div", "ff-hud-sum", "积分 …");
			const hudList = el("div", "ff-hud-list");
			hud.append(hudSum, hudList);
			hudSum.addEventListener("click", (ev) => {
				ev.stopPropagation();
				hud.className = hud.className.indexOf("open") >= 0 ? "ff-hud" : "ff-hud open";
			});
			host.append(bar, errBar, stage, hud);

			/*
			 * 媒体「参数」浮层（网格档用）：格子太小放不下表单，
			 * 点格子的「✎ 编辑」→ 在这里改提示词、模型、比例、清晰度。
			 */
			const editPanel = el("div", "ff-media-edit");
			editPanel.style.display = "none";
			host.append(editPanel);
			const closeMediaEdit = () => {
				MEDIA_EDIT = null;
				editPanel.style.display = "none";
				editPanel.innerHTML = "";
			};
			stage.append(card);

			/** 刷新 HUD（余额 + 最近记录）。 */
			const refreshHud = async () => {
				try {
					const root0 = current() && current().root;
					const j = await (await fetch("/filmflow/media?action=usage&root=" + encodeURIComponent(root0 || ""), { headers: { accept: "application/json" } })).json();
					const credit = j && j.credit ? String(j.credit) : "";
					const list = (j && j.usage) || [];
					const today = new Date().toISOString().slice(0, 10);
					const todayItems = list.filter((u) => String(u.at || "").slice(0, 10) === today);
					const tokens = todayItems.reduce((s2, u) => s2 + (Number(u.tokens) || 0), 0);
					/* 火山直连没有"积分"这回事（credit 为空）→ 显示今日条数与 token */
					hudSum.textContent = credit
						? "积分 " + credit
						: ("今日 " + todayItems.length + " 条" + (tokens ? " · " + tokens + " tok" : ""));
					const frag = document.createDocumentFragment();
					for (const u of list.slice(0, 8)) {
						const when = String(u.at || "").slice(5, 16).replace("T", " ");
						frag.append(el("div", "ff-hud-row",
							el("span", "ff-hud-when", when),
							el("span", "ff-hud-name", String(u.title || u.node || "")),
							el("span", "ff-hud-st" + (u.status === 'failed' ? " err" : ""), u.status === 'failed' ? "失败" : "+" + (u.count || 1))));
					}
					hudList.replaceChildren(frag);
				} catch { /* 拿不到就不更新 */ }
			};
			/**
			 * 打开「参数」浮层（网格档的格子用）。
			 * @param key 媒体节点 key
			 */
			const showMediaEdit = (key) => {
				const p = current();
				const n = p ? findNodeByKey(p.stages || [], key) : null;
				if (!n) { MEDIA_EDIT = null; return; }
				const media = n.media || {};
				editPanel.innerHTML = "";
				const hd = el("div", "ff-media-edit-hd", "编辑「" + String(n.title || key) + "」");
				const x = el("button", "ff-media-foldbtn", "关闭");
				x.addEventListener("click", closeMediaEdit);
				hd.append(x);
				const ta = el("textarea", "ff-media-prompt-edit");
				ta.value = String(media.prompt || "");
				ta.rows = 4;
				const box = el("div", "ff-media-ctrls");
				const M = MEDIA_MODELS || { image: {}, video: {}, audio: {} };
				const mtype = String(media.type || "image");
				const isVideo = mtype === "video";
				const mk = (label, fk, options, cur) => {
					const w = el("label", "ff-media-sel");
					w.append(el("span", "ff-media-sel-lb", label));
					const sel = el("select", "ff-media-sel-in");
					for (const o of options) {
						const op = el("option", undefined, String(o.label !== undefined ? o.label : o));
						op.value = String(o.value !== undefined ? o.value : o);
						if (String(op.value) === String(cur || "")) op.selected = true;
						sel.append(op);
					}
					sel.addEventListener("change", async () => {
						try {
							await post("/filmflow/media", { action: "set", root: p.root, key: String(key), fields: { [fk]: fk === "durationSec" ? Number(sel.value) : sel.value } });
						} catch (e) {
							hd.append(el("span", "ff-media-err", String((e && e.message) || e)));
						}
					});
					w.append(sel);
					return w;
				};
				/*
				 * 模型只列**本节点类型**的那一类（用户 2026-10-28：
				 * 「视频生成节点里就只展示视频生成模型选项，音频生成节点图片生成节点等以此类推」）。
				 * 音频还没接生成能力 → 给空表 + 明说，不要拿图片模型去配音。
				 */
				const capList = (M && M[mtype]) || {};
				box.append(mk("模型", "model", Object.entries(capList).map(([id, d2]) => ({ value: id, label: d2.label || id })), media.model));
				if (!Object.keys(capList).length) {
					box.append(el("div", "ff-media-err", mtype === "audio" ? "音频生成暂未接入" : "这个类型没有可用模型"));
				}
				if (isVideo) {
					const durs = [];
					for (let s2 = 1; s2 <= 30; s2 += 1) durs.push({ value: s2, label: s2 + " 秒" });
					box.append(mk("时长", "durationSec", durs, media.durationSec || 10));
					box.append(mk("比例", "ratio", ["16:9", "9:16", "4:3", "3:4", "1:1"], media.ratio || "16:9"));
					const cap = capList[String(media.model || "")] || {};
					const ro = (cap.resolutions || ["480p", "720p"]).map((r) => ({ value: r, label: r }));
					box.append(mk("清晰度", "resolution", ro, media.resolution || ro[0].value));
				} else if (mtype === "image") {
					box.append(mk("清晰度", "resolution", ["1K", "2K", "4K"], media.resolution || "1K"));
					box.append(mk("比例", "ratio", ["16:9", "9:16", "4:3", "3:4", "1:1"], media.ratio || "1:1"));
				}
				const ok = el("button", "ff-btn p", "保存提示词");
				ok.addEventListener("click", async () => {
					try {
						await post("/filmflow/media", { action: "set", root: p.root, key: String(key), fields: { prompt: String(ta.value || "") } });
						closeMediaEdit();
						SIG.tree = "";
						load();
					} catch (e) {
						hd.append(el("span", "ff-media-err", String((e && e.message) || e)));
					}
				});
				editPanel.append(hd, ta, box, ok);
				editPanel.style.display = "flex";
			};

			// 卡片里的固定部件
			const cardTitle = el("h3");
			const cardMeta = el("div", "ff-mono");
			/* 结构操作行：改名 / 上移 / 下移 / 删除（2026-10-21 用户报"画布功能没实现"） */
			const cardOps = el("div", "ff-row");
			const cardRenameInput = el("input");
			cardRenameInput.className = "ff-rename";
			cardRenameInput.placeholder = "节点名";
			const btnRename = el("div", "ff-btn", "改名");
			const btnUp = el("div", "ff-btn", "↑ 上移");
			const btnDown = el("div", "ff-btn", "↓ 下移");
			const btnDelete = el("div", "ff-btn w", "删除节点");
			cardOps.append(cardRenameInput, btnRename, btnUp, btnDown, btnDelete);
			/*
			 * 用户 2026-10-21：「这种非常简单的东西就直接像 wps 一样在画布上改，
			 * 不要二级标签，描述和标注也都不用，agent 自己明白什么是什么就行了」。
			 *
			 * ⇒ 卡片里**不再有「作用」这一行**，也不再给每个字段加一行标签。
			 *   字段名降级成输入框的 placeholder（空的时候才看得见，有内容就只剩正文）。
			 *   结构化字段本身**保留** —— 它是"写回文件时怎么排版"的契约，agent 要用；
			 *   只是不再挡在人眼前。
			 */
			const cardFields = el("div");
			const cardTextLabel = el("label", undefined, "正文（原始 markdown）");
			const cardText = el("textarea");
			const cardRow = el("div", "ff-row");
			const btnSave = el("div", "ff-btn p", "保存到文件");
			const btnExpand = el("div", "ff-btn", "按文件展开");
			const btnClose = el("div", "ff-btn", "关闭");
			const cardMsg = el("div", "ff-msg");
			cardRow.append(btnSave, btnExpand, btnClose);
			card.append(cardTitle, cardMeta, cardOps, cardFields, cardTextLabel, cardText, cardRow, cardMsg);

			/*
			 * ★ 2026-11-15 修（用户：「这个调整节点位置的按键有时候好像并不是特别有效」）。
			 *
			 * 真相：卡片里这排「改名 / ↑ 上移 / ↓ 下移 / 删除节点」**只声明、只 append，从来没接过事件**
			 * —— 一次补丁事故里连线丢了（同一段注释里还写着"2026-10-21 用户报画布功能没实现"，又栽了一次）。
			 * 所以点了完全没反应；能用的是节点右上角那组悬浮按钮，于是表现成"有时候有效、有时候无效"。
			 */
			btnRename.addEventListener("click", async () => {
				if (!SEL) return;
				const t = String(cardRenameInput.value || "").trim();
				if (!t) { cardMsg.textContent = "名字不能为空"; return; }
				cardMsg.textContent = "";
				await structure({ type: "rename", key: SEL.key, title: t });
			});
			btnUp.addEventListener("click", async () => {
				if (!SEL) return;
				await structure({ type: "move", key: SEL.key, dir: "up" });
			});
			btnDown.addEventListener("click", async () => {
				if (!SEL) return;
				await structure({ type: "move", key: SEL.key, dir: "down" });
			});
			btnDelete.addEventListener("click", async () => {
				if (!SEL) return;
				await structure({ type: "delete", key: SEL.key });
			});

			/**
			 * 视图落地。
			 *
			 * ★ 2026-12-04（用户：「缩放不同大小时的清晰度有点问题」）：
			 * 上一次为了治拖拽卡顿，给 `.ff-world` 加了**常驻** `will-change:transform`，
			 * 那是拿清晰度换速度 —— 图层被提升后会**按某一档缩放栅格化一次**，之后只做贴图缩放，
			 * 所以放大到超过初始栅格就发糊，缩小时又会把大图糊着往下压。
			 *
			 * 现在的做法（业界常用）：
			 *   · **只在交互期间**提升图层（拖拽/缩放时帧率不掉）；
			 *   · 松手/滚轮停下来 ~180ms 后，撤掉提升并强制重排 ⇒ 合成器按**当前缩放重新栅格化**，
			 *     静态画面恢复清晰。
			 */
			let rasterTimer = 0;
			/* 停手后撤掉图层提升、按当前缩放重栅格（见上） */
			const unpromoteSoon = () => {
				if (rasterTimer) { clearTimeout(rasterTimer); rasterTimer = 0; }
				rasterTimer = setTimeout(() => {
					rasterTimer = 0;
					world.style.willChange = "auto";
					/* 读一次 offsetWidth = 强制同步布局，逼合成器丢掉旧栅格、按现缩放重建 */
					void world.offsetWidth;
				}, 200);
			};
			const promoteWorld = () => {
				if (world.style.willChange !== "transform") world.style.willChange = "transform";
				/*
				 * ★ 2026-12-08 用户：「慢慢拖拽画布时，上面的组件的线条看起来会在闪」。
				 *
				 * 原因之一：慢拖时两次 mousemove 的间隔可能超过 180ms，定时器就把提升撤掉了；
				 * 再动一下又重新提升 —— 合成器反复重建整张栅格，细边框/虚线就会一明一暗。
				 * ⇒ 拖拽期间**不撤提升**（onUp 里再排一次），只在滚轮/点按停下后排。
				 */
				if (stage.classList.contains("drag")) return;
				unpromoteSoon();
			};
			/*
			 * 视口边界（2026-12-08 用户：「移动方式和缩放方式还是不变，
			 * 只是不需要像现在无限自由移动」）。
			 *
			 * 手势、缩放锚点、适应窗口统统不动；只是给平移量加一组**由内容尺寸算出来的边界**：
			 *   · 内容比视口小 → 整块内容必须留在视口里（最多贴着留白），不能被推到屏幕外；
			 *   · 内容比视口大 → 左右/上下最多拖到「边缘贴住留白」，再拖就是空白，没意义。
			 * 缩放下限也收在「整张图刚好装下」：可以缩到看全，但缩不到一个点。
			 */
			const VIEW_PAD = 25;
			function contentBox() {
				return {
					w: Math.max(1, world.offsetWidth || 1),
					h: Math.max(1, world.offsetHeight || 1),
				};
			}
			/** 内容刚好装进视口所需的缩放（不设 1.15 上限，给「缩到看全」当下限用）。 */
			function minScale() {
				const { w, h } = contentBox();
				const sw = stage.clientWidth;
				const sh = stage.clientHeight;
				if (!sw || !sh) return 0.06;
				const s = Math.min((sw - VIEW_PAD * 2) / w, (sh - VIEW_PAD * 2) / h);
				return Math.max(0.06, Math.min(1, s));
			}
			/** 把 VIEW.x / VIEW.y 夹回内容允许的范围。 */
			function clampView() {
				const { w, h } = contentBox();
				const sw = stage.clientWidth;
				const sh = stage.clientHeight;
				if (!sw || !sh) return;
				const clampAxis = (v, size, view) => {
					if (size <= view - VIEW_PAD * 2) {
						/* 内容比视口小：整块留在视口内，可自由挪但挪不出去 */
						return Math.max(VIEW_PAD, Math.min(view - VIEW_PAD - size, v));
					}
					/* 内容比视口大：边缘最多贴住留白 */
					return Math.max(view - VIEW_PAD - size, Math.min(VIEW_PAD, v));
				};
				VIEW.x = clampAxis(VIEW.x, w * VIEW.s, sw);
				VIEW.y = clampAxis(VIEW.y, h * VIEW.s, sh);
			}
			/**
			 * 滚动条几何（2026-12-08 用户：「横向和竖向都加上那组拖拽条」）。
			 * 滑块长度 = 可见比例；滑块位置由当前 VIEW 反算 —— 拖动它等于平移画布。
			 */
			function updateScrollbars() {
				const sw = stage.clientWidth;
				const sh = stage.clientHeight;
				if (!sw || !sh) return;
				const { w, h } = contentBox();
				const drawOne = (track, thumb, size, view, pos, horizontal) => {
					const need = size > view + 0.5;
					track.classList.toggle("on", need);
					const len = horizontal ? track.clientWidth : track.clientHeight;
					if (!len) return;
					const thumbLen = need ? Math.max(36, Math.min(len, len * (view / size))) : len;
					let t = 0;
					if (need) {
						const lo = view - VIEW_PAD - size;
						const hi = VIEW_PAD;
						const range = Math.max(1, hi - lo);
						t = Math.max(0, Math.min(1, (hi - pos) / range));
					}
					const travel = Math.max(0, len - thumbLen);
					if (horizontal) {
						thumb.style.width = thumbLen + "px";
						thumb.style.left = Math.round(t * travel) + "px";
					} else {
						thumb.style.height = thumbLen + "px";
						thumb.style.top = Math.round(t * travel) + "px";
					}
				};
				drawOne(scrollX, scrollXThumb, w * VIEW.s, sw, VIEW.x, true);
				drawOne(scrollY, scrollYThumb, h * VIEW.s, sh, VIEW.y, false);
			}
			/** 拖滑块 = 平移画布（只改 VIEW，几何仍由 applyView/clampView 兜底）。 */
			function bindScrollBar(track, thumb, horizontal) {
				const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
				track.addEventListener("pointerdown", stop);
				track.addEventListener("mousedown", stop);
				thumb.addEventListener("pointerdown", (e) => {
					e.preventDefault();
					e.stopPropagation();
					const sw = stage.clientWidth;
					const sh = stage.clientHeight;
					const { w, h } = contentBox();
					const size = (horizontal ? w : h) * VIEW.s;
					const view = horizontal ? sw : sh;
					/* 内容没超出这一轴：滑块满格，拖它没有意义 */
					if (size <= view + 0.5) return;
					const len = horizontal ? track.clientWidth : track.clientHeight;
					const thumbLen = horizontal ? thumb.offsetWidth : thumb.offsetHeight;
					const travel = Math.max(1, len - thumbLen);
					const lo = view - VIEW_PAD - size;
					const hi = VIEW_PAD;
					const range = Math.max(1, hi - lo);
					const startPos = (hi - (horizontal ? VIEW.x : VIEW.y)) / range;
					const from = horizontal ? e.clientX : e.clientY;
					const move = (ev) => {
						const d = (horizontal ? ev.clientX : ev.clientY) - from;
						const t = Math.max(0, Math.min(1, startPos + d / travel));
						const v = hi - t * range;
						if (horizontal) VIEW.x = v; else VIEW.y = v;
						applyView();
					};
					const up = () => {
						window.removeEventListener("pointermove", move);
						window.removeEventListener("pointerup", up);
					};
					window.addEventListener("pointermove", move);
					window.addEventListener("pointerup", up);
				});
			}
			bindScrollBar(scrollX, scrollXThumb, true);
			bindScrollBar(scrollY, scrollYThumb, false);
			function applyView() {
				promoteWorld();
				clampView();
				/*
				 * 平移量对齐到**设备像素**（2026-12-08 同一条反馈的另一半）：
				 * 小数像素平移会让 1px 边框/虚线在每次重画时落到不同的子像素上，
				 * 慢慢拖 = 线在 0.5px 之间来回跳，看起来就是闪。对齐后线只做整像素移动。
				 */
				const dpr = Math.max(1, Number(window.devicePixelRatio) || 1);
				const q = (v) => Math.round(v * dpr) / dpr;
				world.style.transform = "translate(" + q(VIEW.x) + "px," + q(VIEW.y) + "px) scale(" + VIEW.s + ")";
				try { updateScrollbars(); } catch { /* 量不到就下一帧再说 */ }
			}

			/*
			 * 平移 / 缩放（鼠标操作画布）。
			 * 2026-11-06 补回：这一段在一次补丁事故里整块丢了，表现为「鼠标点画布没反应、滚轮也不缩放」。
			 */
			let panDrag = null;
			/*
			 * 触控板没有中键（2026-11-11 用户：「要让笔记本的触控板也能操控画布」）。
			 * 平移三种入口：① 按住滚轮（中键）拖  ② 按住空格 + 左键拖  ③ 双指滑动（见 onWheel）
			 * 左键单独拖仍然不动画布 —— 那是框选/点选的语义，别抢。
			 */
			let spaceHeld = false;
			/*
			 * 空白处左键按住拖 = 全向平移（2026-11-11 用户：「不要只能上下左右滑动，要上下左右全向」）。
			 * 原因：Windows 精密触控板的**双指滑动带轴锁**（一次手势只走水平或垂直），
			 * 所以"双指滑动"永远只能上下/左右；要任意角度，就用单指按住拖（= 左键拖）。
			 * 只认**空白背景**：节点、卡片、浮层上的左键拖不抢。
			 */
			const onBackground = (target) => {
				if (!target || !target.closest) return true;
				return !target.closest(".ff-node, .ff-card, .ff-panel, .ff-toolbar, .ff-rail, .ff-refs, .ff-menu, .ff-inspector");
			};
			const onDown = (e) => {
				/* 滚动条上的拖动归它自己（见 bindScrollBar），不能同时又拖画布 */
				if (e.target && e.target.closest && e.target.closest(".ff-scroll")) return;
				const wantPan = e.button === 1
					|| (e.button === 0 && spaceHeld)
					|| (e.button === 0 && grabMode)
					|| (e.button === 0 && onBackground(e.target));
				if (!wantPan) return;
				if (e.target && e.target.closest && e.target.closest("input, textarea, select, button, [contenteditable='true']")) return;
				const editing = document.querySelector(".ff-inline-edit, .ff-inline-rename");
				if (editing) {
					if (!editing.contains(e.target)) { try { editing.blur(); } catch { /* 忽略 */ } }
					else { e.stopPropagation(); }
					panDrag = null;
					return;
				}
				panDrag = { x: e.clientX - VIEW.x, y: e.clientY - VIEW.y };
				try { stage.classList.add("drag"); } catch { /* 忽略 */ }
				e.preventDefault();
			};
			const onMove = (e) => {
				if (!panDrag) return;
				VIEW.x = e.clientX - panDrag.x;
				VIEW.y = e.clientY - panDrag.y;
				applyView();
			};
			const onUp = () => {
				if (!panDrag) return;
				panDrag = null;
				try { stage.classList.remove("drag"); } catch { /* 忽略 */ }
				/* 拖拽结束再排「撤提升 + 重栅格」（拖拽期间刻意不撤，见 promoteWorld） */
				try { unpromoteSoon(); } catch { /* 忽略 */ }
			};
			/*
			 * ★ 滚轮语义（用户 2026-11-09）：「以前的这些文字节点的页面滚动方式
			 *   全改成鼠标放置在上面然后滚轮滚动」。
			 *
			 * 判据：指针落在**正文框**（`.ff-node-bd`，且它自己带纵向滚动条）上时，
			 *   滚轮**永远归这段文字**，不缩放画布 —— 包括已经滚到顶/到底的时候。
			 *   为什么不在到底后改回缩放：读一段话时把指针放在字上滚，滚到头突然开始缩画布
			 *   非常突兀；想缩放就把指针挪到旁边的空白或别的节点上。
			 * 正文没有滚动条（整段都显示出来的那种）时照旧缩放 —— 它没得滚。
			 */
			const textBodyAt = (ev) => {
				let n = ev.target;
				while (n && n !== stage) {
					if (n.nodeType === 1 && n.classList && n.classList.contains("ff-node-bd")) {
						const st = getComputedStyle(n);
						if ((st.overflowY === "auto" || st.overflowY === "scroll") && n.scrollHeight - n.clientHeight > 1) return n;
					}
					n = n.parentElement;
				}
				return null;
			};
			/*
			 * 滚轮语义（2026-11-11 扩到触控板）：
			 *   · 鼠标滚轮（delta 大、一格 100/120）→ 缩放（原来的行为，不动）
			 *   · 触控板双指滑动（delta 小、连续）→ **平移画布**（双指滑动 = 拖画布）
			 *   · 捏合（Chromium 合成 ctrl+wheel）→ 缩放
			 * 判据用 delta 幅度：鼠标一格 |deltaY|≥40，触控板每帧个位数。
			 */
			const onWheel = (e) => {
				if (e.target && e.target.closest && e.target.closest(".ff-card")) return;
				/* 指针停在滚动条上时滚轮不缩放画布（那条杠是拖的，不是滚的） */
				if (e.target && e.target.closest && e.target.closest(".ff-scroll")) return;
				if (e.target && e.target.closest && e.target.closest("input, textarea, select, button, [contenteditable='true']")) return;
				if (document.querySelector(".ff-inline-edit, .ff-inline-rename")) return;
				/* 指针在能滚的正文框上 ⇒ 交给原生滚动，别缩放/平移画布 */
				if (textBodyAt(e)) return;
				e.preventDefault();
				/*
				 * 2026-11-11 用户：「改成双指滑动缩放」—— 滚轮和触控板双指都归缩放，
				 * 不再按 delta 大小分流（双指那点位移当平移既慢又被系统轴锁限死）。
				 * 平移改由「双击进入自由拖拽」或空白处拖来做。
				 */
				const k = e.deltaY < 0 ? 1.1 : 1 / 1.1;
				/* 2026-12-03 用户：「缩放能力再强一点」—— 上限保持 600%；
				 * 2026-12-08 下限改成「整张图刚好装下」：手势不变，只是缩不到空白里。 */
				const ns = Math.max(minScale(), Math.min(6, VIEW.s * k));
				const r = stage.getBoundingClientRect();
				const mx = e.clientX - r.left;
				const my = e.clientY - r.top;
				VIEW.x = mx - (mx - VIEW.x) * (ns / VIEW.s);
				VIEW.y = my - (my - VIEW.y) * (ns / VIEW.s);
				VIEW.s = ns;
				applyView();
			};
			const typingSomewhere = (el) => {
				const n = el && el.nodeType === 1 ? el : null;
				if (!n) return false;
				if (n.closest && n.closest("input, textarea, select, [contenteditable='true']")) return true;
				return false;
			};
			window.addEventListener("keydown", (e) => {
				if (e.code !== "Space" && e.key !== " ") return;
				if (typingSomewhere(e.target)) return;
				if (e.repeat) { e.preventDefault(); return; }
				spaceHeld = true;
				try { stage.classList.add("pannable"); } catch { /* 忽略 */ }
				e.preventDefault();
			});
			window.addEventListener("keyup", (e) => {
				if (e.code !== "Space" && e.key !== " ") return;
				if (!spaceHeld) return;
				spaceHeld = false;
				try { stage.classList.remove("pannable"); } catch { /* 忽略 */ }
			});
			/*
			 * 双击 = 进入/退出「自由拖拽」模式（2026-11-11 用户：「双击自由拖拽」）。
			 * 进入后**任何位置**（包括节点上）左键按住拖都能全向平移；再双击或 Esc 退出。
			 * 为什么需要它：节点上左键拖本来是点选/编辑语义，抓手模式只是临时改写这个语义，不动默认。
			 */
			let grabMode = false;
			const setGrabMode = (on) => {
				grabMode = !!on;
				try {
					if (grabMode) stage.classList.add("pannable");
					else stage.classList.remove("pannable");
				} catch { /* 忽略 */ }
			};
			stage.addEventListener("dblclick", (e) => {
				if (e.target && e.target.closest && e.target.closest("input, textarea, select, [contenteditable='true']")) return;
				e.preventDefault();
				setGrabMode(!grabMode);
			});
			window.addEventListener("keydown", (e) => {
				if (e.key === "Escape" && grabMode) setGrabMode(false);
			});

			window.addEventListener("blur", () => {
				spaceHeld = false;
				try { stage.classList.remove("pannable"); } catch { /* 忽略 */ }
			});
			stage.addEventListener("auxclick", (e) => { if (e.button === 1) e.preventDefault(); });
			window.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); }, { passive: false });
			stage.addEventListener("mousedown", onDown);
			/*
			 * 右键 = 在这里建节点（2026-12-07 用户：「去掉那个最大的节点，建立节点直接由右键发起」）。
			 *
			 * 根节点原来只有一个不可替代的职责：顶层 ＋（以及显示片名）。片名移到顶栏，
			 * 顶层新建挪到这里 —— 右键空白处建顶层节点、右键某个节点建它的子节点。
			 * 伪节点（文件里的小节）没有 key，不能挂子节点，右键它不开菜单。
			 * 聊天卡片 / 输入框里的右键留给它们自己（复制粘贴、浏览器菜单）。
			 */
			stage.addEventListener("contextmenu", (ev) => {
				if (LOCKED) return;
				const t = ev.target;
				if (!t || !t.closest) return;
				if (t.closest(".ff-card") || t.closest("input, textarea, select, [contenteditable='true']")) return;
				ev.preventDefault();
				let parent = { nodeRole: "root" };
				const hit = t.closest(".ff-node");
				if (hit) {
					const key = String((hit.dataset && hit.dataset.ffkey) || "");
					if (!key) return;   /* 伪节点 / 剪辑节点：没有结构身份 */
					const n = findIn(S, key);
					if (n) parent = n;
				}
				void openTplMenu(stage, parent, { x: ev.clientX, y: ev.clientY });
			});
			stage.addEventListener("wheel", onWheel, { passive: false });
			window.addEventListener("mousemove", onMove);
			window.addEventListener("mouseup", onUp);


			/** 适应窗口：整棵树缩进可视区。 */
			function fit() {
				const { w, h } = contentBox();
				if (!w || !h) return;
				/* 2026-12-02：自动适应窗口要能真正装下整张画布（大树可以到 ~0.07），下限放到 6% */
				VIEW.s = Math.max(0.06, Math.min(
					(stage.clientWidth - VIEW_PAD * 2) / w,
					(stage.clientHeight - VIEW_PAD * 2) / h,
					1.15,
				));
				VIEW.x = VIEW_PAD;
				VIEW.y = VIEW_PAD;
				applyView();
			}

			/** 关掉某类临时浮层（目前只有模板菜单）。 */
			function closeLayer(sel) {
				for (const n of [...document.querySelectorAll(sel)]) n.remove();
			}

			/**
			 * 一个节点 —— **标题 + 正文直接摊在画布上**，点正文原地改。
			 *
			 * 用户 2026-10-21：「所有节点都不要二级卡片，直接在画布上显示正文，
			 * 其他的什么作用描述通通不要（活人会懂得看上游的"人物""世界观"几个字）」
			 *
			 * ⇒ 一屏上看到的就是内容本身，别再点开一层浮卡才看得见。
			 *   改：点正文 → 变成 textarea（原地长高）→ 失焦/⌘Enter 保存、Esc 取消。
			 *   改名：双击标题 → 标题变输入框 → 失焦即保存。
			 *   结构：悬停出现 ＋ ✕ ↑ ↓。
			 */
			/**
			 * 正文的**显示版**：去掉 markdown 记号，只留人读的字。
			 *
			 * 用户 2026-10-21：「活人会懂得看上游的"人物""世界观"几个字」——
			 * 他不要标签、也不要满地符号。但**编辑时仍给原文**（保存的是原文），
			 * 只把"看"和"改"分开：看的时候干净，改的时候完整。
			 * @param text - 原文
			 * @returns 干净的预览文本
			 */
			function plainPreview(text) {
				let s = String(text || "");
				// 表格分隔行（|---|:--:|）整行去掉
				s = s.split(/\r?\n/).filter((l) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(l) || !l.includes("-")).join("\n");
				s = s
					.replace(/^#{1,6}\s*/gm, "")      // 标题号
					.replace(/^\s*>\s?/gm, "")        // 引用
					.replace(/\*\*([^*]+)\*\*/g, "$1") // 粗体
					.replace(/`([^`]+)`/g, "$1")       // 行内代码
					.replace(/^\s*[-*+]\s+/gm, "· ")   // 列表
					.replace(/\|/g, " ")               // 表格竖线
					.replace(/[ \t]{2,}/g, " ")
					.replace(/\n{3,}/g, "\n\n")
					.trim();
				return s;
			}
			/** Uint8Array → base64（分块，别一次性 apply 大数组）。 */
			function u8ToB64(u8) {
				let s = "";
				const CH = 0x8000;
				for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
				return btoa(s);
			}

			/**
			 * 参考资料：点「选择文件…」→ 系统文件选择框 → 上传到项目的「参考/」目录。
			 * 2026-11-02 用户：「是用来放文件的，不是用来填写的，要有点击选择文件的功能」。
			 */
			function pickRefFiles(n) {
				const inp = document.createElement("input");
				inp.type = "file";
				inp.multiple = true;
				inp.accept = ".docx,.txt,.md,.markdown";
				inp.style.display = "none";
				document.body.append(inp);
				inp.addEventListener("change", async () => {
					const files = [...(inp.files || [])];
					inp.remove();
					if (!files.length) return;
					try {
						const payload = [];
						for (const f of files) {
							const buf = await f.arrayBuffer();
							payload.push({ name: f.name, data: u8ToB64(new Uint8Array(buf)) });
						}
						const r = await post("/filmflow/reference", {
							root: n.root || (current() && current().root) || "",
							action: "add",
							files: payload,
						});
						if (r && r.ok === false) throw new Error(r.error || "上传失败");
						showNote("已加入 " + payload.length + " 个参考文件", "ok");
						SIG.tree = "";
						await load();
					} catch (e) {
						showNote("加参考文件失败：" + String((e && e.message) || e));
					}
				});
				/* 用户按了「取消」：把临时 input 收掉，别在 DOM 里越堆越多 */
				inp.addEventListener("cancel", () => inp.remove());
				inp.click();
			}

			/** 参考资料：删掉一份文件（宿主只删项目「参考/」里的那一份）。 */
			async function removeRefFile(n, f) {
				try {
					await post("/filmflow/reference", {
						root: n.root || (current() && current().root) || "",
						action: "remove",
						name: String(f.name || f.path || ""),
					});
					SIG.tree = "";
					await load();
				} catch (e) {
					showNote("删不掉：" + String((e && e.message) || e));
				}
			}

			/**
			 * 把 `table` 形态的 doc 画成真表格（2026-11-02）。
			 * doc 结构：{ kind:'table', columns:[{key,label}], groups:[{path:[], rows:[{key:value}]}] }
			 */
			/* ── 分镜表：加一行 / 删一行（2026-11-03 用户：「只能添加行」）──────────
			 *
			 * 只动**正文 markdown**：找到表格块、插入/删除一行、整篇写回（同一套护栏：备份 + 声明
			 * 白名单）。不碰 shape/表头 —— 表头是 schema，加列要另外设计（role/编排），这版不做。
			 * 镜号取现有最大值 +1，**不重排已有行**：生成状态以后按镜号绑，重排会把状态错位。
			 */
			/** 找出正文里所有 markdown 表格块（表头行 + 分隔行 + 行区间）。 */
			function mdTableBlocks(text) {
				const lines = String(text || "").split(/\r?\n/);
				const out = [];
				for (let i = 0; i < lines.length - 1; i++) {
					if (!/^\s*\|/.test(lines[i])) continue;
					if (!/^\s*\|[\s:|-]*$/.test(lines[i + 1])) continue;
					let end = i + 1;
					while (end + 1 < lines.length && /^\s*\|/.test(lines[end + 1])) end++;
					out.push({ head: i, sep: i + 1, start: i + 2, end, lines });
					i = end;
				}
				return out;
			}
			/** 比较用：去掉空白后比（文件里对齐用的空格不一致）。 */
			function rowNorm(s) { return String(s || "").replace(/\s+/g, ""); }
			/** 把一行 markdown 拆成单元格。 */
			function splitRow(s) {
				return String(s || "").replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((x) => x.trim());
			}
			/** 整篇写回 → 重画。 */
			async function saveTableText(n, text) {
				const p = current();
				if (!p) return;
				await post("/filmflow/edit", {
					root: p.root, src: n.src, line: n.line, whole: true,
					title: n.title, kind: n.kind, via: "md", text,
				});
				SIG.tree = "";
				await load();
			}
			/** 在最后一张表末尾追加一行。 */
			async function tableAddRow(n, cols) {
				try {
					const blocks = mdTableBlocks(n.fileText || "");
					/*
					 * 空表（新片刚建、文件里只有一个标题）也要能加行 ——
					 * 第一次点「＋ 加一行」就顺手把**标准表头**写进去，之后照常追加。
					 * 2026-11-03 实测：新片里点加行没反应，因为文件里还没表。
					 */
					if (!blocks.length) {
						const head = "| " + cols.map((c) => String(c.label || c.key)).join(" | ") + " |";
						const sep = "| " + cols.map(() => "---").join(" | ") + " |";
						const first = "| " + cols.map((c, i2) => (i2 === 0 ? "1" : "")).join(" | ") + " |";
						const base = String(n.fileText || "").replace(/\s+$/, "");
						const next = (base ? base + "\n\n" : "") + head + "\n" + sep + "\n" + first + "\n";
						await saveTableText(n, next);
						showNote("建好表头，加了第一行", "ok");
						return;
					}
					const b = blocks[blocks.length - 1];
					let maxNo = 0;
					for (let i = b.start; i <= b.end; i++) {
						const no = parseInt(String(splitRow(b.lines[i])[0] || "").replace(/[^0-9]/g, ""), 10);
						if (Number.isFinite(no) && no > maxNo) maxNo = no;
					}
					const cells = cols.map((c, i) => (i === 0 ? String(maxNo + 1) : ""));
					b.lines.splice(b.end + 1, 0, "| " + cells.join(" | ") + " |");
					await saveTableText(n, b.lines.join("\n"));
					showNote("加了一行（镜号 " + (maxNo + 1) + "）", "ok");
				} catch (e) {
					showNote("加行失败：" + String((e && e.message) || e));
				}
			}
			/** 删掉内容匹配的那一行（重复行只删第一处）。 */
			async function tableDelRow(n, cells) {
				try {
					const want = rowNorm("| " + cells.join(" | ") + " |");
					for (const b of mdTableBlocks(n.fileText || "")) {
						for (let i = b.start; i <= b.end; i++) {
							if (rowNorm(b.lines[i]) !== want) continue;
							b.lines.splice(i, 1);
							await saveTableText(n, b.lines.join("\n"));
							showNote("删掉了一行", "ok");
							return;
						}
					}
					showNote("找不到这一行");
				} catch (e) {
					showNote("删行失败：" + String((e && e.message) || e));
				}
			}

			/**
			 * 改一格（用户 2026-11-06：「表格里的文字不能手动更改吗？」）。
			 * 用「原始整行」在文件里定位，然后整行换掉再整篇写回 —— 跟加行/删行走同一条保存路径。
			 * @param n - 表格节点
			 * @param cols - 列定义
			 * @param row - 这一行的数据（改之前的）
			 * @param key - 哪一列
			 * @param value - 新值
			 */
			async function tableSetCell(n, cols, row, key, value) {
				const oldCells = cols.map((c) => String((row && row[c.key]) != null ? row[c.key] : ""));
				const newCells = cols.map((c, i) => (c.key === key ? String(value == null ? "" : value).replace(/\|/g, "／") : oldCells[i]));
				if (oldCells.join("\u0001") === newCells.join("\u0001")) return;
				try {
					const want = rowNorm("| " + oldCells.join(" | ") + " |");
					for (const b of mdTableBlocks(n.fileText || "")) {
						for (let i = b.start; i <= b.end; i++) {
							if (rowNorm(b.lines[i]) !== want) continue;
							b.lines[i] = "| " + newCells.join(" | ") + " |";
							await saveTableText(n, b.lines.join("\n"));
							showNote("改好了", "ok");
							return;
						}
					}
					showNote("找不到这一行");
				} catch (e) {
					showNote("改格子失败：" + String((e && e.message) || e));
				}
			}

			/** 双击一格 → 就地变成输入框；回车/失焦保存，Esc 取消。 */
			function bindCellEdit(td, n, cols, row, key) {
				td.title = "双击编辑";
				td.addEventListener("dblclick", (ev) => {
					ev.stopPropagation();
					ev.preventDefault();
					if (td.querySelector("input")) return;
					const old = String(td.textContent || "");
					const inp = el("input", "ff-inline-edit");
					inp.value = old;
					inp.style.width = Math.max(80, Math.min(360, td.getBoundingClientRect().width + 40)) + "px";
					inp.style.fontSize = "11.5px";
					inp.style.padding = "1px 4px";
					td.textContent = "";
					td.append(inp);
					try { inp.focus(); inp.select(); } catch { /* 忽略 */ }
					let done = false;
					const finish = async (save) => {
						if (done) return;
						done = true;
						const v = String(inp.value || "");
						if (!save || v === old) { td.textContent = old; return; }
						td.textContent = v;
						await tableSetCell(n, cols, row, key, v);
					};
					inp.addEventListener("mousedown", (e2) => e2.stopPropagation());
					inp.addEventListener("click", (e2) => e2.stopPropagation());
					inp.addEventListener("keydown", (e2) => {
						e2.stopPropagation();
						if (e2.key === "Enter") { e2.preventDefault(); void finish(true); }
						else if (e2.key === "Escape") { e2.preventDefault(); void finish(false); }
					});
					inp.addEventListener("blur", () => { void finish(true); });
				});
			}

			/**
			 * 把一行汇总成提示词（2026-11-03：提示词由行内容编出来，不再手工写在节点里）。
			 *
			 * 顺序按镜头语言的读法：机位/运镜 → 景别 → 画面内容 → 台词/声音 → 备注。（时长不进提示词：那是 duration 参数。）
			 * 只把**非空**的格子写进去，空的不塞占位词 —— 否则模型会照着占位词编。
			 * 提示词最终以 `.film/generation.json` 里存的为准（用户在行详情里改过就用改过的）。
			 */
			function promptOfRow(row) {
				const get = (key) => String((row && row[key]) != null ? row[key] : "").trim();
				const parts = [];
				const look = get("look");
				if (look) parts.push("【画风】" + look + "。");
				const move = get("move");
				const shot = get("shot");
				const pic = get("pic");
				if (pic) parts.push(pic);
				const line = get("line");
				if (line) parts.push("声音/台词：" + line);
				const note = get("note");
				if (note) parts.push("备注：" + note);
				
				return parts.join("；");
			}

			/**
			 * 点了「单元」的生成：一次任务覆盖组内 1..N 个镜。
			 *
			 * 为什么要单元而不是行：模型最短 4 秒，而分镜里很多镜头 1 秒以内；
			 * 硬按行提交就是拿 4 秒换 1 秒，还不连贯。组内各镜按各自动时长进**整数秒时间轴**
			 * （`0-3s：…` `3-6s：…`，sd2.5 的时间段写法；「镜头N：」是 2.0/故事板写法，2.5 不用）。
			 * **出来的就是一条片子，整条导出** —— 要拆镜交给剪辑软件。
			 */
			/*
			 * 「确认生成」保险（2026-11-11 用户：「点击生成按钮后再有一个确认生成保险」）。
			 * 只作用于**表格里的生视频 ▶**；图片节点等其它生成入口不经过这里。
			 * 第一次点击 = 进入待确认（按钮变「确认生成」，8 秒不动自动取消）；再点一次才真发。
			 */
			let GEN_CONFIRM = null;
			function clearGenConfirm() {
				if (!GEN_CONFIRM) return;
				try { clearTimeout(GEN_CONFIRM.timer); } catch { /* 忽略 */ }
				try {
					GEN_CONFIRM.btn.classList.remove("confirm");
					GEN_CONFIRM.btn.textContent = GEN_CONFIRM.origin;
				} catch { /* 元素可能已被重画 */ }
				GEN_CONFIRM = null;
			}
			async function genUnit(n, u, running, btn) {
				const p = current();
				if (!p) return;
				if (running) {
					clearGenConfirm();
					try {
						await post("/filmflow/gen", { action: "cancelUnit", root: p.root, id: u.id });
						showNote("已取消 " + u.id, "ok");
					} catch (e) { showNote("取消失败：" + String((e && e.message) || e)); }
					SIG.tree = "";
					await load();
					return;
				}
				/* 第一次点：只进确认态，不提交（见 GEN_CONFIRM 注释） */
				if (!GEN_CONFIRM || GEN_CONFIRM.id !== u.id) {
					clearGenConfirm();
					const origin = String(btn.textContent || "▶");
					btn.classList.add("confirm");
					btn.textContent = "确认生成";
					GEN_CONFIRM = {
						id: u.id,
						btn,
						origin,
						timer: setTimeout(() => clearGenConfirm(), 8000),
					};
					showNote("再点一次确认", "warn");
					return;
				}
				clearGenConfirm();
				btn.textContent = "提交中…";
				try {
					const r = await post("/filmflow/gen", { action: "genUnit", root: p.root, id: u.id });
					if (r && r.ok === false) { showNote("没生成：" + (r.error || ""), "warn"); btn.textContent = "生成"; return; }
					showNote("已提交：" + u.id + "（镜 " + (u.covers || []).join("/") + "，" + u.durationSec + " 秒）", "ok");
				} catch (e) {
					showNote("没生成：" + String((e && e.message) || e));
					btn.textContent = "生成";
					return;
				}
				SIG.tree = "";
				await load();
			}


			/**
			 * 把一组镜拼成一条多镜头提示词（和宿主 composeUnitPrompt 同一口径，用来在参数卡里预览/编辑）。
			 * @param covers - 镜号数组（按分镜顺序）
			 * @param rowByNo - 镜号 → 行对象
			 */
			function dialogueOfText(cell, speakers) {
				const raw = String(cell || "").trim();
				if (!raw) return "";
				const segs = raw.split(/[；;]/).map((s) => s.trim()).filter(Boolean);
				const out = [];
				for (const s of segs) {
					const m = /^([^：:]{1,14})[：:]([\s\S]+)$/.exec(s);
					if (m) { speakers.push(m[1].trim()); out.push(m[1].trim() + "说：{" + m[2].trim() + "}"); }
					else out.push(s);
				}
				return out.join("；");
			}
			/** 和宿主 goalOfUnit 同一口径：一句话说清生成什么、在哪、主要事件（不写秒数画幅） */
			function composeUnitGoal(covers, rowByNo) {
				const pics = (covers || []).map((no) => String(((rowByNo.get(String(no)) || {}).pic) || "").trim()).filter(Boolean);
				if (!pics.length) return "";
				const scene = ((/^([^｜|]{1,12})[｜|]/.exec(pics[0]) || [, ""])[1] || "").trim();
				const act = (p) => {
					const at = p.search(/[｜|]/);
					return (at >= 0 ? p.slice(at + 1) : p).replace(/[。；;]+$/, "").trim().slice(0, 48);
				};
				const n = (covers || []).length;
				const head = n > 1
					? ("生成一段连续镜头（" + n + " 个镜头" + (scene ? "，发生在" + scene : "") + "）")
					: ("生成一个镜头" + (scene ? "（发生在" + scene + "）" : ""));
				const ev = [act(pics[0]), pics.length > 1 ? act(pics[pics.length - 1]) : ""].filter(Boolean);
				return head + (ev.length ? "；主要事件：" + ev.join(" → ") : "") + "。";
			}

			/** 和宿主 unitTicks 同一算法：按各镜「时长（秒）」切成 0-3s 这样的整数秒区间 */
			function unitTickLabels(covers, rowByNo) {
				const list = (covers || []).map((no) => rowByNo.get(String(no)) || {});
				const durs = list.map((r) => Math.max(0, Number(r.dur) || 0));
				const total = durs.reduce((a, b) => a + b, 0) || list.length;
				const sec = (n) => (Number.isInteger(n) ? String(n) : Number(n).toFixed(1));
				const out = [];
				let t = 0;
				for (let i = 0; i < list.length; i += 1) {
					const start = t;
					const end = i === list.length - 1 ? total : Math.round((t + (durs[i] || 0)) * 10) / 10;
					out.push(sec(start) + "-" + sec(end) + "s");
					t = end;
				}
				return out;
			}

			/** 和宿主 composeUnitPrompt 同一口径：整数秒时间轴（0-3s：…）+ 【保持一致】；台词写 {} */
			function composeUnitText(covers, rowByNo) {
				const beats = [];
				const notes = [];
				const speakers = [];
				const scenes = [];
				const ticks = unitTickLabels(covers, rowByNo);
				(covers || []).forEach((no, i) => {
					const r = rowByNo.get(String(no)) || {};
					const shot = String(r.shot || "").trim();
					const pic = String(r.pic || "").trim();
					const cam = String(r.move || "").trim();
					const sc = /^([^｜|]{1,12})[｜|]/.exec(pic);
					if (sc) scenes.push(sc[1].trim());
					const camMoves = cam && !/^(固定|固定镜头|不动|静止|固定机位)$/.test(cam);
					const seg = [];
					let beat = [shot, pic].filter(Boolean).join("，");
					if (beat && camMoves) {
						const tag = "（" + cam + "）";
						const iLight = beat.indexOf("；光线：");
						beat = iLight >= 0 ? beat.slice(0, iLight) + tag + beat.slice(iLight) : beat + tag;
					}
					if (beat) seg.push(beat);
					const talk = dialogueOfText(r.line, speakers);
					if (talk) seg.push(talk);
					if (seg.length) beats.push((ticks[i] || ("第" + (i + 1) + "段")) + "：" + seg.join("；"));
					if (String(r.note || "").trim()) notes.push(String(r.note).trim());
				});
				const keep = [];
				const uniqScene = [...new Set(scenes)];
				if (uniqScene.length === 1) keep.push("同一场景：" + uniqScene[0]);
				else if (uniqScene.length > 1) keep.push("场景按顺序：" + uniqScene.join(" → "));
				keep.push("人物身份、服装与站位连续");
				const uniqSpeaker = [...new Set(speakers)];
				if (uniqSpeaker.length) keep.push("说话人不互换：" + uniqSpeaker.join("、"));
				for (const n of [...new Set(notes)]) keep.push(n);
				const looks = (covers || []).map((no) => String(((rowByNo.get(String(no)) || {}).look) || "").trim());
				const uniqLook = [...new Set(looks.filter(Boolean))];
				const lookLine = uniqLook.length === 1
					? uniqLook[0]
					: looks.map((x, i) => (x ? ((ticks[i] || ("第" + (i + 1) + "段")) + "：" + x) : "")).filter(Boolean).join("；");
				const parts = [];
				const goal = composeUnitGoal(covers, rowByNo);
				if (goal) { parts.push("【生成目标】"); parts.push(goal); }
				if (lookLine) { parts.push("【画风】"); parts.push(lookLine + "。"); }
				parts.push("【事件脚本】", ...beats);
				if (keep.length) { parts.push("【保持一致】"); parts.push(keep.join("；") + "。"); }
				return parts.join("\n");
			}
			/* ══ 参考素材（虚拟列，竖跨整组）══════════════════════════
			 *
			 * 设计见 `设计-参考素材.md`：元素由 agent 提、图只能由人绑，**绑一次全片生效**。
			 * 格子里：已绑的显示缩略图 chip；没绑的显示浅灰名字（点一下就能选图）；＋ 手动挑元素。
			 */
			let refMenuDocClose = null;
			let refMenuEsc = null;
			function closeRefMenus() {
				for (const x of Array.from(document.querySelectorAll(".ff-ref-menu"))) x.remove();
				if (refMenuDocClose) {
					document.removeEventListener("click", refMenuDocClose, true);
					refMenuDocClose = null;
				}
				if (refMenuEsc) {
					document.removeEventListener("keydown", refMenuEsc, true);
					refMenuEsc = null;
				}
			}

			function pickImageFiles(cb, accept) {
				const inp = el("input");
				inp.type = "file";
				inp.accept = accept || "image/*";
				inp.multiple = true;
				inp.style.position = "fixed";
				inp.style.left = "-9999px";
				document.body.append(inp);
				inp.addEventListener("change", () => {
					const files = Array.from(inp.files || []);
					inp.remove();
					if (files.length) cb(files);
				});
				inp.click();
			}

			function refImagesOf(n, id) {
				for (const u of (n.units || [])) for (const r of (u.refs || [])) {
					if (String(r.id) === String(id)) return (r.images || []).slice();
				}
				return [];
			}

			function refPost(n, payload) {
				return post("/filmflow/refs", { root: n.root || (current() && current().root) || "", ...payload });
			}

			async function refreshAfterRefs() {
				SIG.tree = "";
				await load();
			}

			/** 选图 → 上传到 素材/ → 绑到元素（全片生效） */
			async function uploadRefs(n, elementId, files, replace) {
				const made = [];
				for (const f of files) {
					if (f.size > 12 * 1024 * 1024) {
						showNote("这张太大（" + (f.size / 1048576).toFixed(1) + "MB，上限 12MB）：" + f.name + "，先压缩");
						continue;
					}
					const dataUrl = await new Promise((res, rej) => {
						const fr = new FileReader();
						fr.onload = () => res(String(fr.result || ""));
						fr.onerror = () => rej(new Error("读图失败：" + f.name));
						fr.readAsDataURL(f);
					});
					const r = await post("/filmflow/refs", { root: n.root || (current() && current().root) || "", action: "upload", name: f.name, dataUrl });
					if (r && r.ok === false) throw new Error(r.error || "上传失败");
					if (r && r.path) made.push(r.path);
				}
				const images = replace ? made.slice() : [...new Set([...refImagesOf(n, elementId), ...made])];
				const r2 = await refPost(n, { action: "bind", id: elementId, images });
				if (r2 && r2.ok === false) throw new Error(r2.error || "绑定失败");
				showNote("已绑定：" + images.length + " 张", "ok");
				await refreshAfterRefs();
			}

			function openRefMenu(td, items) {
				closeRefMenus();
				const m = el("div", "ff-ref-menu");
				for (const it of items) {
					const row = el("div", undefined, it.label);
					row.addEventListener("click", (ev) => { ev.stopPropagation(); closeRefMenus(); it.fn(); });
					m.append(row);
				}
				td.append(m);
				/* 点画布别处 / 按 Esc 也要能收起（用户 2026-11-04：点开就收不回去了）。
				   监听**同步**挂上（不再等 setTimeout —— 那一拍里菜单可能已经被下一次打开换掉，
				   浏览器就把这个菜单留成孤儿），用 armed 躲开"打开它的那一下"点击。 */
				let armed = false;
				refMenuDocClose = (ev) => {
					if (!armed) return;
					if (!m.contains(ev.target)) closeRefMenus();
				};
				refMenuEsc = (ev) => { if (ev.key === "Escape") closeRefMenus(); };
				document.addEventListener("click", refMenuDocClose, true);
				document.addEventListener("keydown", refMenuEsc, true);
				setTimeout(() => { armed = true; }, 0);
			}

			/** 选图来源：本地文件 / 画布上已生成的图（素材库） */
			function chooseRefSource(td, n, elementId, replace) {
				openRefMenu(td, [
					{ label: "选本地图片…", fn: () => pickImageFiles((files) => {
						uploadRefs(n, elementId, files, replace).catch((e) => showNote(String((e && e.message) || e)));
					}) },
					{ label: "从素材库选…", fn: () => openAssetPicker(n, elementId, replace) },
				]);
			}

			/** 素材库选择器：本片已生成的图片，点一张就绑到元素 */
			function openAssetPicker(n, elementId, replace) {
				const root = n.root || (current() && current().root) || "";
				Promise.all([fetchGlobalImages(), fetchRoleImages()])
					.then(([imgs, roles]) => {
						const wrap = el("div", "ff-refs-panel");
						const box = el("div", "box");
						const head = el("div", "row");
						head.append(el("div", "grow", "素材库（" + imgs.length + " 张 · 角色 " + roles.length + "）"));
						const bClose = el("div", "ff-btn", "关闭");
						bClose.addEventListener("click", () => wrap.remove());
						head.append(bClose);
						box.append(head);
						const bindIt = (it) => {
							refPost(n, { action: "fromAsset", id: elementId, src: it.src, replace: !!replace, fromRoot: it.root || root })
								.then(() => { wrap.remove(); return refreshAfterRefs(); })
								.catch((e) => showNote(String((e && e.message) || e)));
						};
						const mkGrid = (list) => {
							const grid = el("div", "ff-ref-pick-grid");
							for (const it of list) {
								const cell = el("div", "ff-ref-pick-item");
								const im = el("img");
								im.src = assetFileUrl(it);
								const lab = it.role && it.role.name
									? "★ " + String(it.role.name)
									: String(it.film || "") + "　" + String(it.nodeTitle || it.node || "");
								cell.append(im, el("div", "lab", lab));
								cell.title = String(it.src) + (it.film && String(it.root) !== root ? "（来自 " + it.film + "，会复制一份进本片）" : "");
								cell.addEventListener("click", () => bindIt(it));
								grid.append(cell);
							}
							return grid;
						};
						if (!imgs.length) {
							const empty = el("div", "row");
							empty.append(el("div", "grow", "没有图片"));
							box.append(empty);
						}
						if (roles.length) {
							box.append(el("div", "row", "素材角色"));
							box.append(mkGrid(roles));
						}
						const roleIds = new Set(roles.map((x) => String(x.root) + "|" + String(x.id)));
						const others = imgs.filter((x) => !roleIds.has(String(x.root) + "|" + String(x.id)));
						if (others.length) {
							box.append(el("div", "row", "全部项目"));
							box.append(mkGrid(others));
						}
						wrap.append(box);
						wrap.addEventListener("click", (ev) => { if (ev.target === wrap) wrap.remove(); });
						document.body.append(wrap);
					})
					.catch((e) => showNote("素材库打不开：" + String((e && e.message) || e)));
			}

			/**
			 * ⛔ 已停用（B57，2026-11-05）：「新建自定义元素」这件事本身被用户否掉了 ——
			 * 元素只由 agent 分析产出；用户能加的是**素材**（见 refsCell 里的 `＋ → askMaterial`）。
			 * 下面这几个函数（askElementForm / bindPickedImage / openRefPickMenu）已经**没有调用点**，
			 * 别再接线；要清理就整块删掉。
			 */
			/**
			 * 新建元素的小表单：名字 + 种类 + **素材**（本地图片 / 素材库里任意项目的图）。
			 *
			 * 为什么素材必须在这个框里：用户点「新建元素」的目的就是"加一份参考资料"，
			 * 只收名字等于把功能做成半截（2026-11-05 用户两次指出："什么都有却没有素材选择"）。
			 * 为什么不用 `window.prompt`：Electron 不支持，调用直接抛（B54）。
			 *
			 * @returns {Promise<{name:string, kind:string, image:null|{type:'asset',item:object}|{type:'files',files:File[]}}|null>}
			 */
			function askElementForm() {
				return new Promise((resolve) => {
					let picked = null;   /* null | {type:'asset', item} | {type:'files', files} */
					const wrap = el("div", "ff-refs-panel");
					const box = el("div", "box");
					const head = el("div", "row");
					head.append(el("div", "grow", "新建元素"));
					box.append(head);

					const rowName = el("div", "row");
					const inp = el("input", "ff-inline-edit");
					inp.placeholder = "名字";
					rowName.append(inp);
					box.append(rowName);

					const rowKind = el("div", "row");
					const sel = el("select", "ff-tbl-psel");
					for (const pair of [["person", "角色"], ["scene", "场景"], ["prop", "道具"], ["look", "画风/影调"]]) {
						const o = el("option", undefined, pair[1]);
						o.value = pair[0];
						sel.append(o);
					}
					sel.style.width = "150px";
					sel.style.flex = "0 0 auto";
					rowKind.append(el("div", undefined, "种类"), sel);
					box.append(rowKind);

					/* 素材：本地文件 / 素材库（角色库 + 全部项目），选完先在这里看缩略图 */
					const rowImg = el("div", "row");
					const imgState = el("div", "grow", "未选");
					const bLocal = el("div", "ff-btn", "选本地图片…");
					const bLib = el("div", "ff-btn", "从素材库选…");
					rowImg.append(imgState, bLocal, bLib);
					box.append(rowImg);

					const area = el("div");
					area.style.display = "flex";
					area.style.flexDirection = "column";
					area.style.gap = "8px";
					box.append(area);

					const showPicked = () => {
						area.textContent = "";
						if (!picked) { imgState.textContent = "未选"; return; }
						const row = el("div", "row");
						const im = el("img");
						im.style.width = "54px";
						im.style.height = "54px";
						im.style.objectFit = "cover";
						im.style.borderRadius = "6px";
						if (picked.type === "asset") {
							im.src = assetFileUrl(picked.item);
							const nm = picked.item.role && picked.item.role.name
								? "★ " + String(picked.item.role.name)
								: String(picked.item.film || "") + " " + String(picked.item.nodeTitle || picked.item.node || "");
							imgState.textContent = "素材：" + nm;
						} else {
							im.src = URL.createObjectURL(picked.files[0]);
							imgState.textContent = "素材：本地 " + picked.files.map((f) => f.name).join("、");
						}
						const bClear = el("div", "ff-btn", "不要了");
						bClear.addEventListener("click", () => { picked = null; showPicked(); });
						row.append(im, el("div", "grow", ""), bClear);
						area.append(row);
					};

					bLocal.addEventListener("click", () => {
						pickImageFiles((files) => { picked = { type: "files", files }; showPicked(); });
					});

					bVid.addEventListener("click", () => {
					area.textContent = "读取视频素材…";
					fetchGlobalVideos()
						.then((vids) => {
							area.textContent = "";
							if (!vids.length) { area.append(el("div", "row", "没有视频")); return; }
							const grid = el("div", "ff-ref-pick-grid");
							for (const it of vids) {
								const cell = el("div", "ff-ref-pick-item");
								const vd = el("video");
								vd.src = assetFileUrl(it);
								vd.muted = true;
								vd.preload = "metadata";
								vd.style.width = "100%";
								vd.style.borderRadius = "4px";
								cell.append(vd, el("div", "lab", String(it.film || "") + " " + String(it.nodeTitle || it.node || "")));
								cell.title = String(it.src);
								cell.addEventListener("click", () => {
									(async () => {
										await refPost(n, { action: "addVideoMaterial", src: it.src, fromRoot: it.root || root, shots });
										wrap.remove();
										showNote("已加参考视频：" + String(it.src).split("/").pop(), "ok");
										await refreshAfterRefs();
									})().catch((e) => showNote(String((e && e.message) || e)));
								});
								grid.append(cell);
							}
							area.append(el("div", "row", "视频（" + vids.length + " 条，时长/画幅自由）"), grid);
						})
						.catch((e) => { area.textContent = ""; showNote(String((e && e.message) || e)); });
				});

				bLib.addEventListener("click", () => {
						area.textContent = "读取素材库…";
						Promise.all([fetchGlobalImages(), fetchRoleImages()])
							.then(([imgs, roles]) => {
								area.textContent = "";
								const roleIds = new Set(roles.map((x) => String(x.root) + "|" + String(x.id)));
								const others = imgs.filter((x) => !roleIds.has(String(x.root) + "|" + String(x.id)));
								const mkGrid = (list) => {
									const grid = el("div", "ff-ref-pick-grid");
									for (const it of list) {
										const cell = el("div", "ff-ref-pick-item");
										const im = el("img");
										im.src = assetFileUrl(it);
										cell.append(im, el("div", "lab", it.role && it.role.name
											? "★ " + String(it.role.name)
											: String(it.film || "") + " " + String(it.nodeTitle || it.node || "")));
										cell.title = String(it.src);
										cell.addEventListener("click", () => { picked = { type: "asset", item: it }; showPicked(); });
										grid.append(cell);
									}
									return grid;
								};
								if (roles.length) {
									area.append(el("div", "row", "素材角色（" + roles.length + "）"));
									area.append(mkGrid(roles));
								}
								if (others.length) {
									area.append(el("div", "row", "全部素材（" + others.length + "）"));
									area.append(mkGrid(others));
								}
								if (!roles.length && !others.length) area.append(el("div", "row", "没有图片"));
							})
							.catch((e) => { area.textContent = "素材库打不开：" + String((e && e.message) || e); });
					});

					const rowBtn = el("div", "row");
					const bOk = el("div", "ff-btn", "确定");
					const bNo = el("div", "ff-btn", "取消");
					rowBtn.append(bOk, bNo);
					box.append(rowBtn);

					wrap.append(box);
					let closed = false;
					const done = (v) => {
						if (closed) return;
						closed = true;
						document.removeEventListener("keydown", onKey, true);
						wrap.remove();
						resolve(v);
					};
					const onKey = (ev) => {
						if (ev.key === "Escape") { ev.stopPropagation(); done(null); }
					};
					bOk.addEventListener("click", () => {
						const name = String(inp.value || "").trim();
						if (!name) { inp.focus(); showNote("先给元素起个名字"); return; }
						done({ name, kind: String(sel.value || "person"), image: picked });
					});
					bNo.addEventListener("click", () => done(null));
					wrap.addEventListener("click", (ev) => { if (ev.target === wrap) done(null); });
					inp.addEventListener("keydown", (ev) => {
						if (ev.key !== "Enter") return;
						ev.preventDefault();
						bOk.click();
					});
					document.addEventListener("keydown", onKey, true);
					document.body.append(wrap);
					setTimeout(() => inp.focus(), 0);
				});
			}

			/** 把表单里选好的图绑到元素（素材库 → fromAsset；本地文件 → 上传到 素材/ 再绑）。 */
			async function bindPickedImage(n, elementId, pick) {
				if (!pick) return false;
				if (pick.type === "asset") {
					await refPost(n, { action: "fromAsset", id: elementId, src: pick.item.src, replace: true, fromRoot: pick.item.root || "" });
					return true;
				}
				if (pick.type === "files") {
					await uploadRefs(n, elementId, pick.files, true);
					return true;
				}
				return false;
			}

			/** 素材文件 URL（素材可能来自别的片，root 要用它自己的） */
			function assetFileUrl(it) {
				const r = String((it && it.root) || "").replace(/\\/g, "/");
				return "/filmflow/assets?action=file&root=" + encodeURIComponent(r) + "&p=" + encodeURIComponent(String((it && it.src) || ""));
			}

			/** 全库图片（所有项目）。用户 2026-11-05：片里选素材看到的就是全局素材库。 */
			/** 素材库里的**视频**（2026-12-02 参考视频用） */
			async function fetchGlobalVideos() {
				const j = await (await fetch("/filmflow/assets?action=list", { headers: { accept: "application/json" } })).json();
				return (j.items || []).filter((x) => String(x.type) === "video");
			}

			async function fetchGlobalImages() {
				const j = await (await fetch("/filmflow/assets?action=list", { headers: { accept: "application/json" } })).json();
				return (j.items || []).filter((x) => String(x.type) === "image");
			}

			/** 角色库：挂了 role.name 的素材（跨项目）。只是素材上的标签，元素数据不变。 */
			async function fetchRoleImages() {
				const j = await (await fetch("/filmflow/assets?action=roles", { headers: { accept: "application/json" } })).json();
				return (j.items || []).filter((x) => String(x.type) === "image");
			}

			/**
			 * 给某个元素**选图**（居中面板）。
			 *
			 * 为什么不是格子里的弹出菜单：新建元素之后表格会重画，旧的 `<td>` 已经不在了，
			 * 菜单挂上去看不见 —— 用户就会看到"建完了但没地方加图"（2026-11-05）。
			 * 这里不依赖格子，选完（本地文件 / 素材库里的成片）就绑定、全片生效。
			 *
			 * @param {object} n 表格节点
			 * @param {string} elementId 元素 id
			 * @param {boolean} replace true=换图（替换已有），false=追加
			 * @param {string} label 显示用的元素名
			 */
			function askRefImage(n, elementId, replace, label) {
				const root = n.root || (current() && current().root) || "";
				const wrap = el("div", "ff-refs-panel");
				const box = el("div", "box");
				const head = el("div", "row");
				head.append(el("div", "grow", "给「" + String(label || "这个元素") + "」选参考图"));
				const bLater = el("div", "ff-btn", "取消");
				head.append(bLater);
				box.append(head);

				const tip = el("div", "row");
				tip.append(el("div", "grow", ""));
				box.append(tip);

				const rowBtn = el("div", "row");
				const bLocal = el("div", "ff-btn", "选本地图片…");
				const bLib = el("div", "ff-btn", "从素材库选…");
				rowBtn.append(bLocal, bLib);
				box.append(rowBtn);

				const area = el("div");
				area.style.display = "flex";
				area.style.flexDirection = "column";
				area.style.gap = "8px";
				box.append(area);

				wrap.append(box);
				const close = () => wrap.remove();
				bLater.addEventListener("click", close);
				wrap.addEventListener("click", (ev) => { if (ev.target === wrap) close(); });

				bLocal.addEventListener("click", () => {
					pickImageFiles((files) => {
						uploadRefs(n, elementId, files, replace)
							.then(() => close())
							.catch((e) => showNote(String((e && e.message) || e)));
					});
				}, "image/*");

				bLib.addEventListener("click", () => {
					area.textContent = "读取素材库…";
					/* 素材库是**全局**的（用户 2026-11-05：片里选素材不该过滤掉别的项目） */
					Promise.all([fetchGlobalImages(), fetchRoleImages()])
						.then(([imgs, roles]) => {
							area.textContent = "";
							const roleIds = new Set(roles.map((x) => String(x.root) + "|" + String(x.id)));
							const others = imgs.filter((x) => !roleIds.has(String(x.root) + "|" + String(x.id)));
							const mkGrid = (list) => {
								const grid = el("div", "ff-ref-pick-grid");
								for (const it of list) {
									const cell = el("div", "ff-ref-pick-item");
									const im = el("img");
									im.src = assetFileUrl(it);
									const lab = it.role && it.role.name
										? "★ " + String(it.role.name)
										: String(it.film || "") + "　" + String(it.nodeTitle || it.node || "") + "　" + String(it.at || "").slice(5, 10);
									cell.append(im, el("div", "lab", lab));
									cell.title = String(it.src) + (it.film ? "（来自 " + it.film + "，会复制一份进本片）" : "");
									cell.addEventListener("click", () => {
										refPost(n, { action: "fromAsset", id: elementId, src: it.src, replace: !!replace, fromRoot: it.root || root })
											.then(() => { close(); return refreshAfterRefs(); })
											.catch((e) => showNote(String((e && e.message) || e)));
									});
									grid.append(cell);
								}
								return grid;
							};
							if (roles.length) {
								area.append(el("div", "row", "素材角色（" + roles.length + "）"));
								area.append(mkGrid(roles));
							}
							if (others.length) {
								area.append(el("div", "row", "全部素材（" + others.length + "）"));
								area.append(mkGrid(others));
							}
							if (!roles.length && !others.length) {
								area.append(el("div", "row", "没有图片"));
							}
						})
						.catch((e) => { area.textContent = "素材库打不开：" + String((e && e.message) || e); });
				});

				document.body.append(wrap);
			}

			/** 点 ＋：从本组元素里挑一个来绑（或新建元素） */
			function openRefPickMenu(td, n, refs, unit) {
				const items = refs.map((r) => ({
					label: ((r.images || []).length ? "换图：" : "选图：") + String(r.name || ""),
					fn: () => chooseRefSource(td, n, r.id, (r.images || []).length > 0),
				}));
				items.push({
					label: "＋ 新建元素…",
					fn: async () => {
						const got = await askElementForm();
						if (!got) return;
						const name = got.name;
						const kind = got.kind;
						/* 新元素必须挂到这一格上（shots = 本组的镜号），否则它在表里没有落脚点。
						   图在表单里就选好了（`got.image`），这里只负责落库 + 绑定。 */
						const shots = (unit && Array.isArray(unit.covers)) ? unit.covers.map(String) : [];
						refPost(n, { action: "add", name, kind, shots })
							.then(async (j) => {
								const el0 = ((j && j.elements) || []).find((x) => String(x.name) === name);
								if (el0 && got.image) {
									try { await bindPickedImage(n, el0.id, got.image); } catch (e) { showNote(String((e && e.message) || e)); }
								}
								await refreshAfterRefs();
								if (!got.image) showNote("已建「" + name + "」，还没有图：点格子里的浅字随时选图", "ok");
							})
							.catch((e) => showNote(String((e && e.message) || e)));
					},
				});
				openRefMenu(td, items);
			}

			/** 点已绑的 chip：换图 / 解绑 / 不用参考 / 看大图 */
			function openRefChipMenu(td, n, r, unit) {
				const root = n.root || (current() && current().root) || "";
				const url = "/filmflow/refs/file?root=" + encodeURIComponent(root) + "&p=" + encodeURIComponent((r.images || [])[0] || "");
				openRefMenu(td, [
					{ label: "看大图", fn: () => window.open(url, "_blank") },
					{ label: "换图", fn: () => chooseRefSource(td, n, r.id, true) },
					{ label: "解绑这个元素", fn: () => { refPost(n, { action: "unbind", id: r.id }).then(() => refreshAfterRefs()).catch((e) => showNote(String((e && e.message) || e))); } },
					/* 单元级：全片照用，但**这一个单元**不要它（D39） */
					unit ? {
						label: "这个单元不用它",
						fn: () => { refPost(n, { action: "unitOptOut", unitId: String(unit.id), elementId: String(r.id), off: true }).then(() => refreshAfterRefs()).catch((e) => showNote(String((e && e.message) || e))); },
					} : null,
					{ label: "这片不用它的参考", fn: () => { refPost(n, { action: "skip", id: r.id, skip: true }).then(() => refreshAfterRefs()).catch((e) => showNote(String((e && e.message) || e))); } },
				].filter(Boolean));
			}

			/** 素材格：一个单元一格（并组时竖跨） */
			/**
			 * 素材格：元素（agent 提的）+ 用户手加的素材（素材1、素材2…）。
			 *
			 * 用户 2026-11-05 重新定义：
			 *   · 元素只由 agent 提（浅字），点浅字 = 给它选图，绑一次全片生效；
			 *   · **加号只加素材**（不是新建元素）：加完系统自动标「素材N」，同一张图全片同号；
			 *   · 素材没有语义（没有种类、没有名字含义），用途由用户自己在提示词里写。
			 */
			function refsCell(n, unit, spanN) {
				const td = el("td", "ff-tbl-pcell ff-tbl-prefs");
				if (spanN > 1) td.rowSpan = spanN;
				td.style.position = "relative";
				const box = el("div", "ff-refs");
				const refs = ((unit && Array.isArray(unit.refs)) ? unit.refs : []).filter((r) => r.state !== "skip");
				const mats = ((unit && Array.isArray(unit.materials)) ? unit.materials : []);
				if (!unit) {
					td.append(el("div", "ff-ref-ghost", "先分组"));
					return td;
				}
				const root = n.root || (current() && current().root) || "";
				for (const r of refs) {
					const imgs = r.images || [];
					if (r.off) {
						/* 这个单元明确不用它：删除线浅字，点一下可以恢复 */
						const g0 = el("div", "ff-ref-ghost ff-ref-off", String(r.name || ""));
						g0.title = "这个单元不用「" + String(r.name || "") + "」参考图";
						g0.addEventListener("click", (ev) => {
							ev.stopPropagation();
							openRefMenu(td, [
								{ label: "恢复使用", fn: () => { refPost(n, { action: "unitOptOut", unitId: String(unit.id), elementId: String(r.id), off: false }).then(() => refreshAfterRefs()).catch((e) => showNote(String((e && e.message) || e))); } },
							]);
						});
						box.append(g0);
						continue;
					}
					if (imgs.length) {
						const chip = el("div", "ff-ref-chip");
						const im = el("img");
						im.src = "/filmflow/refs/file?root=" + encodeURIComponent(root) + "&p=" + encodeURIComponent(imgs[0]);
						chip.append(im, el("span", undefined, String(r.name || "")));
						chip.title = String(r.name || "") + (imgs.length > 1 ? "（" + imgs.length + " 张）" : "") + "";
						chip.addEventListener("click", (ev) => { ev.stopPropagation(); openRefChipMenu(td, n, r, unit); });
						box.append(chip);
					} else {
						const g = el("div", "ff-ref-ghost", String(r.name || ""));
						g.title = "点一下给「" + String(r.name || "") + "」选图";
						g.addEventListener("click", (ev) => {
							ev.stopPropagation();
							chooseRefSource(td, n, r.id, false);
						});
						box.append(g);
					}
				}
				/* 音色参考（2026-11-15）：单元会带哪些 @音频N —— 和图片 chip 并列显示 */
				for (const v of ((unit && Array.isArray(unit.voices)) ? unit.voices : [])) {
					const chip = el("div", "ff-ref-chip ff-ref-voice");
					chip.append(el("span", "ff-voice-ic", "🎙"), el("span", undefined, String(v.name || "")));
					chip.title = "@音频" + String(v.n || "") + " 音色参考（" + String(v.name || "") + "）　" + String(v.src || "") + "";
					chip.addEventListener("click", (ev) => { ev.stopPropagation(); showNote("音色参考：" + String(v.src || "") + "", "ok"); });
					box.append(chip);
				}
				/* 手加素材：编号一律显示，点击可换图 / 从这几镜撤掉 */
				for (const m of mats) {
					const chip = el("div", "ff-ref-chip ff-ref-mat");
					const im = el("img");
					im.src = "/filmflow/refs/file?root=" + encodeURIComponent(root) + "&p=" + encodeURIComponent(m.image);
					chip.append(im, el("span", undefined, String(m.label || "素材")));
					chip.title = String(m.label || "") + "";
					chip.addEventListener("click", (ev) => { ev.stopPropagation(); openMaterialMenu(td, n, unit, m); });
					box.append(chip);
				}
				const add = el("div", "ff-ref-add", "＋");
				add.title = "加素材";
				add.addEventListener("click", (ev) => { ev.stopPropagation(); askMaterial(n, unit); });
				box.append(add);
				td.append(box);
				return td;
			}

			/** 点手加素材：换图 / 从这几镜撤掉 */
			function openMaterialMenu(td, n, unit, m) {
				openRefMenu(td, [
					{ label: "换图（编号不变）", fn: () => askMaterial(n, unit, m) },
					{
						label: "从这几镜撤掉",
						fn: () => {
							refPost(n, { action: "dropMaterial", id: m.id, shots: (unit && unit.covers) || [] })
								.then(() => refreshAfterRefs())
								.catch((e) => showNote(String((e && e.message) || e)));
						},
					},
				]);
			}

			/**
			 * 图片节点上传参考图（D39）：本地图片 / 素材库全库（含角色库）。
			 * 图进节点后由宿主同步到元素绑定，表格里的 chip 与提示词自动跟着变。
			 */
			/**
 * 存入全局素材库（人物 / 场景 / 道具）。
 * 用户 2026-11-27：入库只能从画布图片节点的按钮进来，画布上已有的人物/场景/道具不会自动进库。
 */
function openLibrarySave(opts) {
  const o = opts || {};
  const kinds = ["角色", "场景", "道具"];
  let kind = "角色";
  const mask = el("div");
  mask.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:99999;display:flex;align-items:center;justify-content:center";
  const box = el("div");
  box.style.cssText = "width:330px;border-radius:10px;background:#1c1c20;color:#eee;padding:14px 14px 12px;display:flex;flex-direction:column;gap:10px;box-shadow:0 14px 44px rgba(0,0,0,.5);font-size:13px";
  mask.append(box);
  box.append(el("div", undefined, "存入素材库"));
  const rowK = el("div");
  rowK.style.cssText = "display:flex;gap:6px";
  const kBtns = kinds.map((k) => {
    const b = el("button", "ff-btn" + (k === kind ? " p" : ""), k);
    b.style.cssText = "flex:1;padding:5px 0;border-radius:6px;cursor:pointer";
    b.addEventListener("click", () => {
      kind = k;
      kBtns.forEach((x, idx) => { x.className = "ff-btn" + (kinds[idx] === kind ? " p" : ""); });
    });
    rowK.append(b);
    return b;
  });
  box.append(rowK);
  const inputName = el("input");
  inputName.value = String(o.name || "未命名");
  inputName.style.cssText = "padding:6px 8px;border-radius:6px;border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.06);color:#eee";
  inputName.placeholder = "名字";
  box.append(inputName);
  const inputNote = el("input");
  inputNote.placeholder = "备注";
  inputNote.style.cssText = inputName.style.cssText;
  box.append(inputNote);
  const scope = el("label");
  scope.style.cssText = "display:flex;gap:6px;align-items:center;color:#bbb;font-size:12px";
  const cbAll = el("input");
  cbAll.type = "checkbox";
  scope.append(cbAll, document.createTextNode("全部成品图"));
  if (!(o.srcs && o.srcs.length > 1)) {
    cbAll.disabled = true;
    cbAll.checked = false;
    scope.style.opacity = ".55";
  }
  box.append(scope);
  const rowB = el("div");
  rowB.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:2px";
  const bCancel = el("button", "ff-btn", "取消");
  const bOk = el("button", "ff-btn p", "确认入库");
  rowB.append(bCancel, bOk);
  box.append(rowB);
  const close = () => { try { document.body.removeChild(mask); } catch { /* 已关 */ } };
  bCancel.addEventListener("click", close);
  mask.addEventListener("click", (ev) => { if (ev.target === mask) close(); });
  bOk.addEventListener("click", async () => {
    bOk.disabled = true;
    try {
      const srcs = (cbAll.checked && o.srcs && o.srcs.length ? o.srcs : [o.src]).filter(Boolean);
      const body = {
        action: "add",
        kind,
        name: inputName.value.trim() || "未命名",
        note: inputNote.value.trim(),
        root: o.root,
        node: o.node || "",
        srcs,
      };
      const j = await post("/filmflow/library", body);
      if (!j || !j.ok) throw new Error((j && j.error) || "入库失败");
      const n = (j.added || []).length;
      const sk = (j.skipped || []).length;
      close();
      showNote("已存入「" + kind + "」库：" + n + " 张" + (sk ? "，跳过 " + sk + " 张" + (j.skipped[0] ? "（" + j.skipped[0].why + "）" : "") : ""), "ok");
    } catch (e) {
      showNote("入库失败：" + String((e && e.message) || e));
      bOk.disabled = false;
    }
  });
  document.body.append(mask);
  inputName.focus();
  inputName.select();
}

/**
 * 人物卡详情 / 编辑：名字、别名、身份、外貌、服装、性格可改；图/音只读展示。
 */
/**
 * 人物卡画布（2026-11-30 用户定）：
 *   一级是简介卡；点开是一块**人物自己的画布** —— 只有人物节点和它的下游
 *   （身份/外貌/服装/性格/参考图/音色），节点样式和就地编辑跟主画布一致；
 *   但**不能加别的节点、也不能干别的节点的活**（没有 ＋ / 结构操作）。
 */

function openImageNodePicker(n, mode) {
				const root = n.root || (current() && current().root) || "";
				const wrap = el("div", "ff-refs-panel");
				const box = el("div", "box");
				const head = el("div", "row");
				/* 2026-12-02：音频节点分两种动作 —— "audio"=上传成品音频，"refAudio"=加参考音频（生成的输入） */
				const isRefAudio = mode === "refAudio";
				const isAudio = mode === "audio" || isRefAudio;
				head.append(el("div", "grow", (isRefAudio
					? "给「" + String(n.title || "音频节点") + "」加参考音频"
					: isAudio
						? "给「" + String(n.title || "音频节点") + "」放一段成品音频"
						: (mode === "out" ? "给「" + String(n.title || "图片节点") + "」放一张成品图" : "给「" + String(n.title || "图片节点") + "」加参考图"))));
				const bClose = el("div", "ff-btn", "关闭");
				bClose.addEventListener("click", () => wrap.remove());
				head.append(bClose);
				box.append(head);

				const area = el("div");
				area.style.display = "flex";
				area.style.flexDirection = "column";
				area.style.gap = "8px";
				box.append(area);

				const rowBtn = el("div", "row");
				/* 2026-12-02：音频只有"选本地音频"一条路（素材库的库存是图，参考视频对音频没意义） */
				const bLocal = el("div", "ff-btn", isAudio ? "选本地音频…" : "选本地图片…");
				const bLib = el("div", "ff-btn", "从素材库选…");
				const bVid = el("div", "ff-btn", "参考视频…");
				rowBtn.append(bLocal);
				if (!isAudio) rowBtn.append(bLib, bVid);
				box.append(rowBtn);

				wrap.append(box);
				wrap.addEventListener("click", (ev) => { if (ev.target === wrap) wrap.remove(); });
				document.body.append(wrap);

				/*
				 * mode（2026-11-13 用户：「两种情况都有，所以应该要两个按钮」）：
				 *   "ref" → 传进来当**参考图**（生图的输入，生图时随请求一起发给模型）
				 *   "out" → 传进来当**这个节点的成品图**（已经做好的那张，直接进预览框）
				 */
				const isOut = mode === "out";
				const addOne = async (src, fromRoot) => {
					/*
					 * 2026-12-02：参考音频不走「媒体文件清单」，直接写节点的 media.refAudios
					 * （生成时就是它进 content；一套数据只有一个源）。
					 * 成品图/成品音频 → setLatest；参考图 → add。
					 */
					if (isRefAudio) {
						const cur = Array.isArray(n.media && n.media.refAudios) ? n.media.refAudios.map(String) : [];
						const next = [...new Set([...cur, String(src)])].filter((p) => /\.(mp3|wav)$/i.test(p)).slice(0, 3);
						await post("/filmflow/media", { action: "set", root, key: n.key, fields: { refAudios: next } });
						return;
					}
					await post("/filmflow/media-node", { root, key: n.key, action: (isOut || isAudio) ? "setLatest" : "add", src, fromRoot: fromRoot || root, type: isAudio ? "audio" : "image" });
				};

				bLocal.addEventListener("click", () => {
					pickImageFiles((files) => {
						(async () => {
							for (const f of files) {
								const capMB = isAudio ? 20 : 12;
								if (f.size > capMB * 1024 * 1024) { showNote((isAudio ? "这段音频" : "这张图") + "太大（上限 " + capMB + "MB）：" + f.name); continue; }
								const dataUrl = await new Promise((res, rej) => {
									const fr = new FileReader();
									fr.onload = () => res(String(fr.result || ""));
									fr.onerror = () => rej(new Error("读图失败：" + f.name));
									fr.readAsDataURL(f);
								});
								const r = await post("/filmflow/refs", { root, action: "upload", name: f.name, dataUrl });
								if (r && r.path) await addOne(r.path, root);
							}
							wrap.remove();
							SIG.tree = "";
							await load();
						})().catch((e) => showNote(String((e && e.message) || e)));
					});
				}, isAudio ? "audio/*" : "image/*");

				bLib.addEventListener("click", () => {
					area.textContent = "读取素材库…";
					Promise.all([fetchGlobalImages(), fetchRoleImages()])
						.then(([imgs, roles]) => {
							area.textContent = "";
							const roleIds = new Set(roles.map((x) => String(x.root) + "|" + String(x.id)));
							const others = imgs.filter((x) => !roleIds.has(String(x.root) + "|" + String(x.id)));
							const mkGrid = (list) => {
								const grid = el("div", "ff-ref-pick-grid");
								for (const it of list) {
									const cell = el("div", "ff-ref-pick-item");
									const im = el("img");
									im.src = assetFileUrl(it);
									cell.append(im, el("div", "lab", it.role && it.role.name
										? "★ " + String(it.role.name)
										: String(it.film || "") + " " + String(it.nodeTitle || it.node || "")));
									cell.title = String(it.src);
									cell.addEventListener("click", () => {
										(async () => {
											await addOne(it.src, it.root || root);
											wrap.remove();
											SIG.tree = "";
											await load();
										})().catch((e) => showNote(String((e && e.message) || e)));
									});
									grid.append(cell);
								}
								return grid;
							};
							if (roles.length) {
								area.append(el("div", "row", "素材角色（" + roles.length + "）"));
								area.append(mkGrid(roles));
							}
							if (others.length) {
								area.append(el("div", "row", "全部素材（" + others.length + "）"));
								area.append(mkGrid(others));
							}
							if (!roles.length && !others.length) area.append(el("div", "row", "没有图片"));
						})
						.catch((e) => { area.textContent = "素材库打不开：" + String((e && e.message) || e); });
				});
			}

			/**
			 * 加素材：选本地图片 / 从素材库（全库 + 角色库）选 → 系统自动编号「素材N」。
			 * @param {object} n 表格节点
			 * @param {object} unit 生成单元（决定挂到哪些镜号）
			 * @param {object} [replace] 已有素材：换图（先撤旧图再加，编号不变）
			 */
			function askMaterial(n, unit, replace) {
				const root = n.root || (current() && current().root) || "";
				const shots = (unit && unit.covers) || [];
				const wrap = el("div", "ff-refs-panel");
				const box = el("div", "box");
				const head = el("div", "row");
				head.append(el("div", "grow", replace
					? ("换图：" + String(replace.label || "") + "（编号不变）")
					: ("添加素材 · 镜 " + shots.join("/"))));
				const bClose = el("div", "ff-btn", "关闭");
				bClose.addEventListener("click", () => wrap.remove());
				head.append(bClose);
				box.append(head);

				const area = el("div");
				area.style.display = "flex";
				area.style.flexDirection = "column";
				area.style.gap = "8px";
				box.append(area);

				const rowBtn = el("div", "row");
				const bLocal = el("div", "ff-btn", "选本地图片…");
				const bLib = el("div", "ff-btn", "从素材库选…");
				rowBtn.append(bLocal, bLib);
				box.append(rowBtn);

				wrap.append(box);
				wrap.addEventListener("click", (ev) => { if (ev.target === wrap) wrap.remove(); });
				document.body.append(wrap);

				bLocal.addEventListener("click", () => {
					pickImageFiles((files) => {
						(async () => {
							const made = [];
							for (const f of files) {
								if (f.size > 12 * 1024 * 1024) { showNote("太大 12MB：" + f.name); continue; }
								const dataUrl = await new Promise((res, rej) => {
									const fr = new FileReader();
									fr.onload = () => res(String(fr.result || ""));
									fr.onerror = () => rej(new Error("读图失败：" + f.name));
									fr.readAsDataURL(f);
								});
								const r = await post("/filmflow/refs", { root, action: "upload", name: f.name, dataUrl });
								if (r && r.path) made.push(r.path);
							}
							for (const p of made) {
								if (replace) await refPost(n, { action: "dropMaterial", id: replace.id, shots }).catch(() => null);
								await refPost(n, { action: "addMaterial", src: p, shots });
							}
							wrap.remove();
							showNote("已加素材：" + made.length + " 张", "ok");
							await refreshAfterRefs();
						})().catch((e) => showNote(String((e && e.message) || e)));
					});
				}, "image/*");

				bLib.addEventListener("click", () => {
					area.textContent = "读取素材库…";
					Promise.all([fetchGlobalImages(), fetchRoleImages()])
						.then(([imgs, roles]) => {
							area.textContent = "";
							const roleIds = new Set(roles.map((x) => String(x.root) + "|" + String(x.id)));
							const others = imgs.filter((x) => !roleIds.has(String(x.root) + "|" + String(x.id)));
							const mkGrid = (list) => {
								const grid = el("div", "ff-ref-pick-grid");
								for (const it of list) {
									const cell = el("div", "ff-ref-pick-item");
									const im = el("img");
									im.src = assetFileUrl(it);
									cell.append(im, el("div", "lab", it.role && it.role.name
										? "★ " + String(it.role.name)
										: String(it.film || "") + " " + String(it.nodeTitle || it.node || "")));
									cell.title = String(it.src);
									cell.addEventListener("click", () => {
										(async () => {
											if (replace) await refPost(n, { action: "dropMaterial", id: replace.id, shots }).catch(() => null);
											await refPost(n, { action: "addMaterial", src: it.src, fromRoot: it.root || root, shots });
											wrap.remove();
											await refreshAfterRefs();
										})().catch((e) => showNote(String((e && e.message) || e)));
									});
									grid.append(cell);
								}
								return grid;
							};
							if (roles.length) {
								area.append(el("div", "row", "素材角色（" + roles.length + "）"));
								area.append(mkGrid(roles));
							}
							if (others.length) {
								area.append(el("div", "row", "全部素材（" + others.length + "）"));
								area.append(mkGrid(others));
							}
							if (!roles.length && !others.length) area.append(el("div", "row", "没有图片"));
						})
						.catch((e) => { area.textContent = "素材库打不开：" + String((e && e.message) || e); });
				});
			}

			/** 素材库：全片元素一览（绑/解绑/不用/新建/自动匹配） */
			function openRefsPanel(n) {
				const root = n.root || (current() && current().root) || "";
				fetch("/filmflow/refs?root=" + encodeURIComponent(root), { headers: { accept: "application/json" } })
					.then((r) => r.json())
					.then((j) => {
						const wrap = el("div", "ff-refs-panel");
						const box = el("div", "box");
						const head = el("div", "row");
						head.append(el("div", "grow", "素材库 · 元素（" + (j.elements || []).length + "）"));
						const bAuto = el("div", "ff-btn", "自动匹配同名图");
						bAuto.addEventListener("click", () => { refPost(n, { action: "autobind" }).then(() => { wrap.remove(); openRefsPanel(n); }).catch((e) => showNote(String((e && e.message) || e))); });
						/* 没有「＋ 新元素」：元素只由 agent 提，用户加的是素材（表格里的 ＋） */
						const bClose = el("div", "ff-btn", "关闭");
						bClose.addEventListener("click", () => wrap.remove());
						head.append(bAuto, bClose);
						box.append(head);
						for (const elx of (j.elements || [])) {
							const row = el("div", "row");
							const imgs = elx.images || [];
							if (imgs.length) {
								const im = el("img");
								im.src = "/filmflow/refs/file?root=" + encodeURIComponent(root) + "&p=" + encodeURIComponent(imgs[0]);
								row.append(im);
							}
							row.append(el("div", "grow", String(elx.name || "") + "　"
								+ (imgs.length ? imgs.length + " 张" : "未绑") + "　· " + (elx.units || []).length + " 个单元"));
							const bBind = el("div", "ff-btn", imgs.length ? "换图" : "绑图");
							bBind.addEventListener("click", () => pickImageFiles((files) => {
								uploadRefs(n, elx.id, files).then(() => { wrap.remove(); openRefsPanel(n); }).catch((e) => showNote(String((e && e.message) || e)));
							}));
							const bSkip = el("div", "ff-btn", elx.state === "skip" ? "恢复参考" : "不用参考");
							bSkip.addEventListener("click", () => {
								refPost(n, { action: "skip", id: elx.id, skip: elx.state !== "skip" })
									.then(() => { wrap.remove(); openRefsPanel(n); })
									.catch((e) => showNote(String((e && e.message) || e)));
							});
							row.append(bBind, bSkip);
							box.append(row);
						}
						wrap.append(box);
						wrap.addEventListener("click", (ev) => { if (ev.target === wrap) wrap.remove(); });
						document.body.append(wrap);
					})
					.catch((e) => showNote("素材库打不开：" + String((e && e.message) || e)));
			}

			/**
			 * 提示词列的内容：平时一行摘要（前 18 字），点开是整段编辑框。
			 * 标题里标出来源（程序拼的草稿 / agent 写的 / 我改过的），让人知道要不要审。
			 */
			function promptCell(n, promptInfo) {
				const box = el("div", "ff-pcell");
				const srcTxt = ({ program: "草稿", agent: "agent", human: "我改的" })[String((promptInfo && promptInfo.source) || "")] || "未写";
				const sum = el("div", "ff-pcell-sum", "");
				const paint = () => {
					const v = String((promptInfo && promptInfo.value) || "").replace(/\s+/g, " ").trim();
					sum.textContent = v ? (v.slice(0, 18) + (v.length > 18 ? "…" : "")) : "（还没写）";
					sum.title = "提示词 · " + srcTxt + (v ? "\n\n" + v : "");
				};
				paint();
				const pop = el("div", "ff-pcell-pop");
				pop.style.display = "none";
				let built = false;
				let labEl = null;
				const build = () => {
					pop.innerHTML = "";
					const ta = el("textarea", "ff-pcell-ta");
					ta.value = String((promptInfo && promptInfo.value) || "");
					ta.rows = 8;
					/* Esc 关掉弹层（不然只能再点一次那格） */
					ta.addEventListener("keydown", (ev) => {
						if (ev.key === "Escape") { ev.stopPropagation(); closePop(); }
					});
					const bar = el("div", "ff-pcell-bar");
					const hint = el("div", "ff-pcell-hint", "点 ▶ 发出去的就是这段");
					const bSave = el("div", "ff-btn p", "保存提示词");
					bSave.addEventListener("click", async (ev) => {
						ev.stopPropagation();
						try {
							const res = await (promptInfo && promptInfo.save ? promptInfo.save(ta.value) : Promise.resolve());
							promptInfo.value = ta.value;
							/*
							 * 来源由宿主回执决定：和程序稿一字不差 ⇒ 还是「草稿」（会跟着表格重算），
							 * 只有真的改过才算「我改的」（不然看一眼点保存就把程序稿冻死了）。
							 */
							promptInfo.source = String((res && res.source) || "human");
							paint();
							showNote(res && res.sameAsProgram ? "已存为草稿" : "提示词已保存", "ok");
							if (labEl) labEl.textContent = "提示词 · " + ({ program: "草稿", agent: "agent", human: "我改的" }[promptInfo.source] || "未写");
							closePop();
						} catch (e) { showNote("保存失败：" + String((e && e.message) || e)); }
					});
					bar.append(hint, bSave);
					labEl = el("div", "ff-pcell-lab", "提示词 · " + srcTxt);
					pop.append(labEl, ta, bar);
				};
				/*
				 * 弹层怎么关（用户 2026-11-04 报「保存了框也不消失」）：
				 * 点外面关、按 Esc 关、保存成功也关 —— 只靠"再点一次那格"是不够的。
				 */
				let docClose = null;
				let foldRestore = null;
				const closePop = () => {
					pop.style.display = "none";
					if (docClose) { document.removeEventListener("click", docClose, true); docClose = null; }
					/* 把折叠框照原样收回去（高度是 px 字符串，原样存原样还） */
					if (foldRestore) {
						foldRestore.clip.style.maxHeight = foldRestore.max;
						foldRestore.clip.style.overflowY = foldRestore.oy;
						foldRestore.clip.scrollTop = foldRestore.scroll;
						foldRestore = null;
					}
				};
				/*
				 * 弹层放哪儿、怎么收（2026-11-04 用户报「保存了框也不消失」「有时候收不到十行」一起修的）：
				 * ① 折叠时那层是滚动框（实测高 278），弹层 231 高 ⇒ 靠下的行必然被裁掉半截，
				 *    所以打开时把折叠框临时全展开，关掉照原样收回去（连滚动位置一起还）。
				 * ② 展开后还有第二个裁剪者（节点正文），下面放不下就翻到这一格上面。
				 * ③ 判定只比 rect；要写高度就用布局像素 —— 画布有 scale，rect 量到的是缩放后的值。
				 */
				const nearestClipper = (node) => {
					for (let e = node.parentElement; e; e = e.parentElement) {
						const st = getComputedStyle(e);
						if (st.overflowY !== "visible" || st.overflowX !== "visible") return e;
					}
					return null;
				};
				const placePop = () => {
					pop.style.top = "";
					pop.style.bottom = "";
					pop.style.maxHeight = "";
					pop.style.overflowY = "";
					const c2 = nearestClipper(pop);
					if (!c2) return;
					const cr = c2.getBoundingClientRect();
					const sr = sum.getBoundingClientRect();
					const pr = pop.getBoundingClientRect();
					if (cr.bottom - sr.bottom >= pr.height + 8) return;
					pop.style.top = "auto";
					pop.style.bottom = "calc(100% + 4px)";
					if (pop.getBoundingClientRect().top >= cr.top + 2) return;
					/* 上下都放不下：留出可视高度，自己在里面滚 */
					pop.style.top = "";
					pop.style.bottom = "";
					pop.style.maxHeight = Math.max(140, Math.round(c2.clientHeight * 0.9)) + "px";
					pop.style.overflowY = "auto";
				};
				const openPop = () => {
					if (!built) { built = true; build(); }
					pop.style.display = "";
					const clip = pop.closest ? pop.closest(".tbl-fold") : null;
					if (clip && String(clip.className).indexOf("tbl-open") < 0) {
						foldRestore = { clip: clip, max: clip.style.maxHeight, oy: clip.style.overflowY, scroll: clip.scrollTop };
						clip.style.maxHeight = "none";
						clip.style.overflowY = "visible";
					}
					placePop();
					if (!docClose) {
						docClose = (ev) => { if (!box.contains(ev.target)) closePop(); };
						/* 下一拍再挂，否则这一下点击自己就把框关了 */
						setTimeout(() => { if (docClose) document.addEventListener("click", docClose, true); }, 0);
					}
				};
				sum.addEventListener("click", (ev) => {
					ev.stopPropagation();
					if (pop.style.display === "none") openPop(); else closePop();
				});
				pop.addEventListener("click", (ev) => ev.stopPropagation());
				box.append(sum, pop);
				return box;
			}
			/** 点了行内「生成」：先定提示词，再交给宿主起任务。 */
			async function genRow(n, no, row, g, running, btn) {
				const p = current();
				if (!p) return;
				if (running) {
					try {
						await post("/filmflow/gen", { action: "cancel", root: p.root, no });
						showNote("已取消这一行", "ok");
					} catch (e) { showNote("取消失败：" + String((e && e.message) || e)); }
					SIG.tree = "";
					await load();
					return;
				}
				/* 提示词：已存的优先（用户可能在行详情里改过），没有再按行内容汇总 */
				const prompt = String((g && g.prompt) || "").trim() || promptOfRow(row);
				if (!prompt) { showNote("没有内容"); return; }
				btn.textContent = "提交中…";
				try {
					const r = await post("/filmflow/gen", { root: p.root, action: "gen", no, prompt, type: "video" });
					if (r && r.ok === false) { showNote("没生成：" + r.error); btn.textContent = "生成"; return; }
					showNote("已提交：镜" + no, "ok");
				} catch (e) {
					showNote("没生成：" + String((e && e.message) || e));
					btn.textContent = "生成";
		return;
	}
				SIG.tree = "";
				await load();
			}

			function renderTableInto(bd, n) {
				const doc = n.doc || {};
				const cols = (Array.isArray(doc.columns) && doc.columns.length ? doc.columns : (n.shape && n.shape.columns) || []);
				const wrap = el("div", "ff-tbl-wrap");
				const table = el("table", "ff-tbl");
				const thead = el("thead");
				const trh = el("tr");
				/* 生成单元标号（虚拟列，不写进 md）—— 用户 2026-11-15 要求放在镜号前面 */
				trh.append(el("th", "ff-tbl-unit", "单元"));
				for (const c of cols) trh.append(el("th", undefined, String((c && (c.label || c.key)) || "")));
				const editable = !!(n.src && n.fileText);
				const genRows = n.genRows && typeof n.genRows === "object" ? n.genRows : null;
				if (genRows) {
					trh.append(
						el("th", "ff-tbl-prefs", "素材"),
						el("th", "ff-tbl-p1", "清晰度"),
						el("th", "ff-tbl-p2", "模型"),
						el("th", "ff-tbl-p3", "比例"),
						el("th", "ff-tbl-p4", "提示词"),
						el("th", "ff-tbl-actsth", ""),
					);
				} else if (editable) {
					trh.append(el("th", "ff-tbl-op", ""));
				}
				if (genRows) trh.append(el("th", "ff-tbl-thumb", "预览"));
				/* 行内生成 + 预览（2026-11-03：生成不再是一个独立节点）—— 两格都是**虚拟列**，不写进 md */

				thead.append(trh);
				if (trh.querySelector(".ff-tbl-prefs")) {
					const th0 = trh.querySelector(".ff-tbl-prefs");
					th0.style.cursor = "pointer";
					th0.title = "素材库";
					th0.addEventListener("click", (ev) => { ev.stopPropagation(); openRefsPanel(n); });
				}
				table.append(thead);
				const tbody = el("tbody");
				for (const g of doc.groups || []) {
					const p = (g.path || []).filter(Boolean);
					/* 组标题 == 节点标题时不用重复画一行（文件里 `# 分镜脚本` 会被当成组） */
					const dupTitle = p.length && String(p[p.length - 1]).trim() === String(n.title || "").trim();
					if (p.length && !dupTitle) {
						const tr = el("tr", "ff-tbl-grp");
						const td = el("td");
						td.colSpan = Math.max(1, cols.length) + 1 + (editable ? 1 : 0) + (genRows ? 3 : 0); /* +1 = 单元标号列 */
						td.textContent = String(p[p.length - 1]);
						tr.append(td);
						tbody.append(tr);
					}
					/* ★ 生成单元（2026-11-03）：几行脚本格 → **一格视频**（rowspan 竖跨这几行）。*/
					const rowByNo = new Map();
					for (const gg of doc.groups || []) for (const rr of gg.rows || []) rowByNo.set(String(rr && rr.no), rr);
					const unitMap = new Map((Array.isArray(n.units) ? n.units : []).map((u) => [String(u.id), u]));
					const drawnUnits = new Set();
				const drawnUnitCol = new Set(); /* 单元标号列画过哪些（和 drawnUnits 分开，别互相干扰） */
					const drawnParams = new Set();
					const spanCells = new Map(); // unitId → [生成格, 预览格]，详情展开时要跟着加 rowSpan
					for (const row of g.rows || []) {
						const tr = el("tr", "ff-tbl-row");
						/* 单元标号格（并组时只有组首那行有，竖跨整组）—— 2026-11-15 */
						const noURow = String((row && row.no) != null ? row.no : "").trim();
						const gsURow = genRows ? (genRows[noURow] || null) : null;
						const uidRow = String((gsURow && gsURow.unit) || "");
						const uRow = uidRow ? (unitMap.get(uidRow) || null) : null;
						let unitCell = null;
						if (uRow) {
							if (!drawnUnitCol.has(String(uRow.id))) {
								drawnUnitCol.add(String(uRow.id));
								unitCell = el("td", "ff-tbl-unit ff-tbl-span");
								unitCell.rowSpan = Math.max(1, (uRow.covers || []).length);
								const badge = el("span", "ff-unit-id", String(uRow.id));
								badge.title = "生成单元 " + String(uRow.id) + "：" + (uRow.covers || []).length + " 个镜头一次生成";
								unitCell.append(badge);
								tr.append(unitCell);
							}
						} else {
							tr.append(el("td", "ff-tbl-unit", ""));
						}
						for (const c of cols) {
							const td = el("td", undefined, String((row && row[c.key]) ?? ""));
							bindCellEdit(td, n, cols, row, c.key);
							tr.append(td);
						}
						const noU = String((row && row.no) != null ? row.no : "").trim();
						const gsU = genRows ? (genRows[noU] || null) : null;
						const uidAll = String((gsU && gsU.unit) || "");
						/* 只有覆盖 ≥2 镜的单元才竖跨；一镜一单元保持一行一格 */
						/*
						 * 单元一律认（含"一镜一组"）—— 参数 / 提示词 / 生成 / 预览全都挂在单元上；
						 * 只有覆盖 ≥2 镜时才需要竖跨（下面用 spanN0 控制）。
						 * 2026-11-04 修的坑：原来这里把一镜一组的单元直接 return null，
						 * 于是那些行读的是**行级**参数、改也改行级，而生成用的是**单元级** ⇒
						 * agent 把清晰度改成 720p，单镜那些行永远显示旧值、点了也没用。
						 */
						const uU = uidAll ? (unitMap.get(uidAll) || null) : null;
						/* 连接线锚点：这一行属于哪个生成单元（D39，客户端按它算线的终点 y） */
						if (uU) tr.dataset.unit = String(uU.id);
						const spanN0 = uU ? Math.max(1, (uU.covers || []).length) : 1;
						const spanList = []; /* 本行的竖跨格（参数/生成/预览），详情展开时要一起加 rowSpan */
						/* 行尾操作格：▶ 生成（并组时只有组首那一行有） + ✕ 删行 */
						if (genRows || editable) {
							/** 这一行是不是"组首"（没有并组时，自己也算自己那组的首） */
							const isUnitHead = !uU || !drawnUnits.has(String(uU.id));
				/*
				 * 生成参数四列（2026-11-04 用户要求：清晰度 / 模型 / 比例 / 提示词 **各占一列**）。
				 * 并组时这四列 + ▶ + 预览 全部竖跨整组，组内其余行不再重复占格。
				 */
				if (genRows && (!uU || !drawnParams.has(String(uU.id)))) {
					if (uU) drawnParams.add(String(uU.id));
					const spanN = spanN0;
					const P = (uU ? uU.params : (gsU && gsU.params)) || {};
					const tgt = uU ? { id: uU.id } : { no: noU };
					const saveP = (k, v) => {
						P[k] = v;
						post("/filmflow/gen", { root: n.root || (current() && current().root) || "", action: "setParams", ...tgt, params: P })
							.catch((e) => showNote("参数没存上：" + String((e && e.message) || e)));
					};
					const promptInfo = uU
						? {
							unit: true,
							source: String(uU.promptSource || ""),
							value: String(uU.prompt || "") || composeUnitText(uU.covers || [], rowByNo),
							save: (txt) => post("/filmflow/gen", { root: n.root || (current() && current().root) || "", action: "setUnitPrompt", id: uU.id, prompt: txt }),
						}
						: {
							unit: false,
							source: String((gsU && gsU.promptSource) || ""),
							value: String((gsU && gsU.prompt) || "") || promptOfRow(row),
							save: (txt) => post("/filmflow/gen", { root: n.root || (current() && current().root) || "", action: "setPrompt", no: noU, prompt: txt }),
						};

					/* 选项写死在前端：模型/清晰度/比例都是固定枚举，没必要异步拉一次（异步会导致下拉先空后填，踩过） */
					const MODEL_LIST = [
						{ v: "doubao-seedance-2-5-260628", t: "2.5", res: ["480p", "720p", "1080p"], ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
						{ v: "doubao-seedance-2-0-260128", t: "2.0", res: ["480p", "720p", "1080p", "4k"], ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
						{ v: "doubao-seedance-2-0-fast-260128", t: "2.0 fast", res: ["480p", "720p", "1080p"], ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
						{ v: "doubao-seedance-2-0-mini-260615", t: "2.0 mini", res: ["480p", "720p", "1080p"], ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
					];
					const modelOf = () => MODEL_LIST.find((m) => m.v === (P.model || MODEL_LIST[0].v)) || MODEL_LIST[0];
					const mkSel = (cls, key, fallback) => {
						const td = el("td", "ff-tbl-pcell " + cls);
						td.rowSpan = spanN;
						const sel = el("select", "ff-tbl-psel");
						sel.addEventListener("click", (ev) => ev.stopPropagation());
						const list = key === "model"
							? MODEL_LIST.map((m) => ({ v: m.v, t: m.t }))
							: (key === "resolution" ? modelOf().res : modelOf().ratios).map((v) => ({ v: String(v), t: String(v) }));
						const cur = String(P[key] || "");
						for (const it of list) {
							const o = el("option", undefined, it.t);
							o.value = it.v;
							if (it.v === cur) o.selected = true;
							sel.append(o);
						}
						/*
						 * 参数是稀疏存的（可能只记了清晰度），没记的那几项要显示**宿主真正会用的默认值**：
						 * 模型回落 2.5、清晰度 720p、比例 16:9（host/media/ark.js: ratio 缺省 16:9；
						 * 清晰度缺省不传 = 720p，见 /filmflow/videoopts 的 default）。
						 * 2026-11-04：原来直接选列表第一项 ⇒ 比例显示成 21:9、清晰度显示 480p，人在画布上看到的和实际发出去的不是一回事。
						 */
						if (!cur) {
							const fallback = { model: MODEL_LIST[0].v, resolution: "720p", ratio: "16:9" }[key];
							if (fallback && list.some((x) => String(x.v) === fallback)) sel.value = fallback;
							else if (list.length) sel.value = list[0].v;
						}
						sel.addEventListener("change", () => saveP(key, sel.value));
						td.append(sel);
						return td;
					};

					const tdRefs = refsCell(n, uU, spanN);

					const tdRes = mkSel("ff-tbl-p1", "resolution", "720p");
					const tdMode = mkSel("ff-tbl-p2", "model", "2.5");
					const tdRatio = mkSel("ff-tbl-p3", "ratio", "16:9");
					const tdPrompt = el("td", "ff-tbl-pcell ff-tbl-p4");
					tdPrompt.rowSpan = spanN;
					tdPrompt.append(promptCell(n, promptInfo));
					tr.append(tdRefs, tdRes, tdMode, tdRatio, tdPrompt);
					if (uU && spanN > 1) spanList.push(tdRefs, tdRes, tdMode, tdRatio, tdPrompt);
				}
							const tdAct = el("td", "ff-tbl-acts");
				if (spanN0 > 1) tdAct.rowSpan = spanN0;
							if (genRows && isUnitHead) {
								if (uU) {
									drawnUnits.add(String(uU.id));
									const ust = String(uU.status || "idle");
									const urun = ust === "running" || ust === "queued";
									const ubtn = el("div", "ff-tbl-go" + (urun ? " run" : uU.asset ? " done" : ""), urun ? "◌" : (uU.asset ? "↻" : "▶"));
									ubtn.title = uU.error ? ("上次失败：" + uU.error) : ("这一格管 " + (uU.covers || []).length + " 个镜（镜" + (uU.covers || []).join("/") + "），一次生成一条 " + (uU.durationSec || "?") + " 秒");
									ubtn.addEventListener("click", (ev) => { ev.stopPropagation(); void genUnit(n, uU, urun, ubtn); });
									tdAct.append(ubtn);
								} else {
									const st = String((gsU && gsU.status) || "idle");
									const running = st === "running" || st === "queued";
									const btn = el("div", "ff-tbl-go" + (running ? " run" : gsU && gsU.asset ? " done" : ""), running ? "◌" : (gsU && gsU.asset ? "↻" : "▶"));
									btn.title = gsU && gsU.error ? ("上次失败：" + gsU.error) : "点一下生成这一镜";
									btn.addEventListener("click", (ev) => { ev.stopPropagation(); void genRow(n, noU, row, gsU, running, btn); });
									tdAct.append(btn);
								}
							}
							if (genRows && isUnitHead) { tr.append(tdAct); if (uU && spanN0 > 1) spanList.push(tdAct); }
						}
						/* 预览列：并组时只有组首那行有，竖跨组内所有行 */
						if (genRows) {
							if (uU) {
								if (!spanCells.has(String(uU.id))) {
									const td2 = el("td", "ff-tbl-thumb-cell ff-tbl-span");
									if (spanN0 > 1) td2.rowSpan = spanN0;
									const list = (Array.isArray(uU.assets) && uU.assets.length)
										? uU.assets.slice().reverse()          /* 服务端新→旧；反过来渲染 = 新素材在右边 */
										: (uU.asset && uU.asset.src ? [uU.asset] : []);
									const rootNow = n.root || (current() && current().root) || "";
									const box2 = el("div", "ff-tbl-thumbs");
									for (const ua of list) {
										if (!ua || !ua.src) continue;
										const uurl = "/filmflow/assets?action=file&root=" + encodeURIComponent(rootNow) + "&p=" + encodeURIComponent(ua.src);
										if (String(ua.type) === "image") {
											const im = el("img", "ff-tbl-thumb-img");
											im.src = uurl;
											im.title = "点开看大图";
											im.addEventListener("click", (ev) => { ev.stopPropagation(); openViewer({ root: rootNow, item: ua }); });
											box2.append(im);
										} else if (String(ua.type) === "video") {
											/* 视频：直接渲染首帧（用户：「预览里无法预览，胶囊也太小」） */
											const vd = el("video", "ff-tbl-thumb-vid");
											vd.src = uurl;
											vd.muted = true;
											vd.playsInline = true;
											vd.preload = "metadata";
											vd.title = "点开播放";
											vd.addEventListener("click", (ev) => { ev.stopPropagation(); openViewer({ root: rootNow, item: ua }); });
											box2.append(vd);
										} else {
											const tag = el("div", "ff-tbl-thumb-tag", String(ua.type) === "audio" ? "♪" : "▸");
											tag.title = "点开播放";
											tag.addEventListener("click", (ev) => { ev.stopPropagation(); openViewer({ root: rootNow, item: ua }); });
											box2.append(tag);
										}
									}
									if (box2.children.length) td2.append(box2);
									/*
									 * 2026-12-02：视频编辑 / 延长 —— 对**最新一条成片**动手。
									 * 编辑：保持其余不变，只改用户写的那一处（时长/画幅锁死跟随原片）。
									 * 延长：接着往后生成（可设 4–30s）。
									 * 产物按普通素材规则落回这一格，排在最右。
									 */
									const latestA = (Array.isArray(uU.assets) && uU.assets[0]) || uU.asset;
									if (latestA && latestA.id && String(latestA.type) === "video") {
										const doOp = async (kind) => {
											const isExtend = kind === "extendAsset";
											const text = window.prompt(isExtend ? "续写什么" : "改什么", "");
											if (!text) return;
											try {
												const r = await post("/filmflow/gen", {
													root: n.root || (current() && current().root) || "",
													action: kind,
													id: String(uU.id || ""),
													assetId: String(latestA.id),
													text,
													durationSec: isExtend ? 5 : -1,
												});
												if (!r || !r.ok) throw new Error((r && r.error) || "提交失败");
												showNote((isExtend ? "已提交延长" : "已提交编辑") + "", "ok");
												setTimeout(() => { SIG.tree = ""; void load(); }, 1200);
											} catch (e) { showNote(String((e && e.message) || e)); }
										};
										const bc = el("div", "ff-btn ff-asset-op", "编");
										bc.title = "编辑";
										bc.addEventListener("click", (ev) => { ev.stopPropagation(); void doOp("editAsset"); });
										const be = el("div", "ff-btn ff-asset-op", "延");
										be.title = "延长";
										be.addEventListener("click", (ev) => { ev.stopPropagation(); void doOp("extendAsset"); });
										const bar = el("div", "ff-asset-ops");
										bar.append(bc, be);
										td2.append(bar);
									}
									tr.append(td2);
									if (spanN0 > 1) {
										spanList.push(td2);
										spanCells.set(String(uU.id), (unitCell ? [unitCell] : []).concat(spanList));
									}
								}
							} else {
								const td2 = el("td", "ff-tbl-thumb-cell");
								const a = gsU && gsU.asset;
								if (a && a.src) {
									const url = "/filmflow/assets?action=file&root=" + encodeURIComponent(n.root || (current() && current().root) || "") + "&p=" + encodeURIComponent(a.src);
									if (String(a.type) === "image") {
										const im = el("img", "ff-tbl-thumb-img");
										im.src = url;
										im.title = "点开看大图";
										im.addEventListener("click", (ev) => { ev.stopPropagation(); openViewer({ root: n.root, item: a }); });
										td2.append(im);
									} else if (String(a.type) === "video") {
										const vd = el("video", "ff-tbl-thumb-vid");
										vd.src = url;
										vd.muted = true;
										vd.playsInline = true;
										vd.preload = "metadata";
										vd.title = "点开播放";
										vd.addEventListener("click", (ev) => { ev.stopPropagation(); openViewer({ root: n.root, item: a }); });
										td2.append(vd);
									} else {
										const tag = el("div", "ff-tbl-thumb-tag", String(a.type) === "audio" ? "♪" : "▸");
										tag.title = "点开播放";
										tag.addEventListener("click", (ev) => { ev.stopPropagation(); openViewer({ root: n.root, item: a }); });
										td2.append(tag);
									}
								}
								tr.append(td2);
							}
						}
					/*
					 * 行详情（点镜号展开）：显示/编辑这一行汇总出来的提示词。
					 * 用户问「最后汇总出来的提示词需不需要显示出来」—— 要：生成结果不对时，
					 * 先要能看见到底发过去的是什么，再能就地改一句。所以提示词不占表头，折叠在行下面。
					 */
					if (genRows) {
						const no = String((row && row.no) != null ? row.no : "").trim();
						const g2 = genRows[no] || null;
						const uidRow = String((g2 && g2.unit) || "");
						const uRow = uidRow ? unitMap.get(uidRow) : null;
						const mergedRow = !!(uRow && (uRow.covers || []).length >= 2);
						const isUnitRow = !!uRow; /* 有单元就按单元走（含一镜一组） */
						const detail = el("tr", "ff-tbl-detail");
						detail.style.display = "none";
						const dtd = el("td");
						dtd.colSpan = Math.max(1, cols.length) + ((editable || genRows) ? 1 : 0) + (genRows ? 2 : 0);
						const box = el("div", "ff-tbl-detail-box");
						const labTxt = mergedRow
							? "最终提示词"
							: (isUnitRow
								? "最终提示词"
								: "提示词");
						const lab = el("div", "ff-tbl-detail-lab", labTxt);
						const ta = el("textarea", "ff-tbl-detail-ta");
						ta.value = isUnitRow ? (String(uRow.prompt || "") || composeUnitText(uRow.covers || [], rowByNo)) : String((g2 && g2.prompt) || promptOfRow(row) || "");
						ta.readOnly = mergedRow; /* 并组的行：提示词是整组共用的，别在这里单改 */
						ta.rows = 4;
						ta.addEventListener("click", (ev) => ev.stopPropagation());
						const bar = el("div", "ff-tbl-detail-bar");
						const bSave = el("div", "ff-btn", "保存提示词");
						bSave.addEventListener("click", async (ev) => {
							ev.stopPropagation();
							try {
								await post("/filmflow/gen", isUnitRow
									? { root: n.root || (current() && current().root) || "", action: "setUnitPrompt", id: uidRow, prompt: ta.value }
									: { root: n.root || (current() && current().root) || "", action: "setPrompt", no, prompt: ta.value });
								showNote("提示词已保存", "ok");
							} catch (e) { showNote("保存失败：" + String((e && e.message) || e)); }
						});
						/*
						 * 这里**不再放「用这段生成」**（2026-11-04）。
						 * 用户点「保存提示词」，紧挨着的生成按钮被误触，直接花了一次钱。
						 * 生成只留表格里那个 ▶：一个入口，一个动作。
						 */
						/* 「删除这一行」放在这里（表格之外的最后一项），表格里不再有 ✕ 那一列 */
						const bDel = el("div", "ff-btn", "删除这一行");
						bDel.title = "删行";
						bDel.addEventListener("click", (ev) => {
							ev.stopPropagation();
							if (!editable) return;
							if (!confirm("删掉这一行？")) return;
							const cells = [...tr.children].map((x) => x.textContent).slice(0, cols.length);
							void tableDelRow(n, cells);
						});
						const bClose = el("div", "ff-btn", "收起");
						bClose.addEventListener("click", (ev) => { ev.stopPropagation(); detail.style.display = "none"; });
						if (mergedRow) bSave.style.display = "none";
						bar.append(bSave, bDel, bClose);
						box.append(lab, ta, bar);
						dtd.append(box);
						detail.append(dtd);
						tbody.append(detail);
						/* 点镜号那一格展开/收起 */
						const noCell = tr.children[0];
						if (noCell) {
								noCell.classList.add("ff-tbl-no");
								noCell.title = "提示词";
								noCell.addEventListener("click", (ev) => {
										ev.stopPropagation();
										const opening = detail.style.display === "none";
										detail.style.display = opening ? "" : "none";
										/* 详情行插在组里：竖跨格的 rowSpan 要跟着加/减，否则整张表从这一行起错位 */
										if (uU && spanCells.has(String(uU.id))) {
											for (const cell of spanCells.get(String(uU.id))) {
												cell.rowSpan = Math.max(1, (cell.rowSpan || 1) + (opening ? 1 : -1));
											}
										}
								});
						}
					}
						tbody.append(tr);
					}
				}
				table.append(tbody);
				wrap.append(table);
				if (editable) {
					const foot = el("div", "ff-tbl-add");
					const addBtn = el("div", "ff-btn", "＋ 加一行");
					addBtn.title = "加一行";
					addBtn.addEventListener("click", (ev) => {
						ev.stopPropagation();
						void tableAddRow(n, cols);
					});
					foot.append(addBtn);
					wrap.append(foot);
				}
				bd.append(wrap);
				/*
				 * 文件里没有表格时（宿主把表形态兜成空表骨架），把已有的非表格文字一起显示出来，
				 * 不然创建节点时随手写的字会看不见（2026-11-03）。
				 */
				if (n.leftover) {
					const lo = el("div", "ff-tbl-leftover", "没有表格\n" + String(n.leftover));
					lo.style.whiteSpace = "pre-wrap";
					wrap.append(lo);
				}

				/*
				 * 2026-11-06 用户：「把表格收起功能去掉」
				 * ⇒ 不再折成 10 行、不再有展开/收起的手势；表格永远整张显示（节点自己长高）。
				 */
				bd.style.maxHeight = "none";
				bd.style.overflow = "visible";
			}

			function nodeEl(n) {
				const d = el("div", "ff-node " + (n.kind || ""));
				/* 依赖线要用：记下 key 和它读谁（2026-11-10） */
				if (n.key) d.dataset.ffkey = String(n.key);
				if (n.template) d.dataset.fftpl = String(n.template);
				if (Array.isArray(n.dependsOn) && n.dependsOn.length) d.dataset.ffdeps = JSON.stringify(n.dependsOn.map(String));
				if (n.stale === "stale") d.className += " warn";

				// —— 标题行：编号 + 标题（双击可改） ——
				const hd = el("div", "ff-node-hd");
				const noEl = el("span", "ff-node-no", n.no ? String(n.no) : "");
				const tEl = el("span", "ff-node-t", String(n.title || ""));
				hd.append(noEl, tEl);
				if (n.stale === "stale") hd.append(el("span", "ff-sub", "⚠"));
				else if (n.stale === "unknown") hd.append(el("span", "ff-sub", "·"));
				if (!LOCKED) tEl.addEventListener("dblclick", (ev) => {
					ev.stopPropagation();
					startRename(n, tEl);
				});
				/*
				 * 人名节点（以及标题还空着的节点）：**单击**就进改名，不用双击。
				 * 2026-11-03 用户：「有点难用，要左键单击更改/填写」——
				 * 空白人名框只有一个虚线框，点它一下就应该是「填名字」，不是等双击。
				 */
				const nameEditable = !LOCKED && !n.pseudo
					&& (isFrameNode(n) || !String(n.title || "").trim());
				if (nameEditable) {
					/* 整块都能点：数字、标题、空白处都算「填名字」 */
					d.style.cursor = "text";
					d.addEventListener("click", (ev) => {
						if (ev.target && ev.target.closest && ev.target.closest(".ff-node-ops")) return;
						ev.stopPropagation();
						startRename(n, tEl);
					});
					tEl.style.cursor = "text";
					tEl.title = "点一下填名字";
					tEl.addEventListener("click", (ev) => {
						ev.stopPropagation();
						startRename(n, tEl);
					});
				}

				/*
				 * —— 正文 ——
				 *
				 * 真节点：正文 = 自己的文件内容；**如果这个文件里的内容已经被拆成下游伪节点，
				 *         标题下面就不再重复显示**（用户：内容不要显示在节点标题下面）。
				 * 伪节点：正文 = 它那一段（也就是文件里对应小节的内容），点一下原地改。
				 */
				const bd = el("div", "ff-node-bd");
				/* 「人物」这类下游节点：条目**只列名字**（用户 2026-10-22），不显示描述 */
				if (n.pseudo && n.onlyTitle) {
					/* 名字节点：只显示名字（无描述、无 ＋/✕），但仍然是伪节点 */
					d.className += " pseudo name-only";
					d.title = "只读";
					d.append(hd);
					return d;
				}
				const hasSections = !n.pseudo && String(n.kind || "") !== "aggregate" && Array.isArray(n.content) && n.content.length > 0;
				/*
				 * ⚠ 正文开头那行常常就是**节点标题自己**（文件里 `## 周衍` 之后切出来的段落
				 * 是从标题那行开始的）—— 标题已经显示在上一行了，正文再写一遍就是重复。
				 * 实测（测试2/设定/人物.md）：title=[周衍] text=[周衍\n记忆校验所的高级校准师…] ✗
				 */
				let rawText = n.pseudo ? String(n.text || "") : String(n.fileText || n.text || "");
				{
					const title = String(n.title || "").trim();
					const lines = rawText.split(/\r?\n/);
					while (lines.length) {
						const first = lines[0].trim().replace(/^#{1,6}\s*/, "").trim();
						if (!first) { lines.shift(); continue; }
						if (title && (first === title)) { lines.shift(); continue; }
						break;
					}
					rawText = lines.join("\n");
				}
				bd.dataset.raw = rawText;   // 编辑器用这份（已经去掉了与标题重复的那行）
				/*
				 * 只读节点（2026-11-12「大纲」）：内容是 agent 按剧本派生的，用户不手改。
				 * 画布上不给任何编辑入口 —— 不给入口比"点了再拦住"省事，也不会误改出脏数据。
				 */
				if (n.readonly) {
					bd.classList.add("ro");
					bd.title = "只读";
				}
				/*
				 * 2026-10-28：`select` 形态（模型选择节点）——正文位置画一个下拉。
				 * 值存进节点自己的 md（一行），改完 POST /filmflow/edit 再 load()。
				 */
				const isSelect = !n.pseudo && n.src && n.shape && n.shape.kind === "select";
				if (isSelect) {
					const doc = (n.doc && n.doc.kind === "select") ? n.doc : null;
					const opts = (doc && doc.options) || n.shape.options || [];
					const cur = String((doc && doc.value) || "");
					bd.className += " sel";
					const sel = el("select", "ff-node-sel");
					const ph = el("option");
					ph.value = "";
					ph.textContent = "（选一个）";
					ph.disabled = true;
					ph.selected = !cur;
					sel.append(ph);
					for (const o of opts) {
						const value = String((o && o.value) || o || "");
						const label = String((o && o.label) || value);
						const op = el("option");
						op.value = value;
						op.textContent = label;
						if (value === cur) op.selected = true;
						sel.append(op);
					}
					sel.addEventListener("mousedown", (ev) => ev.stopPropagation());
					sel.addEventListener("click", (ev) => ev.stopPropagation());
					sel.addEventListener("change", async () => {
						const v = String(sel.value || "");
						if (!v) return;
						sel.disabled = true;
						try {
							await post("/filmflow/edit", {
								root: current() && current().root,
								src: n.src,
								line: n.line,
								whole: true,
								title: n.title,
								kind: n.kind,
								via: "md",
								text: v,
							});
							SIG.tree = "";
							await load();
						} catch (e) {
							sel.disabled = false;
							sel.title = "没存成：" + String((e && e.message) || e);
						}
					});
					bd.append(sel);
					if (doc && doc.valid === false) {
						const warn = el("div", "ff-node-sel-warn", "存的值不在选项里：" + cur);
						bd.append(warn);
					}
				} else if (!n.pseudo && n.doc && n.doc.kind === "table") {
					/*
					 * 表格形态（分镜脚本）：在画布上画**真表格**，不是一个字一个字的文本。
					 * 用户 2026-11-02：「分镜脚本节点的格式做成表格，横向长度不限」
					 */
					d.className += " tbl";
					renderTableInto(bd, n);
					/*
					 * 2026-11-03 用户：「点开全览后格式变了」—— 之前点表格会切成 markdown 原文。
					 * ⇒ 表格节点**只读展示**：点它不变形；要改原文用右上角 ✎（见 ops 那段）。
					 */
					/* title 由 renderTableInto 按折叠状态设置 */
				} else {
					const body = hasSections ? "" : plainPreview(rawText);
					if (hasSections) {
						/*
						 * 有下游伪节点时，标题下面只留一行极简提示 —— 内容都在下游那一列。
						 * 用户：「内容不要显示在节点标题下面，要像子节点一样展开在下游」。
						 * 角色模块（2026-12-08）例外：它下面就是自己的图/音/文字块，
						 * 再来一句「N 条，见下游」是废话 ⇒ 这行直接不显示。
						 */
						bd.className += " count";
						if (String(n.template || "") === "character-module") bd.style.display = "none";
						else bd.textContent = "（" + n.content.length + " 条，见下游）";
					} else if (body) {
						bd.textContent = body;
						/* 2026-12-02 用户：「不要有收起功能」—— 正文不再折叠，永远全显示 */
					} else {
						/*
						 * 空正文：能写的节点（文字节点）画成一个白框
						 * （2026-12-10 用户：「文字节点也要白框」「跟其他节点的样式、尺寸都一样」），
						 * 不再写一个「空」字；只读 / 没有源文件的照旧。
						 */
						bd.className += " empty";
						const writableBody = !n.readonly && (!!n.src || String(n.via || "") === "look");
						if (writableBody) bd.classList.add("blankbox");
						else bd.textContent = n.src ? "空" : "";
					}
					/* 画风主体没有源文件，但正文照样要能在这里改（保存走 via:look，宿主整组写回画风列） */
					if ((n.src || String(n.via || "") === "look") && !hasSections && !n.readonly) {
						/*
						 * 2026-12-02 用户：「不要有收起功能」。
						 * 正文永远全显示：单击不再展开/收起 —— 空节点单击就能写，有内容的双击进编辑。
						 */
						bd.title = "双击编辑";
						bd.addEventListener("click", (ev) => {
							ev.stopPropagation();
							/* 空节点（正文框里只有"空"占位）单击就进编辑；
							 * 有内容的单击什么都不做 —— 折叠已经没了，单击不再有"展开"这层含义。 */
							if (bd.classList.contains("empty")) startEdit(n, bd);
						});
						bd.addEventListener("dblclick", (ev) => {
							ev.stopPropagation();
							startEdit(n, bd);
						});
					}
				}
				/*
				 * 参考资料（2026-11-02 用户：「是用来放文件的，不是用来填写的」）：
				 * 它**不画正文框**，只画文件清单 + 选择按钮；正文那套编辑逻辑整块跳过。
				 */
				const isRefNode = String(n.nodeRole || "") === "ref" || String(n.template || "") === "ref-file";
				/* 容器节点（人物）：本节点不装正文，跟参考资料一样不画正文框 */
				const isContainer = !isRefNode && (!!n.noBody || String(n.template || "") === "character");
				/* 画风主体（look-one）：没有「标题 / 正文」之分，整段文字按正常字号显示（用户 2026-11-06） */
				/*
				 * 2026-12-02：画风·单个 变成容器（口径在子节点「口径」里）。
				 * 有 look-text 子节点 ⇒ 当普通容器画（只有标题）；老片没子节点 ⇒ 仍按整段文字画。
				 */
				const hasLookText = (n.children || []).some((c) => c && String(c.template || "") === "look-text");
				const isLookNode = !isRefNode && String(n.template || "") === "look-one" && !hasLookText;
				if (isLookNode) { d.className += " look"; d.append(bd); }
				else if (isRefNode || isContainer) d.append(hd);
				else d.append(hd, bd);
				/* 标题空着的节点（刚建的人名节点）：画一个小空白框，提示这里要填东西 */
				if (!n.pseudo && !String(n.title || "").trim()) {
					d.className += " untitled";
					tEl.textContent = "";
					tEl.title = "填名字";
				}
				/*
				 * 参考资料（2026-11-02 用户）：正文下面列**只读**的文件清单。
				 * 用户的原话是「作用就是给旁边的 agent 看，在画布上跟其他节点不会有任何互动」
				 * ⇒ 只画文件名和大小，不给 ＋ / ✕ / 拖拽，也没有依赖关系。
				 */
				if (isRefNode) {
					const box = el("div", "ff-refs");
					const refs = Array.isArray(n.refFiles) ? n.refFiles : [];
					box.append(el("div", "ff-refs-hd", refs.length ? "参考文件 " + refs.length + " 个" : "还没有参考文件"));
					for (const f of refs) {
						const kb = f.bytes ? "  " + Math.max(1, Math.round(f.bytes / 1024)) + " KB" : "";
						const row = el("div", "ff-refs-it");
						row.append(el("span", "ff-refs-name", "· " + String(f.path || f.name || "") + kb));
						const del = el("span", "ff-refs-del", "✕");
						del.title = "删除";
						del.addEventListener("click", (ev) => {
							ev.stopPropagation();
							askConfirm("把「" + String(f.name || f.path) + "」从项目的「参考/」目录里删掉？", () => removeRefFile(n, f));
						});
						row.append(del);
						box.append(row);
					}
					const pick = el("div", "ff-refs-pick", "＋ 选择文件…");
					pick.title = "选文件";
					pick.addEventListener("click", (ev) => { ev.stopPropagation(); pickRefFiles(n); });
					box.append(pick);
					d.append(box);
				}

				/*
				 * 伪节点没有结构操作 —— 它不独立：增删改都归上游文件。
				 * 真节点才有 ＋（新建子节点）↑ ↓（同层移动）✕（删除，宿主查依赖）。
				 */
				if (!n.pseudo) {
					const ops = el("span", "ff-node-ops");
					/*
					 * 用户 2026-11-03：「鼠标一离开节点工具就消失，工具又离那么远，怎么点？」
					 * ⇒ 离开节点后**留 250ms 宽限**（够鼠标滑到按钮上），进按钮再续命；
					 *   真正离开按钮后同样 250ms 才收。纯 CSS :hover 中间那段空隙会闪没。
					 */
					let opsTimer = 0;
					const showOps = () => { if (opsTimer) { clearTimeout(opsTimer); opsTimer = 0; } d.className += " ops-on"; };
					const hideOpsSoon = () => {
						if (opsTimer) clearTimeout(opsTimer);
						opsTimer = setTimeout(() => { opsTimer = 0; d.className = d.className.replace(/\s*ops-on/g, ""); }, 250);
					};
					d.addEventListener("mouseenter", showOps);
					d.addEventListener("mouseleave", hideOpsSoon);
					ops.addEventListener("mouseenter", showOps);
					ops.addEventListener("mouseleave", hideOpsSoon);
					/*
					 * 叶子节点（模型 / 生成）没有 ＋：它们下面本来就不能挂东西（R47）。
					 * 菜单过滤只解决"能挂什么"，这一条解决"根本不该出现加号"。
					 */
					if (!TERMINAL_ROLE.has(String(n.nodeRole || ""))) {
						/*
						 * 叶子模板没有 ＋（R57）：宿主把下位白名单算在 `canAdd` 里，
						 * 空数组 = 这个模板不收任何子节点。身份/模型/生成/剧本这类节点
						 * 从此连加号都不出现，不用点开才发现"一个都没有"。
						 */
						/* 角色模块：结构是固定的（模块=文字块+图片+音色），不给 ＋。
						 * 元素框（角色框/单套画风/场景·单个/道具·单个）不在此列：
						 * 2026-12-10 用户定的是「元素框 + 普通节点」，框里的节点可以加、可以删。 */
						const NO_ADD_TEMPLATES = ["character-module"];
						const showAdd = (!Array.isArray(n.canAdd) || n.canAdd.length > 0)
							&& !NO_ADD_TEMPLATES.includes(String(n.template || ""));
						if (showAdd) {
							const add = el("button", "ff-op", "＋");
							add.title = "新建节点";
							add.addEventListener("click", (ev) => { ev.stopPropagation(); openTplMenu(add, n); });
							ops.append(add);
						}
						/* 角色 → 人物卡（2026-11-29：库的单位是主体，不是单张图）；2026-12-10 起框也能入库 */
						if (isFrameNode(n)) {
							const saveCardBtn = el("button", "ff-op", "入库");
							saveCardBtn.title = "存进角色库";
							saveCardBtn.addEventListener("click", async (ev) => {
								ev.stopPropagation();
								try {
									const j = await post("/filmflow/library", {
										action: "ingest",
										root: n.root || current()?.root || "",
										node: n.title || n.key || "",
									});
									showNote("已存入角色库：「" + String((j.card && j.card.name) || n.title || "") + "」（图/音 " + (j.added || 0) + " 个）", "ok");
								} catch (e) { showNote("入库失败：" + String((e && e.message) || e)); }
							});
							ops.append(saveCardBtn);
						}
						/* 单套画风 → 画风库（2026-12-09 用户：画风库机制跟角色库基本相同） */
						if (String(n.template || "") === "look-one") {
							const saveStyleBtn = el("button", "ff-op", "入库");
							saveStyleBtn.title = "存进画风库";
							saveStyleBtn.addEventListener("click", async (ev) => {
								ev.stopPropagation();
								try {
									const j = await post("/filmflow/style-library", {
										action: "ingest",
										root: n.root || current()?.root || "",
										node: n.key || n.title || "",
									});
									showNote("已存入画风库：「" + String((j.card && j.card.name) || n.title || "") + "」", "ok");
								} catch (e) { showNote("入库失败：" + String((e && e.message) || e), "warn"); }
							});
							ops.append(saveStyleBtn);
						}
					}
					/* 角色模块（2026-12-08 原型）：文字块不是节点，是同一个 md 里的 ## 小节。
					 * 「＋块」只往文件末尾补一节空标题，具体叫什么、写什么，点进去改。 */
					if (String(n.template || "") === "character-module") {
						const addBlk = el("button", "ff-op", "＋块");
						addBlk.title = "加文字块";
						addBlk.addEventListener("click", (ev) => {
							ev.stopPropagation();
							structure({ type: "appendSection", key: n.key });
						});
						ops.append(addBlk);
					}
					/* 表格节点：看是表格，改要进原文编辑（✎） */
					if (n.doc && n.doc.kind === "table") {
						const editTbl = el("button", "ff-op", "✎");
						editTbl.title = "编辑原文";
						editTbl.addEventListener("click", (ev) => { ev.stopPropagation(); startEdit(n, bd); });
						ops.append(editTbl);
					}
					const up = el("button", "ff-op", "↑");
					up.title = "同层上移";
					up.addEventListener("click", (ev) => { ev.stopPropagation(); structure({ type: "move", key: n.key, dir: "up" }); });
					const down = el("button", "ff-op", "↓");
					down.title = "同层下移";
					down.addEventListener("click", (ev) => { ev.stopPropagation(); structure({ type: "move", key: n.key, dir: "down" }); });
					const del = el("button", "ff-op", "✕");
					del.title = "删除";
					del.addEventListener("click", (ev) => { ev.stopPropagation(); structure({ type: "delete", key: n.key }); });
					ops.append(up, down, del);
					if (!LOCKED) d.append(ops);
					else if (CARD) {
						/*
						 * 角色卡（2026-12-08 用户：「库里的交互模式应该和画布上一致」）：
						 * 模块可以「＋块」；老 extras 节点保留一个 ✕。其它结构操作不给。
						 */
						const opsC = el("span", "ff-node-ops");
						/* 卡就是角色框：加文字 = 往 角色.md 末尾补一节（`＋文字`） */
						if (String(n.template || "") === "frame-character") {
							const addBlk = el("button", "ff-op", "＋文字");
							addBlk.title = "再加一个文字块";
							addBlk.addEventListener("click", (ev) => { ev.stopPropagation(); structure({ type: "appendSection", key: n.key }); });
							opsC.append(addBlk);
						}
						if (n.cardExtra) {
							const delC = el("button", "ff-op", "✕");
							delC.title = "删除";
							delC.addEventListener("click", (ev) => { ev.stopPropagation(); removeCardExtra(n); });
							opsC.append(delC);
						}
						if (opsC.children.length) d.append(opsC);
					}
				} else {
					d.className += " pseudo";
					d.title = "只读";
				}
				return d;
			}

			/**
			 * 原地编辑正文。
			 * @param n - 节点
			 * @param box - 承载正文的那个 div（编辑时临时换成 textarea）
			 */
			/**
			 * 媒体节点（kind='media'）：缩略图 + 元信息 + 「生成」按钮。
			 *
			 * 用户 2026-10-22 定的三条：
			 *   · 生成**只能人点**（这个按钮带写令牌；agent 拿不到）
			 *   · 画布上只显示该节点**最新**的一条（历史都在素材库）
			 *   · 节点沿用导图样式派生，不做自由拖拽
			 * @param n 节点
			 * @returns 节点元素
			 */
			/*
			 * 媒体模型表（宿主 /filmflow/media?action=models 下发）。
			 * 节点里的下拉直接用它渲染——能力（分辨率集合、可用时长）由服务端给，
			 * 前端不硬编码，免得厂商加了模型还要改两份。
			 */

			let MEDIA_MODELS = null;
			async function ensureMediaModels() {
				if (MEDIA_MODELS) return MEDIA_MODELS;
				try {
					const j = await (await fetch("/filmflow/media?action=models", { headers: { accept: "application/json" } })).json();
					MEDIA_MODELS = { image: j.image || {}, video: j.video || {}, audio: j.audio || {}, credit: j.credit || "" };
				} catch {
					MEDIA_MODELS = { image: {}, video: {}, audio: {}, credit: "" };
				}
				return MEDIA_MODELS;
			}

			/**
			 * 在节点树里按 key 找节点（含 children）。
			 * @param list 节点数组
			 * @param key 节点 key
			 * @returns 节点或 null
			 */
			function findNodeByKey(list, key) {
				const stack = [...(list || [])];
				while (stack.length) {
					const n = stack.pop();
					if (String(n.key || "") === String(key || "")) return n;
					for (const c of n.children || []) stack.push(c);
				}
				return null;
			}

			/** 媒体节点里的一个下拉（变更即保存到节点配置，不触发生成）。 */
			function mediaSelect(n, label, key, options, cur) {
				const wrap = el("label", "ff-media-sel");
				wrap.append(el("span", "ff-media-sel-lb", label));
				const sel = el("select", "ff-media-sel-in");
				for (const o of options) {
					const opt = el("option", undefined, String(o.label || o));
					opt.value = String(o.value !== undefined ? o.value : o);
					if (String(opt.value) === String(cur || "")) opt.selected = true;
					sel.append(opt);
				}
				sel.addEventListener("change", async () => {
					try {
						await post("/filmflow/media", {
							action: "set",
							root: n.root || current()?.root || "",
							key: n.key,
							fields: { [key]: key === "durationSec" ? Number(sel.value) : sel.value },
						});
						SIG.tree = "";
						await load();
					} catch (e) {
						/* 保存失败就别装成功 */
						wrap.append(el("span", "ff-media-err", String((e && e.message) || e)));
					}
				});
				wrap.append(sel);
				return wrap;
			}

			/**
			 * 媒体节点（kind='media'）——**照参考图那种"生成器卡片"布局**：
			 *
			 *   ┌───────────────────────────────┐
			 *   │ 标题                       ＋↑↓✕ │
			 *   │ [预览图（真实比例、不裁切）]        │
			 *   │ 描述你想生成的画面…（textarea）      │
			 *   │ [图片生成▾][模型▾][9:16 / 1K▾]  (●) │
			 *   └───────────────────────────────┘
			 *
			 * 用户 2026-10-26 定的三条：
			 *   · 大布局改成生成器卡片（提示词在上、参数一行、圆形按钮）
			 *   · **去掉数量选择**（一次一张/一条，不让选）
			 *   · **去掉生成按钮旁的额度标识**（不显示积分/消耗）
			 * 生成仍然只能人点（按钮带写令牌，agent 拿不到）。
			 */
			function mediaNodeEl(n, opts) {
				const inGrid = !!(opts && opts.grid);
				const d = el("div", "ff-node media" + (inGrid ? " grid-cell" : ""));
				/* 连接线起点：连接线按这个 key 找图片节点（D39） */
				d.dataset.nodeKey = String(n.key || "");
				/* 依赖线（2026-11-10）：图片节点 ← 画风，靠这三个属性找线 */
				if (n.key) d.dataset.ffkey = String(n.key);
				if (n.template) d.dataset.fftpl = String(n.template);
				if (Array.isArray(n.dependsOn) && n.dependsOn.length) d.dataset.ffdeps = JSON.stringify(n.dependsOn.map(String));
				/* 节点就是相框本身：内边距留 0，图片直接占满（用户 2026-11-05） */
				d.style.padding = "0";
				const fixed = !!n.__fixed;   // 角色模块里的固定成员：不给结构操作
				const media = n.media || {};
				const model = MEDIA_MODELS || { image: {}, video: {}, audio: {} };

				/* 标题行：编号 + 标题 + 结构操作 */
				const hd = el("div", "ff-node-hd");
				/*
				 * 媒体节点不显示任何标题（2026-12-10 用户：「图片和音频上不要标注任何可编辑的文字」）。
				 * 标题只对文字节点有意义；图片/音频靠预览本身认，操作靠按钮。
				 */
				const hideTitle = true;
				if (hideTitle) {
					hd.append(el("span", "ff-node-no", n.no ? String(n.no) : ""));
					d.className += " notitle";
				} else {
					hd.append(el("span", "ff-node-no", n.no ? String(n.no) : ""), el("span", "ff-node-t", String(n.title || "")));
				}
				if (!inGrid && !LOCKED && !fixed) {
					const ops = el("span", "ff-node-ops");
					/*
					 * 2026-11-02：生成类节点不再一律当叶子 —— 「生成视频」下面要能挂
					 * 画风/色彩/光影/风格（用户：这些挂在视频生成节点的下游）。
					 * 给不给 ＋ 不看 kind，看宿主算出来的 canAdd：空 = 真叶子。
					 */
					if (Array.isArray(n.canAdd) && n.canAdd.length) {
						const addM = el("button", "ff-op", "＋");
						addM.title = "在这里加节点";
						addM.addEventListener("click", (ev) => { ev.stopPropagation(); openTplMenu(addM, n); });
						ops.append(addM);
					}
					const upM = el("button", "ff-op", "↑");
					upM.title = "同层上移";
					upM.addEventListener("click", (ev) => { ev.stopPropagation(); structure({ type: "move", key: n.key, dir: "up" }); });
					const downM = el("button", "ff-op", "↓");
					downM.title = "同层下移";
					downM.addEventListener("click", (ev) => { ev.stopPropagation(); structure({ type: "move", key: n.key, dir: "down" }); });
					const delM = el("button", "ff-op", "✕");
					delM.title = "删除";
					delM.addEventListener("click", (ev) => { ev.stopPropagation(); structure({ type: "delete", key: n.key }); });
					ops.append(upM, downM, delM);
					d.append(ops);
				}
				d.append(hd);

				const type = String(media.type || "image");
				const isVideo = type === "video";
				const last = media.latest || null;
				const job = media.status || "idle";
				const busy = job === "running" || job === "queued";

				/* 预览：真实比例、不裁切（用户 2026-10-23 的要求，保留） */
				const RATIO = { "21:9": [21, 9], "16:9": [16, 9], "9:16": [9, 16], "4:3": [4, 3], "3:4": [3, 4], "1:1": [1, 1] };
				const ratio = RATIO[String(media.ratio || "1:1")] || [1, 1];
				const maxH = inGrid ? 110 : (COMPACT ? 200 : 320);
				const boxW = Math.max(88, Math.min(inGrid ? 150 : 300, Math.round((maxH * ratio[0]) / ratio[1])));
				const absUrl = (u) => String(u || "").startsWith("/") ? String(u) : "";
				const src = last
					? (last.ref
						/* 2026-12-08：最新那张可能是"从本地挂上去的图"，走 refs/file 才取得到 */
						? "/filmflow/refs/file?root=" + encodeURIComponent(n.root || current()?.root || "") + "&p=" + encodeURIComponent(last.src)
						: (absUrl(last.src) || "/filmflow/assets?action=file&root=" + encodeURIComponent(n.root || current()?.root || "") + "&p=" + encodeURIComponent(last.src)))
					: "";
				/* 参考图（D39）：没有生成图时，预览框里就显示这张主体的参考图（用户：图就放预览框里） */
				const refImgs = Array.isArray(n.mediaImages) ? n.mediaImages : [];
				const refFirst = refImgs[0] || null;
				/** 音频节点的参考音频（2026-12-02，宿主下发 mediaAudios）—— 和参考图同构 */
				const refAuds = Array.isArray(n.mediaAudios) ? n.mediaAudios : [];
				const refSrc = refFirst
					? (String(refFirst.src || "").startsWith("/") ? String(refFirst.src) : "/filmflow/refs/file?root=" + encodeURIComponent(n.root || current()?.root || "") + "&p=" + encodeURIComponent(refFirst.src))
					: "";
				const box = el("div", "ff-media-thumb " + (type === "audio" ? "audio" : ""));
				if (type !== "audio") {
					/* 图片：宽度占满节点、高度跟着图走（用户 2026-11-05） */
					if (type === "image") { box.style.width = "100%"; box.style.height = "auto"; }
					else box.style.width = boxW + "px";
					if (type !== "image") box.style.height = Math.round((boxW * ratio[1]) / ratio[0]) + "px";
				}
				if (last && type === "image") {
					const img = el("img");
					img.src = src;
					img.loading = "lazy";
					box.append(img);
					/* 2026-12-08：凭什么显示哪张 —— 最新的那张。挂上来的图也参与比时间，胜出就打「参考图」角标 */
					if (last.ref) {
						box.className += " hasref";
						/* 角标已去掉：图片/音频上不要任何标注（2026-12-10） */
					}
				} else if (!last && type === "image" && refFirst) {
					/* 没有生成图 → 预览框显示参考图；生成了新图就替换成生成图 */
					const img = el("img");
					img.src = refSrc;
					img.loading = "lazy";
					box.className += " hasref";
					box.append(img);
				} else if (last && type === "video") {
					const v = el("video");
					v.src = src;
					v.muted = true;
					v.playsInline = true;
					v.preload = "metadata";
					box.append(v);
				} else if (last && type === "audio") {
					/* 2026-12-02：音频节点跟图片节点同构 —— 预览框里直接能听，而不是只报个 KB 数 */
					const au = el("audio", "ff-media-audio");
					au.controls = true;
					au.preload = "metadata";
					au.src = src;
					au.addEventListener("click", (ev) => ev.stopPropagation());
					box.append(au);
				} else if (!last && type === "audio" && refAuds.length) {
					/* 还没生成过 → 预览框先放第一段**参考音频**，并标明它是参考（跟参考图一个待遇） */
					const au = el("audio", "ff-media-audio");
					au.controls = true;
					au.preload = "metadata";
					au.src = String(refAuds[0].src || "").startsWith("/")
						? String(refAuds[0].src)
						: "/filmflow/assets?action=file&root=" + encodeURIComponent(n.root || current()?.root || "")
							+ "&p=" + encodeURIComponent(String(refAuds[0].src || ""));
					au.addEventListener("click", (ev) => ev.stopPropagation());
					box.className += " hasref";
					box.append(au);
				} else {
					box.className = "ff-media-empty";
					box.style.width = boxW + "px";
					box.style.height = Math.round((boxW * ratio[1]) / ratio[0]) + "px";
					box.style.boxSizing = "border-box";
					/* 角色卡里没有"生成"这回事，别写「还没有生成过」（2026-12-09） */
					box.textContent = busy ? "生成中…" : (LOCKED && CARD ? "空" : "还没有生成过");
				}
				if (last) {
					const play = el("div", "ff-media-play", type === "video" ? "▶" : "⤢");
					play.addEventListener("click", (ev) => {
						ev.stopPropagation();
						openViewer({ root: n.root || current()?.root || "", item: last });
					});
					box.append(play);
				}
				d.append(box);
				/*
				 * 人物卡画布（2026-11-30 用户：要跟正常项目的画布完全一样、全屏）。
				 * 2026-12-09 用户：「库里面的角色模块，无论在操作逻辑上还是代码上都要跟画布上的角色模块接近」
				 * ⇒ 媒体节点上的四个动作、按钮文案、参考清单，跟画布上一模一样
				 *   （参考图 / 成品图 / 音色 / 参考音频）；只有落点不同 ——
				 *   这里写的是**这张卡**（/filmflow/library），不是片子的 .ff/media.json。
				 * 生成 / 提示词 / 模型仍然不给：卡里没有"生图"这回事。
				 */
				if (LOCKED) {
					if (!CARD) return d;
					const isExtra = !!n.cardExtra;
					const extraId = isExtra ? String(n.key).replace(/^x:/, "") : "";
					const reload = async () => { SIG.tree = ""; await load(); };
					const callCard = async (payload) => {
						try {
							await post("/filmflow/library", Object.assign({ id: CARD.id, node: extraId }, payload));
							await reload();
						} catch (e) { showNote("没存成：" + String((e && e.message) || e)); }
					};
					/* 本地选文件 → base64 直接交给宿主写进卡片目录（不经过项目） */
					const pickFile = (kind) => {
						const isAud = kind === "voice" || kind === "voiceRef" || kind === "audio";
						const inp = el("input");
						inp.type = "file";
						inp.accept = isAud ? "audio/*" : "image/*";
						inp.multiple = !isAud;
						inp.style.display = "none";
						document.body.append(inp);
						inp.addEventListener("change", async () => {
							for (const f of Array.from(inp.files || [])) {
								try {
									const data = await new Promise((res, rej) => {
										const fr = new FileReader();
										fr.onload = () => res(String(fr.result || "").split(",")[1] || "");
										fr.onerror = () => rej(new Error("读文件失败：" + f.name));
										fr.readAsDataURL(f);
									});
									await post("/filmflow/library", { action: "addFile", id: CARD.id, node: extraId, kind, filename: f.name, data });
								} catch (e) { showNote("没存成：" + String((e && e.message) || e)); }
							}
							try { inp.remove(); } catch { /* 忽略 */ }
							await reload();
						});
						inp.click();
					};
					const opsC = el("div", "ff-media-refops");
					if (type === "image") {
						/* 卡里的图片节点也只有一张图：换图 / 删图（2026-12-10 用户定） */
						const hasPic = !!(last && last.src) || !!(refFirst && refFirst.file);
						const bSwap = el("button", "ff-media-addimg", hasPic ? "换图" : "＋ 上传图");
						bSwap.title = "一张图：换掉旧的";
						bSwap.addEventListener("click", (ev) => { ev.stopPropagation(); pickFile(isExtra ? "image" : "outImage"); });
						opsC.append(bSwap);
						if (hasPic && !isExtra) {
							const bDel = el("button", "ff-media-addimg", "删图");
							bDel.addEventListener("click", async (ev) => {
								ev.stopPropagation();
								if (!confirm("清空这张图？")) return;
								await callCard({ action: "removeFile", kind: "outImage" });
							});
							opsC.append(bDel);
						} else if (hasPic && isExtra && refFirst && refFirst.file) {
							const bDel = el("button", "ff-media-addimg", "删图");
							bDel.addEventListener("click", async (ev) => {
								ev.stopPropagation();
								if (!confirm("删掉这张图？")) return;
								await callCard({ action: "removeFile", kind: "image", file: refFirst.file });
							});
							opsC.append(bDel);
						}
					} else if (type === "audio") {
						const bV = el("button", "ff-media-addimg", last ? (isExtra ? "换音色" : "换成品音频") : (isExtra ? "＋ 音色" : "＋ 上传音频"));
						bV.addEventListener("click", (ev) => { ev.stopPropagation(); pickFile(isExtra ? "audio" : "voice"); });
						opsC.append(bV);
						if (!isExtra) {
							const bR = el("button", "ff-media-addimg", refAuds.length ? "＋ 再加参考音频" : "＋ 参考音频");
							bR.title = "参考音频";
							bR.addEventListener("click", (ev) => { ev.stopPropagation(); pickFile("voiceRef"); });
							opsC.append(bR);
						} else if (last) {
							/* 老 extras 节点不是固定成员：留着能清空 */
							const bDelV = el("button", "ff-media-addimg", "删音色");
							bDelV.addEventListener("click", async (ev) => {
								ev.stopPropagation();
								if (!confirm("删掉这段音色？")) return;
								await callCard({ action: "removeFile", kind: "audio" });
							});
							opsC.append(bDelV);
						}
					}
					if (opsC.children.length) d.append(opsC);
					/* 参考音频清单：跟画布音频节点一样一行一条，能单独删 */
					if (type === "audio" && !isExtra && refAuds.length) {
						const list = el("div", "ff-media-reflist");
						for (const it of refAuds) {
							const row = el("div", "ff-media-refrow");
							const au = el("audio", "ff-media-audio sm");
							au.controls = true;
							au.preload = "metadata";
							au.src = String(it.src || "");
							au.addEventListener("click", (ev) => ev.stopPropagation());
							const del = el("button", "ff-media-addimg", "✕");
							del.title = "删掉";
							del.addEventListener("click", async (ev) => {
								ev.stopPropagation();
								await callCard({ action: "removeFile", kind: "voiceRef", file: it.file });
							});
							row.append(au, del);
							list.append(row);
						}
						d.append(list);
					}
					return d;
				}

				/*
				 * 图片节点兼容器（D39）：节点里的图 = 这个主体的参考图。
				 * 用户 2026-11-05 第 2 条：「参考图不要自己新找一个地方放，直接放在生成的图片的预览框里，
				 * 如果有新生成的图片就替换掉」⇒ 预览框显示 latest 生成图，没有就显示参考图；
				 * 上传/换图/删图都做成预览框上的小按钮，不再单开一条缩略图区。
				 */
				/*
				 * 图片节点 = **只有一张图**（2026-12-10 用户定：「图片节点就只能有一张图…
				 * 要换图，就先点击换」）。所以这里只留两个动作：换图 / 删图。
				 * 原来那套「参考图 / 成品图」两个清单已经作废（迁移时收成一张了）。
				 */
				if (type === "image" && !inGrid) {
					const opsImg = el("div", "ff-media-refops");
					const hasPic = !!(last && last.src) || !!refFirst;
					const bSwap = el("button", "ff-media-addimg", hasPic ? "换图" : "＋ 上传图");
					bSwap.title = "一张图：换掉旧的";
					bSwap.addEventListener("click", (ev) => {
						ev.stopPropagation();
						openImageNodePicker(n, "out");
					});
					opsImg.append(bSwap);
					if (hasPic) {
						const bDelImg = el("button", "ff-media-addimg", "删图");
						bDelImg.title = "把这个节点的图清空";
						bDelImg.addEventListener("click", async (ev) => {
							ev.stopPropagation();
							if (!confirm("清空这张图？")) return;
							try {
								await post("/filmflow/media-node", { root: n.root || current()?.root || "", key: n.key, action: "clearLatest" });
								SIG.tree = "";
								await load();
							} catch (e) { errLine.textContent = String((e && e.message) || e); }
						});
						opsImg.append(bDelImg);
					}
					/* 按钮放在预览框**下面**（不盖住图，也不跟右上角的 ↑↓✕ 抢位置） */
					d.append(opsImg);
				}
				if (type === "audio" && !inGrid && !CARD) {
					/*
					 * 2026-12-02 用户：「把音频节点改成跟图片节点一样，可以上传音频，也可以生成音频，也可以参考音频。」
					 * ⇒ 三个动作和图片节点一一对应：
					 *   上传音频（成品，落 latest） / 生成音频（模型行那个 ↑） / 参考音频（生成时当输入，落 images[]）
					 */
					const opsA = el("div", "ff-media-refops");
					const hasA = !!(last && last.src);
					const bOut = el("button", "ff-media-addimg", hasA ? "换成品音频" : "＋ 上传音频");
					bOut.title = "成品音频";
					bOut.addEventListener("click", (ev) => { ev.stopPropagation(); openImageNodePicker(n, "audio"); });
					opsA.append(bOut);
					const bRef = el("button", "ff-media-addimg", refAuds.length ? "＋ 再加参考音频" : "＋ 参考音频");
					bRef.title = "参考音频";
					bRef.addEventListener("click", (ev) => { ev.stopPropagation(); openImageNodePicker(n, "refAudio"); });
					opsA.append(bRef);
					d.append(opsA);
					/* 参考音频清单：按图片节点的"参考图"那样列出来，能单独删 */
					if (refAuds.length) {
						const list = el("div", "ff-media-reflist");
						for (const it of refAuds) {
							const row = el("div", "ff-media-refrow");
							const au = el("audio", "ff-media-audio sm");
							au.controls = true;
							au.preload = "metadata";
							au.src = "/filmflow/assets?action=file&root=" + encodeURIComponent(n.root || current()?.root || "")
								+ "&p=" + encodeURIComponent(String(it.src || ""));
							const del = el("button", "ff-media-addimg", "✕");
							del.title = "删掉";
							del.addEventListener("click", async (ev) => {
								ev.stopPropagation();
								const keep = refAuds.filter((x) => String(x.src) !== String(it.src)).map((x) => String(x.src));
								try {
									await post("/filmflow/media", { action: "set", root: n.root || current()?.root || "", key: n.key, fields: { refAudios: keep } });
									SIG.tree = "";
									await load();
								} catch (e) { errLine.textContent = "删不掉：" + String((e && e.message) || e); }
							});
							row.append(au, del);
							list.append(row);
						}
						d.append(list);
					}
				}

				/*
				 * 风格提示词（2026-11-10 用户）：「图片节点也采用相同的模式：提示词框上面单独加一个
				 * 风格提示词框，画风的提示词全部填那里」——生图时这一栏拼在画面描述前面，
				 * 画风参考图由 host 按 media.lookKey 自动带进模型。
				 */
				if (!inGrid && type === "image") {
					const styleBox = el("textarea", "ff-media-prompt-edit ff-media-style-edit");
					styleBox.value = String(media.stylePrompt || "");
					styleBox.placeholder = "风格口径";
					styleBox.rows = 2;
					let savedStyle = styleBox.value;
					const styleErr = el("div", "ff-media-err");
					const saveStyle = async () => {
						const v = String(styleBox.value || "").trim();
						if (v === savedStyle) return;
						try {
							await post("/filmflow/media", { action: "set", root: n.root || current()?.root || "", key: n.key, fields: { stylePrompt: v } });
							savedStyle = v;
							styleErr.textContent = "";
						} catch (e) {
							styleErr.textContent = "风格提示词没保存成：" + String((e && e.message) || e);
						}
					};
					styleBox.addEventListener("blur", () => { saveStyle(); });
					styleBox.addEventListener("keydown", (ev) => {
						if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); saveStyle(); styleBox.blur(); }
					});
					d.append(styleBox);
					d.append(styleErr);
					/*
					 * 「引用参考图」要看得见（2026-11-10 用户：「没看到引用参考图」）：
					 * lookRef 由宿主算好带下来（画风名字 + 那张图），这里只负责显示。
					 */
					const lr = n.lookRef || (media && media.lookRef);
					if (lr) {
						const row = el("div", "ff-lookref");
						row.append(el("span", "ff-lookref-t",
							lr.images && lr.images.length
								? "引用画风：" + (lr.title || lr.key)
								: "画风还没绑参考图：" + (lr.title || lr.key)));
						for (const src of (lr.images || []).slice(0, 3)) {
							const im = el("img", "ff-lookref-img");
							im.src = "/filmflow/refs/file?root=" + encodeURIComponent(n.root || current()?.root || "") + "&p=" + encodeURIComponent(src);
							im.title = "风格参考";
							row.append(im);
						}
						d.append(row);
					}
				}

				/* 提示词：卡片主体（和参考图一样，提示词占最上面的大块） */
				const promptBox = el("textarea", "ff-media-prompt-edit");
				promptBox.value = String(media.prompt || "");
				promptBox.placeholder = type === "audio"
					? "台词 / 声音要求"
					: "画面描述";
				promptBox.rows = inGrid ? 2 : 4;
				let saved = promptBox.value;
				const savePrompt = async () => {
					const v = String(promptBox.value || "").trim();
					if (v === saved) return;
					try {
						await post("/filmflow/media", { action: "set", root: n.root || current()?.root || "", key: n.key, fields: { prompt: v } });
						saved = v;
					} catch (e) {
						errLine.textContent = "提示词没保存成：" + String((e && e.message) || e);
					}
				};
				promptBox.addEventListener("blur", () => { savePrompt(); });
				promptBox.addEventListener("keydown", (ev) => {
					if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); savePrompt(); promptBox.blur(); }
				});
				if (!inGrid) d.append(promptBox);

				/* 底部一行：类型 / 模型 / 比例+清晰度  |  圆形按钮 */
				const errLine = el("div", "ff-media-err");
				if (!inGrid) {
					const row = el("div", "ff-media-row");

					/* 类型选择器删了（2026-12-09 用户：「图片生成/视频生成这个选项完全多余」）：
					 * 节点模板已经决定了是图片还是音色，不需要再让人选"生成什么"。 */

					/* 模型：只列本类型那一类（视频节点只给视频模型，音频/图片同理） */
					const cap = (model && model[type]) || {};
					const modelSel = el("select", "ff-media-pick");
					for (const [id, info] of Object.entries(cap)) {
						const op = el("option", undefined, String(info.label || id));
						op.value = id;
						if (id === String(media.model || "")) op.selected = true;
						modelSel.append(op);
					}
					if (!Object.keys(cap).length) {
						const op = el("option", undefined, type === "audio" ? "音频生成暂未接入" : "暂无可用模型");
						op.value = "";
						op.selected = true;
						modelSel.append(op);
						modelSel.disabled = true;
					}
					/*
					 * ★ 2026-11-13（用户：「我选择的参数和图片节点生出来的参数都不一样」）：
					 * 老项目里存的是旧写法（`seedream_5.0_pro`），不在当前模型目录里 ⇒
					 * 没有任何 option 被选中 ⇒ 浏览器把**第一个**显示出来（看着像 Seedream 5.5），
					 * 而生成端按别名走的是 5.0 pro ⇒ **界面在撒谎**。
					 * 存的值不在目录里时，把它原样补成一项并选中，显示的就是真值。
					 */
					{
						const curModel = String(media.model || "");
						if (curModel && !Object.keys(cap).some((id) => id === curModel)) {
							const op = el("option", undefined, curModel);
							op.value = curModel;
							op.selected = true;
							modelSel.prepend(op);
						}
					}
					modelSel.addEventListener("change", async (ev) => {
						ev.stopPropagation();
						try {
							await post("/filmflow/media", { action: "set", root: n.root || current()?.root || "", key: n.key, fields: { model: modelSel.value } });
							SIG.tree = "";
							await load();
						} catch (e) { errLine.textContent = String((e && e.message) || e); }
					});
					row.append(modelSel);

					/* ③ 比例 / 清晰度（合并成一个下拉；音频没有这两个） */
					const capNow = cap[String(media.model || "")] || {};
					if (type !== "audio") {
						const rOpts = Array.isArray(capNow.ratios) && capNow.ratios.length ? capNow.ratios : ["16:9", "9:16", "4:3", "3:4", "1:1"];
						const resOpts = isVideo
							? (capNow.resolutions || ["480p", "720p"])
							: (Array.isArray(capNow.tiers) && capNow.tiers.length ? capNow.tiers : ["1K", "2K", "4K"]);
						const combo = el("select", "ff-media-pick");
						/*
						 * ★ 2026-12-10（用户：「貌似还改不了比例」）：
						 * 原来判断"选上了没有"用的是 `combo.querySelector("option[selected]")` ——
						 * 查的是**属性**，而上面 `op.selected = true` 只改 DOM 属性（selectedness），
						 * 不会写出 `selected` 这个 attribute ⇒ 永远查不到 ⇒ 每次都把第一项
						 * （16:9 / 1K）选回去。界面上看着就是"选了 9:16，一刷新又变回 16:9"。
						 * ⇒ 用 matched 记结果，别再查 attribute。
						 */
						let matched = false;
						for (const r0 of rOpts) {
							for (const s0 of resOpts) {
								const op = el("option", undefined, r0 + " / " + s0);
								op.value = r0 + "|" + s0;
								if (r0 === String(media.ratio || "") && s0 === String(media.resolution || "")) { op.selected = true; matched = true; }
								combo.append(op);
							}
						}
						if (!matched && combo.options.length) combo.options[0].selected = true;
						/*
						 * 同上：比例/清晰度没存过时，别让下拉随便显示一个值（那会让人以为按它生成）。
						 * 明确写「未设置」并说明生成时的默认值。选它等于不改（"" 不提交）。
						 */
						if (!String(media.ratio || "") || !String(media.resolution || "")) {
							const op = el("option", undefined, "默认 1:1 / 1K");
							op.value = "";
							op.selected = true;
							combo.prepend(op);
						}
						combo.addEventListener("change", async (ev) => {
							ev.stopPropagation();
							if (!combo.value) return; /* 「未设置」= 不改 */
							const [r1, s1] = String(combo.value || "").split("|");
							try {
								await post("/filmflow/media", { action: "set", root: n.root || current()?.root || "", key: n.key, fields: { ratio: r1, resolution: s1 } });
								SIG.tree = "";
								await load();
							} catch (e) { errLine.textContent = String((e && e.message) || e); }
						});
						row.append(combo);
					}

					/* ④ 视频额外给时长（2.5 支持 4–30，2.0 支持 4–15） */
					if (isVideo) {
						const dRange = Array.isArray(capNow.durations) && capNow.durations.length === 2 ? capNow.durations : [4, 10];
						const durSel = el("select", "ff-media-pick");
						for (let s2 = dRange[0]; s2 <= dRange[1]; s2 += 1) {
							const op = el("option", undefined, s2 + "s");
							op.value = String(s2);
							if (s2 === Number(media.durationSec || dRange[0])) op.selected = true;
							durSel.append(op);
						}
						durSel.addEventListener("change", async (ev) => {
							ev.stopPropagation();
							try {
								await post("/filmflow/media", { action: "set", root: n.root || current()?.root || "", key: n.key, fields: { durationSec: Number(durSel.value) } });
								SIG.tree = "";
								await load();
							} catch (e) { errLine.textContent = String((e && e.message) || e); }
						});
						row.append(durSel);
					}

					/* ⑤ 圆形生成按钮（**不带任何额度标识**） */
					const go = el("button", "ff-media-go", busy ? "…" : "↑");
					const canGen = Object.keys(cap).length > 0;
					go.title = busy ? "生成中" : (canGen ? "生成" : (type === "audio" ? "音频生成暂未接入" : "没有可用模型"));
					go.disabled = !canGen && !busy;
					go.addEventListener("click", async (ev) => {
						ev.stopPropagation();
						go.disabled = true;
						try {
							if (busy) {
								await post("/filmflow/media", { action: "cancel", root: n.root || current()?.root || "", key: n.key });
							} else {
								await savePrompt();
								await post("/filmflow/media", { action: "gen", root: n.root || current()?.root || "", key: n.key });
							}
							SIG.tree = "";
							await load();
						} catch (e) {
							errLine.textContent = String((e && e.message) || e);
						} finally {
							go.disabled = false;
						}
					});
					row.append(go);
					d.append(row);
					if (busy) d.append(el("div", "ff-media-prog", String(media.progress || "生成中…")));
					if (job === "failed" && media.error) d.append(el("div", "ff-media-err", String(media.error)));
					d.append(errLine);
				} else {
					/* 网格格子：只留标题 + 缩略图 + 圆形按钮 */
					const go2 = el("button", "ff-media-go small", busy ? "…" : "↑");
					if (!Object.keys(cap).length && !busy) { go2.disabled = true; go2.title = type === "audio" ? "音频生成暂未接入" : "没有可用模型"; }
					go2.addEventListener("click", async (ev) => {
						ev.stopPropagation();
						await post("/filmflow/media", { action: busy ? "cancel" : "gen", root: n.root || current()?.root || "", key: n.key }).catch(() => {});
						SIG.tree = "";
						await load();
					});
					d.append(go2);
				}
				return d;
			}
			function startEdit(n, box) {
				if (box.dataset.editing === "1") return;
				box.dataset.editing = "1";
				const ta = el("textarea", "ff-inline-edit");
				ta.value = String(box.dataset.raw || n.fileText || n.text || "");
				// 高度先按内容估，再在输入时跟着长
				const fitH = () => {
					ta.style.height = "auto";
					ta.style.height = Math.max(40, ta.scrollHeight + 4) + "px";
				};
				/* 2026-12-02：不再有 folded/expanded —— 正文永远全显示，这里只记 class 备还原 */
				const prevClass = String(box.className || "");
				box.textContent = "";
				box.append(ta);
				fitH();
				ta.focus();
				ta.setSelectionRange(ta.value.length, ta.value.length);
				ta.addEventListener("input", fitH);

				let done = false;
				const finish = async (save) => {
					if (done) return;
					done = true;
					document.removeEventListener("mousedown", outside, true);
					delete box.dataset.editing;
					const text = ta.value;
					box.textContent = "";
					if (!save || text === String(n.fileText || n.text || "")) {
						box.className = prevClass || "ff-node-bd";
						box.textContent = plainPreview(n.text) || (n.src ? "空" : "");
						if (!String(n.text || "").trim()) box.className += " empty";
						return;
					}
					box.textContent = "保存中…";
					try {
						await post("/filmflow/edit", {
							root: current() && current().root,
							src: n.src, line: n.line, whole: !!n.whole || /* 有整份原文就必须整份写回 */ !!n.fileText,
							title: n.title, kind: n.kind, via: n.via,
							/* 2026-12-02：口径节点按 id 认画风元素（它的标题是「口径」，按名字匹配不上） */
							lookElementId: n.lookElementId || "",
							/*
							 * ⚠ 这里**不能**带 itemTitle。
							 * 带了就会走宿主那条"按 `## 标题` 找小节"的分支 ——
							 * 而事实层这种节点的标题是 `# 事实层`（一级），永远找不到 ⇒
							 * 报「文件里找不到 ## 事实层 这一段」（用户 2026-10-22 截图）。
							 * 内联编辑已经有 src/line/whole 三个坐标，够定位了。
							 */
							text,
						});
					box.className = prevClass || "ff-node-bd";
						box.textContent = plainPreview(text) || "空";
						SIG.tree = "";   // 让指纹失效，下一次 load() 会重画
						await load();
					} catch (e) {
						box.className = "ff-node-bd err";
						box.textContent = "没保存成：" + String((e && e.message) || e);
					}
				};
				ta.addEventListener("blur", () => { finish(true); });
				/*
				 * 双保险：canvas 的 pointerdown 会 preventDefault（拖动平移），
				 * 个别情况下 blur 仍可能不触发 —— 直接在 document 上抓"点外面"。
				 */
				const outside = (ev) => { if (!box.contains(ev.target)) { finish(true); } };
				document.addEventListener("mousedown", outside, true);

				ta.addEventListener("keydown", (ev) => {
					if (ev.key === "Escape") { ev.preventDefault(); finish(false); }
					else if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); finish(true); }
				});
			}

			/**
			 * 原地改名（双击标题）。
			 * @param n - 节点
			 * @param tEl - 标题那个 span
			 */
			function startRename(n, tEl) {
				if (tEl.dataset.editing === "1") return;
				tEl.dataset.editing = "1";
				const inp = el("input", "ff-inline-rename");
				inp.value = String(n.title || "");
				const keep = tEl.textContent;
				tEl.textContent = "";
				tEl.append(inp);
				inp.focus();
				inp.select();
				let done = false;
				const finish = async (save) => {
					if (done) return;
					done = true;
					document.removeEventListener("mousedown", outside2, true);
					delete tEl.dataset.editing;
					const title = String(inp.value || "").trim();
					tEl.textContent = keep;
					if (!save || !title || title === String(n.title || "")) return;
					/*
					 * ⚠ 伪节点没有 key（它不是 decl 里的节点）——
					 * 原来这里一律发 `rename`，key 是 undefined ⇒ 宿主报「没有这个节点」
					 * ⇒ load() 一刷新就**变回原名**（用户 2026-10-22 报的现象）。
					 * ⇒ 伪节点走 `renameSection`：改的是文件里那一行 `## 标题`。
					 */
					if (n.pseudo) {
						if (!n.src) return;
						const r = await runStructure({
							type: "renameSection",
							src: n.src,
							title: String(n.title || ""),
							newTitle: title,
						});
						/*
						 * 用户 2026-10-22：「以后也都可以自动同步了吧？」
						 * 宿主会回报**还有哪些文件留着旧名**（leftOld）——
						 * 这里直接问一句"一起换掉吗"，点了就全片替换。
						 *
						 * 为什么不无声自动替换：名字可能只有一两个字（比如「林」），
						 * 无脑替换会误伤「丛林 / 树林」这类词 ⇒ 让人看一眼再点。
						 */
						/*
						 * 宿主**已经自动统一**了（`autoUnified`）——这里只把结果说给人听，
						 * 不再问"要不要替换"（用户 2026-10-22：「我要的是程序自己具备自动统一的功能」）。
						 * 内容是内容、改名是改名：后者确定性替换，不问；前者仍走提案+确认。
						 */
						const au = (r && r.autoUnified) || { total: 0, files: [] };
						if (au.total > 0) {
							showNote("已改名并自动统一：" + String(n.title || "") + " → " + title
								+ "（其它 " + au.files.length + " 个文件共 " + au.total + " 处）", "ok");
						}
						return;
					}
					await runStructure({ type: "rename", key: n.key, title });
				};
				inp.addEventListener("blur", () => { finish(true); });
				const outside2 = (ev) => { if (!tEl.contains(ev.target)) { finish(true); } };
				document.addEventListener("mousedown", outside2, true);
				inp.addEventListener("keydown", (ev) => {
					if (ev.key === "Escape") { ev.preventDefault(); finish(false); }
					else if (ev.key === "Enter") { ev.preventDefault(); finish(true); }
				});
			}


			/**
			 * 模板选择菜单：点 ＋ 之后弹出来，列出模板库里的零件。
			 * @param anchor - 贴哪个按钮弹
			 * @param parent - 父节点（新节点挂在它下面）
			 */
			/**
			 * 在 parent 下建一个子节点。
			 * 2026-11-02 用户：「点人物节点的加号之后，下游自动新建一个看起来完全空白的节点」。
			 * ⇒ 人物·单人建出来是**空标题**，这里顺手进入改名状态，人直接填名字。
			 */
			/*
			 * 建节点这段时间里，＋ 再点也不理（2026-12-10）：
			 * 片场整棵树要等一次 state 才重画，大项目几秒钟；用户看不到任何动静就会
			 * 接着点 ＋ —— 一次点了三下，画布上就多出三个一模一样的空框。
			 */
			let FF_ADDING = false;
			async function addChildUnder(parent, tpl) {
				closeLayer(".ff-tpl");
				if (FF_ADDING) return;
				FF_ADDING = true;
				let r = null;
				try {
					r = await structure({ type: "add", at: parent.key || "", template: tpl.id });
				} finally {
					FF_ADDING = false;
				}
				/* 2026-12-09：元素主体（角色/场景/道具/画风）建出来是空标题，直接进改名 */
				if (!["frame-character", "character-module", "scene-one", "prop-one", "look-one"].includes(String(tpl.id))) return r;
				/*
				 * 按**刚建出来的 key** 找那个节点（宿主返回了 key）。
				 * 绝不退化成"找画布上第一个空标题节点" —— 画布里本来就有空框时，
				 * 改名焦点会落到别人身上，新框就一直空着（用户 2026-12-10 连问三次就是这个）。
				 * 节点要等画布重画才进 DOM（几秒），所以盯着它出现，最多等 30 秒。
				 */
				const key = String((r && r.key) || "");
				if (!key) return r;
				const sel = '.ff-node[data-ffkey="' + key.replace(/"/g, '\\"') + '"]';
				const openRename = () => {
					const nodeEl = document.querySelector(sel);
					const tEl = nodeEl && nodeEl.querySelector(".ff-node-t");
					if (!tEl) return false;
					if (!tEl.querySelector(".ff-inline-rename")) tEl.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
					return true;
				};
				if (!openRename()) {
					const timer = setInterval(() => { if (openRename()) clearInterval(timer); }, 300);
					setTimeout(() => clearInterval(timer), 30000);
				}
				return r;
			}

			/**
			 * 从角色库取角色（2026-12-09）：选一张卡，复制一份进这部片。
			 * 弹在 ＋ 按钮旁边（不要居中），列表只有缩略图 + 名字，不放说明文字。
			 */
			async function openCardPicker(parent, anchor) {
				closeLayer(".ff-tpl");
				let items = [];
				try {
					const j = await (await fetch("/filmflow/library?action=list&t=" + Date.now(), { cache: "no-store", headers: { accept: "application/json" } })).json();
					items = (j && j.items) || [];
				} catch { items = []; }

				const layer = el("div", "ff-tpl");
				layer.append(el("div", "ff-tpl-hd", "角色库"));
				const box = el("div", "ff-tpl-list");
				layer.append(box);

				for (const c of items) {
					const b = el("button", "ff-tpl-it ff-cardpick");
					const im = cardCoverOf(c);
					if (im && im.file) {
						const img = el("img", "ff-cardpick-im");
						img.src = "/filmflow/library?action=file&id=" + encodeURIComponent(c.id) + "&f=" + encodeURIComponent(String(im.file));
						img.loading = "lazy";
						img.alt = "";
						b.append(img);
					}
					b.append(el("span", null, String(c.name || c.id)));
					b.addEventListener("click", async (ev) => {
						ev.stopPropagation();
						closeLayer(".ff-tpl");
						try {
							await post("/filmflow/library", { action: "use", root: activeRoot(), at: parent.key || "", cardId: c.id });
							await load();
						} catch (e) {
							showNote("取角色失败：" + String((e && e.message) || e), "warn");
						}
					});
					box.append(b);
				}
				if (!items.length) box.append(el("div", "ff-tpl-empty", "角色库是空的"));

				/* 贴 ＋ 按钮（取不到尺寸就退回父节点），跟模板菜单同一套定位 */
				let r = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
				if (!r || !r.width || !r.height) {
					const host = anchor && anchor.closest ? anchor.closest(".ff-node") : null;
					r = host ? host.getBoundingClientRect() : null;
				}
				if (r) {
					layer.style.left = Math.max(8, Math.min(r.right + 6, window.innerWidth - 230)) + "px";
					layer.style.top = Math.max(8, Math.min(r.top, window.innerHeight - 120)) + "px";
				} else {
					layer.style.left = Math.max(8, window.innerWidth - 240) + "px";
					layer.style.top = "64px";
				}
				document.body.append(layer);
				setTimeout(() => {
					const close = (ev) => {
						if (ev && ev.target && ev.target.closest && ev.target.closest(".ff-tpl")) return;
						closeLayer(".ff-tpl");
						document.removeEventListener("mousedown", close, true);
					};
					document.addEventListener("mousedown", close, true);
				}, 0);
			}

			/**
			 * 从画风库取一套画风（2026-12-09）：选一套，复制进这部片（口径 + 参考图）。
			 * 弹在 ＋ 按钮旁边，列表只有缩略图 + 名字。
			 */
			async function openStylePicker(parent, anchor) {
				closeLayer(".ff-tpl");
				let items = [];
				try {
					const j = await (await fetch("/filmflow/style-library?action=list&t=" + Date.now(), { cache: "no-store", headers: { accept: "application/json" } })).json();
					items = (j && j.items) || [];
				} catch { items = []; }

				const layer = el("div", "ff-tpl");
				layer.append(el("div", "ff-tpl-hd", "画风库"));
				const box = el("div", "ff-tpl-list");
				layer.append(box);
				for (const c of items) {
					const b = el("button", "ff-tpl-it ff-cardpick");
					const im = (Array.isArray(c.images) ? c.images : [])[0];
					if (im && im.file) {
						const img = el("img", "ff-cardpick-im");
						img.src = "/filmflow/style-library?action=file&id=" + encodeURIComponent(c.id) + "&f=" + encodeURIComponent(String(im.file));
						img.loading = "lazy";
						img.alt = "";
						b.append(img);
					}
					b.append(el("span", undefined, String(c.name || c.id)));
					b.addEventListener("click", async (ev) => {
						ev.stopPropagation();
						closeLayer(".ff-tpl");
						try {
							await post("/filmflow/style-library", { action: "use", root: activeRoot(), at: parent.key || "", cardId: c.id });
							await load();
						} catch (e) {
							showNote("取画风失败：" + String((e && e.message) || e), "warn");
						}
					});
					box.append(b);
				}
				if (!items.length) box.append(el("div", "ff-tpl-empty", "画风库是空的"));
				let r = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
				if (!r || !r.width || !r.height) {
					const host = anchor && anchor.closest ? anchor.closest(".ff-node") : null;
					r = host ? host.getBoundingClientRect() : null;
				}
				if (r) {
					layer.style.left = Math.max(8, Math.min(r.right + 6, window.innerWidth - 230)) + "px";
					layer.style.top = Math.max(8, Math.min(r.top, window.innerHeight - 120)) + "px";
				} else {
					layer.style.left = Math.max(8, window.innerWidth - 240) + "px";
					layer.style.top = "64px";
				}
				document.body.append(layer);
				setTimeout(() => {
					const close = (ev) => {
						if (ev && ev.target && ev.target.closest && ev.target.closest(".ff-tpl")) return;
						closeLayer(".ff-tpl");
						document.removeEventListener("mousedown", close, true);
					};
					document.addEventListener("mousedown", close, true);
				}, 0);
			}

			async function openTplMenu(anchor, parent, at) {
				closeLayer(".ff-tpl");
				let list = TPL_CACHE;
				if (!list || !ROLE_RULES) {
					try {
						const j = await (await fetch("/filmflow/templates")).json();
						list = (j && j.templates) || [];
						ROLE_RULES = (j && j.roles) || ROLE_RULES;
					} catch { list = list || []; }
					TPL_CACHE = list;
				}
				/*
				 * ★ 下位白名单（R57）：宿主在 state 里给每个节点算好了 `canAdd`
				 * （= 模板 children ∩ 角色法定 ∩ 身份法定），菜单只按它过滤。
				 *
				 * 为什么不在浏览器里再算一遍：算一遍就有第二种口径。现在
				 * 菜单 = 落盘校验 = agent 提案校验，读的是 node-rules 的同一张表。
				 * 顶层（nodeRole=root）没有节点对象，用宿主下发的 roles.rootCanAdd。
				 */
				const parentRole = String(parent.nodeRole || "root");
				const allowed = ROLE_RULES && ROLE_RULES.menu && ROLE_RULES.menu[parentRole];
				const legalRole = Array.isArray(allowed)
					? list.filter((t) => allowed.includes(String(t.role || "other")))
					: list;
				const rootAdd = (() => {
					try { const p = current(); return p && Array.isArray(p.rootCanAdd) ? p.rootCanAdd : null; } catch { return null; }
				})();
				const canAdd = Array.isArray(parent.canAdd)
					? parent.canAdd
					: (parentRole === "root" ? (rootAdd || (ROLE_RULES && Array.isArray(ROLE_RULES.rootCanAdd) ? ROLE_RULES.rootCanAdd : null)) : null);
				const legal = Array.isArray(canAdd)
					? list.filter((t) => canAdd.includes(String(t.id)))
					: legalRole;
				/*
				 * 只有一个合法下位时，＋ **直接建**，不弹菜单。
				 * 2026-12-09 例外：人物 / 画风 要弹菜单 —— 两个选项：新建 / 从库里取。
				 */
				if (legal.length === 1 && !["character", "look"].includes(String(parent.template || ""))) {
					void addChildUnder(parent, legal[0]);
					return;
				}

				const menu = el("div", "ff-tpl");
				/*
				 * 标题：节点名字 → 「未命名」。
				 * 绝不回落到内部 key（用户 2026-12-10：「名字叫做 SC 又是什么意思」——
				 * 空标题节点的 key 是 sc/lk/p，不能当人名给用户看）；也不拿模板名凑，
				 * 那会让一个还没起名的框看起来像叫「单个场景」。
				 */
				const parentLabel = String(parent.title || "").trim() || "未命名";
				menu.append(el("div", "ff-tpl-hd",
					parentRole === "root" ? "在项目顶层新建一个节点" : "在「" + parentLabel + "」下面新建"));

				/*
				 * 搜索 + 平铺（2026-10-29 story/board 分组撤掉）。
				 * 不再按 group 分「故事组/分镜组」；用搜索 + 角色过滤即可。
				 */
				const search = el("input");
				search.className = "ff-tpl-search";
				search.placeholder = "搜索模板…";
				menu.append(search);

				/*
				 * ★ 自定义节点（R58，用户 2026-10-30 定的流程）：
				 *   点它 → 把"在这个父节点下要建新节点"的上下文送进对话 →
				 *   agent 主动问「想建什么节点？」→ 用户描述 → agent 设计并调
				 *   filmflow_template_save 存进模板库（并挂到这一步下面）。
				 * 这里不弹表单：节点由 agent 写，人只负责说需求。
				 */
				const custom = el("button", "ff-tpl-it ff-tpl-custom", "✎ 自定义节点…");
				custom.title = "自定义节点";
				custom.addEventListener("click", (ev) => {
					ev.stopPropagation();
					closeLayer(".ff-tpl");
					const where = parentRole === "root" ? "项目顶层" : "「" + (String(parent.title || "").trim() || "未命名") + "」";
					const text = [
						"（片厂）我在 " + where + " 点了「自定义节点」，想在这里加一个新节点。",
						"项目：" + activeRoot(),
						"父节点：" + (String(parent.title || "").trim() || "（顶层）"),
						"请先只回一句「想建什么节点？」，然后按宪法 §九 一步一步问清楚；现有节点能干的活先建议复用，别硬造。",
						"定下来后用 filmflow_template_save 存进模板库，并挂在这一步下面。",
					].join("\n");
					post("/filmflow/say", { root: activeRoot(), text }).catch(() => { /* 叫不醒就算了，别弹错 */ });
				});
				/* 人物容器下只能建「角色模块」（2026-12-09 用户：「不应该只能建人物模块吗」）：
				 * 不给「自定义节点」这种别的口子。 */
				const parentTpl = String((parent && parent.template) || "");
				if (!["character", "frame-character", "character-module", "scene-one", "prop-one", "look-one"].includes(parentTpl)) menu.append(custom);

				/*
				 * 人物 ＋ 的第二个选项（2026-12-09 用户）：「新建人物」和「直接使用角色库里面的某个角色」。
				 * 取卡 = 复制一份进这部片（文字块 + 参考图 + 音色），见宿主 /filmflow/library action=use。
				 */
				if (parentTpl === "character") {
					const fromLib = el("button", "ff-tpl-it", "从角色库取…");
					fromLib.title = "从角色库取";
					fromLib.addEventListener("click", (ev) => {
						ev.stopPropagation();
						void openCardPicker(parent, anchor);
					});
					menu.append(fromLib);
				}

				/* 画风容器 ＋ 的第二个选项（2026-12-09）：新建画风 / 从画风库取 */
				if (parentTpl === "look") {
					const fromStyleLib = el("button", "ff-tpl-it", "从画风库取…");
					fromStyleLib.title = "从画风库取";
					fromStyleLib.addEventListener("click", (ev) => {
						ev.stopPropagation();
						void openStylePicker(parent, anchor);
					});
					menu.append(fromStyleLib);
				}

				const listBox = el("div", "ff-tpl-list");
				menu.append(listBox);

				const renderList = (kw) => {
					listBox.innerHTML = "";
					const q = String(kw || "").trim().toLowerCase();
					const hit = legal
						.filter((t) => !q
							|| String(t.title || "").toLowerCase().includes(q)
							|| String(t.note || "").toLowerCase().includes(q));
					/*
					 * 剪辑节点（2026-12-04 用户：「应该从分镜脚本节点后面新建」）：
					 * 它不是节点、不在模板库里，所以单独挂一项。开/关写 project.json 的 clip 标记。
					 */
					const isSb = String(parent.template || "") === "storyboard";
					const sbHit = isSb && (!q || "剪辑".includes(q) || q.includes("剪辑") || "剪辑节点".includes(q));
					if (sbHit) {
						/* 用画布显示的那部（current），不用 S.current —— 切换项目时有延迟 */
						const cur = (() => { try { return current(); } catch { return null; } })() || {};
						const on = cur.clip === true;
						const b = el("button", "ff-tpl-it", on ? "✓ 剪辑节点" : "剪辑节点");
						b.title = on
							? "关闭剪辑节点"
							: "在分镜脚本后面建一块剪辑区：导入分镜 → 排轨道 → 出片 → 导 EDL";
						b.addEventListener("click", (ev) => {
							ev.stopPropagation();
							closeLayer(".ff-tpl");
							void structure({ type: "clip", value: !on });
						});
						listBox.append(b);
					}
					if (!hit.length) {
						if (!sbHit) listBox.append(el("div", "ff-tpl-empty", legal.length ? "没有匹配的模板" : "这个节点下面不能再挂别的节点"));
						return;
					}
					for (const t of hit) {
						/* 人物 / 画风 ＋ 里的第一条读作「新建…」，跟旁边「从…库取」正好是一对 */
						const label = parentTpl === "character" && (String(t.id) === "frame-character" || String(t.id) === "character-module")
							? "新建角色"
							: (parentTpl === "look" && String(t.id) === "look-one"
								? "新建画风"
								: ((t.kind === "media" ? (t.mediaType === "video" ? "🎬 " : t.mediaType === "audio" ? "🔊 " : "🖼 ") : "") + (t.title || t.id)));
						const b = el("button", "ff-tpl-it", label);
						if (t.note) b.title = t.note;
						b.addEventListener("click", (ev) => {
							ev.stopPropagation();
							void addChildUnder(parent, t);
						});
						listBox.append(b);
					}
				};
				renderList("");
				search.addEventListener("input", () => renderList(search.value));
				/*
				 * 菜单定位：
				 *   · 右键发起（at 给了坐标）→ 贴在鼠标位置；
				 *   · 点 ＋ 发起 → 贴在按钮旁边。按钮是"悬停才显示"的元素，取不到尺寸时
				 *     （display:none、或被合成事件触发）退回**父节点**的矩形，别把它甩到屏幕左上角。
				 */
				if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) {
					menu.style.left = Math.max(8, Math.min(at.x + 2, window.innerWidth - 250)) + "px";
					menu.style.top = Math.max(8, Math.min(at.y + 2, window.innerHeight - 120)) + "px";
				} else {
					let r = anchor.getBoundingClientRect();
					if (!r.width || !r.height) {
						const host = anchor.closest(".ff-node");
						if (host) r = host.getBoundingClientRect();
					}
					menu.style.left = Math.max(8, Math.min(r.right + 6, window.innerWidth - 250)) + "px";
					menu.style.top = Math.max(8, Math.min(r.top, window.innerHeight - 120)) + "px";
				}
				document.body.append(menu);
				setTimeout(() => {
					/*
					 * ★ 点菜单外面关掉 —— 但**点在菜单里面不能关**。
					 *
					 * 原来的写法对任何 mousedown 都关，于是真实鼠标点击的顺序是
					 *   mousedown（菜单被移除）→ mouseup → click（已经没这个按钮了）
					 * ⇒ 用户点菜单项**永远没反应**（我之前的自动化测试直接派发 click，绕过了 mousedown，
					 *   所以一直测不出来 —— 这是这轮的教训：测点击必须发完整事件序列）。
					 */
					const close = (ev) => {
						if (ev && ev.target && ev.target.closest && ev.target.closest(".ff-tpl")) return;
						closeLayer(".ff-tpl");
						document.removeEventListener("mousedown", close, true);
					};
					document.addEventListener("mousedown", close, true);
				}, 0);
			}

			/**
			 * 发一次结构操作，成功就重拉状态（画布自己会重画）。
			 *
			 * 失败时把宿主的话**原样**贴出来 —— 比如"有 2 个节点依赖它，不能直接删"，
			 * 那句话是给人看的，别翻译成"删除失败"。
			 * @param op - 结构操作
			 */
			/**
			 * 画布**正在显示**的那部片的根目录。
			 *
			 * ⚠ 不能用 `S.current`：它是宿主记的"当前片"，项目菜单点进来以后要等一次
			 * `/filmflow/select` 回来才更新。中间这段时间里画布已经显示新片、`S.current`
			 * 还是上一部 —— 这时候加节点会加进**上一部片**（2026-12-07 实测：点进空项目
			 * 「右键测试」，右键建「空白节点」，节点落到「测试6」里）。
			 * `current()` 按 wantRoot / 上次看的 / S.current 的顺序解析，正是画布显示的那部。
			 */
			function activeRoot() {
				try {
					const p = current();
					if (p && p.root) return String(p.root);
				} catch { /* 忽略 */ }
				return String((S && S.current) || wantRoot || "");
			}

			async function structure(op) {
				if (!activeRoot()) return;
				/*
				 * 删除不可逆，先确认一次。
				 *
				 * 用**自己的确认条**而不是 `confirm()`：原生弹窗在无头浏览器里
				 * 根本关不掉（我自己的验证脚本会卡死），而且风格跟这套界面不搭。
				 */
				if (op.type === "delete") {
					const n = findIn(S, op.key);
					const label = n ? (n.no ? n.no + " " : "") + n.title : op.key;
					/*
					 * 删除的二次机会（用户 2026-10-22：「删除节点不成功」）。
					 *
					 * 宿主有护栏：**被别的节点依赖时不许删**（删了下游的依据就悬空了）。
					 * 但护栏拒绝时，界面原来只在顶栏挤一行小字，用户只会觉得"删不掉"。
					 * ⇒ 第一次删被拒 → 再弹一次"强制删除"，让人明确选择。
					 */
					askConfirm("删掉「" + label + "」？有下游依赖时会被拒绝。", async () => {
						const r = await runStructure({ type: "delete", key: op.key });
						if (r && r.ok) return;
						askConfirm(
							"「" + label + "」被别的节点依赖，不能直接删。要**强制删除**吗？（会同时断开那些节点对它的依赖）",
							() => runStructure({ type: "delete", key: op.key, force: true }),
							"强制删除",
						);
					});
					return;
				}
				/* 必须把宿主的结果**返回出去**：调用方要按 r.key 找刚建出来的那个节点
				 * （2026-12-10 的空标题框就是这么来的 —— 这里吞掉了 key，改名只能瞎找）。 */
				return await runStructure(op);
			}

			/** 真的发请求（删除的确认之后走这里）。返回宿主结果，失败返回 undefined。 */
			/** 把某个节点的悬浮按钮钉成常显（挪完之后用，见 runStructure 里的说明）。 */
			let PIN_KEY = "";
			const pinOps = (k) => {
				try {
					for (const x of document.querySelectorAll(".ff-node.ops-on")) x.classList.remove("ops-on");
					const want = String(k || "").replace(/"/g, '\\"');
					if (!want) return;
					const n2 = document.querySelector('.ff-node[data-ffkey="' + want + '"]');
					if (n2) { n2.classList.add("ops-on"); PIN_KEY = want; }
				} catch { /* 忽略 */ }
			};

			/* 鼠标一离开那一格就取消钉住（不然按钮一直亮着，看着像选中态） */
			try {
				document.addEventListener("mousemove", (ev) => {
					const kept = ev.target && ev.target.closest && ev.target.closest(".ff-node.ops-on");
					if (kept) return;
					for (const x of document.querySelectorAll(".ff-node.ops-on")) x.classList.remove("ops-on");
					PIN_KEY = "";
				}, true);
			} catch { /* 忽略 */ }
			async function runStructure(op) {
				const root0 = activeRoot();
				if (!root0) return undefined;
				/*
				 * 人物卡（2026-12-08）没有 project.json，结构操作走角色库：
				 * 「＋块」= 追加 `## 文字块`，小节改名 = 改 md 标题，模块标题改名 = 改卡名。
				 */
				if (root0.startsWith("card:")) {
					const id = root0.slice(5);
					try {
						if (op && op.type === "appendSection") {
							const r = await post("/filmflow/library", { action: "appendSection", id, title: op.title || "新文字块" });
							showNote("已加文字块：「" + String((r && r.section) || "") + "」", "ok");
						} else if (op && op.type === "renameSection") {
							await post("/filmflow/library", { action: "renameSection", id, title: String(op.title || ""), newTitle: String(op.newTitle || "") });
						} else if (op && op.type === "rename") {
							await post("/filmflow/library", { action: "save", card: { id, name: String(op.title || "") } });
						} else {
							showNote("卡片上不支持这个结构操作");
							return undefined;
						}
						SIG.tree = "";
						await load();
						return { ok: true };
					} catch (e) {
						showNote("没改成：" + String((e && e.message) || e));
						return undefined;
					}
				}
				let r;
				try {
					r = await post("/filmflow/structure", { root: root0, op });
				} catch (e) {
					showNote("结构没改成：" + String((e && e.message) || e));
					return undefined;
				}
				if (r && r.ok === false) {
					showNote("结构没改成：" + r.error);
					return undefined;
				}
				/* 已经在最前/最后：宿主返回 moved:false —— 以前一个字都不提示，看起来就是"按钮没反应" */
				if (r && r.moved === false) showNote(String(r.reason || "没挪动"));
				const movedOne = !!(op && op.type === "move" && r && r.moved !== false);
				hideNote();
				try { SIG.tree = ""; } catch { /* 忽略 */ }
				await load();
				/*
				 * ★ 2026-11-15：挪完把这一格的 ↑↓ 钉住（.ff-node.ops-on 这条 CSS 早就有，只是没人用）。
				 * 画布是整棵重画的，重画后浏览器不再补 mouseover ⇒ 鼠标没动、按钮已"消失"，
				 * 再点同一位置就落空 —— 这就是"调整位置的按键有时候不太有效"的真正来源。
				 * 必须放在 await load() **之后**（在之前会被这次重画抹掉，实测过）。
				 */
				if (movedOne) {
					pinOps(String(op.key || ""));
					showNote("已" + (op.dir === "up" ? "上移" : "下移") + " 1 位", "ok");
				}
				return r;
			}

			/**
			 * 一句确认 + 两个按钮（替掉原生 confirm）。
			 * @param text - 问什么
			 * @param onYes - 点「确定」之后做什么
			 */
			function askConfirm(text, onYes, yesText) {
				closeLayer(".ff-confirm");
				const box = el("div", "ff-confirm");
				box.append(el("div", "ff-confirm-tx", text));
				const row = el("div", "ff-confirm-row");
				const no = el("button", "ff-btn", "取消");
				const yes = el("button", "ff-btn w", String(yesText || "删除"));
				no.addEventListener("click", (ev) => { ev.stopPropagation(); closeLayer(".ff-confirm"); });
				yes.addEventListener("click", (ev) => {
					ev.stopPropagation();
					closeLayer(".ff-confirm");
					onYes();
				});
				row.append(no, yes);
				box.append(row);
				box.style.left = Math.round(window.innerWidth / 2 - 140) + "px";
				box.style.top = "96px";
				document.body.append(box);
			}

			/** 在状态树里按 key / 编号找一个节点。 */
			function findIn(state, key) {
				/* 同上：按**画布显示的那部**找，不按 S.current（切换项目时有延迟） */
				const cur = (() => { try { return current(); } catch { return null; } })();
				const p = (cur && cur.root)
					? cur
					: (state.projects || []).find((x) => x.root === state.current);
				if (!p) return null;
				let hit = null;
				const walk = (n) => {
					if (hit) return;
					if (String(n.key) === String(key) || String(n.no) === String(key)) { hit = n; return; }
					for (const c of n.children || []) walk(c);
				};
				for (const s of p.stages || []) walk(s);
				return hit;
			}

			/** 一个子树（节点 + 它的子列）。 */
			function branch(n) {
				const wrap = el("div", "ff-tree");
				// 媒体节点走自己的渲染（缩略图 + 生成按钮）；其余照旧
				wrap.append(String(n.kind || "") === "media" ? mediaNodeEl(n) : nodeEl(n));
				/*
				 * ★ 文件里的小节 = **伪节点**（用户 2026-10-21 的定稿）：
				 *   「内容不要显示在节点标题下面，要像子节点一样展开在下游
				 *     （只是说布局上像独立的子节点，但从功能上并不是完全独立的，
				 *      都是依赖它们上游的"人物"来声明节点里面的内容是人物的名称）」
				 *
				 * ⇒ 布局上照子节点画（所以它们在下游单独成一列）；
				 *   功能上不独立：没有 ＋/✕、不能单独增删，改它等于改**上游那份文件**的对应小节。
				 */
				/*
				 * ★ 三种节点（用户 2026-10-22 定的）：
				 *   · 成品节点 aggregate  —— 它是**写完的成品**，内容整段显示在它自己身上；
				 *     从它这里剥离出来的东西才是它的下游（真节点，走 children）。
				 *     例：「事实层」是成品；从事实层拆出去的分析才挂在它下游。
				 *   · 下游节点 downstream —— 它的内容天然是一条条的（人名、每条设定、每段提示词），
				 *     这些条目在画布上摊成**伪节点**。
				 *   · 伪节点 pseudo —— 下游节点内容的一条，看着像节点，实际属于上游那份文件。
				 */
				const isAggregate = String(n.kind || '') === 'aggregate';
				/*
				 * 「只列名字」的节点（人物）—— 条目卡片只显示名字，不显示空壳。
				 *
				 * 原来只认 project.json 上的 `items:"title"`，但 10-28 之前建的片子没写这个字段，
				 * 于是「人物」下每人一张空卡「（空 · 点我写）」（用户 2026-10-29 截图里那一片空白）。
				 * 这里加一条兜底：形态只声明了一个 title 字段 = 这个节点本来就只装名字。
				 */
				const nameOnly = String(n.items || '') === 'title'
					|| (!!n.shape && Array.isArray(n.shape.fields)
						&& n.shape.fields.length === 1
						&& String((n.shape.fields[0] || {}).key || '') === 'title');
				/*
				 * ★ 顺序（2026-10-29 修）：**自己的条目排在真子节点前面**。
				 *
				 * 原来是 `[...children, ...自己的条目]`。容器节点（人物、服装、事实层）两样都有，
				 * 于是它自己的条目被排到所有子分支的**后面** —— 子分支很高，条目就被挤到
				 * 整列的最低端，看起来像挂在最后一个子节点（鞋）下面（用户 2026-10-29 截图：
				 * 「逻辑还是乱的啊」）。
				 * ⇒ 条目先排，跟父节点贴着；再排真子节点。
				 */
				const kids = [
					...(isAggregate ? [] : (n.content || []).map((c) => ({ ...c, pseudo: true, onlyTitle: nameOnly }))),
					...(n.children || []),
				];
				if (!kids.length) return wrap;

				/**
				 * 把子节点放进一列。
				 *
				 * 网格档（GRID，默认关）下：**连续的 2 个以上媒体节点**合成一个横向网格行，
				 * 其余节点照旧一人一行 —— 不改它们的手感，只给资产腾地方。
				 * @param col 目标列
				 * @param list 子节点数组
				 */
				const appendKids = (col, list) => {
					if (!GRID) {
						for (const kk of list) col.append(branch(kk));
						return;
					}
					let run = [];
					const flush = () => {
						if (run.length >= 2) {
							const row = el("div", "ff-tree");
							const grid = el("div", "ff-media-grid");
							for (const m of run) grid.append(mediaNodeEl(m, { grid: true }));
							row.append(grid);
							col.append(row);
						} else {
							for (const m of run) col.append(branch(m));
						}
						run = [];
					};
					for (const kk of list) {
						if (String(kk.kind || "") === "media") run.push(kk);
						else { flush(); col.append(branch(kk)); }
					}
					flush();
				};

				/*
				 * 2026-12-02 用户：「不要有收起功能」。
				 *
				 * 原来子节点超过 12 个就只画一个「▶ N 个下级（点开）」开关，点开才展开、
				 * 展开后还能「▼ 收起」。用户不要这个 —— **下级一律全画出来**，
				 * 画布小了就自己滚/自己缩，不拿"藏起来"换版面。
				 */
				const col = el("div", "ff-kids");
				appendKids(col, kids);
				wrap.append(col);
				return wrap;
			}

			/**
			 * 量出每个子列"花括号两臂该落在哪儿"，写进 CSS 变量。
			 *
			 * 为什么必须量：括号两臂要落在**首/末子节点的中心**。
			 * 而每个子节点是一个 `.ff-tree`，它的高度 = max(自己的节点, 自己的子树) ——
			 * 子树高的那个（比如「1 设计故事」下面挂着 1.1~1.5），
			 * 盒子中心远低于顶部。写死 `top:9px` 会让括号整体偏上、跟节点对不上 ✗
			 *
			 * 用 `offsetTop / offsetHeight`（布局像素，不受画布缩放影响），
			 * 父节点自己的中心正好是子列的 50%（`.ff-tree` 是 `align-items:center`）。
			 * @param scope - 树所在的容器
			 */
			/*
			 * 画导线（SVG，不是 CSS 伪元素）。
			 *
			 * 参考图（用户 2026-10-23 给的 WPS 脑图）：**只有一种线，而且所有线都连着**：
			 *   父节点右侧出线 ── 竖直主干 ─┬── 短横线 → 子节点1
			 *                                ├── 短横线 → 子节点2
			 *                                └── 短横线 → 子节点3
			 *   主干两端在首/尾子节点处**圆角收口**，中间每个子节点都从主干分一条短横线出去。
			 *
			 * 为什么不用 CSS 伪元素：位置要靠百分比猜，节点一胖一瘦就接不上（我踩过：
			 * 线断了、还有孤立短线）。这里全部用**量出来的真实坐标**画一条 path，
			 * 数学上不可能错位。缩放画布时用 non-scaling-stroke 保持线宽不变。
			 */
			/**
			 * 把表格节点钉到总节点左边（D39）。画布不许拖，位置全由布局算：
			 * 左缘 = 总节点左缘 - 表格宽 - 28，顶 = 总节点顶（与标题行对齐）。
			 * @returns {{table: Element, root: Element}|null}
			 */
			function placeRight(world) {
				const top = world.querySelector(":scope > .ff-tree");
				if (!top) return null;
				const s = VIEW.s || 1;
				const wr = world.getBoundingClientRect();
				const box = (elx) => {
					const r = elx.getBoundingClientRect();
					return { l: (r.left - wr.left) / s, r: (r.right - wr.left) / s, t: (r.top - wr.top) / s, b: (r.bottom - wr.top) / s, w: r.width / s, h: r.height / s };
				};
				/*
				 * ★ 2026-12-02 第一次跑出来的坑：`.ff-world > .ff-tree` 是块级、会随 world 变宽，
				 * 用 top 的盒子算"内容右缘"会和 world 宽度互相追（每次重画世界宽 +855px，
				 * 最后 23766px、缩放 0.2）。⇒ 只认树里**真正的内容**：root 节点 + 子列。
				 */
				const tb = (() => {
					const parts = [...top.children].map(box).filter((p) => p.w > 0 || p.h > 0);
					if (!parts.length) return box(top);
					const l = Math.min(...parts.map((p) => p.l));
					const r = Math.max(...parts.map((p) => p.r));
					const t2 = Math.min(...parts.map((p) => p.t));
					const b2 = Math.max(...parts.map((p) => p.b));
					return { l, r, t: t2, b: b2, w: r - l, h: b2 - t2 };
				})();
				const GAP_T = 130;
				const GAP_E = 90;
				const out = { table: null, edit: null };
				const tbl = world.querySelector(".ff-node.tbl");
				if (tbl) {
					if (tbl.style.position !== "absolute") {
						tbl.style.position = "absolute";
						tbl.style.zIndex = "2";
						tbl.style.left = "0px";
						tbl.style.top = "0px";
					}
					const cur = box(tbl);
					const wantL = tb.r + GAP_T;
					const wantT = Math.max(tb.t, tb.t + (tb.h - cur.h) / 2);
					tbl.style.left = (parseFloat(tbl.style.left || "0") + (wantL - cur.l)).toFixed(1) + "px";
					tbl.style.top = (parseFloat(tbl.style.top || "0") + (wantT - cur.t)).toFixed(1) + "px";
					out.table = box(tbl);
				}
				const edit = world.querySelector(".ff-node.edit");
				if (edit) {
					const wrap = edit.closest(".ff-tree") || edit;
					if (wrap.style.position !== "absolute") {
						wrap.style.position = "absolute";
						wrap.style.zIndex = "1";
						wrap.style.left = "0px";
						wrap.style.top = "0px";
					}
					edit.dataset.farRight = "1";
					const cur = box(wrap);
					const base = out.table || tb;
					const wantL = base.r + GAP_E;
					const midT = out.table ? out.table.t + out.table.h / 2 : tb.t + tb.h / 2;
					const wantT = Math.max(tb.t, midT - cur.h / 2);
					wrap.style.left = (parseFloat(wrap.style.left || "0") + (wantL - cur.l)).toFixed(1) + "px";
					wrap.style.top = (parseFloat(wrap.style.top || "0") + (wantT - cur.t)).toFixed(1) + "px";
					out.edit = box(wrap);
				}
				const maxR = Math.max(tb.r, out.table ? out.table.r : 0, out.edit ? out.edit.r : 0);
				const maxB = Math.max(tb.b, out.table ? out.table.b : 0, out.edit ? out.edit.b : 0);
				world.style.width = Math.ceil(maxR + 40) + "px";
				world.style.height = Math.ceil(maxB + 40) + "px";
				return out;
			}

			function drawConnectors(world) {
				const NS = "http://www.w3.org/2000/svg";
				const old = world.querySelector("svg.ff-lines");
				if (old) old.remove();

				const wr = world.getBoundingClientRect();
				const W = world.scrollWidth;
				const H = world.scrollHeight;
				if (!W || !H) return;
				const svg = document.createElementNS(NS, "svg");
				svg.setAttribute("class", "ff-lines");
				svg.setAttribute("width", String(W));
				svg.setAttribute("height", String(H));
				svg.setAttribute("viewBox", "0 0 " + W + " " + H);
				svg.setAttribute("aria-hidden", "true");

				/*
				 * ★ 坐标要换算回 **world 的布局坐标**（2026-10-28 修的渲染 bug）。
				 *
				 * world 上有 `transform: translate(...) scale(VIEW.s)`；getBoundingClientRect()
				 * 返回的是**缩放后**的屏幕像素，而 SVG 画在 world 里面、坐标系是缩放前的布局像素。
				 * 直接把屏幕坐标塞进去 ⇒ 等于把缩放算了两次，倍数越小线越往左上缩，
				 * 看起来就是"导线飘在左边、跟节点对不上"（用户截图那个样子）。
				 * ⇒ 所有相对坐标统一除以当前缩放。
				 */
				const s = VIEW.s || 1;
				const rel = (el) => {
					const r = el.getBoundingClientRect();
					return { l: (r.left - wr.left) / s, r: (r.right - wr.left) / s, t: (r.top - wr.top) / s, b: (r.bottom - wr.top) / s };
				};
				/*
				 * 表格钉在总节点左边（用户 2026-11-05：「表格的位置将单独固定在总节点的左边，
				 * 由一根导线连接，无论其在画布上的建立时间」；画布**不许手动拖动**，全靠布局算）。
				 * 挂在 drawConnectors 开头：每次重画布局都重新算，与建立顺序无关。
				 */

				/*
				 * 导线 = 一棵**完整的树**，节点坐在线上（用户 2026-10-23 定的最终形态）：
				 *
				 *   每个节点：底边一条横线，从「喂它的那根竖线」一直延伸到「喂它孩子的那根竖线」；
				 *   叶子节点：横线到自己右边缘为止；
				 *   有孩子的节点：横线延伸到右侧 GAP 处的竖线，竖线跨它的第一个到最后一个孩子的底边；
				 *   递归下去 —— 所有横线竖线首尾相接，整张图是一棵连通的树。
				 */
				const GAP = 10;
				const RAD = 6;                     // 括号转角半径（参考图那种圆角）
				const arcs = [];
				const addArc = (seg, fromKey, toKey) => {
					const p = document.createElementNS(NS, "path");
					p.setAttribute("d", seg);
					p.setAttribute("class", "ff-arc");
					p.style.stroke = "var(--ff-line)";
					p.setAttribute("stroke-width", "1.2");
					p.setAttribute("stroke-opacity", "0.85");
					p.setAttribute("fill", "none");
					p.setAttribute("stroke-linecap", "round");
					p.setAttribute("stroke-linejoin", "round");
					p.setAttribute("vector-effect", "non-scaling-stroke");
					if (fromKey) p.dataset.from = String(fromKey);
					if (toKey) p.dataset.to = String(toKey);
					arcs.push(p);
					return p;
				};

				/*
				 * ★ 2026-10-30 按用户参考图重画（思维导图标准形态）：
				 *
				 *   父节点 ──横线──┐ ← 接在竖线**中间**
				 *                  │
				 *        ┌─────────┘（圆角）
				 *        ├── 子 1（各自从**垂直中心**接一小段，竖线止于最后一个孩子的中心）
				 *        ├── 子 2
				 *        └─────────┐（圆角）
				 *                  │
				 *
				 * 用户：「参考图2是正确示范」；「横线不要穿过节点」→ 每段横线**在节点边界外
				 * 2px 处收住**，不进节点；「尽头竖线不要多最后一条横线」→ 竖线正好止于
				 * 最后一个孩子的中心，用圆角收口。
				 */
				/* 统一弧线：水平进出的三次贝塞尔（2026-12-02 全部导线一种款式） */
				const arcPath = (x1, y1, x2, y2) => {
					const dx = Math.max(26, Math.abs(x2 - x1) * 0.45);
					return "M " + x1.toFixed(1) + " " + y1.toFixed(1)
						+ " C " + (x1 + dx).toFixed(1) + " " + y1.toFixed(1)
						+ " " + (x2 - dx).toFixed(1) + " " + y2.toFixed(1)
						+ " " + x2.toFixed(1) + " " + y2.toFixed(1);
				};
				const walk = (tree) => {
					const node = tree.querySelector(":scope > .ff-node");
					if (!node) return;
					const nr = rel(node);
					/*
					 * ★ 接线高度 = **标题那一行的垂直中心**（2026-10-30 第 4 版）。
					 *
					 * 用户反复说「线不要从节点中心穿过」：多行节点按整块中心接线时，
					 * 线正好插在正文中间（像穿过去）。参考图里每个节点都是单行，
					 * 线接在那一行的中间 —— 多行节点照着做，就是接**第一行（标题）**的中间。
					 */
					/* 接线高度 = **整块节点的垂直中心**（用户 2026-11-05：从节点中间连，不管多大） */
					const nrAll = rel(node);
					const cy = (nrAll.t + nrAll.b) / 2;
					/*
					 * ★ 一棵树的直接子列可能**不止一个**（历史上「收起开关」自己占一列，真子节点在下一列）。
					 * 只认第一列 ⇒ 真子节点整列连不上导线，它们的孙节点也跟着一根线都没有
					 * （2026-11-03 实测：唐老板 → 性格 那根线完全没有，用户截图报的就是这个）。
					 * ⇒ 把所有直接子列都收进来，一个孩子都不落。
					 */
					const childTrees = [...tree.querySelectorAll(":scope > .ff-kids")]
						.flatMap((kc) => [...kc.children].filter((c) => c.tagName === "DIV"))
						/*
						 * 表格节点已经由 pinTable 钉到总节点左边（D39）：
						 * 它**不再是树里的孩子**，否则会在树的括号上多画一条、和表格→总节点那根导线重复
						 * （用户 2026-11-05 截图："为什么有两条线"）。
						 */
						.filter((c) => !(c.matches && c.matches(".ff-node.tbl")) && !(c.querySelector && c.querySelector(":scope > .ff-node.tbl")))
						/*
						 * 2026-12-02 用户：「把最左边的大标题直连分镜脚本的线去掉」。
						 * 那根线其实是 root → **剪辑节点**（剪辑节点被绝对定位到最右边，和分镜脚本挨着，
						 * 远看就像连到表格上）。剪辑节点不参与结构连线（用户：先不要连线）。
						 */
						.filter((c) => !(c.matches && c.matches(".ff-node.edit")) && !(c.querySelector && c.querySelector(":scope > .ff-node.edit")));
					if (!childTrees.length) return;
					const bx = nr.r + GAP;             // 竖线（括号主轴）的 x
					/*
					 * ★ 2026-10-30 第 6 版：**每个孩子一条连续折线**，而不是"父一根 + 竖线 + 子一根"。
					 *
					 * 为什么：之前父节点出线、竖线、孩子横线是三条独立线段，三者的 y 必须恰好对上，
					 * 一旦父节点锚点与"首/末孩子锚点中点"有偏差（实测 9 个父节点、9 处断头），
					 * 就出现"线断在节点旁边"。
					 * 现在每个孩子一条：父右边缘 →(圆角) 竖线 →(圆角) 孩子左边缘，
					 * **一条 path 首尾贯通，物理上不可能断**；多个孩子的竖线段重叠成一根括号。
					 * 父节点由 CSS 居中于子列 ⇒ 有的孩子在它上方、有的在下方，括号自然上下均匀。
					 */
					/* 2026-12-02：结构线也统一成弧线 —— 父右缘中心 → 子左缘中心 */
					for (const ct of childTrees) {
						const cn = ct.querySelector(":scope > .ff-node") || ct;
						const ctr = rel(cn);
						addArc(arcPath(nr.r + 2, cy, ctr.l - 2, (ctr.t + ctr.b) / 2), node.dataset.ffkey || "", cn.dataset.ffkey || "");
					}
					for (const ct of childTrees) walk(ct);
				};

				const top = world.querySelector(":scope > .ff-tree");
				if (top) {
					const rootNode = top.querySelector(":scope > .ff-node");
					if (rootNode) walk(top);
					else {
						/*
						 * ★ 2026-12-07 根节点去掉后：顶层不再有"总节点"，每个节点自己是一棵树。
						 * 逐棵走一遍，画各自的父子连线；节点之间不再有总节点出来的那根线。
						 */
						const col0 = top.querySelector(":scope > .ff-kids");
						if (col0) {
							for (const c of col0.children) {
								if (!c || c.tagName !== "DIV") continue;
								try { walk(c); } catch { /* 一棵画失败不影响别的 */ }
							}
						}
					}
				/* 表格已由 placeRight 摆到最右，它自己的子节点（音频/视频提示词）要单独走一遍 */
				try {
					const tblEl = world.querySelector(".ff-node.tbl");
					const tblTree = tblEl && tblEl.closest(".ff-tree");
					if (tblTree) walk(tblTree);
				} catch { /* 忽略 */ }
				}
				
				if (!arcs.length) { try { drawLinks(world); } catch { /* 画失败不影响画布 */ } return; }
				for (const p of arcs) svg.append(p);
				world.insertBefore(svg, world.firstChild);
				/* 连接线（D39）跟着同一份布局重画：常显、虚线、不进表格 */
				try { drawLinks(world); } catch { /* 画失败不影响画布 */ }
			}


			/**
			 * 连接线（D39）：图片节点 → 表格里每个引用它的生成单元。
			 *
			 * 用户 2026-11-05 定的四条：①**常显**；②从图片节点起，另一头指向"生成单元的行"，
			 * **不要插进表格里面**（终点落在表格左缘、与那一行同高）；③一个主体只允许一个图片节点；
			 * ④画布不许手动拖拽 —— 位置全由布局算，这里只画，不参与布局。
			 */
			function drawLinks(world) {
				const NS = "http://www.w3.org/2000/svg";
				const old = world.querySelector("svg.ff-links");
				if (old) old.remove();
				const p0 = current();
				if (!p0) return;
				const tables = [];
				const walk = (n) => {
					if (!n) return;
					if (n.doc && n.doc.kind === "table" && Array.isArray(n.linkNodes) && n.linkNodes.length) tables.push(n);
					for (const c of n.children || []) walk(c);
				};
				for (const s of p0.stages || []) walk(s);
				if (!tables.length) return;
				const tbl = world.querySelector("table.ff-tbl");
				if (!tbl) return;
				const W = world.scrollWidth;
				const H = world.scrollHeight;
				if (!W || !H) return;
				const NS2 = NS;
				const svg = document.createElementNS(NS2, "svg");
				svg.setAttribute("class", "ff-links");
				svg.setAttribute("width", String(W));
				svg.setAttribute("height", String(H));
				svg.setAttribute("viewBox", "0 0 " + W + " " + H);
				svg.setAttribute("aria-hidden", "true");
				const wr = world.getBoundingClientRect();
				const s = VIEW.s || 1;
				const rel = (r) => ({
					l: (r.left - wr.left) / s, r: (r.right - wr.left) / s,
					t: (r.top - wr.top) / s, b: (r.bottom - wr.top) / s,
				});
				const tblBox = rel(tbl.getBoundingClientRect());
				/*
				 * 终点 = 表格**右缘**外 2px（用户 2026-11-05 第 1 条）：
				 * 表格钉在总节点左边，右侧才是画面主体所在的地方，从右边进不用绕一大圈；
				 * 仍然不进表格内部，只是贴着右缘、与那一行同高。
				 */
				const endX = tblBox.l - 2;
				let drawn = 0;
				for (const t of tables) {
					for (const link of t.linkNodes || []) {
						const startKey = String(link.nodeKey || link.subjectKey || "");
						const nodeEl0 = world.querySelector('[data-ffkey="' + startKey.replace(/"/g, '\\"') + '"]') || world.querySelector('[data-ffkey="' + String(link.nodeKey || "").replace(/"/g, '\\"') + '"]');
						if (!nodeEl0) continue;
						/* 连接线起点 = **图片节点右缘**垂直中心（2026-12-02 用户：分镜只需要参考图和参考音频） */
						const a = rel(nodeEl0.getBoundingClientRect());
						const ax = a.r + 2;
						const ay0 = (a.t + a.b) / 2;
						const spread = Math.max(0, (a.b - a.t) / 2 - 14);
						let kLine = 0;
						for (const unitId of link.units || []) {
							const rows = tbl.querySelectorAll('tr[data-unit="' + String(unitId).replace(/"/g, '\\"') + '"]');
							if (!rows.length) continue;
							const first = rows[0];
							if (!first.getClientRects().length) continue;
							const raw = first.getBoundingClientRect();
							/* 表格是内部滚动的：只有落在**滚动视口**里的行才画线，收起/滚出去的不画 */
							let vp = tbl.parentElement;
							while (vp && vp !== world) {
								const ov = getComputedStyle(vp).overflowY;
								if (ov === "auto" || ov === "scroll") break;
								vp = vp.parentElement;
							}
							const rawTbl = (vp && vp !== world) ? vp.getBoundingClientRect() : tbl.getBoundingClientRect();
							if (raw.top < rawTbl.top - 1 || raw.bottom > rawTbl.bottom + 1) continue;
							const rb = rel(raw);
							/* 表格收起/折叠后这一行没有高度（或不在可视区）⇒ 这条线也不画（用户 2026-11-05 第 2 条） */
							if (!(rb.b - rb.t > 2)) continue;
							if (!(rb.l > -1e5)) continue;
							const by = (rb.t + rb.b) / 2;
							/* 从节点先横向出线，弯在远处收 —— 贴着一个点扇形发散很难看 */
							const dir = endX >= ax ? 1 : -1;
							const dx = Math.max(56, Math.abs(endX - ax) * 0.5);
							const ay = ay0;
							/* 自然弧线：节点左缘 → 表格右缘那一行（三次贝塞尔，水平进出） */
							const dirX = endX >= ax ? 1 : -1;
							const dArc = Math.max(40, Math.abs(endX - ax) * 0.45);
							const path = document.createElementNS(NS2, "path");
							path.setAttribute("d", "M" + ax.toFixed(1) + "," + ay.toFixed(1)
								+ " C" + (ax + dirX * dArc).toFixed(1) + "," + ay.toFixed(1)
								+ " " + (endX - dirX * dArc).toFixed(1) + "," + by.toFixed(1)
								+ " " + endX.toFixed(1) + "," + by.toFixed(1));
							path.setAttribute("class", "ff-link-line");
							path.dataset.element = String(link.elementId || "");
							path.dataset.node = String(startKey);
							if (String(link.kind || "") === "voice") path.dataset.kind = "voice";
							path.dataset.unit = String(unitId);
							svg.append(path);
							drawn += 1;
						}
						/* 不画端点圆点：一堆线收成一个点很难看（用户 2026-11-05） */
					}
				}
				if (drawn) world.insertBefore(svg, world.firstChild);
			}

			function layoutBraces(scope) {
				for (const kids of scope.querySelectorAll(".ff-kids")) {
					const first = kids.firstElementChild;
					const last = kids.lastElementChild;
					if (!first || !last) continue;
					const half = kids.offsetHeight / 2;
					// 子节点的中心：它的 .ff-tree 盒子里节点是垂直居中的，取盒子中点即可
					let top = first.offsetTop + first.offsetHeight / 2;
					let bottom = last.offsetTop + last.offsetHeight / 2;
					if (top >= bottom || top > half) {
						top = half;
						bottom = half;
					}
					kids.style.setProperty("--ff-b1", top.toFixed(1) + "px");
					kids.style.setProperty("--ff-b2", bottom.toFixed(1) + "px");
				}
				/* CSS 伪元素那套已废弃；导线统一由 SVG 按真实坐标画（保证全部相连） */
				const root = scope.closest(".ff-world") || scope;
				if (root && root.querySelectorAll) drawConnectors(root);
			}

			/** 当前片子。 */
			function current() {
				if (!S) return null;
				const list = S.projects || [];
				/*
				 * ① **项目菜单点进来的那一部**（按路径认，最可靠 —— 片名可能重名）
				 * ② 上次看的（localStorage）
				 * ③ 宿主记着的当前片
				 * ④ 第一部（兜底，别白屏）
				 */
				if (wantRoot) {
					const hit = list.find((p) => p.root === wantRoot);
					if (hit) return hit;
				}
				return list.find((p) => p.id === PICK)
					|| list.find((p) => p.root && S.current && p.root === S.current)
					|| list[0] || null;
			}

			/*
			 * ★★ 2026-11-03：**agent 一开工，就把右侧对话切到它那条会话**。
			 *
			 * 为什么非切不可：DSH 那个蓝圈停止键，停的是**界面当前显示的那条会话**。
			 * 宿主在 A 上跑活、界面停在 B ⇒ 按停止 = cancel 一条空闲会话
			 * ⇒ client 把错误静默吞掉 ⇒ 用户看到的就是「停止键没用」。
			 * 切过去之后，同一个 agent 对象既在画布上可暂停，也在对话里停得下。
			 */
			let lastRunKey = "";
			function followRun(p) {
				try {
					if (!p || !p.agent || !p.agent.busy) return;
					const key = String(p.root) + "|" + String(p.agent.startedAt || "");
					if (key === lastRunKey) return;
					lastRunKey = key;
					fetch("/filmflow/session?root=" + encodeURIComponent(p.root), { headers: { accept: "application/json" } })
						.then((r) => (r.ok ? r.json() : null))
						.then((j) => {
							const sid = String((j && j.sessionId) || "");
							if (!sid) return;
							let cur = "";
							try {
								cur = String((JSON.parse(localStorage.getItem("dsh.sessions.current") || "{}") || {}).sessionId || "");
							} catch { /* 忽略 */ }
							if (cur === sid) return;
							if (!ACTIVE_CTX || !ACTIVE_CTX.uiWorkspace) return;
							ACTIVE_CTX.uiWorkspace.openSession(sid);
							try { localStorage.setItem("ff.sess." + p.root, sid); } catch { /* 忽略 */ }
							diag("agent 开工 → 把对话切到它的会话 " + sid);
						})
						.catch(() => { /* 切不过去也不影响干活 */ });
				} catch { /* 这一拍读不到就算了 */ }
			}

			/** 重画工具条。 */
			function drawBar(p) {
				if (!p) { chips.innerHTML = ""; return; }
				followRun(p);
				/* 2026-10-29：story/board 授权锁已撤，工具条不再有锁 chip。 */
				/* 顶栏不再显示「待对齐」计数（用户 2026-10-27：这几项都不必显示）。 */
				/* 出错提示已挪到顶栏下面的消息条（showNote），这里不再清它 ——
				   2026-11-02 用户说清了就只亮 2 秒、看不清。 */
				refreshHist();
			}

			/*
			 * 原来的 countStale（数「N 处待对齐」）2026-10-29 撤了：
			 * 对齐是 agent 自己的活，界面不该拿它当"需要人处理的事"。
			 * 但「⚠ 过期」这个**节点上**的标记保留 —— 那是提醒 agent 该改哪一步。
			 */

			/** 重画整块。 */
			/* ── 画布 v2（2026-12-07 用户定）──────────────────────────────────
			 * 顶层从左到右 = 先后（按宿主的 flowRank 分档）；一个顶层节点 = 一个单元：
			 *   · 没有下级 → 一张卡
			 *   · 有下级   → 带标题的大框 + 框里的格子 / 行
			 * 天生父子关系（人物 → 单个角色 → 属性/参考图）用框表达：
			 *   容器（人物/场景/道具/画风）的下一层是格子；普通节点的下一层是缩进的行。
			 * 不再画父子连线 —— 框本身就是关系。
			 */
			const CONTAINER_TEMPLATES = new Set(["character", "scene", "props", "look"]);
			function isContainerNode(n) {
				return CONTAINER_TEMPLATES.has(String((n && n.template) || ""));
			}
			/** 一个节点名下的“行”：媒体子节点在前，文件里的小节（伪节点）居中，其余子节点在后。
			 *  角色模块要的就是这个顺序：上面先看人长什么样、什么声音，再往下读身份/外貌/服装。 */
			function unitRows(n) {
				const isAggregate = String(n.kind || "") === "aggregate";
				const nameOnly = String(n.items || "") === "title"
					|| (!!n.shape && Array.isArray(n.shape.fields)
						&& n.shape.fields.length === 1
						&& String((n.shape.fields[0] || {}).key || "") === "title");
				const pseudo = isAggregate ? [] : (n.content || []).map((c) => ({ ...c, pseudo: true, onlyTitle: nameOnly }));
				const kids = Array.isArray(n.children) ? n.children : [];
				const media = kids.filter((c) => String((c && c.kind) || "") === "media");
				const rest = kids.filter((c) => String((c && c.kind) || "") !== "media");
				return { pseudo, real: media.concat(rest), media, rest };
			}
			function nodeCardEl(n) {
				return String(n.kind || "") === "media" ? mediaNodeEl(n) : nodeEl(n);
			}
			/** 一个格子（容器里的一格）：容器继续套大框，普通节点是「卡片 + 行」。 */
			function renderCell(n, depth) {
				/* 元素框不管落在哪种上下文里，都画成「一个框 + 框里的普通节点」 */
				if (isFrameTpl(n)) {
					const wrap = el("div", "ff-cell ff-cell-frame");
					wrap.dataset.depth = String(depth);
					wrap.append(renderFrameUnit(n, depth));
					return wrap;
				}
				const { pseudo, media, rest } = unitRows(n);
				const cell = el("div", "ff-cell");
				cell.dataset.depth = String(depth);
				if (isContainerNode(n) && (pseudo.length || media.length || rest.length)) {
					cell.className += " auto";
					cell.append(renderUnit(n, depth));
					return cell;
				}
				/* 角色模块里的图片/音色是**固定成员**：不给 ✕ / ↑ / ↓（2026-12-09 用户） */
				if (String(n.template || "") === "character-module") {
					for (const k of media) { try { k.__fixed = true; } catch { /* 忽略 */ } }
				}
				cell.append(nodeCardEl(n));
				/*
				 * 角色模块的阅读顺序（2026-12-08）：先看长什么样 / 什么声音（媒体子节点），
				 * 再往下读身份/外貌/服装这些文字块。媒体在这里是**固定成员**，不是普通下级。
				 */
				if (pseudo.length || media.length || rest.length) {
					const box = el("div", "ff-fields");
					for (const k of media) box.append(renderField(k, depth + 1));
					for (const p of pseudo) box.append(renderField(p, depth + 1));
					for (const k of rest) box.append(renderField(k, depth + 1));
					cell.append(box);
				}
				return cell;
			}
			/** 一格里面的一行：标题 + 正文；自己还有下级就再缩进一层（不再套框）。 */
			function renderField(n, depth) {
				/* 元素框里的节点要跟普通节点**长得一样**（2026-12-10 用户：
				 * 「节点就是节点，不管用不用于主体，节点本身应该都是一样的，只是外面多一个框」）
				 * ⇒ 遇到框，不用"字段"样式，直接把里面的节点按正常单元画出来。 */
				if (isFrameTpl(n)) return renderFrameUnit(n, depth);
				const { pseudo, media, rest } = unitRows(n);
				if (String(n.template || "") === "character-module") {
					for (const k of media) { try { k.__fixed = true; } catch { /* 忽略 */ } }
				}
				const f = el("div", "ff-field");
				f.dataset.depth = String(depth);
				f.append(nodeCardEl(n));
				if (pseudo.length || media.length || rest.length) {
					const box = el("div", "ff-fields");
					for (const k of media) box.append(renderField(k, depth + 1));
					for (const p of pseudo) box.append(renderField(p, depth + 1));
					for (const k of rest) box.append(renderField(k, depth + 1));
					f.append(box);
				}
				return f;
			}
			/**
			 * 元素框：一个**框**（标题 + 虚线/实线边）里装着若干**普通节点**。
			 * 框内节点走 renderUnit —— 跟画布上任何其它节点完全一样的卡片、一样的操作、一样的编辑方式，
			 * 唯一的区别就是它们外面多了这个框（2026-12-10 用户定的形态）。
			 */
			function renderFrameUnit(n, depth) {
				const unit = el("div", "ff-unit ff-frame-unit");
				unit.dataset.depth = String(depth);
				const frame = el("div", "ff-frame");
				/* 框自己那张卡只当标题用：去掉它自己的边，否则就是"框套框"（2026-12-10 用户：多了一层框） */
				const head = nodeCardEl(n);
				head.className += " ff-frame-hd";
				frame.append(head);
				const kids = el("div", "ff-frame-kids");
				for (const k of (Array.isArray(n.children) ? n.children : [])) {
					if (!k) continue;
					kids.append(renderUnit(k, depth + 1));
				}
				if (!kids.children.length) kids.append(el("div", "ff-frame-empty", "空框：点 ＋ 加一个文字节点"));
				frame.append(kids);
				unit.append(frame);
				return unit;
			}
			/** 一个单元：没有下级 = 一张卡；有下级 = 大框 + 格子。 */
			function renderUnit(n, depth) {
				/* 元素框：框里是**普通节点**，跟画布上别处长得一模一样（2026-12-10 用户） */
				if (isFrameTpl(n)) return renderFrameUnit(n, depth);
				const { pseudo, media, rest } = unitRows(n);
				const real = media.concat(rest);   // 媒体在前：模块先看图/音，再读文字
				const unit = el("div", "ff-unit");
				unit.dataset.depth = String(depth);
				if (!pseudo.length && !real.length) {
					unit.className += " ff-leaf";
					if (String(n.kind || "") === "media") unit.className += " media";
					if (n.doc && n.doc.kind === "table") unit.className += " tbl";
					unit.append(nodeCardEl(n));
					return unit;
				}
				/*
				 * 角色模块（角色库里它是顶层"项目"）：
				 * 固定媒体（图片/音色）全摊开，文字块跟在后面；不把媒体拆成格子。
				 */
				if (String(n.template || "") === "character-module") {
					for (const k of media) { try { k.__fixed = true; } catch { /* 忽略 */ } }
					const panel0 = el("div", "ff-panel");
					panel0.append(nodeCardEl(n));
					const box0 = el("div", "ff-fields");
					for (const k of media) box0.append(renderField(k, depth + 1));
					for (const p of pseudo) box0.append(renderField(p, depth + 1));
					for (const k of rest) box0.append(renderField(k, depth + 1));
					panel0.append(box0);
					unit.append(panel0);
					return unit;
				}
				const panel = el("div", "ff-panel");
				panel.append(nodeCardEl(n));
				if (real.length) {
					const cells = el("div", "ff-cells");
					for (const k of real) cells.append(renderCell(k, depth + 1));
					panel.append(cells);
				}
				if (pseudo.length) {
					const fields = el("div", "ff-fields");
					for (const p of pseudo) fields.append(renderField(p, depth + 1));
					panel.append(fields);
				}
				unit.append(panel);
				return unit;
			}

			function draw() {
				/* 重画会把 ops-on 冲掉：只要 PIN_KEY 还在，画完补钉一次（挪完连点 ↑↓ 靠它） */
				try { if (PIN_KEY) queueMicrotask(() => { try { pinOps(PIN_KEY); } catch (e) { /* 忽略 */ } }); } catch (e) { /* 忽略 */ }
				const p = current();
				if (!p) {
					world.innerHTML = "";
					try { meta.textContent = ""; } catch { /* 忽略 */ }
					const z = el("div", "ff-empty", "还没有片子");
					z.style.whiteSpace = "pre-wrap";
					world.append(z);
					return;
				}
				/* 片名：根节点去掉后，顶栏 meta 是唯一常显片名的地方（2026-12-07） */
				try {
					meta.textContent = String(p.title || "");
					meta.title = String(p.title || "");
					meta.style.maxWidth = "32vw";
					meta.style.overflow = "hidden";
					meta.style.textOverflow = "ellipsis";
				} catch { /* 忽略 */ }
				const sig = JSON.stringify([p.id, p.title, p.stages, FOCUS, LAYOUT]);
				if (sig !== SIG.tree) {
					SIG.tree = sig;
					world.innerHTML = "";
					const flow = el("div", "ff-flow");
					/*
					 * ★ 2026-12-07 画布 v2：顶层从左到右 = 先后。
					 * 根节点已去掉（见 stage 的 contextmenu），片名在顶栏 meta。
					 * 顶层顺序 = 宿主的 flowRank（参考资料 → 内容 → 画风 → 独立媒体 → 分镜 → 其它），
					 * 同一档内保持数组顺序。
					 */
					const stagesAll = p.stages || [];
					const shown0 = FOCUS ? stagesAll.filter((s) => String(s.key) === FOCUS) : stagesAll;
					const shown = shown0
						.map((s, i) => ({ s, i }))
						.sort((a, b) => (Number(a.s.flowRank) || 50) - (Number(b.s.flowRank) || 50) || a.i - b.i)
						.map((x) => x.s);
					/*
					 * ⚠ 一棵节点渲染失败会让**整块画布空白**（innerHTML 已经先清了），浏览器里什么都看不到。
					 * 这里兜住并把原因画在画布上 —— 空白画布是最糟的失败方式。
					 */
					const bad = [];
					for (const s of shown) {
						try {
							flow.append(renderUnit(s, 1));
						} catch (e) {
							bad.push(String(s.title || s.key) + "：" + String((e && e.message) || e));
							console.error("[filmflow] 节点渲染失败", s && s.title, e);
						}
					}
					if (!stagesAll.length) {
						const hint = el("div", "ff-empty", "右键空白处 → 新建第一个节点");
						hint.style.padding = "4px 6px";
						flow.append(hint);
					}
					if (bad.length) {
						const box2 = el("div", "ff-empty", "渲染失败（" + bad.length + " 处）：\n" + bad.join("\n"));
						box2.style.whiteSpace = "pre-wrap";
						box2.style.maxWidth = "900px";
						flow.append(box2);
					}
					if (FOCUS && shown.length === 0) {
						/* 聚焦的节点被删了：自动回全图，不留空白 */
						FOCUS = "";
						try { localStorage.removeItem("ff.focus"); } catch { /* 忽略 */ }
						SIG.tree = "";
					}
					/*
					 * 剪辑节点（2026-11-30）：画布上的一个节点，不是新页面。
					 * ⚠ 角色卡不挂它（2026-12-02）：卡没有时间轴。
					 * ★ 2026-12-07：放在流程行**最后**（最右），不再绝对定位。
					 */
					if (!CARD && p.clip) {
						try {
							const cu = el("div", "ff-unit ff-clip");
							cu.append(mountEditNode(p.root));
							flow.append(cu);
						} catch (e) { ccDiag("[剪辑] 节点挂载失败：" + String((e && e.message) || e)); }
					}
					const needFit = !CARD && String(p.root || '') !== FIT_ROOT;
					if (needFit) FIT_ROOT = String(p.root || '');
					world.append(flow);
					applyView();
					if (needFit) { try { fit(); } catch { /* 量不出来就算了 */ } }
					/*
					 * 父子关系用框表达，不再画结构线；只剩「图片节点 → 分镜行」那种连接线。
					 * 表格/剪辑节点的宽度是延迟算出来的 ⇒ 下一帧、字体就绪、2.7s 各补一次。
					 */
					const again = () => { try { if (needFit) fit(); } catch { /* 画失败不影响别处 */ } };
					try {
						clearTimeout(window.__ffReplace);
						window.__ffReplace = setTimeout(() => { try { if (needFit) fit(); } catch { /* 忽略 */ } }, 2700);
					} catch { /* 忽略 */ }
					requestAnimationFrame(again);
					requestAnimationFrame(() => requestAnimationFrame(again));
					try { if (document.fonts && document.fonts.ready) document.fonts.ready.then(again); } catch { /* 忽略 */ }
					if (linesRO && world._ffObsTree !== flow) {
						try { if (world._ffObsTree) linesRO.unobserve(world._ffObsTree); } catch { /* 忽略 */ }
						linesRO.observe(flow);
						world._ffObsTree = flow;
					}
				}
				/*
				 * ★ **第一次画出来时，把"正在看的是这部"告诉宿主一次。**
				 *
				 * 用户双击快捷方式进来，画布默认显示第一部片；如果不同步，
				 * agent 的工具就没有默认项目（要么报"没指明项目"，要么串台）。
				 * 只在本页第一次、且宿主那边的当前片跟画面对不上时发一次 ——
				 * 用 Set 记住试过的片，失败也不每 2 秒重试一轮。
				 */
				if (S && S.current !== p.root && !selectTried.has(p.root)) {
					selectTried.add(p.root);
					post("/filmflow/select", { root: p.root }).catch(() => { /* 忽略 */ });
				}
				drawBar(p);
			}

			/** 打开节点卡片。 */
			function openCard(n) {
				SEL = n;
				const c = Object.assign({}, n.ref || {}, n);
				cardTitle.textContent = (n.no ? n.no + " " : "") + (n.title || "");
				cardRenameInput.value = String(n.title || "");
				cardMeta.textContent = c.src
					? c.src + (c.line ? "　第 " + c.line + " 行" : "")
					: "无正文";
				// 卡片里不再有「作用」输入框（用户要求：不要二级标签）
				cardFields.innerHTML = "";
				const isItem = !!(c.doc && c.doc.kind === "item" && Array.isArray(c.doc.fields));
				cardTextLabel.style.display = isItem ? "none" : "";
				cardText.style.display = isItem ? "none" : "";
				if (isItem) {
					for (const f of c.doc.fields) {
						const w = el("div");
						// 字段名只当占位提示，不再单独占一行（用户要求：不要二级标签）
						const val = String((c.doc.values && c.doc.values[f.key]) || "");
						const inp = String(f.type) === "line" ? el("input") : el("textarea");
						inp.value = val;
						if (inp.tagName === "TEXTAREA") inp.rows = 3;
						inp.placeholder = String(f.label || f.key);
						inp.setAttribute("data-field", String(f.key));
						inp.setAttribute("data-quote", f.quote ? "1" : "");
						inp.setAttribute("data-type", String(f.type || "text"));
						inp.setAttribute("data-label", String(f.label || f.key));
						w.append(inp);
						cardFields.append(w);
					}
				}
				cardText.value = c.text || "";
				cardMsg.textContent = "";
				cardMsg.className = "ff-msg";

				/*
				 * 「按文件展开」只在**这一步的产物是多个文件**时才显示。
				 *
				 * 用户 2026-10-21：「一段提示词一个单独的节点」。
				 * ⑤ 的产物是 `视频提示词/v*.txt`（31 个）+ `b*.txt`（27 个）——
				 * 点一下就把每个文件变成一个可单独编辑/过期的子节点。
				 * 只在能展开的时候出现，避免卡片上堆按钮。
				 */
				const globs = (n.outputs || []).filter((o) => o.count > 1).map((o) => o.glob);
				const expandable = globs.length > 0;
				btnExpand.style.display = expandable ? "" : "none";
				btnExpand.textContent = expandable
					? "按文件展开（" + (n.outTotal || 0) + " 个文件）"
					: "按文件展开";
				btnExpand.title = expandable ? "把 " + globs.join(' / ') + " 的每个文件变成子节点" : "";

				card.className = "ff-card on";
				for (const x of world.querySelectorAll(".ff-node.sel")) x.classList.remove("sel");
			}

			/** 保存当前卡片。 */
			async function save() {
				const n = SEL;
				if (!n) return;
				const c = Object.assign({}, n.ref || {}, n);
				let text = cardText.value;
				let itemTitle = "";
				if (c.doc && c.doc.kind === "item" && cardFields.children.length) {
					const lines = [];
					for (const w of cardFields.children) {
						const inp = w.lastElementChild;
						const v = String((inp && inp.value) || "").trim();
						if (!v) continue;
						const lb = String((inp && inp.getAttribute("data-label")) || "").trim();
						const isQuote = !!(inp && inp.getAttribute("data-quote"));
						const ftype = String((inp && inp.getAttribute("data-type")) || "text");
						lines.push(ftype === "line" && isQuote && lb ? "> " + lb + "：" + v : v);
						lines.push("");
					}
					text = lines.join("\n").trim();
					itemTitle = String((c.doc.values && c.doc.values.title) || c.title || n.title || "").trim();
				}
				cardMsg.className = "ff-msg";
				cardMsg.textContent = "保存中…";
				try {
					await post("/filmflow/edit", {
						root: current() && current().root,
						src: c.src, line: c.line, whole: !!c.whole,
						title: c.title, kind: n.kind, via: c.via, itemTitle,
						text,
					});
					cardMsg.className = "ff-msg ok";
					cardMsg.textContent = "已写回 " + c.src;
					await load();
				} catch (err) {
					cardMsg.className = "ff-msg err";
					cardMsg.textContent = "写回失败：" + String((err && err.message) || err);
				}
			}

			/** 读一次并重画。 */
			let hudAt = 0;
			async function load() {
				clearGenConfirm();
				// 媒体模型表：第一次渲染前拉一次（拉到就缓存，失败不阻塞画布）
				ensureMediaModels();
				// HUD 余额不用每次都查（接口开销小但也别每 2 秒一次）：15 秒刷一次
				if (Date.now() - hudAt > 15000) { hudAt = Date.now(); refreshHud(); }
				// 网格格子点了「✎ 编辑」→ 重画完就把浮层打开
				if (MEDIA_EDIT) { try { showMediaEdit(MEDIA_EDIT); } catch { /* 忽略 */ } }
				try {
					S = await withCard(await fetchState());
					draw();
					return true;
				} catch (err) {
					showNote("读不到状态：" + String((err && err.message) || err), "warn");
					return false;
				}
			}

			// ── 交互 ──────────────────────────────────────────────────
			// 回项目菜单：这边的画布只是"里层"，导航交给外层的菜单面板
			btnBack.addEventListener("click", () => { if (onBack) onBack(); });
			btnFit.addEventListener("click", () => fit());
			/*
			 * 刷新（2026-11-04 用户「点了没反应」）：
			 * 原来只做 `SIG.tree=''; load()` —— 请求确实发了、DOM 也重建了，
			 * 但画布本来每 ~2 秒就自动轮询一次，数据早就是新的；重建出来的画面一模一样，
			 * 也没任何提示 ⇒ 看起来像死键。
			 * 现在：按钮就地变「刷新中…」→「已刷新」（失败「刷新失败」），
			 * 同时把撤销/重做状态也刷新；按住 Shift 点 = 顺便重新适配视图。
			 */
			btnReload.title = "刷新";
			btnReload.addEventListener("click", async (ev) => {
				if (btnReload.dataset.busy === "1") return;
				btnReload.dataset.busy = "1";
				btnReload.className = "ff-btn busy";
				btnReload.textContent = "刷新中…";
				const t0 = Date.now();
				SIG.tree = "";
				let ok = false;
				try { ok = await load(); } catch { ok = false; }
				const sec = ((Date.now() - t0) / 1000).toFixed(1);
				btnReload.className = "ff-btn";
				btnReload.textContent = ok ? ("已刷新 " + sec + "s") : "刷新失败";
				setTimeout(() => {
					btnReload.textContent = "刷新";
					btnReload.className = "ff-btn";
					delete btnReload.dataset.busy;
				}, 1400);
			});

			/*
			 * ★ 自动跟随外部改动（2026-11-09，用户：「基本每次 agent 改完画布都要我手动刷新一次」）。
			 *
			 * 现场：`pollTimer` 和 `disposed` 这两个变量一直在，但**没有任何地方用它们** ——
			 * 轮询在 11-04 恢复那一刀里丢了（上面「刷新」按钮的注释还写着"画布本来每 ~2 秒
			 * 就自动轮询一次"，其实早就不成立了）。所以 agent 改了盘上的 project.json /
			 * units.json，这边永远停在旧图上，只有人点「刷新」才更新。
			 *
			 * 现在：每 2.5 秒读一次 state。`draw()` 自己有木指纹（SIG.tree，含整棵 stages），
			 * 内容没变时一个 DOM 都不动 ⇒ 不会闪；变了才重建。
			 * 正在编辑 / 正在拖画布 / 页面在后台时跳过，别打断用户手上的事。
			 */
			const busyEditing = () => {
				try {
					if (MEDIA_EDIT) return true;
					if (document.querySelector(".ff-inline-edit")) return true;
					/* 节点卡片（改名/写正文）打开着：重画会把底下的节点换掉，先别动 */
					if (document.querySelector(".ff-card.on")) return true;
					if (stage.classList.contains("drag")) return true;
					const a = document.activeElement;
					if (a && host.contains(a) && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable)) return true;
				} catch { /* 忽略 */ }
				return false;
			};
			/*
			 * ★ 轮询改成「先问指纹，变了才拉全量」（2026-11-10）。
			 *
			 * 全量 state 是 1.5MB / 1.5–2.3 秒的活；以前每 2.5 秒就拉一次，
			 * 等于把宿主一直堵着（片库转圈、agent 工具变慢都跟它有关）。
			 * 现在每 2.5 秒只问 `/filmflow/rev`（几十次 statSync，几毫秒），
			 * 指纹没变就什么都不做；变了才去 load()。
			 */
			let lastRev = '';
			let polling = false;
			pollTimer = setInterval(async () => {
				if (disposed || !host.isConnected) {
					try { clearInterval(pollTimer); } catch { /* 忽略 */ }
					return;
				}
				if (polling) return;               // 上一轮还没回来就别叠
				/*
				 * 这里**故意不判 `document.hidden`**：Electron 会按"窗口被遮住"把页面判成 hidden，
				 * 而用户其实正盯着画布看。
				 */
				if (busyEditing()) return;
				polling = true;
				try {
					const r = await fetch("/filmflow/rev", { headers: { accept: "application/json" } });
					const j = await r.json();
					if (!j || !j.ok) return;
					if (j.rev === lastRev) return;   // 没变：一个字节都不拉
					lastRev = j.rev;
					/* fresh：宿主可能正在后台重建、先给旧值 —— 那样画布会停在旧样子且不再重试 */
					S = await withCard(await fetchState(true));
					draw();
				} catch { /* 读不到就下一轮再试 */ } finally { polling = false; }
			}, 2500);
			/*
			 * Chrome 会把**后台标签页**的定时器压到约 1 分钟一次 ⇒ 用户切到别处看 agent
			 * 跑完再切回来时，画布可能还停在一分钟前的样子。切回来 / 窗口获得焦点时立刻补一次。
			 */
			const kick = () => {
				if (disposed || busyEditing()) return;
				fetch("/filmflow/rev", { headers: { accept: "application/json" } })
					.then((r) => r.json()).then((j) => { if (j && j.ok) lastRev = j.rev; })
					.catch(() => { /* 忽略 */ });
				fetchState(true).then((s) => withCard(s)).then((s) => { S = s; draw(); }).catch(() => { /* 忽略 */ });
			};
			/*
			 * 挂上就画第一遍。
			 * 以前首帧是靠"轮询第一次发现 rev 变了"或外层点一次「刷新」——
			 * 人物卡画布没有 rev 变化（卡不在项目的复指纹里），会一直白着。
			 */
			void load();
			try {
				document.addEventListener("visibilitychange", kick);
				window.addEventListener("focus", kick);
			} catch { /* 忽略 */ }

			/* 卸载时把定时器和监听都还回去（CanvasOverlay 已经在调 kill()，只是以前没人返回它） */
			return () => {
				disposed = true;
				try { clearInterval(pollTimer); } catch { /* 忽略 */ }
				try {
					document.removeEventListener("visibilitychange", kick);
					window.removeEventListener("focus", kick);
				} catch { /* 忽略 */ }
			};
		}
		/*
		 * 画布素材引用（2026-11-06，用户原话）：
		 *   「不要艾特，改成旁边加号点开选择画布上的素材。」
		 *   「我说的加号就是原有的这个添加节点按钮。」「添加文件按钮的原功能要保留啊」
		 *   「点开之后只有文字描述，要有很小的图」「菜单栏不要出现在下面」
		 *   「选择了之后输入框里要出现选择了的图片的缩小版，
		 *     直接在用户发给agent的文字信息中精准指向所引用的图片」
		 *
		 * 做法：**不自建按钮**。官方 ＋（添加文件或调用指令）弹出菜单时，在菜单最上面插一条
		 * 「🖼 引用画布素材…」；点它把选择面板弹在输入框**上方**（缩略图 + 名字 + 路径），
		 * 选中后往输入框插「@图[名字](相对路径)」，并在 token 左侧贴一张 16px 缩略图 ——
		 * 文字是给 agent 的精确指路，小图是给人看的。
		 */
		function initComposerMentions() {
			const TOKRE = /@图\[([^\]\n]*)\]\(([^)\n]+)\)/g;
			let picker = null;
			let items = [];
			let active = 0;
			let savedRange = null;
			let pickerOpen = false;   /* 面板是否「应该」显示：异步返回后据此决定要不要再摆一次 */
			let curRoot = "";
			const INSERTED = [];   /* 本次会话插过的胶囊（拿不到草稿投影时用） */

			/* 缩略图 URL 要用 root：早点拿到，免得每次启动先发一串 400 */
			fetch("/filmflow/state", { headers: { accept: "application/json" } })
				.then((r) => r.json())
				.then((st) => { const v = String((st && st.current) || ""); if (v) curRoot = v; })
				.catch(() => { /* 忽略 */ });

			const boxOf = (n) => {
				const e = n && n.nodeType === 1 ? n : (n && n.parentElement) || null;
				try { return e ? e.closest('[role="textbox"]') : null; } catch { return null; }
			};
			const hostOf = (box) => (box && box.querySelector('[contenteditable="true"]')) || box || null;
			const urlOf = (src, root) => {
				const rel = String(src || "").replace(/\\/g, "/").replace(/^\/+/, "");
				if (!rel) return "";
				if (rel.indexOf(".film/assets/") === 0) {
					return "/filmflow/assets?action=file&root=" + encodeURIComponent(root) + "&p=" + encodeURIComponent(rel);
				}
				return "/filmflow/refs/file?root=" + encodeURIComponent(root) + "&p=" + encodeURIComponent(rel);
			};
			const urlFor = (src) => urlOf(src, curRoot);
			/* mention 里放**节点 key**（稳定唯一），不是显示标题；列表里看到的仍是 label */
			const tokenOf = (it) => "@图[" + String(it.key || it.label) + "](" + String(it.src) + ")";

			const hide = () => { pickerOpen = false; if (picker) picker.style.display = "none"; };

			/* token 在输入框里可能被拆进多个文本节点（官方内容分段渲染），
			   所以按"整段 textContent 的字符坐标"找，再映射回（节点, 偏移）。 */
			const textSegs = (host) => {
				const segs = [];
				let pos = 0;
				const tw = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
				while (tw.nextNode()) {
					const n = tw.currentNode;
					const len = String(n.nodeValue || "").length;
					if (len) segs.push({ n: n, start: pos, end: pos + len });
					pos += len;
				}
				return { segs: segs, total: pos };
			};
			const posOf = (segs, idx) => {
				let last = null;
				for (const s of segs) {
					if (idx >= s.start && idx < s.end) return { n: s.n, off: idx - s.start };
					if (idx === s.end) last = { n: s.n, off: s.end - s.start };
					if (idx < s.start) break;
				}
				return last;
			};
			const rectOfToken = (host, token, nth) => {
				if (!token) return null;
				const flat = textSegs(host);
				const txt = String(host.textContent || "");
				let seen = 0;
				let from = 0;
				for (;;) {
					const k = txt.indexOf(token, from);
					if (k < 0) return null;
					if (seen === nth) {
						const a = posOf(flat.segs, k);
						const b = posOf(flat.segs, k + token.length);
						if (a && b) {
							try {
								const rg = document.createRange();
								rg.setStart(a.n, a.off);
								rg.setEnd(b.n, b.off);
								const r = rg.getBoundingClientRect();
								if (r && r.width) return r;
							} catch { /* 忽略 */ }
						}
					}
					seen++;
					from = k + token.length;
				}
			};

			/* 输入框里的 token 旁边贴小图；token 被删掉，图跟着消失 */
			/* 当前草稿的「剪贴板投影」：chip 会展开成完整 mention（这就是发给 agent 的文本） */
			/* 会话 id 候选：先本机记的「上次在看的」，再主视图保留的，最后全部 */
			const sidCandidates = () => {
				const out = [];
				const push = (v) => { const s = String(v || ""); if (s && out.indexOf(s) < 0) out.push(s); };
				try { push(localStorage.getItem("ff.sess." + curRoot)); } catch { /* 忽略 */ }
				let byId = null;
				try {
					const st = ACTIVE_CTX && ACTIVE_CTX.sessions && ACTIVE_CTX.sessions.list ? ACTIVE_CTX.sessions.list.getSnapshot() : null;
					byId = st && st.byId ? st.byId : null;
				} catch { byId = null; }
				if (byId) {
					const rest = [];
					for (const id of Object.keys(byId)) {
						const row = byId[id];
						const rb = row && row.retainedBy ? row.retainedBy : null;
						if (rb && (rb.mainView || rb.conversation || rb.composer)) push(id);
						else rest.push(id);
					}
					for (const id of rest) push(id);
				}
				return out;
			};
			/* 会话输入门面（拿到就记住；失败返回 null） */
			const shellOf = (sid) => {
				try {
					if (!MENTION_HUB || typeof MENTION_HUB.shell !== "function") return null;
					return MENTION_HUB.shell(sid) || null;
				} catch { return null; }
			};
			/*
			 * 找到「界面上这个输入框」对应的门面：
			 * 判据是 shell 自己的 Lexical editor 就挂在眼前这个 contenteditable 上 ——
			 * 比猜 session id 可靠（本地记的那个可能已经不在了）。
			 */
			const shellForComposer = (host) => {
				const same = (sh) => {
					try {
						const ed = sh && sh.editor;
						const root = ed && (typeof ed.getRootElement === "function" ? ed.getRootElement() : ed._rootElement);
						if (!root || !host) return false;
						return root === host || root.contains(host) || host.contains(root);
					} catch { return false; }
				};
				if (LAST_SHELL && same(LAST_SHELL)) return LAST_SHELL;
				LAST_SHELL = null;
				for (const sid of sidCandidates()) {
					const sh = shellOf(sid);
					if (!sh || typeof sh.insertReference !== "function") continue;
					if (same(sh)) { LAST_SHELL = sh; return sh; }
				}
				return null;
			};
			/* 当前草稿的「剪贴板投影」：chip 会展开成完整 mention（这就是发给 agent 的文本） */
			const draftNow = () => {
				const sh = LAST_SHELL || shellForComposer(hostOf(document.querySelector('[role="textbox"]')));
				if (!sh) return "";
				try {
					const st = sh.state && sh.state.getSnapshot ? sh.state.getSnapshot() : null;
					return st ? String(st.draft || "") : "";
				} catch { return ""; }
			};

			/* 官方引用胶囊：外壳带 data-composer-chip，里面那个 span 才是可见的胶囊 */
			/* 胶囊所在**那一行字**的盒子：缩略图要跟文字对齐，不是跟 14px 的胶囊对齐 */
			const lineBoxOf = (chip) => {
				try {
					const para = (chip && (chip.closest("p") || (chip.parentElement && chip.parentElement.parentElement))) || null;
					if (!para) return null;
					const tw = document.createTreeWalker(para, NodeFilter.SHOW_TEXT);
					while (tw.nextNode()) {
						const t = tw.currentNode;
						if (!String(t.nodeValue || "").trim()) continue;
						const rg = document.createRange();
						rg.selectNodeContents(t);
						const r = rg.getBoundingClientRect();
						if (r && r.height) return r;
					}
				} catch { /* 忽略 */ }
				return null;
			};

			const chipElsOf = (host) => Array.from(host.querySelectorAll("[data-composer-chip]")).map((w) => w.querySelector("span") || w);

			/* 输入框里的引用旁边贴小图；引用被删掉，图跟着消失 */
			/* 输入框里的引用：在胶囊的位置上贴一张「字那么高」的小图（宽 ≈1.8 个字） */
			/*
			 * 输入框里的引用：在胶囊的槽位上贴一张「字那么高」的小图（宽 ≈1.8 个字）。
			 * 注意：**先无条件清理多余的小图**，再按需布置 —— 否则换屏幕/切项目后，
			 * 那些 position:fixed 的图会留在画面上（用户 2026-11-06：「胶囊会穿模」）。
			 */
			const syncChips = () => {
				const box = document.querySelector('[role="textbox"]');
				const host = hostOf(box);
				const have = Array.prototype.slice.call(document.querySelectorAll("img.ff-at-inline"));
				const want = [];
				let FH = 14;
				let IW = 25;
				if (host && curRoot) {
					try { FH = Math.round(parseFloat(getComputedStyle(host).fontSize) || 14); } catch { /* 忽略 */ }
					IW = Math.round(FH * 1.8);
					/* ① 官方胶囊：横向用胶囊的槽位，纵向用「这一行文字」的中心 */
					const draft = draftNow();
					const chips = chipElsOf(host);
					if (chips.length) {
						const mentions = [];
						TOKRE.lastIndex = 0;
						let mm = TOKRE.exec(draft);
						while (mm) { mentions.push({ token: mm[0], src: mm[2] }); mm = TOKRE.exec(draft); }
						const list = mentions.length === chips.length ? mentions
							: INSERTED.slice(INSERTED.length - chips.length).map((x) => {
								const mt = /@图\[[^\]]*\]\(([^)]+)\)/.exec(x.mention);
								return { token: x.mention, src: mt ? mt[1] : "" };
							});
						for (let i2 = 0; i2 < chips.length && i2 < list.length; i2++) {
							if (!list[i2].src) continue;
							const cr = chips[i2].getBoundingClientRect();
							if (!cr.width) continue;
							/* 胶囊必须在看得见的输入框里（换屏幕后别留着） */
					/* 输入框被别的层（片库/项目菜单）盖住时，别在它上面飘一张图 */
					try {
						const hit = document.elementFromPoint(Math.round(cr.left + cr.width / 2), Math.round(cr.top + cr.height / 2));
						if (!hit || !(hit === host || host.contains(hit))) continue;
					} catch { /* 忽略 */ }
							if (cr.bottom < 0 || cr.top > window.innerHeight) continue;
							const lb = lineBoxOf(chips[i2]);
							want.push({
								key: list[i2].token + "#" + i2,
								src: list[i2].src,
								chip: true,
								cx: cr.left + cr.width / 2,
								cy: lb ? (lb.top + lb.height / 2) : (cr.top + cr.height / 2),
							});
						}
					}
					/* ② 退路：纯文本 token（没插成胶囊时） */
					const txt = String(host.textContent || "");
					const nthOf = {};
					TOKRE.lastIndex = 0;
					let m = TOKRE.exec(txt);
					while (m) {
						const key = m[0];
						const nth = nthOf[key] || 0;
						nthOf[key] = nth + 1;
						const r = rectOfToken(host, key, nth);
						if (r) want.push({ key: "t#" + key + "#" + nth, src: m[2], chip: false, cx: r.left + IW / 2, cy: r.top + r.height / 2 });
						m = TOKRE.exec(txt);
					}
				}
				
				for (let i2 = 0; i2 < want.length; i2++) {
					const w = want[i2];
					let img = have[i2];
					if (!img) {
						img = document.createElement("img");
						img.className = "ff-at-inline";
						img.style.zIndex = "129";
						document.body.append(img);
						have[i2] = img;
					}
					img.dataset.token = w.key;
					const u = urlFor(w.src);
					if (u && img.getAttribute("src") !== u) img.setAttribute("src", u);
					img.title = w.src;
					img.style.display = "";
					img.style.width = IW + "px";
					img.style.height = FH + "px";
					img.style.left = Math.round(w.cx - IW / 2) + "px";
					img.style.top = Math.round(w.cy - FH / 2) + "px";
				}
				/* 多余的一律删掉（换屏幕、删胶囊、切项目都走这里） */
				for (let k = want.length; k < have.length; k++) {
					try { have[k].remove(); } catch { /* 忽略 */ }
				}
			};

			const render = () => {
				const p = picker;
				if (!p) return;
				p.textContent = "";
				const hd = document.createElement("div");
				hd.className = "ff-at-hd";
				hd.textContent = items.length
					? ("画布素材 · " + items.length + " 张（点一下插到输入框）")
					: "画布上还没有图片：先在画布上给主体节点放图";
				p.append(hd);
				items.forEach((it, i) => {
					const row = document.createElement("div");
					row.className = "ff-at-it" + (i === active ? " on" : "");
					row.dataset.i = String(i);
					const th = document.createElement("img");
					th.className = "ff-at-th";
					th.loading = "lazy";
					th.onerror = () => { th.style.visibility = "hidden"; };
					th.setAttribute("src", it.url);
					const tg = document.createElement("span");
					tg.className = "ff-at-tag";
					tg.textContent = it.tag;
					const nm = document.createElement("span");
					nm.className = "ff-at-nm";
					nm.textContent = it.label;
					const pa = document.createElement("span");
					pa.className = "ff-at-pa";
					pa.textContent = it.src;
					row.append(th, tg, nm, pa);
					p.append(row);
				});
				const on = p.querySelector(".ff-at-it.on");
				try { if (on) on.scrollIntoView({ block: "nearest" }); } catch { /* 忽略 */ }
			};

			/* 面板贴在锚点（官方菜单里我们那一条）**上方** */
			const placeRect = (r) => {
				if (!pickerOpen && picker && picker.style.display !== "block") return;
				const p = picker;
				if (!p || !r) return;
				const W = 360;
				const left = Math.max(8, Math.min(Math.round(r.left), Math.max(8, window.innerWidth - W - 8)));
				p.style.display = "block";
				p.style.width = W + "px";
				p.style.left = left + "px";
				p.style.top = "auto";
				p.style.bottom = Math.round(window.innerHeight - r.top + 6) + "px";
				p.style.maxHeight = Math.min(320, Math.max(160, Math.round(r.top) - 24)) + "px";
			};

			const insert = (text) => {
				const box = boxOf(document.activeElement) || document.querySelector('[role="textbox"]');
				if (!box) return false;
				try { box.focus(); } catch { /* 忽略 */ }
				const host = hostOf(box);
				try {
					if (savedRange && host && host.contains(savedRange.startContainer)) {
						const s = window.getSelection();
						s.removeAllRanges();
						s.addRange(savedRange);
					}
				} catch { /* 忽略 */ }
				let ok = false;
				try { ok = document.execCommand("insertText", false, text); } catch { ok = false; }
				if (!ok && host) {
					try {
						host.focus();
						const s2 = window.getSelection();
						if (s2 && s2.rangeCount) s2.getRangeAt(0).insertNode(document.createTextNode(text));
						ok = true;
					} catch { ok = false; }
				}
				savedRange = null;
				setTimeout(syncChips, 90);
				return ok;
			};

			/*
			 * 把选中项插成官方 reference chip（输入框里只显示小图标 +「图片」）。
			 * 成功返回 true；任何一步不满足都返回 false，调用方退回纯文本。
			 */
			/* 把选中项插成官方 reference chip；成功返回 true，任何一步不满足都返回 false（调用方退回纯文本） */
			/* 把选中项插成官方 reference chip；成功返回 true，任何一步不满足都返回 false（调用方退回纯文本） */
			/*
			 * 把选中项插成官方 reference chip；成功返回 true，任何一步不满足都返回 false（调用方退回纯文本）。
			 *
			 * ⚠ span 必须是**检测坐标**（detect），不是草稿文本坐标：有胶囊时两者长度不同。
			 *   官方给的口子就是 shell.actions.captureInsertion()（= caretSpan + 当前 rev）。
			 */
			const insertChip = (mention) => {
				if (!MENTION_HUB || typeof MENTION_HUB.shell !== "function") return false;
				const host = hostOf(document.querySelector('[role="textbox"]'));
				const sh = shellForComposer(host);
				if (!sh || typeof sh.insertReference !== "function") return false;
				const txt = String(mention || "");
				const spans = [];
				try {
					const sp = sh.actions && sh.actions.captureInsertion ? sh.actions.captureInsertion() : null;
					if (sp) spans.push(sp);
				} catch { /* 忽略 */ }
				try {
					const st = sh.state && sh.state.getSnapshot ? sh.state.getSnapshot() : null;
					if (st) {
						const at = String(st.draft || "").length;
						spans.push({ start: at, end: at, draftRev: st.draftRev });
					}
				} catch { /* 忽略 */ }
				const mk = (label) => ({ source: MENTION_SOURCE, ref: txt, label: label, appearance: "file", clipboardText: txt });
				/* 官方对 label 有校验：先试空格（只剩图标，图标再被缩略图盖住），不行退「图片」 */
				for (const span of spans) {
					for (const label of [MENTION_LABEL, MENTION_LABEL_FALLBACK]) {
						try {
							if (sh.insertReference(mk(label), span) === true) { LAST_SHELL = sh; INSERTED.push({ mention: txt }); return true; }
						} catch { /* 换下一个组合 */ }
					}
				}
				return false;
			};

			/* 选中一项：插胶囊；会话门面可能还没热起来，最多重试 6 次（约 2.5 秒），仍不行退回纯文本 */
			const choose = (i) => {
				const it = items[i];
				if (!it) return;
				hide();
				const mention = tokenOf(it);
				let tries = 0;
				const go = () => {
					if (insertChip(mention)) { setTimeout(syncChips, 140); return; }
					tries++;
					if (tries < 6) { setTimeout(go, 400); return; }
					insert(mention + " ");
				};
				go();
			};

			const move = (d) => {
				const n = items.length;
				if (!n) return;
				active = ((active + d) % n + n) % n;
				render();
			};

			/* 画布上的图：元素参考图 + 手加素材 + 图片节点里的图（含光杆图）+ 素材库产物 */
			const load = async () => {
				curRoot = "";
				let refs = {};
				let ja = {};
				/* 先拿当前片子：缩略图 URL 要用它 */
				try {
					const st = await (await fetch("/filmflow/state", { headers: { accept: "application/json" } })).json();
					curRoot = String((st && st.current) || "");
				} catch { /* 拿不到就空 */ }
				/* 两个接口分开取：一个挂了另一个照用 */
				try {
					const r1 = await fetch("/filmflow/refs?root=" + encodeURIComponent(curRoot), { headers: { accept: "application/json" } });
					refs = await r1.json();
				} catch { refs = {}; }
				try {
					const r2 = await fetch("/filmflow/assets?action=list&root=" + encodeURIComponent(curRoot), { headers: { accept: "application/json" } });
					ja = await r2.json();
				} catch { ja = {}; }
				const out = [];
				const seen = {};
				const push = (tag, label, src, key) => {
					const s = String(src || "").trim().replace(/\\/g, "/");
					if (!s) return;
					const k = s.toLowerCase();
					if (seen[k]) return;
					seen[k] = 1;
					out.push({ tag: tag, label: String(label || ""), key: String(key || label || ""), src: s, url: urlFor(s) });
				};
				for (const el of (refs.elements || [])) {
					for (const src of (el.images || [])) push("参考", el.name, src);
				}
				for (const mt of (refs.materials || [])) push("素材", mt.label, mt.image);
				for (const nd of (refs.mediaNodes || [])) {
					for (const im of (nd.images || [])) push("图", nd.title || nd.key || nd.name, im && im.src, nd.key);
				}
				for (const it of (ja.items || [])) {
					if (!it) continue;
					if (it.type && it.type !== "image") continue;
					push("库", it.nodeTitle || it.name || "产物", it.src || it.path);
				}
				items = out.slice(0, 80);
				active = 0;
			};

			const show = async (rect) => {
				if (!picker) return;
				pickerOpen = true;
				render();
				placeRect(rect);
				await load();
				if (!pickerOpen) return;   /* 加载期间已经关掉了（选中/点外面）就别再弹回来 */
				render();
				placeRect(rect);
			};

			const buildPicker = () => {
				if (picker) return picker;
				picker = document.createElement("div");
				picker.className = "ff-at-picker";
				picker.style.zIndex = "2147483000";
				picker.addEventListener("mousedown", (ev) => { ev.preventDefault(); ev.stopPropagation(); }, true);
				picker.addEventListener("click", (ev) => {
					ev.preventDefault();
					ev.stopPropagation();
					let row = ev.target;
					while (row && row !== picker && !(row.classList && row.classList.contains("ff-at-it"))) row = row.parentElement;
					if (!row || row === picker) return;
					choose(Number(row.dataset.i || 0));
				});
				document.body.append(picker);
				document.addEventListener("mousedown", (ev) => {
					if (!picker || picker.style.display !== "block") return;
					try { if (picker.contains(ev.target)) return; } catch { /* 忽略 */ }
					hide();
				}, true);
				window.addEventListener("keydown", (ev) => {
					if (!picker || picker.style.display !== "block") return;
					if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); hide(); }
					else if (ev.key === "ArrowDown") { ev.preventDefault(); ev.stopPropagation(); move(1); }
					else if (ev.key === "ArrowUp") { ev.preventDefault(); ev.stopPropagation(); move(-1); }
					else if (ev.key === "Enter") { ev.preventDefault(); ev.stopPropagation(); choose(active); }
				}, true);
				picker.addEventListener("wheel", (ev) => ev.stopPropagation(), true);
				return picker;
			};

			/* 官方「添加文件」菜单一出现，就在最上面插一条我们的入口；官方每一项都不动 */
			const isPopup = (elm) => {
				try {
					const st = getComputedStyle(elm);
					if (st.position !== "fixed" && st.position !== "absolute") return false;
					const r = elm.getBoundingClientRect();
					if (r.width < 120 || r.height < 24) return false;
					if (elm.closest('[role="textbox"]')) return false;
					if (/发消息或创建任务/.test(elm.textContent || "")) return false;
					return true;
				} catch { return false; }
			};
			const ensureEntry = () => {
				const cands = Array.prototype.slice.call(document.querySelectorAll('div, ul, [role="menu"]')).filter((elm) => {
					const t = String(elm.textContent || "");
					if (!/添加文件|调用指令/.test(t)) return false;
					if (elm.querySelector(".ff-at-entry")) return false;
					return isPopup(elm);
				});
				if (!cands.length) return;
				cands.sort((a, b) => String(a.textContent || "").length - String(b.textContent || "").length);
				const menu = cands[0];
				const entry = document.createElement("div");
				entry.className = "ff-at-entry";
				entry.textContent = "🖼 引用画布素材…";
				entry.addEventListener("mousedown", (ev) => {
					ev.preventDefault();
					const r = entry.getBoundingClientRect();
					const box = document.querySelector('[role="textbox"]');
					if (box) {
						try { box.focus(); } catch { /* 忽略 */ }
						try {
							const s = window.getSelection();
							if (s && s.rangeCount && box.contains(s.getRangeAt(0).startContainer)) savedRange = s.getRangeAt(0).cloneRange();
						} catch { /* 忽略 */ }
					}
					buildPicker();
					void show({ left: r.left, top: r.top, width: r.width, height: r.height });
				});
				menu.insertBefore(entry, menu.firstChild);
			};

			buildPicker();
			/* 调试/排障用（不参与界面）：window.__ffInsertChip("@图[名字](路径)") 直接插一枚胶囊 */
			try {
				window.__ffInsertChip = (m) => insertChip(String(m || ""));
				window.__ffClearDraft = () => {
					try {
						const sh = shellForComposer(hostOf(document.querySelector('[role="textbox"]')));
						if (sh && typeof sh.setDraft === "function") { sh.setDraft(""); return true; }
					} catch { /* 忽略 */ }
					return false;
				};
				window.__ffPickerItems = async () => {
					await load();
					return { root: curRoot, items: items.map((x) => x.tag + "|" + x.label + "|" + x.key + "|" + x.src) };
				};
				window.__ffChipState = () => ({
					hub: !!MENTION_HUB,
					shell: !!LAST_SHELL,
					sids: sidCandidates().length,
					hostMatch: (() => {
						try {
							const h = hostOf(document.querySelector('[role="textbox"]'));
							return !!shellForComposer(h);
						} catch { return false; }
					})(),
				});
			} catch { /* 忽略 */ }
			setInterval(ensureEntry, 400);
			setInterval(syncChips, 500);
		}
		try { setTimeout(initComposerMentions, 900); } catch { /* 忽略 */ }

		// ══════════════════════════════════════════════════════════════
		// 提案卡：官方工具树里的一个 keyed 视图
		// ══════════════════════════════════════════════════════════════
		//
		// 用户 2026-10-16 定过规矩：「确认内容直接在与 Agent 的交互框中输出，
		// 在交互框中确认，**不要占用画布空间**。」
		//
		// 现在这句话有了官方的实现方式：`tool.call.toolview` 槽按**工具名**分发，
		// 业务包给自己的工具注册一个视图即可 —— 于是提案卡就长在 agent 调
		// `filmflow_propose` 的那一刻，位置精确，既不占画布、也不用我在对话流里
		// 另塞一行。机制见 @deepseek-ai/dsh-client-ui-tool 的 README
		// 「Registering a business tool view」。

		/**
		 * 把工具结果压成纯文本（照 ui-skill / ui-tool 的 resultText 契约）。
		 * @param block - 工具块：未结算时没有 `kind`，结算后带 `content` 数组。
		 * @returns {string|null} 文本，或 null。
		 */
		function resultText(block) {
			if (!block || !("kind" in block)) return null;
			const parts = [];
			for (const item of block.content || []) {
				parts.push(item.type === "text" ? item.text : JSON.stringify(item, null, 2));
			}
			if (parts.length === 0 && block.error !== undefined) {
				parts.push(String((block.error && block.error.name) || "") + ": " + String((block.error && block.error.code) || ""));
			}
			return parts.join("\n") || null;
		}

		/**
		 * 从提案工具的回执里取提案 id。
		 *
		 * 回执形如「提案已提交（id p1abc2def），**现在等用户在图上确认**。」
		 * —— 这段文字由宿主 ../index.js 的 filmflow_propose 写死，格式稳定。
		 * @param text - 工具结果文本。
		 * @returns {string|null} 提案 id。
		 */
		function proposalIdOf(text) {
			const m = /（id (p[0-9a-z]+)）/.exec(String(text || ""));
			return m ? m[1] : null;
		}

		/**
		 * `filmflow_propose` 的工具卡：一句为什么 + 两个按钮 + 可选对照。
		 * @param props - 官方工具树给的 props：`phase` 与 `block`。
		 * @returns 卡片；信息不全时退化成一行文本（绝不吞内容）。
		 */
		function ProposeToolRow(props) {
			const phase = props && props.phase;
			const block = props && props.block;
			const settled = phase === "result";
			const output = settled ? resultText(block) : null;
			const id = settled ? proposalIdOf(output) : null;

			const [record, setRecord] = react.useState(null);
			const [state, setState] = react.useState("pending");
			const [note, setNote] = react.useState("");
			const [showDiff, setShowDiff] = react.useState(false);

			react.useEffect(() => {
				if (!id) return undefined;
				let alive = true;
				fetch("/filmflow/proposals", { headers: { accept: "application/json" } })
					.then((r) => r.json())
					.then((j) => {
						if (!alive) return;
						const rec = (j.proposals || []).find((x) => x.id === id);
						if (!rec) return;
						setRecord(rec);
						if (rec.status === "approved") setState("done");
						else if (rec.status === "rejected") setState("rejected");
					})
					.catch(() => { /* 读不到就只显示回执文字 */ });
				return () => { alive = false; };
			}, [id]);

			/** 确认 / 驳回。 */
			const decide = async (action) => {
				if (!record) return;
				setState("working");
				setNote("");
				try {
					const res = await post("/filmflow/approve", { root: record.root, id: record.id, action });
					/*
					 * 宿主办不到（目标节点已经不在了）时回 action:'invalid' ——
					 * 不能当成功一样盖个「已写进画布 ✓」，否则用户只会觉得「我点了但画布没变化」（2026-11-03）。
					 */
					if (res && res.action === "invalid") {
						setState("error");
						setNote("没执行：" + String(res.reason || "目标节点已不存在"));
						return;
					}
					setState(action === "approve" ? "done" : "rejected");
					setNote(action === "approve" ? "已写进画布 ✓" : "已驳回，什么都没改");
				} catch (err) {
					setState("error");
					setNote(String((err && err.message) || err));
				}
			};

			// 还在准备/执行中：一行小字，别抢戏。
			if (!settled) {
				return h("div", { className: "ff-tool-note" }, "✎ 正在提交修改建议…");
			}
			// 没有提案 id（工具报错之类）：原样把回执显示出来，绝不吞。
			if (!id) {
				return h("pre", { className: "ff-tool-pre" }, String(output || "（没有回执）"));
			}
			// 有 id 但读不到记录（可能刚被清理）：也给一行。
			if (!record) {
				return h("div", { className: "ff-tool-note" }, "✎ 提案 " + id + "读不到详情");
			}

			const finished = state === "done" || state === "rejected";
			/*
			 * 结构提案（kind='struct'）：agent 提议增/删/移节点。
			 * 它没有"改前/改后正文"可对比，改成显示「要做什么」+ 「理由」，
			 * 确认按钮语义也换成「确认，改结构」（用户 2026-10-21 的要求：
			 * agent 也能提结构改动，但必须由人点一下才生效）。
			 */
			const isStruct = String(record.kind || "") === "struct";
			const structLabel = (() => {
				const s = record.struct || {};
				const op = String(s.op || "");
				if (op === "add") return "新建节点（挂在 " + String(s.at || "") + " 下" + (s.template ? "，模板 " + s.template : "") + "）";
				if (op === "delete" && Array.isArray(s.keys) && s.keys.length > 1) return "删除 " + s.keys.length + " 个节点（批量）";
				if (op === "delete") return "删除节点 " + String(s.key || "");
				if (op === "move") return (s.dir === "up" ? "上移 " : "下移 ") + String(s.key || "");
				if (op === "rename") return "改名 " + String(s.key || "") + " → " + String(s.title || "");
				if (op === "expand") return "按文件展开 " + String(s.key || "");
				return JSON.stringify(s);
			})();
			return h("div", { className: "ff-tool" + (finished ? " done" : "") },
				h("div", { className: "ff-tool-hd" },
					h("span", undefined, finished ? (isStruct ? "✎ 结构改动" : "✎ 修改建议") : (isStruct ? "✎ 等你确认的结构改动" : "✎ 等你确认的修改")),
					h("b", undefined, isStruct ? structLabel : (record.node ? record.node + " " : "") + (record.nodeTitle || record.src || "")),
					h("span", { style: { fontWeight: 400, color: "var(--dsw-alias-label-secondary)" } }, record.src || "")),
				h("div", { className: "ff-tool-why" }, record.why || "（它没写理由）"),
				finished ? null : h("div", { className: "ff-tool-btns" },
					h("button", {
						className: "ff-btn p",
						disabled: state === "working",
						onClick: () => decide("approve"),
					}, state === "working" ? "处理中…" : (isStruct ? "确认，改结构" : "确认，写进画布")),
					h("button", {
						className: "ff-btn",
						disabled: state === "working",
						onClick: () => decide("reject"),
					}, "驳回"),
					isStruct ? null : h("button", {
						className: "ff-btn",
						onClick: () => setShowDiff(!showDiff),
					}, showDiff ? "收起改动" : "看改动")),
				!isStruct && showDiff ? h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
					h("div", { className: "ff-tool-note" }, "现在的内容"),
					h("pre", { className: "ff-tool-pre" }, String(record.before || "（空）")),
					h("div", { className: "ff-tool-note" }, "改成"),
					h("pre", { className: "ff-tool-pre" }, String(record.after || "（空）"))) : null,
				note ? h("div", { className: "ff-tool-note " + (state === "error" ? "err" : "ok") }, note) : null);
		}

		// ══════════════════════════════════════════════════════════════
		// 三个界面件：控制条 / 项目菜单 / 工作台
		// ══════════════════════════════════════════════════════════════
		//
		// 用户 2026-10-20 定的页面流（原话）：
		//   「第一个页面是项目菜单，点进项目之后是画布，右边栏是 Agent 会话框。
		//     一个项目绑定一个会话，因此项目里的 Agent 只要图一的这个会话框，
		//     不要图 2 会话框旁边的项目选择侧边栏。」
		//
		// 于是：
		//   · 左边那条 56px 不是侧边栏，是**控制条**（官方折叠后的宽度，只放回菜单/切屏幕的按钮）
		//   · **`main` 中心列永远留给官方对话**（原因见下面 SCREEN 那段注释）
		//   · `shell.overlay` 上挂两块浮层：项目菜单（盖满）／画布（让出右侧会话宽度）

		/** 当前进到哪一部片（按 root 认）。项目菜单与画布共用。 */
		let ENTERED = "";
		/** 正在全屏看的那张人物卡（null = 没进卡）。 */
		let CARD_OPEN = null;
		/**
		 * 进一张人物卡的画布（2026-11-30 用户：跟正常项目的画布完全一样、全屏）。
		 * @param card - 人物库里的一张卡
		 */
		function openCardScreen(card) {
			if (!card || !card.id) return;
			CARD_OPEN = card;
			setScreen("card");
			/*
			 * 每个人物**一条自己的会话**（2026-11-30 用户：「规则跟项目一样」）：
			 * 进来的第一件事就是把右栏切到这张卡绑的那条；没绑过就新建一条空的。
			 * 会话 key 用 `card:<id>`（宿主存在 card.json 里），工作区路径用卡片目录。
			 */
			post("/filmflow/select", { root: "card:" + card.id }).catch(() => { /* 失败也不挡住看图 */ });
			bindSession({ root: "card:" + card.id, dir: card.dir, id: card.id, title: card.name })
				.catch((e) => diag("人物卡会话绑定失败：" + String((e && e.message) || e)));
		}

		/*
		 * ══ SCREEN：为什么不走 `ctx.layout.selectPanel` ══════════════════════
		 *
		 * `selectPanel` 切的是**官方 main 槽**里注册的面板。而实测（2026-10-20）：
		 *
		 *   ① 官方对话（main/conversation）**只能由框架自己渲染** ——
		 *      在别处调 `renderSlot('main', {}, {entryKey:'conversation'})` 一律返回 null。
		 *      试了三个位置：自己 main occupant 里、`rightbar` 槽、`shell.overlay` 槽，
		 *      前两个/第三个全是 null（`rightbar` 那条还会把官方 ui-sidebar-right 挤崩）。
		 *
		 *   ② 官方 `rightbar` 槽是独占的，而且占用者 ui-sidebar-right **不能关**：
		 *      它提供 sidebarRight / sidebarRightTabs 服务，ui-chat / ui-skill /
		 *      ui-reference / ui-deliverables 全都 inject —— 一关，前端 7 个插件不激活。
		 *
		 * ⇒ 结论：**对话必须留在中心列**，它是"长在框架上的"，搬不走。
		 *   所以要让"画布在中间、会话在右边"，只能反过来做：
		 *   · 对话照旧在中心列，但把中心列**压成右侧一条**（430px，靠右）
		 *   · 画布挂在浮层上，占左边剩下的区域
		 *   · 项目菜单是另一块全屏浮层
		 *
		 * 代价：中心列的宽度是我给**官方中心列元素**加的 inline style（`maxWidth` +
		 *      `marginLeft:auto`），不是官方 API。所以：只在"进到片子里"时加，
		 *      回菜单页立刻还原（见 CanvasOverlay 的 effect）。
		 */
		let SCREEN = "menu";
		const screenSubs = new Set();
		/** 当前屏幕：`menu`（项目菜单）｜`work`（画布 + 对话）。 */
		const useScreen = () => {
			const [v, setV] = react.useState(SCREEN);
			react.useEffect(() => {
				const fn = (n) => setV(n);
				screenSubs.add(fn);
				fn(SCREEN);
				return () => { screenSubs.delete(fn); };
			}, []);
			return v;
		};
		/**
		 * 切屏幕。
		 * @param next - `menu` 或 `work`
		 */
		function setScreen(next) {
			if (SCREEN === next) return;
			SCREEN = next;
			for (const fn of [...screenSubs]) {
				try { fn(next); } catch { /* 单个订阅出错不影响别人 */ }
			}
		}

		// ── 控制条（sidebar 槽）───────────────────────────────────────────
		/** 「本次页面已经自动收过侧栏了吗」——只收一次，别跟用户的手动展开对着干。 */
		let railAutoCollapsed = false;

		/**
		 * 折叠时是一条 56px 图标条；展开时列出片库里的片子。
		 *
		 * 官方框架给 occupant 的契约就是这样：`{collapsed, width}` 传进来，
		 * 「折叠时应当画出紧凑的控制轨」。
		 * @param props - `{ collapsed, width }`
		 * @returns 控制条。
		 */
		function Rail(props) {
			const collapsed = !!(props && props.collapsed);
			const renderSlot = props && props.renderSlot;
			const [state, setState] = react.useState(null);
			const [panel, setPanel] = react.useState("projects");

			/*
			 * ★ 默认折叠成 56px。
			 *
			 * 为什么不靠"初始就是 0"：AppFrame 的初始偏好是 280（SIDEBAR_DEFAULT），
			 * `sidebarCollapsed` 只在偏好被设成 0 之后才为真 —— 于是第一次打开
			 * 左边会横着一条 280px 的片子列表，正是用户说的"不要项目选择侧边栏" ✗
			 *
			 * ⇒ 挂载时看一眼真实状态：展开的就去 toggle 一次（官方的收起动作）。
			 *   只做一次，之后用户想展开就展开，不再抢他的选择。
			 */
			react.useEffect(() => {
				if (railAutoCollapsed || collapsed) return;
				railAutoCollapsed = true;
				try { props.layout.toggleSidebar(); } catch { /* 忽略 */ }
			}, [collapsed]);

			react.useEffect(() => {
				let alive = true;
				/*
				 * 片库用**轻量接口**（2026-11-10）：全量 state 一次 2.3–3.1 秒，
				 * 片库每 3 秒轮询一次会把自己和画布一起堵死 ⇒ 转圈很久。
				 * 轻量接口只读各片 project.json 的 title/stages，毫秒级。
				 */
				const tick = () => {
					fetchStateLight().then((s) => { if (alive) setState(s); }, () => { /* 忽略 */ });
				};
				tick();
				const t = setInterval(tick, 3000);
				return () => { alive = false; clearInterval(t); };
			}, []);

			const go = (next, root) => {
				if (root !== undefined) {
					ENTERED = root;
					try { localStorage.setItem("filmflow.entered", root); } catch { /* 忽略 */ }
					// 宿主那边的"当前项目"决定 agent 的四把工具认哪一部
					post("/filmflow/select", { root }).catch(() => { /* 忽略了也先让用户看图 */ });
				}
				setScreen(next);
			};

			const hasFilm = !!(ENTERED || (state && state.current));
			const list = (state && state.projects) || [];
			const screen = useScreen();

			/*
			 * 底部不再渲染官方 `sidebar.settings`（用户 2026-10-28：
			 * 「设置/意见反馈/登录这三个可以都不要，设置都固化，只留个 API 更改项」）。
			 * 换成自己的「API 设置」入口 —— 打开 SettingsOverlay（Agent 的 key / url / model）。
			 */
			const apiBtn = (wide) => (wide
				? h("div", { className: "ff-rail-item", onClick: () => setScreen("settings") }, "API 设置")
				: h("button", {
					className: "ff-rail-btn" + (screen === "settings" ? " on" : ""),
					title: "API 设置",
					onClick: () => setScreen("settings"),
				}, h(KeyIcon)));

			if (collapsed) {
				return h("div", { className: "ff-rail" },
					h("button", {
						className: "ff-rail-btn" + (screen === "menu" ? " on" : ""),
						title: "项目菜单",
						onClick: () => go("menu"),
					}, h(BooksIcon)),
					h("button", {
						className: "ff-rail-btn" + (screen === "assets" ? " on" : ""),
						title: "素材库",
						onClick: () => setScreen("assets"),
					}, h(GalleryIcon)),
					h("button", {
						className: "ff-rail-btn" + (screen === "library" ? " on" : ""),
						title: "节点库",
						onClick: () => setScreen("library"),
					}, h(GridIcon)),
					h("div", { className: "ff-rail-sp" }),
					apiBtn(false));
			}

			return h("div", { className: "ff-rail", style: { alignItems: "stretch" } },
				h("div", { className: "ff-rail-head" }, "片库"),
				h("div", { className: "ff-rail-list" },
					list.map((p) => h("div", {
						key: p.root,
						className: "ff-rail-item",
						title: p.title + "　" + p.root,
						onClick: () => go("work", p.root),
					}, p.title || p.id))),
				h("div", { className: "ff-rail-sp" }),
				h("div", { className: "ff-rail-list" },
					h("div", { className: "ff-rail-item", onClick: () => go("menu") }, "项目菜单"),
					h("div", { className: "ff-rail-item", onClick: () => setScreen("assets") }, "素材库"),
					h("div", { className: "ff-rail-item", onClick: () => setScreen("library") }, "节点库"),
					apiBtn(true)));
		}

		// ── 项目菜单（第一个页面）──────────────────────────────────────────
		/**
		 * 片库里有哪些片，点一张卡片进这一部。
		 * @returns 项目列表页。
		 */
		function ProjectsPanel() {
			const [state, setState] = react.useState(null);
			const [err, setErr] = react.useState("");
			/* 新建片子的表单（骨架包 = 起手节点，用户 2026-10-21 定的） */
			const [newName, setNewName] = react.useState("");
			const [newPack, setNewPack] = react.useState("suspense");
			const [packs, setPacks] = react.useState(null);
			/*
			 * ★ 2026-11-25 拆成两个（用户：「有些时候点击新片名输入框没有反应，没有光标，也输入不了」）：
			 *   原来一个 `busy` 同时锁「新建」和「删除」，而删除要等两次 DSH 网关调用
			 *   （workspace.create / workspace.delete）—— 那两次**没有超时**。
			 *   宿主一被拖住（全量 state 6–24 秒），`await` 就一直不返回，`busy` 永远 true
			 *   ⇒ 输入框 `disabled` ⇒ 点不上、没光标、打不了字。删除不该锁住「给下一部片起名」。
			 *   现在：`creating` 只锁新建表单；`deletingRoot` 只锁那一张卡的删除按钮；所有等待都有上限。
			 */
			const [creating, setCreating] = react.useState(false);
			const [deletingRoot, setDeletingRoot] = react.useState("");
			const [msg, setMsg] = react.useState("");

			react.useEffect(() => {
				let alive = true;
				const load = () => {
					/* 片库列表用轻量接口（2026-11-10）：全量 state 1.5MB/1.5–2.3 秒，每 4 秒拉一次等于把宿主堵死 */
					fetchStateLight().then(
						(s) => { if (alive) { setState(s); setErr(""); } },
						(e) => { if (alive) setErr(String((e && e.message) || e)); },
					);
				};
				load();
				const t = setInterval(load, 4000);
				return () => { alive = false; clearInterval(t); };
			}, []);

			const projects = (state && state.projects) || [];

			/* 骨架包清单（一次会话拉一次） */
			react.useEffect(() => {
				if (packs) return;
				fetch("/filmflow/templates")
					.then((r) => r.json())
					.then((j) => setPacks((j && j.packs) || []))
					.catch(() => setPacks([]));
			}, [packs]);

			/** 建一部新片：片名 + 骨架包。 */
			const createProject = () => {
				const name = String(newName || "").trim();
				if (!name) { setMsg("片名不能为空"); return; }
				setCreating(true);
				setMsg("正在建…");
				const t0 = Date.now();
				withTimeout(post("/filmflow/newproject", { title: name, pack: newPack }), 45000, "新建片子")
					.then((r) => {
						if (r && r.ok === false) { setMsg("没建成：" + r.error); return; }
						const added = r && r.pack && r.pack.added ? r.pack.added.length : 0;
						setMsg("建好了：" + name + (added ? "（骨架包加了 " + added + " 个节点）" : ""));
						setNewName("");
						// 只刷轻量列表：全量 state 22 部片要 6–24 秒，会把宿主再堵一次
						fetchStateLight().then((s) => setState(s), () => { /* 忽略 */ });
					})
					.catch((e) => { setMsg("没建成：" + String((e && e.message) || e)); })
					.finally(() => {
						setCreating(false);
						diag("新建片子结束：" + name + "，用时 " + (Date.now() - t0) + "ms");
					});
			};

			/**
			 * 删一部片 —— 其实是**挪进同级的 _已删除**（2026-11-03 用户：「片库的项目要能删除」）。
			 *
			 * 为什么不真删：项目里全是手写正文，误删没法重来。挪走还能自己搬回来；
			 * 宿主那边还要求把**目录名**原样回传做二次确认。
			 */
			const delProject = (p) => {
				const name = String(p.root || "").split(/[\\/]/).filter(Boolean).pop() || "";
				if (!name) { setMsg("读不到目录名，没法删"); return; }
				const ok = confirm("把「" + (p.title || name) + "」移到回收站？\n"
					+ "目录：" + p.root + "\n\n"
					+ "移到 _已删除，可找回");
				if (!ok) return;
				const t0 = Date.now();
				setDeletingRoot(String(p.root || ""));
				setMsg("正在挪走…");
				/*
				 * ★ 2026-11-09：工作区 id **必须在挪走之前**问到 ——
				 *   `remote.workspace.create({path})` 认的是**磁盘上还在的目录**，
				 *   目录一被挪进 _已删除，它就返回 ok:false（实测），
				 *   于是"删片顺便撤工作区登记"这一步永远拿不到 id、静默不干活。
				 */
				const wsIdP = (async () => {
					try {
						const api = ACTIVE_CTX;
						if (!api || !api.remote || !api.remote.workspace) return { id: "", sessions: 0 };
						const made = await api.remote.workspace.create({ path: String(p.root || "") });
						const w = made && made.ok && made.value ? made.value.workspace : null;
						return { id: (w && w.workspaceId) || "", sessions: (w && w.sessionIds || []).length };
					} catch { return { id: "", sessions: 0 }; }
				})();
				post("/filmflow/deleteproject", { root: p.root, confirm: name })
					.then(async (r) => {
						if (r && r.ok === false) { setMsg("没删成：" + r.error); return; }
						setMsg("已移到回收站：" + ((r && r.movedTo) || name));
						/*
						 * ★ 2026-11-09：连「上次在看的会话」一起清掉。
						 *   不清的后果（用户实测）：删掉「测试4」再建一个同名「测试4」，
						 *   路径相同 ⇒ localStorage 键 `ff.sess.<root>` 相同 ⇒
						 *   新片一进去就把旧片的会话绑过来认领（trace 有据）。
						 */
						try { localStorage.removeItem("ff.sess." + String(p.root || "")); } catch { /* 忽略 */ }
						/*
						 * ★ 2026-11-09：顺手把这部片在 DSH 里的**工作区登记**撤掉。
						 *
						 * `remote.workspace.delete({workspaceId})` 的语义是"只撤登记，
						 * 不删会话、不删文件"，所以历史还在（只是不再挂在这个路径下）。
						 * 不撤的后果（用户实测）：删掉「测试4」又建一个同名「测试4」，
						 * 工作区还是同一条记录、里面还是旧片那几条会话 ——
						 * 新片的会话历史里就"有上一个删掉的项目的会话"。
						 *
						 * ⚠ 参数必须是**对象** `{workspaceId}`：传裸字符串宿主回
						 *   `gateway/input-invalid (field: request)`，而且客户端不抛错，
						 *   看起来"删了"其实什么都没删（踩过一次）。
						 */
						try {
							const info = await withTimeout(wsIdP, 5000, "查工作区登记");
							const api = ACTIVE_CTX;
							if (info.id && api && api.remote && api.remote.workspace) {
								const dr = await withTimeout(api.remote.workspace.delete({ workspaceId: info.id }), 5000, "撤工作区登记");
								diag("删片已撤工作区登记：" + info.id + "（原会话 " + info.sessions + " 条，结果 " + String(dr && dr.ok) + "）");
							} else {
								diag("删片：没拿到工作区 id，跳过撤登记（" + String(p.root || "") + "）");
							}
						} catch (e) { diag("删片：网关没回，跳过撤登记（" + String((e && e.message) || e) + "）"); }
						if (String(ENTERED || "").toLowerCase() === String(p.root || "").toLowerCase()) {
							ENTERED = "";
							try { localStorage.removeItem("filmflow.entered"); } catch { /* 忽略 */ }
							setScreen("menu");
						}
						fetchStateLight().then((s) => setState(s), () => { /* 忽略 */ });
					})
					.catch((e) => { setMsg("没删成：" + String((e && e.message) || e)); })
					.finally(() => {
						setDeletingRoot("");
						diag("删片结束：" + String(p.root || "") + "，用时 " + (Date.now() - t0) + "ms");
					});
			};

			return h("div", { className: "ff-projects" },
				h("h2", undefined, "片库"),
				/*
				 * 新建片子：片名 + 骨架包。
				 * 用户 2026-10-21：「一切皆可拆为模板」→ 新建时选一套起手节点，
				 * 选完照样能在画布上增删（包只是起点，不是锁）。
				 */
				h("div", { className: "ff-new" },
					h("div", { className: "ff-new-row" },
						h("input", {
							className: "ff-new-name",
							placeholder: "新片名",
							value: newName,
							disabled: creating,
							onChange: (e) => setNewName(e.target.value),
							onKeyDown: (e) => { if (e.key === "Enter") createProject(); },
						}),
						h("select", {
							className: "ff-new-pack",
							value: newPack,
							disabled: creating,
							onChange: (e) => setNewPack(e.target.value),
						}, (packs || []).map((p) => h("option", { key: p.id, value: p.id },
							String(p.title || '').replace(/[（(][^）)]*[）)]/g, '').trim() || p.id))),
						h("button", {
							className: "ff-btn p",
							disabled: creating,
							onClick: createProject,
						}, creating ? "建立中…" : "新建片子")),
					msg ? h("div", { className: "ff-msg" }, msg) : null),
				err ? h("div", { className: "ff-hint" }, "读不到片子：" + err)
					: (!state ? h("div", { className: "ff-hint" }, "读取中…") : null),
				h("div", { className: "ff-grid" },
					projects.map((p) => h("div", {
						key: p.root,
						className: "ff-proj",
						onClick: () => enterProject(p),
					},
					h("span", {
						className: "ff-proj-del" + (deletingRoot === p.root ? " busy" : ""),
						title: "移到 _已删除",
						onClick: (ev) => {
							ev.stopPropagation();
							if (deletingRoot) return;   // 正在挪别的片：别让两次删除交叉
							delProject(p);
						},
					}, deletingRoot === p.root ? "…" : "✕"),
						h("div", { className: "t" }, String(p.title || p.id).split(" · ")[0].trim() || p.id),
						/* 卡片只留「待确认提案」：节点数、路径都不显示 */
						p.pendingProposals
							? h("div", { className: "m" }, h("span", { className: "warn" }, p.pendingProposals + " 条待确认"))
							: null))),
				projects.length ? null : h("div", { className: "ff-proj-empty" }, "片库是空的"));
		}

		/**
		 * 进入一部片：告诉宿主"现在做这部"、记住、切到工作台，
		 * 并把**这部片自己的会话**接上（一个项目绑一个会话）。
		 * @param p - /filmflow/state 里的项目
		 */
		function enterProject(p) {
			ENTERED = p.root;
			try { localStorage.setItem("filmflow.entered", p.root); } catch { /* 忽略 */ }
			// 宿主那边的"当前项目"决定 agent 的四把工具认哪一部
			post("/filmflow/select", { root: p.root }).catch(() => { /* 失败也让用户先看得到图 */ });
			setScreen("work");
			bindSession(p).catch((e) => {
				// 会话接不上不该拦住看画布，但必须在控制台留下原因（不然就是"黑箱不工作"）
				diag("绑定会话失败：" + String((e && e.message) || e));
			});
		}

		/**
		 * 把一条诊断写回宿主日志（`/filmflow/diag` → `filmflow-trace.log`）。
		 *
		 * 为什么不用 `console.error`：这条链路只有**真浏览器**能跑，
		 * 而看浏览器控制台要么开着窗口看，要么起 headless Chrome 去抓 ——
		 * 一个来回一分钟。写进宿主日志就能直接读文件，排查快一个数量级。
		 * （这一条是踩出来的：一个"绑不上会话"的问题查了十几轮。）
		 * @param msg - 一句话诊断
		 */
		function diag(msg) {
			try { console.error("[filmflow] " + msg); } catch { /* 忽略 */ }
			try {
				fetch("/filmflow/diag", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ msg: "[客户端] " + msg, src: "client-plugin" }),
				}).catch(() => { /* 记不上就算了 */ });
			} catch { /* 忽略 */ }
		}

		/**
		 * 把右栏的官方会话切到"这部片自己的那一会话"。
		 *
		 * 为什么需要它：`main` 中心列现在永远是官方对话，而对话显示的是
		 * **当前选中的那个 Session**。不切的话，换片子还是同一个会话 ——
		 * 用户明确要求"一个项目绑定一个会话"。
		 *
		 * 做法（全走官方客户端能力，不碰宿主内部）：
		 *   ① 每部片在它自己的目录登记成一个 Workspace（`remote.workspace.create({path})`，
		 *      幂等 —— 同一个路径返回已有记录）。这样会话的 cwd 就是这部片的目录。
		 *   ② `uiWorkspace.connectWorkspace(id)`：复用该 Workspace 里第一个空白会话，
		 *      没有就新建一个 —— 正好是"这部片一条会话"。
		 *   ③ 把 sessionId 记到片子的 `.film/session.json`（宿主那边），
		 *      下次进来直接 `openSession` 复用，不新建。
		 * @param p - 项目
		 * @returns {Promise<void>}
		 */
		/*
		 * 同一次进入会被两处调用（enterProject + 启动绑定），并发跑两遍会各建一条空会话。
		 * 15 秒内同一个 root 只放一次进去，后来的直接跳过。
		 */
		let BINDING = { root: "", at: 0 };
		async function bindSession(p) {
			const api = ACTIVE_CTX;
			/*
			 * 前置条件缺了就**报出来**，不要安静 return ——
			 * 静默跳过等于"看起来什么都没发生"，排查时完全没线索（踩过一次）。
			 */
			if (!api) throw new Error("没有 ctx");
			if (!api.uiWorkspace) throw new Error("没有 uiWorkspace 服务");
			if (!api.remote) throw new Error("没有 remote 服务");
			if (!api.remote.workspace) throw new Error("没有 remote.workspace");

			const rootKey = String(p.root || "");
			if (BINDING.root === rootKey && Date.now() - BINDING.at < 15000) {
				diag("绑定正在跑（" + Math.round((Date.now() - BINDING.at) / 1000) + "s 前开始），这次跳过：" + rootKey);
				return;
			}
			BINDING = { root: rootKey, at: Date.now() };

			// 上次记下的会话（只用于判断"要不要回写"，不再拿它直接 openSession —— 见下）
			let bound = "";
			try {
				const r = await fetch("/filmflow/session?root=" + encodeURIComponent(p.root), { headers: { accept: "application/json" } });
				if (r.ok) bound = String((await r.json()).sessionId || "");
			} catch { /* 读不到就当没有 */ }

			// ① 先把这部片自己的 Workspace 拿到（幂等：同路径返回已有记录）
			/*
			 * 人物卡也能绑会话（2026-11-30）：它的 root 是 `card:<id>`（不是路径），
			 * 真正的目录走 `p.dir`。两者的规则完全一样：一个主体一条独立的会话。
			 */
			const wsPath = String((p && p.dir) || p.root);
			const created = await api.remote.workspace.create({ path: wsPath });
			const ws = created && created.ok ? created.value && created.value.workspace : null;
			if (!ws) throw new Error("建工作区失败：" + JSON.stringify((created && created.error) || {}));

			/*
			 * ② 回到这部片原来那条会话。
			 *
			 * ⚠️⚠️ **`openSession` 的参数是裸 sessionId 字符串，不是 `{ sessionId }`。**
			 *   类型定义：`SessionTarget = SessionId | SubagentAddress`
			 *   （dsh-api-session-controller 的 contract/sessions.d.ts）。
			 *
			 *   我之前一直传对象，结果是：**不报错、什么也不发生** ——
			 *   页面就一直停在「选择一个工作区开始」。
			 *   为了这个"静默无效"，绕了 openWorkspace / connectWorkspace /
			 *   archiveSession / 延迟一拍 四条弯路（全记在上面被删掉的注释里）。
			 *   教训：官方 API 的参数形状要**从类型定义上读**，不能照着"看着像"写。
			 *
			 * 顺带把另一条实测记下来（别再用）：
			 *   · `openWorkspace` 是"在这个工作区开始一次新对话"的语义，
			 *     **每调一次就新建一条会话**（实测：连调两次，3 条变 4 条）——
			 *     它只适合"第一次进这部片"，不能拿来回到历史。
			 *   · `archiveSession` 只归档，不会把会话从工作区的 `sessionIds` 里摘掉。
			 */
			const readIds = async () => {
				const again = await api.remote.workspace.create({ path: wsPath });
				const ws2 = again && again.ok ? again.value && again.value.workspace : null;
				return ((ws2 && ws2.sessionIds) || []).map(String);
			};

			/*
			 * ★ 绑定有效就直接打开它 —— 判据是"**这条会话还在不在**"，不是"它在不在工作区名单里"。
			 *
			 * 2026-10-21 用户报「一个会话的会话历史要全部保留并显示」时抓到的真 bug：
			 *   · `.film/session.json` 记的会话**文件还在、有历史**（29KB）
			 *   · 但 `workspace.json` 里这部片的工作区名单是**另外两条**（我多次 openWorkspace 造的）
			 *   · 我原来要求 `ids.includes(bound)` 才算数 ⇒ 判据不过 ⇒ 退回去 openWorkspace
			 *     ⇒ 新建一条空会话 ⇒ **会话框一片空白**，看着像"历史丢了" ✗
			 *   ⇒ 工作区名单只是"这部片名下收着哪些会话"，跟"这条会话能不能打开"是两回事。
			 *     只要会话本体还在，openSession 就能把它打开（round 2 已实测）。
			 */
			const ids0 = await readIds();
			const lastKey = "ff.sess." + String(p.root || "");
			let last = "";
			try { last = String(localStorage.getItem(lastKey) || ""); } catch { /* 忽略 */ }
			/*
			 * ★ 先开**上次真正在看的那条**，再退到绑定号（2026-11-03 用户：
			 *   「你改完片厂总是把我和agent的历史会话给弄没有」）。
			 *
			 * 现场：绑定号被并发叫醒换成一条空会话（39 条事件，全是唤醒），
			 * 用户真正在聊的是另一条（258 条事件、74 次工具调用，直到 14:42 还在写）。
			 * 重启后按绑定号打开 ⇒ 眼前只剩空会话 ⇒ 看起来历史没了。
			 * ⇒ 客户端把自己上次打开的会话记在 localStorage，启动时优先它，
			 *   并把宿主绑定改回它（agent 下次也回到这条）。
			 */
			const mainIs = (id) => {
				try {
					const s = api.sessions && api.sessions.list ? api.sessions.list.getSnapshot() : null;
					if (!s) return null;
					if (s.phase && s.phase !== "ready") return null; // 还没装完 ⇒ 不知道，别乱判
					const row = s.byId && s.byId[id];
					return !!(row && ((row.retainedBy && row.retainedBy.mainView) || 0) > 0);
				} catch { return null; }
			};
			const waitMain = async (id, ms) => {
				const t0 = Date.now();
				let v = mainIs(id);
				while (Date.now() - t0 < ms && v !== true) {
					await new Promise((r) => setTimeout(r, 100));
					v = mainIs(id);
				}
				return v;
			};
			/*
			 * ★ 顺序：**先绑定号，再"上次在看的"**（2026-11-03 调过来）。
			 *
			 * 之前是"上次在看的"优先（那是并发叫醒把绑定号换空会话时的应急做法）。
			 * 现在绑定号不会再被换人（ensureAgent 撞被占用就借界面那个 agent，
			 * 不新建 id），所以**宿主记的那条才是准的**。
			 * 反过来让 localStorage 优先，就会出现：宿主在 A 上跑 agent，
			 * 界面停在 B —— 停止键停 B，等于没停。
			 */
			const candidates = [];
			if (bound) {
				candidates.push(bound);
				if (last && last !== bound) candidates.push(last);
			} else {
				/*
				 * ★ 2026-11-09（用户报「新建的项目里有上一个删除的项目的会话」）：
				 *   这部片**从没绑过会话**（新片，或者刚把同名片子删了又建）。
				 *   `last` 是按**路径**记在 localStorage 的（`ff.sess.<root>`）——
				 *   路径一样就还是那条旧 id ⇒ 以前会把上一个项目的会话当成自己的绑过来认领
				 *   （trace 实测：删 测试4 → 新建 测试4 → `[会话绑定] 测试4 -> 980b9f9f…`）。
				 *   ⇒ 没绑过就一条都不继承，往下走 openWorkspace 开一条新的空会话。
				 */
				diag("这部片还没有会话绑定（新片 / 删了重建）：不继承任何已存在的会话");
			}
			/*
			 * ★ 2026-11-11：`openSession` 会抛 `sessions.retain: unknown session` —— 两种原因，别混：
			 *
			 *   ① **启动时的假否定**：会话目录还在扫描（`sessions.list` 的 phase 还不是 ready），
			 *      `retain` 认不出任何 id。这时**必须等**，不能当"这条没了" ——
			 *      否则每启动一次就新建一条空会话（用户历史"越用越没"就是这么来的）。
			 *   ② **真的没有**：目录已经 ready 了还认不出（文件坏了 / 不在工作区里）。
			 *      这时才该往下走「新建一条空会话」，宁可空白，不许把上一个项目的会话留在右栏。
			 *
			 *   现场：切到测试5，右栏却停在空白3/空白4 的会话上 —— 原来这里**没接住**异常，
			 *   整个 bindSession 直接 reject ⇒ 右栏保持上一个项目的对话不动 ✗
			 */
			const listReady = () => {
				try {
					const s = api.sessions && api.sessions.list ? api.sessions.list.getSnapshot() : null;
					return !!(s && s.phase === "ready");
				} catch { return false; }
			};

			/*
			 * 把会话标题改成**这部片的名字**（2026-12-02 用户：「Greeting 改成项目的名字」）。
			 *
			 * 左边对话顶上显示的是**会话标题**，原来是 DSH 按第一条消息自动起的
			 * （所以会出现毫无意义的「Greeting」）。片场里一个项目 / 一张角色卡就一条会话，
			 * 标题写片名 / 角色名最有用 —— 一眼就知道右边画布是哪部片。
			 *
			 * 官方接口：`sessions.manager.rename(sessionId, title)`。
			 * ⚠ 不是 `api.sessions.rename` —— `sessions` 上只有 `manager` / `list` / `create` 等，
			 *   改名这个方法在 **manager** 上（实测 2026-12-02：直接调 sessions.rename 是 undefined，
			 *   所以第一版改标题"成功但没生效"，页面还挂着 Greeting）。
			 */
			const renameTo = async (id, title) => {
				const t = String(title || "").trim();
				if (!id || !t) return;
				try {
					const mgr = api.sessions && api.sessions.manager;
					if (!mgr || typeof mgr.rename !== "function") { diag("改会话标题：sessions.manager.rename 不可用"); return; }
					const r = await mgr.rename(id, t);
					if (r && r.ok === false) diag("改会话标题失败：" + JSON.stringify((r && r.error) || {}).slice(0, 140));
					else diag("会话标题改成「" + t + "」：" + id);
				} catch (e) { diag("改会话标题抛：" + String((e && e.message) || e)); }
			};
			/** 这部片叫什么（卡模式 = 角色名）。 */
			const titleOf = async () => {
				if (p && p.title) return String(p.title);
				const rootNow = String((p && p.root) || "");
				if (!rootNow || rootNow.startsWith("card:")) return "";
				try {
					const st = await (await fetch("/filmflow/state?light=1", { headers: { accept: "application/json" } })).json();
					const hit = (st.projects || []).find((x) => String(x.root).toLowerCase() === rootNow.toLowerCase());
					if (hit && hit.title) return String(hit.title);
				} catch { /* 读不到就用目录名 */ }
				return rootNow.split(/[\\/]/).filter(Boolean).pop() || "";
			};
			const wantedTitle = await titleOf();

			const waitReady = async (ms) => {
				const t0 = Date.now();
				while (Date.now() - t0 < ms) {
					if (listReady()) return true;
					await new Promise((r) => setTimeout(r, 100));
				}
				return listReady();
			};
			await waitReady(8000);

			const openOne = async (id) => {
				for (let attempt = 0; attempt < 2; attempt++) {
					try {
						/* 既可能是同步抛，也可能是 reject —— 两种都接 */
						await Promise.resolve(api.uiWorkspace.openSession(id));
						if (attempt > 0) await waitReady(400);
						const ok = await waitMain(id, attempt === 0 ? 1600 : 1200);
						diag("绑定检查：候选=" + id + " 切过去=" + String(ok) + " 工作区会话数=" + ids0.length);
						return ok !== false;
					} catch (e) {
						const msg = String((e && e.message) || e);
						/* 只在"目录已经 ready 且确认是 unknown"的前提下才算失败；否则等下一轮 */
						if (attempt === 0) {
							diag("打开会话第一次没成，等目录 ready 再试：" + id + " → " + msg);
							await waitReady(3000);
							continue;
						}
						diag("打开会话失败（当作这条不在）：" + id + " → " + msg);
						return false;
					}
				}
				return false;
			};
			for (const id of candidates) {
				if (!(await openOne(id))) continue;
				try { localStorage.setItem(lastKey, id); } catch { /* 忽略 */ }
				diag("打开会话：" + id + (id === last ? "（上次在看的）" : "（绑定号）"));
				// 不在名单里就顺手补进去，下次判断更干净（失败无所谓）
				if (!ids0.includes(id)) {
					try { api.uiWorkspace.insertSessionBefore && api.uiWorkspace.insertSessionBefore(id, null); } catch { /* 忽略 */ }
				}
				if (id !== bound) {
					await post("/filmflow/session", { root: p.root, sessionId: id }).catch(() => { /* 记不上下次还会优先 localStorage */ });
				}
				await renameTo(id, wantedTitle);
				return;
			}

			/*
			 * 两条都没开成：**能用工作区里已有的会话就别新建**（新建 = 眼前历史又空一条）。
			 * 只有这个工作区一条会话都没有，才是真的"第一次进这部片"。
			 *
			 * ★ 2026-11-09：这条回落**只在"这部片有绑定号"时**才走 ——
			 *   没绑定号（新片 / 删了重建）时工作区里那些会话是**上一个项目**留下的，
			 *   认领它们就是"新片里出现旧片的对话"。宁可开一条新的。
			 */
			if (bound && ids0.length) {
				const sid = String(ids0[ids0.length - 1] || "");
				try {
					await Promise.resolve(api.uiWorkspace.openSession(sid));
					diag("回落到工作区已有的会话：" + sid + "（共 " + ids0.length + " 条）");
					await post("/filmflow/session", { root: p.root, sessionId: sid }).catch(() => { /* 忽略 */ });
					await renameTo(sid, wantedTitle);
					return;
				} catch (e) {
					/* 同上：这条也打不开就当没有，继续往下新建 —— 不许把上一个项目的会话留在右栏 */
					diag("回落也打不开（当作没有）：" + sid + " → " + String((e && e.message) || e));
				}
			}
			/*
			 * ★ 2026-11-09：新片要一条**真正的空会话**，用官方的 `sessions.create`。
			 *
			 * 为什么不能靠 openWorkspace：工作区按**路径**建的，删了片子再建同名片子，
			 * 工作区记录还在、里面还是旧片那两条会话 —— 实测 openWorkspace 回来后
			 * 工作区仍是 2 条（没新建），于是取"最后一条"又取回了旧片的会话，
			 * 等于把刚修掉的认领 bug 从后门放回来（trace：首次绑定取=980b9f9f…）。
			 * `sessions.create({cwd})` 是契约里"为一次新对话建会话"的入口，不依赖名单。
			 */
			let freshId = "";
			/*
			 * 目录还没 ready 就**不许建新会话** —— 见上面 openOne 的注释：
			 * 启动早期 retain 认不出任何 id，这时建会话 = 每启动一次多一条空会话。
			 */
			if (!listReady()) {
				throw new Error("会话目录还没 ready（不在这一轮建新会话，等重试）");
			}
			try {
				if (api.sessions && typeof api.sessions.create === "function") {
					/*
					 * 必须带 workspaceId：不带的话会话建出来了但**不进这个工作区的名单**
					 * （实测：create({cwd}) 返回了新 id，工作区仍是 2 条旧会话），
					 * 界面按工作区渲染 ⇒ 只剩「选择一个工作区开始」。
					 */
					freshId = String((await api.sessions.create({ workspaceId: ws.workspaceId, agentPreset: "filmflow" })) || "");
				}
			} catch (e) {
				diag("新建空会话失败，退回 openWorkspace：" + String((e && e.message) || e));
			}
			if (freshId) {
				api.uiWorkspace.openSession(freshId);
				const okFresh = await waitMain(freshId, 2500);
				try { localStorage.setItem(lastKey, freshId); } catch { /* 忽略 */ }
				await post("/filmflow/session", { root: p.root, sessionId: freshId }).catch(() => { /* 忽略 */ });
				await renameTo(freshId, wantedTitle);
				diag("新片首绑（sessions.create）：" + freshId + " 已切过去=" + String(okFresh));
				return;
			}
			await api.uiWorkspace.openWorkspace(ws.workspaceId, undefined, { agentPreset: "filmflow" });
			const ids = await readIds();
			const sessionId = String(ids[ids.length - 1] || "");
			diag("首次绑定：工作区 " + ws.workspaceId + "（会话 " + ids.length + " 条）取=" + (sessionId || "(空)"));
			if (sessionId && sessionId !== bound) {
				await post("/filmflow/session", { root: p.root, sessionId }).catch(() => { /* 记不上只是下次再建 */ });
			}
			await renameTo(sessionId, wantedTitle);
		}

		// ── 浮层 1：项目菜单（第一个页面，盖满内容区）────────────────────────
		/**
		 * 项目菜单浮层。
		 * @returns 盖住内容区的菜单，或 null。
		 */
		function MenuOverlay() {
			const screen = useScreen();
			if (screen !== "menu") return null;
			return h("div", { className: "ff-layer ff-layer-menu" }, h(ProjectsPanel));
		}

		// ── 浮层 2：画布（左边，让出右侧会话宽度）──────────────────────────
		/**
		 * 画布浮层 —— 同时负责把**官方中心列压成右侧一条**。
		 *
		 * ⚠️ 为什么要压官方中心列：对话只能在中心列里渲染（见 SCREEN 那段注释），
		 *   而用户要的是"画布在中间、会话在右边"。
		 *   ⇒ 中心列压到 430px 并靠右，剩下的宽度由这块浮层放画布。
		 *
		 * 怎么找中心列：右栏有一个**稳定的 data 属性** `[data-rightbar-col]`，
		 * 它的前一个兄弟节点就是中心列 —— 不依赖被压缩过的 class 名。
		 *
		 * 只加两个 inline 样式（maxWidth / marginLeft），离开时**原样还原**；
		 * 框架自己管的是 `grid-template-columns`，我没碰，所以不会打架。
		 * @returns 画布浮层，或 null。
		 */
		/**
		 * 「待确认提案」面板 —— 钉在会话框这一侧。
		 *
		 * ★ 2026-11-03 恢复（用户：「你把正确的那个 agent 提案确认卡给弄掉了，
		 *   结果保留了另一个藏在 step 流里的老选项卡」）。
		 *
		 * 之前 v2.58 撤掉它、只留 `tool.call.toolview` 的内联卡；但那张卡长在
		 * agent 的工具调用里，被折叠进「已调用工具 / 步骤」那一串里 —— 用户根本看不到，
		 * 于是「提案在哪、点哪确认」全凭自己去翻折叠块。
		 * 这里直接轮询提案表，把**本片所有 pending** 集中钉在会话框一侧：
		 * 一眼能看见、就地确认/驳回。
		 *
		 * 只查当前这部片（`?root=`）：以前不带 root 会把别的片的待确认也列进来。
		 * @returns 面板，或 null（没有待确认时完全不占地方）。
		 */
		function ProposalsDock() {
			const screen = useScreen();
			const [list, setList] = react.useState([]);
			const [busy, setBusy] = react.useState("");
			const [root, setRoot] = react.useState("");

			react.useEffect(() => {
				if (screen !== "work") return undefined;
				let alive = true;
				const tick = () => {
					const r0 = String(ENTERED || "");
					fetch("/filmflow/proposals" + (r0 ? "?root=" + encodeURIComponent(r0) : ""), { headers: { accept: "application/json" } })
						.then((r) => r.json())
						.then((j) => {
							if (!alive) return;
							const pending = (j.proposals || []).filter((p) => p.status === "pending");
							setList(pending);
							if (pending[0]) setRoot(pending[0].root || "");
						})
						.catch(() => { /* 读不到就算了 */ });
				};
				tick();
				const t = setInterval(tick, 3000);
				return () => { alive = false; clearInterval(t); };
			}, [screen]);

			if (screen !== "work" || !list.length) return null;

			const decide = async (pr, action) => {
				setBusy(pr.id);
				try {
					const res = await post("/filmflow/approve", { root: pr.root || root, id: pr.id, action });
					/*
					 * 宿主办不到（目标节点已经不在了）时回 action:'invalid' ——
					 * 不能当成功一样把卡静默拿掉，否则用户只会觉得「我点了但画布没变化」（2026-11-03）。
					 */
					if (res && res.action === "invalid") {
						setList((old) => old.map((x) => (x.id === pr.id
							? { ...x, err: "没执行：" + String(res.reason || "目标节点已不存在") }
							: x)));
						return;
					}
					setList((old) => old.filter((x) => x.id !== pr.id));
				} catch (e) {
					/* ★ 失败必须让人看见：以前这里静默吞掉，用户只会觉得"点了没反应" */
					setList((old) => old.map((x) => (x.id === pr.id
						? { ...x, err: String((e && e.message) || e) }
						: x)));
				} finally {
					setBusy("");
				}
			};

			return h("div", { className: "ff-dock" },
				h("div", { className: "ff-dock-hd" }, "待确认提案（" + list.length + "）"),
				h("div", { className: "ff-dock-list" }, list.map((pr) => {
					const s = pr.struct || {};
					const isStruct = String(pr.kind || "") === "struct";
					const what = isStruct
						? (Array.isArray(s.keys) && s.keys.length > 1
							? "删除 " + s.keys.length + " 个节点"
							: s.op === "delete" ? "删除节点 " + String(s.key || "")
							: s.op === "add" ? "新建节点（挂在 " + String(s.at || "") + " 下）"
							: s.op === "move" ? (s.dir === "up" ? "上移 " : "下移 ") + String(s.key || "")
							: s.op === "rename" ? "改名 " + String(s.key || "") + " → " + String(s.title || "")
							: JSON.stringify(s))
						: ((pr.node ? pr.node + " " : "") + (pr.nodeTitle || pr.src || ""));
					return h("div", { key: pr.id, className: "ff-dock-item" },
						h("div", { className: "ff-dock-t" }, (isStruct ? "结构：" : "内容：") + what),
						h("div", { className: "ff-dock-why" }, pr.why || "（没写理由）"),
						pr.err ? h("div", { className: "ff-dock-why", style: { color: "var(--dsw-alias-state-error-primary)" } }, "处理失败：" + pr.err) : null,
						h("div", { className: "ff-dock-btns" },
							h("button", {
								className: "ff-btn p",
								disabled: busy === pr.id,
								onClick: () => decide(pr, "approve"),
							}, busy === pr.id ? "处理中…" : (isStruct ? "确认，改结构" : "确认，写进画布")),
							h("button", {
								className: "ff-btn",
								disabled: busy === pr.id,
								onClick: () => decide(pr, "reject"),
							}, "驳回")));
				})));
		}

		/* ── 媒体查看器（全屏）──────────────────────────────────── */
		let VIEWER = null;                       // { root, item }
		const viewerSubs = new Set();
		/** 打开查看器（节点缩略图、素材库卡片都走这里）。 */
		function openViewer(v) {
			VIEWER = v;
			for (const f of [...viewerSubs]) { try { f(); } catch { /* 忽略 */ } }
		}
		/** 订阅查看器变化。 */
		function useViewer() {
			const [, force] = react.useReducer((x) => x + 1, 0);
			react.useEffect(() => { viewerSubs.add(force); return () => viewerSubs.delete(force); }, []);
			return VIEWER;
		}

		/**
		 * 全屏查看器：图片可放大看，视频/音频可播。
		 * @returns 查看器，或 null。
		 */
		function MediaViewer() {
			const v = useViewer();
			if (!v || !v.item) return null;
			const it = v.item;
			/*
			 * ★ 2026-11-15（用户：「点击放大浏览没有」）：手放的成品记录里没有 `type`
			 *   （只有 src/at/bytes），而这里按 `it.type` 分支渲染 ⇒ 三个分支全不命中，
			 *   点开来只剩一条标题栏 —— 看起来就是"点了没反应"。没 type 时按后缀判。
			 */
			const typ = String(
				it.type || (/\.(mp4|webm|mov|m4v)$/i.test(String(it.src || "")) ? "video"
					: /\.(mp3|wav|m4a|aac)$/i.test(String(it.src || "")) ? "audio" : "image"),
			);
			/*
			 * ★ 2026-11-15 修（用户：「还是预览不了」）：
			 *   实测 __ffVideoErr = /filmflow/assets?action=file&root=&p=… —— **root 是空的**，
			 *   宿主直接回 400/404，<video> 拿不到任何数据，界面就是 0:00 不动。
			 *   有些调用点（画布行、生成记录）没带 root，这里统一回落：调用点 → 当前项目 → state.current。
			 */
			const viewerRoot = String(v.root || (typeof current === "function" && current() && current().root) || (typeof S !== "undefined" && S && S.current) || "");
			/* "/" 开头的 src 是**已经成形的 URL**（库里的卡片文件、参考目录的直链），别再去套 assets 路由 */
			const url = String(it.src || "").startsWith("/")
				? String(it.src)
				: "/filmflow/assets?action=file&root=" + encodeURIComponent(viewerRoot) + "&p=" + encodeURIComponent(it.src);
			const close = () => openViewer(null);
			return h("div", { className: "ff-viewer", onClick: close },
				typ === "image" ? h("img", { src: url, onClick: (e) => e.stopPropagation() }) : null,
				/*
				 * ★ 2026-11-15（用户：「生成好的视频预览点开预览不动」）：
				 *   ① 带声音的 autoplay 会被 Chrome 直接拒（不是报错，是停在第一帧）⇒ muted + playsInline 才保证自动播起来，
				 *      用户要听声音点控制条上的喇叭即可；
				 *   ② preload="auto" 让它一开始就去取数据（配合宿主的 Range 支持）；
				 *   ③ 播放失败把原因显示出来，不再"看着像没反应"。
				 */
				typ === "video" ? h("video", {
					src: url, controls: true, autoPlay: true, muted: true, playsInline: true, preload: "auto",
					onClick: (e) => e.stopPropagation(),
					onLoadedData: (e) => { try { e.currentTarget.play().catch(() => { /* 交给控制条 */ }); } catch { /* 忽略 */ } },
					onError: () => { try { window.__ffVideoErr = String(url); } catch { /* 忽略 */ } },
				}) : null,
				typ === "audio" ? h("audio", { src: url, controls: true, autoPlay: true, preload: "auto", onClick: (e) => e.stopPropagation() }) : null,
				h("div", { className: "bar" },
					h("span", undefined, String(it.nodeTitle || it.node || "") + "　" + String(it.model || "")),
					h("button", { className: "ff-btn", onClick: (e) => { e.stopPropagation(); close(); } }, "关闭")));
		}
		/**
		 * 一句文本输入（替掉原生 prompt —— Electron 不支持，B54）。
		 * 角色库要在素材库里给一张图改角色名，就靠它（模块级：AssetsOverlay 是模块级组件）。
		 * @param label - 标题
		 * @param hint - 占位提示
		 * @param initial - 初值
		 * @returns {Promise<string|null>} 确定/回车 = 文本（可为空串）；取消 = null
		 */
		function askText(label, hint, initial) {
			return new Promise((resolve) => {
				for (const o of Array.from(document.querySelectorAll(".ff-asktext"))) {
					try { o.remove(); } catch { /* 忽略 */ }
				}
				const box = el("div", "ff-confirm ff-asktext");
				const tx = el("div", undefined, String(label || ""));
				tx.style.fontSize = "13px";
				tx.style.lineHeight = "1.5";
				box.append(tx);
				const inp = el("input");
				inp.type = "text";
				inp.placeholder = String(hint || "");
				inp.value = String(initial == null ? "" : initial);
				inp.style.cssText = "width:100%;box-sizing:border-box;font:inherit;font-size:12.5px;padding:6px 8px;"
					+ "border-radius:6px;border:1px solid var(--dsw-alias-border-l2);"
					+ "background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)";
				box.append(inp);
				const row = el("div", "ff-confirm-row");
				const no = el("button", "ff-btn", "取消");
				const yes = el("button", "ff-btn w", "确定");
				const done = (v) => {
					try { box.remove(); } catch { /* 忽略 */ }
					resolve(v);
				};
				no.addEventListener("click", (ev) => { ev.stopPropagation(); done(null); });
				yes.addEventListener("click", (ev) => { ev.stopPropagation(); done(String(inp.value || "")); });
				inp.addEventListener("keydown", (ev) => {
					if (ev.key === "Enter") { ev.preventDefault(); ev.stopPropagation(); done(String(inp.value || "")); }
					else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); done(null); }
				});
				row.append(no, yes);
				box.append(row);
				box.style.left = Math.round(window.innerWidth / 2 - 150) + "px";
				box.style.top = "120px";
				document.body.append(box);
				setTimeout(() => { try { inp.focus(); inp.select(); } catch { /* 忽略 */ } }, 30);
			});
		}


		function AssetsOverlay() {
			const screen = useScreen();
			const [items, setItems] = react.useState([]);
			const [projs, setProjs] = react.useState([]);
			const [credit, setCredit] = react.useState("");
			const [filter, setFilter] = react.useState("all");
			const [folder, setFolder] = react.useState("");
			const [roleOnly, setRoleOnly] = react.useState(false);
			const [err, setErr] = react.useState("");
			const [tick, setTick] = react.useState(0);
			const [libTab, setLibTab] = react.useState("项目");
			/* 场景库 / 道具库（2026-12-10） */
			const [subjItems, setSubjItems] = react.useState([]);
			const [newSubj, setNewSubj] = react.useState("");
			const [subjMsg, setSubjMsg] = react.useState("");
			const [makingSubj, setMakingSubj] = react.useState(false);
			const [libItems, setLibItems] = react.useState([]);
			/* 角色库直接新建（2026-12-09 用户：「角色库也要跟片库一样可以直接新建」） */
			const [newCard, setNewCard] = react.useState("");
			const [makingCard, setMakingCard] = react.useState(false);
			const [cardMsg, setCardMsg] = react.useState("");
			/* 画风库（2026-12-09 用户：「在素材库里面再建一个画风库」） */
			const [styleItems, setStyleItems] = react.useState([]);
			const [newStyle, setNewStyle] = react.useState("");
			const [makingStyle, setMakingStyle] = react.useState(false);
			const [styleMsg, setStyleMsg] = react.useState("");
			const reload = () => setTick((t) => t + 1);

			react.useEffect(() => {
				if (screen !== "assets") return undefined;
				let alive = true;
				fetch("/filmflow/media?action=credit", { headers: { accept: "application/json" } })
					.then((x) => x.json())
					.then((j) => { if (alive && j && j.credit) setCredit(String(j.credit)); })
					.catch(() => { /* 拿不到就不显示 */ });
				/*
				 * 项目清单也从 state 拿：素材库要「一个项目一个文件夹」，
				 * 没生成过素材的片也得有文件夹（2026-10-28 用户：分文件夹，一个项目一个）。
				 */
				fetch("/filmflow/state", { headers: { accept: "application/json" } })
					.then((x) => x.json())
					.then((j) => { if (alive) setProjs((j && j.projects) || []); })
					.catch(() => { /* 拿不到就只列有素材的 */ });
				fetch("/filmflow/assets?action=list", { headers: { accept: "application/json" } })
					.then((x) => x.json())
					.then((j) => { if (alive) setItems(j.items || []); })
					.catch((e) => { if (alive) setErr(String((e && e.message) || e)); });
				if (libTab === "画风") {
					/* 画风库：加载失败也重试几次（跟角色库同一个理由：启动初期宿主还没起好） */
					let tries = 0;
					const loadStyles = () => {
						if (!alive) return;
						fetch("/filmflow/style-library?action=list&t=" + Date.now(), { cache: "no-store", headers: { accept: "application/json" } })
							.then((x) => x.json())
							.then((j) => {
								if (alive && j && j.ok === true && Array.isArray(j.items)) { setStyleItems(j.items); return; }
								throw new Error("答复形状不对");
							})
							.catch(() => {
								if (!alive) return;
								if (tries++ < 5) setTimeout(loadStyles, 700);
							});
					};
					loadStyles();
				} else if (libTab !== "项目") {
					/*
					 * 会失败，而且失败得很难看：程序刚启动的 1–2 秒里宿主还没起好，
					 * 列表请求打空 ⇒ 人物库显示「0 张卡」，用户以为卡丢了（2026-11-30 实测到两次）。
					 * ⇒ 失败重试 4 次（0.8s 一次），全失败才认空 —— 不要用空数组盖掉已有的。
					 */
					let tries = 0;
					const loadCards = () => {
						if (!alive) return;
						fetch("/filmflow/library?action=list&t=" + Date.now(), { cache: "no-store", headers: { accept: "application/json" } })
							.then((x) => x.json())
							.then((j) => {
								/*
								 * 光看"没抛异常"不够：路由还没挂上时，静态兜底会回一个
								 * 200 的空对象 ⇒ `items` 是 undefined ⇒ 显示 0 张卡，
								 * 而且永远不重试（实测：刚启动点进人物库就是这个）。
								 * 所以**答复形状不对也算失败**，要重试。
								 */
								if (alive && j && j.ok === true && Array.isArray(j.items)) { setLibItems(j.items); return; }
								throw new Error("答复形状不对");
							})
							.catch(() => {
								if (!alive) return;
								if (tries++ < 5) setTimeout(loadCards, 700);
							});
					};
					loadCards();
				}
				return () => { alive = false; };
			}, [screen, tick, libTab]);

			if (screen !== "assets") return null;
			if (libTab === "画风") {
				syncRailWidth();
				const styleCover = (c) => {
					const im = (Array.isArray(c.images) ? c.images : [])[0];
					return im && im.file
						? "/filmflow/style-library?action=file&id=" + encodeURIComponent(c.id) + "&f=" + encodeURIComponent(String(im.file))
						: "";
				};
				const fetchStyles = () => fetch("/filmflow/style-library?action=list&t=" + Date.now(), { cache: "no-store", headers: { accept: "application/json" } })
					.then((x) => x.json());
				const reloadStyles = () => { fetchStyles().then((j) => { if (j && Array.isArray(j.items)) setStyleItems(j.items); }).catch(() => { /* 忽略 */ }); };
				const openStyleEditor = (cardIn) => {
					let card = cardIn;
					const mask = el("div");
					mask.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99999;display:flex;align-items:center;justify-content:center";
					const box = el("div");
					box.style.cssText = "width:520px;max-height:86vh;overflow:auto;border-radius:12px;background:#1c1c20;color:#eee;padding:16px;display:flex;flex-direction:column;gap:10px";
					mask.append(box);
					const close = () => { try { document.body.removeChild(mask); } catch { /* 已关 */ } };
					const nameInp = el("input");
					nameInp.value = String(card.name || "");
					nameInp.placeholder = "名字";
					nameInp.style.cssText = "padding:7px 9px;border-radius:7px;border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.06);color:#eee";
					box.append(nameInp);
					const ta = el("textarea");
					ta.value = String(card.text || "");
					ta.placeholder = "口径";
					ta.rows = 6;
					ta.style.cssText = "padding:8px;border-radius:7px;border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.06);color:#eee;font:inherit;resize:vertical";
					box.append(ta);
					const pics = el("div");
					pics.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
					const renderPics = () => {
						pics.innerHTML = "";
						for (const im of (card.images || [])) {
							const wrapEl = el("div");
							wrapEl.style.cssText = "position:relative";
							const img = el("img");
							img.src = "/filmflow/style-library?action=file&id=" + encodeURIComponent(card.id) + "&f=" + encodeURIComponent(String(im.file));
							img.style.cssText = "width:84px;height:84px;object-fit:cover;border-radius:8px;display:block";
							const x = el("button", "ff-btn", "✕");
							x.style.cssText = "position:absolute;right:-6px;top:-6px;width:20px;height:20px;border-radius:10px;font-size:10px;line-height:1;padding:0";
							x.addEventListener("click", async () => {
								try {
									await post("/filmflow/style-library", { action: "removeFile", id: card.id, file: im.file });
									const j = await fetchStyles();
									const fresh = (j.items || []).find((y) => y.id === card.id);
									if (fresh) card = fresh;
									renderPics(); reloadStyles();
								} catch (e) { showNote("删不掉：" + String((e && e.message) || e), "warn"); }
							});
							wrapEl.append(img, x);
							pics.append(wrapEl);
						}
						if (!(card.images || []).length) pics.append(el("div", undefined, "还没有图"));
					};
					renderPics();
					box.append(pics);
					const file = el("input");
					file.type = "file";
					file.accept = "image/*";
					file.multiple = true;
					file.style.display = "none";
					const addBtn = el("button", "ff-btn", "添加图");
					addBtn.addEventListener("click", () => file.click());
					file.addEventListener("change", async () => {
						try {
							for (const f of Array.from(file.files || [])) {
								const data = await new Promise((res2, rej2) => {
									const fr = new FileReader();
									fr.onload = () => res2(String(fr.result || "").split(",")[1] || "");
									fr.onerror = () => rej2(new Error("读文件失败"));
									fr.readAsDataURL(f);
								});
								await post("/filmflow/style-library", { action: "addFile", id: card.id, filename: f.name, data });
							}
							const j = await fetchStyles();
							const fresh = (j.items || []).find((y) => y.id === card.id);
							if (fresh) card = fresh;
							renderPics(); reloadStyles();
						} catch (e) { showNote("加图失败：" + String((e && e.message) || e), "warn"); }
					});
					box.append(file, addBtn);
					const row = el("div");
					row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:4px";
					const bDel = el("button", "ff-btn", "删除");
					const bClose = el("button", "ff-btn", "关闭");
					const bSave = el("button", "ff-btn p", "保存");
					row.append(bDel, bClose, bSave);
					box.append(row);
					bClose.addEventListener("click", close);
					mask.addEventListener("click", (ev) => { if (ev.target === mask) close(); });
					bSave.addEventListener("click", async () => {
						try {
							await post("/filmflow/style-library", { action: "save", card: { id: card.id, name: nameInp.value.trim() || card.name, text: ta.value } });
							reloadStyles(); close();
						} catch (e) { showNote("没保存成：" + String((e && e.message) || e), "warn"); }
					});
					bDel.addEventListener("click", async () => {
						if (!confirm("删掉这套画风？")) return;
						try {
							await post("/filmflow/style-library", { action: "delete", id: card.id });
							reloadStyles(); close();
						} catch (e) { showNote("删不掉：" + String((e && e.message) || e), "warn"); }
					});
					document.body.append(mask);
				};
				const createStyle = async () => {
					const name = String(newStyle || "").trim();
					if (!name) { setStyleMsg("先起个名字"); return; }
					setMakingStyle(true);
					setStyleMsg("");
					try {
						const j = await post("/filmflow/style-library", { action: "save", card: { name, text: "" } });
						const c = j && j.card;
						if (!c || !c.id) throw new Error("宿主没回卡片");
						setNewStyle("");
						setStyleItems((old) => [c].concat(old || []));
						openStyleEditor(c);
					} catch (e) {
						setStyleMsg("没建成：" + String((e && e.message) || e));
					}
					setMakingStyle(false);
				};
				return h("div", { className: "ff-assets" },
					h("div", { className: "ff-assets-bar" },
						h("span", { className: "ff-docs-hd" }, "素材库"),
						["项目", "角色", "画风", "场景", "道具"].map((tab) => h("button", {
							key: "tab-" + tab,
							className: "ff-btn" + (libTab === tab ? " p" : ""),
							onClick: () => setLibTab(tab),
						}, tab)),
						h("span", { className: "ff-docs-meta" }, "画风库 · " + styleItems.length + " 套"),
						h("span", { style: { flex: 1 } }),
					),
					h("div", { className: "ff-assets-new" },
						h("div", { className: "ff-new" },
							h("div", { className: "ff-new-row" },
								h("input", {
									className: "ff-new-name",
									placeholder: "新画风名",
									value: newStyle,
									disabled: makingStyle,
									onChange: (e) => setNewStyle(e.target.value),
									onKeyDown: (e) => { if (e.key === "Enter") createStyle(); },
								}),
								h("button", {
									className: "ff-btn p",
									disabled: makingStyle,
									onClick: createStyle,
								}, makingStyle ? "建立中…" : "新建画风")),
							styleMsg ? h("div", { className: "ff-msg" }, styleMsg) : null)),
					h("div", { className: "ff-assets-grid" },
						styleItems.length ? styleItems.map((c) => h("div", {
							key: c.id,
							className: "ff-asset-card",
							onClick: () => openStyleEditor(c),
						},
							styleCover(c)
								? h("img", { className: "im", src: styleCover(c), loading: "lazy" })
								: h("div", { className: "im", style: { display: "flex", alignItems: "center", justifyContent: "center", color: "#777", fontSize: 12 } }, "（还没有图）"),
							h("div", { className: "info" },
								h("div", { className: "t" }, String(c.name || "")),
								h("div", { className: "m" }, "图 " + (c.images || []).length + (String(c.text || "").trim() ? " · 有口径" : "")))))
							: h("div", { className: "ff-media-empty", style: { gridColumn: "1/-1", margin: "auto" } }, "画风库还是空的")),
					err ? h("div", { className: "ff-media-empty", style: { margin: "auto" } }, err) : null);
			}
			if (libTab === "场景" || libTab === "道具") {
				syncRailWidth();
				const subjKind = libTab === "场景" ? "scene" : "prop";
				const label = libTab;
				const loadSubj = () => {
					fetch("/filmflow/subject?action=list&kind=" + subjKind + "&t=" + Date.now(), { cache: "no-store", headers: { accept: "application/json" } })
						.then((x) => x.json())
						.then((j) => { if (j && j.ok && Array.isArray(j.items)) setSubjItems(j.items); })
						.catch(() => { /* 启动初期读不到，下次再刷 */ });
				};
				const createSubj = async () => {
					const name = String(newSubj || "").trim();
					if (!name) { setSubjMsg("先起个名字"); return; }
					setMakingSubj(true);
					setSubjMsg("");
					try {
						const j = await post("/filmflow/subject", { action: "save", kind: subjKind, card: { name, text: "" } });
						const c = j && j.card;
						if (!c || !c.id) throw new Error("宿主没回卡片");
						setNewSubj("");
						setSubjItems((old) => [c].concat(old || []));
						setSubjMsg("已新建「" + String(c.name || name) + "」");
					} catch (e) { setSubjMsg("没建成：" + String((e && e.message) || e)); }
					setMakingSubj(false);
				};
				const takeSubj = async (c) => {
					let root = "";
					try { root = String(localStorage.getItem("filmflow.entered") || ""); } catch { root = ""; }
					if (!root) { showNote("先进入一部片，再点卡片取用", "warn"); return; }
					try {
						const j = await post("/filmflow/subject", { action: "use", kind: subjKind, root, id: c.id });
						showNote("已取用「" + String((j && j.title) || c.name) + "」", "ok");
					} catch (e) { showNote("取用失败：" + String((e && e.message) || e), "warn"); }
				};
				if (!subjItems.length) loadSubj();
				const coverOf = (c) => {
					const im = (c.images || [])[0];
					return im ? "/filmflow/subject?action=file&kind=" + subjKind + "&id=" + encodeURIComponent(c.id) + "&f=" + encodeURIComponent(im.file) : "";
				};
				return h("div", { className: "ff-assets" },
					h("div", { className: "ff-assets-bar" },
						h("span", { className: "ff-docs-hd" }, "素材库"),
						["项目", "角色", "画风", "场景", "道具"].map((tab) => h("button", {
							key: "tab-" + tab,
							className: "ff-btn" + (libTab === tab ? " p" : ""),
							onClick: () => { setLibTab(tab); setSubjItems([]); setSubjMsg(""); },
						}, tab)),
						h("span", { className: "ff-docs-meta" }, label + "库 · " + subjItems.length + " 个"),
						h("span", { style: { flex: 1 } }),
						h("button", { className: "ff-btn", onClick: loadSubj }, "刷新")),
					h("div", { className: "ff-assets-new" },
						h("div", { className: "ff-new" },
							h("div", { className: "ff-new-row" },
								h("input", {
									className: "ff-new-name",
									placeholder: "新" + label + "名",
									value: newSubj,
									disabled: makingSubj,
									onChange: (e) => setNewSubj(e.target.value),
									onKeyDown: (e) => { if (e.key === "Enter") createSubj(); },
								}),
								h("button", { className: "ff-btn p", disabled: makingSubj, onClick: createSubj }, makingSubj ? "建立中…" : "新建" + label)),
							subjMsg ? h("div", { className: "ff-msg" }, subjMsg) : null)),
					h("div", { className: "ff-assets-grid" },
						subjItems.length ? subjItems.map((c) => h("div", {
							key: c.id,
							className: "ff-asset-card",
							title: "点一下：取用进当前这部片",
							onClick: () => takeSubj(c),
						},
							coverOf(c)
								? h("img", { className: "im", src: coverOf(c), loading: "lazy" })
								: h("div", { className: "im", style: { display: "flex", alignItems: "center", justifyContent: "center", color: "#777", fontSize: 12 } }, "（还没有图）"),
							h("div", { className: "info" },
								h("div", { className: "t" }, String(c.name || "")),
								h("div", { className: "m" }, "图 " + ((c.images || []).length) + (String(c.text || "").trim() ? " · 有说明" : "")))))
							: h("div", { className: "ff-media-empty", style: { gridColumn: "1/-1", margin: "auto" } }, label + "库还是空的")),
					err ? h("div", { className: "ff-media-empty", style: { margin: "auto" } }, err) : null);
			}
			if (libTab !== "项目") {
				syncRailWidth();
				const cardImgUrl = (c) => {
					const im = cardCoverOf(c);
					return im ? "/filmflow/library?action=file&id=" + encodeURIComponent(c.id) + "&f=" + encodeURIComponent(im.file) : "";
				};
				/*
				 * 角色库新建（2026-12-09 用户）：「跟片库一样可以直接新建」。
				 * 片库是「片名 + 骨架包 → 新建片子」；角色没有骨架包，就是一个名字 →
				 * 建完立刻进这张卡自己的画布（跟点开一张卡一样）。
				 * 同名已经有卡时不再偷偷并进去，直接打开那张（说不清是新建还是打开）。
				 */
				const createCard = async () => {
					const name = String(newCard || "").trim();
					if (!name) { setCardMsg("先给角色起个名字"); return; }
					const same = (libItems || []).find((x) => String(x.name || "").trim() === name);
					if (same) { setCardMsg("已经有「" + name + "」了，直接打开它"); setNewCard(""); openCardScreen(same); return; }
					setMakingCard(true);
					setCardMsg("");
					try {
						/* 起手就给一个 `## 身份`：跟画布上新建角色模块写出来的第一份 md 一致 */
						const j = await post("/filmflow/library", { action: "save", card: { name, sections: [{ title: "身份", body: "" }] } });
						const c = j && j.card;
						if (!c || !c.id) throw new Error("宿主没回卡片");
						setNewCard("");
						setLibItems((old) => [c].concat(old || []));
						setCardMsg("已新建「" + String(c.name || name) + "」");
						openCardScreen(c);
					} catch (e) {
						setCardMsg("没建成：" + String((e && e.message) || e));
					}
					setMakingCard(false);
				};
				return h("div", { className: "ff-assets" },
					h("div", { className: "ff-assets-bar" },
						h("span", { className: "ff-docs-hd" }, "素材库"),
						["项目", "角色", "画风", "场景", "道具"].map((tab) => h("button", {
							key: "tab-" + tab,
							className: "ff-btn" + (libTab === tab ? " p" : ""),
							onClick: () => setLibTab(tab),
						}, tab)),
						h("span", { className: "ff-docs-meta" }, "角色库 · " + libItems.length + " 张卡（全局）"),
						h("span", { style: { flex: 1 } }),
					),
					h("div", { className: "ff-assets-new" },
						h("div", { className: "ff-new" },
							h("div", { className: "ff-new-row" },
								h("input", {
									className: "ff-new-name",
									placeholder: "新角色名",
									value: newCard,
									disabled: makingCard,
									onChange: (e) => setNewCard(e.target.value),
									onKeyDown: (e) => { if (e.key === "Enter") createCard(); },
								}),
								h("button", {
									className: "ff-btn p",
									disabled: makingCard,
									onClick: createCard,
								}, makingCard ? "建立中…" : "新建角色")),
							cardMsg ? h("div", { className: "ff-msg" }, cardMsg) : null)),
					h("div", { className: "ff-assets-grid" },
						libItems.length ? libItems.map((c) => h("div", {
							key: c.id,
							className: "ff-asset-card",
							title: "点开：进这个角色自己的画布",
							onClick: () => openCardScreen(c),
						},
							cardImgUrl(c)
								? h("img", { className: "im", src: cardImgUrl(c), loading: "lazy" })
								: h("div", { className: "im", style: { display: "flex", alignItems: "center", justifyContent: "center", color: "#777", fontSize: 12 } }, "（还没有图）"),
							h("div", { className: "info" },
								h("div", { className: "t" }, String(c.name || "")),
								h("div", { className: "m" },
								"图 " + cardPicsOf(c).length + " · " + (c.voice ? "有音色" : "无音色")
								+ (c.from && c.from.project ? "　来自 " + c.from.project : "")))))
							: h("div", { className: "ff-media-empty", style: { gridColumn: "1/-1", margin: "auto" } }, "角色库还是空的：上面写个名字就能新建")),
					err ? h("div", { className: "ff-media-empty", style: { margin: "auto" } }, err) : null);
			}
			syncRailWidth();

			const ROOTOF = (it) => String(it.root || folder || "");
			const setStateOf = (it, st) => {
				post("/filmflow/assets", { action: "state", root: ROOTOF(it), id: it.id, state: st })
					.then(reload)
					.catch((e) => setErr(String((e && e.message) || e)));
			};
			const setRoleOf = async (it) => {
				const nm = await askText("素材角色 · 角色名", "名字", String((it.role && it.role.name) || ""));
				if (nm === null) return;
				post("/filmflow/assets", { action: "role", root: ROOTOF(it), id: it.id, name: nm })
					.then(reload)
					.catch((e) => setErr(String((e && e.message) || e)));
			};
			const delOf = (it) => {
				if (!confirm("删掉这条素材？")) return;
				post("/filmflow/assets", { action: "remove", root: ROOTOF(it), id: it.id })
					.then(reload)
					.catch((e) => setErr(String((e && e.message) || e)));
			};

			/* 项目文件夹：先按全部项目铺一遍（空文件夹也在），再把素材归进去 */
			const folders = [];
			for (const p of projs) {
				const root = String(p.root || "");
				if (!root) continue;
				const title = String(p.title || "").split("·")[0].trim();
				folders.push({
					root,
					film: title || root.split(/[\\/]/).pop(),
					count: 0,
					last: "",
				});
			}
			for (const it of items) {
				const key = String(it.root || "");
				let f = folders.find((x) => x.root === key);
				if (!f) {
					f = {
						root: key,
						film: String(it.film || (key ? key.split(/[\\/]/).pop() : "未归片")),
						count: 0,
						last: "",
					};
					folders.push(f);
				}
				f.count += 1;
				const at = String(it.at || "");
				if (at > f.last) f.last = at;
			}
			folders.sort((a, b) => {
				if (a.last !== b.last) return String(b.last).localeCompare(String(a.last));
				return String(a.film).localeCompare(String(b.film), "zh");
			});

			const roles = items.filter((x) => x.role && String(x.role.name || "").trim());
			const inside = items.filter((x) => String(x.root || "") === folder);
			const shown = roleOnly
				? roles.filter((x) => filter === "all" || x.type === filter)
				: inside.filter((x) => filter === "all" || x.type === filter);
			const cur = folders.find((f) => f.root === folder) || null;

			const card = (it, showFilm) => {
				const r = ROOTOF(it);
				const url = "/filmflow/assets?action=file&root=" + encodeURIComponent(r) + "&p=" + encodeURIComponent(it.src);
				const st = String(it.state || "candidate");
				return h("div", {
					key: String(r) + "|" + it.id,
					className: "ff-asset-card" + (st === "accepted" ? " p" : ""),
					onClick: () => openViewer({ root: r, item: it }),
				},
					it.type === "image"
						? h("img", { className: "im", src: url, loading: "lazy" })
						: it.type === "video"
							? h("video", { className: "im", src: url, preload: "metadata", muted: true })
							: h("div", { className: "im", style: { display: "flex", alignItems: "center", justifyContent: "center", color: "#bbb", fontSize: 13 } }, "🔊 音频"),
					h("div", { className: "info" },
						h("div", { className: "t" }, (st === "accepted" ? "✓ " : "") + String(it.nodeTitle || it.node || "")),
						h("div", { className: "m" }, (showFilm ? String(it.film || "") + "　" : "")
							+ (it.role && it.role.name ? "★ " + String(it.role.name) + "　" : "")
							+ String(it.model || "") + "　" + new Date(it.at).toLocaleDateString()),
						h("div", { className: "ff-asset-acts" },
							it.type !== "audio"
								? h("button", {
									className: "ff-btn",
									onClick: (e) => { e.stopPropagation(); setStateOf(it, st === "accepted" ? "candidate" : "accepted"); },
								}, st === "accepted" ? "取消采用" : "采用")
								: null,
							h("button", {
								className: "ff-btn",
								onClick: (e) => { e.stopPropagation(); void setRoleOf(it); },
							}, it.role && it.role.name ? "改角色名" : "设为角色"),
							h("button", {
								className: "ff-btn",
								onClick: (e) => { e.stopPropagation(); delOf(it); },
							}, "删"))));
			};

			return h("div", { className: "ff-assets" },
				h("div", { className: "ff-assets-bar" },
					roleOnly
						? h("button", { className: "ff-crumb", onClick: () => setRoleOnly(false) }, "← 素材库")
						: folder
							? h("button", { className: "ff-crumb", onClick: () => setFolder("") }, "← 素材库")
							: h("span", { className: "ff-docs-hd" }, "素材库"),
					/* 页签在三个分支里各画一次（项目 / 角色 / 画风），列表必须一致 ——
					 * 2026-12-10 用户报「画风有时候看不到」：项目那一栏漏了「画风」。 */
					["项目", "角色", "画风", "场景", "道具"].map((tab) => h("button", {
						key: "tab-" + tab,
						className: "ff-btn" + (libTab === tab ? " p" : ""),
						onClick: () => { setLibTab(tab); setFolder(""); setRoleOnly(false); setFilter("all"); },
					}, tab)),
					h("span", { className: "ff-docs-meta" },
						roleOnly
							? "素材角色 · " + shown.length + " 个角色图（跨项目）"
							: folder
								? (cur ? cur.film : "项目") + " · " + shown.length + " / " + inside.length + " 条"
								: folders.length + " 个项目 · " + items.length + " 条"),
					credit ? h("span", { className: "ff-docs-meta", title: "小云雀积分余额" }, "积分 " + credit) : null,
					h("span", { style: { flex: 1 } }),
					(!folder && !roleOnly)
						? h("button", { className: "ff-btn", onClick: () => { setRoleOnly(true); setFilter("all"); } }, "素材角色（" + roles.length + "）")
						: null,
					(folder || roleOnly) ? ["all", "image", "video", "audio"].map((t) => h("button", {
						key: t,
						className: "ff-btn" + (filter === t ? " p" : ""),
						onClick: () => setFilter(t),
					}, t === "all" ? "全部" : t === "image" ? "图片" : t === "video" ? "视频" : "音频")) : null,
					h("div", { className: "ff-btn", onClick: () => setScreen(ENTERED ? "work" : "menu") }, ENTERED ? "回画布" : "返回片库")),
				err ? h("div", { className: "ff-media-empty", style: { margin: "auto" } }, err) : null,
				roleOnly
					? h("div", { className: "ff-assets-grid" },
						shown.length ? shown.map((it) => card(it, true))
							: h("div", { className: "ff-media-empty", style: { gridColumn: "1/-1", margin: "auto" } },
								"还没有角色"))
					: !folder
						? h("div", { className: "ff-folder-grid" },
							folders.length ? folders.map((f) => h("div", {
								key: f.root || f.film,
								className: "ff-folder",
								onClick: () => { setFolder(f.root); setFilter("all"); },
							},
								h("div", { className: "ff-folder-ic" }, "📁"),
								h("div", { className: "ff-folder-t" }, f.film),
								h("div", { className: "ff-folder-m" }, f.count + " 条素材"))) :
							h("div", { className: "ff-media-empty", style: { margin: "auto" } }, err || "还没有任何素材"))
						: h("div", { className: "ff-assets-grid" },
							shown.length ? shown.map((it) => card(it, false))
								: h("div", { className: "ff-media-empty", style: { gridColumn: "1/-1", margin: "auto" } }, "这个项目还没有素材")));
		}
		/**
		 * 左侧竖条的真实宽度写进 CSS 变量。
		 *
		 * ⚠ 必须放在**模块级**：素材库面板（AssetsOverlay）是模块级组件，
		 * 而竖条是画布闭包里渲染的。放进闭包 → 面板渲染时 ReferenceError → 整个面板不出现
		 * （我第一次就放错了，表现正是"点素材库没反应"）。
		 */
		function syncRailWidth() {
			try {
				const rail = document.querySelector(".ff-rail");
				if (!rail) return;
				const w = Math.ceil(rail.getBoundingClientRect().right);
				document.documentElement.style.setProperty("--ff-rail-w", w + "px");
			} catch { /* 忽略 */ }
		}

		/**
		 * API 设置：只管 Agent 用哪把 Key / 哪个地址 / 哪个模型。
		 *
		 * 用户 2026-10-28：「已配置的要写出来」「agent 只允许配一个 api」「别写多余的文案」。
		 * ⇒ 只有一个接口；Key 直接显示（本机）；除了「改完重启生效」不多写一个字。
		 */
		function SettingsOverlay() {
			const screen = useScreen();
			const [state, setState] = react.useState(null);
			const [key, setKey] = react.useState("");
			const [baseURL, setBaseURL] = react.useState("");
			const [model, setModel] = react.useState("");
			const [msg, setMsg] = react.useState("");
			const [saving, setSaving] = react.useState(false);
			/* AIGC（火山引擎）：方舟 + 豆包语音，2026-10-30 用户要求 */
			const [aigc, setAigc] = react.useState(null);
			const [ark, setArk] = react.useState("");
			const [speech, setSpeech] = react.useState("");
			const [aigcMsg, setAigcMsg] = react.useState("");
			const [aigcSaving, setAigcSaving] = react.useState(false);

			react.useEffect(() => {
				if (screen !== "settings") return undefined;
				let alive = true;
				fetch("/filmflow/agent-api", { headers: { accept: "application/json" } })
					.then((r) => r.json())
					.then((j) => {
						if (!alive) return;
						setState(j);
						setKey(String((j && j.keyValue) || ""));
						setBaseURL(String((j && j.baseURL) || ""));
						setModel(String((j && j.model) || ""));
					})
					.catch(() => { if (alive) setState({ key: false }); });
				fetch("/filmflow/aigc", { headers: { accept: "application/json" } })
					.then((r) => r.json())
					.then((j) => {
						if (!alive || !j || !j.ok) return;
						setAigc(j);
						setArk(String((j.ark && j.ark.value) || ""));
						setSpeech(String((j.speech && j.speech.value) || ""));
					})
					.catch(() => { if (alive) setAigc({ ark: {}, speech: {} }); });
				return () => { alive = false; };
			}, [screen]);

			if (screen !== "settings") return null;
			syncRailWidth();

			const save = async (clearKey) => {
				setSaving(true);
				setMsg("");
				try {
					const body = clearKey
						? { clearKey: true }
						: { key: key.trim(), baseURL: baseURL.trim(), model: model.trim() };
					const j = await (await fetch("/filmflow/agent-api", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(body),
					})).json();
					if (!j.ok) throw new Error(j.error || "保存失败");
					const fresh = await (await fetch("/filmflow/agent-api", { headers: { accept: "application/json" } })).json();
					setState(fresh);
					setKey(String((fresh && fresh.keyValue) || ""));
					setMsg((clearKey ? "已清除" : "已保存") + " · 重启片场后生效");
				} catch (e) {
					setMsg(String((e && e.message) || e));
				} finally {
					setSaving(false);
				}
			};

			const field = (label, value, onChange, placeholder, type) => h("div", { className: "ff-set-row" },
				h("div", { className: "ff-set-label" }, label),
				h("div", { className: "ff-set-line" },
					h("input", {
						className: "ff-set-input",
						type: type || "text",
						placeholder,
						value,
						onChange: (e) => onChange(e.target.value),
					})));

			/* AIGC（火山引擎）：保存即生效，不需要重启 */
			const saveAigc = async (clearWhat) => {
				setAigcSaving(true);
				setAigcMsg("");
				try {
					const body = clearWhat
						? { ["clear" + clearWhat]: true }
						: { ark: ark.trim(), speech: speech.trim() };
					const j = await (await fetch("/filmflow/aigc", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(body),
					})).json();
					if (!j.ok) throw new Error(j.error || "保存失败");
					const fresh = await (await fetch("/filmflow/aigc", { headers: { accept: "application/json" } })).json();
					setAigc(fresh);
					setArk(String((fresh.ark && fresh.ark.value) || ""));
					setSpeech(String((fresh.speech && fresh.speech.value) || ""));
					setAigcMsg((clearWhat ? "已清除" : "已保存") + " · 生成时立即生效");
				} catch (e) {
					setAigcMsg(String((e && e.message) || e));
				} finally {
					setAigcSaving(false);
				}
			};

			return h("div", { className: "ff-docs ff-settings" },
				h("div", { className: "ff-docs-bar" },
					h("span", { className: "ff-docs-hd" }, "API 设置"),
					h("span", { style: { flex: 1 } }),
					h("div", { className: "ff-btn", onClick: () => setScreen(ENTERED ? "work" : "menu") }, ENTERED ? "回画布" : "返回片库")),
				h("div", { className: "ff-set-body" },
					h("div", { className: "ff-set-hd" }, "Agent 设置"),
					field("API Key", key, setKey, "sk-…"),
					field("Base URL", baseURL, setBaseURL, "https://api.deepseek.com/anthropic"),
					field("模型名", model, setModel, "deepseek-flash"),
					h("div", { className: "ff-set-actions" },
						h("button", { className: "ff-btn p", disabled: saving, onClick: () => save(false) }, saving ? "保存中…" : "保存"),
						h("button", { className: "ff-btn", disabled: saving, onClick: () => save(true) }, "清除 Key")),
					msg ? h("div", { className: "ff-set-msg" }, msg) : null,
					h("div", { className: "ff-set-hint" }, "改完重启片场生效"),

					h("div", { className: "ff-set-hr" }),
					h("div", { className: "ff-set-hd" }, "AIGC 设置"),
					h("div", { className: "ff-set-sub" },
						"只接火山"),
					field("方舟 API Key", ark, setArk, "ark-…"),
					field("豆包语音 Key", speech, setSpeech, ""),
					h("div", { className: "ff-set-actions" },
						h("button", { className: "ff-btn p", disabled: aigcSaving, onClick: () => saveAigc("") }, aigcSaving ? "保存中…" : "保存"),
						h("button", { className: "ff-btn", disabled: aigcSaving, onClick: () => saveAigc("Ark") }, "清除方舟"),
						h("button", { className: "ff-btn", disabled: aigcSaving, onClick: () => saveAigc("Speech") }, "清除语音")),
					aigcMsg ? h("div", { className: "ff-set-msg" }, aigcMsg) : null,
					h("div", { className: "ff-set-hint" },
						"")));
		}
		/** 节点库分类（和宿主 filmflow_templates 的 tag 规则保持一致）。 */
		function libCat(t) {
			const id = String((t && t.id) || "");
			if (t && t.kind === "media") return "媒体";
			if (/-model$/.test(String((t && t.id) || ""))) return "模型";
			if (["facts", "script", "storyboard", "audio-prompt", "video-prompt", "video-gen", "blank"].includes(id)) return "流程";
			if (/^(character|identity|personality|appearance|costume)/.test(id)) return "角色";
			if (/^(worldview|cognition|timeline|scene|props)$/.test(id)) return "世界";
			if (/^(visual|art-style|color|lighting|camera|aspect)$/.test(id)) return "视觉";
			if (/^(scifi-setting|theme-image|factions|power-system|comedy-beat)$/.test(id)) return "类型";
			if (/^(project-brief|drama-outline|episode-outline|foreshadow|arc)$/.test(id)) return "剧集";
			if (/^(selling-points|creative-concept|version-matrix)$/.test(id)) return "广告";
			if (/^(topic-thesis|interviewees|interview-outline|footage)$/.test(id)) return "纪录片";
			if (/^(song-structure|beat-map|visual-motif)$/.test(id)) return "MV";
			if (/^(structure-script)$/.test(id)) return "企业";
			if (/^(style|model|audio-style|animation-style)$/.test(id)) return "风格";
			return "其它";
		}

		/** 一个模板的形态标签（节点库卡片上那一排小字）。 */
		function libShape(t) {
			if (t && t.kind === "media") return "媒体 · " + String(t.mediaType || "image");
			if (t && t.files) return "一文件一节点";
			const k = t && t.shape && t.shape.kind;
			if (k === "list") return "列表";
			if (k === "table") return "表格";
			if (k === "matrix") return "矩阵";
			if (k === "select") return "选择器";
			return "文本";
		}

		/**
		 * 节点库页面（用户 2026-10-28：「新设计一个节点库页面，里面放所有种类的节点，
		 * 并标注好节点的功能/使用方法」）。
		 *
		 * 数据来自 `/filmflow/templates?full=1`：59 个模板 + 每个模板的
		 * doctrine（怎么用）与出现在哪些预设里（在哪能用）。
		 * @returns 节点库浮层，或 null。
		 */
		function NodeLibraryOverlay() {
			const screen = useScreen();
			const [data, setData] = react.useState(null);
			const [err, setErr] = react.useState("");
			const [q, setQ] = react.useState("");
			const [cat, setCat] = react.useState("全部");
			const [open, setOpen] = react.useState({});
			/*
			 * ⚠️ `tick` 必须**先声明**再进 useEffect 的依赖数组（2026-10-30 实测踩到）：
			 *   原来 `[screen, tick]` 写在 `const [tick,setTick]` 之前 ⇒ 每次渲染都抛
			 *   ReferenceError: Cannot access 'tick' before initialization ⇒ slot entry 崩溃
			 *   ⇒ 节点库整页不显示，用户看到的是底下那个 agent 会话框。
			 */
			const [tick, setTick] = react.useState(0);

			react.useEffect(() => {
				if (screen !== "library") return undefined;
				let alive = true;
				let timer = null;
				let tries = 0;
				/*
				 * ★ 失败要重试（2026-10-29 实测踩到）：片场窗口比服务先起来时，
				 * 这一次 fetch 会失败，页面就永远停在「0 个节点模板」——用户看到的
				 * 是"节点库是空的"，而且没有任何重试入口。
				 * 现在：自动重试 8 次（间隔 2.5s），仍失败才显示错误 + 重试按钮。
				 */
				const load = () => {
					tries += 1;
					fetch("/filmflow/templates?full=1", { headers: { accept: "application/json" } })
						.then((x) => { if (!x.ok) throw new Error("HTTP " + x.status); return x.json(); })
						.then((j) => {
							if (!alive) return;
							if (!j || !Array.isArray(j.templates) || !j.templates.length) throw new Error("返回空数据");
							setData(j);
							setErr("");
						})
						.catch((e) => {
							if (!alive) return;
							if (tries < 8) { timer = setTimeout(load, 2500); return; }
							setErr(String((e && e.message) || e) + "（已重试 " + tries + " 次）");
						});
				};
				load();
				return () => { alive = false; if (timer) clearTimeout(timer); };
			}, [screen, tick]);
			/* 手动重试：把错误清掉重新来一轮 */
			const retry = () => { setErr(""); setData(null); setTick((n) => n + 1); };

			if (screen !== "library") return null;
			syncRailWidth();

			const tpls = (data && data.templates) || [];
			const packs = (data && data.packs) || [];
			const ql = q.trim().toLowerCase();
			const hit = (t) => !ql || [t.title, t.id, t.note, t.doctrine].some((s) => String(s || "").toLowerCase().indexOf(ql) >= 0);
			const cats = ["全部", "流程", "角色", "世界", "视觉", "类型", "剧集", "广告", "纪录片", "MV", "企业", "风格", "模型", "媒体", "其它"];
			const shown = tpls.filter((t) => (cat === "全部" || libCat(t) === cat) && hit(t));

			const groups = [];
			for (const c of cats.slice(1)) {
				const items = shown.filter((t) => libCat(t) === c);
				if (items.length) groups.push([c, items]);
			}

			const card = (t) => h("div", { key: t.id, className: "ff-lib-card" },
				h("div", { className: "ff-lib-t" }, String(t.title || t.id), h("span", { className: "ff-lib-id" }, t.id)),
				h("div", { className: "ff-lib-tags" },
					h("span", { className: "ff-lib-tag" }, libShape(t)),
					t.feed === "down" ? h("span", { className: "ff-lib-tag" }, "被父节点读") : null),
				String(t.note || "") ? h("div", { className: "ff-lib-note" }, String(t.note)) : null,
				Array.isArray(t.packs) && t.packs.length
					? h("div", { className: "ff-lib-packs" }, "用于：" + t.packs.map((p) => p.title).join("、"))
					: null,
				h("div", {
					className: "ff-lib-more",
					onClick: () => setOpen((o) => ({ ...o, [t.id]: !o[t.id] })),
				}, open[t.id] ? "收起怎么用 ▴" : "怎么用 ▾"),
				open[t.id]
					? h("div", { className: "ff-lib-doc" }, String(t.doctrine || "（这个模板没有写指令）"))
					: null);

			const groupEl = (c, items) => h("div", { key: c },
				h("div", { className: "ff-lib-h" }, c + "（" + items.length + "）"),
				h("div", { className: "ff-lib-grid" }, items.map(card)));

			return h("div", { className: "ff-lib" },
				h("div", { className: "ff-lib-bar" },
					h("span", { className: "ff-docs-hd" }, "节点库"),
					h("span", { className: "ff-docs-meta" }, tpls.length + " 个节点模板 · " + packs.length + " 套预设"),
					h("input", {
						className: "ff-lib-search",
						placeholder: "搜标题 / 功能 / 用法…",
						value: q,
						onChange: (e) => setQ(e.target.value),
					}),
					h("span", { style: { flex: 1 } }),
					h("div", { className: "ff-btn", onClick: () => setScreen(ENTERED ? "work" : "menu") }, ENTERED ? "回画布" : "返回片库")),
				h("div", { className: "ff-lib-body" },
					h("div", { className: "ff-lib-cats" }, cats.map((c) => h("button", {
						key: c,
						className: "ff-btn" + (cat === c ? " p" : ""),
						onClick: () => setCat(c),
					}, c + (c === "全部" ? "（" + tpls.length + "）" : "")))),
					packs.length ? h("div", { className: "ff-lib-packs" },
						"预设：" + packs.map((p) => p.title + "（" + p.count + "）").join("　")) : null,
					err ? h("div", { className: "ff-lib-note" }, err,
						h("button", { className: "ff-btn", style: { marginLeft: 8 }, onClick: retry }, "重试")) : null,
					groups.map(([c, items]) => groupEl(c, items))));
		}
		function CanvasOverlay() {
			const screen = useScreen();
			const ref = react.useRef(null);

			// 只在工作屏幕里挂画布；换屏幕就卸载（定时器跟着清）
			react.useEffect(() => {
				if (screen !== "work" && screen !== "card") return undefined;
				const kill = (screen === "card" && CARD_OPEN)
					? mountCanvas(ref.current, {
						root: "card:" + CARD_OPEN.id,
						card: CARD_OPEN,
						locked: true,
						backLabel: "← 角色库",
						onBack: () => { CARD_OPEN = null; setScreen("assets"); },
					})
					: mountCanvas(ref.current, {
						root: ENTERED,
						onBack: () => setScreen("menu"),
					});
				/*
				 * 回到项目画布时**把右栏切回这部片自己的会话**（2026-11-30）。
				 * 从人物卡回来时必须做：卡有自己的会话，不切回来的话右栏还停在那个人的对话上，
				 * "一个项目一条会话"就破了。bindSession 对同一条片子是幂等的（15 秒内只跑一次）。
				 */
				if (screen === "work" && ENTERED) {
					/* 从人物卡回来时，宿主的"当前"还停在卡上 ⇒ 项目工具会一律作废。
					   这里必须把"当前项目"改回来（幂等，失败不影响看画布）。 */
					post("/filmflow/select", { root: ENTERED }).catch(() => { /* 忽略 */ });
					bindSession({ root: ENTERED }).catch((e) => diag("回到项目的会话绑定失败：" + String((e && e.message) || e)));
				}
				/*
				 * 刚点进片子时，宿主的「当前项目」可能还没切过来 ⇒ 画布第一次 load 拿到的是旧状态，
				 * 画出来是空的（用户 2026-11-06 报：必须手动点一次刷新）。
				 * 这里在挂载后自动点一次「刷新」，用户不用再点。
				 */
				const nudge = setTimeout(() => {
					try {
						const host = ref.current || document;
						const btns = Array.from(host.querySelectorAll(".ff-btn"));
						const rl = btns.find((b) => String(b.textContent || "").trim() === "刷新");
						if (rl) rl.click();
					} catch { /* 忽略 */ }
				}, 700);
				return () => { clearTimeout(nudge); if (typeof kill === "function") kill(); };
			}, [screen, CARD_OPEN && CARD_OPEN.id]);

			/*
			 * 把官方中心列压成**靠左**的一条（会话在左、画布在右 —— 用户 2026-10-21 定的）。
			 *
			 * 只加 width / maxWidth / marginLeft 三个 inline 样式，
			 * 框架自己管的 grid-template-columns 不碰；离开这一屏原样还原。
			 */
			react.useEffect(() => {
				if (screen !== "work" && screen !== "card") return undefined;
				const rb = document.querySelector("[data-rightbar-col]");
				const center = rb && rb.previousElementSibling;
				if (!center) return undefined;
				const before = {
					maxWidth: center.style.maxWidth,
					marginLeft: center.style.marginLeft,
					width: center.style.width,
					marginRight: center.style.marginRight,
				};
				center.style.maxWidth = "430px";
				center.style.width = "430px";
				center.style.marginLeft = "0";
				center.style.marginRight = "auto";

				/*
				 * ★ 位置和宽度**量出来**，不要假设等于 430。
				 *   实测：只给 maxWidth 时它爹是 flex 容器、子项按内容收缩，
				 *   实际只有 314px —— 输入框被挤成两行，还会和画布之间空一条白缝。
				 * ⇒ 量真实右边缘，写到 `--ff-chat-right`（画布从这里开始）。
				 */
				const measure = () => {
					const box = center.getBoundingClientRect();
					const right = Math.round(box.right);
					document.documentElement.style.setProperty("--ff-chat-right", right + "px");
				};
				measure();
				const raf = requestAnimationFrame(measure);
				window.addEventListener("resize", measure);

				return () => {
					cancelAnimationFrame(raf);
					window.removeEventListener("resize", measure);
					document.documentElement.style.removeProperty("--ff-chat-right");
					center.style.maxWidth = before.maxWidth;
					center.style.marginLeft = before.marginLeft;
					center.style.width = before.width;
					center.style.marginRight = before.marginRight;
				};
			}, [screen]);

			if (screen !== "work" && screen !== "card") return null;
			return h("div", { className: "ff-layer ff-layer-work" },
				h("div", { className: "ff-pane-canvas", ref }));
		}

		// ── 图标 ──────────────────────────────────────────────────────────
		/** 一棵节点树（16×16）。 */
		function TreeIcon() {
			return h("svg", {
				width: 16, height: 16, viewBox: "0 0 16 16", fill: "none",
				stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round",
			},
				h("rect", { x: 1.5, y: 2.5, width: 4.5, height: 3.5, rx: 1 }),
				h("rect", { x: 9.5, y: 1.5, width: 5, height: 3, rx: 1 }),
				h("rect", { x: 9.5, y: 7, width: 5, height: 3, rx: 1 }),
				h("path", { d: "M6 4.25h1.5v5.5h2" }),
				h("path", { d: "M7.5 3h2" }));
		}

		/** 齿轮（设置）。 */
		function GearIcon() {
			return h("svg", {
				width: 16, height: 16, viewBox: "0 0 16 16", fill: "none",
				stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round",
			},
				h("circle", { cx: 8, cy: 8, r: 2.2 }),
				h("path", { d: "M8 1.6v1.8M8 12.6v1.8M1.6 8h1.8M12.6 8h1.8M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3" }));
		}

		/** 一把钥匙（API 设置）。 */
		function KeyIcon() {
			return h("svg", {
				width: 16, height: 16, viewBox: "0 0 16 16", fill: "none",
				stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round",
			},
				h("circle", { cx: 4.9, cy: 11.1, r: 2.4 }),
				h("path", { d: "M6.6 9.4L13 3" }),
				h("path", { d: "M10.9 3h2.5v2.5" }));
		}

		/** 一个相框（素材库）。 */
		function GalleryIcon() {
			return h("svg", {
				width: 16, height: 16, viewBox: "0 0 16 16", fill: "none",
				stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round",
			},
				h("rect", { x: 1.8, y: 3.2, width: 12.4, height: 9.6, rx: 1.4 }),
				h("circle", { cx: 5.2, cy: 6.4, r: 1 }),
				h("path", { d: "M2.2 11.6l3.4-3.1 2.4 2.2 2.2-2.4 3.6 3.6" }));
		}

		/** 四宫格（节点库）。 */
		function GridIcon() {
			return h("svg", {
				width: 16, height: 16, viewBox: "0 0 16 16", fill: "none",
				stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round",
			},
				h("rect", { x: 2, y: 2, width: 5, height: 5, rx: 1.2 }),
				h("rect", { x: 9, y: 2, width: 5, height: 5, rx: 1.2 }),
				h("rect", { x: 2, y: 9, width: 5, height: 5, rx: 1.2 }),
				h("rect", { x: 9, y: 9, width: 5, height: 5, rx: 1.2 }));
		}

		/**
		 * 空态 hero 的品牌位（`conversation.hero.brand.mark`）。
		 * 用户 2026-10-28 要求去掉官方鲸鱼/「探索未至之境」，这里换片场字标。
		 */
		function HeroMark(props) {
			const size = Number((props && props.size) || 34);
			return h("span", {
				className: "ff-hero-mark",
				style: { fontSize: Math.max(15, Math.round(size * 0.52)) },
			}, "片厂");
		}
		/** 一排书（片库）。 */
		function BooksIcon() {
			return h("svg", {
				width: 16, height: 16, viewBox: "0 0 16 16", fill: "none",
				stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round",
			},
				h("rect", { x: 1.8, y: 2.2, width: 3.4, height: 11.6, rx: 1 }),
				h("rect", { x: 6.3, y: 2.2, width: 3.4, height: 11.6, rx: 1 }),
				h("path", { d: "M10.8 4.1l2.9-.8 1.6 10.3-2.9.6z" }));
		}

		// ══════════════════════════════════════════════════════════════
		// 插件体
		// ══════════════════════════════════════════════════════════════

		/** 布局服务的句柄 —— 面板里的按钮要用它切主面板。 */
		let ACTIVE_LAYOUT = null;
		/** 浏览器侧 ctx（要拿 `uiWorkspace` / `remote` 来切会话）。 */
		let ACTIVE_CTX = null;

		/*
		 * 输入框引用「小胶囊」（D41，2026-11-06）：选中画布图片时，不再往输入框里塞长文本
		 * （那种 @图[名字](素材/…png) 的写法），而是插一枚官方 reference chip ——
		 * 输入框里只显示小图标 +「图片」，**发给 agent 的仍是完整 mention（路径一字不差）**：
		 * chip 的模型文本由我们注册的 referita 源 codec 决定（见 MENTION_SOURCE）。
		 * 两个服务缺任何一个都自动退回纯文本，不影响别的功能。
		 */
		const MENTION_SOURCE = "ffimg";
		const MENTION_LABEL = " ";   /* 空标签会被官方拒；用空格 = 只剩图标，图标再被缩略图盖住 */
		let MENTION_HUB = null;   /* ctx.conversation.input（会话输入门面） */
		let LAST_SHELL = null;    /* 上次插成功的会话输入门面（草稿投影要用） */
		const MENTION_LABEL_FALLBACK = "图片";   /* 空格标签也被拒时的退路 */
		const MENTION_SOURCE_DEF = {
			trigger: "@",
			name: MENTION_SOURCE,
			order: 90,
			showGroupTitle: false,
			/* 不往 @ 菜单里放任何候选（我们只借它做编解码，菜单由 ＋ 面板负责） */
			candidates: async () => [],
			onPick: () => undefined,
			codec: {
				/* 剪贴板 / 草稿持久化的形态 */
				clipboardText: (ref) => String(ref || ""),
				/* 真正发给 agent 的形态：完整 mention（含项目相对路径） */
				serialize: async (ref) => String(ref || ""),
			},
		};

		/**
		 * 需要的浏览器侧服务：
		 *   slots / layout —— 槽位与主面板
		 *   uiWorkspace    —— 打开某部片的会话（openSession / connectWorkspace）
		 *   remote.workspace —— `remote.workspace.create`（把片子目录登记成工作区）
		 *
		 * ⚠️ `remote.workspace` 必须**连命名空间一起**写进 inject。
		 *    只写 `remote` 会报 `cannot get property "remote.workspace" without inject`
		 *    （cordis 按 namespace 粒度声明依赖；ui-plugin-manager 也是这么写的）。
		 */
		const inject = ["slots", "layout", "uiWorkspace", "sessions", "remote", "remote.workspace"];

		/**
		 * 插件入口：控制条 + 两块浮层 + 提案卡。
		 * @param ctx - 浏览器侧 cordis 上下文。
		 */
		function apply(ctx) {
			ACTIVE_LAYOUT = ctx.layout;
			ACTIVE_CTX = ctx;

			/*
			 * 注册「画布图片」引用源的编解码 + 拿到会话输入门面（D41）。
			 * 用 ctx.inject 而不是写进插件 inject：这两个服务在别的宿主里可能没有，
			 * 缺了只影响小胶囊（自动退回纯文本），不能让整个插件不激活。
			 */
			try {
				ctx.inject(["conversation", "inputTriggers"], (c) => {
					MENTION_HUB = (c.conversation && c.conversation.input) || null;
					try {
						const off = c.inputTriggers.registerSource(MENTION_SOURCE_DEF);
						/*
						 * 自检：同名（trigger+name）再注册一次必须抛错 —— 抛了才说明上面那次真的注册上了。
						 * 结果放在 window.__ffMentionSourceOk，排查时一眼能看到（不影响任何功能）。
						 */
						try {
							const probe = c.inputTriggers.registerSource({ trigger: "@", name: MENTION_SOURCE, order: 91, candidates: async () => [], onPick: () => undefined });
							probe();
							window.__ffMentionSourceOk = false;
						} catch { window.__ffMentionSourceOk = true; }
						c.effect(() => () => { try { off(); } catch { /* 忽略 */ } }, "filmflow: mention source");
					} catch { /* 同名已注册 / 老版本：退回纯文本 */ }
				});
			} catch { /* 没有这些服务 */ }

			// 记住上次进的是哪部片（刷新之后控制条上的「节点」仍然可点）
			try { ENTERED = localStorage.getItem("filmflow.entered") || ""; } catch { /* 忽略 */ }
			/* 排障用：拿当前 ctx（会话/工作区服务都在这上面），不参与界面 */
			try { window.__ffCtx = () => ACTIVE_CTX; } catch { /* 忽略 */ }

			/*
			 * ★ 启动/刷新之后也要把会话接回来（2026-11-03）。
			 *
			 * 原来只有「在项目菜单里点一部片」才 bindSession ⇒ 刷新、重启后界面停在
			 * DSH 自己记住的那条会话上。会话一旦被换过（并发叫醒时代，见 index.js 的 ensureAgent），
			 * 那条就是几乎空的 —— 用户看到的就是「历史会话被弄没了」。
			 * ⇒ 开到这部片就把绑定号/上次在看的会话接回来。服务可能还没就绪，失败退避重试两轮。
			 */
			const bindOnBoot = async (attempt = 1) => {
				/*
				 * ★★ 2026-11-03：**认哪部片，以宿主为准**（画布也是按 `state.current` 画的）。
				 *
				 * 现场（trace 10:19:27 → 10:19:28）：宿主把工具绑在 空白3、画布画的是 空白3，
				 * 右侧会话却被绑到 `session-bb0c7e2d`（空白4 的），因为
				 * `localStorage["filmflow.entered"]` 是旧的。
				 *
				 * 后果不只是"历史不对"：**DSH 的停止键停的是界面上那条会话**。
				 * 界面显示 A、agent 在 B 上跑 ⇒ 按停止 = 对一个空闲会话 cancel
				 * ⇒ `session/not-found` 被 client 静默吞掉 ⇒ 看着就是「停止键没用」。
				 * ⇒ 两边必须指同一条片子（进而同一条会话）。
				 */
				let root = "";
				let hostCur = "";
				try {
					const r = await fetch("/filmflow/state", { headers: { accept: "application/json" } });
					if (r.ok) {
						const st = await r.json();
						hostCur = String((st && st.current) || "");
						root = hostCur;
					}
				} catch { /* 服务还没起来：退回到 localStorage */ }
				if (!root) root = ENTERED;
				if (!root) return;
				if (root !== ENTERED) {
					ENTERED = root;
					try { localStorage.setItem("filmflow.entered", root); } catch { /* 忽略 */ }
				}
				// 宿主还不知道是哪部（重启后 CURRENT 空）⇒ 告诉它，别让它靠猜
				if (hostCur !== root) {
					post("/filmflow/select", { root }).catch(() => { /* 失败的话画布会落到 list[0]，下次刷再说 */ });
				}
				bindSession({ root }).catch((e) => {
					const msg = String((e && e.message) || e);
					diag("启动绑定会话失败（第 " + attempt + " 次）：" + msg);
					if (attempt < 3) setTimeout(() => bindOnBoot(attempt + 1), 1500 * attempt);
				});
			};
			setTimeout(() => bindOnBoot(), 1200);

			ctx.effect(() => {
				const style = document.createElement("style");
				style.textContent = CSS;
				document.head.append(style);
				return () => style.remove();
			}, "filmflow: canvas styles");

			ctx.effect(() => startHeartbeat(), "filmflow: page heartbeat");

			/*
			 * 第一个页面是**项目菜单**（用户定的）。
			 *
			 * 这里不再用 `ctx.layout.selectPanel` —— `main` 中心列整个留给官方对话，
			 * 屏幕切换由我自己的 SCREEN 状态管（见 SCREEN 那段注释）。
			 * 只把中心列**还原**成官方对话（万一上次停在别的 key 上）。
			 */
			ctx.effect(() => {
				const tries = [0, 250, 1000].map((ms) => setTimeout(() => {
					try { ctx.layout.selectPanel(null); } catch { /* 还没注册好 */ }
				}, ms));
				return () => tries.forEach(clearTimeout);
			}, "filmflow: main 中心列 = 官方对话");

			// 左边那条 56px 控制条（不是侧边栏：没有新会话、没有会话列表）
			//
			// 自己声明 `sidebar.settings` 这个座位：官方设置按钮（ui-settings-general）
			// 会注册进它，于是**设置入口照旧在**，不用我重写一个 ⚙。
			// 不声明 `sidebar.workspaces` ⇒ 会话/工作区列表不会出现（正合用户要求）。
			ctx.slots.inject("sidebar", () => ctx.slots.register({
				name: "sidebar",
				locale: NS,
				children: {
					"sidebar.settings": { kind: "single", scope: "root" },
				},
				inject: () => ({ layout: ACTIVE_LAYOUT }),
			}, Rail));

			/*
			 * 两块浮层，都挂 `shell.overlay`（AppFrame 直接声明的 list 槽，允许并存）。
			 *
			 * 为什么不挂 `main`：那是官方对话的座位，实测对话搬不走（见 SCREEN 注释）。
			 * 为什么不挂 `rightbar`：独占，且官方占用者 ui-sidebar-right 提供必需服务。
			 * order 决定叠放顺序：菜单(10) 盖在画布(5) 之上。
			 */
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "filmflow.work",
				order: 5,
				locale: NS,
			}, CanvasOverlay));

			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "filmflow.menu",
				order: 10,
				locale: NS,
			}, MenuOverlay));

			// 待确认提案面板：钉在会话框这一侧（order 8，压在画布之上、菜单之下）。
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "filmflow.dock",
				order: 8,
				locale: NS,
			}, ProposalsDock));

			// 设置：填 API Key（桌面版"开箱即用"的入口）
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "filmflow.settings",
				order: 24,
				locale: NS,
			}, SettingsOverlay));

			// 素材库（一级菜单）：所有生成内容都在这里
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "filmflow.assets",
				order: 22,
				locale: NS,
			}, AssetsOverlay));

			// 媒体查看器：最上层
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "filmflow.viewer",
				order: 30,
				locale: NS,
			}, MediaViewer));

			// 节点库（一级菜单）：所有模板 + 功能/用法
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "filmflow.library",
				order: 23,
				locale: NS,
			}, NodeLibraryOverlay));

			// 空态 hero 的品牌位：换成片场字标（去掉官方鲸鱼）
			try {
				ctx.slots.inject("conversation.hero.brand.mark", () => ctx.slots.register({
					name: "conversation.hero.brand.mark",
					locale: NS,
				}, HeroMark));
			} catch (e) { /* 槽位不在就退回官方占位，不影响其它功能 */ }

			/*
			 * ★ 内联提案卡**已停用**（2026-11-03 用户：「你把正确的那个 agent 提案确认卡给弄掉了，
			 *   结果保留了另一个藏在 step 流里的老选项卡」）。
			 *
			 * `tool.call.toolview` 的卡是长在 agent 工具调用里的，被折叠进「已调用工具 / 步骤」，
			 * 用户根本找不到；集中确认改由 `ProposalsDock`（会话框一侧，order 8）负责。
			 * 组件 `ProposeToolRow` 先留着不注册（哪天要先确认再挂回去），别再两条路同时出卡。
			 */
		}

		exports.PANEL_ID = PANEL_ID;
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});

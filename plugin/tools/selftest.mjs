/**
 * dsh-filmflow 离线自测 —— 不碰实时服务，用假 ctx 验证宿主半。
 *
 * 为什么要有它：宿主启动失败是**静默的**（插件抛出不会在世界面上留一行），
 * 而且改 `cordis.patch.yml` 会立刻影响你正在用的 GUI。所以先用假 ctx 把
 * apply() 与每个路由 handler 跑一遍，确认逻辑对，再去动配置。
 *
 * 用法：node plugins/dsh-filmflow/tools/selftest.mjs
 * 退出码：0 = 全过；1 = 有断言失败
 */
// 测试不该污染真实日志（害我误判过两次）—— 在加载插件前把它关掉。
process.env.DSH_FILMFLOW_TRACE = '';
const { apply, name, inject, __getWriteToken } = await import('../index.js');
import {
  cpSync,
  existsSync as fileExists,
  readFileSync as readText,
  rmSync,
  writeFileSync as writeText,
} from 'node:fs';

/** 本机工作区根。自动发现就扫它的一级子目录。 */
const WORKSPACE = 'E:\\deepseek harness workspace1';
/** 固定样本（解析器 fixture）。里面有 .film/project.json 与几份内容文件。 */
const FIXTURE = 'E:\\deepseek harness workspace1\\plugins\\dsh-filmflow\\tools\\fixture';
/** 已知的两部片（都在工作区根下、都带 .film/project.json）。 */
const KNOWN = ['赛博故事', '新片'];

let failed = 0;

/**
 * 一条断言。
 * @param ok 是否通过
 * @param label 说明
 * @param detail 失败时附带的细节
 */
function check(ok, label, detail) {
  if (ok) console.log('  ✓ ' + label);
  else {
    failed++;
    console.log('  ✗ ' + label + (detail === undefined ? '' : '  → ' + detail));
  }
}

/* ── 层级表的不变量（2026-10-29）─────────────────────────────────────────
 *
 * 这张表是"节点能不能建在这里"的唯一真源，但它写歪了**不会崩**，只会悄悄多列一项
 * 或者放过一个挂不住的组合。所以把两条不变量变成断言，改表之后一跑就知道：
 *   ① 菜单 ⊆ 法定（点 ＋ 能选中的，落盘一定合法）；
 *   ② 生成节点的非顶层父角色，必须出现在它的依赖类型里（父必须能当依赖）。
 */
{
  const rules = await import('../host/node-rules.js');
  console.log('\n[规则表] 层级矩阵');
  const warns = rules.ruleWarnings();
  check(warns.length === 0, '菜单 ⊆ 法定，且生成节点的父都能当依赖', warns.join('；'));
  for (const [role, rule] of Object.entries(rules.DEP_RULES)) {
    const badParents = (rules.ROLE_PARENTS[role] || [])
      .filter((p) => p !== 'root' && !rule.roles.includes(p));
    check(badParents.length === 0, role + ' 的父（' + (rules.ROLE_PARENTS[role] || []).join('/') + '）都能当它的依赖', badParents.join(','));
  }
  for (const role of Object.keys(rules.MENU_CHILDREN)) {
    const legal = rules.roleChildrenOf(role);
    const extra = (rules.MENU_CHILDREN[role] || []).filter((c) => !legal.includes(c));
    check(extra.length === 0, '＋ 菜单（' + role + '）不越界', extra.join(','));
  }
}

/* ── 下位白名单（R57，2026-10-30）───────────────────────────────────────
 *
 * 菜单、落盘、提案三处现在都读 canAddUnder；这张表写歪一点三处一起歪。
 * 断言：表自洽、canAdd 只含现存且角色合法的模板、几个关键节点抽查。
 */
{
  const rules = await import('../host/node-rules.js');
  const tplRaw = JSON.parse(readText(new URL('../templates.json', import.meta.url)));
  const templates = Array.isArray(tplRaw.templates) ? tplRaw.templates : [];
  console.log('\n[规则表] 下位白名单');
  const warns = rules.childrenWarnings(templates);
  check(warns.length === 0, '下位表自洽（id 存在 / 角色合法 / 与身份表一致）', warns.join('；'));

  const byId = new Map(templates.map((t) => [String(t.id), t]));
  const roleIndex = rules.buildRoleIndex(templates);
  const bad = [];
  for (const t of templates) {
    const allowed = rules.canAddUnder(t, templates, { roleIndex });
    const parentRole = rules.normalizeRole(rules.inferRole(t, { roleIndex })) || 'root';
    for (const id of allowed) {
      if (!byId.has(id)) bad.push(String(t.id) + '→' + id);
      else if (!rules.checkPlacement(rules.roleOfTemplate(byId.get(id)), parentRole).ok) {
        bad.push(String(t.id) + '→' + id + '（角色）');
      }
    }
  }
  check(bad.length === 0, '每个模板的 canAdd 都是现存且角色合法的模板', bad.slice(0, 6).join('；'));

  const expect = (parent, kids) => {
    const tpl = byId.get(parent);
    const got = rules.canAddUnder({ template: parent, title: tpl && tpl.title }, templates, { roleIndex });
    const ok = kids.length === got.length && kids.every((k) => got.includes(k));
    check(ok, '下位抽查：' + parent + ' → ' + (kids.length ? kids.join('/') : '叶子'), '实际 ' + got.join(','));
  };
  /* 2026-12-07：人物/场景/道具是顶层主体库，剧本下面只留分析派生（世界观/认知层/大纲） */
  expect('script', [
    'worldview', 'cognition', 'outline', 'blank',
  ]);
  expect('storyboard', ['media-image', 'blank']);
  /* 2026-12-07：单套画风(look-one)只能建在「画风」容器里，生成视频下只剩画风容器 */
  expect('video-gen', ['look', 'blank']);
  expect('character', ['character-module']);
  /* 2026-12-09：模块的图片/音色是内部固定成员，用户/菜单能建的下位为空 */
  expect('character-module', []);
  /* 参考资料（2026-11-02）：只能在顶层，下面是叶子，父角色不合法就拒 */
  check(rules.checkPlacement('ref', 'root').ok, '参考资料可以挂在片名节点下');
  check(!rules.checkPlacement('ref', 'content').ok, '参考资料不能挂在内容节点下');
  check(rules.canAddUnder({ template: 'ref-file', title: '参考资料' }, templates).length === 0, '参考资料下面不能建任何节点');
  expect('facts', [
    'worldview', 'cognition', 'blank',
  ]);

  /*
   * 容器专属（2026-12-07 用户）：「这种具体代表元素主体的节点，必须或者说只能
   * 建立在容器节点下面」—— 顶层一个都不许出现，各自容器里必须有。
   */
  const rootMenu = rules.canAddUnder({ nodeRole: 'root' }, templates, { roleIndex });
  for (const id of ['character-module', 'scene-one', 'prop-one', 'look-one', 'look-text']) {
    check(!rootMenu.includes(id), '顶层 ＋ 不出现「' + id + '」', rootMenu.join(','));
  }
  for (const [parent, kid] of [
    ['character', 'character-module'], ['scene', 'scene-one'], ['props', 'prop-one'],
    ['look', 'look-one'], ['look-one', 'look-text'],
  ]) {
    const t = byId.get(parent);
    const got = rules.canAddUnder({ template: parent, title: t && t.title }, templates, { roleIndex });
    check(got.includes(kid), '「' + parent + '」的 ＋ 里有 ' + kid, got.join(','));
  }
}

/** 假 res：把 writeHead / end 的内容收下来。 */
function fakeRes() {
  const box = { code: 0, headers: null, body: '' };
  return {
    box,
    writeHead(code, headers) {
      box.code = code;
      box.headers = headers || null;
    },
    end(body) {
      box.body = body === undefined ? '' : String(body);
    },
  };
}

/**
 * 假 req。要喂请求体就传 body（会按 node 的事件方式发出来）。
 * @param method HTTP 方法
 * @param body 请求体文本
 */
function fakeReq(method = 'GET', body = null) {
  const listeners = {};
  const req = {
    method,
    /* 自测要读「刚写完」的状态：带 fresh=1 跳过宿主的 2 秒 state 缓存 */
    url: '/?fresh=1',
    /* ★ 写操作要令牌（2026-10-20 加的闸门）—— 自测也走同一套 */
    get headers() { return { 'x-filmflow-token': __getWriteToken() }; },
    on(event, fn) {
      (listeners[event] ||= []).push(fn);
      return req;
    },
  };
  if (body !== null) {
    queueMicrotask(() => {
      for (const fn of listeners.data || []) fn(Buffer.from(body, 'utf8'));
      for (const fn of listeners.end || []) fn();
    });
  }
  return req;
}

/** 收集 apply() 注册的路由。 */
function collectRoutes() {
  const routes = [];
  const effects = [];
  const ctx = {
    effect(fn, label) {
      effects.push(label);
      const disposer = fn();
      return typeof disposer === 'function' ? disposer : () => {};
    },
    webServer: {
      register(route) {
        routes.push(route);
        return () => {};
      },
    },
  };
  return { ctx, routes, effects };
}

/** 起一次插件实例并返回路由表。 */
function boot(config) {
  const { ctx, routes, effects } = collectRoutes();
  apply(ctx, config);
  const byPath = Object.fromEntries(routes.map((r) => [r.path, r]));
  return { routes, byPath, effects };
}

console.log('=== dsh-filmflow 离线自测 ===\n');

console.log('1) 模块导出');
check(name === 'filmflow', 'name === "filmflow"', JSON.stringify(name));
check(
  Array.isArray(inject) && inject.includes('webServer'),
  'inject 里【含】webServer —— 13+ 个路由靠它注册（不列进来 ctx.get 取不到，全是 404）',
  JSON.stringify(inject),
);
check(
  inject.includes('tools') && inject.includes('agents') && inject.includes('sessionPersistence'),
  'inject 含 tools / agents / sessionPersistence（六把工具、agent 工厂、会话靠它们）',
  JSON.stringify(inject),
);

console.log('\n2) apply() 注册');
const { routes, byPath, effects } = boot({ roots: [WORKSPACE] });
/*
 * 不写死条数 —— 写死过一次，后来加工人具（token / select / keepalive）就假失败。
 * 改成断言"这些必须有"，多出来的路由不算错。
 */
const REQUIRED_ROUTES = [
  '/filmflow/agent', '/filmflow/app', '/filmflow/approve', '/filmflow/diag', '/filmflow/edit',
  '/filmflow/keepalive', '/filmflow/newproject', '/filmflow/ping', '/filmflow/project',
  '/filmflow/proposals', '/filmflow/session', '/filmflow/say', '/filmflow/select',
  '/filmflow/changes', '/filmflow/state', '/filmflow/structure', '/filmflow/sync', '/filmflow/templates', '/filmflow/token',
];
/* 2026-10-29：`/filmflow/scope` 已随 story/board 分层撤掉（R51），不再要求它存在。 */
const gotPaths = routes.map((r) => r.path);
const missing = REQUIRED_ROUTES.filter((p) => !gotPaths.includes(p));
check(missing.length === 0, '该有的路由一个不少（' + REQUIRED_ROUTES.length + ' 条）', '缺：' + missing.join(', '));
check(effects.length === routes.length, '每条路由都包在自己的 effect 里', '路由 ' + routes.length + ' / effect ' + effects.length);
check(
  routes.every((r) => r.kind === 'exact' && typeof r.handler === 'function'),
  '都是 exact + 有 handler',
);

console.log('\n3) GET /filmflow/ping');
const pr = fakeRes();
byPath['/filmflow/ping'].handler(fakeReq('GET'), pr);
check(pr.box.code === 200, 'HTTP 200', String(pr.box.code));
let pingBody = null;
try {
  pingBody = JSON.parse(pr.box.body);
} catch (e) {
  check(false, '回的是合法 JSON', String(e));
}
if (pingBody) check(pingBody.ok === true, 'body.ok === true', pr.box.body);

console.log('\n4) /filmflow/ping 方法守卫');
const pr405 = fakeRes();
byPath['/filmflow/ping'].handler(fakeReq('POST'), pr405);
check(pr405.box.code === 405, 'POST 被拒为 405', String(pr405.box.code));

console.log('\n5) GET /filmflow/state —— 自动发现');
const sr = fakeRes();
await byPath['/filmflow/state'].handler(fakeReq('GET'), sr);
check(sr.box.code === 200, 'HTTP 200', String(sr.box.code));

let state = null;
try {
  state = JSON.parse(sr.box.body);
} catch (e) {
  check(false, '回的是合法 JSON', String(e));
}

if (state) {
  check(state.ok === true, 'state.ok === true');
  const titles = state.projects.map((p) => p.title);
  check(state.projects.length === 2, '自动发现到 2 个项目', '实际 ' + state.projects.length + '：' + titles.join(' / '));
  check(
    KNOWN.every((k) => state.projects.some((p) => p.root.endsWith(k))),
    '发现的是赛博故事 + 新片（没配 projects，纯靠扫盘）',
    titles.join(' / '),
  );
  check(state.projects.every((p) => p.ok === true), '两个项目都 ok');

  const byRoot = Object.fromEntries(
    state.projects.map((p) => [p.root.split('\\').pop(), p]),
  );

  console.log('\n   —— 赛博故事 ——');
  const sb = byRoot['赛博故事'];
  if (sb) {
    for (const s of sb.stages) {
      const outs = s.outputs.map((o) => (o.count > 0 ? '✓' : '✗') + o.glob + '=' + o.count).join('  ');
      console.log('   ' + s.no + ' ' + s.title + '  [' + s.status + ']' + (s.checkTotal ? '  校验器=' + s.checkTotal : ''));
      if (outs) console.log('       ' + outs);
    }
    const n = Object.fromEntries(sb.stages.map((s) => [s.no, s]));
    check(n['4'].outTotal === 85, '④ 音频 85（84 audio-*.txt + meta.json）', String(n['4'].outTotal));
    check(n['5'].outTotal === 58, '⑤ 视频 58（31 v* + 27 b*）', String(n['5'].outTotal));
    check(n['2'].status === 'partial', '② 是 partial（警方已知.md 缺）', n['2'].status);
    check(n['6'].checkTotal > 0, '⑥ 找到校验器', String(n['6'].checkTotal));
    check(typeof sb.stages[0].id === 'string' && sb.stages[0].id.length > 0, '每段有稳定 id（供画布引用）', sb.stages[0].id);
    check(sb.stages[0].children.length === 7, '① 有 7 个子层', String(sb.stages[0].children.length));
  } else check(false, '赛博故事在结果里');

  console.log('\n   —— 新片（空白） ——');
  const xp = byRoot['新片'];
  if (xp) {
    for (const s of xp.stages) {
      console.log('   ' + s.no + ' ' + s.title + '  [' + s.status + ']');
    }
    // 新片现在 5 段（用户 2026-10-14 让删掉「⑥ 审计」）、① 下 5 个子层
    //（同一轮让删掉「1.6 审计」「1.7 与旧稿的关系」）。数目变了就改这里。
    check(xp.stages.length === 5, '新片 5 段工序（⑥ 审计已删）', String(xp.stages.length));
    check(
      xp.stages.every((s) => ['ok', 'partial', 'missing', 'na'].includes(s.status)),
      '每段状态都合法',
    );
    check(
      xp.stages[0].children.length === 5,
      '新片 ① 有 5 个子层（1.6/1.7 已删）',
      String(xp.stages[0].children.length),
    );
    check(
      typeof xp.stages[0].declPath === 'string' && xp.stages[0].declPath.startsWith('stages/'),
      '每段带 declPath（就地改声明要靠它定位）',
      xp.stages[0].declPath,
    );
  } else check(false, '新片在结果里');
}

console.log('\n6) POST /filmflow/diag');
const dr = fakeRes();
await byPath['/filmflow/diag'].handler(
  fakeReq('POST', JSON.stringify({ probe: 'selftest', ok: true, detail: '来自离线自测' })),
  dr,
);
check(dr.box.code === 200, 'HTTP 200', String(dr.box.code));
const drGet = fakeRes();
await byPath['/filmflow/diag'].handler(fakeReq('GET'), drGet);
check(drGet.box.code === 405, 'GET 被拒为 405', String(drGet.box.code));
const drBad = fakeRes();
await byPath['/filmflow/diag'].handler(fakeReq('POST', '这不是 JSON{'), drBad);
check(drBad.box.code === 200, '坏 JSON 也回 200（不炸）', String(drBad.box.code));

console.log('\n7) 显式 projects 与自动发现合并 / 去重');
const { byPath: bp7 } = boot({
  roots: [WORKSPACE],
  projects: ['E:\\deepseek harness workspace1\\赛博故事', 'E:\\__不存在的目录__'],
});
const sr7 = fakeRes();
await bp7['/filmflow/state'].handler(fakeReq('GET'), sr7);
const s7 = JSON.parse(sr7.box.body);
check(s7.projects.length === 3, '赛博故事去重后 + 不存在的目录 = 3', String(s7.projects.length));
const bad = s7.projects.find((p) => p.root.includes('__不存在的目录__'));
check(bad && bad.ok === false, '不存在的目录标为 ok:false');
check(bad && /找不到工序声明/.test(bad.error || ''), '错误信息是「找不到工序声明」', bad && bad.error);

console.log('\n8) 坏配置的容错');
const { byPath: bp8 } = boot({});
const sr8 = fakeRes();
await bp8['/filmflow/state'].handler(fakeReq('GET'), sr8);
check(sr8.box.code === 200, '什么都不配仍回 200', String(sr8.box.code));
check(JSON.parse(sr8.box.body).projects.length === 0, 'projects 为空数组');

console.log('\n9) ctx.webServer 缺失时不崩（服务名写错的现场）');
let threw = false;
try {
  apply({ effect: (fn) => fn() }, { roots: [WORKSPACE] });
} catch (e) {
  threw = true;
  console.log('    抛出：' + e.message);
}
check(!threw, '缺 webServer 时安静返回，不抛');

console.log('\n10) 内容树：markdown 标题层级 → 内容节点（fixture）');
const { byPath: bp10 } = boot({ roots: [FIXTURE] });
const sr10 = fakeRes();
await bp10['/filmflow/state'].handler(fakeReq('GET'), sr10);
const s10 = JSON.parse(sr10.box.body);
check(s10.projects.length === 1, '发现 fixture 项目', String(s10.projects.length));

if (s10.projects.length === 1) {
  const fx = s10.projects[0];
  check(/演示片/.test(fx.title), '项目标题', fx.title);

  const st = Object.fromEntries(fx.stages.map((s) => [s.no, s]));
  const s11 = st['1'].children[0];

  check(s11.contentTotal === 3, '1.1 共 3 个内容节点（唐老板 + 出处 + David，含嵌套）', String(s11.contentTotal));
  check(s11.content.length === 2, '1.1 顶层 2 个（唐老板 / David）', String(s11.content.length));
  const tang = s11.content[0];
  check(tang.title === '唐老板', '第一个节点标题', tang.title);
  check(tang.role === '店主，全案的中心人物', '「作用」从 blockquote 里取出来', JSON.stringify(tang.role));
  check(tang.text.includes('拾忆堂老板'), '「内容」是标题下的正文', tang.text.slice(0, 30));
  check(!tang.text.includes('出处'), '「内容」不含子标题那一段', tang.text.slice(0, 60));
  check(!tang.text.includes('这份文件把剧中人物'), '「内容」不含文件标题那段', tang.text.slice(0, 60));
  check(tang.children.length === 1, '唐老板下面挂了 1 个子节点', String(tang.children.length));
  check(tang.children[0].title === '出处', '子节点标题', tang.children[0].title);
  check(tang.children[0].text.includes('1A-06'), '子节点有自己的内容', tang.children[0].text);
  check(tang.src === '设定/人物.md', '节点记着源文件（将来就地编辑要靠它）', tang.src);
  check(
    Array.isArray(s11.md) && s11.md[0] === '设定/人物.md',
    '工序对象带回 md 原字段（编辑器初始值靠它，缺了会被误删）',
    JSON.stringify(s11.md),
  );
  check(
    Array.isArray(s11.files) && s11.files.length === 0,
    'files 原字段也在（这里是空数组）',
    JSON.stringify(s11.files),
  );

  const david = s11.content[1];
  check(david.title === 'David', '第二个节点', david.title);
  check(david.role === '', '没有 blockquote 时「作用」为空', JSON.stringify(david.role));
  check(david.children.length === 0, 'David 是叶子');
  check(david.text.includes('失踪的徒弟'), '叶子的内容是正文', david.text.slice(0, 30));

  const st2 = st['2'];
  check(st2.contentTotal === 2, '一个文件 = 一个内容节点（2 个 txt）', String(st2.contentTotal));
  check(st2.content[0].title === 'a.txt', '文件节点用文件名当标题', st2.content[0].title);
  check(st2.content[0].text.includes('测试提示词 A'), '文件正文被读进来', st2.content[0].text.slice(0, 30));
  check(st2.content[0].src === '提示词/a.txt', '文件节点的 src 是相对路径', st2.content[0].src);

  const st3 = st['3'];
  check(
    st3.src === '设定/还没写的.md' && st3.line === 0,
    '声明了但文件不存在 → 认作**本节点的正文来源**（src 记下、行号 0，保存时建文件）',
    String(st3.src) + ' line=' + st3.line,
  );
  check(st3.contentTotal === 0, '不另生一个红色子节点（那是我原来的模型错误）', String(st3.contentTotal));
}

console.log('\n11) 写回：一次编辑落回源文件（在 fixture 的**临时副本**上做，不动原件）');
const TMP = 'E:\\deepseek harness workspace1\\plugins\\dsh-filmflow\\tools\\.tmp-edit';
const TMPROOT = TMP + '\\演示片';
rmSync(TMP, { recursive: true, force: true });
cpSync(FIXTURE, TMP, { recursive: true });

const { byPath: bp11 } = boot({ roots: [TMP] });

/** 打一次写回。 */
async function edit(payload) {
  const r = fakeRes();
  await bp11['/filmflow/edit'].handler(fakeReq('POST', JSON.stringify(payload)), r);
  let body;
  try {
    body = JSON.parse(r.box.body);
  } catch {
    body = { raw: r.box.body };
  }
  return { code: r.box.code, body };
}

/** 取一次 state。 */
async function state11() {
  const r = fakeRes();
  await bp11['/filmflow/state'].handler(fakeReq('GET'), r);
  return JSON.parse(r.box.body).projects[0];
}

const p11 = await state11();
const tang = p11.stages[0].children[0].content[0];
check(tang && tang.title === '唐老板', '拿到「唐老板」节点', tang && tang.title);

const r1 = await edit({
  root: TMPROOT,
  src: tang.src,
  line: tang.line,
  kind: 'content',
  title: tang.title,
  role: '改过的作用',
  text: '改过的内容。',
});
check(r1.code === 200 && r1.body.ok === true, '写回成功', JSON.stringify(r1.body).slice(0, 140));
check(r1.body.mode === 'section', 'mode = section（按节改写）', r1.body.mode);
check(!!r1.body.backup && fileExists(r1.body.backup), '改之前留了备份', String(r1.body.backup));

const after = readText(TMPROOT + '\\设定\\人物.md', 'utf8');
check(after.includes('改过的内容。'), '文件里出现了新内容');
check(after.includes('改过的作用'), '「作用」也写进去了');
check(!after.includes('拾忆堂老板，前'), '旧正文被替换掉了');
check(after.includes('## David'), '同一文件里**别的节**没被破坏');
check(after.includes('1A-06'), '**子节点「出处」没被抹掉**（这曾是会丢数据的 bug）');
check(after.includes('### 出处'), '子节点的标题还在');

const r2 = await edit({ root: TMPROOT, src: '../../逃跑.md', kind: 'content', text: 'x' });
check(r2.code === 403, '没声明过的路径被拒（403）', String(r2.code));

const r3 = await edit({
  root: TMPROOT,
  src: tang.src,
  line: tang.line + 2,
  kind: 'content',
  role: '改过的作用',
  text: '改过的内容。',
});
/*
 * 2026-11-13 起：行号指到**正文行**不再报 500 —— 往上找到它所属的标题、按那一节改写
 * （用户当时报「画风文字改不了」，根因就是这里把正文当标题校验）。
 * 这条改成断言"不拒、且写进的是同一节"。
 */
check(r3.code === 200, '行号指到正文行 → 找到上面的标题按节改写（2026-11-13 起）', String(r3.code));

const rRoot = await edit({ root: 'E:\\__不在项目里__', src: 'x.md', text: 'y' });
check(rRoot.code === 400, 'root 不在已发现项目里 → 拒（400）', String(rRoot.code));

const st3b = (await state11()).stages.find((s) => s.no === '3');
check(
  st3b && st3b.src === '设定/还没写的.md' && st3b.line === 0,
  '第 3 段的正文源指向一个还没建的文件',
  st3b && st3b.src,
);
const r4 = await edit({
  root: TMPROOT,
  src: st3b.src,
  kind: 'stage',
  title: '还没写的',
  text: '刚建的内容',
});
check(r4.code === 200 && r4.body.mode === 'created', '文件不存在 → 保存时建出来', JSON.stringify(r4.body).slice(0, 120));
check(fileExists(TMPROOT + '\\设定\\还没写的.md'), '文件真的建出来了');
check(
  readText(TMPROOT + '\\设定\\还没写的.md', 'utf8').includes('刚建的内容'),
  '内容写进新建的文件',
);
check(
  readText(TMPROOT + '\\设定\\还没写的.md', 'utf8').includes('# 还没写的'),
  '新建文件带了 # 标题',
);

// 再取一次 state，确认解析器读得回改后的内容
const p11b = await state11();
const tangB = p11b.stages[0].children[0].content[0];
check(tangB.role === '改过的作用', '重新解析后「作用」是新的', tangB.role);
check(tangB.text === '改过的内容。', '重新解析后「内容」是新的', tangB.text);
check(
  tangB.children.length === 1 && tangB.children[0].title === '出处',
  '子节点「出处」重新解析后仍在',
  String(tangB.children.length),
);

rmSync(TMP, { recursive: true, force: true });
check(!fileExists(TMP), '临时副本已清理');

console.log('\n12) 改声明：project.json 的就地编辑（同样在临时副本上做）');
rmSync(TMP, { recursive: true, force: true });
cpSync(FIXTURE, TMP, { recursive: true });

const { byPath: bp12 } = boot({ roots: [TMP] });
const readDecl12 = () => JSON.parse(readText(TMPROOT + '\\.film\\project.json', 'utf8'));

/** 取一次 state。 */
async function state12() {
  const r = fakeRes();
  await bp12['/filmflow/state'].handler(fakeReq('GET'), r);
  return JSON.parse(r.box.body).projects[0];
}

/** 改一次声明。 */
async function editDecl12(payload) {
  const r = fakeRes();
  await bp12['/filmflow/edit'].handler(fakeReq('POST', JSON.stringify(payload)), r);
  let body;
  try {
    body = JSON.parse(r.box.body);
  } catch {
    body = {};
  }
  return { code: r.box.code, body };
}

const st12 = await state12();
const s1 = st12.stages[0];
check(s1.declPath === 'stages/0', '第 1 段的 declPath 正确', s1.declPath);
check(
  s1.children[0].declPath === 'stages/0/children/0',
  '子层的 declPath 正确',
  s1.children[0].declPath,
);

const d1 = await editDecl12({
  root: TMPROOT,
  target: 'decl',
  declPath: 'stages/0',
  fields: { title: '改过的工序名', doctrine: '改过的口径' },
});
check(d1.code === 200 && d1.body.ok === true, '改声明成功', JSON.stringify(d1.body).slice(0, 130));
check(!!d1.body.backup && fileExists(d1.body.backup), '改声明前也备份了', String(d1.body.backup));

let decl12 = readDecl12();
check(decl12.stages[0].title === '改过的工序名', 'title 落进 JSON', decl12.stages[0].title);
check(decl12.stages[0].doctrine === '改过的口径', 'doctrine 落进 JSON', decl12.stages[0].doctrine);
check(decl12.stages[0].children.length === 1, '同一节点的子层没被破坏', String(decl12.stages[0].children.length));
check(decl12.stages[1].title === '生成提示词', '别的工序没被破坏', decl12.stages[1].title);

const d2 = await editDecl12({
  root: TMPROOT,
  target: 'decl',
  declPath: '',
  fields: { title: '改过的片名' },
});
check(d2.code === 200, '改根节点（片名）成功', String(d2.code));
check(readDecl12().title === '改过的片名', '片名落进 JSON', readDecl12().title);

const d3 = await editDecl12({
  root: TMPROOT,
  target: 'decl',
  declPath: 'stages/99',
  fields: { title: 'x' },
});
check(d3.code === 500, '不存在的声明路径被拒（500）', String(d3.code) + ' ' + String(d3.body.error).slice(0, 40));

const d4 = await editDecl12({
  root: TMPROOT,
  target: 'decl',
  declPath: 'stages/0/children/0',
  fields: { title: '人物', out: '设定/人物.md\n设定/人物2.md' },
});
check(d4.code === 200, '改子层的 out 数组', String(d4.code));
decl12 = readDecl12();
check(
  Array.isArray(decl12.stages[0].children[0].out) && decl12.stages[0].children[0].out.length === 2,
  'out 变成两行',
  JSON.stringify(decl12.stages[0].children[0].out),
);

// 清空某字段应当删掉它（而不是留个空串）
const d5 = await editDecl12({
  root: TMPROOT,
  target: 'decl',
  declPath: 'stages/0',
  fields: { doctrine: '' },
});
check(d5.code === 200, '清空 doctrine', String(d5.code));
check(!('doctrine' in readDecl12().stages[0]), '清空的字段从 JSON 里删掉了');

// 改完再取 state，确认解析得到新值
const st12b = await state12();
check(st12b.stages[0].title === '改过的工序名', '重新解析后工序名是新的', st12b.stages[0].title);
check(st12b.stages[0].children.length === 1, '重新解析后子层还在');

rmSync(TMP, { recursive: true, force: true });
check(!fileExists(TMP), '临时副本已清理');

console.log('\n13) 依赖与过期 —— 核心功能的「粗」层（用户的头号需求）');
rmSync(TMP, { recursive: true, force: true });
cpSync(FIXTURE, TMP, { recursive: true });
const { byPath: bp13 } = boot({ roots: [TMP] });

/** 取一次 state。 */
async function state13() {
  const r = fakeRes();
  await bp13['/filmflow/state'].handler(fakeReq('GET'), r);
  return JSON.parse(r.box.body).projects[0];
}
/** 打一次编辑。 */
async function call13(path, payload) {
  const r = fakeRes();
  await bp13[path].handler(fakeReq('POST', JSON.stringify(payload)), r);
  let body;
  try {
    body = JSON.parse(r.box.body);
  } catch {
    body = {};
  }
  return { code: r.box.code, body };
}

let p13 = await state13();
check(p13.stages.length >= 3, 'fixture 至少 3 段工序', String(p13.stages.length));
check(p13.stages[0].stale === 'none', '没声明依赖的节点 → stale=none', p13.stages[0].stale);
check(
  typeof p13.stages[0].hash === 'string' && p13.stages[0].hash.length === 12,
  '每个节点都有 12 位内容指纹',
  String(p13.stages[0].hash),
);

// 声明依赖：第 2 段依赖第 1 段，第 3 段依赖第 2 段
const dep1 = await call13('/filmflow/edit', {
  root: TMPROOT,
  target: 'decl',
  declPath: 'stages/1',
  fields: { dependsOn: '1' },
});
check(dep1.code === 200, '给第 2 段声明 dependsOn=["1"]', String(dep1.code));
const dep2 = await call13('/filmflow/edit', {
  root: TMPROOT,
  target: 'decl',
  declPath: 'stages/2',
  fields: { dependsOn: '2' },
});
check(dep2.code === 200, '给第 3 段声明 dependsOn=["2"]', String(dep2.code));

p13 = await state13();
check(p13.stages[1].stale === 'unknown', '有依赖但从未同步 → stale=unknown', p13.stages[1].stale);

const sy1 = await call13('/filmflow/sync', { root: TMPROOT });
check(sy1.code === 200 && sy1.body.synced.length >= 2, '对齐成功', JSON.stringify(sy1.body.synced));

p13 = await state13();
check(p13.stages[1].stale === 'ok', '刚对齐 → stale=ok', p13.stages[1].stale);
check(p13.stages[2].stale === 'ok', '第 3 段也对齐了', p13.stages[2].stale);

// ★ 改上游的正文 → 下游应当自动变过期
const hashBefore = p13.stages[0].hash;
const up = p13.stages[0].children[0];
const ed = await call13('/filmflow/edit', {
  root: TMPROOT,
  src: up.src,
  line: up.line,
  kind: 'child',
  title: up.title,
  role: '',
  text: '改过的正文，让指纹变掉。',
});
check(ed.code === 200, '改上游节点的正文', String(ed.code));

p13 = await state13();
check(p13.stages[0].hash !== hashBefore, '上游指纹确实变了', hashBefore + ' → ' + p13.stages[0].hash);
check(
  p13.stages[1].stale === 'stale',
  '★ 下游自动变过期（这就是「哪些节点受影响」的依据）',
  p13.stages[1].stale,
);
check(
  p13.stages[2].stale === 'stale',
  '★ 级联：依赖自己过期了，我也过期',
  p13.stages[2].stale,
);

// 重新对齐 → 干净
const sy2 = await call13('/filmflow/sync', { root: TMPROOT });
check(sy2.code === 200, '再对齐一次', String(sy2.code));
p13 = await state13();
check(
  p13.stages[1].stale === 'ok' && p13.stages[2].stale === 'ok',
  '重新对齐后两段都干净',
  p13.stages[1].stale + '/' + p13.stages[2].stale,
);

// sync.json 真的落盘了
check(fileExists(TMPROOT + '\\.film\\sync.json'), '同步记录落在 .film/sync.json');
const sync13 = JSON.parse(readText(TMPROOT + '\\.film\\sync.json', 'utf8'));
/*
 * 记录从 2026-10-21 起**按 key 存**（原来是按编号 2 / 1）。
 * 为什么改：编号会随插入/删除漂移，key 才是稳定身份。
 * 断言从 state 里取真实 key，别把 k2/k1 写死 —— 派生规则以后可能变。
 */
const k2 = String(p13.stages[1].key);
const k1 = String(p13.stages[0].key);
check(
  !!sync13[k2] && !!sync13[k2].deps[k1],
  '记录里有「第2段 ← 第1段」的指纹（按 key 存）',
  JSON.stringify(sync13[k2] || null) ? JSON.stringify(sync13[k2]).slice(0, 90) : '(没有 ' + k2 + ' 这条记录)',
);
check(!!sync13[k2] && !!sync13[k2].model, '★ 记录里带指纹算法版本（不然换算法会被误读成"内容变了"）', sync13[k2] ? String(sync13[k2].model) : '(无)');

// 算法版本对不上 → 判 unknown，绝不判 stale
const patched = JSON.parse(readText(TMPROOT + '\\.film\\sync.json', 'utf8'));
patched[k2].model = 'h0-远古版本';
writeText(TMPROOT + '\\.film\\sync.json', JSON.stringify(patched, null, 2), 'utf8');
const p13c = await state13();
check(
  p13c.stages[1].stale === 'unknown',
  '★ 记录是旧算法写的 → 判「未同步」而不是「过期」（不误导人去查不存在的改动）',
  p13c.stages[1].stale + ' ' + String(p13c.stages[1].staleWhy || '').slice(0, 40),
);

rmSync(TMP, { recursive: true, force: true });
check(!fileExists(TMP), '临时副本已清理');

console.log('\n14) 编辑形态：markdown ⇄ 结构化（用户：「该分表格的就分表格」）');
rmSync(TMP, { recursive: true, force: true });
cpSync(FIXTURE, TMP, { recursive: true });
const { byPath: bp14 } = boot({ roots: [TMP] });

/** 取一次 state，并把所有节点按编号摊平。 */
async function flat14() {
  const r = fakeRes();
  await bp14['/filmflow/state'].handler(fakeReq('GET'), r);
  const p = JSON.parse(r.box.body).projects[0];
  const byNo = {};
  const idx = (n) => {
    if (n.no) byNo[n.no] = n;
    (n.content || []).forEach(idx);
    (n.children || []).forEach(idx);
  };
  p.stages.forEach(idx);
  return { p, byNo };
}
async function call14(path, payload) {
  const r = fakeRes();
  await bp14[path].handler(fakeReq('POST', JSON.stringify(payload)), r);
  let body;
  try {
    body = JSON.parse(r.box.body);
  } catch {
    body = {};
  }
  return { code: r.box.code, body };
}

// ---- list（第 7 段声明了 list 形态；第 1 段没声明，走标题树，是另一条路）----
const A = await flat14();
const n11 = A.byNo['7'];
check(n11.shape.kind === 'list', '7 号段声明的形态是 list', n11.shape.kind);
check(
  (A.byNo['1.1'].content || []).length > 0,
  '1.1 没声明形态 → 仍走标题树，`##` 变子节点（旧模型没被破坏）',
  String((A.byNo['1.1'].content || []).length),
);
check(!!n11.doc && n11.doc.kind === 'list', '解析出 list 结构', n11.doc && n11.doc.kind);
check(n11.doc.items.length === 2, '两个人物 → 两条', String(n11.doc.items.length));
check(n11.doc.items[0].title === '唐老板', '条目标题取 `##`', n11.doc.items[0].title);
check(!!n11.doc.items[0].role, '条首 `> 作用：` 解析成 role', n11.doc.items[0].role);
check(/拾忆堂老板/.test(n11.doc.items[0].body), '剩下的正文归到 body');
check(/1A-06/.test(n11.doc.items[0].note), '`### 出处` 解析成 note');

// ---- table ----
const n4 = A.byNo['4'];
check(n4.shape.kind === 'table' && n4.doc && n4.doc.kind === 'table', '4 号段解析出 table');
check(n4.doc.groups.length === 2, '两个场次 → 两组', String(n4.doc.groups.length));
check(n4.doc.groups[0].rows.length === 2, '第一组两行', String(n4.doc.groups[0].rows.length));
check(
  n4.doc.groups[0].rows[0].line === '唐老板是吧？拾忆堂？',
  '单元格按表头取值',
  n4.doc.groups[0].rows[0].line,
);

// ---- matrix ----
const n5 = A.byNo['5'];
check(n5.shape.kind === 'matrix' && n5.doc && n5.doc.kind === 'matrix', '5 号段解析出 matrix');
check(n5.doc.rows.length === 2, '两个阶段', String(n5.doc.rows.length));
check(
  n5.doc.rows[0].cells.length === 2,
  '第一阶段两栏（这就是「该多栏的就多栏」）',
  String(n5.doc.rows[0].cells.length),
);
check(/David 已经/.test(n5.doc.rows[0].cells[0].know), '`- 知道：` 解析成字段', n5.doc.rows[0].cells[0].know);

// ---- 空内容也要给出该形态的空骨架 ----
// 不然后果很严重：空白模板上每个节点 doc 都是 null → 一律退回纯文本框 →
// 「该分表格的就分表格、该多栏的就多栏」在空白模板上根本看不见。
const e8 = A.byNo['8'];
check(!!e8.doc && e8.doc.kind === 'table', '★ 空内容 + table 形态 → 给出空表格骨架（不是纯文本框）');
check(
  Array.isArray(e8.doc.groups) && e8.doc.groups.length === 1 && e8.doc.groups[0].rows.length === 0,
  '空表格留了一个空组（这样「＋ 加一行」看得见）',
);
const e9 = A.byNo['9'];
check(!!e9.doc && e9.doc.kind === 'matrix', '★ 空内容 + matrix 形态 → 给出空矩阵骨架');
const e10 = A.byNo['10'];
check(!!e10.doc && e10.doc.kind === 'list', '★ 空内容 + list 形态 → 给出空列表骨架');
check((e10.doc.items || []).length === 0, '空列表就是零条（等着「＋ 加一条」）');
check(A.byNo['2'].shape.kind === 'text', 'files 形态的节点仍是 text（一文件一框）', A.byNo['2'].shape.kind);

// ---- 回退 ----
const n6 = A.byNo['6'];
/*
 * 2026-11-03（v2.78）起：表形态解析失败**不再退化成文本框** —— 给空表骨架，
 * 原文挂在 leftover / text 上。这条断言的旧版本是 doc===null，已过时。
 */
check(
  !!n6.doc && n6.doc.kind === 'table'
  && (n6.doc.groups || []).every((g) => !(g.rows || []).length),
  '★ 表形态解析失败 → 空表骨架（2026-11-03 起）',
  String(n6.doc && n6.doc.kind),
);
check(/一行表格都没有/.test(n6.text), '★ 但原始内容一个字不少（铁律：绝不丢内容）');

// ---- 往返：结构化写回 → 再解析 → 内容必须一致 ----
const rt = await call14('/filmflow/edit', {
  root: TMPROOT,
  src: n11.src,
  whole: true,
  title: '人物表',
  doc: n11.doc,
});
check(rt.code === 200 && rt.body.mode === 'whole', '结构化写回成功', JSON.stringify(rt.body).slice(0, 90));
check(
  readText(TMPROOT + '\\设定\\人物表.md', 'utf8').startsWith('# 人物'),
  '写回时保留了 `# 人物` 标题行',
);

const B = await flat14();
const n11b = B.byNo['7'];
check(!!n11b.doc && n11b.doc.kind === 'list', '写回后仍解析成 list');
check(n11b.doc.items.length === n11.doc.items.length, '往返后条目数不变');
check(n11b.doc.items[0].title === n11.doc.items[0].title, '往返后标题不变');
check(n11b.doc.items[0].role === n11.doc.items[0].role, '往返后 role 不变', n11b.doc.items[0].role);
check(n11b.doc.items[0].body === n11.doc.items[0].body, '往返后 body 不变');
check(n11b.doc.items[0].note === n11.doc.items[0].note, '往返后 note 不变');

// ---- 表格往返：写回必须是标准 markdown 表格 ----
const rt2 = await call14('/filmflow/edit', {
  root: TMPROOT,
  src: n4.src,
  whole: true,
  title: '台词表',
  doc: n4.doc,
});
check(rt2.code === 200, '表格结构化写回', String(rt2.code));
const md4 = readText(TMPROOT + '\\设定\\台词表.md', 'utf8');
check(
  /\|\s*编号\s*\|\s*台词\s*\|\s*分镜\s*\|/.test(md4),
  '写回的是标准 markdown 表格',
  (md4.split('\n').find((l) => l.includes('编号')) || '').slice(0, 60),
);
const C = await flat14();
check(C.byNo['4'].doc.groups[0].rows[0].line === '唐老板是吧？拾忆堂？', '表格往返后内容一致');

rmSync(TMP, { recursive: true, force: true });
check(!fileExists(TMP), '临时副本已清理');

console.log('\n15) 给 Agent 的工具（插件 ↔ Agent 协作的唯一活路）');
rmSync(TMP, { recursive: true, force: true });
cpSync(FIXTURE, TMP, { recursive: true });

const tools15 = [];
const routes15 = {};
apply(
  {
    effect: (f) => {
      f();
    },
    webServer: {
      register: (r) => {
        routes15[r.path] = r;
        return () => {};
      },
    },
    tools: {
      register: (t) => {
        tools15.push(t);
        return () => {};
      },
    },
  },
  { roots: [TMP] },
);

const T15 = Object.fromEntries(tools15.map((t) => [t.name, t]));
/**
 * 走「提案 → 用户确认」的完整路径 —— 取代原来的直接写。
 * 2026-10-15 起写操作被闸死（用户要求"Agent 先问、我确认了再写"）；
 * 2026-10-20 干脆把 `filmflow_write` 这个工具删了 —— 内容只能这么进。
 */
async function proposeApprove15(node, text, why) {
  // 测试要能对任意组提案 —— 先把 board 解锁（真实使用里这一步是用户点的）
  await fetch('http://127.0.0.1:3080/filmflow/scope', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root: TMPROOT, group: 'board', action: 'unlock' }) }).catch(() => {});
  const p = await T15.filmflow_propose.execute({ project: '演示片', node, text, why: why || '测试用' });
  const id = (p.report.match(/id (\w+)/) || [])[1];
  const r = fakeRes();
  await routes15['/filmflow/approve'].handler(
    fakeReq('POST', JSON.stringify({ root: TMPROOT, id, action: 'approve' })),
    r,
  );
  let res;
  try { res = JSON.parse(r.box.body); } catch { res = { raw: r.box.body }; }
  return { report: p.report, id, code: r.box.code, res };
}
/*
 * 2026-10-29 校正：工具从 8 把长到 12 把（R44 加了 read/write/web，R45 加了 model_guide）。
 * 原来这两条断言写死"7 把、且不许有 filmflow_write"，是 R44 之前的规格 —— 现在
 * `filmflow_write` 是**通用文件写**（资料/考据/素材清单），不是节点正文的直写口，
 * 所以它该在清单里；真正的护栏是"不许用它改节点正文"写进了工具描述与宿主校验。
 */
/* 2026-11-30：角色库上线，多了第 17 把 ilmflow_card（只读角色卡，不进 AGENT_TOOLS） */
  check(tools15.length === 17, '注册了 17 个片场工具（不多不少）', tools15.map((t) => t.name).join(', '));
check(
  ['filmflow_board', 'filmflow_node', 'filmflow_propose', 'filmflow_search', 'filmflow_sync'].every((n) => !!T15[n]),
  '五把工序工具都在',
);
check(!!T15.filmflow_write, '有 filmflow_write（通用文件写）', Object.keys(T15).join(', '));
check(
  /改写必须走 `filmflow_propose`/.test(String(T15.filmflow_write?.description || ''))
  && /不要碰 `\.film\//.test(String(T15.filmflow_write?.description || '')),
  'filmflow_write：已有正文只许提案、且不碰 .film/',
);
check(!!T15.filmflow_template_save, '有 filmflow_template_save（R58 用户自建节点）', Object.keys(T15).join(', '));

/* R58：用户自建节点 —— 写模板库（用临时文件，不碰真实库） */
{
  const nodeFs = await import('node:fs');
  const nodeOs = await import('node:os');
  const nodePath = await import('node:path');
  const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'ff-tpl-'));
  const file = nodePath.join(dir, 'user-templates.json');
  const old = process.env.FILMFLOW_USER_TEMPLATES;
  process.env.FILMFLOW_USER_TEMPLATES = file;
  try {
    let rejected = '';
    try {
      await T15.filmflow_template_save.execute({
        project: '演示片', title: '试', note: 'x',
        doctrine: '【任务】x', shape: { kind: 'text' }, at: '',
      });
    } catch (e) { rejected = String((e && e.message) || e); }
    check(/doctrine 缺/.test(rejected), '缺段 doctrine 被拒', rejected);

    const ok = await T15.filmflow_template_save.execute({
      project: '演示片',
      title: '观测试节点',
      note: '自测用，不留在库里',
      doctrine: '【任务】x\n【读】x\n【写】x\n【格式】x\n【规矩】x',
      shape: { kind: 'table', columns: ['段', '情绪'] },
      at: '',
    });
    const rep = String(ok && ok.report);
    check(/已存进模板库/.test(rep), '★ 完整定义能存进模板库', rep.split('\n')[0]);
    const saved = JSON.parse(nodeFs.readFileSync(file, 'utf8'));
    check(
      Array.isArray(saved.templates) && saved.templates.length === 1 && /^u-/.test(String(saved.templates[0].id)),
      '用户模板文件里有 u- 开头的模板',
      JSON.stringify(saved.templates && saved.templates[0] && saved.templates[0].id),
    );
  } finally {
    if (old === undefined) delete process.env.FILMFLOW_USER_TEMPLATES;
    else process.env.FILMFLOW_USER_TEMPLATES = old;
    nodeFs.rmSync(dir, { recursive: true, force: true });
  }
}

// ★ 检索清单：agent 同步改动时靠它防漏改（用户 2026-10-21 决定不给正文加标注）
try {
  const hit = await T15.filmflow_search.execute({ text: '记忆' });
  const rep = String(hit && hit.report);
  check(/检索「记忆」/.test(rep) && /处/.test(rep), '★ filmflow_search 能按字面检索并报出命中数', rep.split('\n')[0]);
} catch (e) {
  check(false, 'filmflow_search 能跑', String((e && e.message) || e));
}
try {
  await T15.filmflow_search.execute({ text: '' });
  check(false, '空搜索词应当报错');
} catch {
  check(true, '空搜索词会报错（不是静默返回全部）');
}

// 形状必须对：parameters 是标准 JSON Schema、output 有 schema+render
check(T15.filmflow_board.parameters.type === 'object', 'parameters 是标准 JSON Schema 对象');
check(
  typeof T15.filmflow_board.output.render === 'function' && !!T15.filmflow_board.output.schema,
  'output 有 schema 与 render',
);
check(
  String(T15.filmflow_board.description).length > 20,
  'description 是给模型看的（不能是空话）',
  String(T15.filmflow_board.description).slice(0, 30),
);

// ---- board ----
const bd15 = await T15.filmflow_board.execute({ project: '演示片' });
check(typeof bd15.report === 'string' && bd15.report.length > 200, 'board 返回整张图', String(bd15.report.length) + ' 字符');
check(/==== 工序 ====/.test(bd15.report), 'board 报告里有工序清单');
check(/人物/.test(bd15.report), 'board 报告里有节点名');
check(/1\.1/.test(bd15.report), 'board 报告里有编号');

const blocks15 = T15.filmflow_board.output.render({}, bd15);
check(
  Array.isArray(blocks15) && blocks15[0].type === 'text' && blocks15[0].text === bd15.report,
  'render 产出 text 内容块（模型读到的就是这个）',
);

// ---- node ----
const nd15 = await T15.filmflow_node.execute({ project: '演示片', node: '7' });
check(/指令/.test(nd15.report) && /写 →/.test(nd15.report), 'node 报告带指令与产物路径');
check(/形态：list/.test(nd15.report), 'node 报告带形态', (nd15.report.match(/形态：\S+/) || [''])[0]);

const nd15b = await T15.filmflow_node.execute({ project: '演示片', node: '99' });
check(
  /找不到/.test(nd15b.report) && /可用的钥匙/.test(nd15b.report),
  '找不到的钥匙 → 给出可用清单（不让 Agent 干猜）',
  nd15b.report.split('\n')[0].slice(0, 60),
);

/*
 * ★ 关键能力：**按源文件路径找**。
 * ④⑤ 那两步是「一个任务一个文件」，图上的叶子是 `audio-001.txt` 这类
 * **没有编号**的内容节点。只认编号的话 Agent 够不着它们，只能绕开插件用自己的
 * write 工具 —— 白名单护栏就白设了。
 */
const ndFile = await T15.filmflow_node.execute({ project: '演示片', node: '提示词/a.txt' });
check(
  /a\.txt/.test(ndFile.report) && /写 →/.test(ndFile.report),
  '★ 按完整路径能找到 files 形态的内容节点',
  ndFile.report.split('\n')[0].slice(0, 50),
);
const ndShort = await T15.filmflow_node.execute({ project: '演示片', node: 'a.txt' });
check(/a\.txt/.test(ndShort.report), '★ 只给文件名也能找到（路径前面任意一段可省）');

const wFile = await proposeApprove15('a.txt', '改过的提示词正文。', '测试：写内容节点');
check(!!(wFile.res && wFile.res.ok === true), '★ 提案 → 用户确认 → 宿主落盘（护栏在落盘那一步生效）', JSON.stringify(wFile.res).slice(0, 70));
check(
  readText(TMPROOT + '\\提示词\\a.txt', 'utf8').includes('改过的提示词正文'),
  '内容节点的文件真被改了',
);

// ---- write ----
const w15 = await proposeApprove15('3', '刚写的内容。', '测试：建文件');
check(!!(w15.res && w15.res.ok === true), '提案确认后落盘成功', JSON.stringify(w15.res).slice(0, 70));
check(fileExists(TMPROOT + '\\设定\\还没写的.md'), 'write 真的把文件建出来了');

// ---- 端到端：核心功能 ----
// 建依赖：第 2 段 ← 第 7 段（第 7 段就是那个 list 形态的列表段）
const mk15_ = async (payload) => {
  const r = fakeRes();
  await routes15['/filmflow/edit'].handler(fakeReq('POST', JSON.stringify(payload)), r);
  return r.box.code;
};
check(
  (await mk15_({ root: TMPROOT, target: 'decl', declPath: 'stages/1', fields: { dependsOn: '7' } })) ===
    200,
  '给第 2 段声明依赖「7」',
);
const sy15 = await T15.filmflow_sync.execute({ project: '演示片' });
check(/已对齐/.test(sy15.report), 'sync 对齐', sy15.report.split('\n')[0]);

const bd15a = await T15.filmflow_board.execute({ project: '演示片' });
check(/没有过期节点/.test(bd15a.report), '刚对齐 → board 说没有过期节点');

// 改上游 → board 必须报出来
const up15 = (await T15.filmflow_node.execute({ project: '演示片', node: '3' })).report;
void up15;
const w15b = await proposeApprove15(
  '7',
  '# 人物\n\n## 唐老板\n\n> 作用：改过的作用\n\n改过的正文。\n\n### 出处\n\n· 台词\n',
  '测试：改上游触发过期',
);
check(
  !!(w15b.res && w15b.res.ok === true && (w15b.res.staleDownstream || []).length > 0),
  '★ 用户确认后落盘，并立刻报出受影响的下游（核心功能的反馈）',
  'code=' + w15b.code + ' res=' + JSON.stringify(w15b.res).slice(0, 110),
);

const bd15b = await T15.filmflow_board.execute({ project: '演示片' });
check(/个节点过期/.test(bd15b.report), '★ board 现在报出过期节点');
check(/⚠过期/.test(bd15b.report), '★ 报告里带 ⚠过期 标记');

// 对齐之后干净
const sy15b = await T15.filmflow_sync.execute({ project: '演示片' });
check(/已对齐/.test(sy15b.report), '再次对齐');
const bd15c = await T15.filmflow_board.execute({ project: '演示片' });
check(/没有过期节点/.test(bd15c.report), '★ 对齐后 board 报干净（闭环合上）');

rmSync(TMP, { recursive: true, force: true });
check(!fileExists(TMP), '临时副本已清理');

console.log('\n16) ★ 核心功能端到端：**用户在图上改** → Agent 接手（走的是 UI 那条路，不是工具）');
rmSync(TMP, { recursive: true, force: true });
cpSync(FIXTURE, TMP, { recursive: true });

const tools16 = [];
const routes16 = {};
apply(
  {
    effect: (f) => {
      f();
    },
    webServer: {
      register: (r) => {
        routes16[r.path] = r;
        return () => {};
      },
    },
    tools: {
      register: (t) => {
        tools16.push(t);
        return () => {};
      },
    },
  },
  { roots: [TMP] },
);
const T16 = Object.fromEntries(tools16.map((t) => [t.name, t]));
const post16 = async (path, payload) => {
  const r = fakeRes();
  await routes16[path].handler(fakeReq('POST', JSON.stringify(payload)), r);
  let b;
  try {
    b = JSON.parse(r.box.body);
  } catch {
    b = {};
  }
  return { code: r.box.code, body: b };
};

// 建依赖：第 2 段 ← 第 7 段（第 7 段是那个 list 形态的列表段）
check(
  (await post16('/filmflow/edit', {
    root: TMPROOT,
    target: 'decl',
    declPath: 'stages/2',
    fields: { dependsOn: '7' },
  })).code === 200,
  '给第 3 段声明依赖「7」（它有 src，能被写）',
);
check((await T16.filmflow_sync.execute({ project: '演示片' })).report.includes('已对齐'), '先对齐');
check(
  (await T16.filmflow_board.execute({ project: '演示片' })).report.includes('没有过期节点'),
  '对齐后是干净的',
);

// ---- 用户在图上的动作：改第 7 段的正文（不是用工具，是走界面那条 HTTP 路由）----
const userEdit = await post16('/filmflow/edit', {
  root: TMPROOT,
  src: '设定/人物表.md',
  whole: true,
  title: '人物表',
  kind: 'child',
  via: 'md',
  doc: {
    kind: 'list',
    itemLabel: '人物',
    fields: [
      { key: 'title', label: '姓名或称呼', type: 'line' },
      { key: 'role', label: '作用', type: 'line', quote: true },
      { key: 'body', label: '正文', type: 'text' },
      { key: 'note', label: '出处', type: 'text', heading: true },
    ],
    items: [{ title: '唐老板', role: '用户刚改过的作用', body: '用户刚改过的正文。', note: '' }],
  },
});
check(userEdit.code === 200, '★ 用户在图上改了一个节点（走 /filmflow/edit，模拟界面）', JSON.stringify(userEdit.body).slice(0, 70));

// ---- Agent 的第一个动作：看板应当报出受影响的下游 ----
const board1 = await T16.filmflow_board.execute({ project: '演示片' });
check(/个节点过期/.test(board1.report), '★ Agent 一调 board 就看到过期');
check(/3 缺文件的段/.test(board1.report), '★ 报的是正确的那一个节点', (board1.report.match(/· \d+ \S+/g) || []).join(' '));

// ---- Agent 的第二个动作：读那一步的指令 ----
const node2 = await T16.filmflow_node.execute({ project: '演示片', node: '3' });
check(/指令/.test(node2.report) && /写 →/.test(node2.report), '★ Agent 读到那一步的指令与产物路径');

// ---- Agent 的第三个动作：按指令改下游 ----
const fix = await proposeApprove15('3', '按上游改动重写过的内容。', '测试：按上游改');
check(!!(fix.res && fix.res.ok === true), '★ Agent 提案、确认后下游被改了', JSON.stringify(fix.res).slice(0, 70));

// ---- Agent 的第四个动作：对齐 ----
check(
  (await T16.filmflow_sync.execute({ project: '演示片' })).report.includes('已对齐'),
  '★ Agent 对齐',
);
check(
  (await T16.filmflow_board.execute({ project: '演示片' })).report.includes('没有过期节点'),
  '★★ 闭环合上：用户改 → 过期出现 → Agent 读 → Agent 改 → 对齐 → 干净',
);

rmSync(TMP, { recursive: true, force: true });
check(!fileExists(TMP), '临时副本已清理');

console.log('\n' + (failed === 0 ? '全部通过 ✓' : failed + ' 项失败 ✗'));
process.exitCode = failed === 0 ? 0 : 1;
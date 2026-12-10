/**
 * dsh-filmflow —— 宿主半（零依赖，只用 node: 内置模块）
 *
 * 职责：
 *   1. 发现项目：扫 config.roots 的一级子目录找 .film/project.json
 *      （外加 config.projects 里显式列出的路径）
 *   2. 读每个项目的项目声明，按 glob 扫盘核对产物「声明了的有没有、各有几个」
 *   3. 注册同源路由给浏览器半：
 *        GET  /filmflow/ping    极简探针，用来确认路由链路通不通
 *        GET  /filmflow/state   全量节点树 JSON
 *        POST /filmflow/diag    收浏览器侧诊断 → 追加到 trace 日志
 *
 * 为什么要有 /filmflow/diag：GUI 是主对话那个标签页，浏览器侧的事实（比如
 * "客户端插件能不能拿到 remote 服务"）宿主看不见。本工作区的 dsh-ui-side-answer
 * 就是这么干的（"收浏览器侧诊断（GUI 是无调试端口的 chrome --app 窗口，
 * 只能靠它回传事实）"）。有它才能在不上调试器的前提下判客户端的能力。
 *
 * 为什么不 import 任何包：本目录没有 node_modules，宿主不替插件注入依赖
 * （同一工作区的 wps-docs / piano-practice 都已实测踩过）。
 * 所以只用 node: 内置模块，**也不导出 Config**（普通对象会让 cordis 崩在
 * `Cannot read properties of undefined (reading 'validate')`）。
 *
 * ⚠️ 服务名必须是 `webServer`（大驼峰）。本工作区的 piano-practice 写成了
 *    小写 `webserver`，结果自 2026-10-11 挂载至今一直卡在
 *    `pending (waiting for service: webserver)`，从未激活（证据见
 *    C:\Users\PC\.dsh\dsh-web.log.err）。官方包一律用 webServer：
 *    dsh-web-app / dsh-client-hmr / dsh-host-frontend-static /
 *    dsh-host-directory-picker-auto / dsh-host-open-in-app / dsh-webhook-github。
 *
 * 仍然不做：不写任何项目文件、不算指纹、不判失效、不跑校验脚本。
 */
import {
  appendFileSync,
  createReadStream,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { createMediaService, contentTypeOf } from './host/media/service.js';
import { composeUnitPromptV2, lintComposedPrompt } from './host/compose-unit.mjs';
import { VIDEO_MODELS } from './host/media/ark.js';
import {
  ROLE_PARENTS,
  roleChildrenTable,
  menuTable,
  ruleWarnings,
  normalizeRole,
  TERMINAL_ROLES,
  DEP_RULES,
  roleOfTemplate,
  buildRoleIndex,
  inferRole,
  checkPlacement,
  checkDeps,
  checkAdd,
  depCandidates,
  roleLabel,
  canHaveChildren,
  identityOfTemplate,
  identityOfTitle,
  identityTable,
  checkIdentityPlacement,
  canAddUnder,
  childrenWarnings,
  templateIdOf,
  containerOnlyParentOf,
  flowRankOf,
  OPTIONAL_DEP_ROLES,
  isUniqueTemplate,
} from './host/node-rules.js';
import { defaultProject } from './host/default-project.js';
import { lintStoryboard, lintLine, neededSeconds } from './host/storyboard-lint.js';
import { mergeColumns } from './host/table-merge.mjs';
import { listCards, saveCard, addToCard, deleteCard, cardFilePath, addCardFile, removeCardFile, addCardNode, removeCardNode, setCardNodeText, addCardNodeFile, removeCardNodeFile, getCardSession, setCardSession, migrateCards, cardTextOf, parseCardSections, renderCardMd, writeCardText, writeCardSection, appendCardSection, renameCardSection, cardPics, cardCover, listStyles, saveStyle, addStyleFiles, removeStyleFile, deleteStyle, styleFilePath, styleTextOf, writeStyleText, listSubjects, saveSubject, addSubjectFiles, deleteSubject, subjectFilePath, subjectTextOf, writeSubjectText, removeSubjectFile } from './host/library.mjs';
import { craftReport } from './host/filmflow-craft.mjs';
import { readTimeline, writeTimeline, buildTimeline, renderTimeline, probeSrcs, exportEdl, makeRenderControl, saveLocalVideo } from './host/edit.mjs';

export const name = 'filmflow';

/** 宿主半唯一依赖的服务。大驼峰，见文件头注释。 */
/*
 * ── 为什么 inject 里是这两个 ────────────────────────────────────────
 *
 * `webServer`：注册 HTTP 路由用。**必须 camelCase** —— 写成小写 `webserver`
 *   插件会永远 pending 不加载（`piano-practice` 被这个坑了三天）。
 *
 * `tools`：注册"模型可见的工具"给 Agent 用。**这是插件 ↔ Agent 协作的唯一活路**，
 *   依据（2026-10-14 实测）：
 *     · 客户端 `ctx.remote.commands.execute` 虽然存在且可用，但它只能执行 6 个
 *       斜杠命令（compact/export/feedback/goal/permission/plan）——
 *       **没有"往对话里送任意文字"这种能力**，所以"点按钮开工"那条路是死的。
 *     · `ctx.tools` 不 inject 时报 `cannot get property "tools" without inject`
 *       —— 服务名是对的。旁证：`piano-practice` 声明 `['tools','webserver']` 时
 *       cordis 报的是 `waiting for service: webserver`（第一个没满足的依赖），
 *       它没报 `tools`，说明 `tools` 当时是满足的。
 *
 * 万一这次加进去插件变成 pending，报错会明确指向 `tools` —— 那就说明旁证不成立，
 * 把这个名字从这个数组里删掉即可（其余功能不受影响）。
 */
/*
 * ══ `webServer` 必须列进来（2026-10-20 第二次修正）══
 *
 * 上一版把它从 inject 里拿掉、改成 `ctx.get('webServer')` 惰性获取，
 * 目的是让插件在**没有 webServer 的 headless profile** 里也能激活（好在那边注册工具）。
 *
 * 实测证明这个权衡是**错的**，依据是插件自己的追踪日志：
 *
 *     apply() 进入; ctx.webServer=undefined      ← web profile 里也是 undefined ✗
 *     已注册路由 /filmflow/ping …（13 条）        ← 注册进了"空壳"对象，等于没有
 *
 * ⇒ 结果：13 个路由**一个都没真正挂上**，`/filmflow/ping` 一律 404 ✗
 *   （之前"`/filmflow/app` 被 SPA fallback 劫持"的怪现象，根因就是这一条 ——
 *     路由压根没注册，所有路径都落到 fallback 上。）
 *
 * 原因：cordis 的 `inject` 是"这个插件要用哪些服务"的声明（没有 optional 语义），
 * 没列进来的服务**在当前上下文里就取不到**，`ctx.get()` 同样取不到。
 *
 * 现在架构也变了：片场**就是**一个 dsh web 进程，不再 spawn headless 子进程当大脑，
 * 所以"headless 里也要激活"这个需求已经不存在 ⇒ 直接老实把 webServer 列进来。
 */
export const inject = ['webServer', 'tools', 'agents', 'sessionPersistence'];

/*
 * 诊断日志写到哪儿。
 *
 * ⚠️ **环境变量 `DSH_FILMFLOW_TRACE` 可以接管或关闭它** —— 这是为了治一个真问题：
 *    测试（`selftest.mjs` / `verify-*.mjs`）都会调 `apply()`，于是往**同一个日志**里写
 *    "apply() 进入"、"已注册路由 X"，跟真实进程的记录混在一起。
 *    我因此**两次误判"进程换版了"**（其实那些行是测试写的）。
 *    · 设成路径 → 写到那儿
 *    · 设成**空字符串** → 完全静默（测试里就这么用）
 */
const TRACE = process.env.DSH_FILMFLOW_TRACE !== undefined
  ? process.env.DSH_FILMFLOW_TRACE
  : 'C:\\Users\\PC\\.dsh\\filmflow-trace.log';

/** 项目声明的相对路径。 */
const DECL = join('.film', 'project.json');

/**
 * 节点模板库的路径（跟着插件走，不放进片子里）。
 *
 * 用户 2026-10-21：「一切皆可拆为模板」——事实层/认知层/角色/世界观/模型 这些
 * 不是每个项目都要，所以它们以**零件**的形式放在这里，画布上"新建节点"时再挑。
 */
const TEMPLATES = fileURLToPath(new URL('./templates.json', import.meta.url));

/**
 * 读模板库（出厂 53 条 + 用户自建）。
 *
 * 2026-10-30（R57）加 mtime 缓存：现在每个节点都要算一次「下位白名单」，
 * 而画布每 2–4 秒轮询一次 state —— 不缓存就会每轮把 53 个模板从磁盘读上百遍。
 * 用户模板文件也参与缓存键（存完新节点立刻生效，不用重启）。
 * @returns {Array} 模板数组（读不到就返回空，画布上只显示"空白"）
 */
let TPL_CACHE = { key: '', list: [] };

/**
 * 用户自建节点存哪。
 *
 * 为什么不写进 `templates.json`（R58，2026-10-30）：
 *   · 那个文件是**出厂模板**，跟着插件走；升级/重装会被覆盖；
 *   · 用户数据和程序要分开。
 * 顺序：`FILMFLOW_USER_TEMPLATES`（测试用）→ 数据目录 → 插件目录兜底。
 */
function userTemplatesPath() {
  if (process.env.FILMFLOW_USER_TEMPLATES) return process.env.FILMFLOW_USER_TEMPLATES;
  /*
   * ⚠️ `FILMFLOW_DSH_HOME` 在 Electron 里指的就是**数据根**（main.js 的 dataHome()），
   *    不是数据根下面的 dsh-home —— 实测 2026-10-30 踩过一次：
   *    多套一层 dirname 会把文件写到 `%LOCALAPPDATA%\user-templates.json`。
   *    为了兼容别的启动形态（真给到 dsh-home 的情况），两种都认。
   */
  const raw = process.env.FILMFLOW_DATA_HOME
    || process.env.FILMFLOW_DSH_HOME
    || (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'FilmFlow') : '');
  const home = raw && /[\\/]dsh-home$/i.test(raw) ? dirname(raw) : raw;
  return home
    ? join(home, 'user-templates.json')
    : fileURLToPath(new URL('./user-templates.json', import.meta.url));
}

/** 读用户模板文件（容错：坏文件当空，不让它挡住片厂启动）。 */
function readUserTemplates() {
  const file = userTemplatesPath();
  try {
    if (!existsSync(file)) return [];
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(j?.templates) ? j.templates.filter((t) => t && t.id && t.title) : [];
  } catch (e) {
    trace('用户模板库读不了（' + file + '）：' + String((e && e.message) || e));
    return [];
  }
}

/** 写用户模板文件（写前留一份 .bak；先写临时文件再改名，避免写坏）。 */
function writeUserTemplates(list) {
  const file = userTemplatesPath();
  const dir = dirname(file);
  try { mkdirSync(dir, { recursive: true }); } catch { /* 忽略 */ }
  if (existsSync(file)) {
    try { copyFileSync(file, file + '.bak'); } catch { /* 忽略 */ }
  }
  const tmp = file + '.tmp';
  writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), templates: list }, null, 2) + '\n', 'utf8');
  writeFileSync(file, readFileSync(tmp, 'utf8'), 'utf8');
  try { rmSync(tmp); } catch { /* 忽略 */ }
  return file;
}

/** 正文形态的校验与归一（用户节点只支持这五种；一任务一文件暂不开放）。 */
function normalizeUserShape(s) {
  const k = String((s && s.kind) || 'text').trim();
  const arr = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
  if (k === 'text') return { kind: 'text' };
  if (k === 'list' || k === 'matrix') {
    const fields = arr(s && s.fields);
    if (!fields.length) throw new Error('shape 是 ' + k + ' 时必须给 fields（字段名数组）');
    return { kind: k, fields };
  }
  if (k === 'table') {
    const columns = arr(s && s.columns);
    if (!columns.length) throw new Error('shape 是 table 时必须给 columns（列名数组）');
    return { kind: 'table', columns };
  }
  if (k === 'select') {
    const options = arr(s && s.options);
    if (!options.length) throw new Error('shape 是 select 时必须给 options（选项数组）');
    return { kind: 'select', options };
  }
  throw new Error('shape 只支持 text / list / table / matrix / select（一任务一文件暂不开放）');
}

/** 用户节点的模板 id：`u-` 前缀，ASCII slug，重名自动加 -2。 */
function makeUserId(title, taken) {
  const ascii = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  const base = 'u-' + (ascii || Date.now().toString(36));
  let id = base;
  for (let i = 2; taken.has(id); i++) id = base + '-' + i;
  return id;
}

/**
 * 校验并写入一条用户模板。
 *
 * 为什么校验这么严：节点一旦存进模板库，以后每个 ＋ 菜单都会出现它；
 * 写歪了（缺格式、缺 doctrine、role 不合法）会长期污染菜单。
 *
 * @param def 工具参数
 * @param existing 当前模板库（系统+用户）
 * @returns 存下来的完整模板对象
 */
function saveUserTemplate(def, existing) {
  const list = Array.isArray(existing) ? existing : [];
  const taken = new Set(list.map((t) => String(t && t.id)));
  const title = String((def && def.title) || '').trim();
  if (!title) throw new Error('缺 title：节点叫什么名字（画布上显示的那个）');
  if (title.length > 24) throw new Error('title 太长（≤24 个字）');
  const note = String((def && def.note) || '').trim();
  if (!note) throw new Error('缺 note：一句话说清这个节点干什么');
  const doctrine = String((def && def.doctrine) || '').trim();
  for (const tag of ['【任务】', '【读】', '【写】', '【格式】']) {
    if (!doctrine.includes(tag)) {
      throw new Error('doctrine 缺 ' + tag + ' 段：必须五段齐全（任务/读/写/格式/规矩）');
    }
  }
  const shape = normalizeUserShape(def && def.shape);
  const role = String((def && def.role) || 'content').trim();
  const ROLE_OK = new Set(['content', 'style', 'prompt-video', 'prompt-audio', 'other']);
  if (!ROLE_OK.has(role)) {
    throw new Error('role 只能是 content / style / prompt-video / prompt-audio / other（模型与生成节点不给用户建）');
  }
  const usableUnder = (Array.isArray(def && def.usableUnder) ? def.usableUnder : [])
    .map((x) => String(x).trim()).filter(Boolean);
  for (const p of usableUnder) {
    if (p !== 'root' && !taken.has(p)) throw new Error('usableUnder 里的「' + p + '」不是现有节点');
  }
  const children = (Array.isArray(def && def.children) ? def.children : [])
    .map((x) => String(x).trim()).filter(Boolean);
  for (const c of children) {
    if (!taken.has(c)) throw new Error('children 里的「' + c + '」不是现有节点');
  }
  let id = String((def && def.id) || '').trim();
  if (id) {
    if (!/^u-[a-z0-9-]{2,32}$/.test(id)) throw new Error('自定义 id 必须形如 u-xxx（小写字母/数字/-）');
    if (taken.has(id)) throw new Error('模板 id 已存在：' + id);
  } else {
    id = makeUserId(title, taken);
  }
  const row = {
    id,
    title,
    note,
    doctrine,
    shape,
    role,
    usableUnder: usableUnder.length ? usableUnder : ['root'],
    children,
    group: 'story',
    feed: 'up',
    user: true,
    createdAt: new Date().toISOString(),
  };
  const user = readUserTemplates().filter((t) => String(t.id) !== id);
  user.push(row);
  const file = writeUserTemplates(user);
  trace('已保存用户模板 ' + id + '（' + title + '）→ ' + file);
  return row;
}

/**
 * doctrine 指纹（2026-11-25）—— 模板与节点用它认「这份指令还是不是最新版」。
 *
 * 为什么需要：节点里的 doctrine 是**建片时拷贝**的一份副本。模板一改，
 * 副本就悄悄过期（实测有 6 部片停在 331 字的老版、内置骨架又是另一版）。
 * 以前靠"开头是不是【任务】把剧本拆成镜头。"猜，只能覆盖自动生成的那份。
 * 现在把**上次应用的内容哈希**记在节点上，三态可判：
 *   同 rev            → 没动过，跳过
 *   有 rev 且内容没变 → 安全覆盖成新模板
 *   没 rev / 内容变了 → 判为"被改过"，只标「规则过期」，不动内容
 */
function doctrineRevOf(text) {
  return createHash('sha1').update(String(text || ''), 'utf8').digest('hex').slice(0, 10);
}

function readTemplates() {
  try {
    const sysStat = statSync(TEMPLATES);
    let userStat = null;
    try { userStat = statSync(userTemplatesPath()); } catch { /* 没有就是没有 */ }
    const key = sysStat.mtimeMs + '|' + (userStat ? userStat.mtimeMs + ':' + userStat.size : '0');
    if (TPL_CACHE.key === key && TPL_CACHE.list.length) return TPL_CACHE.list;
    const j = JSON.parse(readFileSync(TEMPLATES, 'utf8'));
    const sys = Array.isArray(j?.templates) ? j.templates : [];
    const seen = new Set(sys.map((t) => String(t && t.id)));
    const extra = readUserTemplates().filter((t) => {
      const id = String(t.id);
      if (seen.has(id)) { trace('用户模板 id 与出厂撞车，已忽略：' + id); return false; }
      return true;
    });
    const list = [...sys, ...extra];
    TPL_CACHE = { key, list };
    return list;
  } catch (e) {
    trace('模板库读不了：' + String((e && e.message) || e));
    return TPL_CACHE.list.length ? TPL_CACHE.list : [];
  }
}

/**
 * 读骨架包（新建片子时选的那几套）。
 *
 * 用户 2026-10-21：「一切皆可拆为模板」，但每次从空片开始挑节点太重。
 * 骨架包 = 标准五个节点 + 若干现成节点；选完照样能在画布上增删 —— **包只是起点，不是锁**。
 * @returns {Array} 包数组（读不到返回空）
 */
function readPacks() {
  try {
    const j = JSON.parse(readFileSync(TEMPLATES, 'utf8'));
    return Array.isArray(j?.packs) ? j.packs : [];
  } catch (e) {
    trace('骨架包读不了：' + String((e && e.message) || e));
    return [];
  }
}

/* ------------------------------------------------------------------ *
 * 节点角色与层级合法性（R47，2026-10-28）
 *
 * 规则本体在 host/node-rules.js；这里只做"从模板库建索引 / 读节点角色"。
 * 结构操作、提案、状态树、旧片迁移都走这几个函数，只有一套判断。
 * ------------------------------------------------------------------ */

/** 模板标题 → 角色（模板库是静态文件，进程内缓存一次足够）。 */
let ROLE_INDEX_CACHE = null;

function roleIndexOfTemplates() {
  if (!ROLE_INDEX_CACHE) ROLE_INDEX_CACHE = buildRoleIndex(readTemplates());
  return ROLE_INDEX_CACHE;
}

/** 一个节点的角色：优先读存下来的 nodeRole，旧节点按标题/媒体类型/组推断。 */
function roleOfNode(raw, group) {
  return inferRole(raw, { group, roleIndex: roleIndexOfTemplates() });
}

/**
 * 父角色 → 子节点该继承的组提示。
 *
 * 为什么需要它：老 project.json 里**子节点不写 group**（子层本来就继承父组），
 * 而父节点自己也常常没写 group（顶层节点靠模板默认）。只按字符串继承会得到空组，
 * 于是「分镜脚本」下面那些 Ch1/Ch3 会被误判成 story。
 */
function groupHintForRole(role) {
  const r = String(role || '');
  if (!r || r === 'root' || r === 'other') return '';
  if (r === 'story') return 'story';
  return 'board'; // board / prompt-* / model-* / gen-*
}

/** 收集所有节点的 {node, role, key, title}，供校验/自动接依赖用。 */
function roleEntriesOf(stages) {
  const out = [];
  const walk = (list, grp, parentRole) => {
    for (const n of Array.isArray(list) ? list : []) {
      if (!n || typeof n !== 'object') continue;
      const g = n.group ? String(n.group) : (grp || groupHintForRole(parentRole));
      const role = roleOfNode(n, g);
      out.push({ node: n, role, key: String(n.key || ''), title: String(n.title || '') });
      walk(n.children, g, role);
    }
  };
  for (const s of Array.isArray(stages) ? stages : []) walk([s], '', 'root');
  return out;
}

/** key → 角色 的映射。 */
function roleByKeyOf(stages) {
  const m = new Map();
  for (const e of roleEntriesOf(stages)) if (e.key) m.set(e.key, e.role);
  return m;
}

/**
 * 生成节点的依赖自动接线：挂顶层、又没显式给依赖时，找项目里现成的
 * 同类型提示词（图片节点找分镜/设定）接上。
 *
 * @returns {{key:string, role:string}|null} 接上的依赖；找不到返回 null
 */
function autoWireDep(stages, role, opts = {}) {
  if (!DEP_RULES[role]) return null;
  const entries = roleEntriesOf(stages);
  const list = depCandidates(role, entries, opts);
  return list.length ? list[0] : null;
}

/**
 * 旧片结构迁移（R47）。
 *
 * 用户 2026-10-28：「旧片违规的全都改，现在的旧片全都是测试用途的，没有成本」。
 * 做四件事（幂等）：
 *   ① 给每个节点落一个 nodeRole（以后改名也不影响判断）
 *   ② 位置非法的节点挪到顶层（保持它的子节点不变）
 *   ③ 生成节点补依赖：没有可依赖的提示词就记 warning，不硬造节点
 *   ④ 断开"父节点依赖自己的生成子节点"这种反向边，补媒体默认模型
 *
 * 迁移完写 `.film/structure-v2.json` 标记；启动时只跑没标记的片子。
 */
/**
 * 分镜表列升级（2026-11-03：8 列 → 7 列：去场景/结束状态，加备注，时长前移）。
 *
 * 老文件表头是 6 列（镜号/场景/景别/画面/台词/声音/时长），模板现在是 8 列。
 * `parseTable` 在按标签找不到时会**退回按位置**填 —— 那会把「画面」塞进「运镜」，
 * 内容看着还在、其实全错位。所以这里按表头**逐列认名**重排，缺的格子留空。
 * 只动那一张表，其它正文原样保留；改之前备份。
 * @returns {{changed:boolean, backup?:string, error?:string}}
 */
/**
 * 旧式生成节点 → 表行（2026-11-03：生成不再是节点）。
 *
 * 用户定的是「生成节点就内化成一格按钮和一格预览框」，所以顶点下面的 `video-gen`
 * 节点要退场。搬家规则：
 *   · 节点标题里能认出镜号（`镜07` / `镜7` / `#07`）→ 把它的提示词和模型写进
 *     `.film/generation.json` 的该行（**提示词一个字都不丢**）；
 *   · 认不出镜号的节点**不动**（宁可留着，也不瞎猜着删）；
 *   · 搬完把节点从 project.json 里摘掉（正文文件留在 视频提示词/ 里，不删）。
 * @returns {{moved:number, kept:number}}
 */
function migrateGenNodesToRows(root, decl) {
  const out = { moved: 0, kept: 0 };
  const gen = readGen(root);
  const noOf = (title) => {
    const m = /(?:镜|#)\s*0*(\d{1,4})/.exec(String(title || ''));
    return m ? String(Number(m[1])) : '';
  };
  const mediaOf = (n) => (n && n.media && typeof n.media === 'object' ? n.media : {});
  const drop = (list) => {
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i];
      if (n && String(n.nodeRole || '') === 'gen-video') {
        const no = noOf(n.title);
        if (!no) {
        	/*
        	 * 认不出镜号：两种情况 ——
        	 *   ① 模板自带的「生成视频」阶段（空壳：没提示词、没子节点）⇒ **删掉**，
        	 *      新模型里生成是表里的一格，不该再有这个阶段；
        	 *   ② 用户自己写了东西的生成节点 ⇒ **留着**，宁可多一个，也不瞎猜着删。
        	 */
        	const mt = mediaOf(n);
        	const hasContent = String(mt.prompt || '').trim() || (Array.isArray(n.children) && n.children.length);
        	if (!hasContent) { list.splice(i, 1); out.moved += 1; continue; }
        	out.kept += 1;
        	continue;
        }
        const md = mediaOf(n);
        const text = String(md.prompt || '').trim();
        const cur = gen.rows[no] || { attempts: [] };
        if (text) cur.prompt = text;   // 节点里的提示词是真内容，覆盖旧的占位
        if (!cur.model && md.model) cur.model = String(md.model);
        cur.type = 'video';
        cur.fromNode = String(n.key || '');
        cur.updatedAt = new Date().toISOString();
        gen.rows[no] = cur;
        list.splice(i, 1);
        out.moved += 1;
        continue;
      }
      if (n && Array.isArray(n.children)) drop(n.children);
    }
  };
  drop(decl.stages || []);
  if (out.moved) writeGen(root, gen);
  return out;
}

function migrateStoryboardTable(root, decl) {
  const out = { changed: false };
  const tplInfo = (() => {
    try {
      const list = readTemplates();
      const tpl = list.find((x) => String(x.id) === 'storyboard');
      const cs = tpl && tpl.shape && Array.isArray(tpl.shape.columns) ? tpl.shape.columns : [];
      return {
        cols: cs.map((c) => ({ key: String(c.key), label: String(c.label || c.key), ...(c.width ? { width: String(c.width) } : {}) })),
        doctrine: tpl && tpl.doctrine ? String(tpl.doctrine) : '',
        note: tpl && tpl.note ? String(tpl.note) : '',
      };
    } catch { return { cols: [], doctrine: '', note: '' }; }
  })();
  const colsOf = tplInfo.cols;
  if (!colsOf.length) return out;
  /*
   * ★★ 表头**按名字认列**（2026-11-03 第三轮改列）。
   *
   * 列还在变，老文件不能跟着烂。删掉的两列**不静默丢数据**：
   *   · 场景     → 并进「画面内容」：`场景名｜角色名；搓着手笑`
   *   · 结束状态 → 并进「备注」：`结束状态：…`
   * 认不出的表头列则直接丢（它们本来就没进过任何产物）。
   */
  const ALIAS = new Map([
    ['镜号', 'no'],
    ['时长', 'dur'], ['时长（秒）', 'dur'], ['时长(秒)', 'dur'],
    ['景别', 'shot'],
    ['运镜', 'move'], ['机位', 'move'], ['机位/运镜', 'move'], ['机位·运镜', 'move'],
    ['画面', 'pic'], ['画面内容', 'pic'],
    ['画风', 'look'], ['画面风格', 'look'], ['美术', 'look'], ['美术风格', 'look'], ['风格', 'look'],
    ['台词', 'line'], ['台词/声音', 'line'], ['台词·声音', 'line'],
    ['备注', 'note'],
    ['场景', 'scene'], // 只用来并进 pic
    ['结束状态', 'end'], // 只用来并进 note
  ]);
  const keyOf = (label) => ALIAS.get(String(label || '').trim().replace(/\s+/g, '')) || '';
  /*
   * 哪些节点算"分镜表"：
   *   ① 新格式：`template: storyboard`（列从模板来）
   *   ② 老片子：没有 template，只有**内联 shape**（自己写死了 6 列），
   *      但 md 指向 `工艺/分镜脚本.md` —— 这类也要一起换（雨夜便利店就是这种）。
   *      同时把内联列换成新 7 列，否则文件是 7 列、画布还是按 6 列画。
   */
  const isStoryboardNode = (n) =>
    !!n
    && (String(n.template || '') === 'storyboard'
      || (n.shape && String(n.shape.kind || '') === 'table'
        && [].concat(n.md || []).some((f) => String(f).replace(/\\/g, '/').endsWith('工艺/分镜脚本.md'))));
  const walk = (n) => {
    if (isStoryboardNode(n)) {
      const files = [].concat(n.md || []).map(String);
      for (const rel of files) {
        const abs = join(root, ...rel.split('/'));
        let text;
        try { text = readFileSync(abs, 'utf8'); } catch { continue; }
        const lines = text.split(/\r?\n/);
        /* 找第一张表 */
        let head = -1;
        for (let i = 0; i < lines.length - 1; i++) {
          if (!/^\s*\|/.test(lines[i])) continue;
          if (!/^\s*\|[\s:|-]*$/.test(lines[i + 1])) continue;
          head = i; break;
        }
        if (head < 0) continue;
        let end = head + 1;
        while (end + 1 < lines.length && /^\s*\|/.test(lines[end + 1])) end++;
        const split = (s) => String(s).replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((x) => x.trim());
        const oldHead = split(lines[head]);
        const same = oldHead.length === colsOf.length && colsOf.every((c, i) => oldHead[i] === c.label);
        if (same) continue;
        const oldKeys = oldHead.map(keyOf);
        const sceneAt = oldKeys.indexOf('scene');
        const endAt = oldKeys.indexOf('end');
        const rows = [];
        for (let i = head + 2; i <= end; i++) {
          const cells = split(lines[i]);
          const rec = {};
          for (const c of colsOf) rec[c.key] = '';
          for (let j = 0; j < oldHead.length; j++) {
            const k = oldKeys[j];
            if (!k || k === 'scene' || k === 'end') continue;
            const v = String(cells[j] == null ? '' : cells[j]).trim();
            if (v && !rec[k]) rec[k] = v;
          }
          const scene = sceneAt >= 0 ? String(cells[sceneAt] == null ? '' : cells[sceneAt]).trim() : '';
          if (scene) rec.pic = scene + (rec.pic ? '；' + rec.pic : '');
          const ended = endAt >= 0 ? String(cells[endAt] == null ? '' : cells[endAt]).trim() : '';
          if (ended) rec.note = '结束状态：' + ended + (rec.note ? '；' + rec.note : '');
          rec.dur = String(rec.dur || '').replace(/\s*(s|sec|秒)$/i, '').trim();
          rows.push(rec);
        }
        const mk = (cells) => '| ' + cells.join(' | ') + ' |';
        const next = [];
        next.push(mk(colsOf.map((c) => c.label)));
        next.push(mk(colsOf.map(() => '---')));
        for (const rec of rows) next.push(mk(colsOf.map((c) => String(rec[c.key] == null ? '' : rec[c.key]))));
        const rebuilt = [...lines.slice(0, head), ...next, ...lines.slice(end + 1)].join('\n');
        try {
          /* 内容没变就别写：否则 mtime 一直变，stages 缓存永远命中不了（测试4 每轮 600ms 的根因） */
          if (rebuilt === text) continue;
          const bak = backup(root, abs);
          writeFileSync(abs, rebuilt, 'utf8');
          out.changed = true;
          out.backup = bak;
          trace('[分镜表升级] ' + rel + ' ' + oldHead.length + '列 → ' + colsOf.length + '列（' + oldHead.join('/') + ' → ' + colsOf.map((c) => c.label).join('/') + '）');
        } catch (e) {
          out.error = String((e && e.message) || e);
        }
      }
    }
    for (const c of (n && n.children) || []) walk(c);
  };
  for (const s of (decl && decl.stages) || []) walk(s);
  /*
   * 老片子的内联列：跟着换成新 7 列（返回 declChanged，调用方负责写回 project.json）。
   * 只在节点自带 shape.columns 时动；用模板的不用动（模板已经改了）。
   */
  const syncInline = (n) => {
    if (isStoryboardNode(n) && n.shape && Array.isArray(n.shape.columns)) {
      const cur = n.shape.columns.map((c) => String((c && c.label) || ''));
      const want = colsOf.map((c) => c.label);
      if (cur.join('|') !== want.join('|')) {
        n.shape.columns = colsOf.map((c) => ({ ...c, label: c.label }));
        out.declChanged = true;
      }
    }
    /*
     * ★ doctrine 版本化（2026-11-25）。
     *
     * 节点里的 doctrine 是建片时拷贝的副本；模板一改它就过期，而 agent 读的是副本。
     * 以前只覆盖「开头正好是【任务】把剧本拆成镜头。」的那份 ⇒ 6 部片停在老版、内置骨架又是另一版。
     * 现在三态（见 doctrineRevOf）：
     *   ① 内容与模板逐字相同 → 只补 rev，不动正文；
     *   ② 上次同步后没被改过（内容哈希 == 记录的 rev）→ 安全覆盖成新模板 + 更新 rev；
     *   ③ 没有 rev / 内容被改过 → **不动正文**，只在内存里标「规则过期」（board 会显示）。
     * 覆盖的是所有能认到模板的节点；「规则过期」标记只给分镜一类（别把 22 部片全标花）。
     */
    const tpl = (() => {
      const id = String(n.template || (isStoryboardNode(n) ? 'storyboard' : ''));
      return id ? (TPL_BY_ID().get(id) || null) : null;
    })();
    if (tpl && tpl.doctrine) {
      const tplText = String(tpl.doctrine);
      const tplRev = doctrineRevOf(tplText);
      const curText = String(n.doctrine || '');
      const curRev = String(n.doctrineRev || '');
      if (curText === tplText) {
        if (curRev !== tplRev) { n.doctrineRev = tplRev; out.declChanged = true; }
      } else if (!curText || (curRev && doctrineRevOf(curText) === curRev)) {
        out.doctrineSynced = (out.doctrineSynced || 0) + 1;
        n.doctrine = tplText;
        n.doctrineRev = tplRev;
        out.declChanged = true;
      } else if (isStoryboardNode(n) || /分镜/.test(String(n.title || ''))) {
        out.doctrineStale = (out.doctrineStale || 0) + 1;
        n.doctrineStale = true;
      }
    }
    for (const c of (n && n.children) || []) syncInline(c);
  };
  for (const s of (decl && decl.stages) || []) syncInline(s);
  return out;
}

/** 模板 id → 模板对象（每次读都走 readTemplates 的缓存，改动只会发生在重启后） */
let TPL_BY_ID_CACHE = null;
function TPL_BY_ID() {
  if (!TPL_BY_ID_CACHE) {
    try { TPL_BY_ID_CACHE = new Map(readTemplates().map((t) => [String(t.id), t])); } catch { TPL_BY_ID_CACHE = new Map(); }
  }
  return TPL_BY_ID_CACHE;
}

/**
 * 新建片子时按**当前模板**校准每个节点的 doctrine（2026-11-25）。
 *
 * 为什么必须在建片时做：内置骨架 `host/default-project.js` 是**序列化快照**，
 * 里面的分镜 doctrine 只有 644 字（实测），而模板已经是 2439 字 ——
 * 不校准的话，每建一部新片就复制一份旧规则。骨架包 `applyPack` 加进来的节点
 * 走的是 structureOp（会拷模板），这里再统一兜一遍，两种来源都干净。
 *
 * @returns {number} 改了几处
 */
function stampDoctrinesFromTemplates(root) {
  const file = join(root, DECL);
  let d = null;
  try { d = JSON.parse(readFileSync(file, 'utf8')); } catch { return 0; }
  const map = TPL_BY_ID();
  let changed = 0;
  const walk = (n) => {
    const t = n && n.template ? map.get(String(n.template)) : null;
    if (t && t.doctrine) {
      const txt = String(t.doctrine);
      if (String(n.doctrine || '') !== txt) { n.doctrine = txt; changed++; }
      n.doctrineRev = doctrineRevOf(txt);
    }
    for (const c of (n && n.children) || []) walk(c);
  };
  for (const s of (d && d.stages) || []) walk(s);
  try { writeFileSync(file, JSON.stringify(d, null, 2) + '\n', 'utf8'); } catch { /* 写不了就下次迁移再补 */ }
  return changed;
}

function migrateProjectStructure(root, opts = {}) {
  const marker = join(root, '.film', 'structure-v2.json');
  if (!opts.force && existsSync(marker)) return { ok: true, root, skipped: true };
  const abs = join(root, DECL);
  let decl;
  try {
    decl = JSON.parse(readFileSync(abs, 'utf8'));
  } catch (e) {
    return { ok: false, root, error: '项目声明读不了：' + String((e && e.message) || e) };
  }
  if (!Array.isArray(decl.stages)) return { ok: false, root, error: 'project.json 里没有 stages 数组' };

  const before = JSON.stringify(decl);
  const fixes = [];
  const warnings = [];

  // 先把整棵树摊平，记下父节点和继承组
  const flat = [];
  const walk = (list, parent, grp, parentRole) => {
    for (const n of Array.isArray(list) ? list : []) {
      if (!n || typeof n !== 'object') continue;
      const g = n.group ? String(n.group) : (grp || groupHintForRole(parentRole));
      const role = roleOfNode(n, g);
      flat.push({ node: n, parent, role, list, grp: g });
      walk(n.children, n, g, role);
    }
  };
  walk(decl.stages, null, '', 'root');
  const info = new Map(flat.map((x) => [x.node, x]));

  // ① 角色落盘 + ② 位置合法性
  for (const it of flat) {
    const n = it.node;
    const role = it.role;
    if (String(n.nodeRole || '') !== role) {
      n.nodeRole = role;
      fixes.push('标注角色：' + (n.title || n.key) + ' → ' + roleLabel(role));
    }
    const parentRole = it.parent ? ((info.get(it.parent) || {}).role || 'root') : 'root';
    const p = checkPlacement(role, parentRole);
    if (p.ok) continue;
    const idx = it.list.indexOf(n);
    if (idx >= 0) it.list.splice(idx, 1);
    decl.stages.push(n);
    if (!n.group) {
      n.group = it.grp || ((role.startsWith('gen-') || role.startsWith('model-')) ? 'board' : 'story');
    }
    fixes.push(
      '挪到顶层：' + (n.title || n.key)
      + '（原来在「' + ((it.parent && it.parent.title) || '顶层') + '」下面；' + p.error + '）',
    );
    it.parent = null;
    it.list = decl.stages;
  }

  const roleOfKey = new Map();
  const titleOfKey = new Map();
  for (const it of flat) {
    const k = String(it.node.key || '');
    if (!k) continue;
    roleOfKey.set(k, it.role);
    titleOfKey.set(k, String(it.node.title || k));
  }

  // ③ 生成节点依赖
  for (const it of flat) {
    const n = it.node;
    const role = it.role;
    let keys = Array.isArray(n.dependsOn) ? n.dependsOn.map(String).filter(Boolean) : [];
    if (keys.includes(String(n.key))) {
      keys = keys.filter((k) => k !== String(n.key));
      n.dependsOn = keys;
      fixes.push('去掉自依赖：' + (n.title || n.key));
    }
    if (!DEP_RULES[role]) continue;
    /* 视频/图片生成节点的依赖是可空的（2026-11-02）：没依赖就原样留着，不替它接线。 */
    if (OPTIONAL_DEP_ROLES.has(role) && !keys.length) continue;
    const depRoles = keys.map((k) => roleOfKey.get(k)).filter(Boolean);
    if (checkDeps(role, depRoles).ok) continue;
    const cand = autoWireDep(decl.stages, role, { preferredKey: it.parent ? String(it.parent.key || '') : '' });
    if (cand) {
      n.dependsOn = [...new Set([...keys, cand.key])];
      fixes.push('接依赖：' + (n.title || n.key) + ' → ' + (titleOfKey.get(cand.key) || cand.key));
    } else {
      warnings.push((n.title || n.key) + '：找不到' + String(DEP_RULES[role].label).replace(/节点$/, '') + '节点可依赖');
    }
  }

  // ④ 断开"父节点依赖自己的生成子节点"（反向边）
  for (const it of flat) {
    const n = it.node;
    if (!Array.isArray(n.dependsOn) || !n.dependsOn.length) continue;
    const descendants = new Set();
    const collect = (list) => {
      for (const c of Array.isArray(list) ? list : []) {
        descendants.add(String(c.key || ''));
        collect(c.children);
      }
    };
    collect(n.children);
    const bad = n.dependsOn.map(String).filter((k) => {
      const r = roleOfKey.get(k);
      return descendants.has(k) && r && r.startsWith('gen-');
    });
    if (!bad.length) continue;
    n.dependsOn = n.dependsOn.map(String).filter((k) => !bad.includes(k));
    fixes.push('断开反向依赖：' + (n.title || n.key) + ' ← ' + bad.map((k) => titleOfKey.get(k) || k).join('、'));
  }

  // ⑤ 生成节点补默认模型
  for (const it of flat) {
    const n = it.node;
    if (!String(it.role).startsWith('gen-') || !n.media || typeof n.media !== 'object') continue;
    if (String(n.media.model || '').trim()) continue;
    const mt = String(n.media.type || it.role.slice(4) || 'image');
    const def = mt === 'video' ? 'Seedance_2.5' : (mt === 'image' ? 'seedream_5.0_pro' : 'seed-audio-1.5');
    n.media.model = def;
    fixes.push('补默认模型：' + (n.title || n.key) + ' → ' + def);
  }

  const changed = JSON.stringify(decl) !== before;
  if (changed) {
    try {
      backup(root, abs);
      writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
      logChange(root, {
        op: 'repair',
        key: '',
        title: '',
        by: 'migrate',
        why: 'R47 节点层级迁移',
        detail: fixes.slice(0, 12).join('；'),
      });
      trace('[迁移] ' + root + ' 修复 ' + fixes.length + ' 处：' + fixes.slice(0, 6).join('；'));
    } catch (e) {
      return { ok: false, root, error: '迁移写盘失败：' + String((e && e.message) || e), fixes };
    }
  }
  try {
    writeFileSync(marker, JSON.stringify({
      version: 2,
      at: new Date().toISOString(),
      changed,
      fixes,
      warnings,
    }, null, 2), 'utf8');
  } catch { /* 标记写不了不影响治理结果 */ }

  return { ok: true, root, changed, fixes, warnings };
}

/** 对所有已发现的片子跑一次迁移（结构迁移只跑没有标记的；流程重排幂等、每次都查）。 */
/**
 * 2026-12-10（用户定）：主体 = **元素框 + 普通节点**。
 *
 * 原来「角色模块」把一个人吞成一个节点（一个 md + 两个固定媒体成员），结果是：
 *   · 模块里任何东西都不能被单独引用（"只要他的音频"做不到）；
 *   · 框里的文字节点没有任何用处（正文不进提示词）。
 * 现在：角色模块 → `frame-character`（空壳，只有名字），md 的每个 `## 小节` 拆成**独立文字节点**
 * （模板 `frame-text`，标题 = 小节名），图片/音频子节点保留（标题归一成 参考图 / 音色）。
 * 风格 / 场景 / 道具本来就是空壳框（look-one / scene-one / prop-one），这里只补它们缺的图/文字。
 * 图片节点一律**只留一张图**（有 latest 用 latest，否则 images[0]），其余丢掉。
 *
 * 一次性迁移，标记文件 `.film/frames-v1.json`。
 */
function migrateFramesV1(root) {
  const marker = join(root, '.film', 'frames-v1.json');
  if (existsSync(marker)) return { skipped: true };
  const abs = join(root, DECL);
  let decl;
  try { decl = JSON.parse(readFileSync(abs, 'utf8')); } catch { return { skipped: true }; }
  if (!Array.isArray(decl.stages)) return { skipped: true };

  const slugOf = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60);
  const readRel = (rel) => {
    const r = String(rel || '').replace(/\\/g, '/');
    if (!r) return '';
    try { return readFileSync(join(root, ...r.split('/')), 'utf8'); } catch { return ''; }
  };
  /** `# 标题` + `## 小节` → [{title, body}]；没有 `##` 时整份当一节。 */
  const splitSections = (md, fallback) => {
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    const secs = [];
    let cur = null;
    let started = false;
    for (const l of lines) {
      const h2 = l.match(/^##\s+(.*)$/);
      if (h2) { cur = { title: h2[1].trim(), body: [] }; secs.push(cur); started = true; continue; }
      if (!started) {
        if (/^#\s+/.test(l) || !l.trim()) continue;
        cur = { title: '', body: [] }; secs.push(cur); started = true;
      }
      cur.body.push(l);
    }
    return secs.map((s) => ({ title: s.title || fallback || '正文', body: s.body.join('\n').trim() }))
      .filter((s) => s.title && String(s.body).trim());
  };
  const keys = new Set();
  const collect = (l) => { for (const n of l || []) { if (!n) continue; keys.add(String(n.key || '')); collect(n.children); } };
  collect(decl.stages);
  const newKey = (base) => {
    const s = slugOf(base) || 'n';
    let k = s;
    for (let i = 2; keys.has(k); i++) k = s + '-' + i;
    keys.add(k);
    return k;
  };
  const writeText = (rel, text) => {
    try {
      const p = join(root, ...rel.split('/'));
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, text, 'utf8');
    } catch (e) { trace('[元素框] 写文字节点失败：' + rel + ' ' + String((e && e.message) || e)); }
  };
  const converted = [];
  const texts = [];
  const walk = (list) => {
    for (const n of list || []) {
      if (!n) continue;
      const tpl = String(n.template || '');
      const fkey = String(n.key || '');
      const fname = String(n.title || fkey);
      const kids = Array.isArray(n.children) ? n.children : (n.children = []);
      if (tpl === 'character-module') {
        const rel = Array.isArray(n.md) ? String(n.md.find(Boolean) || '') : '';
        const secs = splitSections(readRel(rel), '身份');
        const keep = [];
        for (const c of kids) {
          const ct = String(c.template || '');
          if (ct === 'media-image' && (!String(c.title || '').trim() || /^(图片节点|参考图|图片)$/.test(String(c.title)))) c.title = '参考图';
          if (ct === 'media-audio' && (!String(c.title || '').trim() || /^(音频节点|音色|音频)$/.test(String(c.title)))) c.title = '音色';
          keep.push(c);
        }
        if (!keep.some((c) => String(c.template || '') === 'media-image')) {
          keep.unshift({ key: newKey(fkey + '-参考图'), title: '参考图', template: 'media-image', nodeRole: 'gen-image', kind: 'media', media: { type: 'image', model: '', prompt: '', latest: null, status: 'idle' } });
        }
        if (!keep.some((c) => String(c.template || '') === 'media-audio')) {
          keep.push({ key: newKey(fkey + '-音色'), title: '音色', template: 'media-audio', nodeRole: 'gen-audio', kind: 'media', media: { type: 'audio', model: '', prompt: '', latest: null, status: 'idle' } });
        }
        const textKids = [];
        const seen = new Set();
        const push = (title, body) => {
          const nm = slugOf(title) || '文字';
          if (seen.has(nm)) return;
          seen.add(nm);
          const k = newKey(fkey + '-' + nm);
          const trel = '工艺/角色/' + slugOf(fkey) + '/' + nm + '.md';
          writeText(trel, '# ' + nm + '\n\n' + String(body || '').trim() + '\n');
          textKids.push({ key: k, title: nm, template: 'frame-text', nodeRole: 'content', md: [trel], doctrine: '【任务】这个角色的一块文字设定。\n【格式】正文写几行「标签：内容」。\n' });
          texts.push(fname + '/' + nm);
        };
        for (const s of secs) push(s.title, s.body);
        if (!textKids.length) push('身份', '');
        n.template = 'frame-character';
        n.kind = 'aggregate';
        n.nodeRole = n.nodeRole || 'content';
        n.children = keep.concat(textKids);
        n.md = [];
        delete n.shape;
        delete n.whole;
        converted.push(fname);
      } else if (tpl === 'scene-one' || tpl === 'prop-one') {
        const group = tpl === 'scene-one' ? '场景' : '道具';
        const textTitle = tpl === 'scene-one' ? '陈设' : '形制';
        if (!kids.some((c) => String(c.template || '') === 'media-image')) {
          kids.unshift({ key: newKey(fkey + '-参考图'), title: '参考图', template: 'media-image', nodeRole: 'gen-image', kind: 'media', media: { type: 'image', model: '', prompt: '', latest: null, status: 'idle' } });
        }
        if (!kids.some((c) => ['frame-text', 'blank'].includes(String(c.template || '')))) {
          const k = newKey(fkey + '-' + textTitle);
          const trel = '工艺/' + group + '/' + slugOf(fkey) + '/' + textTitle + '.md';
          writeText(trel, '# ' + textTitle + '\n\n');
          kids.push({ key: k, title: textTitle, template: 'frame-text', nodeRole: 'content', md: [trel] });
        }
      }
      walk(n.children);
    }
  };
  walk(decl.stages);

  /* 图片节点只留一张图（音频节点：rec.type / latest.type / 后缀三者认一个） */
  let mediaChanged = 0;
  try {
    const all = readMediaNodes(root);
    const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i;
    for (const rec of Object.values(all)) {
      if (!rec || typeof rec !== 'object') continue;
      const t = String(rec.type || (rec.latest && rec.latest.type) || '');
      const sample = String((rec.latest && rec.latest.src) || ((rec.images || [])[0] || {}).src || '');
      if (t === 'audio' || (t !== 'image' && AUDIO_EXT.test(sample))) continue;
      const arr = Array.isArray(rec.images) ? rec.images.filter((x) => x && x.src) : [];
      const latest = rec.latest && rec.latest.src ? rec.latest : null;
      if (!arr.length && !latest) { if (rec.images) { delete rec.images; mediaChanged += 1; } continue; }
      const from = latest || arr[0];
      rec.latest = { src: String(from.src), type: 'image', at: String(from.at || new Date().toISOString()), by: String(from.by || 'user'), manual: true, ...(from.bytes ? { bytes: Number(from.bytes) } : {}) };
      if (rec.images) delete rec.images;
      mediaChanged += 1;
    }
    if (mediaChanged) writeMediaNodes(root, all);
  } catch (e) { trace('[元素框] 媒体收成一张失败：' + String((e && e.message) || e)); }

  try {
    /* 改之前各留一份（只留第一次，别把用户目录塞满） */
    for (const p of [abs, join(root, '.film', 'media.json')]) {
      try {
        if (existsSync(p) && !existsSync(p + '.bak-frames')) copyFileSync(p, p + '.bak-frames');
      } catch { /* 备份失败不拦，下面照写 */ }
    }
    try { renumber(decl.stages); } catch { /* 编号重算失败不影响结构 */ }
    writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
    writeFileSync(marker, JSON.stringify({ at: new Date().toISOString(), converted, texts, mediaChanged }, null, 2) + '\n', 'utf8');
  } catch (e) { trace('[元素框] 落盘失败：' + String((e && e.message) || e)); }
  if (converted.length || texts.length) {
    trace('[元素框] ' + root + ' 迁移 ' + converted.length + ' 个角色框、' + texts.length + ' 个文字节点、' + mediaChanged + ' 个图片节点');
  }
  return { converted: converted.length, texts: texts.length, media: mediaChanged };
}


/**
 * 2026-12-10 用户：「可以」—— 场景库 / 道具库跟角色库、画风库同级。
 *
 * 取用 = 复制一份进这部片：建「单个场景 / 单个道具」框（模板自带 参考图 + 文字节点），
 * 把库里的说明写进文字节点、把第一张图挂到图片节点上。
 */
function useSubjectInProject(root, kind, cardId, atKey) {
  const isScene = String(kind) === 'scene';
  const label = isScene ? '场景' : '道具';
  const tpl = isScene ? 'scene-one' : 'prop-one';
  const parentTpl = isScene ? 'scene' : 'props';
  const textTitle = isScene ? '陈设' : '形制';
  const card = (listSubjects(isScene ? 'scene' : 'prop').items || []).find((x) => String(x.id) === String(cardId));
  if (!card) throw new Error(label + '库里没有这个：' + cardId);
  const name = String(card.name || '').trim();
  if (!name) throw new Error('这个' + label + '没有名字');

  const idx0 = nodeIndexOf(root);
  let parentKey = String(atKey || '');
  if (!parentKey || !idx0.has(parentKey)) {
    parentKey = '';
    for (const [k, v] of idx0) if (String(v.template || '') === parentTpl) { parentKey = String(k); break; }
  }
  if (!parentKey) throw new Error('这部片里还没有「' + label + '」分组');

  const r = structureOp(root, { type: 'add', at: parentKey, template: tpl, title: name, by: 'user', why: '从' + label + '库取用「' + name + '」' });
  const key = String(r.key || '');
  if (!key) throw new Error(label + '框建不出来');

  const idx1 = nodeIndexOf(root);
  const kids = [];
  for (const [k, v] of idx1) if (String(v.parentKey || '') === key) kids.push([k, v]);
  const textKid = kids.find(([, v]) => String(v.template || '') === 'frame-text');
  const imgKid = kids.find(([, v]) => String(v.template || '') === 'media-image');

  /* 说明写进文字节点 */
  const text = String(card.text || '').trim();
  if (textKid) {
    const rel = Array.isArray(textKid[1].md) ? String(textKid[1].md.find(Boolean) || '') : '';
    if (rel) {
      try {
        const abs = join(root, ...rel.split('/'));
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, '# ' + String(textKid[1].title || textTitle) + '\n\n' + text + '\n', 'utf8');
      } catch (e) { trace('[取' + label + '] 写说明失败：' + String((e && e.message) || e)); }
    }
  }

  /* 第一张图复制进 素材/，挂到图片节点 */
  let picRel = '';
  const im = (Array.isArray(card.images) ? card.images[0] : null);
  if (im && im.file && imgKid) {
    const srcAbs = subjectFilePath(isScene ? 'scene' : 'prop', card.id, String(im.file));
    if (srcAbs && existsSync(srcAbs)) {
      try {
        const matDir = join(root, '素材');
        mkdirSync(matDir, { recursive: true });
        let dest = join(matDir, name + '-' + label + (extname(srcAbs) || '.png'));
        for (let i = 2; existsSync(dest); i += 1) {
          const ext = extname(dest);
          dest = join(matDir, name + '-' + label + '-' + i + ext);
        }
        copyFileSync(srcAbs, dest);
        picRel = relative(root, dest).split('\\').join('/');
        const all = readMediaNodes(root);
        const rec = all[String(imgKid[0])] && typeof all[String(imgKid[0])] === 'object' ? all[String(imgKid[0])] : {};
        rec.latest = { src: picRel, type: 'image', by: 'user', manual: true, at: new Date().toISOString() };
        if (rec.images) delete rec.images;
        all[String(imgKid[0])] = rec;
        writeMediaNodes(root, all);
      } catch (e) { trace('[取' + label + '] 复制图失败：' + String((e && e.message) || e)); }
    }
  }
  clearProjectCache();
  try { syncRefsFromNodes(root); } catch { /* 元素同步失败不影响取用 */ }
  return { ok: true, key, title: name, image: !!picRel, text: !!text };
}

function migrateAllProjects(roots, explicit) {
  const out = [];
  for (const root of discoverProjects(roots, explicit)) {
    try {
      const r0 = migrateProjectStructure(root);
      let flow = null;
      let char = null;
      let mod = null;
      let frames = null;
      try { char = migrateCharacterToTop(root); } catch (e2) { trace('[人物上移] ' + root + ' 失败：' + String((e2 && e2.message) || e2)); }
      try { mod = migrateCharacterModule(root); } catch (e2) { trace('[角色模块] ' + root + ' 失败：' + String((e2 && e2.message) || e2)); }
      try { ensureModuleMedia(root); } catch (e2) { trace('[角色模块] 补固定成员 ' + root + ' 失败：' + String((e2 && e2.message) || e2)); }
      /* 角色模块 → 元素框 + 普通节点（2026-12-10；一次性，跑完落 frames-v1.json） */
      try { frames = migrateFramesV1(root); } catch (e2) { trace('[元素框] ' + root + ' 失败：' + String((e2 && e2.message) || e2)); }
      try { flow = migrateFlowOrder(root); } catch (e2) { trace('[流程重排] ' + root + ' 失败：' + String((e2 && e2.message) || e2)); }
      out.push({ ...r0, flow, char, mod, frames });
    } catch (e) {
      trace('[迁移] ' + root + ' 失败：' + String((e && e.message) || e));
      out.push({ ok: false, root, error: String((e && e.message) || e) });
    }
  }
  return out;
}

/**
 * 顶层节点的流程顺序重排（2026-12-07 用户：「重排」）。
 *
 * 只动 `stages` 数组顺序和 `no` 编号；子节点、正文、依赖、文件一个都不碰。
 * 档位见 node-rules 的 FLOW_RANK：参考资料 → 内容层 → 画风 → 独立媒体 → 分镜 → 其它。
 * 同一档内保持原来的相对顺序（稳定排序）。已经有序就一个字节都不写。
 */
function migrateFlowOrder(root) {
  const abs = join(root, DECL);
  let decl;
  try { decl = JSON.parse(readFileSync(abs, 'utf8')); } catch { return { ok: false, skipped: true }; }
  if (!Array.isArray(decl.stages)) return { ok: false, skipped: true };
  const tpls = readTemplates();
  const rank = (n) => flowRankOf(templateIdOf(n, tpls));
  const before = decl.stages.map((n) => String((n && (n.key || n.title)) || ''));
  const sorted = decl.stages.slice().sort((a, b) => rank(a) - rank(b));   // V8 的 sort 稳定
  const after = sorted.map((n) => String((n && (n.key || n.title)) || ''));
  if (before.join('\u0000') === after.join('\u0000')) return { ok: true, changed: false };
  const bak = backup(root, abs);
  decl.stages = sorted;
  renumber(decl.stages);
  writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
  logChange(root, {
    op: 'move', key: '', title: '', by: 'migrate',
    why: '按流程档位重排顶层（用户 2026-12-07：独立的图片/视频/音频在分镜前，剧本那些在画风前）',
    detail: before.join(' / ') + ' → ' + after.join(' / '),
  });
  return { ok: true, changed: true, backup: bak };
}

/**
 * 人物容器上移顶层（2026-12-07 用户：「所以应该将人物与场景道具等同级」）。
 *
 * 只把 `template: 'character'` 的容器（连同整棵子树）从父节点下摘出来，放到它的
 * **顶层祖先后面**；dependsOn（它读剧本）原样保留 —— 依赖/过期不靠父子关系表达。
 * 幂等：人物已经在顶层就一个字节都不写。
 */
function migrateCharacterToTop(root) {
  const abs = join(root, DECL);
  let decl;
  try { decl = JSON.parse(readFileSync(abs, 'utf8')); } catch { return { ok: false, skipped: true }; }
  if (!Array.isArray(decl.stages)) return { ok: false, skipped: true };
  const touched = [];
  const walk = (list, topAncestor) => {
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      if (!n) continue;
      const isChar = String(n.template || '') === 'character';
      if (isChar && topAncestor) {
        list.splice(i, 1);
        i--;
        const at = Math.max(0, decl.stages.indexOf(topAncestor) + 1);
        decl.stages.splice(at, 0, n);
        touched.push(String(n.title || n.key || '角色'));
        continue;
      }
      if (Array.isArray(n.children)) walk(n.children, topAncestor || n);
    }
  };
  walk(decl.stages, null);
  if (!touched.length) return { ok: true, changed: false };
  const bak = backup(root, abs);
  renumber(decl.stages);
  writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
  logChange(root, {
    op: 'move', key: '', title: '', by: 'migrate',
    why: '人物上移顶层（用户 2026-12-07：人物应该和场景/道具同级）',
    detail: touched.join('、') + ' 已从父节点下提到顶层',
  });
  return { ok: true, changed: true, moved: touched, backup: bak };
}

/**
 * 旧人物结构 → 角色模块（2026-12-08 用户：「过时的机制和代码就全去掉」）。
 *
 * 旧结构：`character-one`（标题=人名）下面挂 identity / personality / appearance / costume
 * （服装再挂上装/下装/鞋），各一个 md。
 * 新结构：`character-module` —— 一个 `工艺/人物/<名字>/角色.md`（## 文字块）+ 原有媒体子节点。
 * 幂等：没有 character-one 的片子一个字节都不写。
 */
const LEGACY_PERSON_ATTRS = ['identity', 'personality', 'appearance', 'costume'];

/** 旧属性文件 → 模块里的文字块正文：去掉最前面的 `# 标题`，其余原样保留。
 *  文件里如果还有别的 `#` 标题，一律降成加粗行 —— 否则它们会打断模块的 `## 文字块` 结构。 */
function moduleSectionBody(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i < lines.length && /^#\s+\S/.test(lines[i])) i++;
  return lines.slice(i).map((l) => {
    const m = l.match(/^#{1,6}\s+(.*)$/);
    return m ? '**' + m[1].trim() + '**' : l;
  }).join('\n').trim();
}

/** 目录名安全化；空串交给调用方兜底。 */
function safeModuleName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60);
}

export function migrateCharacterModule(root) {
  const abs = join(root, DECL);
  let decl;
  try { decl = JSON.parse(readFileSync(abs, 'utf8')); } catch { return { ok: false, skipped: true }; }
  if (!Array.isArray(decl.stages)) return { ok: false, skipped: true };
  const shape = {
    kind: 'list',
    item: '文字块',
    fields: [
      { key: 'title', label: '文字块', type: 'line' },
      { key: 'body', label: '内容', type: 'text' },
    ],
  };
  const usedNames = new Set();
  const remap = new Map();
  const done = [];
  const readRel = (rel) => {
    const r = String(rel || '').replace(/\\/g, '/');
    if (!r) return '';
    try { return moduleSectionBody(readFileSync(join(root, ...r.split('/')), 'utf8')); } catch { return ''; }
  };
  const pickName = (n) => {
    const title = safeModuleName(n.title);
    /* 「人物·单人」是旧模板名，不是人名 ⇒ 用 key */
    const base = (!title || title === '人物·单人') ? (safeModuleName(n.key) || '角色') : title;
    let name = base;
    for (let i = 2; usedNames.has(name.toLowerCase()); i++) name = base + '-' + i;
    usedNames.add(name.toLowerCase());
    return name;
  };
  const walk = (list) => {
    for (const n of list || []) {
      if (!n) continue;
      if (String(n.template || '') !== 'character-one') { walk(n.children); continue; }
      const kids = Array.isArray(n.children) ? n.children : [];
      const attrs = kids
        .filter((c) => c && LEGACY_PERSON_ATTRS.includes(String(c.template || '')))
        .sort((a, b) => LEGACY_PERSON_ATTRS.indexOf(String(a.template)) - LEGACY_PERSON_ATTRS.indexOf(String(b.template)));
      const extraKeep = [];
      const sections = [];
      const addSec = (title, body) => {
        const b = String(body || '').trim();
        if (b) sections.push({ title: String(title || '').trim() || '文字块', body: b });
      };
      /* 人物自己的 md（一句话小传）→ 第一个文字块 */
      for (const m of [].concat(n.md || [])) addSec('小传', readRel(m));
      for (const a of attrs) {
        remap.set(String(a.key), String(n.key));
        let body = [].concat(a.md || []).map(readRel).filter(Boolean).join('\n\n');
        for (const c of a.children || []) {
          if (!c) continue;
          remap.set(String(c.key), String(n.key));
          const tpl = String(c.template || '');
          if (tpl.startsWith('costume-')) {
            const b = [].concat(c.md || []).map(readRel).filter(Boolean).join('\n\n');
            if (b) body += (body ? '\n\n' : '') + '**' + (String(c.title || tpl).trim()) + '**\n' + b;
          } else if (!LEGACY_PERSON_ATTRS.includes(tpl)) {
            /* 属性节点下面如果还挂了别的东西（媒体等），提到模块下面，别丢 */
            extraKeep.push(c);
          }
        }
        addSec(a.title, body);
      }
      if (!sections.length) sections.push({ title: '身份', body: '' });
      const name = pickName(n);
      const rel = '工艺/角色/' + name + '/角色.md';
      const target = join(root, ...rel.split('/'));
      try {
        if (existsSync(target)) backup(root, target);
        mkdirSync(dirname(target), { recursive: true });
        const heading = '# ' + (String(n.title || '').trim() || String(n.key || '') || name);
        const body = heading + '\n\n' + sections.map((s) => '## ' + s.title + '\n\n' + (s.body ? s.body + '\n' : '')).join('\n');
        writeFileSync(target, body.replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') + '\n', 'utf8');
      } catch (e) {
        trace('[角色模块] 写文件失败 ' + root + ' ' + rel + '：' + String((e && e.message) || e));
        continue;
      }
      n.template = 'character-module';
      n.md = [rel];
      n.shape = JSON.parse(JSON.stringify(shape));
      delete n.kind;
      n.children = kids.filter((c) => c && !attrs.includes(c)).concat(extraKeep);
      done.push({ key: String(n.key), title: String(n.title || ''), rel });
      walk(n.children);
    }
  };
  walk(decl.stages);
  if (!done.length) return { ok: true, changed: false };
  /* 依赖改指：原来读「身份/外貌/服装」的，改成读这个人（模块） */
  const remapDeps = (list) => {
    for (const n of list || []) {
      if (Array.isArray(n.dependsOn)) {
        const next = [];
        for (const k of n.dependsOn) {
          const mapped = remap.get(String(k)) || String(k);
          if (!next.includes(mapped)) next.push(mapped);
        }
        n.dependsOn = next;
      }
      remapDeps(n.children);
    }
  };
  remapDeps(decl.stages);
  const bak = backup(root, abs);
  renumber(decl.stages);
  writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
  logChange(root, {
    op: 'migrate', key: '', title: '', by: 'migrate',
    why: '旧人物结构收成角色模块（用户 2026-12-08：过时的机制和代码全去掉）',
    detail: done.map((d) => d.key + ' → ' + d.rel).join(' ; '),
  });
  return { ok: true, changed: true, people: done, backup: bak };
}

/**
 * 角色模块的固定成员补齐（2026-12-09 用户：「一个人物的所有信息都包括在人物模块内，
 * 且应该是一体的…比如参考图模块或者音频模块」）。
 *
 * 每个 `character-module` 下面固定要有一个图片节点和一个音频节点；缺的补上（内部铺，
 * 不走用户白名单）。幂等：已有就不动。老片里没有媒体的模块靠这一步补全。
 */
function ensureModuleMedia(root) {
  const abs = join(root, DECL);
  let decl;
  try { decl = JSON.parse(readFileSync(abs, 'utf8')); } catch { return { ok: false, skipped: true }; }
  if (!Array.isArray(decl.stages)) return { ok: false, skipped: true };
  const tpls = readTemplates();
  let made = 0;
  const walk = (list) => {
    for (const n of list || []) {
      if (!n) continue;
      if (String(n.template || '') === 'character-module') {
        const kids = Array.isArray(n.children) ? n.children : [];
        const hasImage = kids.some((c) => String(c && c.template) === 'media-image');
        const hasAudio = kids.some((c) => String(c && c.template) === 'media-audio');
        const name = String(n.title || n.key || '').trim();
        for (const [want, tpl, title] of [
          [hasImage, 'media-image', name ? name + '·参考图' : '参考图'],
          [hasAudio, 'media-audio', name ? name + ' 音色' : '音色'],
        ]) {
          if (want) continue;
          try {
            structureOp(root, {
              type: 'add', at: String(n.key || ''), template: tpl, title, internal: true,
              by: 'migrate', why: '角色模块的固定成员（图片/音色）',
            });
            made += 1;
          } catch (e) {
            trace('[角色模块] 补固定成员失败 ' + root + ' ' + String(n.key || '') + '：' + String((e && e.message) || e));
          }
        }
        walk(n.children);
        continue;
      }
      walk(n.children);
    }
  };
  walk(decl.stages);
  return { ok: true, made };
}

/**
 * 迁移入口（也导出给维护脚本/自动化验证调用）。
 * @param root 片子目录
 * @param opts `{force:true}` 忽略已迁移标记重跑
 */
export function migrateStructure(root, opts) {
  return migrateProjectStructure(String(root || ''), opts || {});
}

/**
 * 顶层能建哪些模板（R57）。
 *
 * 和「某个节点的下位白名单」分开：顶层没有父模板，只能按**角色法定**算，
 * 再排掉"有主节点"的身份模板 —— 身份/性格/外貌/服装/单个角色/单品
 * 悬空在项目顶层没有意义（画布也不支持跨层移动，建了也挪不回去）。
 */
function rootCanAddTemplates(templates) {
  const list = Array.isArray(templates) ? templates : [];
  return list
    .filter((t) => checkPlacement(roleOfTemplate(t), 'root').ok)
    /* 容器专属（2026-12-07）：单个角色/单个场景/单个道具/单套画风 只在各自容器里建 */
    .filter((t) => !containerOnlyParentOf(String(t && t.id)))
    .filter((t) => {
      const info = identityOfTemplate({ id: String(t && t.id) });
      return !(info && Array.isArray(info.masters) && info.masters.length);
    })
    .map((t) => String(t.id));
}

/**
 * 一次 add 的落盘校验（角色 → 依赖 → 身份 → 下位白名单），只读、不改文件。
 *
 * 为什么抽出来（R57）：画布 ＋、骨架包、agent 提案原来各写一遍（提案那边还
 * 漏了身份层）。三处必须同一套判据，否则就会出现"菜单点不到、提案能过、
 * 落盘又被拒"的三种口径。
 *
 * @returns {ok:true, tpl, tplRole, loc} 或 {ok:false, error}
 */
function placementIssue(stages, templates, tplId, at, selfTitle, opts) {
  const list = Array.isArray(templates) ? templates : [];
  const internal = !!(opts && opts.internal);
  const id = String(tplId || 'blank');
  const tpl = list.find((t) => String(t.id) === id) || null;
  if (!tpl && id !== 'blank') {
    return { ok: false, error: '没有这个模板：' + id + '。先用 filmflow_templates 看可用的 id。' };
  }
  const atKey = String(at || '');
  const loc = atKey ? locateNodeLoose(stages, atKey) : null;
  if (atKey && !loc) return { ok: false, error: '没有这个父节点：' + atKey };

  /*
   * 一部片只能有一份的板块（2026-12-08 用户：「不应该允许重复建立某个模块」）。
   * 判据按**模板 id 全项目**数：两个「道具」/两个「分镜脚本」在画布上就是两个同名大板块。
   * 主体节点（角色模块/单个场景/单个道具/单套画风）不在这个集合里，想建多少建多少。
   */
  if (isUniqueTemplate(id)) {
    let exists = false;
    const walkU = (list0) => {
      for (const n of list0 || []) {
        if (exists) return;
        if (String((n && n.template) || '') === id) { exists = true; return; }
        walkU(n && n.children);
      }
    };
    walkU(stages);
    if (exists) {
      return {
        ok: false,
        error: '项目里已经有「' + String((tpl && tpl.title) || id) + '」了：这类板块一部片只能有一个。要加内容请加在它下面。',
      };
    }
  }

  /*
   * 容器专属（2026-12-07 用户）：「这种具体代表元素主体的节点，必须或者说只能
   * 建立在容器节点下面」。菜单里已经不出现，这里给一句能照着做的报错。
   */
  const mustUnder = containerOnlyParentOf(id);
  if (mustUnder) {
    const parentTplId = loc ? String((loc.node && loc.node.template) || templateIdOf(loc.node, list) || '') : '';
    if (!loc || parentTplId !== mustUnder) {
      const pTpl = list.find((t) => String(t.id) === mustUnder);
      const pName = String((pTpl && pTpl.title) || mustUnder);
      const now = loc
        ? '现在挂在「' + String((loc.node && loc.node.title) || '') + '」下面'
        : '现在建在项目顶层';
      return {
        ok: false,
        error: '「' + String((tpl && tpl.title) || id) + '」只能建在「' + pName + '」下面（' + now + '）',
      };
    }
  }

  const tplRole = roleOfTemplate(tpl);
  const entries = roleEntriesOf(stages);
  const parentRole = loc ? (entries.find((e) => e.node === loc.node)?.role || roleOfNode(loc.node)) : 'root';

  /* ① 角色矩阵（R47） */
  const p = checkPlacement(tplRole, parentRole);
  if (!p.ok) {
    const where = p.allowed.filter((r) => r !== 'root').map(roleLabel).join(' / ');
    return {
      ok: false,
      error: p.error + '。' + roleLabel(tplRole) + '只能放在：项目顶层' + (where ? ' / ' + where : ''),
    };
  }

  /* ② 父节点必须能当依赖（R53） */
  const depRule = DEP_RULES[tplRole];
  if (depRule && loc && !depRule.roles.includes(normalizeRole(parentRole))) {
    return {
      ok: false,
      error: roleLabel(tplRole) + '不能建在「' + String(loc.node?.title || parentRole) + '」下面：'
        + '它必须依赖' + depRule.label + '，这个父节点当不了它的依赖。'
        + '换到' + depRule.label + '节点下面，或者建在项目顶层。',
    };
  }

  /* ③ 主从层（R52 / R54 / R56） */
  const selfId = identityOfTemplate(tpl) || identityOfTitle(selfTitle || (tpl && tpl.title));
  const parentId = loc
    ? (identityOfTemplate({ id: loc.node && loc.node.template })
      || identityOfTitle(loc.node && loc.node.title))
    : null;
  const ip = checkIdentityPlacement(selfId, parentId, !!loc, loc ? String(loc.node?.title || '') : '');
  /*
   * 例外（2026-11-05 D39）：子模板 `usableUnder` 显式点名了这个父模板 → 跳过身份层。
   * 否则「图片节点」这类**没有身份**的节点永远挂不到「单个角色」下面。
   */
  const declaredUnderTpl = Array.isArray(tpl?.usableUnder) ? tpl.usableUnder.map(String) : [];
  const parentTplId = loc ? String(loc.node?.template || '') : '';
  if (!(parentTplId && declaredUnderTpl.includes(parentTplId))) {
    if (!ip.ok) return { ok: false, error: ip.error + (ip.hint ? '。' + ip.hint : '') };
  }

  /* ④ 下位白名单（R57）：父模板声明了"只收谁"，菜单和落盘读同一份。
   * internal = 建模块时内部铺固定成员（图片/音色），不走用户的白名单。 */
  if (!internal && loc && String(loc.node?.['template'] || '') === 'character-module') {
    return {
      ok: false,
      error: '角色模块里只能加文字块（用节点上的「＋块」）；图片/音色是固定成员，不能单独建。',
    };
  }
  const allowed = loc
    ? canAddUnder(loc.node, list, { roleIndex: roleIndexOfTemplates() })
    : rootCanAddTemplates(list);
  if (!internal && !allowed.includes(id)) {
    const nameOf = (k) => {
      const t = list.find((x) => String(x.id) === String(k));
      return String((t && t.title) || k);
    };
    /* 顶层最常见的一种：把"归属某个节点的描述节点"悬空建（身份/性格/外貌/服装/单品） */
    const selfInfo = identityOfTemplate({ id });
    if (!loc && selfInfo && Array.isArray(selfInfo.masters) && selfInfo.masters.length) {
      return {
        ok: false,
        error: '「' + nameOf(id) + '」不能悬空在项目顶层：它是「' + (selfInfo.label || '') 
          + '」下面的描述节点，要挂在对应的主节点下。',
      };
    }
    const kids = allowed.map(nameOf).filter(Boolean).join(' / ');
    const where = loc ? '「' + String(loc.node?.title || parentRole) + '」' : '项目顶层';
    return {
      ok: false,
      error: where + '下面只能建：' + (kids || '（没有可建的下位）')
        + '，不能建「' + nameOf(id) + '」',
    };
  }

  return { ok: true, tpl, tplRole, loc };
}

/**
 * 校验 agent 的 struct.add 提案（只读，不改文件）。
 *
 * 为什么在**提案时**就校验：让 agent 当场拿到"音频模型不能挂在视频提示词下"，
 * 而不是等用户点了确认才失败 —— 那时候用户已经以为改成了。
 */
function validateAddProposal(root, op) {
  let decl;
  try {
    decl = JSON.parse(readFileSync(join(root, DECL), 'utf8'));
  } catch {
    return; // 声明读不了：让真正执行时去报那个错，这里不重复
  }
  if (!Array.isArray(decl.stages)) return;

  const tplId = String(op.template || 'blank');
  const at = String(op.at || '');
  /* 角色 / 依赖 / 身份 / 下位白名单：与 structureOp 共用同一套判据（R57） */
  const ph = placementIssue(decl.stages, readTemplates(), tplId, at, op.title);
  if (!ph.ok) throw new Error(ph.error);
  const role = ph.tplRole;
  const loc = ph.loc;
  const entries = roleEntriesOf(decl.stages);

  /*
   * ★ 节点顺序（2026-11-10 用户报「测试5 agent 跳步骤，画布上啥都不放就直接建分镜脚本」）。
   *
   * 角色表管的是**谁能挂在谁下面**，不管"先做哪一步"——而 `story/board` 分组 2026-10-29
   * 就被撤了，所以分镜挂顶层一直是"合法"的。结果空画布项目里第一件能是分镜脚本，
   * 建完只剩一张空表头。
   * ⇒ 只堵落地那一次：**空项目里第一个节点不能是往下拆出来的东西**。
   *   广告/纪录片/MV 这些骨架的第一件是品牌简报/主题与论点/歌曲结构，不受影响。
   */
  const DOWNSTREAM_FIRST = /^(storyboard|prompt-video|prompt-audio|gen-video|gen-image|gen-audio)$/;
  if (!entries.length && DOWNSTREAM_FIRST.test(tplId)) {
    throw new Error(
      '空画布第一件不能是「' + tplId + '」—— 它是从上一步拆下来的，拆之前得先有东西可拆。'
      + '\n先建剧本（人物 / 世界观会跟着自动挂在它下面），再建场景 / 道具 / 画风，最后才是分镜脚本。'
      + '\n用户还没说要拍什么就先问，别建空节点占位。',
    );
  }

  const roleMap = new Map(entries.map((e) => [e.key, e.role]));
  const depKeys = Array.isArray(op.dependsOn) ? op.dependsOn.map(String).filter(Boolean) : [];
  const depRoles = depKeys.map((k) => roleMap.get(k)).filter(Boolean);
  const chk = checkDeps(role, depRoles);
  if (!chk.ok) {
    /* 视频/图片生成节点允许没有任何依赖（2026-11-02）。 */
    if (!depKeys.length && OPTIONAL_DEP_ROLES.has(normalizeRole(role))) return;
    if (!depKeys.length) {
      const cand = autoWireDep(decl.stages, role, { preferredKey: loc ? String(loc.node.key || '') : '' });
      if (!cand) throw new Error(chk.error + '。先在项目里建一个' + chk.label + '节点，再把生成节点挂上去。');
      return; // 执行时会自动接上
    }
    throw new Error(
      chk.error + '（提案里的依赖：' + depKeys.join('、') + '）。'
      + '把 dependsOn 改成' + chk.label + '节点的 key。',
    );
  }
}

/**
 * 把一套骨架包铺到一部新片上（在标准五个节点之后追加节点）。
 *
 * @param root 片子根
 * @param packId 包 id
 * @returns {{pack:string, added:string[], skipped:string[]}}
 */
function applyPack(root, packId) {
  const pack = readPacks().find((x) => String(x.id) === String(packId));
  if (!pack) throw new Error('没有这个骨架包：' + packId);
  // 新版骨架包：整棵树（替换骨架）；老版：顶层追加，保留兼容
  if (Array.isArray(pack.tree)) return applyPackTree(root, pack);
  const added = [];
  const skipped = [];
  for (const item of pack.add || []) {
    // 包里的 atNo 是**显示编号**（"1"/"5"）—— 落盘时解析成那一步真实的 key
    const p = buildProject(root);
    if (!p.ok) throw new Error(p.error || '项目读不了');
    const stage = (p.stages || []).find((s) => String(s.no) === String(item.atNo));
    if (!stage) { skipped.push(String(item.atNo) + '→' + String(item.template) + '（没有第 ' + item.atNo + ' 步）'); continue; }
    /*
     * 同名就跳过 —— 新建片子的底模板里**已经**有「事实层 / 认知层 / 角色」这些节点，
     * 骨架包再铺一遍就会撞出两个同名节点（实测踩到：① 下面出现 事实层 ×2）。
     * 判据用标题（模板 id 没有写进节点，标题才是用户看得见的那个"同一个"）。
     */
    const tpl = readTemplates().find((t) => String(t.id) === String(item.template));
    const wantTitle = String((tpl && tpl.title) || '').trim();
    const exists = (stage.children || []).some((c) => String(c.title || '').trim() === wantTitle);
    if (wantTitle && exists) { skipped.push(wantTitle + '（已经有了）'); continue; }
    try {
      const r = structureOp(root, { type: 'add', at: stage.key, template: item.template });
      added.push(String(item.template) + '→' + String(r.key));
    } catch (e) {
      skipped.push(String(item.template) + '（' + String((e && e.message) || e) + '）');
    }
  }
  return { pack: String(pack.id), added, skipped };
}

/**
 * 按骨架包的 `tree` 铺一整棵初始树（**替换**默认骨架，从空白开始）。
 *
 * 为什么要这层：广告/纪录片这类片子树里没有事实层、没有人物，
 * 在"标准五个节点"上追加是做不出来的。
 *
 * 每个 tree 节点：`{t:模板id, title?, group?, deps?:[标题], children?:[]}`
 *   · 先按顺序建节点（structureOp add：自带备份/编号/落盘）
 *   · 再按**标题**把 deps 解析成 key，写回 dependsOn
 *     （元素 → 提示词就是靠这一步连起来的）
 */
function applyPackTree(root, pack) {
  const abs = join(root, DECL);
  const decl = JSON.parse(readFileSync(abs, 'utf8'));
  decl.stages = [];
  writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
  /*
   * 2026-11-20（用户：「与工艺平行的那些空文件夹还有什么意义？文件管理是否不太规范」）：
   * 以前这里一上来把 设定/剧本/音频提示词/视频提示词/采访/工艺/tools 全建出来 ——
   * 22 部片里 21 部都挂着同一批空目录。现在**一个都不预建**：
   * 谁真写文件，写入路径自己会 mkdir（那套已经有的）。
   */

  const added = [];
  const skipped = [];
  const keyOf = new Map();
  const byTitle = new Map();

  const addAll = (items, parentKey) => {
    for (const it of items || []) {
      const tplId = String((it && it.t) || '');
      if (!tplId) continue;
      try {
        const r = structureOp(root, {
          type: 'add',
          at: parentKey || '',
          template: tplId,
          title: it.title,
          group: it.group,
          by: 'pack',
        });
        keyOf.set(it, r.key);
        if (r.title && !byTitle.has(String(r.title))) byTitle.set(String(r.title), r.key);
        added.push(String(r.key));
        if (it.children) addAll(it.children, r.key);
      } catch (e) {
        skipped.push(tplId + '（' + String((e && e.message) || e) + '）');
      }
    }
  };
  addAll(pack.tree, '');

  let next;
  try { next = JSON.parse(readFileSync(abs, 'utf8')); } catch { next = decl; }
  const all = [];
  const walk = (list) => { for (const n of list || []) { all.push(n); walk(n.children); } };
  walk(next.stages);
  const byKey = new Map(all.map((n) => [String(n.key), n]));

  const applyDeps = (items) => {
    for (const it of items || []) {
      const key = keyOf.get(it);
      const node = key ? byKey.get(String(key)) : null;
      if (node && Array.isArray(it.deps) && it.deps.length) {
        const ks = it.deps.map((t) => byTitle.get(String(t))).filter(Boolean);
        const uniq = [...new Set(ks.map(String))].filter((k) => k !== String(key));
        if (uniq.length) node.dependsOn = uniq;
      }
      applyDeps(it.children);
    }
  };
  applyDeps(pack.tree);

  renumber(next.stages);
  writeFileSync(abs, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return { pack: String(pack.id), added, skipped };
}

/** 一次请求最多读多少请求体（诊断用，防止无界缓冲）。 */
/*
 * 普通 POST 的请求体上限。原来是 64KB —— 长提示词/整表编辑很容易顶到，
 * 而且超限会被静默截断（前端报「Unterminated string in JSON」）。现在 2MB，超限直接报错。
 */
const MAX_BODY = 2 * 1024 * 1024;
/*
 * 参考图上传专用上限（2026-11-04）：base64 会把体积撑大 1/3，
 * 64KB 的老上限会把上传体**静默截断**，前端报「Unterminated string in JSON at position …」。
 * 单图 12MB（服务端还会再拦一道）→ base64 ≈ 16MB，再留余量。
 */
const MAX_UPLOAD_BODY = 24 * 1024 * 1024;

/**
 * 诊断日志。best-effort：追踪绝不能成为插件加载失败的原因
 * （照抄 dsh-ui-session-files 的做法 —— 宿主启动失败否则是静默的）。
 *
 * ⚠️ **测试会污染真实日志** —— 这是个真问题，坑过我两次：
 *    `selftest.mjs` / `verify-*.mjs` 都会调 `apply()`，于是往同一个日志里写
 *    "已注册路由 X"、"apply() 进入"，跟真实进程的记录混在一起。
 *    我因此两次误判"进程换版了"（其实那是测试写的）。
 *
 * 所以：**环境变量 `DSH_FILMFLOW_TRACE` 可以接管或关闭它**。
 *   · 设成一个路径 → 写到那儿
 *   · 设成空字符串 → 完全静默
 * 测试里设空字符串，真实日志就干净了。
 */
let TRACE_BUF = [];
let TRACE_TIMER = null;
function flushTrace() {
  if (TRACE_TIMER) { clearTimeout(TRACE_TIMER); TRACE_TIMER = null; }
  if (!TRACE_BUF.length) return;
  const buf = TRACE_BUF.join('\n') + '\n';
  TRACE_BUF = [];
  try { appendFileSync(TRACE, buf, 'utf8'); } catch { /* 追踪是尽力而为 */ }
}

/** 日志轮转：超过 20MB 就换一份（老的那份留 TRACE.1，只保一代） */
function rotateTrace() {
  try {
    if (!TRACE || !existsSync(TRACE)) return;
    if (statSync(TRACE).size < 20 * 1024 * 1024) return;
    try { rmSync(TRACE + '.1', { force: true }); } catch { /* 删不掉就算了 */ }
    renameSync(TRACE, TRACE + '.1');
  } catch { /* 轮转失败照写 */ }
}

function trace(msg) {
  if (!TRACE) return; // 显式关闭
  TRACE_BUF.push(new Date().toISOString() + '  ' + msg);
  if (TRACE_BUF.length >= 200) { flushTrace(); return; }
  if (!TRACE_TIMER) {
    TRACE_TIMER = setTimeout(flushTrace, 400);
    if (TRACE_TIMER && typeof TRACE_TIMER.unref === 'function') TRACE_TIMER.unref();
  }
}
process.on('exit', () => { try { flushTrace(); } catch { /* 退出时尽力 */ } });

/* ------------------------------------------------------------------ *
 * glob：只支持 `*`，够用了，不为它引依赖
 * ------------------------------------------------------------------ */

/** 转义正则元字符。 */
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把一个 `*` 通配的文件名片段编成正则。
 * @param pattern 文件名部分，可含 `*`
 */
function nameMatcher(pattern) {
  const source = pattern.split('*').map(escapeRe).join('.*');
  const re = new RegExp('^' + source + '$');
  return (name) => re.test(name);
}

/**
 * 把 `目录/文件名通配` 形式的 glob 解析成实际文件列表。
 * @param root 项目根绝对路径
 * @param glob 相对 glob，如 `音频提示词/audio-*.txt`
 * @returns `{ count, files }`；目录不存在或读不了时是 `{count:0, files:[]}`
 */
function resolveGlob(root, glob) {
  const norm = String(glob).replace(/\\/g, '/');
  const cut = norm.lastIndexOf('/');
  const dirPart = cut >= 0 ? norm.slice(0, cut) : '';
  const filePart = cut >= 0 ? norm.slice(cut + 1) : norm;

  const dir = dirPart ? join(root, ...dirPart.split('/')) : root;
  if (!existsSync(dir)) return { count: 0, files: [], all: [], dir };

  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return { count: 0, files: [], all: [], dir, error: String((e && e.message) || e) };
  }

  const test = nameMatcher(filePart);
  const files = entries
    .filter((e) => e.isFile() && test(e.name))
    .map((e) => e.name)
    .sort();

  // `files` 只给前几个做预览；`all` 是全部（内容树要按文件逐个建节点，需要全部）。
  return { count: files.length, files: files.slice(0, 8), all: files.slice(0, 3000), dir };
}

/* ------------------------------------------------------------------ *
 * 内容树：markdown 标题层级 = 树，正文 = 内容
 *
 * 用户 2026-10-14 定的模型（B）：**画布就是文档本身**，最下游的节点就是内容，
 * 不是"指向某个文件"。所以内容得从 markdown 里解析成节点。
 *
 * 约定（一个文件一份真源）：
 *   # 文件标题        ← 对应"声明了它的那个节点"，不参与建树
 *   ## 节点标题       ← 建一个内容节点
 *   > 作用：一句话     ← 可选，标题下开头的 blockquote 就是这个节点的「作用」
 *   其余正文          ← 这个节点的「内容」
 *   ### 更深的标题     ← 继续往下建
 *
 * 一个文件里连一个 ## 都没有 → 整个正文就是"声明它的那个节点"的内容。
 * ------------------------------------------------------------------ */

/**
 * 单个内容节点送上画布的正文上限（字符）。
 *
 * ⚠️ 这个值直接关系**会不会丢数据**：客户端拿这段文字填编辑框，
 *    保存时原样写回。所以上限一旦卡住真实内容，用户一保存就把后半段截没了。
 *    原来设 4000，对剧本那种长正文不够 —— 提到 20 万，实际等于不截断。
 *    画布上只显示一行摘要，全文在编辑框里（可滚动），所以大一点不影响观感。
 */
const MAX_TEXT = 200000;

/** 按上限裁一段文本，裁了就明说（正常内容永远裁不到）。 */
/**
 * Word（.docx）取正文 —— docx 就是个 zip，正文在 word/document.xml 里。
 * 2026-11-02 加：参考资料里的 Word 原稿要能被 agent 读，不能把二进制当文本。
 * @param abs 绝对路径
 * @returns 纯文本（段落之间换行）
 */
function docxToText(abs) {
  const buf = readFileSync(abs);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 70000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 .docx（找不到 zip 中央目录）');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  let xml = '';
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (name !== 'word/document.xml') continue;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const rawZip = buf.subarray(start, start + compSize);
    xml = (method === 0 ? rawZip : inflateRawSync(rawZip)).toString('utf8');
    break;
  }
  if (!xml) throw new Error('这个 .docx 里没有 word/document.xml（可能不是 Word 文档）');
  return xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>|<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cap(text) {
  const t = String(text == null ? '' : text);
  return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) + '\n…（超长已截断）' : t;
}

/**
 * 把 markdown 按标题切成树。代码围栏里的 `#` 不算标题。
 * @param text 文件正文
 * @returns 一棵标题树（虚拟根 level=0，它的 children 是顶层标题）
 */
function parseHeadings(text) {
  const lines = String(text).split(/\r?\n/);
  const root = { level: 0, title: '', lines: [], children: [], line: 0 };
  const stack = [root];
  let fence = false;
  /*
   * ★ 容错：一个文件里出现**多个一级标题**时，第二个起按二级读。
   *
   * 用户 2026-10-22《测试2/剧本/剧本.md》：
   *     # 写剧本
   *     # 校准            ← 第二个一级标题
   *     ## 场次一 · 校验室
   * 严格解析时 `# 校准` 会变成第一个标题的**兄弟**，于是这个节点自己只剩一句"校准"，
   * 而 `## 场次一` 也不再是它的条目 —— 画布上就是"2 写剧本 / 校准"这种怪东西。
   * ⇒ 只改**读法**，文件本身一个字不动。
   */
  let sawH1 = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (/^\s*(```|~~~)/.test(raw)) fence = !fence;
    const m = fence ? null : raw.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (m) {
      let level = m[1].length;
      if (level === 1) {
        if (sawH1) level = 2;
        else sawH1 = true;
      }
      while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
      const node = { level, title: m[2], lines: [], children: [], line: i + 1 };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    } else {
      stack[stack.length - 1].lines.push(raw);
    }
  }
  return root;
}

/**
 * 从一段正文里分出「作用」与「内容」。
 * 作用 = 正文开头紧跟标题的那个 blockquote（写成 `> 作用：…` 或 `> 说明：…` 都认）。
 * @param lines 该标题下的原始行
 * @returns `{ role, text }`
 */
function splitRole(lines) {
  const body = lines.join('\n').replace(/^\s*\n/, '').trim();
  const m = body.match(/^>\s*(?:作用|说明)\s*[：:]\s*([\s\S]*?)(?:\n\s*\n|$)/);
  if (!m) return { role: '', text: body };
  const role = m[1].replace(/\n\s*>\s?/g, ' ').trim();
  return { role, text: body.slice(m[0].length).trim() };
}

/**
 * 标题树 → 内容节点数组。
 *
 * **`#` 那一层不建树** —— 它是文件标题，对应"声明了这个文件的那个节点"。
 * 所以先把 `#` 的子节点提上来，再往下建。（文件名 `人物.md` 里的 `# 人物`
 * 不该在画布上多出一层"人物"。）
 *
 * @param parent 标题树里的一个节点
 * @param path 前缀，用来生成稳定 id
 * @param src 源文件的相对路径（将来就地编辑要靠它定位）
 */
function toContentNodes(parent, path, src) {
  const list = [];
  for (const c of parent.children) {
    if (c.level === 1) list.push(...c.children);
    else list.push(c);
  }

  return list.map((c, i) => {
    const id = path + '/' + i;
    const { role, text } = splitRole(c.lines);
    return {
      id,
      kind: 'content',
      via: 'md',
      title: c.title,
      role,
      text: cap(text),
      line: c.line,
      src,
      children: toContentNodes(c, id, src),
    };
  });
}

/**
 * 收集一个节点声明的内容。
 *
 * 声明里两种写法：
 *   `md:    ["设定/人物.md"]`       → 解析它的标题树，挂成子树（一份文件一份真源）
 *   `files: ["音频提示词/*.txt"]`   → 一个文件 = 一个内容节点，节点正文就是文件内容
 *
 * @param root 项目根
 * @param node 项目声明里的一个节点
 * @param path 树路径，用来生成稳定 id
 */
/**
 * 读一个节点**自己的正文**，以及它下面的子节点。
 *
 * ⚠️ 2026-10-14 改对的一处关键模型错误：
 *   原来是"节点指着一个内容文件、另生一个子节点去装它"，于是 `1.3 事实层` 自己是空的、
 *   正文跑到了旁边一个红色子节点里。用户要的是 ——
 *   **每个节点自己就是正文的家，所有节点的正文都能在图上直接改。**
 *   所以现在：`md: [file]` 那份文件属于**本节点**；文件里的 `##` 子标题才是子节点。
 *
 * @returns `{ role, text, src, line, via, children }`
 */
/* ------------------------------------------------------------------ *
 * 形态解析 —— markdown ⇄ 结构化
 *
 * 用户 2026-10-14：「每个节点的目标任务都不同，UI 上全部都共用一种单个内容框
 * 肯定是不合适的，该一个框就一个框，该分表格的就分表格，该多栏的就多栏。」
 *
 * 契约见 plugins/dsh-filmflow/形态规范.md。一句话：
 *   **markdown 是存储格式，形态是它的一种视图。**
 *
 * ⚠️ 铁律：**解析不了就退回纯文本，绝不丢内容。**
 *     Agent 可能写出格式不对的东西，用户也可能手改文件 ——
 *     宁可让人看到一个原始文本框，也不能把内容解析没了。
 * ------------------------------------------------------------------ */

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 去掉首尾空行。 */
function trimBlank(lines) {
  const a = lines.slice();
  while (a.length && a[0].trim() === '') a.shift();
  while (a.length && a[a.length - 1].trim() === '') a.pop();
  return a;
}

/** 拆一行 markdown 表格：`| a | b |` → `['a','b']`。 */
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

/** 这一行是表格分隔行吗（`|---|---|`）。 */
function isTableSep(line) {
  return /^\s*\|?[\s:|-]*\|?\s*$/.test(line) && line.includes('-');
}

/* ---------------- list：一条一张卡 ---------------- */

/**
 * 把一个 `list` 条目的字段值拼回一段 markdown —— 子节点的 `text` 用它。
 * （卡片主要按字段渲染；这个 `text` 是"形态不认时退回纯文本"的兜底，按铁律不能丢内容）
 */
function renderListItemText(doc, item) {
  const fields = Array.isArray(doc?.fields) ? doc.fields : [];
  const L = [];
  for (const f of fields) {
    const v = String((item && item[f.key]) ?? '').trim();
    if (!v) continue;
    if (f.type === 'line') {
      L.push(f.quote ? '> ' + f.label + '：' + v : v);
    } else {
      L.push(v);
    }
    L.push('');
  }
  if (!L.length) {
    // 字段全空 ⇒ 退回整条对象的可读文本，绝不吐出空串
    for (const [k, v] of Object.entries(item || {})) {
      if (typeof v === 'string' && v.trim()) L.push(String(v).trim());
    }
  }
  return L.join('\n').trim();
}
function parseList(text, shape) {
  const tree = parseHeadings(String(text ?? ''));
  const fields = (Array.isArray(shape.fields) ? shape.fields : []).map((f) => ({
    key: String(f.key),
    label: String(f.label || f.key),
    type: f.type === 'line' ? 'line' : 'text',
    quote: !!f.quote,
    heading: !!f.heading,
  }));

  // parseHeadings 返回的是**嵌套树**：`## 唐老板` 挂在 `# 人物` 的 children 里
  const root = tree.children.find((c) => c.level === 1) || tree;
  const items = root.children || [];
  if (items.length === 0) return null; // 一条都没有 → 不是这个形态

  const out = [];
  for (const it of items) {
    const rec = { title: it.title || '' };
    const lines = it.lines.slice();

    for (const f of fields) {
      if (f.key === 'title') continue;
      if (f.quote) {
        const re = new RegExp('^\\s*>\\s*' + esc(f.label) + '\\s*[：:]');
        const i = lines.findIndex((l) => re.test(l));
        rec[f.key] = i >= 0 ? lines[i].replace(/^\s*>\s*[^：:]*[：:]\s*/, '').trim() : '';
        if (i >= 0) lines.splice(i, 1);
      } else if (f.heading) {
        const kid = (it.children || []).find((c) => c.title === f.label);
        rec[f.key] = kid ? trimBlank(kid.lines).join('\n') : '';
      } else if (f.type === 'line') {
        /*
         * 单行字段写成 `- 标签：值`（见 renderList）。
         * ⚠️ 这里必须**读回来** —— 否则往返时那一行会掉进正文里，
         * 是静默的数据错位，不是丢一行那么简单。
         */
        const re = new RegExp('^\\s*[-*·]\\s*' + esc(f.label) + '\\s*[：:]');
        const i = lines.findIndex((l) => re.test(l));
        rec[f.key] = i >= 0 ? lines[i].replace(re, '').trim() : '';
        if (i >= 0) lines.splice(i, 1);
      } else {
        rec[f.key] = '';
      }
    }

    // 剩下的正文归给第一个既不是 quote 也不是 heading 的字段
    const bodyF = fields.find((f) => f.key !== 'title' && !f.quote && !f.heading);
    if (bodyF) rec[bodyF.key] = trimBlank(lines).join('\n');

    out.push(rec);
  }

  return { kind: 'list', itemLabel: String(shape.item || '条目'), fields, items: out };
}

function renderList(data) {
  const lines = [];
  for (const it of data.items || []) {
    lines.push('## ' + (String(it.title || '').trim() || '(未命名)'), '');
    for (const f of data.fields || []) {
      if (f.key === 'title' || f.heading) continue;
      const v = String(it[f.key] ?? '').trim();
      if (!v) continue;
      if (f.quote) lines.push('> ' + f.label + '：' + v, '');
      else if (f.type === 'line') lines.push('- ' + f.label + '：' + v, '');
      else lines.push(...v.split('\n'), '');
    }
    for (const f of data.fields || []) {
      if (!f.heading) continue;
      const v = String(it[f.key] ?? '').trim();
      lines.push('### ' + f.label, '');
      if (v) lines.push(...v.split('\n'));
      lines.push('');
    }
  }
  return lines.join('\n');
}

/* ---------------- table：一行一条 ---------------- */

function parseTable(text, shape) {
  const cols = (Array.isArray(shape.columns) ? shape.columns : []).map((c) => ({
    key: String(c.key),
    label: String(c.label || c.key),
  }));
  if (cols.length === 0) return null;

  const raw = String(text ?? '').split(/\r?\n/);
  const groups = [];
  let path = []; // 标题栈 —— `## Chapter 1` / `### 场次` 都算分组
  let cur = null;
  let head = null;

  const fresh = () => ({ path: path.filter(Boolean), rows: [] });

  for (const line of raw) {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const lv = h[1].length;
      path = path.slice(0, lv - 1);
      path[lv - 1] = h[2].trim();
      cur = null;
      head = null;
      continue;
    }
    if (!/^\s*\|/.test(line)) continue;
    if (isTableSep(line)) continue;

    const cells = splitRow(line);
    if (!head) {
      head = cells;
      cur = fresh();
      groups.push(cur);
      continue;
    }
    if (!cur) {
      cur = fresh();
      groups.push(cur);
    }
    const rec = {};
    cols.forEach((c, idx) => {
      let at = cells.length === cols.length ? idx : head.indexOf(c.label);
      if (at < 0) at = idx;
      const v = cells[at];
      rec[c.key] = v === undefined ? '' : v;
    });
    cur.rows.push(rec);
  }

  const real = groups.filter((g) => g.rows.length > 0);
  if (real.length === 0) return null; // 没解析出表格 → 不是这个形态

  return { kind: 'table', columns: cols, groups: real };
}

/**
 * 风格 / 内容分家（2026-11-12 用户）。
 *
 * 用户原话：「风格是风格，画面内容是画面内容，是不相干的也不应该相干的…确认一下 agent
 * 写的画风一定只能是全局的风格不会涉及任何内容，内容也不要涉及任何画风，这样从根本上
 * 阻止 agent 分不清画风和内容。」
 *
 * 现场：画风正文写着「深蓝紫**夜色**」，agent 拿它跟「第一场是白天」对照，得出"画风与剧本
 * 冲突"的结论 —— 它把风格词当成了剧情信息。**风格里根本不该出现时间/地点/天气/光源**，
 * 那些是画面内容；同理，画面内容里不该出现画风术语。
 *
 * 所以这里给两组词表，写盘时硬校验（风格）与软提醒（内容）。
 */
const STYLE_CONTENT_WORDS = [
  /* 时间 */
  '夜景', '夜色', '夜晚', '深夜', '黑夜', '白天', '日景', '黄昏', '清晨', '早晨',
  '午后', '傍晚', '黎明', '正午', '日落', '日出', '午间', '凌晨', '午夜',
  /* 地点 / 空间 */
  '室内', '室外', '房间', '大厅', '办公室', '街道', '巷子', '走廊',
  /* 天气 */
  '雨天', '雪天', '大雾', '阴天', '晴天', '下雨', '下雪',
  /* 具体光源 */
  '路灯', '霓虹灯', '台灯', '吊灯', '日光灯', '阳光', '月光', '烛光', '手电',
];
const CONTENT_STYLE_WORDS = [
  '赛璐璐', '平涂', '线稿', '描边', '厚涂', '水彩', '油画感', '胶片颗粒', '颗粒感',
  '浅景深', '景深', '色调', '饱和度', '冷暖调', '笔触', '画风', '插画风', '质感',
];

/** 一段「画风」文字里混进了哪些**内容**词 */
function styleContentWords(text) {
  const t = String(text || '');
  return STYLE_CONTENT_WORDS.filter((w) => t.includes(w));
}

/** 一段「画面内容」里混进了哪些**画风**术语 */
function contentStyleWords(text) {
  const t = String(text || '');
  return CONTENT_STYLE_WORDS.filter((w) => t.includes(w));
}

/**
 * 表格节点**直接写**之前的校验（2026-11-04）。
 *
 * 为什么要它：表格节点允许 agent 直写（用户：「每一处都要确认的话根本点不完」），
 * 但整份 markdown 是它自己拼的 —— 表头写歪一个词，31 行就整列错位、还看不出来。
 * 所以落盘前必须：① 能解析出表格；② 表头各列与 shape 一模一样；③ 有数据行；④ 镜号不重复。
 *
 * @returns `{ok, rows, error}`
 */
function checkTableWrite(shape, text, prevRows) {
  const cols = (Array.isArray(shape && shape.columns) ? shape.columns : []).map((c) => String(c.label || c.key || ''));
  const wantHead = '| ' + cols.join(' | ') + ' |';
  const parsed = parseTable(text, shape);
  if (!parsed) {
    return { ok: false, rows: 0, error: '正文里没有能识别的表格。第一行要写表头 `' + wantHead + '`，第二行写分隔线，再往下才是数据行。' };
  }
  const lines = String(text ?? '').split(/\r?\n/).filter((l) => /^\s*\|/.test(l) && !isTableSep(l));
  const headCells = splitRow(lines[0] || '').map((s) => String(s).trim());
  const norm = (s) => String(s).replace(/[·・／]/g, '/').replace(/[（）]/g, (m) => (m === '（' ? '(' : ')')).replace(/\s+/g, '');
  const want = cols.map(norm);
  const got = headCells.map(norm);
  if (got.length !== want.length || want.some((w, i) => got[i] !== w)) {
    return { ok: false, rows: 0, error: '表头不对。必须一字不差地是：`' + wantHead + '`（顺序也不许变）；你给的是：`| ' + headCells.join(' | ') + ' |`' };
  }
  const rows = parsed.groups.reduce((n, g) => n + (g.rows || []).length, 0);
  if (!rows) return { ok: false, rows: 0, error: '表格里没有数据行 —— 要清空表格请让用户在画布上删行，别用直写整份覆盖。' };
  /* 镜号（key=no 那一列）必须非空且不重复：重复了分组/生成全会错位 */
  const noCol = (shape.columns || []).find((c) => String(c.key) === 'no' || /镜号/.test(String(c.label || '')));
  if (noCol) {
    const seen = new Set();
    const dup = [];
    for (const g of parsed.groups) for (const r0 of g.rows || []) {
      const v = String(r0[String(noCol.key)] ?? '').trim();
      if (!v) { dup.push('（空镜号）'); continue; }
      if (seen.has(v)) dup.push(v);
      seen.add(v);
    }
    if (dup.length) return { ok: false, rows, error: '镜号有问题：' + (dup.slice(0, 6).join('、')) + (dup.length > 6 ? ' 等' : '') + ' 重复或为空 —— 每一行的镜号必须唯一。' };
  }
  const drop = prevRows > 0 && rows < prevRows * 0.5 ? '（原来 ' + prevRows + ' 行，现在只剩 ' + rows + ' 行 —— 确认这是有意的）' : '';
  return { ok: true, rows, note: drop };
}

function renderTable(data) {
  const cols = data.columns || [];
  const lines = [];
  for (const g of data.groups || []) {
    const p = (g.path || []).filter(Boolean);
    if (p.length) lines.push('## ' + p[p.length - 1], '');
    lines.push('| ' + cols.map((c) => c.label).join(' | ') + ' |');
    lines.push('|' + cols.map(() => '---').join('|') + '|');
    for (const r of g.rows || []) {
      lines.push(
        '| ' + cols.map((c) => String(r[c.key] ?? '').replace(/\|/g, '\\|')).join(' | ') + ' |',
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

/* ---------------- matrix：行 × 列 ---------------- */

function parseMatrix(text, shape) {
  const fields = (Array.isArray(shape.fields) ? shape.fields : []).map((f) => ({
    key: String(f.key),
    label: String(f.label || f.key),
  }));
  if (fields.length === 0) return null;

  // 嵌套树：`## 阶段` 挂在 `# 认知层` 下，`### 人物` 挂在 `## 阶段` 下
  const tree2 = parseHeadings(String(text ?? ''));
  const top = tree2.children.find((c) => c.level === 1) || tree2;
  const rows = (top.children || []).filter((c) => c.level >= 2);
  if (rows.length === 0) return null;

  const out = [];
  for (const r of rows) {
    const cols = (r.children || []).filter((c) => c.level >= 3);
    const cells = cols.map((c) => {
      const rec = { title: c.title || '' };
      for (const f of fields) {
        const re = new RegExp('^\\s*[-*·]?\\s*' + esc(f.label) + '\\s*[：:]');
        const hit = c.lines.find((l) => re.test(l));
        rec[f.key] = hit ? hit.replace(re, '').trim() : '';
      }
      return rec;
    });
    out.push({ title: r.title || '', cells });
  }

  return {
    kind: 'matrix',
    rowLabel: String(shape.row || '行'),
    colLabel: String(shape.col || '列'),
    fields,
    rows: out,
  };
}

function renderMatrix(data) {
  const lines = [];
  for (const r of data.rows || []) {
    lines.push('## ' + (String(r.title || '').trim() || '(未命名)'), '');
    for (const c of r.cells || []) {
      lines.push('### ' + (String(c.title || '').trim() || '(未命名)'), '');
      for (const f of data.fields || []) {
        lines.push('- ' + f.label + '：' + String(c[f.key] ?? '').trim());
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

/* ---------------- 总入口 ---------------- */

/** 按形态解析。**解析不了返回 null**，调用方据此退回纯文本。 */
function parseShape(text, shape) {
  const kind = shape && shape.kind ? String(shape.kind) : 'text';
  if (kind === 'text') return { kind: 'text', text: String(text ?? '') };
  try {
    if (kind === 'list') return parseList(text, shape);
    if (kind === 'table') return parseTable(text, shape);
    if (kind === 'matrix') return parseMatrix(text, shape);
    /*
     * 2026-10-28：`select` —— 模型选择节点用。
     * 内容就是一行「选中的值」；选项由声明里的 options 给（[字符串] 或 [{value,label}]）。
     * 值不在选项里 → 仍然返回 doc（好让选择器把值显示出来），但 valid=false、给 hint。
     */
    if (kind === 'select') {
      const opts = (Array.isArray(shape.options) ? shape.options : [])
        .map((o) => (o && typeof o === 'object'
          ? { value: String(o.value ?? o.label ?? ''), label: String(o.label ?? o.value ?? '') }
          : { value: String(o), label: String(o) }))
        .filter((o) => o.value);
      // 文件自带 # 标题 行（structureOp 建的），取第一条非标题行作为选中值
      const value = String(text ?? '').split(/\r?\n/).map((s) => s.trim()).filter((l) => l && !/^#{1,6}\s/.test(l))[0] || '';
      const ok = !value || opts.some((o) => o.value === value);
      return { kind: 'select', options: opts, value: ok ? value : value, valid: ok };
    }
  } catch {
    return null;
  }
  return null;
}

/** 结构化数据 → markdown。 */
function renderShape(data) {
  if (!data) return '';
  if (data.kind === 'text') return String(data.text ?? '');
  if (data.kind === 'list') return renderList(data);
  if (data.kind === 'table') return renderTable(data);
  if (data.kind === 'matrix') return renderMatrix(data);
  if (data.kind === 'select') return String(data.value ?? '');
  return '';
}

/**
 * 空内容的形态骨架。
 *
 * ⚠️ 这个函数是**必需的**，不是锦上添花：
 *   空白模板上每个节点的内容都是空的。如果不给空骨架，
 *   `doc` 就是 null → 客户端一律退回纯文本框 →
 *   **用户要求的「该分表格的就分表格、该多栏的就多栏」在空白模板上根本看不见**，
 *   得等 Agent 先写出合规内容才出现。那等于没做。
 *
 * 所以空内容也要给出该形态的空结构：列表有「＋ 加一条」，表格有表头，
 * 矩阵有「＋ 加一个阶段」。
 */
function emptyDoc(shape) {
  const kind = shape && shape.kind ? String(shape.kind) : 'text';
  const fields = (arr) =>
    (Array.isArray(arr) ? arr : []).map((f) => ({
      key: String(f.key),
      label: String(f.label || f.key),
      type: f.type === 'line' ? 'line' : 'text',
      quote: !!f.quote,
      heading: !!f.heading,
    }));
  const columns = (arr) =>
    (Array.isArray(arr) ? arr : []).map((c) => ({ key: String(c.key), label: String(c.label || c.key) }));

  if (kind === 'list') {
    return {
      kind: 'list',
      itemLabel: String(shape.item || '条目'),
      fields: fields(shape.fields),
      items: [],
    };
  }
  if (kind === 'table') {
    // 留一个空组，这样「＋ 加一行」在空表上也看得见
    return { kind: 'table', columns: columns(shape.columns), groups: [{ path: [], rows: [] }] };
  }
  if (kind === 'matrix') {
    return {
      kind: 'matrix',
      rowLabel: String(shape.row || '行'),
      colLabel: String(shape.col || '列'),
      fields: fields(shape.fields),
      rows: [],
    };
  }
  if (kind === 'select') {
    const opts = (Array.isArray(shape.options) ? shape.options : [])
      .map((o) => (o && typeof o === 'object'
        ? { value: String(o.value ?? o.label ?? ''), label: String(o.label ?? o.value ?? '') }
        : { value: String(o), label: String(o) }))
      .filter((o) => o.value);
    return { kind: 'select', options: opts, value: '', valid: true };
  }
  return null; // text 形态不需要骨架（客户端本来就用纯文本框）
}

/**
 * 把形态与解析结果挂到节点上。
 *
 * `doc` 有值 = 客户端按形态渲染（内容为空时也是一个**空的该形态结构**）；
 * `doc` 为 null = 这个节点就是纯文本，或者内容不符合声明的形态。
 * `shapeOk` 为 false 时卡片里要明说"这份内容不符合本节点的形态"。
 */
function attachShape(node, text) {
  const shape =
    node && node.shape && typeof node.shape === 'object' ? node.shape : { kind: 'text' };
  const src = String(text ?? '');
  const empty = src.trim() === '';
  let doc = empty ? emptyDoc(shape) : parseShape(src, shape);
  /*
   * ★ 表形态**不许退化成文本框**（2026-11-03 用户截图：创建一个分镜脚本节点，
   *   里面只有一个 a，画布上就是一个普通输入框 —— 表头和「+ 加一行」全没了）。
   *
   * 原因：`parseTable` 在文件里没有 markdown 表格时返回 null（这是对的，它不知道那是不是表），
   * 于是 doc 变成 text、客户端按纯文本渲染。可形态声明的是 table ⇒ 哪怕还没写表，
   * 也该显示 6 列表头和加行按钮。
   * ⇒ 表形态解析失败时改用**空表骨架**，并把非表格的原文挂在 `leftover` 上一起显示，
   *   不把用户已经写下的字吞掉。
   */
  let leftover = '';
  if (!doc && String(shape.kind || '') === 'table') {
  	doc = emptyDoc(shape);
  	leftover = src.trim().slice(0, 2000);
  }
  node.shape = shape;
  node.doc = doc;
  if (leftover) node.leftover = leftover;
  node.shapeOk = empty || !!doc;
  if (shape.kind !== 'text' && !empty && !doc) {
    node.hint = '这份内容不符合本节点的「' + shape.kind + '」形态，先按纯文本显示。';
  }
  return node;
}

function buildContent(root, node, path) {
  const children = [];
  let role = '';
  let text = '';
  let src = '';
  let line = 0;
  let via = '';

  // ---- md：这份文件就是**本节点的正文**；它的 `##` 子标题才是子节点 ----
  const mds = Array.isArray(node?.md) ? node.md : [];

  /*
   * `files`：一个文件 = 一个内容节点。
   * 两种历史写法都有：数组（老片子）和单个字符串（D13 骨架包一开始写成了 String）。
   * 统一 `[].concat(...)` —— 否则字符串会被当成"没有 glob"，一集一文件直接失效。
   * ⚠️ 这个值要在下面的 `wholeFile` 判断**之前**算出来：带 `files` 的模板
   *    通常也声明了 `shape:{kind:'text'}`，如果先走 wholeFile 分支就永远不会建文件子节点
   *    （2026-10-27 实测：短剧预设的「分集剧本」一个子节点都不出）。
   */
  const globs = [].concat(node?.files || []).map((g) => String(g)).filter(Boolean);

  /*
   * 参考资料（refs glob，2026-11-02）：列出「参考/」里有哪些文件，**不建子节点** ——
   * 用户要求它跟其他节点没有任何互动，所以只把文件名摊在自己正文里，agent 自己读。
   */
  const refSrc = (() => {
    const own = [].concat(node?.refs || []).filter(Boolean);
    if (own.length) return own;
    /* 老节点没落 refs：按模板 id 回查（模板改了也不用迁移数据） */
    try {
      const list = readTemplates();
      const id = templateIdOf(node, list);
      const tpl = list.find((x) => String(x.id) === String(id));
      return tpl && tpl.refs ? [String(tpl.refs)] : [];
    } catch { return []; }
  })();
  const refGlobs = refSrc.map((g) => String(g)).filter(Boolean);
  const refFiles = [];
  let refSummary = '';
  if (refGlobs.length) {
    for (const g of refGlobs) {
      const r = resolveGlob(root, g);
      const dirRel = String(g).replace(/\\/g, '/').replace(/\/[^/]*$/, '');
      for (const name of r.all || []) {
        const relPath = (dirRel ? dirRel + '/' : '') + name;
        let bytes = 0;
        try { bytes = statSync(join(root, ...relPath.split('/'))).size; } catch { bytes = 0; }
        refFiles.push({ path: relPath, name: String(name), ext: String(name).split('.').pop().toLowerCase(), bytes });
      }
    }
    if (true) {
      refSummary = refFiles.length
        ? ('参考文件（' + refFiles.length + ' 个）：\n' + refFiles.map((f) => '- ' + f.path + ' · ' + (f.bytes ? Math.max(1, Math.round(f.bytes / 1024)) + ' KB' : '空') + (/\.(png|jpe?g|webp|gif)$/i.test(f.path) ? '（图 · 绝对路径：' + join(root, ...String(f.path).split('/')) + '）' : '')).join('\n')
          + '\n\nagent 用 filmflow_read 读原文；本节点不产出、也不许改这些文件。')
        : ('还没有放参考文件。把用户之前写好的稿子放进项目里的「参考/」目录（.docx / .txt / .md 都行），刷新即出现。');
    }
  }

  /*
   * 声明了非 `text` 形态 → **整份文件归本节点，不按标题切子节点**。
   *
   * 为什么必须这样：`分镜表.md` 的结构是
   *     # 分镜表  →  ## Chapter 1  →  ### 场次  →  表格
   * 旧逻辑把 `##` 切成子节点，于是节点头上没内容、表格跑到孙子节点去了，
   * 而 `table` 形态的解析器要的是**整份文件**。两者不可能同时成立。
   *
   * 规则：`shape.kind === 'text'`（默认）走标题树；其余形态整份归本节点。
   */
  /*
   * **声明了形态的节点 → 整份文件归它，不按标题切子节点。**
   *
   * 规则（v18 起，比原来干净）：
   *   · 声明了 `shape`（不管哪种）→ 整份文件是这个节点的正文。
   *     `text` = "一个大框，别切"；list/table/matrix 由形态解析器自己认结构。
   *   · **没声明** `shape` → 老行为：按标题树切，`##` 变子节点。
   *
   * 为什么原来不对：原来只有"非 text 形态"才整份归自己，于是 `shape: {kind:'text'}`
   * 反而走标题树 —— **"我要一个大框，把故事全丢进去"这个最朴素的需求做不到**
   * （故事里只要有 `##`，就会被切成一堆子节点）。用户 2026-10-14 提的。
   */
  const wholeFile = !!(node?.shape && node.shape.kind) && !globs.length;
  if (wholeFile) {
    const rel = String(mds[0] || '').replace(/\\/g, '/');
    const abs = rel ? join(root, ...rel.split('/')) : '';
    let raw = '';
    if (abs && existsSync(abs)) {
      try {
        raw = readFileSync(abs, 'utf8');
      } catch {
        raw = '';
      }
    }
    const sn = attachShape({ shape: node.shape }, raw);

    /*
     * ══ ★★ `list` 形态：**一个条目一个子节点** ══
     *
     * 用户 2026-10-19：「人物不要全放一个框里，要做成多个下游节点，每个节点两个框，
     * 一个是人物名，一个是人物的简单介绍，给人看，给人改的，**一个人物新建一个节点**。」
     *
     * 原来这里对所有声明了 shape 的节点一律 `wholeFile` ⇒ 1.1 人物 只有一个大框 ✗
     * 但 `list` 跟 `table`/`matrix` 不一样：
     *   · `table` / `matrix` —— 结构是**整份文件**的（列定义 + 行），切了就散 ✗
     *   · **`list` —— 每个条目本来就是独立的一块** ✓ 天然适合一节点一条目 ✓
     *
     * 所以：`list` ⇒ 把 `doc.items` 拆成子节点，**每个子节点带自己的字段值**，
     * 卡片就能按字段渲染成一个个框（姓名 / 简介 …），给人看、给人改 ✓
     */
    const isList = sn.doc && sn.doc.kind === 'list' && Array.isArray(sn.doc.items);
    const listKids = isList
      ? sn.doc.items.map((it, i) => ({
          id: '', // 由调用方补
          no: '',
          title: String(it.title || (sn.doc.itemLabel || '条目') + ' ' + (i + 1)),
          role: '',
          text: cap(renderListItemText(sn.doc, it)),
          src: rel,
          line: Number(it.line) || 0,
          via: 'md',
          whole: false,
          shape: sn.shape,
          // ★ 这一个条目的字段值 —— 卡片按它渲染成一排框
          doc: { kind: 'item', itemLabel: sn.doc.itemLabel || '条目', fields: sn.doc.fields, values: it, index: i },
          shapeOk: true,
          shapeHint: '',
          children: [],
          // 内部用：写回时要靠它把条目塞回父的 list doc
          __parentSrc: rel,
          __itemIndex: i,
        }))
      : [];

    return {
      role: '',
      // 退回纯文本时给的就是**整份原始文件**，一个字都不少
      text: refSummary || cap(raw),
      src: rel,
      line: 0,
      via: 'md',
      whole: true,
      shape: sn.shape,
      doc: sn.doc,
      shapeOk: sn.shapeOk,
      leftover: sn.leftover || '',
      shapeHint: sn.hint || '',
      refFiles,
      children: listKids,
    };
  }

  for (let i = 0; i < mds.length; i++) {
    const rel = String(mds[i]).replace(/\\/g, '/');
    const abs = join(root, ...rel.split('/'));
    const id = path + '/md' + i;

    if (!existsSync(abs)) {
      // 文件还没建。**第一个 md 认作本节点的正文来源**（src 先记下、正文留空，
      // 用户在图上写完保存时把文件建出来）；多出来的那些仍出一个红色子节点，
      // 好让"还缺哪份文件"看得见。
      if (i === 0) {
        src = rel;
        line = 0;
        via = 'md';
      } else {
        children.push({
          id,
          kind: 'missing',
          via: 'md',
          title: rel,
          role: '',
          hint: '这个文件还没建 —— 写下内容点保存，它会连文件一起建出来',
          text: '',
          line: 0,
          src: rel,
          children: [],
        });
      }
      continue;
    }

    let raw = '';
    try {
      raw = readFileSync(abs, 'utf8');
    } catch (e) {
      children.push({
        id,
        kind: 'missing',
        via: 'md',
        title: rel,
        role: '',
        hint: '读不了：' + String((e && e.message) || e),
        text: '',
        line: 0,
        src: rel,
        children: [],
      });
      continue;
    }

    const tree = parseHeadings(raw);
    const head = tree.children.find((c) => c.level === 1) || tree;
    const kids = toContentNodes(tree, id, rel);
    const own = splitRole(head.lines);

    if (i === 0) {
      // 本节点的正文 = `# 标题` 到第一个 `##` 之间那一段
      role = own.role;
      text = own.text;
      src = rel;
      line = head.line || 1;
      via = 'md';
      children.push(...kids);
    } else {
      // 多余的 md 文件：整份挂成一个子节点
      children.push({
        id,
        kind: 'content',
        via: 'md',
        title: head.title || rel,
        role: own.role,
        text: cap(own.text),
        line: head.line || 1,
        src: rel,
        children: kids,
      });
    }
  }

  // ---- files：一个文件 = 一个内容节点（`globs` 已在函数开头算好）----
  for (const g of globs) {
    const r = resolveGlob(root, g);
    for (const name of r.all || []) {
      const abs = join(r.dir, name);
      let text = '';
      try {
        text = readFileSync(abs, 'utf8');
      } catch {
        text = '';
      }
      const rel = relative(root, abs).replace(/\\/g, '/');
      children.push({
        id: path + '/f' + children.length,
        kind: 'content',
        via: 'files',
        title: name,
        role: '',
        text: cap(text),
        /*
         * ⚠️ `line: 0` + `whole: true` —— 这两个字段**必须**是这对值。
         *
         * `files:` 出来的文件（audio-001.txt 这类提示词）**根本没有标题行**。
         * 原来这里填的是 `line: 1`，于是写回时走"按节改写"分支，
         * `applyEdit` 去校验第 1 行是不是标题 → 抛「第 1 行不是标题，拒绝按节改写」。
         * 后果：④⑤ 的提示词在界面上**一个都改不了**（赛博故事里 84+58 个）。
         * 自测抓出来的。
         */
        line: 0,
        whole: true,
        src: rel,
        children: [],
      });
    }
  }


  // 形态：这个节点的正文该用哪种编辑形态（规范见 形态规范.md）
  const shaped = attachShape({ shape: node?.shape }, text);

  // 本节点的正文与它的子节点一起交出去
  return {
    role,
    text: refSummary || cap(text),
    src,
    line,
    via,
    shape: shaped.shape,
    doc: shaped.doc,
    shapeOk: shaped.shapeOk,
    leftover: shaped.leftover || '',
    shapeHint: shaped.hint || '',
    refFiles,
    children,
  };
}

/* ------------------------------------------------------------------ *
 * 写回：把图上的一次编辑落回源文件
 *
 * 这是本插件唯一会**改用户文件**的地方，所以三道护栏：
 *   ① 路径白名单：只能写 project.json 里 md / files 声明过的文件
 *      （绝对路径必须命中，且 src 不许含 ..）
 *   ② 先备份：改之前把原文件复制到 <项目>/.film/backups/<时间戳>-<文件名>
 *   ③ 标题校验：按行号改的时候，那一行必须真的是标题，否则拒绝
 * ------------------------------------------------------------------ */

/** 备份目录（在项目的 .film 下，跟项目一起走）。 */
const BACKUP_DIR = join('.film', 'backups');

/**
 * 改之前先备份原文件。原文件不存在就跳过（那是"新建"）。
 * @param root 项目根
 * @param abs 要改的文件绝对路径
 * @returns 备份文件路径；没备份则空串
 */
function backup(root, abs) {
  if (!existsSync(abs)) return '';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const flat = relative(root, abs).replace(/[\\/]/g, '__');
  const dir = join(root, BACKUP_DIR);
  mkdirSync(dir, { recursive: true });
  const dst = join(dir, stamp + '-' + flat);
  copyFileSync(abs, dst);
  return dst;
}

/**
 * 这个绝对路径允许被写吗？
 *
 * 只认 project.json 里声明过的：
 *   · `md: ["设定/人物.md"]`      → 精确路径，**文件还不存在也允许**（那是"新建"）
 *   · `files: ["提示词/*.txt"]`   → 相对路径要匹配那个 glob
 *
 * @param root 项目根
 * @param decl 项目声明
 * @param abs 待写文件的绝对路径
 */
/**
 * 这个绝对路径是不是**参考资料**（project.json 里 `refs` 声明的那些 glob 覆盖到的文件）。
 *
 * 用户 2026-11-03：「参考资料里实际上多半包括非常多东西……agent 虽然不应该有更改参考资料的权限，
 * 但是除此之外应该纳入自动化范围」。
 *
 * 所以这里只回答「能不能写」：参考文件对 agent **只读**。
 * 以前的洞：`isNodeArtifact` 只认 `md`，而参考文件是 `refs` 声明的 ⇒
 * `filmflow_write({path:"参考/剧本.txt"})` 能把用户的原稿直接覆盖掉（docx 还会被写坏）。
 */
function isReferenceFile(root, decl, abs) {
  const low = String(abs || '').replace(/\\/g, '/').toLowerCase();
  const rel = relative(root, abs).replace(/\\/g, '/').toLowerCase();
  const hit = (globs) => {
    for (const g0 of [].concat(globs || []).map(String).filter(Boolean)) {
      const g = g0.replace(/\\/g, '/');
      const cut = g.lastIndexOf('/');
      const dirPart = cut >= 0 ? g.slice(0, cut) : '';
      if (!dirPart) continue;
      const dirLow = dirPart.toLowerCase();
      if (rel === dirLow || rel.startsWith(dirLow + '/')) return true;
    }
    return false;
  };
  const walk = (n) => {
    if (hit(n && n.refs)) return true;
    for (const c of (n && n.children) || []) if (walk(c)) return true;
    return false;
  };
  return (Array.isArray(decl && decl.stages) ? decl.stages : []).some(walk);
}

/** 本片参考资料覆盖到的文件（给唤醒文案用）。 */
function referenceList(root, decl) {
  const out = [];
  const push = (list) => {
    for (const g of [].concat(list || []).map(String).filter(Boolean)) {
      const dirRel = g.replace(/\\/g, '/').replace(/\/[^/]*$/, '');
      let r;
      try { r = resolveGlob(root, g); } catch { continue; }
      for (const name of r.all || []) out.push((dirRel ? dirRel + '/' : '') + name);
    }
  };
  const walk = (n) => { push(n && n.refs); for (const c of (n && n.children) || []) walk(c); };
  for (const s of (Array.isArray(decl && decl.stages) ? decl.stages : [])) walk(s);
  return [...new Set(out)];
}

function isWritable(root, decl, abs) {
  const low = abs.toLowerCase();
  const rel = relative(root, abs).replace(/\\/g, '/');
  let ok = false;

  const walk = (s) => {
    for (const r of Array.isArray(s?.md) ? s.md : []) {
      const p = join(root, ...String(r).replace(/\\/g, '/').split('/'));
      if (p.toLowerCase() === low) ok = true;
    }
    for (const g of [].concat(s?.files || []).map((x) => String(x)).filter(Boolean)) {
      const norm = String(g).replace(/\\/g, '/');
      const cut = norm.lastIndexOf('/');
      const dirPart = cut >= 0 ? norm.slice(0, cut) : '';
      const filePart = cut >= 0 ? norm.slice(cut + 1) : norm;
      const relOk = dirPart ? rel.startsWith(dirPart + '/') : !rel.includes('/');
      const relFile = dirPart ? rel.slice(dirPart.length + 1) : rel;
      if (relOk && nameMatcher(filePart)(relFile)) ok = true;
    }
    for (const c of Array.isArray(s?.children) ? s.children : []) walk(c);
  };

  for (const s of Array.isArray(decl?.stages) ? decl.stages : []) walk(s);
  return ok;
}

/**
 * 取出这段文本**第一行非空内容**；如果它是标题就原样返回（去掉首尾空白），否则 null。
 *
 * 为什么要有这个 —— 一个真 bug（2026-10-20 实测抓到）：
 *
 *   节点 1.3 的 `text` 是**整个文件的内容**（含 `# 事实层` 这一行），
 *   而 `whole` 模式又会把文件原有的标题行拼回去：
 *       writeFileSync(abs, keepHead + '\n\n' + body + '\n')
 *   ⇒ 提交的正文自己带 `# 事实层`、宿主又补一个 ⇒ 落盘变成两个标题 ✗
 *   ⇒ 每次"保存"都多一个标题；agent 每次读到的正文里带着这个重复，
 *     于是反复提"删掉重复标题"的提案 —— **改完又被加回来**，永远修不好 ✗
 *
 *   实测证据：提案 after 以 `# 事实层` 开头，落盘后文件里是两行；
 *   测试片里的 `# 人物\n\n# 人物\n\nx` 也是同一个 bug 留下的。
 *
 * ⚠️ **只认"同一个标题"**，不能见到标题就跳过 ——
 *   结构化写回（list / table 形态）渲染出来是以 `## 条目名` 开头的，
 *   这时文件那个 `# 人物` 大标题是它的**父级**，必须留着。
 *   一刀切会把大标题吞掉（selftest 里「写回时保留了 `# 人物` 标题行」抓的就是它）。
 *
 * @param text 待写入的正文
 * @returns 首个非空行（是标题时）或 null
 */
function firstHeadingLine(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (line.trim() === '') continue;
    return /^#{1,6}\s+\S/.test(line) ? line.trim() : null;
  }
  return null;
}

/** 这段文本的第一行是不是**就是**这个标题行（判断"作者已经自己写了标题"）。 */
function startsWithThatHeading(text, headLine) {
  const first = firstHeadingLine(text);
  return !!first && !!headLine && first === String(headLine).trim();
}

/**
 * 这次写回**有没有实质内容改动** —— 决定要不要叫醒 agent（2026-11-03）。
 *
 * 用户：「我就手动添加一行空表格程序有必要触发 agent 吗？」
 * 不需要。加一行空行是**版面操作**，没有内容要它判断；可原来的 `/filmflow/edit`
 * 是"写成功就叫醒"，于是每加一行空行都叫一次，它只能回一句「没有下游节点受影响」——
 * 纯噪音，还烧 token。删空行、调格式同理。
 *
 * 判据（按"整行多重集差"比，不按行号比 —— 插一行会让后面全部错位）：
 *   · 增删的行如果都是「空白行 / 表格分隔行 / 除第一列（镜号）外全空」⇒ 不算
 *   · 其余任何一行增删或改字 ⇒ 算
 *
 * @param before - 写之前的文件正文（文件本来不存在时传空串）
 * @param after - 写之后的文件正文
 * @returns {boolean} 有实质内容
 */
function editHasSubstance(before, after) {
  const lines = (s) => String(s || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, ''));
  const b = lines(before);
  const a = lines(after);
  const count = (arr) => {
    const m = new Map();
    for (const l of arr) m.set(l, (m.get(l) || 0) + 1);
    return m;
  };
  const rate = (x, y) => {
    // y 里有、x 里没有的（按重数算）
    const ym = count(y);
    for (const l of x) {
      const n = ym.get(l) || 0;
      if (n > 0) ym.set(l, n - 1);
    }
    const out = [];
    for (const [l, n] of ym) for (let i = 0; i < n; i++) out.push(l);
    return out;
  };
  /** 这一行算不算"空"（没有内容可判断）。 */
  const blank = (line) => {
    const t = String(line || '').trim();
    if (!t) return true;
    if (!t.startsWith('|')) return false;
    const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|').map((x) => x.trim());
    // 表格分隔行：| --- | :--: | …
    if (cells.every((x) => /^:?-{2,}:?$/.test(x) || x === '')) return true;
    // 除第一列（镜号）外全空 —— 就是"加了一行空行"
    return cells.slice(1).every((x) => x === '');
  };
  const added = rate(b, a);
  const removed = rate(a, b);
  const significant = (ls) => ls.some((l) => !blank(l));
  return significant(added) || significant(removed);
}

/**
 * 把一次编辑写回源文件。
 *
 * 三种情形：
 *   · 节点是 missing 且文件还不存在 → 把文件建出来（写 `# 标题` + 作用 + 正文）
 *   · 没有行号（files: 那种"一个文件一个节点"）→ 整文件替换
 *   · 有行号（md 标题节点）→ 只换那个标题底下的正文，到下一个同级/更高级标题为止
 *
 * @param root 项目根绝对路径
 * @param req 客户端发来的编辑：`{ src, line, kind, title, role, text }`
 */
function applyEdit(root, req) {
  const rel = String(req?.src || '').replace(/\\/g, '/');
  if (!rel) throw new Error('缺少 src（不知道该改哪个文件）');
  if (rel.includes('..')) throw new Error('src 不允许包含 ..');

  const abs = join(root, ...rel.split('/'));
  /*
   * 两种写法都收：
   *   · `text` —— 纯文本（默认形态，或形态解析失败时退回的路）
   *   · `doc`  —— 结构化数据（list / table / matrix），在这儿序列化回 markdown
   * 这样无论图上用什么形态编辑，落盘的**始终是 markdown**。
   */
  const text = (req?.doc ? renderShape(req.doc) : String(req?.text ?? ''));
  const role = String(req?.role ?? '');

  const bak = backup(root, abs);
  const dir = dirname(abs);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  // ---- ⓪ 整份文件归这个节点 → 整份重写 ----
  if (req?.whole) {
    const wanted = String(req?.title ?? '').trim();
    let keepHead = '';
    /*
     * `files:` 出来的文件（提示词 txt）**不该有标题行** —— 用户把它删了就是删了，
     * 不要自作聪明补一个 `# 文件名` 回去。只有 md 那种才保留原有标题行。
     */
    if (req?.via !== 'files' && existsSync(abs)) {
      const h = readFileSync(abs, 'utf8')
        .split(/\r?\n/)
        .find((l) => /^#\s+\S/.test(l));
      if (h) keepHead = h;
    }
    if (!keepHead && wanted && req?.via !== 'files') keepHead = '# ' + wanted;
    const body = text.trim();
    /*
     * ★ **正文的第一行就是这个标题时才跳过补标题。**
     *   否则每次整份保存都会多一行 `# 标题` —— 见 firstHeadingLine 的注释。
     */
    const head = keepHead && !startsWithThatHeading(body, keepHead) ? keepHead + '\n\n' : '';
    writeFileSync(abs, head + body + '\n', 'utf8');
    return { mode: 'whole', src: rel, backup: bak, chars: body.length };
  }

  // ---- ① 文件还不存在 → 建出来（节点自己的正文就是要写进这个文件）----
  if (!existsSync(abs)) {
    /*
     * 标题取 src 的文件名去掉扩展名（`设定/人物.md` → `人物`）。
     * 不能拿客户端传来的 title —— 对 missing 节点那是相对路径，
     * 会写出 `# 设定/人物.md` 这种标题（实测踩过）。
     * `files:` 那种（一个文件一条提示词）本来就没有标题，不写 `#` 行。
     * 正文自己已经用同一个标题开头时也不补（同一个"多一行标题"的坑）。
     */
    let head = '';
    if (req?.via !== 'files') {
      const base = String(rel).split('/').pop().replace(/\.[^.]+$/, '');
      const want = '# ' + base;
      if (!startsWithThatHeading(text, want)) head = want + '\n\n';
    }
    const body = (role ? '> 作用：' + role + '\n\n' : '') + text + '\n';
    writeFileSync(abs, head + body, 'utf8');
    return { mode: 'created', src: rel, backup: bak };
  }

  // ---- ② 没有行号 → 整文件替换 ----
  const line = Number(req?.line) || 0;
  if (!line || !existsSync(abs)) {
    let body = text === '' || text.endsWith('\n') ? text : text + '\n';
    /*
     * ★ 2026-11-13 修（用户：「画风文字有更改不了的 bug」）——**标题行不能被写没**。
     *
     * 实测现场：`工艺/写实电影感.md` 的 `# 写实电影感` 被一次整文件替换吃掉了，
     * 文件变成只有一行正文。之后每次"按节改写"都对着正文行校验标题 ⇒ 抛
     * `第 1 行不是标题，拒绝按节改写` ⇒ 界面上画风文字彻底改不了（`.film/backups/`
     * 里 09:41~09:42 连着 5 个备份都是无标题的，可对照 08:10 那个还有 `# 写实电影感`）。
     *
     * 规矩：md 形态的文件，正文没有标题时**沿用原文件的标题**；原文件也没有就用节点标题补。
     * `files:` 出来的 txt 提示词不吃这套（它们本来就没有标题）。
     */
    if (req?.via !== 'files' && body.trim() && !/^#\s+\S/m.test(body)) {
      let keep = '';
      try {
        keep = readFileSync(abs, 'utf8').split(/\r?\n/).find((l) => /^#\s+\S/.test(l)) || '';
      } catch {
        keep = '';
      }
      if (!keep) {
        const base = String(rel).split('/').pop().replace(/\.[^.]+$/, '');
        keep = '# ' + (String(req?.title || '').trim() || base);
      }
      body = keep + '\n\n' + body.replace(/^\s+/, '');
    }
    writeFileSync(abs, body, 'utf8');
    return { mode: 'whole-file', src: rel, backup: bak };
  }

  // ---- ③ 有行号 → 只换那个标题底下的正文 ----
  const src = readFileSync(abs, 'utf8');
  const lines = src.split(/\r?\n/);
  let hi = line - 1;
  let head = lines[hi] || '';
  let m = head.match(/^(#{1,6})\s+/);
  if (!m) {
    /*
     * ★ 2026-11-13 修（用户：「画风文字有更改不了的 bug」）。
     *
     * 实测日志：`[提案确认失败] 第 1 行不是标题，拒绝按节改写："写实电影感，低饱和冷调…"`。
     * 画风节点的正文就是那一行口径文字，它**上面**才有一行 `# 画风` 标题；
     * 客户端把 line 指到了正文行上，老代码拿这行当标题校验 ⇒ 直接抛 ⇒ 界面上"改不了"。
     *
     * 改法（不放松护栏）：
     *   ① 先往上找**最近的一个标题行**，找到就用它当这一节；
     *   ② 整份文件一个标题都没有（纯 txt 那种）→ 退回"整文件重写"；
     *   ③ 只有"文件里有标题、但向上一个都找不到"这种真异常才继续抛。
     */
    let up = hi;
    while (up >= 0 && !/^#{1,6}\s+/.test(lines[up])) up -= 1;
    if (up >= 0) {
      hi = up;
      head = lines[hi];
      m = head.match(/^(#{1,6})\s+/);
    } else if (!lines.some((l) => /^#{1,6}\s+/.test(l))) {
      writeFileSync(abs, text === '' || text.endsWith('\n') ? text : text + '\n', 'utf8');
      return { mode: 'whole-file', src: rel, backup: bak };
    }
  }
  if (!m) {
    throw new Error('第 ' + line + ' 行不是标题，拒绝按节改写：' + JSON.stringify(String(head).slice(0, 50)));
  }
  const level = m[1].length;

  // 本节"自己的正文"到哪里结束：**碰到第一个标题就停**（不管几级）。
  // 不能停在"下一个同级或更高级标题" —— 那样会把本节点的**子节点整棵抹掉**（丢数据）。
  // 一个节点的正文就是它标题与第一个子标题之间的那几行。
  let end = lines.length;
  let fence = false;
  for (let i = hi + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (/^\s*(```|~~~)/.test(raw)) fence = !fence;
    if (fence) continue;
    if (/^#{1,6}\s+/.test(raw)) {
      end = i;
      break;
    }
  }

  // 标题那一行也重写 —— 这样"改内容节点的名字"就是改 `## 那一行`。
  // 客户端没传 title 就原样保留。
  const wanted = String(req?.title ?? '').trim();
  const headLine = wanted ? '#'.repeat(level) + ' ' + wanted : head;

  const block = [];
  if (role) block.push('> 作用：' + role, '');
  if (text) {
    /*
     * ★ 正文第一行**就是这一节的标题**时，把那一行去掉 —— 标题由上面的 headLine 统一写。
     *   不去的话就是「headLine + 正文里的标题」= 两个标题，跟 whole 模式同一个 bug。
     *   （实测：1.3 / 1.4 的保存都在这条路上留下过重复标题。）
     *   注意只认**同一个标题**：正文以 `## 某条目` 开头是正常结构，不能删。
     */
    const bodyLines = text.split(/\r?\n/);
    const firstNonBlank = bodyLines.findIndex((l) => l.trim() !== '');
    if (firstNonBlank >= 0 && startsWithThatHeading(bodyLines[firstNonBlank], headLine)) {
      bodyLines.splice(0, firstNonBlank + 1);
      while (bodyLines.length && bodyLines[0].trim() === '') bodyLines.shift();
    }
    block.push(...bodyLines);
  }

  const merged = [...lines.slice(0, hi), headLine, '', ...block, '', ...lines.slice(end)];

  // 连续空行压到最多一个 —— 否则反复编辑会把空行越堆越多、行号乱飘
  const out = [];
  for (const l of merged) {
    if (l === '' && out.length && out[out.length - 1] === '') continue;
    out.push(l);
  }

  writeFileSync(abs, out.join('\n'), 'utf8');
  return { mode: 'section', src: rel, level, backup: bak };
}

/**
 * 改 `project.json` 里某个节点的字段 —— 这是"画布上直接改"的**另一半**。
 *
 * 内容节点改的是 md 文件；**节点（① 设计故事 / 1.1 人物 / ② 写剧本…）改的是声明本身**：
 * 标题 / 编号 / 口径 / 注 / 产物 glob / 校验器 glob。
 * 之前只做了前一半，所以图上大部分节点是死的。
 *
 * @param root 项目根
 * @param declPath `stages/2/children/1` 这样的路径；空串 = 根（改片名）
 * @param fields 要设的字段，只认 title / no / doctrine / note / out / checks
 */
function editDecl(root, declPath, fields) {
  const abs = join(root, DECL);
  const bak = backup(root, abs);

  let decl;
  try {
    decl = JSON.parse(readFileSync(abs, 'utf8'));
  } catch (e) {
    throw new Error('项目声明不是合法 JSON，拒绝改写：' + String((e && e.message) || e));
  }

  // 定位到目标节点
  let node = decl;
  for (const seg of String(declPath || '').split('/')) {
    if (seg === '') continue;
    node = Array.isArray(node) ? node[Number(seg)] : node[seg];
    if (node === undefined || node === null) {
      throw new Error('声明路径不存在：' + declPath + '（在「' + seg + '」处断了）');
    }
  }
  if (typeof node !== 'object' || Array.isArray(node)) {
    throw new Error('声明路径指向的不是一个节点对象：' + declPath);
  }

  // 声明里**凡是从图上能看到的，都应该能改**（算出来的除外）。
  const ARRAY_FIELDS = new Set(['out', 'checks', 'md', 'files', 'dependsOn']);
  const ALLOWED = new Set(['title', 'no', 'doctrine', 'note', 'kind', 'items', ...ARRAY_FIELDS]);
  const changed = [];
  for (const [k, v] of Object.entries(fields || {})) {
    if (!ALLOWED.has(k)) continue;
    if (ARRAY_FIELDS.has(k)) {
      const arr = String(v ?? '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      if (arr.length) node[k] = arr;
      else delete node[k];
      changed.push(k);
    } else {
      const s = String(v ?? '').trim();
      if (s === '') delete node[k];
      else node[k] = s;
      changed.push(k);
    }
  }

  writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
  return { mode: 'decl', declPath: declPath || '(root)', changed, backup: bak };
}

/* ------------------------------------------------------------------ *
 * 画布结构编辑（2026-10-21 P2）
 *
 * 用户：「画布上点击新建节点，既可以新建空白，也可以直接调用库里的现成的」
 *       「节点还可能经常添加或者删除」
 *
 * 分工：**结构归宿主、正文归 agent**。
 *   · 增删改移是确定性的（改一棵 JSON + 建一个空文件 + 查依赖），宿主做
 *   · 但**不许**让结构坏掉：key 唯一、分组继承、被依赖的节点不许直接删
 *
 * 每个操作都先备份 project.json，再整体重写（原子性靠"读-改-写"一次完成）。
 * ------------------------------------------------------------------ */

/** 在节点树里按 key 找节点，并给出它所在的**数组**和下标（删除/插入要用）。 */
function locateNode(stages, key) {
  const want = String(key ?? '');
  let found = null;
  const walk = (list) => {
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      if (!n || typeof n !== 'object') continue;
      if (String(n.key) === want) { found = { node: n, list, index: i }; return true; }
      if (Array.isArray(n.children) && walk(n.children)) return true;
    }
    return false;
  };
  walk(stages);
  return found;
}

/**
 * 宽松定位（2026-11-03）：先按 key，再按**显示编号**（1.3），最后按**唯一标题**。
 *
 * 为什么要它：agent 提结构提案时引用的是它看到的编号/标题，key 早就变了
 * （空人名节点的 key 是 p / p-2 …），结果「确认」后报「没有这个节点」，
 * 提案被作废、画布纹丝不动 —— 用户只会说「我批准了但没变化」。
 */
function locateNodeLoose(stages, ref) {
  const hit = locateNode(stages, ref);
  if (hit) return hit;
  const want = String(ref ?? '').trim();
  if (!want) return null;
  const byNo = [];
  const byTitle = [];
  const walk2 = (list) => {
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      if (!n || typeof n !== 'object') continue;
      if (String(n.no ?? '') === want) byNo.push({ node: n, list, index: i });
      if (String(n.title ?? '').trim() === want) byTitle.push({ node: n, list, index: i });
      if (Array.isArray(n.children)) walk2(n.children);
    }
  };
  walk2(stages);
  if (byNo.length === 1) return byNo[0];
  if (byTitle.length === 1) return byTitle[0];
  return null;
}

/**
 * 收集所有节点的 key / no / title，用于唯一性检查和"谁依赖我"的反查。
 * @returns {{all: Array, dependents: Map<string, string[]>}}
 */
function graphOf(stages) {
  const all = [];
  const walk = (n, parent) => {
    all.push({ node: n, parent });
    for (const c of n.children || []) walk(c, n);
  };
  for (const s of stages) walk(s, null);
  const dependents = new Map();
  for (const { node } of all) {
    for (const d of node.dependsOn || []) {
      const k = String(d);
      if (!dependents.has(k)) dependents.set(k, []);
      dependents.get(k).push(String(node.key || node.no));
    }
  }
  return { all, dependents };
}

/** 由标题派生一个可读的 key 前缀（中文也认，做文件名安全处理）。 */
function keyFromTitle(title) {
  const s = String(title || '').trim().toLowerCase().replace(/[\s/\\:*?"<>|]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'node';
}

/**
 * 把 fs 系工具（read / write / edit / glob / grep）限定在这部片目录里的**预置**。
 *
 * ⚠️ 2026-10-28 查源码后确认：`dsh-api-workspace-files` 与 `dsh-fs` 都没有
 *    「注册一个读限制回调」的公开钩子，所以这个函数目前**没有挂上去**，
 *    留在这里是为了钩子一出现就能直接接（写法对：命中放行、越界抛错）。
 *    当前的真实约束是沙箱：`sandbox-policy(mode: workspace-write)` 把**写**限定在
 *    会话 cwd（= 片目录）之下；读不限制。
 *
 * 拦住两种写法：
 *   ① 绝对路径：必须是 root 之下（或正好是 root）
 *   ② 相对路径：先按 root 解析，解析后必须仍在 root 之下
 * 命不中的一律抛错（工具会把这句话回给模型，它就知道该在哪干活）。
 *
 * @param root 片子目录（绝对路径）
 * @returns 给 `webServer.register` 的 `guard` 回调
 */
function makeFsGuard(root) {
  const R = String(root || '').replace(/[\\/]+$/, '');
  const low = R.toLowerCase();
  return (req) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      return;
    }
    const raw = url.searchParams.get('path');
    if (raw == null) return;                       // 没有 path 参数就不管（grep 只带 pattern 的情况）
    const p = String(raw).trim();
    if (!p) return;
    const norm = p.replace(/\\/g, '/');
    const absLike = /^[a-zA-Z]:\//.test(norm) || norm.startsWith('/');
    const resolved = absLike ? norm : (low + '/' + norm).replace(/\/{2,}/g, '/');
    const gone = /(^|\/)\.\.(\/|$)/.test(relPathLower(resolved, low));
    const inside = !gone && (resolved.toLowerCase() === low || resolved.toLowerCase().startsWith(low + '/'));
    const forbidden = /\/\.film(\/|$)/.test(resolved.toLowerCase());
    if (inside && !forbidden) return;
    throw new Error(
      '片场只允许读写《' + R.split(/[\\/]/).pop() + '》这一部片的目录（'
      + R + '），而且不能进 .film/。'
      + '要查资料请用 web_search / web_fetch，总结成文档请放在片子目录里（例如 资料/ 或 设定/）。',
    );
  };
}

/**
 * 把绝对路径折成相对于 root 的形式（只用于判断有没有 `..` 逃逸）。
 * @param abs 已经折叠过斜杠的绝对路径（小写）
 * @param lowRoot 小写 root
 */
function relPathLower(abs, lowRoot) {
  return abs.startsWith(lowRoot) ? abs.slice(lowRoot.length) : abs;
}

/**
 * 校验 agent 自建节点时给的产物路径（`struct.md`）。
 *
 * 为什么需要它（2026-10-27 实测踩到）：`structureOp` 原来**只认** `工艺/<key>.md`，
 * 而 agent 在 doctrine 的【写】里写的是 `设定/人物关系.md` ⇒ 画布读 A 文件、
 * agent 写 B 文件，节点永远显示空。有了这条，agent 可以把「写哪儿」一起提案。
 *
 * 只放行"片子目录里的相对 .md 路径"：不许绝对路径、盘符、`..`、`.film`/`tools`。
 * 不合格返回空串，调用方退回默认 `工艺/<key>.md`（并记 trace）。
 * @param want - 提案里的 `md`
 * @returns 规范化后的相对路径，或 ''
 */
function safeMdRel(want) {
  let s = String(want || '').trim().replace(/\\/g, '/');
  if (!s) return '';
  s = s.replace(/^\.\//, '');
  if (!/\.md$/i.test(s)) return '';
  if (/[:*?"<>|\u0000-\u001f]/.test(s)) return '';
  if (s.startsWith('/')) return '';
  const segs = s.split('/').filter(Boolean);
  if (!segs.length) return '';
  if (segs.some((x) => x === '.' || x === '..')) return '';
  if (['.film', 'tools'].includes(segs[0].toLowerCase())) return '';
  return segs.join('/');
}

/**
 * 产物路径是否落在某个「一文件一节点」（`files` glob）节点的目录里。
 *
 * `files` 型节点会把目录里每个文件派生成一个内容子节点；自建节点的 md 如果
 * 也指向那里，同一个文件会出现两个入口（一个直属、一个派生），编辑与过期都会打架。
 * 用和 `resolveGlob` 相同的单层匹配规则判断，命中就退回默认路径。
 */
function mdInsideFilesGlob(root, all, mdRel) {
  const segs = mdRel.split('/');
  const base = segs.pop();
  const absDir = join(root, ...segs).toLowerCase();
  for (const x of all) {
    for (const g of [].concat(x.node.files || []).map((v) => String(v)).filter(Boolean)) {
      const norm = String(g).replace(/\\/g, '/');
      const cut = norm.lastIndexOf('/');
      const dirPart = cut >= 0 ? norm.slice(0, cut) : '';
      const filePart = cut >= 0 ? norm.slice(cut + 1) : norm;
      const gDir = (dirPart ? join(root, ...dirPart.split('/')) : root).toLowerCase();
      if (gDir !== absDir) continue;
      try {
        if (nameMatcher(filePart)(base)) return true;
      } catch { /* 匹配器写坏就当没命中，后面还有路径合法性兜底 */ }
    }
  }
  return false;
}

/**
 * 按**位置**重算所有节点的显示编号（`1` / `1.2` / `1.2.3`）。
 *
 * 这是"key 是身份、编号是显示"那条设计的落地：
 *   · 插一个节点 → 后面自动重编号，人看着连贯 ✓
 *   · key 一个都不动 → 依赖、同步记录、工具的引用全部不受影响 ✓
 * 任何结构变更（增/删/移）之后都必须调它，否则画布上会出现
 * 「1.5 排在 1.4 前面」这种自相矛盾的顺序。
 * @param stages - 节点数组（就地改）
 */
function renumber(stages) {
  const walk = (list, prefix) => {
    list.forEach((n, i) => {
      if (!n || typeof n !== 'object') return;
      n.no = prefix ? prefix + '.' + (i + 1) : String(i + 1);
      if (Array.isArray(n.children)) walk(n.children, n.no);
    });
  };
  walk(stages, '');
}

/**
 * 结构编辑：唯一入口。
 *
 * @param root 片子根目录
 * @param op  `{type:'add', at, template, title}` / `{type:'delete', key, force}`
 *          / `{type:'rename', key, title}` / `{type:'move', key, dir}`
 * @returns 结果摘要
 */
/**
 * 记一条**结构变更**（`.film/changes.jsonl`，一行一条）。
 *
 * 用户 2026-10-21：「谁改的、改了什么、为什么」要能查 —— B6「变更摘要留痕」。
 * 结构变更是最需要留痕的一类（删了节点、移了位置，画布上过一会儿就看不出痕迹了）。
 * 正文改动由 agent 的 why 承载，不在这里重复记。
 *
 * @param root 片子根
 * @param rec `{op, key, title, by, why, detail}`
 */
function logChange(root, rec) {
  try {
    const abs = join(root, '.film', 'changes.jsonl');
    mkdirSync(dirname(abs), { recursive: true });
    appendFileSync(abs, JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n', 'utf8');
  } catch (e) {
    trace('变更留痕写不进去：' + String((e && e.message) || e));
  }
}

/**
 * 读最近的变更记录（给画布的"最近改动"或排查用）。
 * @param root 片子根
 * @param limit 最多几条（新的在前）
 */
function readChanges(root, limit = 20) {
  try {
    const abs = join(root, '.film', 'changes.jsonl');
    if (!existsSync(abs)) return [];
    const lines = readFileSync(abs, 'utf8').split(/\r?\n/).filter(Boolean);
    return lines.slice(-limit).reverse().map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

/**
 * **自动统一**：把一处改动推平到全片（用户 2026-10-22 的规矩）。
 *
 * 用户原话：「节点中信息错位的永远以最近更改的那一版为准，无论后改的是成品节点还是
 * 下游节点里的伪节点。提案规则/自动同步规则保持不变。」
 * ⇒ 不管改的是成品节点的名字、还是伪节点（文件里一个小节）的名字，
 *   改完之后**自动**把其它文件里同一个名字换掉，不需要用户再点确认。
 *
 * 只在"改的是同一个名字"时生效 —— 判断依据是 `old` 在各个文件里**独立出现**的次数：
 *   · 至少 1 处（在别的文件里）才值得推
 *   · 按**名字边界**匹配，绝不碰「森林/丛林」这种包含关系
 *
 * @param root 片子根
 * @param oldName 改之前的名字
 * @param newName 改之后的名字
 * @param skipRel 跳过哪个文件（刚改过的那个，别重复写）
 * @returns `{total, files}`；没得改时 `{total:0, files:[]}`
 */
function autoUnify(root, oldName, newName, skipRel) {
  const out = { total: 0, files: [] };
  const o = String(oldName || '').trim();
  const n = String(newName || '').trim();
  if (!o || !n || o === n) return out;
  const skip = String(skipRel || '').replace(/\\/g, '/');
  const esc = o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /*
   * ★ 2026-11-13 修：**中文名不可能用"词边界"判定**。
   *
   * 原来两边都排除中文（`(?<![\u4e00-\u9fa5…])`），于是「主角的卧室」「主角说」这种
   * 最普通的写法**一个都匹配不上** —— 实测：把人物从「主角」改名成「林」以后，
   * 剧本 7 处、分镜 12 处一处都没换（用户：「这种问题有点低级」）。
   * 中文没有空格分词，只能退一步：**中文名只排除 ASCII 字母数字相邻**，
   * 也就是允许「主角」紧贴别的汉字；英文/数字名仍用严格词边界。
   */
  const isCjk = /[\u4e00-\u9fa5]/.test(o);
  const lb = isCjk ? '(?<![A-Za-z0-9])' : '(?<![\\u4e00-\\u9fa5A-Za-z0-9])';
  const la = isCjk ? '(?![A-Za-z0-9])' : '(?![\\u4e00-\\u9fa5A-Za-z0-9])';
  const re = new RegExp(lb + esc + la, 'g');
  const seen = new Set();
  const hit = (abs2, rel2) => {
    if (seen.has(rel2) || rel2 === skip) return;
    seen.add(rel2);
    let body = '';
    try { body = readFileSync(abs2, 'utf8'); } catch { return; }
    const found = body.match(re);
    if (!found || !found.length) return;
    backup(root, abs2);
    writeFileSync(abs2, body.replace(re, n), 'utf8');
    out.files.push({ src: rel2, hits: found.length });
    out.total += found.length;
  };
  // ① 已声明的文件
  let decl = null;
  try { decl = JSON.parse(readFileSync(join(root, DECL), 'utf8')); } catch { decl = null; }
  const walk = (node) => {
    for (const g of [].concat(node.md || [], node.files || [], node.out || [])) {
      const rel2 = String(g).replace(/\\/g, '/');
      hit(join(root, ...rel2.split('/')), rel2);
    }
    for (const c of node.children || []) walk(c);
  };
  for (const s of (decl && decl.stages) || []) walk(s);
  // ② 孤儿文件（节点删了、文件还留着）
  const scan = (dir) => {
    let ents = [];
    try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (ent.name.startsWith('.')) continue;
      const abs2 = join(dir, ent.name);
      if (ent.isDirectory()) { scan(abs2); continue; }
      if (!/\.(md|txt)$/i.test(ent.name)) continue;
      hit(abs2, abs2.slice(root.length + 1).replace(/\\/g, '/'));
    }
  };
  scan(root);
  /*
   * ③ 快照类（2026-11-13 用户：「我改完一个地方其他该同步的地方就全部立刻同步」）。
   *
   * 生成单元把提示词**抄成了快照**存进 `.film/units.json` / `.film/generation.json`，
   * 种子文件一直是静态的，所以"人物节点改名了、单元提示词里还叫旧名"这种不一致
   * 以前只能靠 agent 再改一遍 —— 那就是用户说的"低级问题"。
   * 这里跟 md 用同一套词边界规则，把快照里的旧名一起换掉；只动 prompt/style/text 这类字段。
   */
  try {
    const bump = (file, label) => {
      const abs2 = join(root, '.film', file);
      if (!existsSync(abs2)) return;
      let j = null;
      try { j = JSON.parse(readFileSync(abs2, 'utf8')); } catch { return; }
      let hits = 0;
      const FIELDS = /^(prompt|prompts|text|content|stylePrompt|lookPrompt|finalPrompt|body|desc|description)$/i;
      const walk2 = (v) => {
        if (!v || typeof v !== 'object') return;
        for (const k of Object.keys(v)) {
          const val = v[k];
          if (typeof val === 'string') {
            if (FIELDS.test(k)) {
              const re2 = new RegExp(re.source, 'g');
              const hit2 = val.match(re2);
              if (hit2 && hit2.length) { v[k] = val.replace(new RegExp(re.source, 'g'), n); hits += hit2.length; }
            }
          } else if (val && typeof val === 'object') walk2(val);
        }
      };
      walk2(j);
      if (!hits) return;
      try { backup(root, abs2); } catch { /* 备份失败也照写 */ }
      writeFileSync(abs2, JSON.stringify(j, null, 2) + '\n', 'utf8');
      out.files.push({ src: '.film/' + label, hits });
      out.total += hits;
    };
    bump('units.json', 'units.json');
    bump('generation.json', 'generation.json');
  } catch { /* 快照同步失败不影响改名本身 */ }
  if (out.total > 0) {
    logChange(root, {
      op: 'autoUnify', key: o, title: n, by: 'host', why: '以最近改动为准，自动统一',
      detail: o + ' -> ' + n + ' total=' + out.total + ' files=' + out.files.length,
    });
  }
  return out;
}
/**
 * **下游直写**：上游改动引起的下游过期，agent 可以直接写，不需要提案。
 *
 * 用户 2026-10-21 定的规则（宪法 二·五）：
 *   · 上游改了 → 下游过期：**可以直接改下游**（已授权）
 *   · 下游改了 → 上游要跟着改：**必须先问**（走 proposal）
 *
 * 但在这之前，agent 手里只有 `filmflow_propose` ⇒ 两个方向都被迫"提案+人点确认"，
 * 宪法写的那条授权**实际做不到**（用户 2026-10-22 追问时发现的）。
 * ⇒ 这个函数是那条授权的机械实现，判据是**硬条件**，不是让 agent 自己声明方向：
 *     节点现在处于 `stale`（= 它的上游被改过、它因此过期）才允许直写；
 *     否则一律拒绝，并让它去走提案。
 *
 * @param root 片子根
 * @param req `{ node, text, why }`
 * @returns `{ok, src, mode}`；不满足授权条件时抛错
 */
function applyDownstream(root, req) {
  const want = String(req?.node || '').trim();
  if (!want) throw new Error('要指定节点（编号 / key / 源文件）');
  const p = buildProject(root);
  /*
   * 自己找节点：`findNode` 是 agent 工厂里的闭包，模块级拿不到
   * （第一次写就是这么错的 —— 报 "findNode is not defined"）。
   * 这里按 key → 编号 → src → 标题 依次匹配，和工具里的顺序一致。
   */
  const all = [];
  const walkAll = (x) => {
    all.push(x);
    for (const c of x.children || []) walkAll(c);
    for (const c of x.content || []) walkAll(c);
  };
  for (const s of p.stages || []) walkAll(s);
  const norm = (v) => String(v || '').replace(/\\/g, '/').toLowerCase();
  const n =
    all.find((x) => x.key && String(x.key) === want)
    || all.find((x) => x.no !== undefined && String(x.no) === want)
    || all.find((x) => x.src && norm(x.src) === norm(want))
    || all.find((x) => x.src && norm(x.src).endsWith('/' + norm(want)))
    || all.find((x) => String(x.title || '') === want)
    || null;
  if (!n) throw new Error('找不到节点：' + want);
  if (!n.src) throw new Error('节点「' + (n.no || n.title) + '」没有声明源文件，写不了');
  /*
   * 表格节点（分镜脚本这类）**允许随时直写** —— 用户 2026-11-04：
   * 「分镜脚本添加很多东西是批量的，每一处都要用户手动确认的话很多时候根本点不完」。
   * 代价用三重护栏兜住：表头逐列校验、镜号唯一、整份落盘前自动备份。
   */
  const isTable = !!(n.shape && n.shape.kind === 'table');
  /*
   * ★ 列级写入（2026-11-26）：`columns:["画面内容"]` ⇒ 只接受那一列，
   *   其余列按镜号从旧文件搬回来。为什么不用提示词约束：实测「只改画面内容」
   *   那一遍，模型整份重写，把四行台词清空了。提示管不住，就让程序管。
   */
  let mergeNote = '';
  if (isTable && req && req.columns) {
    const curPath = join(root, ...String(n.src).split('/'));
    if (!existsSync(curPath)) throw new Error('这个节点还没有表：第一次写请整份交（不要带 columns）');
    const cur = readFileSync(curPath, 'utf8');
    const m = mergeColumns(cur, String(req.text ?? ''), req.columns, (n.shape && n.shape.columns) || []);
    if (!m.ok) throw new Error('列级写入失败：' + m.error);
    req = { ...req, text: m.text };
    mergeNote = m.note;
  }
  let tinfo = null;
  if (isTable) {
    let prevRows = 0;
    try {
      const cur0 = parseTable(readFileSync(join(root, ...String(n.src).split('/')), 'utf8'), n.shape);
      if (cur0) prevRows = cur0.groups.reduce((a, g) => a + ((g.rows || []).length), 0);
    } catch { /* 文件还不存在 → prevRows 0 */ }
    tinfo = checkTableWrite(n.shape, String(req?.text ?? ''), prevRows);
    if (!tinfo.ok) throw new Error(tinfo.error);
    tinfo.prevRows = prevRows;
  }
  /*
   * ★ **风格 / 内容分家**（2026-11-12 用户：「风格是风格，画面内容是画面内容，不相干也不该相干」）。
   *
   * 硬拦：画风节点（口径）里出现时间 / 地点 / 天气 / 光源这类**内容词** ⇒ 整份不写，报错告诉它该放哪。
   * 软提醒：画面内容里出现画风术语（赛璐璐 / 平涂 / 色调 …）⇒ 只提醒，不改数据。
   * 2026-12-09：分镜表里已经没有「画风」列（2026-12-02 取消），所以只查画面内容 + 画风节点正文；
   * 提醒语也从"挪回画风列"改成"挪到画风的「口径」节点"。
   */
  const styleNotes = [];
  {
    const text = String(req?.text ?? '');
    if (isTable) {
      let parsed = null;
      try { parsed = parseTable(text, n.shape); } catch { parsed = null; }
      const cols = Array.isArray(n.shape && n.shape.columns) ? n.shape.columns : [];
      const colOf = (key, re) => cols.find((c) => String(c.key) === key || re.test(String(c.label || '')));
      const lookCol = colOf('look', /画风/);
      const picCol = colOf('pic', /画面内容/);
      const noCol = colOf('no', /镜号/);
      const bad = [];
      for (const g of (parsed && parsed.groups) || []) {
        for (const row of g.rows || []) {
          const no = String((noCol && row[String(noCol.key)]) || '').trim();
          if (lookCol) {
            const w = styleContentWords(row[String(lookCol.key)]);
            if (w.length) bad.push('镜' + (no || '?') + ' 的画风列含「' + w.join('、') + '」');
          }
          if (picCol) {
            const w = contentStyleWords(row[String(picCol.key)]);
            if (w.length) styleNotes.push('镜' + (no || '?') + '：画面内容里出现画风词「' + w.join('、') + '」（内容只管画面，风格写在画风的「口径」节点里）');
          }
        }
      }
      if (bad.length) {
        throw new Error(
          '画风只能写**风格**，不能写内容 —— 命中：' + [...new Set(bad)].slice(0, 6).join('；') + '。\n'
          + '画风 = 媒介 + 画风 + 色相/冷暖倾向 + 质感（例：手绘赛璐璐风，低饱和冷调，硬边阴影与纸纹颗粒）。\n'
          + '时间 / 地点 / 天气 / 光源属于**画面内容**，写进「画面内容」列（例：夜色、白天、室内、路灯下）。',
        );
      }
    } else if (String(n.template || '') === 'look-one' || String(n.template || '') === 'look-text') {
      const w = styleContentWords(text);
      if (w.length) {
        throw new Error(
          '这一格是**画风**（只描述"看起来像什么"），不能写内容 —— 「' + w.join('、') + '」属于画面内容。\n'
          + '该写「深蓝紫冷调」，不该写「深蓝紫夜色」；时间、地点、天气、光源都不归画风管，它们写在分镜的「画面内容」里。',
        );
      }
    }
  }
  /*
   * ★ 授权判据：**它现在必须是因为上游改动而过期**。
   *   这不是"agent 说是这个方向"就算，而是宿主自己算出来的状态 —— 骗不了。
   */
  if (!isTable && n.stale !== 'stale') {
    throw new Error(
      '节点「' + (n.no || n.title) + '」现在不是"上游改过导致过期"的状态（stale=' + String(n.stale || 'none') + '）。'
      + '正文类节点的这种新改动要走 filmflow_propose 提案，等用户确认。'
      + '（表格节点可以直接写 —— 这类节点不受这条限制。）',
    );
  }
  const r = applyEdit(root, {
    src: n.src,
    line: n.line,
    whole: !!n.whole,
    title: n.title,
    kind: n.kind,
    via: n.via,
    text: String(req?.text ?? ''),
  });
  logChange(root, {
    op: 'applyDownstream', key: String(n.key || n.no || ''), title: String(n.title || ''),
    by: 'agent', why: String(req?.why || ''),
    detail: (tinfo ? '表格直写（' + tinfo.prevRows + ' → ' + tinfo.rows + ' 行）' : '上游改动引起的同步（已授权直写）') + ' → ' + String(n.src),
  });
  trace('[下游直写] ' + (n.no || n.title) + (tinfo ? '（表格 ' + tinfo.prevRows + '→' + tinfo.rows + ' 行）' : '') + ' ← ' + String(req?.why || ''));
  return {
    ok: true,
    src: n.src,
    mode: r.mode,
    node: String(n.title || n.no),
    /* 风格 / 内容分家的软提醒（内容里出现画风词）：只提示，不改数据 */
    styleNotes,
    /* 2026-11-09：表格变了但没重新分组 —— 把缺的镜号带回去，回执里点名（空白4 的 27 镜就是这么漏的） */
    ungrouped: (() => {
      try {
        if (!tinfo) return [];
        const rows0 = storyboardRows(root, n.decl || readDecl(join(root, DECL)).decl);
        const U0 = readUnits(root);
        const cov = new Set();
        for (const u of (U0.units || [])) for (const no of (u.covers || [])) cov.add(String(no));
        return rows0.map((x) => String(x.no)).filter((no) => no && !cov.has(no));
      } catch { return []; }
    })(),
    table: tinfo ? { rows: tinfo.rows, before: tinfo.prevRows, note: tinfo.note || '' } : null,
    merge: mergeNote,
    /* 画面体检（2026-11-25）：只算不拦，回执里报给 agent；null = 不是分镜表/没解析出表 */
    lint: (() => {
      try {
        /* 只体检**分镜表**：别的表格节点（人物表、剧情框架…）列语义不同，套这套判据会瞎报 */
        const sbLike = String(n.template || '') === 'storyboard' || /分镜/.test(String(n.title || ''));
        if (!isTable || !sbLike) return null;
        const got = lintStoryboardFor(root, n, String(req?.text ?? ''));
        /*
         * ★ 回归守卫（2026-11-26）：改写把台词行清掉。
         *
         * 现场：跑「画面加浓」那一遍，agent 重写了整张表，**四行「就一次」全没了**——
         * 它只盯着画面内容，把别的列当成自己的草稿重铺了一遍。
         * 台词是剧本原文，改画面时不该动它，所以这里直接报出来。
         */
        try {
          const said = (arr) => (arr || []).filter((r) => String(r && r.line || '').trim()).length;
          const before = said(tinfo && tinfo.prevRows);
          const now = said(tinfo && tinfo.rows);
          if (got && before > 0 && now < before) {
            got.warnings.push('这次改写把台词行从 ' + before + ' 减到 ' + now
              + ' —— 台词是剧本原文，改画面时不该动它（要动先改剧本）');
          }
        } catch { /* 比不了就不比 */ }
        return got;
      } catch { return null; }
    })(),
  };
}
/** 媒体生成服务（进程内单例）：资产库 + 任务队列。 */
const MEDIA = createMediaService({
  /*
   * AK 从凭据文件读，**每次生成时现读**（用户换了 key 不用重启）。
   * 路径跟 DSH_HOME 走；读不到就报"还没配置"，不让任务静默失败。
   */
  readKey: () => {
    try {
      /*
       * 凭据文件位置要**按顺序试**：
       *   1. FILMFLOW_CREDENTIALS（显式指定，最可靠）
       *   2. DSH_HOME/.credentials.yaml
       *   3. %USERPROFILE%/.dsh/.credentials.yaml
       * 实测踩过：进程里的 DSH_HOME 未必等于启动脚本里设的那个，
       * 只认第一个会读不到 key，任务报"还没配置"。
       */
      const candidates = [
        process.env.FILMFLOW_CREDENTIALS,
        process.env.DSH_HOME ? join(process.env.DSH_HOME, '.credentials.yaml') : '',
        process.env.USERPROFILE ? join(process.env.USERPROFILE, '.dsh', '.credentials.yaml') : '',
      ].filter(Boolean);
      for (const p of candidates) {
        try {
          const m = /PIPPIT_ACCESS_KEY:\s*(\S+)/.exec(readFileSync(p, 'utf8'));
          if (m) { trace('[媒体] AK 来自 ' + p); return m[1]; }
        } catch { /* 试下一个 */ }
      }
      trace('[媒体] 没找到 PIPPIT_ACCESS_KEY，试过：' + candidates.join(' | '));
      return '';
    } catch {
      return '';
    }
  },
  /*
   * 火山方舟的 key（ARK_API_KEY）。
   * 和上面小云雀那把**完全分开**：凭据文件里有哪把就走哪家，换 provider 不用改代码。
   */
  readArkKey: () => {
    try {
      const candidates = [
        process.env.FILMFLOW_CREDENTIALS,
        process.env.DSH_HOME ? join(process.env.DSH_HOME, ".credentials.yaml") : "",
        process.env.USERPROFILE ? join(process.env.USERPROFILE, ".dsh", ".credentials.yaml") : "",
      ].filter(Boolean);
      for (const p of candidates) {
        try {
          /* ⚠️ 别用 \S+ 抓 key：流式 refs 里 `ark-xxx,ARK_LLM_API_KEY: …` 连着写，
           * \S+ 会把结尾的逗号一起吞进去 ⇒ 方舟回 401「The API key format is incorrect」。
           * 2026-11-03 实测栽在这（行内生成第一次真跑就 401）。 */
          const m = /ARK_API_KEY\s*:\s*["']?([A-Za-z0-9_\-]+)/.exec(readFileSync(p, "utf8"));
          if (m) return m[1];
        } catch { /* 试下一个 */ }
      }
      return "";
    } catch {
      return "";
    }
  },
  /*
   * 豆包语音的 key（SPEECH_API_KEY）。
   * 音频生成走 openspeech.bytedance.com，**不认方舟的 ark- 前缀 key**（实测 401）；
   * 所以两把 key 分开读，环境变量 SPEECH_API_KEY 也可以。
   */
  readSpeechKey: () => {
    if (process.env.SPEECH_API_KEY) return String(process.env.SPEECH_API_KEY).trim();
    try {
      const candidates = [
        process.env.FILMFLOW_CREDENTIALS,
        process.env.DSH_HOME ? join(process.env.DSH_HOME, ".credentials.yaml") : "",
        process.env.USERPROFILE ? join(process.env.USERPROFILE, ".dsh", ".credentials.yaml") : "",
      ].filter(Boolean);
      for (const p of candidates) {
        try {
          const m = /SPEECH_API_KEY\s*:\s*["']?([A-Za-z0-9_\-]+)/.exec(readFileSync(p, "utf8"));
          if (m) return m[1];
        } catch { /* 试下一个 */ }
      }
      return "";
    } catch {
      return "";
    }
  },
  trace,
  concurrency: 1,
});
function structureOp(root, op) {
  const abs = join(root, DECL);

  /*
   * ★ 一步撤销：每次结构变更前，把整份 project.json 另存一份。
   *
   * 为什么不复用 .film/backups/：那边是**每次改写都存**（含正文保存），
   * 挑"最近一份"很容易撤到别的东西上去。这里只记**结构操作**前那一版，语义干净。
   */
  /*
   * ★ 撤销 / 重做：一个栈，不是单步（用户 2026-10-27：
   *   「把单撤销按钮改成现在主流软件那样的、可以反向撤销的两个按钮」）。
   *
   * 旧实现只存一份 structure-undo.json，撤一次就没了。现在：
   *   · 每次结构操作前，把当前 project.json 压进 undo 栈，并清空 redo 栈
   *   · undo：弹出 undo → 当前版本压进 redo
   *   · redo：弹出 redo → 当前版本压回 undo
   * 快照只记 project.json（结构）；正文不在这里回滚。
   */
  const histFile = join(root, '.film', 'structure-history.json');
  const readHist = () => {
    try {
      const h = JSON.parse(readFileSync(histFile, 'utf8'));
      return { undo: Array.isArray(h.undo) ? h.undo : [], redo: Array.isArray(h.redo) ? h.redo : [] };
    } catch { return { undo: [], redo: [] }; }
  };
  const writeHist = (h) => {
    h.undo = h.undo.slice(-50);
    h.redo = h.redo.slice(-50);
    writeFileSync(histFile, JSON.stringify(h), 'utf8');
  };
  const pushUndo = (snapshot) => {
    const h = readHist();
    h.undo.push(snapshot);
    h.redo = [];
    writeHist(h);
  };
  if (String(op?.type) === 'history') {
    const h = readHist();
    return { ok: true, type: 'history', undo: h.undo.length, redo: h.redo.length };
  }
  if (String(op?.type) === 'undo' || String(op?.type) === 'redo') {
    const wantUndo = String(op.type) === 'undo';
    const h = readHist();
    const from = wantUndo ? h.undo : h.redo;
    if (!from.length) throw new Error(wantUndo ? '没有可撤销的操作' : '没有可重做的操作');
    const snap = from.pop();
    try { JSON.parse(snap); } catch { throw new Error('历史快照不是合法 JSON，拒绝覆盖'); }
    const cur = readFileSync(abs, 'utf8');
    (wantUndo ? h.redo : h.undo).push(cur);
    writeHist(h);
    writeFileSync(abs, snap, 'utf8');
    return { ok: true, type: op.type, undo: h.undo.length, redo: h.redo.length };
  }
  let decl;
  try {
    decl = JSON.parse(readFileSync(abs, 'utf8'));
  } catch (e) {
    throw new Error('项目声明读不了，拒绝改结构：' + String((e && e.message) || e));
  }
  if (!Array.isArray(decl.stages)) throw new Error('project.json 里没有 stages 数组');

  const type = String(op?.type || '');
  const stages = decl.stages;
  const { all, dependents } = graphOf(stages);
  const keySet = new Set(all.map((x) => String(x.node.key)));

  if (String(op?.type) === 'clip') {
    /*
     * 剪辑节点开关（2026-12-04 用户：「剪辑节点不要一个新项目一建立一开就默认存在，
     * 应该从分镜脚本节点后面新建」）。
     *
     * 它原来是无条件挂在画布最右边的 UI 节点，没有声明 ⇒ 每个新片一开就有。
     * 现在改成**每部片自己决定**：project.json 里 `clip: true` 才挂，
     * 由画布上「分镜脚本」节点的 ＋ 菜单里那一项来开/关。
     * 不是节点，所以不进 stages、不给 agent 工具。
     */
    const on = op.value !== false;
    if (on) decl.clip = true; else delete decl.clip;
    const bak = backup(root, abs);
    writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
    logChange(root, {
      op: 'clip', key: 'clip', title: '剪辑节点', by: op.by || 'user', why: op.why || '',
      detail: on ? '打开剪辑节点' : '关掉剪辑节点',
    });
    return { ok: true, type: 'clip', on, backup: bak };
  }

  if (type === 'add') {
    const tplId = String(op.template || 'blank');
    const at = String(op.at || '');
    /*
     * ★ 一次 add 的全部合法性（R47 角色 / R53 依赖 / R52·R54·R56 身份 / R57 下位白名单）。
     *
     * 判据抽在 placementIssue 里，agent 提案路径 validateAddProposal 调的是同一个函数 ——
     * 菜单、提案、落盘只有一个口径，不会出现"这里能过、那里不能过"。
     * 这里是**唯一入口** —— 画布、agent 提案、骨架包全都走 structureOp add。
     */
    const ph = placementIssue(stages, readTemplates(), tplId, at, op.title, { internal: !!op.internal });
    if (!ph.ok) throw new Error(ph.error);
    const tpl = ph.tpl;
    const tplRole = ph.tplRole;
    const loc = ph.loc;
    /*
     * 一个主体只允许一个图片节点（用户 2026-11-05：「一般直接给一张三视图，所以不允许多个图片节点」）。
     * 不同装束/年龄 = 另一个主体节点，各自挂自己的图片节点。
     */
    if (String(tplId) === 'media-image' && loc && loc.node) {
      const has = ((loc.node.children || []).some((c) => String(c && c.template) === 'media-image'));
      if (has) throw new Error('「' + String(loc.node.title || '') + '」下面已经有一个图片节点了：一个主体只挂一个（三视图放一张）；不同装束/年龄请另建主体节点');
    }

    // 标题：显式给 > 模板默认标题
    /*
     * 单个角色：**标题就是人名**（2026-10-30 用户：名字要填在人物节点里，不要另起一个
     * 看起来像节点的东西）。没给标题时不要用模板名「单个角色」当标题 —— 那看着像占位符，
     * 用户还得再改一次；这里直接给一个一眼就知道要改的占位。
     */
    /*
     * 单个角色：标题**完全留空**（2026-11-02 用户：「不应该有一个叫做人名节点的节点，
     * 点人物节点的加号，下游自动新建一个看起来完全空白的节点，里面只填人物名字」）。
     * 空白标题 = 空白框，画布会立刻进入改名状态让人填名字。
     */
    /*
     * 元素主体（单个角色 / 单个场景 / 单个道具 / 单套画风）：**标题就是名字**。
     * 2026-12-08 用户：「这种具体代表元素主体的节点，必须或者说只能建立在容器节点下面」。
     * 2026-12-09 用户：「还是有多余的」—— 根因是建出来时用了模板名当标题
     * （画布上一堆「单个场景」「单个道具」的占位节点）。⇒ 和角色模块一样：
     * 标题**留空**，画布立刻进入改名让人填名字；空标题的 key 用固定前缀。
     */
    const ELEMENT_TPL = new Set(['character-module', 'scene-one', 'prop-one', 'look-one']);
    const ELEMENT_KEY = { 'character-module': 'p', 'scene-one': 'sc', 'prop-one': 'pr', 'look-one': 'lk' };
    const isElementTpl = ELEMENT_TPL.has(String(tplId));
    const fallbackTitle = isElementTpl ? '' : (tpl?.title || '新节点');
    const baseTitle = String(op.title || fallbackTitle).trim();
    // key 唯一：`角色` → `角色`，重名就 `角色-2`
    /*
     * key（内部标识）：标题空着的元素节点用 p/sc/pr/lk 前缀（p-2、sc-3…）；其余照旧按标题派生。
     * keyFromTitle('') 会回一个 'node'，所以这里必须先判空。
     */
    const emptyName = !String(baseTitle).trim() && isElementTpl;
    const slug = emptyName ? (ELEMENT_KEY[String(tplId)] || 'p') : (keyFromTitle(baseTitle) || tplId);
    let key = slug;
    for (let i = 2; keySet.has(key); i++) key = slug + '-' + i;

    /*
     * 产物路径：agent 自建节点可以指定（op.md），否则默认 `工艺/<key>.md`。
     * 被别的节点占用、落在 files glob 里、或不安全的路径 → 退回默认（见 safeMdRel 注释）。
     * 占用判断按小写比较（Windows 文件系统不区分大小写）。
     */
    const mdWant = safeMdRel(op.md);
    const mdKey = mdWant ? mdWant.toLowerCase() : '';
    const mdTaken = mdKey
      ? all.some((x) => (Array.isArray(x.node.md) ? x.node.md : []).some((m) => String(m).toLowerCase() === mdKey))
      : false;
    const mdInGlob = mdWant ? mdInsideFilesGlob(root, all, mdWant) : false;
    if (mdWant && mdTaken) trace('[结构] 产物路径已被占用，退回默认：' + mdWant);
    if (mdWant && !mdTaken && mdInGlob) trace('[结构] 产物路径落在文件型节点的目录里，退回默认：' + mdWant);
    const mdRel = (mdWant && !mdTaken && !mdInGlob) ? mdWant
      : (String(tplId) === 'character-module' ? ('工艺/角色/' + key + '/角色.md') : ('工艺/' + key + '.md'));
    if (mdWant && !mdTaken && !mdInGlob) trace('[结构] 自建节点产物路径：' + mdRel);
    const node = {
      key,
      title: baseTitle,
      /** 来自哪个模板（2026-10-29）：主从层校验靠它认"这个父是谁"，改名也不丢。 */
      template: String(tplId || ''),
      /** 层级角色：落盘保存，节点改名后合法性判断仍然成立（R47）。 */
      nodeRole: tplRole,
      doctrine: String(op.doctrine || tpl?.doctrine || '【任务】TBD —— 一句话说清这一步要产出什么。'),
      md: [mdRel],
    };
    /* 模板自带的 kind（aggregate/media）也带进节点：聚合节点正文整段显示在自己身上。 */
    if (tpl && tpl.kind) node.kind = String(tpl.kind);
    /*
     * 形态：显式 op.shape 优先（agent 自建节点时用），否则用模板的。
     * 只认四种；list/table/matrix 缺 fields/columns 就退回 text ——
     * 宁可显示成纯文本，也不因为形态写坏把内容吃掉。
     */
    {
      const wanted = (op.shape && typeof op.shape === 'object') ? op.shape : tpl?.shape;
      const shapeOk = (s) => {
        const k = String((s && s.kind) || '');
        if (!['text', 'list', 'table', 'matrix', 'select'].includes(k)) return false;
        if (k === 'list' || k === 'matrix') return Array.isArray(s.fields) && s.fields.length > 0;
        if (k === 'table') return Array.isArray(s.columns) && s.columns.length > 0;
        if (k === 'select') return Array.isArray(s.options) && s.options.length > 0;
        return true;
      };
      if (wanted && shapeOk(wanted)) node.shape = wanted;
      else if (wanted) trace('[结构] shape 不合法，退回 text：' + JSON.stringify(wanted).slice(0, 120));
    }
    /*
     * 文件型节点（一任务一文件）：不建单文件，靠 files glob 派生内容节点。
     * （剧本/采访提纲/提示词这类天然"一人一份/一镜一份"的节点）
     */
    if (tpl?.files) { node.files = [String(tpl.files)]; delete node.md; }
    /*
     * 容器节点（人物，2026-11-02 用户）：「人物节点本身框里不应该装任何东西」——
     * 它不写正文、也就没有产物文件；人名在它下游的人名节点里。
     */
    if (tpl?.noBody) { node.md = []; delete node.shape; }
    /* 参考资料：refs glob 落盘，画布据此列文件清单（只读，不建子节点）。 */
    if (tpl?.refs) node.refs = [String(tpl.refs)];
    /*
     * 媒体模板（图片/视频/音频）：媒体节点**没有正文文件**，
     * 生成配置放在 `media` 里，生成按钮由用户点（程序不自己发起）。
     */
    if (tpl?.kind === 'media') {
      node.kind = 'media';
      delete node.md;
      /*
       * 默认模型**按媒体类型给**（2026-10-28）：视频给 Seedance、图片给 Seedream、
       * 音频给 Doubao-音频生成（2026-10-28 接入后不再是空串）。
       */
      const mt = String(tpl.mediaType || 'image');
      const defaultModel = mt === 'video' ? 'Seedance_2.5'
        : (mt === 'image' ? 'seedream_5.0_pro' : 'seed-audio-1.5');
      node.media = {
        type: mt,
        model: String(tpl.model || defaultModel),
        prompt: '',
        ...(tpl.media || {}),
      };
    }

    /*
     * 2026-10-29：story/board 授权分组已撤，新节点不再写 `group`。
     * 老项目里的 group 字段保留兼容（没有代码再读写它）。
     */
    if (!loc) {
      /*
       * 顶层按流程档位插入（2026-12-07 用户定）：
       * 参考资料 → 内容层 → 画风 → 独立媒体 → 分镜 → 其它。
       * 同一档里新节点放在该档最后，不打断用户已有的相对顺序。
       */
      const myRank = flowRankOf(tplId);
      let at2 = stages.length;
      for (let i = 0; i < stages.length; i++) {
        const r = flowRankOf(templateIdOf(stages[i], readTemplates()));
        if (r > myRank) { at2 = i; break; }
      }
      stages.splice(at2, 0, node);
    } else {
      // 加在某个节点下面
      const parent = loc.node;
      parent.children = Array.isArray(parent.children) ? parent.children : [];
      parent.children.push(node);
      /*
       * 数据方向（用户 2026-10-21：数据流是双向的，方向由"谁读谁"决定）：
       *   feed='up'   → 新节点读父节点（分析型：事实层、认知层…）
       *   feed='down' → 父节点读新节点（注入型：模型节点 —— 提示词要参考它）
       */
      const feed = String(tpl?.feed || op.feed || 'up');
      if (feed === 'down') {
        // 父节点读**新节点**（模型节点就是这种：提示词要参考它）
        parent.dependsOn = Array.isArray(parent.dependsOn) ? parent.dependsOn : [];
        if (!parent.dependsOn.includes(key)) parent.dependsOn.push(key);
      } else {
        // 新节点读父节点（分析型：从父节点的内容里往外扒）
        node.dependsOn = [String(parent.key || '')];
      }
    }

    /*
     * ★ 图片节点自动认画风（2026-11-10 用户：「凡是 agent 按正常流程内建的图片节点都应该自动与风格
     *   建立联系，现在图片的风格里面什么都没有」）。
     *
     * 2026-12-07：**独立的视频节点也按同一规则读风格**（用户：「最多是像图片节点一样读风格」）。
     *
     * 规矩：图片/视频节点建出来就带三样 —— media.lookKey（引用哪个画风）、media.stylePrompt（画风口径
     * 的**快照**，方便看/改）、dependsOn←画风节点（连线 + 过期传播）。
     * 画风怎么认：全片只有一个「单套画风」就用它；有多个就不填（多套画风的片子要显式指定）。
     * 口径从画风节点的产物文件里取第一行正文（那行就是"媒介+画风+色调+质感"）。
     */
    {
      const mt = String(node.media?.type || '');
      if (String(node.kind || '') === 'media' && (mt === 'image' || mt === 'video')) {
        const looks = [];
        const walkLook = (l) => { for (const x of l || []) { if (!x) continue; if (String(x.template || '') === 'look-one') looks.push(x); walkLook(x.children); } };
        walkLook(decl.stages);
        if (looks.length === 1) {
          const lk = String(looks[0].key || '');
          if (lk && lk !== key) {
            const lookText = lookInfoOf(root, looks[0]).text;
            node.media = { ...(node.media || {}), lookKey: lk, stylePrompt: lookText };
            node.dependsOn = Array.isArray(node.dependsOn) ? node.dependsOn.map(String) : [];
            if (!node.dependsOn.includes(lk)) node.dependsOn.push(lk);
            trace('[结构] ' + (mt === 'video' ? '视频' : '图片') + '节点自动认画风：' + key + ' ← ' + lk + (lookText ? '（口径 ' + lookText.length + ' 字）' : '（画风还没写口径）'));
          }
        }
      }
    }

    const bak = backup(root, abs);
    /*
     * 建空的产物文件（有个标题，agent 才知道往哪儿写）；files 型节点跳过。
     * 角色模块（2026-12-08）特殊：一建出来就给一个 `## 身份` 空文字块，
     * 否则空文件解析不出 list（画布提示"不符合形态"），用户还得先点正文整份重写。
     */
    if (node.md && node.md.length) {
      const artAbs = join(root, mdRel);
      try {
        mkdirSync(dirname(artAbs), { recursive: true });
        if (!existsSync(artAbs)) {
          const head = '# ' + (baseTitle || (String(tplId) === 'character-module' ? key : '')) + '\n';
          writeFileSync(artAbs, head + (String(tplId) === 'character-module' ? '\n## 身份\n\n' : ''), 'utf8');
        }
      } catch (e) {
        throw new Error('产物文件建不了：' + String((e && e.message) || e));
      }
    }
    /*
     * 显式依赖（骨架包按标题解析后传进来）优先于 feed 自动依赖。
     * 骨架包就是靠这个把「视频提示词 ← 画风/外貌/上装/场景…」连起来的。
     */
    if (Array.isArray(op.dependsOn) && op.dependsOn.length) {
      const want = [...new Set(op.dependsOn.map(String).filter((k) => k && k !== key))];
      const known = want.filter((k) => keySet.has(k));
      const missing = want.filter((k) => !keySet.has(k));
      if (missing.length) trace('[结构] 依赖里有不存在的 key，已忽略：' + missing.join(','));
      if (known.length) node.dependsOn = known;
    }
    /*
     * ★ 生成节点的依赖必须对得上（R47）。
     *
     * 只卡"挂在哪"不够：视频生成挂顶层、依赖却写着剧本，照样是错的。
     * 规则（2026-11-02 起）：
     *   · 视频/图片生成：没给依赖 → 就空着建（依赖可空）；给了依赖 → 类型必须对；
     *   · 其它生成（音频）：没给依赖 → 自动接项目里现成的同类型提示词；接了不到就报错；
     *   · 显式给了但类型不对 → 一律拒绝 —— 不默默加一条它没写的依赖。
     */
    /*
     * ★ 分镜自动接上剧本（2026-11-10 用户：「分镜脚本的内容永远是按照剧本及其拆出来的东西写的，
     *   不要本末倒置了」）。只接一条线还不够，得让它**默认就有上游**：
     *   · 没显式给 dependsOn，项目里又有剧本 ⇒ 自动 dependsOn 剧本；
     *   · 显式给了、或者项目里根本没有剧本类节点（广告/纪录片/MV 那种）⇒ 不动。
     *   这样剧本一改，分镜立刻标过期 —— 倒过来写的手就慢了半拍。
     */
    if (String(tplId) === 'storyboard' && !(Array.isArray(node.dependsOn) && node.dependsOn.length)) {
      const scriptEntry = roleEntriesOf(stages)
        .find((e) => (/^(script)$/.test(String(e.node.template || '')) || /^(剧本)$/.test(String(e.title || ''))) && String(e.key) !== key);
      if (scriptEntry) {
        node.dependsOn = [String(scriptEntry.key)];
        trace('[结构] 分镜自动接上剧本：' + scriptEntry.key);
      }
      /*
       * 分镜也要读画风（2026-11-10）：画风口径改了，分镜「画风」列和 9 条视频提示词都可能对不上。
       * 连上就靠"过期"提醒人去核对；不连的话换画风是静默的。
       */
      const lookEntry = roleEntriesOf(stages).find((e) => String(e.node.template || '') === 'look-one');
      if (lookEntry && String(lookEntry.key) !== key) {
        node.dependsOn = Array.isArray(node.dependsOn) ? node.dependsOn.map(String) : [];
        if (!node.dependsOn.includes(String(lookEntry.key))) node.dependsOn.push(String(lookEntry.key));
      }
    }

    if (DEP_RULES[tplRole]) {
      const roleMap = roleByKeyOf(stages);
      const depKeys = (Array.isArray(node.dependsOn) ? node.dependsOn : []).map(String);
      const depRoles = depKeys.map((k) => roleMap.get(k)).filter(Boolean);
      const chk = checkDeps(tplRole, depRoles);
      if (!chk.ok) {
        const explicitGiven = Array.isArray(op.dependsOn) && op.dependsOn.length > 0;
        /*
         * 2026-11-02 用户：「让视频和图片生成节点不必有上游依赖」。
         * ⇒ 没给依赖就空着建（不自动接线、不报错），以后要给再补；
         *   显式给了但类型不对，仍旧拒绝 —— 允许依赖的类型表一个字没动。
         */
        if (!explicitGiven && OPTIONAL_DEP_ROLES.has(normalizeRole(tplRole))) {
          trace('[结构] ' + roleLabel(tplRole) + '未接依赖（视频/图片生成的依赖是可空的）');
        } else if (!explicitGiven) {
          const cand = autoWireDep(stages, tplRole, { preferredKey: loc ? String(loc.node.key || '') : '' });
          if (cand) {
            node.dependsOn = [cand.key];
            trace('[结构] ' + roleLabel(tplRole) + '自动接上依赖：' + cand.key + '（' + cand.title + '）');
          } else {
            throw new Error(chk.error + '。先在项目里建一个' + chk.label + '节点，或把它挂在' + chk.label + '下面。');
          }
        } else {
          throw new Error(
            chk.error + '（你给的依赖是：' + depKeys.join('、') + '）。'
            + '把 dependsOn 改成' + chk.label + '节点的 key，或者不传 dependsOn 让程序自动接。',
          );
        }
      }
    }
    pushUndo(readFileSync(abs, 'utf8'));  // 撤销快照（放在 renumber 之前 = 原样保存上一版）
    renumber(decl.stages);  // 显示编号按位置重算；key 不动 ⇒ 依赖、同步记录全不受影响
    writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
    logChange(root, { op: type, key, title: baseTitle, by: op.by || 'user', why: op.why || '', detail: '模板 ' + tplId + ' → ' + mdRel });
    /*
     * ★ 下挂组自动建（2026-11-10 用户：「人物/世界观等节点应该建立在剧本的下面，
     *   且是自动的（当然提案机制不变）」）。
     *
     * 模板用 `autoChildren` 声明这一组。建这个节点时一并铺开 —— 用户还是只确认一次，
     * 但确认完看到的是「剧本 + 挂在它下面的人物/世界观」，不是一个光秃秃的剧本。
     * 骨架包自己铺整棵树（applyPackTree，by='pack'）时跳过，否则会和树里的显式节点撞成两份。
     */
    const autoKids = (String(op.by || '') === 'pack' || op.noAuto)
      ? []
      : (Array.isArray(tpl?.autoChildren) ? tpl.autoChildren.filter(Boolean) : []);
    /*
     * 自动下挂只补缺，不重复建（2026-11-10 用户：「再建分镜脚本节点后不会再重新多建重复的人物节点吧」）。
     * 判据：项目里已经有同模板同标题的节点 ⇒ 跳过。所以第二次建剧本、或者在已经有人物的片子里
     * 建剧本，都不会长出「人物-2」「人物-3」。
     */
    const tplOf = (id) => readTemplates().find((t) => String(t?.id) === String(id));
    const existing = new Set();
    {
      const walk = (l) => { for (const n of l || []) { if (!n) continue; existing.add(String(n.template || '') + '|' + String(n.title || '')); walk(n.children); } };
      walk(decl.stages);
    }
    const autoMade = [];
    /*
     * 元素框（2026-12-10 用户定）：建框时就把预设节点铺好 —— 图片一个、音频一个、文字若干
     * （身份/外貌/…）。框里的节点是**普通节点**，各自能改能删能被单独引用；这里只是"预先摆好"。
     * `autoChildren` 因此支持 `{tpl,title}` 对象形式（能带标题、能按框名落到自己的目录）。
     */
    const frameTpl = /^frame-/.test(String(tplId || ''));
    const frameGroup = frameTpl ? String({ 'frame-character': '角色', 'frame-look': '画风', 'frame-scene': '场景', 'frame-prop': '道具' }[String(tplId)] || '元素') : '';
    for (const rawKid of autoKids) {
      const kid = typeof rawKid === 'string' ? String(rawKid) : String((rawKid && (rawKid.tpl || rawKid.template)) || '');
      if (!kid) continue;
      let kidTitle = (typeof rawKid === 'object' && rawKid && rawKid.title)
        ? String(rawKid.title)
        : String(tplOf(kid)?.title || '');
      /*
       * 角色模块（2026-12-08）：图片/音频是**每个模块自己的**固定子节点，
       * 不能按"全片已有一个图片节点"跳过 —— 每个角色都要有自己那张参考图。
       * 标题按人名取（「唐老板·参考图」「唐老板 音色」），没有名字时回退成「参考图/音色」。
       */
      /*
       * 「每个父节点自己一份」的子节点：角色模块的图片/音色；单套画风的「口径」和参考图
       * （两套画风各有一份口径，不能按"全片已有一个"跳过）。元素框天然也是"每个框自己一份"。
       */
      const perParentKid = frameTpl || kid === 'media-image' || kid === 'media-audio'
        || (String(tplId) === 'look-one' && kid === 'look-text');
      if (perParentKid && String(tplId) === 'character-module') {
        const nm = String(baseTitle || '').trim();
        kidTitle = kid === 'media-image' ? (nm ? nm + '·参考图' : '参考图') : (nm ? nm + ' 音色' : '音色');
      }
      if (!perParentKid && existing.has(kid + '|' + kidTitle)) {
        trace('[结构] 下挂节点已存在，跳过：' + kidTitle);
        continue;
      }
      /* 框里的文字节点各自一个文件，按「分组/框名/标题」分目录，免得两个人都有 `工艺/身份.md` */
      const kidMd = (frameTpl && (kid === 'blank' || kid === 'frame-text'))
        ? ('工艺/' + frameGroup + '/' + String(key || '') + '/' + (safeModuleName(kidTitle) || '文字') + '.md')
        : '';
      try {
        const r = structureOp(root, {
          type: 'add',
          at: key,
          template: kid,
          ...(kidTitle ? { title: kidTitle } : {}),
          ...(kidMd ? { md: kidMd } : {}),
          /* 框的预设成员 / 模块的固定成员是内部铺的，不走用户可建白名单 */
          ...(frameTpl || (perParentKid && String(tplId) === 'character-module') ? { internal: true } : {}),
          by: op.by || 'user',
          why: '随「' + baseTitle + '」自动下挂',
        });
        autoMade.push(String(r.key));
        existing.add(kid + '|' + kidTitle);
      } catch (e) {
        trace('[结构] 下挂节点建不了 ' + kid + '：' + String((e && e.message) || e));
      }
    }
    if (autoMade.length) trace('[结构] 「' + baseTitle + '」自动下挂：' + autoMade.join('、'));
    return { ok: true, type, key, title: baseTitle, template: tplId, md: mdRel, backup: bak, children: autoMade };
  }

  if (type === 'delete') {
    const key = String(op.key || '');
    const loc = locateNodeLoose(stages, key);
    if (!loc) throw new Error('没有这个节点：' + key);
    /*
     * 角色模块（2026-12-09 用户）：「一个人物的所有信息都包括在人物模块内，且应该是一体的，
     * 不能单独删除，比如参考图模块或者音频模块」。图片/音色是固定成员，删模块才会跟着走。
     */
    {
      const hit = all.find((x) => String(x.node && x.node.key) === key);
      const parentTpl = String((hit && hit.parent && hit.parent.template) || '');
      if (parentTpl === 'character-module' && /^media-/.test(String(loc.node.template || ''))) {
        throw new Error('角色模块里的图片/音色是固定成员，不能单独删；要换图/换音色请用节点上的按钮');
      }
    }
    /*
     * ★ 子节点不算"别人在用它"（2026-11-11 用户截图报的 bug）。
     *
     * 删「a室」时，它下面的「a室-参考图」dependsOn 父节点（feed='up' 的自动依赖），
     * 于是被当成"有 1 个节点依赖它，不能删" ⇒ 整批删不掉。
     * 但子节点是**结构性依赖**：父节点一删，子节点跟着没了，不存在"悬空"问题。
     * ⇒ 依赖检查只算**子树之外**的节点；子树内的跟着一起删。
     */
    const desc = new Set();
    {
      const walkDesc = (n) => {
        for (const c of n.children || []) {
          if (!c) continue;
          desc.add(String(c.key || ''));
          walkDesc(c);
        }
      };
      walkDesc(loc.node);
    }
    const users = (dependents.get(key) || []).filter((k) => k !== key && !desc.has(String(k)));
    if (users.length && !op.force) {
      throw new Error(
        '有 ' + users.length + ' 个节点依赖它（' + users.join('、') + '），不能直接删。'
        + '先改掉那边的依赖，或者确认后带 force 再删。',
      );
    }
    const bak = backup(root, abs);
    const [removed] = loc.list.splice(loc.index, 1);
    /*
     * ★ force 删除时，把下游的依赖**改接到被删节点自己的上游**（用户 2026-10-22）。
     *
     * 为什么不能只删了事：删掉「④ 生成音频提示词」后，⑤ 原本 dependsOn: k4 就悬空了，
     * 过期判定会静默失灵（它的上游永远"没变"）。④ 的上游是 ③ 分镜脚本 ⇒ ⑤ 改依赖 ③。
     * 只有这么接，"删掉中间一环"才不留裂缝。
     */
    {
      const gone = String(removed?.key || key);
      const up = Array.isArray(removed?.dependsOn)
        ? removed.dependsOn.map(String).filter((d) => d !== gone)
        : [];
      if (users.length) {
        const fix = (n) => {
          if (Array.isArray(n.dependsOn)) {
            const hit = n.dependsOn.some((d) => String(d) === gone);
            if (hit) {
              const rest = n.dependsOn.map(String).filter((d) => d !== gone);
              n.dependsOn = [...new Set([...rest, ...up])].filter((d) => d && d !== String(n.key));
              if (!n.dependsOn.length) delete n.dependsOn;
            }
          }
          for (const c of n.children || []) fix(c);
        };
        for (const s of decl.stages) fix(s);
      }
    }
    pushUndo(readFileSync(abs, 'utf8'));  // 撤销快照（放在 renumber 之前 = 原样保存上一版）
    renumber(decl.stages);  // 显示编号按位置重算；key 不动 ⇒ 依赖、同步记录全不受影响
    writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
    logChange(root, {
      op: type,
      key,
      title: String(removed?.title || ''),
      by: op.by || 'user',
      why: op.why || '',
      detail: users.length ? '强制删（下游：' + users.join('、') + '）' : '删除了这个节点',
    });
    /*
     * ★ 删节点 = 删对应的元素（2026-11-11 用户：「那肯定是 A 啊，完全同步」）。
     *
     * 以前只有单向：删元素 → 节点跟着走（dropElementNodes），
     * 删节点 → 元素留在库里。后果：那个孤儿元素下次同步时被按名字认领到同名节点上，
     * 同一张画风图于是被挂两遍（提示词里 @图片1 / @图片2 一模一样）。
     * ⇒ 两套账永远一起走：被删的子树里，凡是主体节点的，元素 + 绑定一起删。
     *   图片文件不动（还在素材库里），要再绑随时绑。
     */
    let droppedEls = 0;
    try {
      const goneKeys = new Set([String(loc.node.key || key)]);
      for (const k of desc) if (k) goneKeys.add(String(k));
      const rfs = readRefs(root);
      const gone = [];
      const keep = [];
      for (const el of rfs.elements || []) {
        const link = [String(el.nodeId || ''), String(el.base || '')];
        if (link.some((x) => x && goneKeys.has(x))) { gone.push(el); continue; }
        keep.push(el);
      }
      if (gone.length) {
        rfs.elements = keep;
        for (const el of gone) { if (rfs.binding) delete rfs.binding[String(el.id)]; }
        writeRefs(root, rfs); clearProjectCache();
        droppedEls = gone.length;
        trace('[删节点同步元素] ' + [...goneKeys].join('/') + ' → 删了 ' + gone.length + ' 个元素（' + gone.map((x) => x.name).join('、') + '）');
      }
    } catch (e) {
      trace('[删节点同步元素失败] ' + String((e && e.message) || e));
    }
    return { ok: true, type, key, title: String(removed?.title || ''), backup: bak, removedDependents: users, removedElements: droppedEls };
  }

  if (type === 'rename') {
    const key = String(op.key || '');
    const loc = locateNodeLoose(stages, key);
    if (!loc) throw new Error('没有这个节点：' + key);
    const title = String(op.title || '').trim();
    if (!title) throw new Error('标题不能为空');
    const bak = backup(root, abs);
    const before = String(loc.node.title || '');
    loc.node.title = title;
    pushUndo(readFileSync(abs, 'utf8'));  // 撤销快照（放在 renumber 之前 = 原样保存上一版）
    renumber(decl.stages);  // 显示编号按位置重算；key 不动 ⇒ 依赖、同步记录全不受影响
    writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
    logChange(root, { op: type, key, title, by: op.by || 'user', why: op.why || '', detail: before + ' → ' + title });
    /*
     * 真节点改名同样自动统一：用户说"无论后改的是成品节点还是下游节点里的伪节点"，
     * 这条规则对两边一视同仁（不需要用户再点确认）。
     */
    const unified2 = autoUnify(root, before, title, '');
    /*
     * ★ 主体节点改名 ⇒ 元素库里那条跟着改（2026-11-11：2.1 的标题改成「赛博朋克动漫插画风」，
     *   元素库还叫「赛博朋克动漫」，于是播种器认不出是同一套画风，又建了一个重复节点）。
     *   `base`（= 节点的 key）**不动** —— 图片节点的 lookKey 依赖它，改了出图就对不上参考图。
     */
    try {
      const tplId = String(templateIdOf(loc.node, readTemplates()) || '');
      if (/^(look-one|character-module|scene-one|prop-one)$/.test(tplId)) {
        const rfs = readRefs(root);
        const el = (rfs.elements || []).find(
          (x) => String(x.base || '') === key || String(x.nodeId || '') === key || refNameKey(x.name || '') === refNameKey(before),
        );
        if (el && String(el.name) !== title) {
          el.name = title;
          writeRefs(root, rfs); clearProjectCache();
          trace('[改名同步元素] ' + String(el.base || key) + ' → ' + title);
        }
      }
    } catch { /* 元素库同步失败不影响改名本身 */ }
    return { ok: true, type, key, before, title, backup: bak, autoUnified: unified2 };
  }

  /*
   * 改「文件里一个小节的标题」—— 伪节点的改名走这里（用户 2026-10-22）。
   *
   * 伪节点（人物下面的人名、世界观下面的每条设定）**不是 decl 里的节点**，没有 key，
   * 所以 rename 打过去等于空 key ⇒ 宿主报「没有这个节点」⇒ 客户端 reload ⇒ **看起来改完又变回去**。
   * 它们真实的家是 src 文件里的那一行 ## 标题。
   * ⇒ 按 src + 原标题找到那一行，只换标题文字，别的行一律不动（改前备份、留痕）。
   */
  /*
   * 把一个旧名字在**全片已声明文件**里统一换成新名字（用户 2026-10-22：
   * 「人物名字改了后其他层没有同步」）。
   *
   * 为什么归宿主：改名是**确定性替换**，不需要判断 —— 正是"能做确定性的绝不交给 agent"。
   * 每个文件改前备份、改后留痕，返回每个文件替换了几处。
   */
  /*
   * 改媒体节点的**配置**（提示词/模型/分辨率/时长…）—— 不触发生成。
   *
   * 用户 2026-10-22：「程序有填入提示词的权限，没请求生成的权限，确认生成由用户手动点击」。
   * ⇒ agent 能走这个 op 把提示词写进去，但**碰不到** startJob。
   */
  if (type === 'setMedia') {
    const key = String(op.key || '');
    const loc = locateNodeLoose(stages, key);
    if (!loc) throw new Error('没有这个节点：' + key);
    const n = loc.node;
    if (String(n.kind || '') !== 'media') throw new Error('「' + (n.title || key) + '」不是媒体节点');
    const f = op.fields || {};
    /*
     * 2026-11-10 用户：「图片节点也采用相同的模式：提示词框上面单独加一个风格提示词框，
     * 画风的提示词全部填那里；同时风格参考图也自动丢进去，引用该画风的节点和画风连上线。」
     * ⇒ media 里多两个字段：stylePrompt（风格口径）、lookKey（引用哪个画风节点）。
     */
    /*
     * refAudios（2026-12-02）：「参考音频」和参考图同构 —— 是这次生成的**输入**，
     * 存成相对路径数组；只有 Seed Audio 1.5（方舟）会在提交时把它内联进 content。
     * 单独处理（数组，不能走下面的 String(v) 分支）。
     */
    const allowed = ['type', 'model', 'prompt', 'stylePrompt', 'lookKey', 'resolution', 'ratio', 'durationSec', 'count', 'seed'];
    const media = { ...(n.media || {}) };
    const changed = [];
    if (f.refAudios !== undefined) {
      const list = Array.isArray(f.refAudios) ? f.refAudios : [];
      const clean = [];
      for (const p of list) {
        const s = String(p || '').replace(/\\/g, '/');
        if (!s || s.includes('..')) continue;
        if (!/\.(mp3|wav)$/i.test(s)) continue;   /* 方舟只收 mp3/wav */
        if (!clean.includes(s)) clean.push(s);
      }
      media.refAudios = clean.slice(0, 3);
      changed.push('refAudios');
    }
    for (const k of allowed) {
      if (f[k] === undefined) continue;
      const v = f[k];
      media[k] = k === 'durationSec' || k === 'count' || k === 'seed' ? Number(v) : String(v);
      changed.push(k);
    }
    if (!changed.length) return { ok: true, type, key, changed: [] };
    /*
     * 引用了画风就把它连进依赖（画布上会长出一条线，且画风一改这里就标过期）：
     *   · 显式给了 lookKey 就用它；
     *   · 没给但全片只有一个「单套画风」⇒ 自动认它（多套画风的片子必须显式指定）。
     */
    let lookKey = String(f.lookKey || media.lookKey || '');
    if (!lookKey) {
      const looks = [];
      const walkLook = (l) => { for (const x of l || []) { if (!x) continue; if (String(x.template || '') === 'look-one') looks.push(x); walkLook(x.children); } };
      walkLook(decl.stages);
      if (looks.length === 1) lookKey = String(looks[0].key || '');
    }
    if (lookKey) {
      media.lookKey = lookKey;
      n.dependsOn = Array.isArray(n.dependsOn) ? n.dependsOn.map(String) : [];
      if (!n.dependsOn.includes(lookKey)) { n.dependsOn.push(lookKey); changed.push('dependsOn←' + lookKey); }
    }
    n.media = media;
    const bak = backup(root, abs);
    writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
    logChange(root, {
      op: type, key, title: String(n.title || ''), by: op.by || 'agent', why: op.why || '',
      detail: '改了 ' + changed.join('/'),
    });
    return { ok: true, type, key, changed, backup: bak };
  }

  if (type === 'replaceName') {
    const oldName = String(op.old || '');
    const newName = String(op.new || '');
    if (!oldName || !newName) throw new Error('old / new 都要给');
    if (oldName === newName) return { ok: true, type, files: [], total: 0 };
    const touched = [];
    const seen = new Set();
    let total = 0;
    const walk = (n) => {
      for (const g of [].concat(n.md || [], n.files || [], n.out || [])) {
        const rel = String(g).replace(/\\/g, '/');
        if (seen.has(rel)) continue;
        seen.add(rel);
        const abs2 = join(root, ...rel.split('/'));
        if (!existsSync(abs2)) continue;
        let body = '';
        try { body = readFileSync(abs2, 'utf8'); } catch { continue; }
        if (!body.includes(oldName)) continue;
        /*
         * op.whole = 只在**独立名字**处替换（"以最近改动为准"会用到）。
         * 中文名可能只有一两个字（如「林」），无脑替换会连「森林/丛林」一起改。
         * 规定：old 前后紧挨着另一个汉字/字母数字时，不算独立名字，跳过。
         */
        let hits = 0;
        let out2 = body;
        if (op.whole) {
          const esc = oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const re = new RegExp('(?<![\\u4e00-\\u9fa5A-Za-z0-9])' + esc + '(?![\\u4e00-\\u9fa5A-Za-z0-9])', 'g');
          hits = (body.match(re) || []).length;
          if (!hits) continue;
          out2 = body.replace(re, newName);
        } else {
          hits = body.split(oldName).length - 1;
          out2 = body.split(oldName).join(newName);
        }
        backup(root, abs2);
        writeFileSync(abs2, out2, 'utf8');
        touched.push({ src: rel, hits });
        total += hits;
      }
      for (const c of n.children || []) walk(c);
    };
    for (const s of decl.stages) walk(s);
    /*
     * `all: true` —— 连**孤儿文件**一起扫（节点删了、文件还在片子里）。
     * 实测：删掉「剧情框架」节点后，`设定/剧情框架.md` 里还剩 18 处旧名，
     * 按声明扫根本看不到它 ⇒ 用户会说"还是没同步"。
     */
    if (op.all) {
      const findAll = (dir) => {
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
          if (ent.name.startsWith('.')) continue;
          const abs2 = join(dir, ent.name);
          if (ent.isDirectory()) { findAll(abs2); continue; }
          if (!/\.(md|txt)$/i.test(ent.name)) continue;
          const rel2 = abs2.slice(root.length + 1).replace(/\\/g, '/');
          if (seen.has(rel2)) continue;
          seen.add(rel2);
          let bodyAll = '';
          try { bodyAll = readFileSync(abs2, 'utf8'); } catch { continue; }
          if (!bodyAll.includes(oldName)) continue;
          const hits = bodyAll.split(oldName).length - 1;
          backup(root, abs2);
          writeFileSync(abs2, bodyAll.split(oldName).join(newName), 'utf8');
          touched.push({ src: rel2, hits });
          total += hits;
        }
      };
      findAll(root);
    }
    if (total > 0) {
      logChange(root, {
        op: type, key: oldName, title: newName, by: op.by || 'user', why: op.why || '',
        detail: oldName + ' -> ' + newName + ' total=' + total + ' files=' + touched.length,
      });
    }
    return { ok: true, type, files: touched, total };
  }

  /*
   * 改「文件里一个小节的标题」—— 伪节点的改名走这里（用户 2026-10-22）。
   *
   * 伪节点（人物下面的人名、世界观下面的每条设定）**不是 decl 里的节点**，没有 key，
   * 所以 rename 打过去等于空 key => 宿主报「没有这个节点」=> 客户端 reload => 看起来改完又变回去。
   * 它们真实的家是 src 文件里的那一行 `## 标题`。
   */
  if (type === 'renameSection') {
    const srcRel = String(op.src || '').replace(/\\/g, '/');
    const oldTitle = String(op.title || '').trim();
    const newTitle = String(op.newTitle || '').trim();
    if (!srcRel) throw new Error('缺少 src（不知道该改哪个文件）');
    if (!oldTitle || !newTitle) throw new Error('原标题和新标题都要给');
    if (oldTitle === newTitle) return { ok: true, type, changed: false, reason: '名字没变' };
    const target = join(root, ...srcRel.split('/'));
    if (!existsSync(target)) throw new Error('文件不存在：' + srcRel);
    const text = readFileSync(target, 'utf8');
    const ls = text.split(/\r?\n/);
    const hit = ls.findIndex((l) => {
      const m = l.match(/^(#{1,6})\s+(.*)$/);
      return !!m && m[2].trim() === oldTitle;
    });
    if (hit < 0) throw new Error('这个文件里没有标题为「' + oldTitle + '」的小节：' + srcRel);
    const lv = (ls[hit].match(/^(#{1,6})/) || [, '##'])[1];
    const bak = backup(root, target);
    ls[hit] = lv + ' ' + newTitle;
    writeFileSync(target, ls.join('\n'), 'utf8');
    logChange(root, {
      op: type, key: srcRel, title: newTitle, by: op.by || 'user', why: op.why || '',
      detail: oldTitle + ' -> ' + newTitle,
    });

    /* 改完顺手扫一遍还有哪些文件里留着旧名（只扫，不擅自改） */
    const leftOld = [];
    const seen = new Set();
    const scan = (n) => {
      for (const g of [].concat(n.md || [], n.files || [], n.out || [])) {
        const rel2 = String(g).replace(/\\/g, '/');
        if (seen.has(rel2)) continue;
        seen.add(rel2);
        const abs2 = join(root, ...rel2.split('/'));
        if (!existsSync(abs2)) continue;
        let body2 = '';
        try { body2 = readFileSync(abs2, 'utf8'); } catch { continue; }
        const hits = body2.split(/\r?\n/).filter((l) => l.includes(oldTitle)).length;
        if (hits > 0) leftOld.push({ src: rel2, hits });
      }
      for (const c of n.children || []) scan(c);
    };
    for (const s of decl.stages) scan(s);

    /*
     * ★ 自动统一（用户 2026-10-22 的要求："程序自己具备自动统一的功能"）。
     * 改完这个小节标题，立刻把其它文件里同一个名字也换掉 —— 不再等用户点确认。
     */
    const unified = autoUnify(root, oldTitle, newTitle, srcRel);

    return { ok: true, type, src: srcRel, before: oldTitle, title: newTitle, backup: bak, leftOld, autoUnified: unified };
  }
  /*
   * appendSection：给「一个角色一个模块」加一个文字块（2026-12-08 原型）。
   *
   * 角色模块的正文是一个 md 文件，文字块 = 文件里的 `## 标题` 小节。
   * 用户在画布上点「＋块」时，这里只往文件末尾补一个小节，内容留空让他点进去写 ——
   * 不建节点、不动 project.json 结构（所以不进 stages、不参与依赖）。
   */
  if (type === 'appendSection') {
    const key = String(op.key || '');
    const loc = locateNodeLoose(stages, key);
    if (!loc) throw new Error('没有这个节点：' + key);
    const node = loc.node;
    const rel = String((Array.isArray(node.md) ? node.md[0] : '') || '').replace(/\\/g, '/');
    if (!rel) throw new Error('这个节点没有正文文件，加不了文字块');
    const target = join(root, ...rel.split('/'));
    if (!existsSync(target)) throw new Error('正文文件还不存在：' + rel);
    const before = readFileSync(target, 'utf8');
    /* 名字去重：新文字块 / 新文字块-2 / …（文件名里已有同名小节就换下一个） */
    const used = new Set(
      before.split(/\r?\n/)
        .map((l) => { const m = l.match(/^#{1,6}\s+(.*)$/); return m ? m[1].trim() : ''; })
        .filter(Boolean),
    );
    const base = String(op.title || '新文字块').trim() || '新文字块';
    let name = base;
    for (let i = 2; used.has(name); i++) name = base + '-' + i;
    const bak = backup(root, target);
    const out = before.replace(/\s+$/, '') + '\n\n## ' + name + '\n\n';
    writeFileSync(target, out, 'utf8');
    logChange(root, {
      op: type, key, title: String(node.title || key), by: op.by || 'user', why: op.why || '',
      detail: rel + ' §' + name,
    });
    return { ok: true, type, key, section: name, src: rel, backup: bak };
  }

  if (type === 'move') {
    const key = String(op.key || '');
    const loc = locateNodeLoose(stages, key);
    if (!loc) throw new Error('没有这个节点：' + key);
    {
      const hit = all.find((x) => String(x.node && x.node.key) === key);
      const parentTpl = String((hit && hit.parent && hit.parent.template) || '');
      if (parentTpl === 'character-module' && /^media-/.test(String(loc.node.template || ''))) {
        throw new Error('角色模块里的图片/音色位置是固定的');
      }
    }
    const dir = String(op.dir || 'up');
    const i = loc.index;
    const j = dir === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= loc.list.length) return { ok: true, type, key, moved: false, reason: '已经在' + (dir === 'up' ? '最前' : '最后') };
    const bak = backup(root, abs);
    const [n] = loc.list.splice(i, 1);
    loc.list.splice(j, 0, n);
    /*
     * 顶层的先后由流程档位决定（2026-12-07 用户选「画布自动按类别排」）：
     * 跨档移动 = 无效，节点会在自己那一档里挪不动；同档内 ↑↓ 照常。
     */
    if (loc.list === decl.stages) {
      const rk = (x) => flowRankOf(templateIdOf(x, readTemplates()));
      decl.stages.sort((a, b) => rk(a) - rk(b));   // V8 的 sort 稳定，同档内的相对顺序不变
    }
    pushUndo(readFileSync(abs, 'utf8'));  // 撤销快照（放在 renumber 之前 = 原样保存上一版）
    renumber(decl.stages);  // 显示编号按位置重算；key 不动 ⇒ 依赖、同步记录全不受影响
    writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
    logChange(root, { op: type, key, title: String(n.title || ''), by: op.by || 'user', why: op.why || '', detail: '移到第 ' + (j + 1) + ' 位' });
    return { ok: true, type, key, moved: true, to: j, backup: bak };
  }

  /*
   * expand：把一个节点按**文件**展开成子节点（"一段提示词一个节点"）。
   *
   * 用户 2026-10-21：「一段提示词一个单独的节点」「一切皆可拆为模板」。
   * 现在 ⑤ 那一步的产物是 `视频提示词/v*.txt`（31 个）+ `b*.txt`（27 个）——
   * 每个文件本来就是一段独立的提示词，展开成子节点之后：
   *   · 每段可以单独改、单独过期、单独重跑
   *   · 「画风 / 模型」这类共享节点挂在下游，改一次就同步到每一段
   *
   * 幂等：已经以同一个 `md` 存在的子节点不重复建。
   */
  if (type === 'expand') {
    const key = String(op.key || '');
    const loc = locateNodeLoose(stages, key);
    if (!loc) throw new Error('没有这个节点：' + key);
    const parent = loc.node;
    const glob = String(op.glob || '');
    if (!glob) throw new Error('要给我一个 glob（比如 视频提示词/v*.txt）');

    const files = (() => {
      /*
       * ⚠️ `resolveGlob().files` 只是**预览**（前几个），全部文件在 `.all` 里；
       *    而且 `.all` 只有文件名，不含目录部分 ⇒ 这里自己拼回相对路径。
       */
      const norm = glob.replace(/\\/g, '/');
      const cut = norm.lastIndexOf('/');
      const dirPart = cut >= 0 ? norm.slice(0, cut) : '';
      const r = resolveGlob(root, glob);
      const names = (r.all && r.all.length ? r.all : r.files) || [];
      return names.map((n) => (dirPart ? dirPart + '/' + n : String(n)));
    })();
    if (!files.length) throw new Error('这个 glob 一个文件都没匹配到：' + glob);

    /*
     * ⚠️ 这些文件**通常已经是内容节点**了。
     *
     * 实测（2026-10-21，真实片子）：⑤ 的 `files: 视频提示词/v*.txt` 已经由
     * `buildContent` 生成了 58 个**内容节点**（每个文件一个、`src` 指到它）——
     * 也就是说"一段提示词一个节点"**本来就已经成立** ✓
     * ⇒ 再展开一遍只会得到一堆重复的 children ✗
     *
     * 判据必须从**声明**推（`md` / `files` / `out` 三个 glob 字段）：
     * content 节点是运行时派生的，decl 里根本没有 `content` 这个键 ——
     * 我第一版就是读的 `parent.content`，结果一个都没挡住（实测 created=31）。
     */
    const declaredFiles = (g) => {
      const norm = String(g).replace(/\\/g, '/');
      const cut = norm.lastIndexOf('/');
      const dirPart = cut >= 0 ? norm.slice(0, cut) : '';
      const rr = resolveGlob(root, String(g));
      const names = (rr.all && rr.all.length ? rr.all : rr.files) || [];
      return names.map((n) => (dirPart ? dirPart + '/' + n : String(n)));
    };
    const existing = new Set([
      ...(parent.children || []).flatMap((c) => (Array.isArray(c?.md) ? c.md.map(String) : [])),
      ...[...(Array.isArray(parent.md) ? parent.md : []),
        ...[].concat(parent.files || []).map(String).filter(Boolean),
        ...(Array.isArray(parent.out) ? parent.out : [])].flatMap(declaredFiles),
    ].map((s) => String(s).replace(/\\/g, '/')));
    parent.children = Array.isArray(parent.children) ? parent.children : [];
    const created = [];
    for (const raw of files) {
      const rel = String(raw).replace(/\\/g, '/');
      if (existing.has(rel)) continue;
      const base = rel.split('/').pop().replace(/\.[^.]+$/, '');
      const slug = keyFromTitle(base) || 'seg';
      let k = slug;
      for (let i = 2; keySet.has(k); i++) k = slug + '-' + i;
      keySet.add(k);
      const one = {
        key: k,
        title: base,
        /* 展开出来的是"同一个提示词的分段"，角色跟父节点一致（R47）。 */
        nodeRole: roleOfNode(parent),
        /* 模板也跟父节点一致（R57）：否则分段节点认不出模板，＋ 菜单会退化成宽口 */
        template: String(parent.template || ''),
        md: [rel],
        doctrine: String(
          op.doctrine
          || '【任务】写这一段的提示词（这一段只负责它自己那一镜，别管别的镜头）。\n'
            + '【读】上游的分镜脚本 + 这一段对应的音频提示词；另读下游「画风 / 模型」节点，**整段遵循**它们。\n'
            + '【写】本节点声明的产物文件（整份重写）。\n'
            + '【格式】沿用同一部片其它段的写法：参考素材职责 / 画面风格 / 事件脚本。\n'
            + '【规矩】改这一段不要牵动别的段；共享的规矩（画风、模型写法）改在下游节点里。',
        ),
        dependsOn: [String(parent.key || '')],
      };
      parent.children.push(one);
      created.push(k);
    }

    if (!created.length) return { ok: true, type, key, created: [], reason: '这些文件已经是子节点了' };

    const bak = backup(root, abs);
    pushUndo(readFileSync(abs, 'utf8'));
    renumber(decl.stages);
    writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
    logChange(root, { op: type, key, title: '', by: op.by || 'user', why: op.why || '', detail: '展开 ' + created.length + ' 个子节点（' + glob + '）' });
    return { ok: true, type, key, created, count: created.length, backup: bak };
  }

  throw new Error('不认识的结构操作：' + type);
}

/* ------------------------------------------------------------------ *
 * Agent API 配置（key / baseURL / model）
 *
 * 用户 2026-10-28：「这个只配置 agent 的 apikey，key/url/modelname 等全自己填」。
 *   · key     → `.credentials.yaml` 的 refs.DEEPSEEK_API_KEY（provider 启动时读）
 *   · baseURL → profiles/filmflow/cordis.patch.yml 的 llm-deepseek.config.baseURL
 *   · model   → `.agent-api.json`（本插件自己在建 agent 时读）
 * 改完都要重启片场才生效 —— 界面会明说。
 * ------------------------------------------------------------------ */

/** 片场的 dsh-home（等于 DSH_HOME）。 */
function agentHome() {
  return process.env.DSH_HOME || join(process.env.USERPROFILE || '', '.dsh');
}

/** 片场自己的 agent 设置文件（目前只存 model，不碰 DSH 的凭据）。 */
function agentApiFile() {
  return join(agentHome(), '.agent-api.json');
}

/** 读 `{ model, baseURL }`；没配过返回 `{}`。 */
function readAgentApi() {
  try {
    const j = JSON.parse(readFileSync(agentApiFile(), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch { return {}; }
}

/** 写 agent 设置（合并）。 */
function writeAgentApi(patch) {
  const next = { ...readAgentApi(), ...(patch || {}), savedAt: new Date().toISOString() };
  writeFileSync(agentApiFile(), JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

/*
 * 凭据 YAML 的键匹配：流式 `refs: { KEY: v }` 和块式 `refs:\n  KEY: v` 都要认。
 * （DSH 设置页写出来的是流式；只认块式会误报未配置，还会写出重复的 refs 段。）
 */
const credKeyRe = (k) => new RegExp('(^|[\\s{,])\\s*' + k + '\\s*:\\s*("[^"]*"|[^,}\\r\\n]*)');
function credHas(raw, k) {
  const m = credKeyRe(k).exec(String(raw || ''));
  return !!m && String(m[2] || '').trim().replace(/^"|"$/g, '') !== '';
}
/** 取出一把 key 的值（界面要把它写出来；只在本机显示，不外发）。 */
function credGet(raw, k) {
  const m = credKeyRe(k).exec(String(raw || ''));
  return m ? String(m[2] || '').trim().replace(/^"|"$/g, '') : '';
}
function credUpsert(raw, k, v) {
  const val = /^[\w.-]+$/.test(v) ? v : JSON.stringify(v);
  const re = new RegExp('(^|[\\s{,])(\\s*' + k + '\\s*:\\s*)("[^"]*"|[^,}\\r\\n]*)');
  if (re.test(raw)) return raw.replace(re, (m0, pre) => pre + k + ': ' + val);
  if (/refs:\s*\{/.test(raw)) {
    if (/refs:\s*\{\s*\}/.test(raw)) return raw.replace(/refs:\s*\{\s*\}/, 'refs: { ' + k + ': ' + val + ' }');
    return raw.replace(/refs:\s*\{([^}]*)\}/, (m0, inner) => {
      const body = String(inner || '').trim().replace(/,\s*$/, '');
      return 'refs: { ' + (body ? body + ', ' : '') + k + ': ' + val + ' }';
    });
  }
  if (/^refs:\s*$/m.test(raw)) return raw.replace(/^refs:\s*$/m, 'refs:\n  ' + k + ': ' + val);
  return raw.replace(/\s*$/, '\n') + 'refs:\n  ' + k + ': ' + val + '\n';
}
function credDrop(raw, k) {
  let out = raw.replace(new RegExp('(^|[\\s{,])\\s*' + k + '\\s*:\\s*("[^"]*"|[^,}\\r\\n]*)\\s*,?', 'g'), '$1');
  out = out.replace(new RegExp('^\\s*' + k + '\\s*:.*\\r?\\n?', 'm'), '');
  out = out.replace(/,\s*\}/g, ' }').replace(/\{\s*,/g, '{ ');
  // 块式删空后会剩下一个光秃秃的 `refs:`（null）—— 那正是 B15 的 YAML 报错形态
  out = out.replace(/^refs:\s*\r?\n(?=\S|$)/m, 'refs: {}\n');
  return out;
}

/** 往 profile 的 llm-deepseek 行里写 baseURL（改前备份；没有这一行就补一段）。 */
function writeProfileBaseURL(file, url) {
  const raw = readFileSync(file, 'utf8');
  try { copyFileSync(file, file + '.bak-' + Date.now()); } catch { /* 备份失败不拦 */ }
  const lines = raw.split(/\r?\n/);
  const start = lines.findIndex((l) => /^-\s*id:\s*llm-deepseek\s*$/.test(l));
  if (start >= 0) {
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i += 1) {
      if (/^-\s/.test(lines[i])) { end = i; break; }
    }
    let idx = -1;
    for (let i = start; i < end; i += 1) {
      if (/^\s*baseURL:/.test(lines[i])) { idx = i; break; }
    }
    if (idx >= 0) {
      lines[idx] = lines[idx].replace(/baseURL:.*$/, 'baseURL: ' + url);
    } else {
      const ci = lines.findIndex((l, i) => i > start && i < end && /^\s*config:\s*$/.test(l));
      if (ci >= 0) lines.splice(ci + 1, 0, '    baseURL: ' + url);
      else lines.splice(end, 0, '  config:', '    baseURL: ' + url);
    }
  } else {
    lines.push(
      '- id: llm-deepseek',
      '  name: "@deepseek-ai/dsh-llm-deepseek-api-key"',
      '  config:',
      '    baseURL: ' + url,
      '',
    );
  }
  writeFileSync(file, lines.join('\n'), 'utf8');
}

/* ------------------------------------------------------------------ *
 * 项目发现
 * ------------------------------------------------------------------ */

/**
 * 读一份项目声明的原始对象（不解析节点树）。
 * @param declPath .film/project.json 的绝对路径
 * @returns `{ decl }` 或 `{ error }`
 */
function readDecl(declPath) {
  try {
    return { decl: JSON.parse(readFileSync(declPath, 'utf8')) };
  } catch (e) {
    return { error: '项目声明不是合法 JSON：' + String((e && e.message) || e) };
  }
}

/**
 * 发现项目：扫每个 root 的**一级子目录**找 `.film/project.json`，
 * 再加上显式列出的 projects。按路径排序去重。
 *
 * 只扫一级：一部片就是一个顶层目录（赛博故事 / 新片 …），这个约定够用且快。
 *
 * @param roots 要扫的目录（通常是工作区根）
 * @param explicit 显式列出的项目根
 * @returns 项目根绝对路径数组
 */
function discoverProjects(roots, explicit) {
  const found = [];
  const seen = new Set();

  const add = (p) => {
    const key = String(p).replace(/[\\/]+$/, '').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push(String(p).replace(/[\\/]+$/, ''));
  };

  for (const root of roots) {
    if (!existsSync(root)) continue;
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith('.')) continue;
      const dir = join(root, e.name);
      if (existsSync(join(dir, DECL))) add(dir);
    }
  }

  for (const p of explicit) add(p);

  return found.sort();
}

/* ------------------------------------------------------------------ *
 * 节点树
 * ------------------------------------------------------------------ */

/**
 * 一段节点的产物状态。
 * @param outputs 已解析的产物数组
 * @returns 'ok' 全有 / 'partial' 部分有 / 'missing' 全无 / 'na' 未声明产物
 */
function statusOf(outputs) {
  if (!Array.isArray(outputs) || outputs.length === 0) return 'na';
  const hit = outputs.filter((o) => o.count > 0).length;
  if (hit === 0) return 'missing';
  if (hit === outputs.length) return 'ok';
  return 'partial';
}

/** 有子层而自己没产物时，用子层状态归并出父层状态。 */
function aggregate(children) {
  const real = children.map((c) => c.status).filter((s) => s !== 'na');
  if (real.length === 0) return 'na';
  const ok = real.filter((s) => s === 'ok').length;
  if (ok === real.length) return 'ok';
  if (ok === 0) return 'missing';
  return 'partial';
}

/**
 * 递归构造一段节点。
 * @param root 项目根
 * @param raw project.json 里的一个 stage 对象
 * @param path 本节点在树里的路径（用来生成稳定 id，供画布引用）
 */
/* ------------------------------------------------------------------ *
 * 规则可以共用，项目知识不许外溢（2026-11-11）
 * ------------------------------------------------------------------ */

/*
 * ★ 用户原话：「agent 共用不可变的规则及能力，但不共享也无法共享任何项目知识。」
 *
 * 现场：**测试5 的 agent 老提「空白4」**。查会话——「空白4」出现 148 次：
 *   · 28 次来自**分镜模板的规则文本**（「只写一个「推」「摇」等于让模型自己猜
 *     （空白4 实测 31 行里 5 行就只写了一个字）」）—— 这条规则本该对所有片子通用，
 *     却把一部片的名字和它的数据写进了共享层 ⇒ 每部片的 agent 一睁眼就知道有《空白4》，
 *     而且会顺着这个名字往下聊别人的片子 ✗
 *   · 120 次来自一次**串项目事故**：宿主把工具绑到了别的片，那一轮之后 agent 反复道歉、
 *     把别人的文件名/镜数/角色名复述了一遍 —— 那些是**别人的项目知识**，不该留在本片会话里。
 *
 * 规矩拆开只有两句：
 *   ① 共享的只能是**规矩、格式、能力** —— 规则里不许出现具体片名、具体片的数据。
 *     要引用实证就写「实测」，不写是哪部片子实测出来的。
 *   ② **项目知识只有一个来源：这个项目自己的文件和会话。** 别的片的文件名、角色、
 *     镜数、行数一个字都不该进它的上下文。
 *
 * ①② 靠人记不住（我改模板时就漏过），所以这里再兜一道：**渲染时抹名字**。
 * 只抹「别的片子」的名字，本片的照留；抹法是换成「另一部片」，句子本身读得通。
 * 真源（project.json）不动 —— 抹在出口，搬家/改名/复制都不会错。
 */
let KNOWN_PROJECT_NAMES = [];

/** 每次建 state 时刷新一遍已知片名（新建/删除项目之后立刻生效）。 */
function setKnownProjectNames(roots0) {
  try {
    KNOWN_PROJECT_NAMES = (roots0 || [])
      .map((r) => String(r).replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop())
      /* 两个字的片名（「新片」）容易撞进正常句子（「新片子」），不参与抹名；
         它的路径前缀形态由 normDoctrine ① 那一段按"目录存不存在"剥掉。 */
      .filter((n) => n && n.length >= 3);
  } catch {
    KNOWN_PROJECT_NAMES = [];
  }
}

/**
 * 把「别的片子」的名字抹成「另一部片」。
 * @param text 规则文本（doctrine / 注 / 指令）
 * @param selfRoot 当前这一部的根目录 —— 它自己的名字不抹
 */
function maskForeignNames(text, selfRoot) {
  if (!text || !KNOWN_PROJECT_NAMES.length) return text;
  const self = String(selfRoot || '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop();
  let out = String(text);
  let hit = 0;
  /* 长的先换：「测试5」不会被「测试」抢先切成「另一部片5」 */
  for (const n of KNOWN_PROJECT_NAMES.slice().sort((a, b) => b.length - a.length)) {
    if (n === self) continue;
    const parts = out.split(n);
    if (parts.length > 1) {
      hit += parts.length - 1;
      out = parts.join('另一部片');
    }
  }
  if (hit) trace('规则文本里有别的片名 ' + hit + ' 处 → 已抹成「另一部片」（本片 ' + String(self) + '）');
  return out;
}

/**
 * ★ **把 doctrine 里写死的项目名剥掉。**
 *
 * 用户 2026-10-19 实测：《测试》是从《新片》那份模板复制来的，而 doctrine 里
 * 有 **8 处**写死了别的项目的路径：
 *      【写】新片/设定/人物.md
 *      【写】新片/设定/事实层.md
 *      【写】新片/分镜表.md   …
 * 而同一个节点的 `md` 是 `设定/人物.md`（相对路径）——
 * **⇒ 指令与声明互相矛盾，而且指令指向另一个项目** ✗
 *
 * 后果：agent 照着 doctrine 写，路径就是错的（`filmflow_propose` 的提案里也会带错路径）；
 * 复制模板越多次，错得越多。
 *
 * 修法选"**渲染时剥掉**"而不是"批量改数据"：
 *   · 不动 `project.json` 里用户的数据（真源在文件系统，不改声明）✓
 *   · 相对项目根的路径本来就该是 `设定/人物.md` ✓
 *   · ⇒ **搬家 / 改名 / 再复制，都不会错** ✓
 *
 * 只剥【行首或【写】【读】后面紧跟的】`<项目目录名>/`，不做全局替换 ——
 * 免得把正文里正当提到的目录名也改掉。
 */
function normDoctrine(root, rawDoctrine) {
  if (!rawDoctrine) return '';
  let text = String(rawDoctrine);
  /*
   * ⚠️ 第一版我按「**项目自己的目录名**」去剥 ⇒ **一处都没剥掉** ✗
   *    因为 doctrine 里写死的是**别的项目**的名字（《测试》的指令里写着「新片/」）。
   *
   * 改成按「**这一段是不是真实存在的目录**」判断：
   *   · `设定/人物.md`   → `设定` 在项目根下存在 ✓ ⇒ 保留
   *   · `新片/设定/人物.md` → `新片` 在项目根下**不存在** ✗ ⇒ 剥掉这段
   * ⇒ 不依赖"是哪个项目的副本"，也不怕改名/搬家 ✓
   * ⇒ 万一哪天项目里真有个叫 `新片` 的子目录，也只会保留、不会误删 ✓
   */
  const existing = (seg) => {
    try {
      return existsSync(join(root, seg));
    } catch {
      return false;
    }
  };
  // 只处理【写】/【读】后面那种路径（行首的也算），一次最多剥一段
  text = text.replace(/((?:【[读写]】)[ \t]*)([^\s/\\]+)[/\\]/g, (m0, lead, seg) => {
    if (existing(seg)) return m0; // 是真目录 ⇒ 不动
    return lead; // 是被复制来的项目名前缀 ⇒ 剥掉
  });
  /* ② 正文里提到的别的片名也抹掉（规则里不该出现片名，见上面那段注释） */
  return maskForeignNames(text, root);
}
function buildStage(root, raw, path, dp, parentGroup, parentRole) {
  const no = String(raw?.no ?? '');
  const id = path + ':' + (no || String(raw?.title ?? ''));
  /**
   * 这个节点的授权组：自己声明了就用自己（**节点**），否则继承父节点（**子层**）。
   * 父节点自己也没写 group 时，按父角色的组提示兜底（否则老片子的子节点会全掉进 story）。
   */
  const grp = raw?.group ? String(raw.group) : String(parentGroup || groupHintForRole(parentRole));
  /** 层级角色（R47）：画布靠它过滤 ＋ 菜单。 */
  const nodeRole = roleOfNode(raw, grp);
  /*
   * 节点模板 + 下位白名单（R57）。
   *
   * 画布不再自己拼"能建什么"：宿主按 `TEMPLATE_CHILDREN` 算好 `canAdd` 一起下发，
   * 菜单只负责显示。落盘校验（placementIssue）用的是同一个函数，所以不可能漂移。
   * `template` 一并带出去：旧节点没有落盘 template，但按标题认出来的 id 要让画布知道。
   */
  const tplList = readTemplates();
  const tplId = templateIdOf(raw, tplList) || '';
  const canAdd = canAddUnder(raw, tplList, { roleIndex: roleIndexOfTemplates(), group: grp });
  /* 容器节点（人物）：本节点不装正文，画布不画正文框（2026-11-02）。 */
  const tplOfNode = tplList.find((x) => String(x.id) === String(tplId));
  const noBody = !!tplOfNode && !!tplOfNode.noBody;

  const outputs = (Array.isArray(raw?.out) ? raw.out : []).map((g) => {
    const r = resolveGlob(root, g);
    return { glob: String(g), count: r.count, files: r.files };
  });

  const checks = (Array.isArray(raw?.checks) ? raw.checks : []).map((g) => {
    const r = resolveGlob(root, g);
    return { glob: String(g), count: r.count, files: r.files };
  });

  const children = (Array.isArray(raw?.children) ? raw.children : []).map((c, i) =>
    buildStage(root, c, id + '/' + i, dp + '/children/' + i, grp, nodeRole),
  );

  // 内容：**本节点自己的正文** + 它下面的子节点（用户：所有节点的正文都要能在图上改）
  /*
   * 老节点没落 shape：分镜脚本这类模板声明了表格形态的，按模板补上 ——
   * 否则画布拿不到 doc，表格永远退化成纯文本（用户 2026-11-02 要「分镜脚本做成表格」）。
   */
  let rawForBody = raw;
  if (raw && tplOfNode && tplOfNode.shape) {
    /*
     * 分镜脚本的列属于**结构**，跟着模板走：老片里存着旧列定义（镜号/时长/景别/画面/台词/声音），
     * 不覆盖会把「场景」塞进「时长」列（列数相同 ⇒ 按位置映射）。
     */
    const forceShape = String(tplId) === 'storyboard';
    if (forceShape || !raw.shape) rawForBody = { ...raw, shape: tplOfNode.shape };
  }
  const body = buildContent(root, rawForBody, id);
  const content = body.children;
  const countNodes = (list) => list.reduce((n, c) => n + 1 + countNodes(c.children || []), 0);

  /*
   * ★ 文件里的 markdown 小节**不是节点**（2026-10-21 用户定的规矩）
   *
   * 原话：「人物节点的任务就是在下游列出人物的名字，仅此而已。我没允许不要在下游乱加节点」
   *       「"世界观"也应该是一个大节点，下游的每条设定都是"伪节点"，
   *        而"世界观"三个字本身下面是不应该有其他东西的」
   *
   * `buildContent` 会把一个文件里的每个 `##`/`###` 切成一个"内容节点" ——
   * 那是**同一份文档的小节**，不是节点，更不是能随便往里加东西的节点 ✗
   * ⇒ 画布只画 `children`（真节点）；这些小节只作为正文的一部分显示。
   *   为了编辑不丢结构，这里把**整份文件原文**带出去（fileText），
   *   客户端把它当这个节点的正文显示与编辑，写回时整份重写。
   */
  let fileText = '';
  if (body.src) {
    try {
      fileText = readFileSync(join(root, ...String(body.src).split('/')), 'utf8');
    } catch { fileText = ''; }
  }

  const own = statusOf(outputs);
  const status = own === 'na' && children.length > 0 ? aggregate(children) : own;

  return {
    id,
    /** 这个节点在 project.json 里的位置（`stages/2/children/1`）—— 就地改要靠它定位。 */
    declPath: dp,
    no,
    /**
     * 节点的**稳定身份**（`k1-3` 这种）。
     *
     * 为什么不能拿编号当身份（2026-10-21 用户要"画布上增删节点"）：
     *   编号是会变的 —— 在 1.2 和 1.3 之间插一个节点，后面全部重编号，
     *   于是 `dependsOn: ["1.3"]` 指向的东西悄悄换了人，过期判定跟着错。
     *
     * ⇒ `key` 一旦写进 project.json 就**永不改**；`no` 降级成"给人看的显示编号"。
     *   依赖声明、同步记录、工具参数都认 key（同时兼容老的编号写法）。
     */
    key: String(raw?.key || deriveKey(no)),
    title: String(raw?.title ?? '(未命名)'),
    doctrine: normDoctrine(root, raw?.doctrine),
    /*
     * 规则过期（2026-11-25）：节点的 doctrine 不是模板最新版。
     * 只在分镜一类上标 —— 22 部片里 12 个非分镜节点也有版本差，全标会变噪音。
     * 内容不会被自动改；要不要同步由用户定（见 board 的说明）。
     */
    doctrineStale: (() => {
      const sbLike = String(raw?.template || '') === 'storyboard' || /分镜/.test(String(raw?.title || ''));
      if (!sbLike) return false;
      const t = (tplOfNode && tplOfNode.doctrine) ? tplOfNode : TPL_BY_ID().get('storyboard');
      if (!t || !t.doctrine) return false;
      return String(raw?.doctrine || '') !== String(t.doctrine || '');
    })(),
    /* 只读节点（2026-11-12 的「大纲」）：内容由 agent 派生写入，用户不手改 ⇒ 画布不给编辑入口 */
    readonly: !!(tplOfNode && tplOfNode.readOnly),
    note: raw?.note ? String(raw.note) : '',
    // 子层没有自己的 group 就**继承父节点的** —— 不然跨组闸门对子层形同虚设
    group: grp,
    dependsOn: Array.isArray(raw?.dependsOn) ? raw.dependsOn.map(String) : [],
    status,
    outTotal: outputs.reduce((n, o) => n + o.count, 0),
    checkTotal: checks.reduce((n, c) => n + c.count, 0),
    contentTotal: countNodes(content),
    /**
     * 节点的**层级角色**（story / board / prompt-video / model-audio / gen-video…）
     * —— 画布据此决定 ＋ 菜单里能出现哪些节点（R47）。
     * 注意和下面 `role`（正文在内容树里的角色）不是同一个东西。
     */
    nodeRole,
    /**
     * 主从层身份（R52 / R54 / R56）：`character` / `character-module` …
     * 画布靠它把「＋」菜单收窄到"这个节点名下真正能建的下位"，
     * 不至于出现"菜单里点得到、落盘被拒"。
     */
    identity: (identityOfTemplate({ id: tplId }) || identityOfTitle(raw?.title) || {}).id || '',
    /**
     * 节点认出来的模板 id（R57）。旧节点没落盘 `template` 时按标题认；
     * 认不出是空串 —— 画布据此判断"这个节点是不是已知模板的叶子"。
     */
    template: tplId,
    /**
     * 顶层节点的流程档位（2026-12-07）：画布按它排序顶层单元，同档内保持数组顺序。
     * 见 node-rules 的 FLOW_RANK（参考资料 → 内容 → 画风 → 独立媒体 → 分镜 → 其它）。
     */
    flowRank: flowRankOf(tplId),
    /**
     * 这个节点下面能建哪些模板（R57，宿主算好的白名单）。
     * 空数组 = 叶子（画布不显示 ＋）；画布菜单只列这些 id。
     */
    canAdd,
    /** 容器节点（人物）：不画正文框 */
    noBody,
    /**
     * 节点**自己的正文** —— 每个节点都有，都能在图上直接改。
     * `src` + `line` 说明它落在哪个文件的哪一行（`line: 0` 表示文件还没建）。
     */
    role: body.role,
    text: body.text,
    /** 节点类型：aggregate=成品 / downstream=下游（其内容一条条摊成伪节点）/ 空=默认 */
    kind: String(raw?.kind || ''),
    /** 媒体节点（kind='media'）的生成配置：type/model/prompt/... （不含 latest，那是运行时补的） */
    media: raw && raw.media ? { ...raw.media } : null,
    /** 图片节点兼容器（D39）：节点里已有的图（上传/生成都在这） */
    mediaImages: isImageNode({ kind: String(raw?.kind || ''), template: String(raw?.template || tplId || '') })
      ? mediaNodeImages(root, String(raw?.key || '')).map((im) => ({ id: String(im.id || ''), src: String(im.src || ''), by: String(im.by || ''), at: String(im.at || '') }))
      : [],
    /** 音频节点的**参考音频**（2026-12-02 用户：音频节点要跟图片节点一个格式）——
     *  存在节点 media.refAudios（相对路径数组），成品音频在 media.latest 里，两者不混。 */
    mediaAudios: isAudioNode({ kind: String(raw?.kind || ''), template: String(raw?.template || tplId || '') })
      ? (Array.isArray(raw?.media?.refAudios) ? raw.media.refAudios : []).map((p) => ({ src: String(p || "") })).filter((x) => x.src)
      : [],
    /*
     * 图片节点引用的画风（2026-11-10 用户：「没看到引用参考图」）：
     * 卡片上要能看见"我引用的是哪套画风、它的参考图是哪张"，别让人凭猜。
     */
    lookRef: (() => {
      const lk = String(raw?.media?.lookKey || '');
      if (!lk) return null;
      try {
        const refs = cachedRefs(root);
        const elx = (refs.elements || []).find((e) => String(e.nodeId || '') === lk);
        const imgs = elx ? (((refs.binding || {})[String(elx.id || '')] || {}).images || []) : [];
        return { key: lk, title: String((elx && elx.name) || ''), images: imgs.map(String).slice(0, 6) };
      } catch { return { key: lk, title: '', images: [] }; }
    })(),
    /** 这个节点的条目怎么显示：'title'=只列名字（人物这种）/ 空=名字+正文 */
    items: String(raw?.items || ''),
    /** 参考资料节点读到的文件清单（refs glob；不建子节点，只给人看/给 agent 读） */
    refFiles: body.refFiles || [],
    /** 整份文件原文 —— 文件内的小节当「伪节点」显示、编辑时整份回写（不丢结构） */
    fileText,
    src: body.src,
    line: body.line,
    via: body.via,
    /** 整份文件归这个节点（声明了非 text 形态时）—— 写回时整份重写 */
    whole: !!body.whole,
    /** 编辑形态：text / list / table / matrix（见 形态规范.md） */
    shape: body.shape,
    /** 解析出来的结构化内容；为 null 表示退回纯文本框 */
    doc: body.doc,
    shapeOk: body.shapeOk,
    leftover: body.leftover || '',
    shapeHint: body.shapeHint,
    // 声明的原始字段也带上 —— 就地编辑器要用它们填初始值（缺了就会被误删）
    md: Array.isArray(raw?.md) ? raw.md.map(String) : [],
    files: [].concat(raw?.files || []).map((x) => String(x)).filter(Boolean),
    outputs,
    checks,
    content,
    children,
  };
}

/**
 * 读一个项目的 .film/project.json 并算出完整状态。
 * @param projectRoot 项目根绝对路径
 */
/* ------------------------------------------------------------------ *
 * 依赖与过期 —— 核心功能的「粗」那一层
 *
 * 用户的核心要求：「Agent 要根据任意节点中任意内容的改动自动改其他节点的内容」。
 * 这件事必须分两层做：
 *
 *   粗（这里）：哪些节点**可能**受影响 —— 依据声明里的 dependsOn，确定性、零 token。
 *   细        ：具体改哪几句 —— 只有 Agent 读得懂语义，交给它。
 *
 * 让 Agent 自己猜"哪些节点受影响"会漏、会贵；让插件做细的又做不到。
 *
 * 怎么判过期：
 *   · 每个节点有一个**内容指纹**（它自己的正文 + 整棵子树）
 *   · `.film/sync.json` 记着"我上次跟依赖对齐时，它们长什么样"
 *   · 依赖的指纹跟记录不一致 → 我过期了
 *   · **依赖自己过期了，我也过期** —— 我的依据已经不可信了。这条会自然级联。
 * ------------------------------------------------------------------ */

/** 同步记录（每个节点最后一次跟依赖对齐时的快照）。跟项目一起走。 */
const SYNC = join('.film', 'sync.json');

/**
 * 指纹算法的版本号。
 *
 * ⚠️ 为什么需要它（2026-10-14 实测踩到）：
 *   指纹是"节点正文 + 整棵子树"的 sha1。**正文是怎么算出来的**由解析模型决定 ——
 *   v13 改了模型（声明了非 text 形态的节点从"标题下那段"变成"整份文件"），
 *   于是同一个文件、同样的内容，算出来的指纹变了。
 *
 *   结果是：**所有旧的同步记录都被误读成「上游被改过」**，而真相是"我换了算法、
 *   这两个指纹根本不可比"。前者会让人去查一个并不存在的改动 —— 是误导。
 *
 *   所以记录里存一个算法版本：对不上就判 `unknown`（"没法比，去对齐一次"），
 *   绝不判 `stale`（"内容变了"）。
 *
 * 改 hashOf 或改"节点 text 怎么来"的时候，**必须把这个号加一**。
 */
const HASH_MODEL = 'h4';

/**
 * 这个节点（含整棵子树）是不是**还没写过任何东西**。
 *
 * ⚠️ 不能用"hash === EMPTY_HASH"来判断：一个子节点全空的父节点，
 *    它的 hash 是 sha1(各个子节点的指纹)，**不等于空指纹** ——
 *    于是 `2 写剧本`（依赖 ①）会被误判成"有内容、且未同步"。
 *    必须递归往底下看。
 */
function isBlank(n) {
  if (String(n?.text ?? '').trim() !== '') return false;
  for (const c of n?.content || []) if (!isBlank(c)) return false;
  for (const c of n?.children || []) if (!isBlank(c)) return false;
  return true;
}


function readSync(root) {
  const p = join(root, SYNC);
  if (!existsSync(p)) return {};
  try {
    const o = readJsonCached(p, null);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    // 读不了就当没有 —— 过期检测退化成"未同步"，宁可少报不可误报
    return {};
  }
}

/** 一个节点内容的指纹：它自己的正文 + 整棵子树。上游变一点，下游就该重算。 */
function hashOf(node) {
  const h = createHash('sha1');
  h.update(String(node?.text ?? ''));
  /*
   * ★ 媒体节点（图片/音频/视频容器）**不参与指纹**（2026-11-09）。
   *
   * 它们没有正文（图存在 `.film/media.json`）。把"多了一个图片节点"算成"上游内容变了"，
   * 就会让一整片下游莫名其妙变「过期」——实测：给 沈默 加一个图片节点，
   * 它下面的 身份/性格/外貌 三支全标 ⚠ 过期，agent 得白跑一趟 sync，用户还得看 9 个红标。
   * 素材不是"依据"，是"供给"；它的变化不该让文字类下游重算。
   *
   * ⚠ 改了这里必须把 HASH_MODEL 加一（旧记录否则会被误判成"内容变了"）。
   */
  for (const c of node?.content || []) {
    if (String(c?.kind || '') === 'media') continue;
    h.update(hashOf(c));
  }
  for (const c of node?.children || []) {
    if (String(c?.kind || '') === 'media') continue;
    h.update(hashOf(c));
  }
  return h.digest('hex').slice(0, 12);
}

/** 建 编号 → 节点 的索引。`dependsOn` 里写的是编号（"1" / "1.3"）。 */
function indexByNo(stages) {
  const byNo = new Map();
  const walk = (n) => {
    if (n.no) byNo.set(String(n.no), n);
    for (const c of n.children || []) walk(c);
  };
  for (const s of stages) walk(s);
  return byNo;
}

/**
 * 由编号派生一个稳定 key：`1.3` → `k1-3`。
 *
 * 只在**文件里还没写 key** 的时候兜底用（迁移前的旧数据）。
 * 命名刻意朴素：短、能在工具参数里直接敲、不会和中文标题打架。
 * @param no - 显示编号
 * @returns key
 */
function deriveKey(no) {
  const s = String(no ?? '').trim();
  if (!s) return 'k';
  return 'k' + s.replace(/[^\w\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '');
}

/** 建 key → 节点 的索引。 */
function indexByKey(stages) {
  const m = new Map();
  const walk = (n) => {
    if (n.key) m.set(String(n.key), n);
    for (const c of n.children || []) walk(c);
  };
  for (const s of stages) walk(s);
  return m;
}

/**
 * 把每个节点的 `dependsOn` 统一成 **key**。
 *
 * 兼容两种写法（老数据写编号 `"1.3"`、新数据写 key `"k1-3"`）：
 * 能对上 key 的原样保留，否则按编号查表换成 key。
 * 查不到的**留原样** —— 让错别字在画布上显形，而不是被静默吞掉。
 * @param stages - 节点树
 */
function resolveDepKeys(stages) {
  const byNo = indexByNo(stages);
  const byKey = indexByKey(stages);
  const fix = (n) => {
    const out = [];
    for (const d of Array.isArray(n.dependsOn) ? n.dependsOn : []) {
      const s = String(d);
      if (byKey.has(s)) { out.push(s); continue; }
      const t = byNo.get(s);
      out.push(t && t.key ? String(t.key) : s);
    }
    n.dependsOn = out;
    for (const c of n.children || []) fix(c);
  };
  for (const s of stages) fix(s);
}

/**
 * 给每个节点打上过期状态。
 *
 * `stale` 取值：
 *   `none`    没有声明依赖（源头节点）
 *   `unknown` 有依赖，但从来没同步过
 *   `ok`      依赖跟上次同步时一致
 *   `stale`   依赖变了，或依赖自己过期了
 */
function markStale(stages, sync) {
  const byNo = indexByNo(stages);
  const byKey = indexByKey(stages);
  /** 依赖标识 → 节点：先按 key 找，找不到再按老编号找（兼容迁移前的数据）。 */
  const nodeOf = (d) => byKey.get(String(d)) || byNo.get(String(d));

  // 摊平成一张表，后面分遍处理
  const all = [];
  const collect = (n) => {
    all.push(n);
    for (const c of n.children || []) collect(c);
  };
  for (const s of stages) collect(s);

  /*
   * ⚠️ 必须**分三遍**，不能一遍到底 —— 这是自测抓出来的真 bug：
   *   一遍的时候，判第 2 段时第 7 段的指纹还没算出来（`undefined`），
   *   一对比就永远"过期"，闭环合不上。
   */

  // 第一遍：把所有指纹算出来（依赖的指纹必须在判定之前就位）
  for (const n of all) n.hash = hashOf(n);

  // 第二遍：按指纹判过期（只看直接依赖的指纹，先不管级联）
  for (const n of all) {
    const deps = Array.isArray(n.dependsOn) ? n.dependsOn.map(String) : [];
    // 同步记录优先按 key 找；老记录是按编号存的，回退一次（迁移时会被改写）
    const rec = sync[String(n.key)] || sync[String(n.no)];
    n.dependsOn = deps;
    n.syncedAt = rec && rec.at ? String(rec.at) : '';
    if (deps.length === 0) {
      n.stale = 'none';
      continue;
    }

    /*
     * 两边都还空着 → 无所谓同步，判 `none`。
     *
     * 为什么要有这条：空白模板上每个节点都没内容，若一律判 `unknown`，
     * 一打开就是 7 个「未同步」—— 那是噪音不是信息。**内容还没写的时候，
     * 不存在"对不对得上"这回事。**
     */
    if (isBlank(n) && deps.every((d) => isBlank(nodeOf(d)))) {
      n.stale = 'none';
      continue;
    }

    if (!rec || !rec.deps) {
      n.stale = 'unknown';
      continue;
    }
    // 指纹算法版本对不上 → 两个指纹不可比，判"未同步"而不是"过期"
    if (rec.model !== HASH_MODEL) {
      n.stale = 'unknown';
      n.staleWhy = '这份记录是旧算法（' + (rec.model || '更早') + '）写的，现在算的是 ' + HASH_MODEL + '，没法比。';
      continue;
    }
    /*
     * 记下**到底是哪些上游变了** —— 这一条是"agent 自动同步"的前提。
     *
     * 用户 2026-10-21：「上游改了 agent 可以直接同步下游；下游改了 agent 需要请示」。
     * 要让它自动做，就不能只告诉它"你过期了"，得告诉它"因为 1.2 世界观 改了"。
     * 这是纯确定性计算（比指纹），零 token。
     */
    const changedDeps = [];
    for (const d of deps) {
      const dep = nodeOf(d);
      if (dep && rec.deps[d] !== dep.hash) changedDeps.push(String(d));
    }
    n.changedDeps = changedDeps;
    n.stale = changedDeps.length > 0 ? 'stale' : 'ok';
    if (changedDeps.length) {
      n.staleWhy = '这些上游改过了：' + changedDeps.map((d) => labelOf(nodeOf(d))).join('、');
    }
  }

  // 第三遍：级联 —— **依赖自己过期了，我也过期**（我的依据已经不可信了）。
  // 反复扫到不动为止，因为过期会顺着依赖链一路传下去。
  for (let round = 0; round <= all.length; round++) {
    let moved = false;
    for (const n of all) {
      if (n.stale !== 'ok') continue;
      for (const d of n.dependsOn) {
        const dep = nodeOf(d);
        if (dep && dep.stale === 'stale') {
          n.stale = 'stale';
          // 级联过期：直接把"源头"指出来，别让 agent 自己去追
          n.staleWhy = '上游 ' + labelOf(dep) + ' 过期了，我的依据也不可信';
          n.viaDep = String(dep.key || dep.no || '');
          moved = true;
          break;
        }
      }
    }
    if (!moved) break;
  }
}

/** 人读的节点标签：`1.2 世界观`。 */
function labelOf(n) {
  if (!n) return '（未知节点）';
  return String(n.no || n.key || '') + ' ' + String(n.title || '');
}

/**
 * 在一部片的所有节点正文里检索一段文字（**只读**）。
 *
 * 为什么要它：用户 2026-10-21 决定不给正文加词条标注，那"改一个字要同步哪些地方"
 * 就全靠 agent 读。它读到多少算多少 —— 漏一处是静默的。
 * 这个函数把"哪几个文件、第几行、那句话"机械地列出来，保证 agent **不漏看**。
 *
 * @param root 片子根
 * @param q 要检索的文字（大小写不敏感）
 * @returns {{总命中:number, 节点数:number, hits:Array}}
 */
function searchInProject(root, q) {
  const p = buildProject(root);
  if (!p.ok) throw new Error(p.error || '项目读不了，没法检索');
  const needle = String(q).toLowerCase();
  const hits = [];
  let total = 0;

  const walk = (n) => {
    if (n.src) {
      const abs = join(root, ...String(n.src).split('/'));
      let text = '';
      try { text = readFileSync(abs, 'utf8'); } catch { text = ''; }
      const lines = text.split(/\r?\n/);
      const matches = [];
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].toLowerCase().includes(needle)) continue;
        matches.push({ line: i + 1, text: lines[i].trim().slice(0, 160) });
        total++;
      }
      if (matches.length) {
        hits.push({
          no: n.no || '',
          title: n.title || '',
          key: n.key || '',
          src: n.src,
          matches: matches.slice(0, 12),
        });
      }
    }
    for (const c of n.children || []) walk(c);
  };
  for (const s of p.stages) walk(s);
  return { 总命中: total, 节点数: hits.length, hits: hits.slice(0, 40) };
}

/**
 * 跟依赖对齐 —— 把"现在依赖长什么样"记下来，于是这个节点不再过期。
 * Agent 把下游改完之后应当调它。
 *
 * @param onlyNo 只对齐这一个节点（编号或 key 都认）；不给就对齐全项目
 */
function syncNodes(root, onlyNo) {
  const p = buildProject(root);
  if (!p.ok) throw new Error(p.error || '项目读不了，无法对齐');

  const sync = readSync(root);
  const now = new Date().toISOString();
  const byNo = indexByNo(p.stages);
  const byKey = indexByKey(p.stages);
  const nodeOf = (d) => byKey.get(String(d)) || byNo.get(String(d));
  const done = [];

  const doOne = (n) => {
    const deps = Array.isArray(n.dependsOn) ? n.dependsOn.map(String) : [];
    const wanted = !onlyNo || String(n.no) === String(onlyNo) || String(n.key) === String(onlyNo);
    if (deps.length && wanted) {
      const rec = { at: now, model: HASH_MODEL, deps: {} };
      for (const d of deps) {
        const dep = nodeOf(d);
        if (dep) rec.deps[d] = dep.hash;
      }
      // 按 **key** 存（老的按编号存的记录一并留着，读的时候有回退）
      sync[String(n.key)] = rec;
      delete sync[String(n.no)];
      done.push(String(n.key));
    }
    for (const c of n.children || []) doOne(c);
  };
  for (const s of p.stages) doOne(s);

  const abs = join(root, SYNC);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, JSON.stringify(sync, null, 2) + '\n', 'utf8');
  return { synced: done, at: now };
}

/**
 * 提案 / 确认 —— 把「改之前先问」从**软规矩**变成**硬机制**。
 *
 * 用户 2026-10-15 的原话：
 *   「我更改画布上内容时插件会先向 Agent 发送一次调用……我的更改有些时候可能是不太
 *     合理或者是不太清晰的，所以 **Agent 收到插件发送的请求后，要先对我进行询问，
 *     我确认之后，他再写进画布**。」
 *
 * 之前这只是 `AGENTS.md` §12 里的一条规矩 —— 靠我（LLM）自觉。**软约束，会忘、会自作主张。**
 *
 * 现在改成机制：
 *   · Agent **不能**直接写内容（`filmflow_write` 被闸死，调用即报错并指路）
 *   · 它只能 `filmflow_propose` —— 把"我想这么改、为什么"写进 `.film/proposals.json`
 *   · 用户在图上看到提案，点【确认】→ **宿主**才走 `applyEdit` 落盘（三道护栏原样复用）
 *
 * 关键点：**落盘这个动作是宿主替用户做的，不是 Agent 做的。** 所以它结构上做不到偷偷改。
 */

const PROPOSALS = join('.film', 'proposals.json');

/*
 * 分镜表的**行内生成状态**（2026-11-03 用户：「生成节点内化为一格按钮和一格预览框」）。
 *
 * 为什么状态不进 markdown：表格是正文，人天天手改；生成状态是机器状态（成片路径、
 * 重试历史、失败原因、最终 prompt），写进 md 会被一次手改毁掉、agent 也会读进去。
 * 所以存 `.film/generation.json`，**按镜号绑**（行身份 = 镜号，插行不重排已有镜号）。
 * 行被删掉时状态**不删**，改成孤儿留在文件里 —— 成片还在素材库，能找回。
 */
const GEN_FILE = join('.film', 'generation.json');

/** 读 generation.json；坏文件当空。 */
/**
 * 带 mtime+size 缓存的 JSON 读取（2026-11-10 性能）。
 *
 * 为什么需要：片库/画布每次读 state 都会把每个项目的 generation.json / refs.json /
 * units.json 反复解析——光 readGen 就是**每个生成单元一次**（空白4/测试4 各 42 个单元
 * ⇒ 一次 state 84 次 JSON.parse）。实测一次 state 要 2.7 秒，其中大头都在这。
 * 文件没变（mtime+size 相同）就复用上次解析结果，改过立刻失效。
 */
const JSON_CACHE = new Map();   // 路径 → { key, value }
function readJsonCached(file, fallback) {
  try {
    const st = statSync(file);
    const key = st.mtimeMs + ':' + st.size;
    const hit = JSON_CACHE.get(file);
    if (hit && hit.key === key) return hit.value;
    const value = JSON.parse(readFileSync(file, 'utf8'));
    JSON_CACHE.set(file, { key, value });
    if (JSON_CACHE.size > 200) {  // 别无限长（正常就几十个文件）
      const first = JSON_CACHE.keys().next().value;
      JSON_CACHE.delete(first);
    }
    return value;
  } catch {
    return fallback;
  }
}

function readGen(root) {
  const p = join(root, GEN_FILE);
  if (!existsSync(p)) return { version: 1, rows: {}, orphans: [], unitRows: {} };
  try {
    const j = readJsonCached(p, null);
    if (!j) throw new Error('read');
    return {
      version: 1,
      rows: j && typeof j.rows === 'object' && j.rows ? j.rows : {},
      orphans: Array.isArray(j && j.orphans) ? j.orphans : [],
      /* 单元级生成状态（一个单元 = 一次任务，覆盖 1..N 镜） */
      unitRows: j && typeof j.unitRows === 'object' && j.unitRows ? j.unitRows : {},
    };
  } catch {
    return { version: 1, rows: {}, orphans: [], unitRows: {} };
  }
}

/** 写 generation.json（先写临时文件再改名，别留半截）。 */
function writeGen(root, data) {
  const p = join(root, GEN_FILE);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  writeFileSync(tmp, JSON.stringify({ version: 1, rows: data.rows || {}, orphans: data.orphans || [], unitRows: data.unitRows || {} }, null, 2) + '\n', 'utf8');
  writeFileSync(p, readFileSync(tmp));
  try { writeFileSync(tmp, ''); } catch { /* 忽略 */ }
}

/** 表行的资产/任务归属键（assets.json 的 node 字段就用它）。 */
function genKeyOf(no) { return '镜' + String(no == null ? '' : no).trim(); }

/** 生成单元的归属键 —— 单元产出的那条片子记在它名下。 */
function unitKeyOf(id) { return '组' + String(id == null ? '' : id).trim(); }

/**
 * 把一个单元里各镜按顺序拼成提示词（sd2.5 的时间段写法：`0-3s：…` `3-6s：…`）。
 * 秒数由各镜 `dur` 累加（unitTicks）；「镜头N：」是 2.0/故事板的写法，2.5 不用。
 * @param {Array<{pic:string,line:string,dur:number,note?:string}>} rows - 组内各镜（按分镜顺序）
 */
/** 元素种类 → 参考它什么（写进【参考素材职责】）。 */
const REF_KIND_DESC = {
  person: '五官、发型与服装',
  scene: '空间布局、墙面与光位',
  prop: '结构、材质与颜色',
  look: '画风、色调与质感',
};

/**
 * 本单元的参考素材段：编号 + 逐份职责 + 主体映射。
 *
 * 编号规则（设计文档 §5）：**作用域 = 本单元**，按元素在本单元的首次出场顺序分配；
 * 一个元素多张图就连号。agent 不写编号，编号永远由这里算 —— 换图不会让任何提示词失效。
 */
function refsBlock(rows, refs, materials, voices) {
  const list = (refs || []).filter((el) => el && el.state !== 'skip' && !el.off && (el.images || []).length);
  const extras = (materials || []).filter((m) => m && m.image);
  if (!list.length && !extras.length) return { duties: [], relations: [], images: [] };
  /*
   * ★ 2026-11-16 改（u07 事故：人物错位）。**编号顺序只由 refsForUnit 决定，这里不再自己排。**
   *
   * 这里原先自己扫一遍 rows 算"首次出场顺序"再按类型分组排 —— 和 refsForUnit / compose-unit 是
   * 三套独立算法。只要有一处不一样（posOf 会过滤 1 字名，「林」「店」永远排不进去），
   * 就会出现「提示词写 @图片1 是林、真正发出去的 @图片1 是唐老板」—— 模型照着错编号贴脸。
   * 现在：refs 进来是什么顺序（refsForUnit 已按 人物→道具→场景→画风 + 首次出场排好），
   * 编号就照这个顺序连续下去；职责段和图片清单从同一份 order 出，不给自己跑偏的机会。
   */
  const order = list.slice();
  let n = 0;
  const numbered = order.map((el) => {
    const from = n + 1;
    n += el.images.length;
    return { el, from, to: n, imgs: el.images.slice() };
  });
  const duties = [];
  const relations = [];
  const images = [];
  for (const x of numbered) {
    /*
     * 只做**名字 ↔ 图片**的映射，不再按"种类"断言这张图该管什么
     * （用户 2026-11-05：「元素之间在数据上没有种类之分，只有绑定的素材的区别」）。
     * 具体这张参考图承担什么，由用户自己在事件脚本/提示词里写。
     */
    for (const p of x.imgs) images.push(String(p));
    /*
     * 画风参考图是**风格**，不是画面里的主体（2026-11-09）：
     * 写成「用于「手绘2D日式赛璐璐」」会让模型去找一个叫这名字的东西。
     */
    if (String((x.el && x.el.kind) || '') === 'look') {
      const rng = x.from === x.to ? ("@图片" + x.from) : ("@图片" + x.from + "~@图片" + x.to);
      duties.push(rng + "用于画面风格与质感（" + String(x.el.name || "") + "），只取画风、笔触、色彩与光线，不采用图中人物、场景与构图。");
      relations.push("画风参考" + rng + "（" + String(x.el.name || "") + "）。");
      continue;
    }
    if (x.from === x.to) {
      duties.push('@图片' + x.from + '用于「' + x.el.name + '」。');
      relations.push(x.el.name + '对应@图片' + x.from + '。');
    } else {
      duties.push('@图片' + x.from + '~@图片' + x.to + '共同定义「' + x.el.name + '」（不同视角或状态），不生成多个副本。');
      relations.push(x.el.name + '对应@图片' + x.from + '~@图片' + x.to + '。');
    }
  }
  /*
   * 用户手动丢进来的素材（没有元素、没有语义）：编号接在元素后面，
   * **只说明它是参考图**，用途由用户自己在事件脚本里写（用户 2026-11-05）。
   */
  for (const m of extras) {
    n += 1;
    images.push(String(m.image));
    duties.push('@图片' + n + '（' + String(m.label || ('素材' + n)) + '）是用户指定的参考素材，用途以事件脚本为准。');
  }
  /* 同一人物多个变体（唐老板 / 唐老板·年轻版）：说清关系，别让模型互相换脸 */
  const byBase = new Map();
  for (const x of numbered) {
    const b = refNameKey(x.el.base || x.el.name);
    if (!byBase.has(b)) byBase.set(b, []);
    byBase.get(b).push(x);
  }
  for (const arr of byBase.values()) {
    if (arr.length < 2) continue;
    relations.push(arr.map((x) => x.el.name).join(' 与 ') + '是同一人物的不同时期或装束，各自的参考图不得互相替换，同一画面中不得出现两个相同年龄段的脸。');
  }
  /*
   * ★ 2026-11-15 音色（参考音频）：
   *   用户把现成的音频放进画布上的「音频节点」（挂在角色下面），单元就要能引用它。
   *   编号独立于图片：`@音频1`、`@音频2`…… 按本单元首次出场顺序。
   *   术语照 guides/seedance-2.0.md:16 的官方写法：「参考@音频N中的音色」。
   */
  const audios = [];
  {
    /*
     * 音色编号的权威同样只有一处：voicesForUnit 给的顺序（compose-unit 就按它写 @音频N）。
     * 这里**不再自己按 rows 重排** —— 那又是一份独立算法，两处不一致就会"谁说话"贴错人。
     */
    const vlist = (voices || []).filter((v) => v && v.src);
    let an = 0;
    for (const v of vlist) {
      an += 1;
      audios.push(String(v.src));
      duties.push('@音频' + an + '是「' + String((v.el && v.el.name) || '') + '」的音色参考：说话时参考@音频' + an + '中的音色，只取嗓音，不照搬它的语气与内容。');
      relations.push(String((v.el && v.el.name) || '') + '的音色对应@音频' + an + '。');
    }
  }
  return {
    duties, relations, images, audios,
    /* 图序（@图片N → 谁）：生成时打一条 trace，事后能核对"提示词里说的编号"和"真发出去的顺序"是不是同一份 */
    numbered: numbered.map((x) => ({
      name: String((x.el && x.el.name) || ''),
      kind: String((x.el && x.el.kind) || ''),
      from: x.from, to: x.to,
    })),
  };
}

/**
 * 【生成目标】：一句话说清「生成什么、谁、主要事件」（sd25-pe「带参考素材的生成」模板第一段）。
 * 程序生成，人不用手写；只取分镜表的场景/画面，不写秒数与画幅（那是接口参数）。
 */
function goalOfUnit(rows, refs) {
  const list = rows || [];
  if (!list.length) return "";
  const picOf = (r) => String((r && r.pic) || "").trim();
  const sceneOf = (r) => {
    const m = /^([^｜|]{1,12})[｜|]/.exec(picOf(r));
    return m ? m[1].trim() : "";
  };
  const actOf = (r) => {
    const pic = picOf(r);
    const at = pic.search(/[｜|]/);
    const body = at >= 0 ? pic.slice(at + 1) : pic;
    /*
     * 【生成目标】只要"发生什么"，光线细节留给【事件脚本】：
     * 而且截断会把 "；光线：xxx" 切成 "；光线：" 这种半句（实测过）。
     */
    const clean = body.replace(/；?\s*光线：[^；]*/g, '').trim();
    return clean.replace(/[。；;，,]+$/, "").trim().slice(0, 48);
  };
  const scene = sceneOf(list[0]) || sceneOf(list[list.length - 1]);
  const names = (refs || [])
    .filter((el) => el && el.state !== "skip" && !el.off && (el.images || []).length)
    .filter((el) => ["person", "prop"].includes(String(el.kind || "")))
    .map((el) => String(el.name || "")).filter(Boolean);
  const head = list.length > 1
    ? "生成一段连续镜头（" + list.length + " 个镜头" + (scene ? "，发生在" + scene : "") + "）"
    : "生成一个镜头" + (scene ? "（发生在" + scene + "）" : "");
  const bits = [head];
  if (names.length) bits.push("核心主体是" + [...new Set(names)].join("、"));
  const first = actOf(list[0]);
  const last = list.length > 1 ? actOf(list[list.length - 1]) : "";
  const ev = [first, last].filter(Boolean);
  const line = bits.join("，") + (ev.length ? "；主要事件：" + ev.join(" → ") : "") + "。";
  return "【生成目标】\n" + line;
}

/** 把提示词里旧的【参考素材职责】/【主体与关系】段剥掉（生成前按当前绑定重算，保证编号对得上）。 */
function stripRefSections(text) {
  return String(text || '')
    .replace(/【参考素材职责】[\s\S]*?(?=\n\s*【|$)/g, '')
    .replace(/【主体与关系】[\s\S]*?(?=\n\s*【|$)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 生成前按当前绑定重算参考段，并补齐【生成目标】（2026-11-09）。
 * 段序照 sd25-pe 的模板：生成目标 → 参考素材职责 → 主体与关系 →（画风由 injectLookSection 插在其后）→ 事件脚本 → 保持一致。
 * 没有【生成目标】就补一段；有就尊重（人/agent 写的比我拼的好）。
 */
function withFreshRefs(prompt, rows, refs, materials, voices) {
  let base = stripRefSections(prompt);
  /* 老提示词/人手改的可能没写段标题：有「镜头N：」却没有【事件脚本】就补一个 */
  if (!/【事件脚本】/.test(base) && /(^|\n)\s*镜头\s*\d/.test(base)) {
    base = base.replace(/(^|\n)(\s*)(?=镜头\s*\d)/, "$1$2【事件脚本】\n");
  }
  const b = refsBlock(rows, refs, materials, voices);
  const goal = /【生成目标】/.test(base) ? "" : goalOfUnit(rows, refs);
  const refHead = [];
  if (b.duties.length) refHead.push('【参考素材职责】', ...b.duties);
  if (b.relations.length) refHead.push('【主体与关系】', ...b.relations);
  let out = base;
  if (goal) out = goal + (out ? "\n" + out : "");
  if (!refHead.length) return out;
  const refText = refHead.join("\n");
  /* 段尾：某个段的标题之后、下一个【 之前 */
  const endOf = (text, head) => {
    const k = text.indexOf(head);
    if (k < 0) return -1;
    const m = text.indexOf("\n【", k + 1);
    return m < 0 ? text.length : m;
  };
  /* 参考段插在【画风】之后；没有画风就插在【生成目标】之后；都没有就放最前面 */
  let at = endOf(out, "【画风】");
  if (at < 0) at = endOf(out, "【生成目标】");
  if (at < 0) return refText + (out ? "\n" + out : "");
  return out.slice(0, at).replace(/\s+$/, "") + "\n" + refText + out.slice(at);
}
function dialogueOfUnit(cell, speakers) {
  const raw = String(cell || '').trim();
  if (!raw) return '';
  const segs = raw.split(/[；;]/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const s of segs) {
    const m = /^([^：:]{1,14})[：:]([\s\S]+)$/.exec(s);
    /*
     * ★ 「音效：…」「环境音：…」「字幕：…」「录音：…」不是台词（2026-11-10）。
     *   以前一律拼成 `音效说：{…}`，还塞进【保持一致】的"说话人不互换"，模型会当有人在说。
     *   这类声音/文字轨**原样保留**（音效用 〈〉 本来就是 skill 的记号）。
     */
    if (m && !looksLikeSoundOrText(m[1].trim())) {
      const who = m[1].trim();
      speakers.push(who);
      out.push(who + '说：{' + m[2].trim() + '}');
    } else {
      /* 没有「角色：」前缀，或是声音/字幕轨 → 原样保留，别硬套台词记号 */
      out.push(s);
    }
  }
  return out.join('；');
}

/**
 * 把一个单元里各镜拼成提示词 —— 按 sd25-pe 的结构来写（2026-11-04）：
 *
 *   【事件脚本】0-3s：景别，画面（运镜）；角色说：{台词}   3-6s：…
 *   【保持一致】同一场景 / 人物身份与服装 / 说话人不变 / 备注里的硬要求
 *
 * 几条口径：
 *   · 台词用 `{}`（官方 + skill 的记号），音效 `<>`、音乐 `()`、字幕 `【】` 原样保留；
 *   · 运镜贴在它服务的画面后面（离开目标的「推」只是个动词，前置还占掉句首）；
 *   · 「固定」省略（默认就是不动）；一镜一种运镜，多个由 validateUnits 提醒；
 *   · 不自己加画质包/稳定包/水印/不要字幕这类通用负向约束（sd25-pe 原则 8）；
 *   · 【参考素材职责】【未采用素材】需要参考素材槽才有内容，暂不产出（没有素材就不编）。
 */
/**
 * 分镜「备注」列里画面之外的硬要求（2026-11-11 用户：「最终提示词里没有把表格中备注栏的内容放进去吗」）。
 *
 * 为什么由程序补：备注是硬要求（不要字幕 / 不要BGM / 配角不出正脸），
 * 本来只靠 doctrine 里一句话让 agent 自己抄进【保持一致】—— 实测 24 个单元漏了 3 条。
 * 确定性的事不交给 agent：缺少哪条就补哪条。
 * 跳过 `结束状态：…` 这类从旧表迁移进来的内容 —— 它不是给模型的。
 */
function notePiecesOf(rows, covers) {
  const out = [];
  for (const no of covers || []) {
    const r = (rows || []).find((x) => String(x.no) === String(no));
    const note = String((r && r.note) || '');
    for (const piece of note.split(/[；;]/).map((x) => x.trim()).filter(Boolean)) {
      if (/^结束状态[：:]/.test(piece)) continue;
      if (!out.includes(piece)) out.push(piece);
    }
  }
  return out;
}

/** 把缺的备注片段并进【保持一致】；返回补了哪些。 */
function ensureNotesInPrompt(text, rows, covers) {
  const t = String(text || '');
  const need = notePiecesOf(rows, covers);
  if (!need.length) return { text: t, added: [] };
  const added = need.filter((p) => !t.includes(p));
  if (!added.length) return { text: t, added: [] };
  const m = /【保持一致】[ \t]*\n([^\n]*)/.exec(t);
  if (m) {
    const line = String(m[1] || '').trim().replace(/。$/, '');
    const merged = (line ? line + '；' : '') + added.join('；') + '。';
    return { text: t.replace(m[0], '【保持一致】\n' + merged), added };
  }
  return { text: t.trimEnd() + '\n【保持一致】\n' + added.join('；') + '。', added };
}

/**
 * 把「程序源」的单元提示词按**当前表格 + 当前绑定**重算一遍（2026-11-12 用户：
 * 「提示词不应该都是自动的吗」）。
 *
 * 只刷新 source=program 的单元；agent 写的 / 人手改过的一律不动。
 * 什么时候调：分镜表被改、单元被重划分组、参考素材绑定变化之后 —— 以前只有"重交一次分组"才会重算，
 * 所以表格改完画布上还是老提示词（遗留很久的坑）。
 * @returns 刷新的份数
 */
/**
 * 把每个**图片节点**的「引用画风」文案（`media.stylePrompt`）按当前「画风」列重算（2026-11-13 用户：
 * 「stylePrompt 应该改成同步的」）。
 *
 * 原来它只是建节点时抄的一份快照，画风改了就永远停在旧文案（测试5 实测：节点是"冷调"、
 * 卡片里还是"夜色配洋红霓虹"）。生成时用的偏偏是这份快照 ⇒ 现在改成：画风一变就回写。
 * 找不到画风元素（被删了）就保持原样，不乱清。
 * @returns 改了几个节点
 */
function syncStylePrompts(root) {
  let changed = 0;
  try {
    const { decl } = readDecl(join(root, DECL));
    if (!decl || !Array.isArray(decl.stages)) return 0;
    const refs = cachedRefs(root);
    const looks = (refs.elements || []).filter((x) => String(x.kind || '') === 'look');
    if (!looks.length) return 0;
    const byNodeId = new Map();
    const byName = new Map();
    for (const el of looks) {
      if (el.nodeId) byNodeId.set(String(el.nodeId), el);
      byName.set(String(el.name || '').trim(), el);
    }
    const textOf = new Map();
    const text = (el) => {
      const k = String(el.id || '');
      if (!textOf.has(k)) textOf.set(k, lookTextForShots(root, (el.shots || []).map(String)));
      return textOf.get(k);
    };
    let touched = false;
    const walk = (n) => {
      if (String(n.template || '') === 'media-image') {
        const m = (n.media && typeof n.media === 'object') ? n.media : null;
        const lk = String((m && m.lookKey) || '');
        if (m && lk) {
          const el = byNodeId.get(lk) || byName.get(String(n.title || '').replace(/\s*参考图$/, '').trim());
          if (el) {
            const want = text(el);
            if (want && String(m.stylePrompt || '') !== want) {
              m.stylePrompt = want;
              n.media = m;
              touched = true;
              changed += 1;
            }
          }
        }
      }
      for (const c of n.children || []) walk(c);
    };
    for (const s of decl.stages) walk(s);
    if (touched) {
      const abs = join(root, DECL);
      try { backup(root, abs); } catch { /* 备份失败也照写 */ }
      writeFileSync(abs, JSON.stringify(decl, null, 2) + '\n', 'utf8');
      trace('[画风文案同步] ' + root + ' 更新 ' + changed + ' 个图片节点的引用画风');
    }
  } catch (e) { trace('[画风文案同步] 失败：' + String((e && e.message) || e)); }
  return changed;
}

/**
 * 指代检查（用户 2026-11-16：「『那道缝』『那个设备』请问是哪个？模型根本不可能看懂」）。
 *
 * 现场：镜40 写「视线落到地上那道缝」、镜41 写「朝那张设备走过去」—— 全片没有一处交代
 * 那条缝在哪、那台设备是什么，也没给它们贴参考图。程序只能照抄，模型只能瞎猜。
 * 判据（宽进严出，只抓"真的没人知道"的）：
 *   · 命中「这/那一 + 量词 + 名词」；
 *   · 同一句里**没有方位锚点**（之间/中间/靠/贴/旁/边/侧/尽头/墙/地面/画面/参考图/左/右/前/后）；
 *   · 这个名字在本单元前面也没以普通名词出现过，元素库里也没有它。
 * 报出来的话是"要么贴参考图，要么写成方位"，不替人编内容。
 */
function lintDeixis(root, rows, refs) {
  const out = [];
  const DEIX = /(这|那)一?([个道台张条堆片只根块辆部])([\u4e00-\u9fa5]{1,4})/g;
  const CUE = /(之间|中间|靠|贴|旁|边|侧|尽头|墙|地面|画面|参考图|左|右|前|后)/;
  const refNames = (refs || []).filter((x) => (x.images || []).length)
    .map((x) => String(x.name || "")).filter(Boolean);
  const seenText = [];
  for (const r of rows) {
    const pic = String((r && r.pic) || "");
    for (const sent of pic.split(/(?<=[。；!?！？])/)) {
      for (const m of sent.matchAll(DEIX)) {
        const noun = m[3] || "";
        if (!noun) continue;
        const near = sent.slice(Math.max(0, m.index - 12), Math.min(sent.length, m.index + 14));
        if (CUE.test(near)) continue;
        const earlier = seenText.join(" ");
        if (earlier.includes(noun) || (noun.length >= 2 && earlier.includes(noun.slice(-2)))) continue;
        const key = noun.slice(-2);
        if (refNames.some((nm) => nm.includes(key) || key.includes(nm))) continue;
        out.push("镜" + String((r && r.no) || "?") + "「" + m[0] + "」指代不明：表里没交代它在哪、长什么样，"
          + "模型只会自己编 —— 写成方位（哪一面、靠着什么、离谁多远）或给它贴参考图");
      }
    }
    seenText.push(pic.replace(DEIX, ""));
  }
  return out;
}

/**
 * 清掉片目录里**空着的标准目录**（2026-11-20 用户：「那些空文件夹还有什么意义」）。
 *
 * 白名单只碰模板约定那几个壳：设定 / 剧本 / 采访 / 资料 / tools / 视频提示词 / 音频提示词。
 * 判据很保守：**真的一个文件都没有**才删（有子目录也不算空）。工艺 / 素材 / .film 一律不碰。
 * 只对当前这部跑（启动时），别的片不动 —— 免得替用户做主。
 */
function pruneEmptyDirs(root) {
  const SHELLS = ['设定', '剧本', '采访', '资料', 'tools', '视频提示词', '音频提示词'];
  const gone = [];
  for (const d of SHELLS) {
    const abs = join(root, d);
    try {
      if (!existsSync(abs) || !statSync(abs).isDirectory()) continue;
      if (readdirSync(abs).length) continue;   /* 里面有东西（含子目录）就不动 */
      rmSync(abs, { recursive: true, force: true });
      gone.push(d);
    } catch { /* 单个目录失败不影响其它 */ }
  }
  if (gone.length) trace('[目录清理] ' + root + ' 删掉空目录：' + gone.join('、'));
  return gone.length;
}

function refreshProgramPrompts(root, opts) {
  try {
    const U = readUnits(root);
    const units = Array.isArray(U.units) ? U.units : [];
    if (!units.length) return 0;
    const decl0 = readDecl(join(root, DECL)).decl || {};
    const rowsAll = storyboardRows(root, decl0);
    const byNo = new Map((rowsAll || []).map((r) => [String(r.no), r]));
    const gen = readGen(root);
    let made = 0;
    let pruned = 0;
    /*
     * 孤儿行清理（2026-11-15）：generation.unitRows 里留着上一轮分组的 u15..u54，
     * 早已不在 units.json 里 —— 它们永远不会被重算，却会在体检/界面里一直算"不合格"。
     * 只删「没有生成过（no attempts）」且不属于当前分组的行；有尝试记录的一律保留。
     */
    {
      const live = new Set(units.map((x) => String(x.id)));
      const rows0 = gen.unitRows || {};
      let gone = 0;
      for (const id of Object.keys(rows0)) {
        if (live.has(String(id))) continue;
        const r0 = rows0[id] || {};
        const tries = Array.isArray(r0.attempts) ? r0.attempts.length : 0;
        if (tries > 0) continue;
        delete rows0[id];
        gone += 1;
      }
      if (gone) { pruned += gone; trace('[提示词自动刷新] 清掉 ' + gone + ' 条孤儿单元行（不在当前分组里）'); }
    }
    for (const u of units) {
      const cur = (gen.unitRows || {})[u.id] || {};
      const kept = String(cur.prompt || '').trim();
      /* 人写的/agent 写的不动；没有来源标记的老数据当 program 处理 */
      /*
       * 只有 human 永不被覆盖：用户亲手改过的那份就是最终稿。
       * agent 的写法默认保留（它可能写了很好的事件脚本），但 `{force:true}` 时一起重算 ——
       * 用来把历史上不合规的 agent 稿**迁移**成程序结构（2026-11-15 那 14 份 sd2.5 不合格稿就是这么来的）。
       */
      if (kept && String(cur.source || "") === "human") continue;
      /*
       * 2026-11-15：只有 **human** 永不覆盖。`agent` 写的那批（历史遗留的整份提示词）
       * 和 `program` 一样每轮按表格重算 —— 否则参考图/音色变了，存着的那份还停在旧编号，
       * 用户看到的是"改了没生效"（实测：u01 的提示词一直没带上林的参考图）。
       */
      /* agent 稿也重算（见上）*/
      const rowsIn = (u.covers || []).map((no) => byNo.get(String(no))).filter(Boolean);
      if (!rowsIn.length) continue;
      const refsIn = refsForUnit(root, u, rowsAll);
      const matsIn = materialsForUnit(root, u);
      const durIn = rowsIn.reduce((a, r) => a + (Number(r.dur) || 0), 0) || Number(u.durationSec) || 0;
      /* 2026-11-15：结构（①–④ + ⑤ 时间轴 + ⑥ 兜底）由程序钉死；agent 只提供 ⑤ 的文字 */
      let text = "";
      try {
        const voicesIn = voicesForUnit(root, refsIn, rowsIn);
        text = composeUnitPromptV2({ rows: rowsIn, refs: refsIn, durationSec: durIn || Number(u.durationSec), voices: voicesIn, looks: looksForUnit(root, u.covers), videos: videosForUnit(root, u) });
      } catch (e) {
        trace("[提示词] V2 拼装失败，退回旧 composer：" + String((e && e.message) || e));
      }
      if (!text) text = composeUnitPrompt(rowsIn, refsIn, matsIn, looksForUnit(root, u.covers).map((x) => x.text).join('；'));
      /* 用户手加素材的编号接在元素后面 */
      text = appendMaterialDuties(text, refsIn, matsIn);
      /*
       * 2026-11-15 定：**不再把 agent 写的整份提示词接进来**。
       * 实测它写的就是把表格抄成句子（「特写，店，…」），既违反时间轴写法、又丢机位。
       * 现在提示词 100% 由「表格列 + 程序结构」生成：agent 要改内容 → 改分镜表，别改提示词。
       * （adoptAgentScript 保留着，需要时传 forceAdopt 再启用。）
       */
      if (opts && opts.adoptAgent) text = adoptAgentScript(text, kept, rowsIn);
      const lc = lintComposedPrompt(text, { durationSec: durIn || Number(u.durationSec) });
      if (!lc.ok) trace("[提示词体检] " + u.id + "：" + lc.issues.join("；"));
      /* 指代不明（「地上那道缝」「那张设备」）：模型没有眼睛去猜是哪条缝、哪台设备 */
      const dx = lintDeixis(root, rowsIn, refsIn);
      if (dx.length) trace("[提示词体检] " + u.id + "：" + dx.join("；"));
      if (!text) continue;
      const durNow = durIn || Number(u.durationSec) || 0;
      if (text === kept) {
        /* 文字没变，但 durationSec 是旧分组的残留（实测 7s vs 实际 6s）—— 顺手修正，别让体检一直报 */
        if (durNow && Number(cur.durationSec) !== durNow) {
          gen.unitRows = gen.unitRows || {};
          gen.unitRows[u.id] = { ...cur, durationSec: durNow };
          made += 1;
        }
        continue;
      }
      gen.unitRows = gen.unitRows || {};
      gen.unitRows[u.id] = { ...cur, id: u.id, covers: (u.covers || []).map(String), prompt: text,
        durationSec: durIn || Number(u.durationSec) || 0, source: 'program', updatedAt: new Date().toISOString() };
      made += 1;
    }
    if (made || pruned) {
      writeGen(root, gen);
      trace('[提示词自动刷新] ' + root + ' 重算 ' + made + ' 份（程序源）');
    }
    return made;
  } catch (e) { trace('[提示词自动刷新] 失败：' + String((e && e.message) || e)); return 0; }
}

/**
 * 把 agent 写的【事件脚本】块接到程序拼好的提示词上（2026-11-15）。
 *
 * 分工：①–④ 与 ⑤ 的时间轴骨架由程序钉死；agent 只负责 ⑤ 的文字与 ⑥ 的细节。
 * 它写「镜头N：…」也没关系 —— 这里按 rows 的时长顺序把它们换成整数秒时间轴，
 * 免得 agent 一用 2.0 的写法整份提示词就不合规。
 */
function adoptAgentScript(programText, agentText, rows) {
  const prog = String(programText || '');
  const agent = String(agentText || '').trim();
  if (!agent) return prog;
  const grab = (s, head) => {
    const i = s.indexOf(head);
    if (i < 0) return '';
    const rest = s.slice(i + head.length);
    const j = rest.search(/\n【/);
    return (j >= 0 ? rest.slice(0, j) : rest).trim();
  };
  const agentBeats = grab(agent, '【事件脚本】') || (/【/.test(agent) ? '' : agent);
  if (!agentBeats) return prog;
  /* 切成一条条：既认「镜头N：」，也认「0-3s：」 */
  /*
   * 切分要点（实测踩过）：agent 常把三个镜写在同一行里（「镜头24：…。镜头25：…」），
   * 只按换行切会得到一整块，于是时间轴变成「0-9s：<三镜全挤一起>」。
   * 所以先按「镜头N：」切，再按行切，两种混着来都能拆开。
   */
  const normalized = String(agentBeats)
    .replace(/[<＜]([^<>＜＞\n]{1,20})[>＞]/g, '（音效：$1）')
    .replace(/\s*镜头\s*(\d+)\s*[：:]/g, '\n镜头$1：');
  const raw = normalized.split('\n').map((l) => l.trim()).filter(Boolean);
  const items = [];
  for (const line of raw) {
    const m = /^(?:镜头|镜)\s*\d+\s*[：:]\s*(.+)$/.exec(line);
    if (m) { items.push(m[1].trim()); continue; }
    const t = /^\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*s\s*[：:]\s*(.+)$/.exec(line);
    if (t) { items.push(t[1].trim()); continue; }
    items.push(line);
  }
  if (!items.length) return prog;
  /* 按 rows 的时长重排时间轴 */
  const durs = (rows || []).map((r) => Math.max(0, Number(r.dur) || 0));
  const total = durs.reduce((a, b) => a + b, 0) || items.length;
  const each = durs.length ? durs : items.map(() => total / items.length);
  const sec = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const out = [];
  let t = 0;
  for (let i = 0; i < items.length; i += 1) {
    const start = t;
    const end = i === items.length - 1 ? total : Math.round((t + (each[i] || 0)) * 10) / 10;
    out.push(sec(start) + '-' + sec(end) + 's：' + items[i]);
    t = end;
  }
  /* 用 agent 的 ⑤ 换掉程序的 ⑤（保留程序的 ⑥） */
  const iHead = prog.indexOf('【事件脚本】');
  if (iHead < 0) return prog;
  const after = prog.slice(iHead + '【事件脚本】'.length);
  const jNext = after.search(/\n【/);
  const tail = jNext >= 0 ? after.slice(jNext) : '\n';
  return prog.slice(0, iHead + '【事件脚本】'.length) + '\n' + out.join('\n') + tail;
}

/** 用户手加素材（没有元素、没有语义）也要出现在【参考素材职责】里，编号接在元素后面 */
function appendMaterialDuties(text, refsIn, materials) {
  if (!materials || !materials.length) return text;
  /* 起号必须跟 composer 用同一个筛子（skip/off/没图的元素不占号），否则素材编号整体错位 */
  const n0 = (refsIn || [])
    .filter((x) => x && x.state !== 'skip' && !x.off && (x.images || []).length)
    .reduce((a, x) => a + ((x.images || []).length || 0), 0);
  const lines = materials.map((m, i) => '@图片' + (n0 + i + 1) + '（' + String(m.label || ('素材' + (n0 + i + 1))) + '）是用户指定的参考素材，用途以事件脚本为准。');
  const head = '【参考素材职责】';
  const i = text.indexOf(head);
  if (i < 0) {
    /* 没有这一段就插在【主体与关系】前面 */
    const j = text.indexOf('【主体与关系】');
    if (j < 0) return text + '\n' + lines.join('\n');
    return text.slice(0, j) + head + '\n' + lines.join('') + '\n' + text.slice(j);
  }
  const after = text.slice(i + head.length);
  const k = after.search(/\n【/);
  const bodyEnd = k >= 0 ? i + head.length + k : text.length;
  return text.slice(0, bodyEnd) + '\n' + lines.join('\n') + text.slice(bodyEnd);
}

/**
 * 单元时间轴（2026-11-15 定）：把一组分镜按各自时长切成 `0-3s` 这样的整数秒区间。
 *
 * why 单独一个函数：2.5 只认整数秒时间轴，2.0 的「镜头N：」**一处都不许再产出**。
 * 以前这条拼装散在三个地方（V2 composer / 老 composer / agent 稿修补），各写各的，
 * 于是"改了一处、画布上还是镜头N"。时间轴只从这里算，别处一律引用。
 */
function unitTicks(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean);
  if (!list.length) return [];
  const sec = (n) => (Number.isInteger(n) ? String(n) : Number(n).toFixed(1));
  const durs = list.map((r) => Math.max(0, Number(r.dur) || 0));
  const total = durs.reduce((a, b) => a + b, 0) || list.length;
  const out = [];
  let t = 0;
  for (let i = 0; i < list.length; i += 1) {
    const start = t;
    const end = i === list.length - 1 ? total : Math.round((t + (durs[i] || 0)) * 10) / 10;
    out.push({ start, end, label: sec(start) + '-' + sec(end) + 's', row: list[i] });
    t = end;
  }
  return out;
}

function composeUnitPrompt(rows, refs, materials, lookText) {
  const beats = [];
  const notes = [];
  const speakers = [];
  const scenes = [];
  const ticks = unitTicks(rows);
  (rows || []).forEach((r, i) => {
    const shot = String(r.shot || '').trim();
    const pic = String(r.pic || '').trim();
    const cam = String(r.move || '').trim();
    const sc = /^([^｜|]{1,12})[｜|]/.exec(pic);
    if (sc) scenes.push(sc[1].trim());
    const camMoves = cam && !/^(固定|固定镜头|不动|静止|固定机位)$/.test(cam);
    const seg = [];
    let beat = [shot, pic].filter(Boolean).join('，');
    if (beat && camMoves) {
      /* 画面内容尾部常有「；光线：…」，运镜要挂在动作后面、光线前面（否则像在推光） */
      const tag = '（' + cam + '）';
      const iLight = beat.indexOf('；光线：');
      beat = iLight >= 0 ? beat.slice(0, iLight) + tag + beat.slice(iLight) : beat + tag;
    }
    if (beat) seg.push(beat);
    const talk = dialogueOfUnit(r.line, speakers);
    if (talk) seg.push(talk);
    /* 时间轴由 unitTicks 算；没有时长信息时退回序号，但**不写「镜头N」**（2.0 写法，2.5 不认） */
    const tick = ticks[i];
    if (seg.length) beats.push((tick ? tick.label : '第' + (i + 1) + '段') + '：' + seg.join('；'));
    if (r.note) notes.push(String(r.note).trim());
  });
  const keep = [];
  const uniqScene = [...new Set(scenes)];
  if (uniqScene.length === 1) keep.push('同一场景：' + uniqScene[0]);
  else if (uniqScene.length > 1) keep.push('场景按顺序：' + uniqScene.join(' → '));
  keep.push('人物身份、服装与站位连续');
  const uniqSpeaker = [...new Set(speakers)];
  if (uniqSpeaker.length) keep.push('说话人不互换：' + uniqSpeaker.join('、'));
  for (const n of notes) {
    /* 备注里常写「不要BGM；xx」这种复合句：按分号拆开再去重，否则多镜一起会重复 */
    for (const piece of String(n).split(/[；;]/).map((x) => x.trim()).filter(Boolean)) {
      if (!keep.includes(piece)) keep.push(piece);
    }
  }
  /*
   * 画风：**每一份提示词都要带**（模型没有记忆，不写它就自己编）。
   * 同一单元里口径一致 → 一行写清；逐镜不同（比如同组里实拍和手绘混剪、或者换了景的光色）→ 按镜头列。
   */
  const looks = (rows || []).map((r) => String(r.look || '').trim());
  const uniqLook = [...new Set(looks.filter(Boolean))];
  const lookLine = (() => {
    /* 2026-12-02：画风文字由「口径」节点传进来（表格画风列已取消） */
    const forced = String(lookText || '').trim();
    if (forced) return forced;
    if (!uniqLook.length) return '';
    /* 空单元格 = 继承上一行；去重后只剩一种口径就写一行 */
    if (uniqLook.length === 1) return uniqLook[0];
    const per = [];
    looks.forEach((x, i) => { if (x) per.push((ticks[i] ? ticks[i].label : '第' + (i + 1) + '段') + '：' + x); });
    return per.join('；');
  })();
  const parts = [];
  if (lookLine) { parts.push('【画风】'); parts.push(lookLine + '。'); }
  parts.push('【事件脚本】');
  parts.push(...beats);
  if (keep.length) { parts.push('【保持一致】'); parts.push(keep.join('；') + '。'); }
  /* 参考素材段按当前绑定算，拼到最前面（没有绑定就什么都不加） */
  return withFreshRefs(parts.join('\n'), rows, refs, materials);
}

/**
 * 提示词体检（用户 2026-11-04：「反正 agent 最后拼装出来的 prompt 都符合规范就行」）。
 *
 * 只管三条最容易被写错的，**只提醒不拦**（内容是创作，宿主不该替人删句子）：
 *   ① 不要 `【未采用素材】` 段 —— 我们只把声明过的素材塞给模型，没传的它看不见，不需要禁令；
 *   ② 参数分离：画幅「16:9」、清晰度「1080p」、帧率「24fps」不许写进正文；
 *   ③ 台词要用 `{}`（官方 + sd25-pe 的记号）；有「角色：内容」但整段没有 `{` 就是没标。
 * 另外顺手把 `【未采用素材】` 段剥掉，别让它在提示词里跟到生成。
 * @returns `{ text, issues }`
 */
function lintUnitPrompt(raw) {
  const issues = [];
  let text = String(raw || '').trim();
  /* ① 剥掉【未采用素材】段（到下一个小标题为止） */
  const noUse = /【未采用素材】[\s\S]*?(?=\n\s*【|$)/;
  if (noUse.test(text)) {
    text = text.replace(noUse, '').replace(/\n{3,}/g, '\n\n').trim();
    issues.push('已去掉【未采用素材】段 —— 我们的生成只带声明过的素材，不需要这条');
  }
  /* ② 参数不该写进正文 */
  const par = [];
  if (/\b\d{1,2}:\d{1,2}\b/.test(text)) par.push('画幅/比例');
  if (/\b\d{3,4}p\b|\b4k\b/i.test(text)) par.push('清晰度');
  if (/\b\d{1,3}\s*fps\b/i.test(text)) par.push('帧率');
  if (/画幅|分辨率|帧率/.test(text)) par.push('画幅/分辨率/帧率字样');
  if (par.length) issues.push('正文里有参数（' + [...new Set(par)].join('、') + '）—— 这些走接口参数，不写进提示词');
  /* ③ 台词记号 */
  if (/[：:]/.test(text) && !/\{/.test(text)) {
    issues.push('台词没用 `{}` 包起来（写成「角色说：{…}」）');
  }
  /*
   * ④ 事件脚本必须是**整数秒时间轴**（2026-11-15 改判据）。
   * 以前这里查的是"有没有「镜头N」"—— 那条判据本身就是 2.0 的写法，等于在教 agent 写错。
   * 现在反过来：出现「镜头N：」就是不合格。
   */
  if (/镜头\s*\d+\s*[：:]/.test(text)) {
    issues.push('【事件脚本】里还是「镜头N：」—— 2.5 只认整数秒时间轴（形如 0-3s：景别，机位，动作）');
  } else if (!/(^|\n)\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*s\s*[：:]/.test(text)) {
    issues.push('【事件脚本】没有整数秒时间轴（形如 0-3s：…）');
  }
  return { text, issues };
}

/** 一个单元当前的状态（任务在跑吗 / 有没有成片 / 提示词是什么）。 */
/**
 * 一组镜号对应的画风文字（分镜表「画风」列，去重压一行）。空 = 这几行没写画风。
 * 用户 2026-11-06：画风是**每个单元都要带**的东西，不能指望提示词里写死。
 */
/**
 * 一套画风的"口径"在哪（2026-12-02：单套画风 → [口径, 参考图]）。
 * 新结构：口径在子节点 look-text 的 md 里；老结构：还在单套画风自己的 md —— 两种都认。
 */
/**
 * 全片所有画风（2026-12-02 用户：「表格里的画风列没意义了，画风文字应该像参考素材一样连过去」）。
 * 每套画风 = 单套画风节点 + 它的「口径」子节点（正文在自己的 md 里）。
 * @returns {Array<{key:string,title:string,textKey:string,text:string}>}
 */
function lookStylesOf(root) {
  /*
   * 2026-12-03：这个函数要**解析整份 project.json + 读画风 md**，而它被 looksForUnit
   * 按「每个生成单元」调一次（实测 25 个片 PP.looks 合计 ~290ms）。
   * 输入只取决于「声明 + 工艺目录下的文件」，所以按 (root, 廉价指纹) 缓存；
   * 指纹 = project.json 与 工艺/ 下各文件的 size+mtime，改任何一个都会自动失效。
   */
  const _k = String(root).toLowerCase();
  /*
   * 指纹本身也要缓存：它有 readdir + 每个文件一次 stat，而本函数**每个生成单元调一次**
   * （25 个片 × 每个片十几个单元 ⇒ 几万次 stat，实测反而更慢）。
   * 同一次 state 重建里同一个片的指纹不会变，缓存 2 秒足够，够短也不会读到旧画风。
   */
  const _now = Date.now();
  let _ctx = LOOKSTYLES_STAMP_CTX.get(_k);
  if (!_ctx || _now - _ctx.at > 2000) {
    _ctx = { at: _now, stamp: lookStylesStamp(root) };
    LOOKSTYLES_STAMP_CTX.set(_k, _ctx);
  }
  const _stamp = _ctx.stamp;
  const _hit = LOOKSTYLES_MEMO.get(_k);
  if (_hit && _hit.stamp === _stamp) return _hit.value;
  const out = [];
  try {
    const decl = readDecl(join(root, DECL)).decl;
    const walk = (nodes) => {
      for (const n of nodes || []) {
        if (!n) continue;
        if (String(n.template || '') === 'look-one') {
          const kid = (n.children || []).find((c) => c && String(c.template || '') === 'look-text');
          const rel = (Array.isArray(kid && kid.md) ? kid.md.find(Boolean) : '') || (Array.isArray(n.md) ? n.md.find(Boolean) : '');
          let text = '';
          if (rel) {
            try {
              text = readFileSync(join(root, ...String(rel).split('/')), 'utf8')
                .split(/\r?\n/).map((s) => s.trim()).find((s) => s && !s.startsWith('#')) || '';
            } catch { /* 文件还没写 */ }
          }
          if (!text) { try { text = String(lookInfoOf(root, n).text || '').trim(); } catch { /* 忽略 */ } }
          out.push({
            key: String(n.key || ''),
            title: String(n.title || ''),
            textKey: String((kid && kid.key) || n.key || ''),
            text,
          });
        }
        walk(n.children);
      }
    };
    walk(decl.stages);
  } catch { /* 读不到就当没有画风 */ }
  if (LOOKSTYLES_MEMO.size > 200) LOOKSTYLES_MEMO.clear();
  LOOKSTYLES_MEMO.set(_k, { stamp: _stamp, value: out });
  return out;
}

/* lookStylesOf 的缓存（见上） */
const LOOKSTYLES_MEMO = new Map();
const LOOKSTYLES_STAMP_CTX = new Map();
/** 画风相关文件的廉价指纹：project.json + 工艺/ 下每个文件的 size+mtime */
function lookStylesStamp(root) {
  let acc = '';
  try {
    const st = statSync(join(root, DECL));
    acc += Math.round(st.mtimeMs) + ':' + st.size;
  } catch { acc += '0'; }
  try {
    const dir = join(root, '工艺');
    for (const f of readdirSync(dir)) {
      try {
        const st = statSync(join(dir, f));
        acc += '|' + f + ':' + Math.round(st.mtimeMs) + ':' + st.size;
      } catch { /* 单个文件读不到就算了 */ }
    }
  } catch { /* 没有工艺目录 */ }
  return acc;
}

/**
 * 某个生成单元（按 covers 镜号）用到的画风。
 * 绑定规则：画风元素（refs.json, kind=look）的 shots 命中单元镜号 → 命中；shots 为空/没有元素 →
 * 全片只有一套画风时默认全用（单画风片不需要任何操作）。
 * @returns {Array<{name:string,text:string,shots:string[]}>}
 */
function looksForUnit(root, covers, styles) {
  /*
   * 2026-12-03：这个函数在 state 重建的热路径上，**每个生成单元都要调一次**
   * （实测 25 个片 PP.looks 合计 264ms）。它的输入只取决于「画风节点文本 + refs 绑定 +
   * 本单元镜号」，重建期间不会变 ⇒ 按 (root, covers, refs 指纹) 缓存。
   */
  const nums0 = (covers || []).map(String).join(',');
  const stamp = looksStamp(root);
  const mk = 'lk|' + String(root).toLowerCase() + '|' + nums0 + '|' + stamp;
  const memo = Array.isArray(styles) ? null : LOOKS_MEMO.get(mk);
  if (memo) return memo;
  const list = Array.isArray(styles) ? styles : lookStylesOf(root);
  const nums = new Set((covers || []).map(String));
  let refs = [];
  try { refs = (cachedRefs(root).elements || []); } catch { refs = []; }
  const hit = [];
  for (const st of list) {
    if (!String(st.text || '').trim()) continue;
    const el = refs.find((x) => String(x.kind || '') === 'look' && String(x.nodeId || '') === st.key);
    const shots = (el && Array.isArray(el.shots) ? el.shots : []).map(String);
    if (shots.length && nums.size && !shots.some((s) => nums.has(s))) continue;
    hit.push({ name: st.title, text: String(st.text).trim(), shots });
  }
  if (!Array.isArray(styles)) {
    if (LOOKS_MEMO.size > 2000) LOOKS_MEMO.clear();
    LOOKS_MEMO.set(mk, hit);
  }
  return hit;
}

/* looksForUnit 的缓存（见上）：键里带 refs.json 的 mtime，改绑就自动失效 */
const LOOKS_MEMO = new Map();
function looksStamp(root) {
  try {
    const st = statSync(join(root, '.film', 'refs.json'));
    return String(Math.round(st.mtimeMs)) + ':' + st.size;
  } catch { return '0'; }
}

function lookInfoOf(root, lookNode) {
  const mdOf = (n2) => (Array.isArray(n2 && n2.md) ? n2.md.find(Boolean) : '');
  const pick = (rel) => {
    if (!rel) return '';
    try {
      const raw = readFileSync(join(root, ...String(rel).split('/')), 'utf8');
      return raw.split(/\r?\n/).map((s) => s.trim()).find((s) => s && !s.startsWith('#')) || '';
    } catch { return ''; }
  };
  const kids = Array.isArray(lookNode && lookNode.children) ? lookNode.children : [];
  const txtNode = kids.find((k) => k && String(k.template || '') === 'look-text');
  const fromChild = txtNode ? pick(mdOf(txtNode)) : '';
  if (fromChild) return { text: fromChild, from: 'look-text' };
  return { text: pick(mdOf(lookNode)), from: 'look-one' };
}

function lookTextForShots(root, shots) {
  /*
   * 2026-12-03：原来这个函数**每个生成单元都要把分镜表整份重读一遍再解析**
   * （画布 state 每次重建 × 每个片的每个单元）。输入只有「分镜文件内容 + 这几个镜号」，
   * 所以按 (root, 镜号, 文件指纹) 缓存 —— 一次重建里同一批镜号只解析一次。
   */
  let abs = '';
  let stamp = '0';
  let want0 = '';
  try {
    abs = join(root, ...storyboardSrc(root).split('/'));
    const st = statSync(abs);
    stamp = Math.round(st.mtimeMs) + ':' + st.size;
    want0 = (Array.isArray(shots) ? shots : []).map(String).join(',');
    const mk = 'lt|' + String(root).toLowerCase() + '|' + want0 + '|' + stamp;
    const cached = LOOKTEXT_MEMO.get(mk);
    if (cached !== undefined) return cached;
    const shape = storyboardShape();
    if (!shape || !existsSync(abs)) { LOOKTEXT_MEMO.set(mk, ''); return ''; }
    const data = parseTable(readFileSync(abs, 'utf8'), shape);
    if (!data) { LOOKTEXT_MEMO.set(mk, ''); return ''; }
    const want = want0 ? want0.split(',') : [];
    const seen = [];
    for (const g of data.groups || []) {
      for (const r of g.rows || []) {
        if (!want.includes(String(r.no || ''))) continue;
        const v = String(r.look || '').replace(/\s+/g, ' ').trim();
        if (v && !seen.includes(v)) seen.push(v);
      }
    }
    const out = seen.join(' / ');
    if (LOOKTEXT_MEMO.size > 4000) LOOKTEXT_MEMO.clear();
    LOOKTEXT_MEMO.set(mk, out);
    return out;
  } catch { return ''; }
}

/* lookTextForShots 的缓存（见上） */
const LOOKTEXT_MEMO = new Map();

/**
 * 把【画风】段拼进一段最终提示词（用户 2026-11-06：「有该元素的地方都要同步」）。
 * - 已有【画风】段 → 只换那一段的内容，别的一个字不动
 * - 没有 → 补在最前面（和 composeUnitPrompt 的顺序一致）
 * @param text - 原提示词（可能是 agent 写的、人改的、或程序合成的）
 * @param look - 画风文字（空 = 不动）
 */
function injectLookSection(text, look) {
  const want = String(look || '').replace(/\s+/g, ' ').trim();
  if (!want) return String(text || '');
  const src = String(text || '');
  const re = /【画风】\s*([\s\S]*?)(?=\n【|$)/;
  if (re.test(src)) {
    return src.replace(re, '【画风】\n' + want).replace(/【画风】\s*\n\s*\n/g, '【画风】\n' + want + '\n\n');
  }
  const sec = "【画风】\n" + want;
  /*
   * 段序（2026-11-09 定死）：**生成目标 → 画风 → 参考素材职责 → 主体与关系 → 事件脚本 → 保持一致**。
   * 画风紧跟生成目标：都是"这一条要什么"，读起来是同一口气；素材职责再往后。
   */
  const g0 = src.indexOf('【生成目标】');
  if (g0 >= 0) {
    const j0 = src.indexOf('\n【', g0 + 1);
    const at0 = j0 < 0 ? src.length : j0;
    return src.slice(0, at0).replace(/\s+$/, "") + "\n" + sec + src.slice(at0);
  }
  const k = src.indexOf('【事件脚本】');
  if (k > 0) return src.slice(0, k).replace(/\s+$/, "") + "\n" + sec + "\n" + src.slice(k);
  if (k === 0) return sec + "\n" + src;

  return sec + "\n\n" + src;
}

function unitStateOf(root, u, jobs, assets, view, genDoc) {
  const key = unitKeyOf(u.id);
  const gen = genDoc || readGen(root);
  const rec = (gen.unitRows || {})[String(u.id)] || null;
  const job = (jobs || []).find((j) => String(j.key) === key) || null;
  const list = (assets || []).filter((a) => String(a.node) === key);
  /*
   * ★ 2026-11-15 用户定（选 A）：**画布预览永远显示最新生成的那一条**。
   *
   * 原来是 shown = accepted || latest —— 有"采纳"就显示采纳的那条。但客户端从来没有
   * 采纳/取消采纳的入口（全文件搜不到），于是只要数据里出现一条 state='accepted'
   * （旧数据或接口调用），画布就会永久停在那条老片子上，重新生成多少次都不换、也撤不回来。
   * 用户要的是"我重新生成，画布跟着变"。
   *
   * 排序用 (at, 数组下标) 双键：同一毫秒写完的两条也能分出先后。
   */
  let shown = null;
  let shownIdx = -1;
  list.forEach((a, i) => {
    if (!shown) { shown = a; shownIdx = i; return; }
    const da = String(a.at || '');
    const db = String(shown.at || '');
    if (da > db || (da === db && i > shownIdx)) { shown = a; shownIdx = i; }
  });
  const brief = (a) => ({ id: a.id, src: a.src, type: a.type, at: a.at, model: String(a.model || ''), state: String(a.state || 'candidate') });
  const cands = list.filter((a) => String(a.state || '') !== 'rejected').sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 8);
  const status = job ? String(job.status) : (shown ? 'done' : 'idle');
  return {
    key,
    status,
    progress: job ? String(job.progress || '') : '',
    error: job ? String(job.error || '') : '',
    asset: shown ? brief(shown) : null,
    /* 采纳制已废弃（2026-11-15 选 A：预览=最新）；字段留空只为兼容旧读取方 */
    acceptedId: '',
    assets: cands.map(brief),
    /* 存过的提示词也要带画风：画风改了它就该跟着变（用户 2026-11-06） */
    prompt: (() => {
      const raw = rec ? String(rec.prompt || '') : '';
      /*
       * 2026-12-03：`lookTextForShots` 原来在**这里无条件算**，但它只有下面那条
       * 「退回存的稿」分支才用到；V2 现拼这条路根本不看它 ⇒ 改成用到时才算。
       */
      let lkCache;
      const lkOf = () => (lkCache === undefined ? (lkCache = lookTextForShots(root, u.covers || [])) : lkCache);
      const isHuman = rec && String(rec.source || '') === 'human' && raw.trim();
      /*
       * 画布上要看到的就是**真正发出去的那份**（2026-11-09，2026-11-15 加强）：
       * 点 ▶ 时 non-human 一律按 V2 现拼 ⇒ 画布也必须现拼，否则画布显示的是
       * 上一轮存下来的（可能是 agent 那份「镜头N」流水账），和请求里发出去的不是一份东西。
       * 只有 human（用户亲手改过）才原样显示。
       */
      if (!isHuman && view && Array.isArray(view.rows) && view.rows.length) {
        try {
          const durIn = view.rows.reduce((a, r) => a + (Number(r.dur) || 0), 0) || Number(u.durationSec) || 0;
          const made = stProf('pp.compose', () => composeUnitPromptV2({ rows: view.rows, refs: view.refs, durationSec: durIn, voices: view.voices, looks: stProf('pp.looks', () => looksForUnit(root, u.covers)), videos: stProf('pp.videos', () => videosForUnit(root, u)) }));
          if (made) return appendMaterialDuties(made, view.refs, view.materials);
        } catch (e) {
          trace('[画布提示词] V2 拼装失败，退回存的稿：' + String((e && e.message) || e));
        }
      }
      if (!raw) return '';
      /*
       * 画布上要看到的就是**真正发出去的那份**（2026-11-09）：
       * 参考素材段（@图片N）以前只在点 ▶ 时才拼，画布上看不到编号，人就无法核对。
       * view 由 unitViewOf() 给；没给就退回只看画风，行为不变。
       */
      if (view) return injectLookSection(withFreshRefs(raw, view.rows, view.refs, view.materials, view.voices), lkOf());
      return injectLookSection(raw, lkOf());
    })(),
    /*
     * 音色（2026-11-15）：这个单元会带哪些 @音频N。
     * 之前画布这份 prompt 重算时**没传 voices** ⇒ 显示出来的提示词里 @音频N 被剥掉，
     * 于是"音频挂上去了"这件事谁也看不见 —— 用户问的就是这个。
     */
    voices: ((view && view.voices) || []).map((v, i) => ({
      n: i + 1,
      name: String((v.el && v.el.name) || ''),
      src: String(v.src || ''),
    })),
    promptSource: rec ? String(rec.source || '') : '',
    model: rec ? String(rec.model || '') : '',
    params: rec && rec.params && typeof rec.params === 'object' ? rec.params : {},
  };
}

/* ══ 生成单元（镜头组）══════════════════════════════════════════════════
 *
 * 2026-11-03 用户指出的硬矛盾：
 *   分镜里大量镜头只有 1 秒甚至不到，而 Seedance 2.0/2.5 **最短只能生 4 秒**
 *   ⇒ 「生成任务」和「分镜行」**不是 1:1**。
 *   而且为了让一段连续动作不抖、不换脸，经常要**几个镜头一次生成**再剪开。
 *
 * 所以引入「生成单元」：一次生成任务 = 一个单元，覆盖 1..N 个分镜行；
 * 单元产出一条片子，**整条导出**，在剪辑软件里跟别的单元按顺序接起来。
 * 要拆镜？剪辑软件的自动分镜（场景检测）就能干 —— 程序**不记 in/out、不做切片/EDL**
 * （用户 2026-11-03 明确否掉了这套：一个任务出来的素材就是一条，别在数据层再切一遍）。
 * 分镜表仍是**剪辑单位**，单元是**素材单位** —— 两层，别混。
 *
 * 存 `.film/units.json`，跟 generation.json 分开：
 *   · generation.json 记「每一行的提示词/尝试/资产」，按镜号；
 *   · units.json 记「谁跟谁一起生成」，是分组决策。
 * 分组由 **agent** 出（它读得懂场景/动作连续性），程序只校验 + 落盘（见 filmflow_units）。
 */
const UNITS_FILE = join('.film', 'units.json');

/** 视频模型的最短/最长时长 —— 分组校验要用（跟 host/media/ark.js 的 VIDEO_MODELS 对齐）。 */
const VIDEO_SPAN = {
  'doubao-seedance-2-5-260628': { min: 4, max: 30 },
  'doubao-seedance-2-0-260128': { min: 4, max: 15 },
  'doubao-seedance-2-0-fast-260128': { min: 4, max: 15 },
  'doubao-seedance-2-0-mini-260615': { min: 4, max: 15 },
};
const DEFAULT_VIDEO_MODEL = 'doubao-seedance-2-5-260628';
/** 组内合计的"舒适上限"：超过它就别再往里塞（越长越漂）。 */
const UNIT_COMFORTABLE = 10;

/* ══ 参考素材（.film/refs.json）══════════════════════════════════════
 *
 * 设计见 `设计-参考素材.md`（2026-11-04）。三条判据：
 *   ① 一个元素 = 一套参考图的承载单位（要换图就换元素，没有 overrides）；
 *   ② 绑定只按元素、作用域全片 —— 任何一个单元里配对一次，全表生效；
 *   ③ agent 只提元素候选，图片只能由人绑（它判断不了哪张图是谁）。
 */
const REFS_FILE = join('.film', 'refs.json');
const MATERIAL_DIR = '素材';
/**
 * 跨片引用时复制进来的落点（2026-11-05）。
 * 为什么不直接引用外片路径：绑定存的是本片相对路径，搬片/打包时外片就断了。
 */
const REF_COPY_DIR = '.film/assets/refs';

/* ══ 连接线（2026-11-05 D39）════════════════════════════════════════════
 *
 * 用户：主体节点定义"有谁"，**图片节点兼做这个主体的图集容器**，它自动连到表格里
 * 所有含该元素的生成单元（画成"连接线"，常显、不进表格、不影响布局）；表格里的
 * 选图/换图照旧能点，但内部写回图片节点 —— 所以 **真相在图片节点**，`binding` 只是派生缓存。
 */
const MEDIA_NODE_FILE = join('.film', 'media.json');

function readMediaNodes(root) {
  const p = join(root, MEDIA_NODE_FILE);
  if (!existsSync(p)) return {};
  try {
    const j = readJsonCached(p, null);
    return j && typeof j === 'object' ? j : {};
  } catch { return {}; }
}

function writeMediaNodes(root, data) {
  const p = join(root, MEDIA_NODE_FILE);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  writeFileSync(tmp, JSON.stringify(data || {}, null, 2) + '\n', 'utf8');
  writeFileSync(p, readFileSync(tmp));
  try { writeFileSync(tmp, ''); } catch { /* 忽略 */ }
}

/** 树上所有节点：key → {key,title,kind,template,parentKey}。 */
function nodeIndexOf(root) {
  const map = new Map();
  try {
    const { decl } = readDecl(join(root, DECL));
    const walk = (list, parentKey) => {
      for (const n of list || []) {
        if (!n || !n.key) continue;
        map.set(String(n.key), {
          key: String(n.key),
          title: String(n.title || ''),
          kind: String(n.kind || ''),
          template: String(n.template || ''),
          parentKey: String(parentKey || ''),
        });
        walk(n.children, n.key);
      }
    };
    walk(decl && decl.stages, '');
  } catch { /* 读不到就当空树 */ }
  return map;
}

const isImageNode = (v) => v && v.kind === 'media' && (v.template === 'media-image' || v.template === '');
/** 音频节点（2026-12-02）：画布上的「音频/音色」节点——和图片节点同一套生成器卡片，只是产物是音频。 */
const isAudioNode = (v) => v && v.kind === 'media' && v.template === 'media-audio';

/** 元素 → 主体节点 key：先看 nodeId，再按标题（= 元素名）找。 */
function elementNodeKey(root, el, idx) {
  const m = idx || nodeIndexOf(root);
  const id = String((el && el.nodeId) || '');
  if (id && m.has(id)) return id;
  const name = String((el && el.name) || '').trim();
  if (!name) return '';
  for (const [k, v] of m) if (String(v.title || '').trim() === name) return k;
  return '';
}

/** 某个主体节点下挂的图片节点 key（用户：一个主体只允许一个图片节点，多余的不认）。 */
/**
 * 删掉一个元素在画布上的节点（用户 2026-11-06 定：删元素 → 节点跟着走）。
 * 顺序：先删它下面的图片节点，再删主体节点（force，避免被依赖挡住）。
 * @returns {number} 实际删掉的节点数
 */
function dropElementNodes(root, el, why) {
  let n = 0;
  try {
    const idx = nodeIndexOf(root);
    const subj = elementNodeKey(root, el, idx);
    if (!subj) return 0;
    for (const kid of imageNodeKeysOf(idx, subj)) {
      try { structureOp(root, { type: 'delete', key: kid, force: true, by: 'user', why: why || '元素已删除' }); n += 1; } catch { /* 忽略 */ }
    }
    try { structureOp(root, { type: 'delete', key: subj, force: true, by: 'user', why: why || '元素已删除' }); n += 1; } catch { /* 忽略 */ }
  } catch { /* 忽略 */ }
  return n;
}

function imageNodeKeysOf(idx, subjectKey) {
  const out = [];
  for (const [k, v] of idx) if (v.parentKey === subjectKey && isImageNode(v)) out.push(k);
  return out;
}

/**
 * 2026-12-09 用户：画布上「人物 ＋」应该有两个选项 —— 新建人物 / 直接取角色库里的某个角色。
 *
 * 取卡 = **复制一份进这部片**：文字块（角色.md）、参考图、音色都落到片目录。
 * 不引用全局卡：片里的角色是这一部片的设定，改了不该污染卡；卡是模板，
 * 片里改完想回存，画布上还有「存进角色库」。
 *
 * @param root 片子根
 * @param cardId 卡 id（listCards 的 id）
 * @param atKey 父节点 key（不给就取片里第一个「人物」容器）
 */
function useCardInProject(root, cardId, atKey) {
  const card = (listCards().items || []).find((x) => String(x.id) === String(cardId));
  if (!card) throw new Error('角色库里没有这张卡：' + cardId);
  const name = String(card.name || '').trim();
  if (!name) throw new Error('这张卡没有名字，取不出来');

  /* ① 父容器 */
  const idx0 = nodeIndexOf(root);
  let parentKey = String(atKey || '');
  if (parentKey && !idx0.has(parentKey)) parentKey = '';
  if (!parentKey) {
    for (const [k, v] of idx0) if (String(v.template || '') === 'character') { parentKey = String(k); break; }
  }
  if (!parentKey) throw new Error('这部片里还没有「人物」容器');

  /* ② 建角色框（标题 = 卡名）：框里自动铺好 图片 / 音色 / 身份 / 外貌 / 服装 / 性格 */
  const r = structureOp(root, { type: 'add', at: parentKey, template: 'frame-character', title: name, by: 'user', why: '从角色库取用「' + name + '」' });
  const key = String(r.key || '');
  if (!key) throw new Error('角色框建不出来');

  const kidsOf = (parentKey2) => {
    const idx = nodeIndexOf(root);
    const out2 = [];
    for (const [k, v] of idx) if (String(v.parentKey || '') === String(parentKey2)) out2.push(k);
    return out2;
  };
  const tplOfKey = (k) => String((nodeIndexOf(root).get(k) || {}).template || '');

  /* ③ 正文：卡的每个 `## 小节` → 框里的文字节点（标题 = 小节名，正文 = 内容） */
  const sections = (Array.isArray(card.sections) && card.sections.length)
    ? card.sections
    : parseCardSections(cardTextOf(card));
  const textWritten = [];
  for (const sec of sections) {
    const t = String(sec.title || '').trim();
    if (!t) continue;
    let tk = kidsOf(key).find((k) => tplOfKey(k) === 'frame-text' && String((nodeIndexOf(root).get(k) || {}).title || '').trim() === t);
    if (!tk) {
      try {
        const made = structureOp(root, {
          type: 'add', at: key, template: 'frame-text', title: t,
          md: '工艺/角色/' + String(key) + '/' + t + '.md',
          internal: true, by: 'user', why: '取卡时带上文字块「' + t + '」',
        });
        tk = String(made.key || '');
      } catch (e) { trace('[取卡] 文字节点「' + t + '」建不了：' + String((e && e.message) || e)); }
    }
    if (!tk) continue;
    const rec = nodeIndexOf(root).get(tk) || {};
    const rel = Array.isArray(rec.md) ? String(rec.md.find(Boolean) || '') : '';
    if (!rel) continue;
    try {
      const abs2 = join(root, ...rel.split('/'));
      mkdirSync(dirname(abs2), { recursive: true });
      writeFileSync(abs2, '# ' + t + '\n\n' + String(sec.body || '').trim() + '\n', 'utf8');
      textWritten.push(t);
    } catch (e) { trace('[取卡] 写文字节点失败：' + String((e && e.message) || e)); }
  }

  /* ④ 图 / 音色：复制进 素材/，登记到 media.json */
  const all = readMediaNodes(root);
  const kids = kidsOf(key);
  const imgKey = kids.find((k) => tplOfKey(k) === 'media-image') || '';
  const audKey = kids.find((k) => tplOfKey(k) === 'media-audio') || '';
  const matDir = join(root, '素材');
  try { mkdirSync(matDir, { recursive: true }); } catch { /* 已存在 */ }
  const relOf = (abs) => relative(root, abs).split('\\').join('/');
  const now = new Date().toISOString();
  const uniq = (base) => {
    let dest = join(matDir, base);
    for (let i = 2; existsSync(dest); i++) {
      const ext = extname(base);
      dest = join(matDir, base.slice(0, base.length - ext.length) + '-' + i + ext);
    }
    return dest;
  };

  /* 图片节点只有一张图：成品图优先，其次第一张参考图 */
  const onePic = (card.outImage && card.outImage.file)
    ? card.outImage
    : ((Array.isArray(card.images) && card.images[0]) || null);
  let picRel = '';
  if (onePic) {
    const srcAbs = cardFilePath(card.id, String(onePic.file || ''));
    if (srcAbs && existsSync(srcAbs)) {
      const dest = uniq(name + '-图' + (extname(srcAbs) || '.png'));
      copyFileSync(srcAbs, dest);
      picRel = relOf(dest);
    }
  }
  if (imgKey && picRel) {
    const rec = all[imgKey] && typeof all[imgKey] === 'object' ? all[imgKey] : {};
    rec.latest = { src: picRel, type: 'image', by: 'user', manual: true, at: now };
    if (rec.images) delete rec.images;
    all[imgKey] = rec;
  }

  let voiceRel = '';
  if (card.voice && card.voice.file) {
    const srcAbs = cardFilePath(card.id, String(card.voice.file));
    if (srcAbs && existsSync(srcAbs)) {
      const dest = uniq(name + '-音色' + (extname(srcAbs) || '.mp3'));
      copyFileSync(srcAbs, dest);
      voiceRel = relOf(dest);
    }
  }
  /* 参考音频（卡的 voiceRefs）= 音频节点的 media.refAudios */
  const refAuds = [];
  for (const r of (Array.isArray(card.voiceRefs) ? card.voiceRefs : [])) {
    const srcAbs = cardFilePath(card.id, String((r && r.file) || ''));
    if (!srcAbs || !existsSync(srcAbs)) continue;
    const dest = uniq(name + '-参考音频' + (refAuds.length ? '-' + (refAuds.length + 1) : '') + (extname(srcAbs) || '.mp3'));
    copyFileSync(srcAbs, dest);
    refAuds.push(relOf(dest));
  }
  if (audKey && (voiceRel || refAuds.length)) {
    const rec = all[audKey] && typeof all[audKey] === 'object' ? all[audKey] : {};
    if (voiceRel) rec.latest = { src: voiceRel, type: 'audio', by: 'user', manual: true, at: now };
    if (refAuds.length) rec.media = { ...(rec.media || {}), refAudios: refAuds };
    all[audKey] = rec;
  }
  if (picRel || voiceRel || refAuds.length) writeMediaNodes(root, all);
  clearProjectCache();
  try { syncRefsFromNodes(root); } catch { /* 元素同步失败不影响取卡 */ }
  return { ok: true, key, title: name, images: picRel ? 1 : 0, voice: !!voiceRel, voiceRefs: refAuds.length, texts: textWritten.length };
}


/**
 * 画风库（2026-12-09 用户：「在素材库里面再建一个画风库，机制与角色库基本相同」）。
 *
 * 取一套画风 = 复制一份进这部片：建「画风一」节点 → 口径写进它的「口径」子节点 →
 * 参考图拷进 素材/ 并挂到它的参考图子节点。
 */
function useStyleInProject(root, cardId, atKey) {
  const card = (listStyles().items || []).find((x) => String(x.id) === String(cardId));
  if (!card) throw new Error('画风库里没有这套：' + cardId);
  const name = String(card.name || '').trim();
  if (!name) throw new Error('这套画风没有名字');

  const idx0 = nodeIndexOf(root);
  let parentKey = String(atKey || '');
  if (parentKey && !idx0.has(parentKey)) parentKey = '';
  if (!parentKey) {
    for (const [k, v] of idx0) if (String(v.template || '') === 'look') { parentKey = String(k); break; }
  }
  if (!parentKey) throw new Error('这部片里还没有「画风」容器');

  /* 片里已经有同名画风 → 就地更新（口径 + 补图），不再建第二套 */
  let key = '';
  for (const [k, v] of idx0) {
    if (String(v.template || '') === 'look-one' && String(v.title || '').trim() === name) { key = String(k); break; }
  }
  let reused = !!key;
  if (!key) {
    const r = structureOp(root, {
      type: 'add', at: parentKey, template: 'look-one', title: name,
      by: 'user', why: '从画风库取用「' + name + '」',
    });
    key = String(r.key || '');
  }
  if (!key) throw new Error('画风节点建不出来');

  const idx1 = nodeIndexOf(root);
  const kidKeys = [];
  for (const [k, v] of idx1) if (String(v.parentKey || '') === key) kidKeys.push(String(k));
  const textKey = kidKeys.find((k) => String((idx1.get(k) || {}).template || '') === 'look-text') || '';
  const imgKey = kidKeys.find((k) => String((idx1.get(k) || {}).template || '') === 'media-image') || '';

  /* 口径：写进「口径」子节点的 md（片里就是这套位置；没有子节点就退回本节点 md） */
  const text = String(card.text || '').trim();
  if (text) {
    const rec = (textKey && idx1.get(textKey)) || idx1.get(key) || {};
    const rel = Array.isArray(rec.md) ? String(rec.md[0] || '') : '';
    if (rel) {
      const abs = join(root, rel);
      try { if (existsSync(abs)) copyFileSync(abs, abs + '.bak'); } catch { /* 备份失败不拦 */ }
      writeFileSync(abs, '# ' + name + '\n\n' + text + '\n', 'utf8');
    }
  }

  /* 参考图：复制进 素材/，挂到这个画风的参考图节点 */
  const all = readMediaNodes(root);
  const matDir = join(root, '素材');
  try { mkdirSync(matDir, { recursive: true }); } catch { /* 已存在 */ }
  const relOf = (abs) => relative(root, abs).split('\\').join('/');
  const now = new Date().toISOString();
  const uniq = (base) => {
    let dest = join(matDir, base);
    for (let i = 2; existsSync(dest); i++) {
      const ext = extname(base);
      dest = join(matDir, base.slice(0, base.length - ext.length) + '-' + i + ext);
    }
    return dest;
  };
  const copied = [];
  for (const im of (Array.isArray(card.images) ? card.images : [])) {
    const srcAbs = styleFilePath(card.id, String((im && im.file) || ''));
    if (!srcAbs || !existsSync(srcAbs)) continue;
    const dest = uniq(name + '-画风' + (copied.length ? '-' + (copied.length + 1) : '') + (extname(srcAbs) || '.png'));
    copyFileSync(srcAbs, dest);
    copied.push(relOf(dest));
  }
  if (imgKey && copied.length) {
    const rec = all[imgKey] && typeof all[imgKey] === 'object' ? all[imgKey] : {};
    const old = Array.isArray(rec.images) ? rec.images.slice() : [];
    const have = new Set(old.map((x) => String((x && x.src) || '')));
    for (const src of copied) if (!have.has(src)) { have.add(src); old.push({ id: 'i' + (old.length + 1), src, by: 'user', at: now }); }
    rec.images = old;
    all[imgKey] = rec;
    writeMediaNodes(root, all);
  }
  clearProjectCache();
  try { syncRefsFromNodes(root); } catch { /* 元素同步失败不影响取画风 */ }
  return { ok: true, key, title: name, reused, images: copied.length, textSet: !!text };
}

/** 把片里的单套画风存进画风库（画布上「存进画风库」）。 */
function ingestStyleFromNode(root, nodeKey) {
  const looks = lookStylesOf(root);
  const hit = looks.find((x) => String(x.key) === String(nodeKey))
    || looks.find((x) => String(x.title) === String(nodeKey));
  if (!hit) throw new Error('这部片里没有这套画风：' + nodeKey);
  const name = String(hit.title || '').trim() || '未命名画风';
  const card = saveStyle({ name, text: String(hit.text || '') }).card;
  const idx = nodeIndexOf(root);
  const all = readMediaNodes(root);
  const files = [];
  for (const nk of imageNodeKeysOf(idx, String(hit.key))) {
    for (const im of ((all[nk] && all[nk].images) || [])) {
      const src = String((im && im.src) || '');
      if (!src) continue;
      const abs = join(root, ...src.replace(/\\/g, '/').split('/'));
      if (existsSync(abs)) files.push({ abs, from: { project: basename(root) } });
    }
  }
  const j = addStyleFiles(card.id, files);
  clearProjectCache();
  return { ok: true, card: j.card, added: j.added, skipped: j.skipped };
}

function voicesForRefs(root, refList) {
  const out = [];
  for (const el of refList || []) {
    const src = voiceSrcOf(root, el);
    if (!src) continue;
    /* 同一个角色在 refs.json 里被建过两条（都叫「林」）⇒ 同一段音频只编一次号 */
    if (out.some((v) => v.src === src)) continue;
    out.push({ el, src });
  }
  return out;
}

/**
 * 这个单元用得上的音色（2026-11-15）。
 * 两条来源，取并集、按音频路径去重：
 *   ① 单元已经引用的元素（refList）里有音色的；
 *   ② **台词里说话的人**哪怕没被当参考图引用，也要带上音色 —— 实测 u10（镜17「唐老板：…」）的
 *      refList 是空的，只按 refs 算就会漏掉唐老板的音色，那一段就变成无音色生成。
 */
function voicesForUnit(root, refList, voicesRows) {
  /*
   * ★ 2026-11-15 用户纠正：「参考音频和参考图的判断逻辑、操作逻辑对 Agent 来说基本一模一样，
   *   音频也是**跨单元**才需要」。所以音色**只跟着 refList 走**，和 `@图片N` 同一套：
   *   · Agent 在 `elements` 里列了谁，谁就进这个单元的参考；
   *   · 该元素有图 → `@图片N`；有音频 → `@音频N`。
   * 不搞"台词里出现说话人就偷偷补音色"——那会与参考图行为不一致，还会掩盖
   * 「该列元素却没列」这种真实缺口（缺口由 voiceGapsOf 报到工具回执里，提醒不代补）。
   */
  const out = [];
  const push = (el) => {
    const src = voiceSrcOf(root, el);
    if (!src) return;
    if (out.some((v) => v.src === src)) return;
    out.push({ el, src });
  };
  /*
   * ★ 2026-11-15 用户最终口径（纠正了我两次）：
   *   「不是只有林说话的时候才需要参考音频吗？」
   *
   * ⇒ 音色只跟「这个人本单元有没有台词」走，**与 refList 无关**：
   *   · 参考图管长相，人在画面里就要一致 → 按 refList；
   *   · 参考音频管说话，不说话就不该把他的音色发给模型 → 只看台词列。
   * 实测反例：林在 9 个单元里"出现过"，但只有 u10 有他的台词；
   * 按 refList 算会给那 9 个单元全都带上林的音色，既浪费、又干扰模型判断"这镜没人说话"。
   */
  try {
    const refsAll = readRefs(root);
    const speakers = new Set();
    for (const r of Array.isArray(voicesRows) ? voicesRows : []) {
      const m = /^\s*([^：:（(]{1,12})[（(]?[^：:]*[：:]/.exec(String(r.line || ""));
      if (!m) continue;
      const nm = m[1].trim();
      /* 音效/环境音/配乐/字幕 这些不是"人"，不参与音色匹配 */
      if (/^(音效|环境音|环境声|配乐|音乐|字幕)$/.test(nm)) continue;
      speakers.add(nm);
    }
    if (speakers.size) {
      const seenNode = new Set();
      for (const nm of speakers) {
        const el = (refsAll.elements || []).find(
          (x) => String(x.kind || "") === "person"
            && [String(x.name || ""), ...(Array.isArray(x.aliases) ? x.aliases : [])]
              .some((n) => String(n).trim() === nm || refNameKey(n) === refNameKey(nm)),
        );
        if (!el) continue;
        const nodeKey = String(el.nodeId || el.base || el.name || "");
        if (seenNode.has(nodeKey)) continue;
        seenNode.add(nodeKey);
        push(el);
      }
    }
  } catch { /* 读不到元素库就没有音色 */ }
  return out;
}

/**
 * 音色缺口：这几镜有人说话、那人也有音频素材，但**这个单元没把他列进参考**。
 * 和"没列元素→没有参考图"是同一类缺口，只提醒、不替 agent 补。
 * @returns {Array<{name:string, shots:string[]}>}
 */
function voiceGapsOf(root, rows, refList) {
  const have = new Set((refList || []).map((el) => refNameKey(el.name || '')));
  let refs = null;
  try { refs = readRefs(root); } catch { return []; }
  const gaps = new Map();
  for (const r of rows || []) {
    const m = /^\s*([^：:|，,]{1,12})\s*[：:]/.exec(String(r.line || ''));
    if (!m) continue;
    const key = refNameKey(m[1]);
    if (have.has(key)) continue;
    const el = (refs.elements || []).find(
      (x) => [String(x.name || ''), ...(Array.isArray(x.aliases) ? x.aliases : [])].map(refNameKey).includes(key),
    );
    if (!el || !voiceSrcOf(root, el)) continue;
    const nm = m[1].trim();
    const cur = gaps.get(nm) || { name: nm, shots: [] };
    const no = String(r.no || '');
    if (no && !cur.shots.includes(no)) cur.shots.push(no);
    gaps.set(nm, cur);
  }
  return [...gaps.values()];
}

function mediaNodeImages(root, key) {
  const all = cachedMediaNodes(root);
  const rec = all[String(key)] || {};
  const out = Array.isArray(rec.images) ? rec.images.filter((x) => x && x.src) : [];
  /*
   * ★ 2026-11-15：用户用「＋ 成品图」把图放进「XXX 参考图」节点时，图落在 `latest`（manual），
   *   不在 `images[]` 里 —— 于是 board / 节点报告一律说"参考图还空着"，agent 看不见人已经放好的图。
   *   这里把**用户手放的成品**也算成这个节点的图（生成出来的 latest 不 manual，不会被误当参考图）。
   */
  const man = rec.latest && rec.latest.manual && rec.latest.src ? String(rec.latest.src) : '';
  if (man && !out.some((x) => String(x.src) === man)) out.push({ src: man, id: 'latest', by: 'user' });
  return out;
}

/**
 * 音频节点的**参考音频**列表（2026-12-02）。
 *
 * ⚠ 权威来源是节点自己的 `media.refAudios`（见 state 的 mediaAudios 字段），
 * 不再从 .film/media.json 的 images[] 里猜 —— 一套数据只能有一个源。
 * 这个函数留着只给诊断用（列出 media.json 里混进来的音频）。
 */
function mediaNodeRefAudios(root, key) {
  const all = cachedMediaNodes(root);
  const rec = all[String(key)] || {};
  return (Array.isArray(rec.images) ? rec.images : [])
    .filter((x) => x && x.src && /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(String(x.src)));
}

/**
 * 某个元素的**音色参考音频**（2026-11-15）。
 * 两个来源，按优先级：
 *   ① 元素绑定上的 `binding[el].audio[]`（显式绑定）
 *   ② 该主体节点下面挂的**音频节点**里的音频（latest 或第一张）—— 和"图片节点当参考图容器"同一个心智模型
 * @returns {string} 片目录内的相对路径，没有就是空串
 */
function voiceSrcOf(root, el, idxIn, allIn) {
  const id = String((el && el.id) || '');
  try {
    const b = ((readRefs(root).binding || {})[id] || {});
    if (Array.isArray(b.audio) && b.audio.length) return String(b.audio[0]);
  } catch { /* 没有绑定 */ }
  try {
    const idx = idxIn || nodeIndexOf(root);
    const all = allIn || readMediaNodes(root);
    const subj = elementNodeKey(root, el, idx);
    if (!subj) return '';
    for (const [k, v] of idx) {
      if (v.parentKey !== subj) continue;
      if (String(v.kind || '') !== 'media') continue;
      const tpl = String(v.template || '');
      const rec = all[k] || {};
      const looksAudio = tpl === 'media-audio' || String(rec.type || '') === 'audio';
      if (!looksAudio) continue;
      const cand = (rec.latest && rec.latest.src) || (((rec.images || [])[0] || {}).src) || '';
      if (cand) return String(cand);
    }
  } catch { /* 忽略 */ }
  return '';
}


/**
 * 用图片节点重算元素绑定（真相反转）。
 * 规则：元素能对上主体节点、且该主体下的图片节点有图 → 用节点里的图覆盖 binding；
 * 对不上或没图 → **不动老绑定**（保证旧数据与"只存在表格里"的用法不炸）。
 * @returns {number} 改动数
 */
function syncRefsFromNodes(root) {
  const refs = cachedRefs(root);
  const idx = nodeIndexOf(root);
  const all = cachedMediaNodes(root);
  let changed = 0;
  /*
   * ★ 2026-11-15：**先补元素**。用户把图放进「硬币·参考图」这种节点，但元素库里没有
   *   "硬币"这一条（表格的 elements 从没列过它）⇒ 画布上有图、盘点却说"还空着"。
   *   规则：主体节点（挂在 人物/场景/道具/画风 下面）只要有图（images 或手放成品），
   *   而元素库里没有同名元素 ⇒ 就地补一条，并绑定这些图。
   */
  try {
    const KIND_BY_PARENT = { 角色: 'person', 人物: 'person', 场景: 'scene', 道具: 'prop', 画风: 'look' };
    const parentOf = new Map();
    const walkIdx = (stages) => {
      const rec = (list) => {
        for (const n of list || []) {
          for (const c of n.children || []) parentOf.set(String(c.key || ''), String(n.title || ''));
          rec(n.children);
        }
      };
      rec(stages);
    };
    try { walkIdx(JSON.parse(readFileSync(join(root, DECL), 'utf8')).stages || []); } catch { /* 没有声明 */ }
    const have = new Set((refs.elements || []).map((e) => refNameKey(e.name || '')));
    let nextId = 1;
    for (const e of refs.elements || []) {
      const m0 = /^e(\d+)$/.exec(String(e.id || ''));
      if (m0) nextId = Math.max(nextId, Number(m0[1]) + 1);
    }
    let seeded = 0;
    for (const [key, v] of idx) {
      if (!v || !v.key) continue;
      const kind = KIND_BY_PARENT[parentOf.get(String(key)) || ''];
      if (!kind) continue;
      const name = String(v.title || '');
      if (!name || have.has(refNameKey(name))) continue;
      const imgs = [];
      for (const nk of imageNodeKeysOf(idx, key)) {
        for (const im of (all[nk] && all[nk].images) || []) if (im && im.src) imgs.push(String(im.src));
        const lr = all[nk] && all[nk].latest;
        if (lr && lr.manual && lr.src && !imgs.includes(String(lr.src))) imgs.push(String(lr.src));
      }
      if (!imgs.length) continue;
      const id = 'e' + nextId++;
      refs.elements = refs.elements || [];
      refs.elements.push({ id, name, kind, nodeId: String(key), shots: [], seededBy: 'syncRefsFromNodes', at: new Date().toISOString() });
      refs.binding = refs.binding || {};
      refs.binding[id] = { images: imgs, at: new Date().toISOString() };
      have.add(refNameKey(name));
      seeded += 1;
      changed += 1;
    }
    if (seeded) trace('[参考素材] 补了 ' + seeded + ' 条元素（节点上有图但元素库没有）');
  } catch (e) {
    trace('[参考素材] 补元素失败：' + String((e && e.message) || e).slice(0, 120));
  }
  for (const el of refs.elements || []) {
    const subj = elementNodeKey(root, el, idx);
    if (!subj) continue;
    if (String(el.nodeId || '') !== subj) { el.nodeId = subj; changed += 1; }
    const imgs = [];
    for (const nk of imageNodeKeysOf(idx, subj)) {
      for (const im of (all[nk] && all[nk].images) || []) if (im && im.src) imgs.push(String(im.src));
      /* 用户手放的成品图也算这个主体的图（2026-11-15：场景参考图是这么放进来的） */
      const lr = all[nk] && all[nk].latest;
      if (lr && lr.manual && lr.src && !imgs.includes(String(lr.src))) imgs.push(String(lr.src));
    }
    if (!imgs.length) continue;
    const cur = ((refs.binding || {})[String(el.id)] || {}).images || [];
    if (cur.join('|') !== imgs.join('|')) {
      refs.binding = refs.binding || {};
      refs.binding[String(el.id)] = { images: imgs, at: new Date().toISOString() };
      changed += 1;
    }
  }
  if (changed) writeRefs(root, refs); clearProjectCache();
  return changed;
}

/**
 * 表格节点上的连线清单：每个"有图且被至少一个单元引用的主体"一条。
 * 客户端据此画 连接线（图片节点 → 每个单元的素材格左缘）。
 */
function linkNodesOf(root, units) {
  const out = [];
  try {
    const idx = nodeIndexOf(root);
    const all = cachedMediaNodes(root);
    const refs = cachedRefs(root);
    for (const el of refs.elements || []) {
      const subj = elementNodeKey(root, el, idx);
      if (!subj) continue;
      const keys = imageNodeKeysOf(idx, subj);
      /* 连接线表达的是"这个单元用到这个主体"，**有没有图都要连**（用户 2026-11-05 第 4 条） */
      const imgs = [];
      for (const nk of keys) {
        for (const im of (all[nk] && all[nk].images) || []) if (im && im.src) imgs.push(String(im.src));
        const lr2 = all[nk] && all[nk].latest;
        if (lr2 && lr2.manual && lr2.src && !imgs.includes(String(lr2.src))) imgs.push(String(lr2.src));
      }
      const hitUnits = (units || [])
        .filter((u) => (u.refs || []).some((r) => String(r.id) === String(el.id) && !r.off))
        .map((u) => String(u.id));
      if (!hitUnits.length) continue;
      out.push({ nodeKey: keys[0], subjectKey: subj, elementId: String(el.id), name: String(el.name || ''), image: imgs[0], images: imgs, units: hitUnits });
      /*
       * 音色连线（2026-11-15 用户：「也没看到连线」）：音频节点同样画到用它的单元。
       * subjectKey 用**音频节点自己的 key**，线就从那个音频节点出发，而不是从人物节点。
       */
      /*
       * 画风连线（2026-12-02 用户：画风文字像参考素材一样，一根线连到用到它的地方）。
       * 起点 = 「口径」子节点（没有就退回单套画风），终点 = 用到这套画风的生成单元行。
       * 绑定：refs 元素（kind=look）的 shots 命中单元 covers；shots 为空 ⇒ 全片都用它。
       */
      try {
        const decl = readDecl(join(root, DECL)).decl;
        let node = null;
        const findNode = (nodes) => {
          for (const n of nodes || []) {
            if (!n) continue;
            if (String(n.key || '') === String(el.nodeId || '')) { node = n; return true; }
            if (findNode(n.children)) return true;
          }
          return false;
        };
        findNode(decl.stages);
        if (node && String(node.template || '') === 'look-one') {
          const kid = (node.children || []).find((c) => c && String(c.template || '') === 'look-text');
          const startKey = String((kid && kid.key) || node.key || '');
          const shots = (el.shots || []).map(String);
          const linkUnits = (units || [])
            .filter((u) => {
              const covers = (u.covers || []).map(String);
              if (!shots.length) return covers.length > 0;
              return covers.some((no) => shots.includes(no));
            })
            .map((u) => String(u.id));
          if (startKey && linkUnits.length) {
            out.push({
              nodeKey: startKey,
              subjectKey: startKey,
              elementId: String(el.id || ''),
              name: String(el.name || ''),
              units: linkUnits,
              kind: 'look',
            });
          }
        }
      } catch { /* 画不出线不影响别的 */ }
      try {
        const vsrc = voiceSrcOf(root, el);
        if (vsrc) {
          let audioKey = '';
          for (const [k, v] of idx) {
            if (v.parentKey !== subj) continue;
            if (String(v.kind || '') !== 'media') continue;
            const tpl = String(v.template || '');
            const rec = all[k] || {};
            const looksAudio = tpl === 'media-audio' || String(rec.type || '') === 'audio';
            if (!looksAudio) continue;
            const cand = (rec.latest && rec.latest.src) || (((rec.images || [])[0] || {}).src) || '';
            if (cand) { audioKey = k; break; }
          }
          if (audioKey) {
            out.push({ nodeKey: audioKey, subjectKey: audioKey, elementId: String(el.id), name: String(el.name || '') + ' 音色', image: vsrc, images: [vsrc], units: hitUnits, kind: 'voice' });
          }
        }
      } catch { /* 画不出线不影响别的 */ }
    }
  } catch { /* 连线算不出来不影响画布 */ }
  return out;
}

function readRefs(root) {
  const p = join(root, REFS_FILE);
  const empty = { version: 1, elements: [], binding: {}, materials: [], materialSeq: 0, at: '' };
  if (!existsSync(p)) return empty;
  try {
    const j = readJsonCached(p, null);
    if (!j) throw new Error('read');
    const materials = Array.isArray(j && j.materials) ? j.materials : [];
    return {
      version: 1,
      elements: Array.isArray(j && j.elements) ? j.elements : [],
      binding: j && typeof j.binding === 'object' && j.binding ? j.binding : {},
      materials,
      materialSeq: Number.isFinite(Number(j && j.materialSeq)) ? Number(j.materialSeq) : materials.length,
      /* 单元级"不用某主体"（D39）：{u01: ['e3']} */
      unitOptOut: j && typeof j.unitOptOut === 'object' && j.unitOptOut ? j.unitOptOut : {},
      at: String((j && j.at) || ''),
    };
  } catch { return empty; }
}

/*
 * 一次请求内的缓存（2026-11-27）。refs.json / media.json 在一次 state 里会被
 * 每个生成单元各读一遍（37 单元 = 上百次 JSON.parse），全部改成同一份。
 * 谁写了这两个文件，谁负责 clearProjectCache()。
 */
const PROJECT_CACHE = { root: '', refs: null, media: null };
/* 本次请求里哪些项目已经播过元素（seedRefElements 很重，别每个单元都跑） */
const SEED_ONCE = new Set();
function cachedRefs(root) {
  if (PROJECT_CACHE.root !== root) { PROJECT_CACHE.root = root; PROJECT_CACHE.refs = null; PROJECT_CACHE.media = null; }
  if (!PROJECT_CACHE.refs) PROJECT_CACHE.refs = readRefs(root);
  return PROJECT_CACHE.refs;
}
function cachedMediaNodes(root) {
  if (PROJECT_CACHE.root !== root) { PROJECT_CACHE.root = root; PROJECT_CACHE.refs = null; PROJECT_CACHE.media = null; }
  if (!PROJECT_CACHE.media) PROJECT_CACHE.media = readMediaNodes(root);
  return PROJECT_CACHE.media;
}
function clearProjectCache() {
  PROJECT_CACHE.root = '';
  PROJECT_CACHE.refs = null;
  PROJECT_CACHE.media = null;
  /*
   * ★ 2026-12-09 修（用户截图：素材格空着、提示词里没有【参考素材职责】）：
   *
   * 单元级的 memo（`unitrefs:<单元>:<覆盖镜号>`）以前**没人清** —— 这个函数只重置
   * 上面三个键。于是进程里第一次算出来是什么，之后就永远是什么：表还是空的时候算过一次
   * `[]`，之后绑图、写角色名、改 shots 都不重算 ⇒ 画布素材格一直空、生成时真的不带参考图，
   * **只有重启程序才恢复**（实测：重启前 refs=[]，重启后立刻有林 + @图片1）。
   * 谁写 refs.json / media.json / 分镜表，都会走到这里，所以在这里统一清干净。
   */
  for (const k of Object.keys(PROJECT_CACHE)) if (k.startsWith('unitrefs:')) delete PROJECT_CACHE[k];
}


function writeRefs(root, data) {
  const p = join(root, REFS_FILE); clearProjectCache();
  mkdirSync(dirname(p), { recursive: true });
  const body = {
    version: 1,
    elements: Array.isArray(data.elements) ? data.elements : [],
    binding: data.binding && typeof data.binding === 'object' ? data.binding : {},
    /* 用户手加的素材（素材1、素材2…）：编号全片唯一，跟图走（2026-11-05） */
    materials: Array.isArray(data.materials) ? data.materials : [],
    materialSeq: Number.isFinite(Number(data.materialSeq)) ? Number(data.materialSeq) : (Array.isArray(data.materials) ? data.materials.length : 0),
    /* 2026-12-02：参考视频（视频N）—— 和手加素材同族，必须一起落盘，否则加完就丢 */
    videos: Array.isArray(data.videos) ? data.videos : [],
    videoSeq: Number.isFinite(Number(data.videoSeq)) ? Number(data.videoSeq) : (Array.isArray(data.videos) ? data.videos.length : 0),
    /* 单元级"不用某主体"（D39） */
    unitOptOut: data.unitOptOut && typeof data.unitOptOut === 'object' ? data.unitOptOut : {},
    at: new Date().toISOString(),
  };
  const tmp = p + '.tmp';
  writeFileSync(tmp, JSON.stringify(body, null, 2) + '\n', 'utf8');
  writeFileSync(p, readFileSync(tmp));
  try { writeFileSync(tmp, ''); } catch { /* 忽略 */ }
  return body;
}

/** 元素名的归一化（比较用）：去空格、全角括号折半角、小写。 */
const refNameKey = (s) => String(s || '').replace(/\s+/g, '').replace(/[（）]/g, (m) => (m === '（' ? '(' : ')')).toLowerCase();

/** 这个人/物/景在这一段文字里出现了吗（名字或别名命中即可）。 */
function refHits(text, el) {
  const body = refNameKey(text);
  if (!body) return false;
  const names = [String(el.name || ''), ...(Array.isArray(el.aliases) ? el.aliases : [])]
    .map(refNameKey).filter((x) => x.length >= 2);
  return names.some((n) => body.includes(n));
}

/**
 * 元素库为空时的**机械兜底**（2026-11-04）：从分镜表里抽候选元素 ——
 *   场景 = 画面内容里 `｜` 之前那段；人物 = 台词格 `角色：` 前缀。
 * 只标 `seeded: true`、state=pending，**不碰图片**；agent 之后用 `elements` 提交的会按名字归并到同一个元素上。
 * 为什么要它：模型/agent 没分析过这张表时，元素库是空的，画布上连浅字提示都没有，用户不知道要绑什么。
 * @returns {number} 新播种的元素个数（库里已经有元素就不动）
 */
/** 画风文字取一个短名做节点标题（取第一段，最多 12 字）。 */
function lookShortName(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  const head = s.split(/[，,。；;｜|]/)[0].trim() || s;
  return head.length > 12 ? head.slice(0, 12) : head;
}

/**
 * 表里有「画风」文字、库里还没有对应的画风元素 ⇒ 自动补（2026-11-06 用户问「画风节点自动生成吗」）。
 * 判据：这段画风覆盖的镜号里，只要有任何一个已经被某个 look 元素占着，就不新建（它是那套画风的延伸）。
 * @returns {number} 新建的个数
 */
function seedLookElements(root) {
  let made = 0;
  try {
    const shape = storyboardShape();
    const abs = join(root, ...storyboardSrc(root).split('/'));
    if (!shape || !existsSync(abs)) return 0;
    const data = parseTable(readFileSync(abs, 'utf8'), shape);
    if (!data) return 0;
    const refs = cachedRefs(root);
    const looks = (refs.elements || []).filter((x) => String(x.kind || '') === 'look');
    const covered = new Set();
    for (const el of looks) for (const no of (el.shots || [])) covered.add(String(no));
    const groups = new Map();   /* 画风文字 → 镜号[] */
    for (const g of data.groups || []) {
      for (const r of g.rows || []) {
        const v = String(r.look || '').replace(/\s+/g, ' ').trim();
        if (!v) continue;
        const no = String(r.no || '');
        if (!no) continue;
        if (!groups.has(v)) groups.set(v, []);
        groups.get(v).push(no);
      }
    }
    const add = [];
    const looksNow = () => (readRefs(root).elements || []).filter((x) => String(x.kind || '') === 'look');
    for (const [text, shots] of groups) {
      const name = lookShortName(text);
      if (!name) continue;
      const gap = shots.filter((no) => !covered.has(no));
      if (!gap.length) continue;
      /*
       * ★ 认「同一条画风」不能只比名字的字面（2026-11-11 用户：「为什么有两个画风节点？我可没这样要求过」）。
       *
       * 现场：分镜重做过一次、镜号全变了 ⇒ 旧的画风元素一条镜都不覆盖（gap 里全是新镜号）；
       * 它的名字是「赛博朋克动漫」，画风列文字是「赛博朋克动漫插画风…」—— 差三个字没认上
       * ⇒ 又建了一个画风元素，连带长出一个重复的「单套画风」节点 + 空参考图。
       * 删掉那个节点也没用：下一次 state 又按同一条画风文字播回来 ✗
       *
       * 规矩：一部片通常只有**一套**画风。库里只有一条画风元素时直接复用它（只补镜号）；
       * 真有多套（混排片）时才按"名字互相包含 / 画风文字里含旧名"来认，认不上才算新画风。
       */
      const listNow = looksNow();
      const byName = (el) => {
        const a = refNameKey(el.name || '');
        const b = refNameKey(name);
        const t = refNameKey(text);
        if (!a) return false;
        if (a === b) return true;
        if (a.includes(b) || b.includes(a)) return true;
        return !!t && t.includes(a);
      };
      const hit = listNow.length === 1 ? listNow[0] : listNow.find(byName);
      if (hit) {
        /* 用**库里那条的名字**交回去 ⇒ saveRefElements 按名字归并，只补镜号，不新增元素 */
        add.push({ name: String(hit.name), base: String(hit.base || hit.name), kind: 'look', shots: [...new Set(gap)], seeded: true });
      } else {
        add.push({ name, kind: 'look', shots: [...new Set(gap)], seeded: true });
      }
      for (const no of gap) covered.add(no);
      continue;
    }
    if (add.length) {
      saveRefElements(root, add);
      made = add.length;
    }
  } catch { /* 忽略 */ }
  return made;
}

function seedRefElements(root, rows) {
  const refs = cachedRefs(root);
  const list = (Array.isArray(rows) ? rows : storyboardRows(root, readDecl(join(root, DECL)).decl));
  const scenes = new Map();
  const people = new Map();
  for (const r of list) {
    const pic = String(r.pic || '').trim();
    const mScene = /^([^｜|：:，,。]{1,12})[｜|]/.exec(pic);
    if (mScene) {
      const name = mScene[1].trim();
      if (name) { if (!scenes.has(name)) scenes.set(name, []); scenes.get(name).push(String(r.no)); }
    }
    for (const seg of String(r.line || '').split(/[；;]/)) {
      const mWho = /^\s*([^：:]{1,14})[：:]/.exec(seg);
      if (!mWho) continue;
      const name = mWho[1].trim();
      if (!name || /[｜|，,。（）()【】\[\]]/.test(name)) continue;
      /* 声音/文字轨不是人物（2026-11-09）—— 别在「音效：玻璃碎裂」上长出一个元素 */
      if (looksLikeSoundOrText(name)) continue;
      if (!people.has(name)) people.set(name, []);
      people.get(name).push(String(r.no));
    }
  }
  const els = [];
  for (const [name, shots] of scenes) els.push({ name, kind: 'scene', shots: [...new Set(shots)] });
  for (const [name, shots] of people) els.push({ name, kind: 'person', shots: [...new Set(shots)] });
  if (!els.length) return 0;
  /*
   * 2026-11-09 改增量：以前「库里已有元素就整体跳过」，导致新增镜头里的新场景/新人物
   * （空白4 的 B室 / Leo）永远进不了元素库。现在只补缺：
   *   · 名字不在库里 → 新增（带它出现的镜号）
   *   · 名字在库里但 shots 没覆盖新镜 → 只补这些镜号
   * 没有任何缺口就一个字节都不写（这函数在 state 轮询的热路径上）。
   */
  const changed = [];
  for (const want of els) {
    const el = refs.elements.find((x) => String(x.name || '').trim() === want.name);
    if (!el) { changed.push(want); continue; }
    const had = new Set((Array.isArray(el.shots) ? el.shots : []).map(String));
    const gap = want.shots.filter((no) => !had.has(String(no)));
    if (gap.length) changed.push({ name: want.name, kind: want.kind, shots: gap, seeded: true });
  }
  if (!changed.length) return 0;
  const notes = saveRefElements(root, changed);
  trace('[参考素材] ' + root + ' 自动播种 ' + els.length + ' 个候选元素（' + notes.join('；') + '）');
  return els.length;
}

/** 一个单元里出现的元素（按分镜文字算，不依赖 agent 当时写的 units —— 重划分组也不会错）。 */
function refsForUnit(root, unit, rows) {
  /*
   * 同一请求内同一单元只算一次（unitViewOf 会再要一份，别重复算）。
   * 键里带 `refs.json` 的指纹 + 分镜行指纹：文件一改就自然失效，不用指望谁记得清缓存
   * （2026-12-09 事故：只按单元号做键，改了绑定还返回旧结果，素材格永远空）。
   */
  const MEMO_KEY = 'unitrefs:' + String((unit && unit.id) || '') + ':' + String((unit && (unit.covers || [])).join(','))
    + '|' + looksStamp(root) + '|' + (rows || []).map((r) => [r.no, r.shot, r.pic, r.line, r.note].join('~')).join('|');
  if (PROJECT_CACHE[MEMO_KEY]) return PROJECT_CACHE[MEMO_KEY];
  /* 库空就机械播种一次（场景 + 说话人），否则画布上连提示都没有 */
  if (!SEED_ONCE.has(root)) {
    SEED_ONCE.add(root);
    try { seedRefElements(root, rows); } catch { /* 播种失败不影响画布 */ }
  }
  const refs = cachedRefs(root);
  const covers = ((unit && unit.covers) || []).map(String);
  const mine = (rows || []).filter((r) => covers.includes(String(r.no)));
  const text = mine.map((r) => [r.shot, r.pic, r.line, r.note].join('　')).join('\n');
  /*
   * 命中规则（2026-11-04）：**元素上写了 shots（镜号）就以它为准**，没写才按名字/别名扫文字。
   * 为什么：同一人物的不同版本（唐老板 / 唐老板·年轻版）在文字里都只是「唐老板」，
   * 只按文字扫会把两个版本同时塞进每个单元 —— 那正是要避免的。镜号是 agent 分析的落点，稳定且不受重划分组影响。
   */
  /*
   * ★ 2026-11-15 修（用户：「第一个生成单元里并没有卫生间，他仍然往里面贴卫生间的参考图」）。
   *
   * 现场：元素「卫生间」的 shots 是 ["2","3","4"]，而分镜表镜 2 的画面是「卧室｜林从床上坐起来」——
   * 镜 2 根本没有卫生间。旧规则「元素有 shots 就完全以 shots 为准」，于是单元 1（镜 1-2）命中卫生间。
   * agent 答不上来是因为**它不参与这个决定**：图是宿主按 shots 自动挑的，它也没有任何手段能查
   * "这一单元会带哪几张图、每张因为什么" —— 只能承认"我搞错了"。
   *
   * 现在补两道：
   *   ① 交叉校验：scene / prop 的 shots 命中后，**本单元文字里必须真的出现它**（名字或别名），
   *      否则判 shots 过期 → 不采用，并 trace 一条说明；
   *   ② 每张图带上 why（shots:2 / name），agent 和画布都能解释"为什么带这张"。
   */
  /*
   * 直接子串判断（不走 refHits）：refHits 会过滤掉 1 字名，而场景名常是一个字 —— 「店」
   * 实测被误判成"本单元文字里没有它"，整条 店 的 shots 全被拒，单元就丢了场景参考图。
   */
  const textHasEl = (el) => {
    const names = [String(el.name || ""), ...(Array.isArray(el.aliases) ? el.aliases : [])]
      .map((x) => String(x || "").trim()).filter(Boolean);
    return names.some((n) => text.includes(n));
  };
  /* 本单元文字里有没有点名过至少一个人物：用于人物的 shots 交叉校验 */
  const textNamesSomePerson = (refs.elements || []).some(
    /* 用子串而不是 refHits：refHits 会过滤 1 字名，而「林」就是 1 个字 ——
       实测导致"本单元明明说的是林，却把唐老板当成主体带了进来"。 */
    (x) => String(x.kind || "") === "person" && (() => {
      const names = [String(x.name || ""), ...(Array.isArray(x.aliases) ? x.aliases : [])].filter(Boolean);
      return names.some((nm) => text.includes(String(nm)));
    })(),
  );
  const hitWhy = (el) => {
    const shots = Array.isArray(el.shots) ? el.shots.map(String).filter(Boolean) : [];
    const kind = String(el.kind || "");
    if (shots.length) {
      const inUnit = shots.filter((no) => covers.includes(no));
      if (!inUnit.length) {
        /*
         * ★ 2026-11-15 修（用户：「参考角色是不是没发送上去」）。
         *
         * 现场：u01（镜1/2「卧室｜林睁开眼」）**根本没带林的参考图** —— 因为元素「林」的
         * shots 里没有 1、2（那些是 agent 早先写的，早就过期）。旧规则「有 shots 就完全以
         * shots 为准」于是把人物整条丢掉 ⇒ 生成出来的是模型自己编的脸。
         * 判据改成：**人物只要在本单元文字里被点名，就必须带参考**；shots 只用来解释"为什么带"。
         * 场景/道具仍保留交叉校验（它们的名字常常出现在别处，误带更容易）。
         */
        if (kind === "person" && textHasEl(el)) {
          trace("[参考图判据] " + String(el.name || "") + " 的 shots 不含本单元，但文字里点名了 → 仍带参考（建议修 shots）");
          return "name";
        }
        return "";
      }
      /*
       * 人物也要校验（2026-11-15：u14 里「林」的 shots 含 25，但镜 25 只有唐老板的手 ——
       * 结果把林的参考图也贴进了那个单元）。
       * 但人会被「他/她」指代，所以放宽：只有本单元文字里**点名过至少一个人物**时，
       * 没被点名的人物才判 shots 过期；一个名字都没有的单元保持原判据。
       */
      if (kind === "person" && !textHasEl(el) && textNamesSomePerson) {
        trace("[参考图判据] " + String(el.name || "") + " 声明出现在镜 " + inUnit.join(",")
          + "，但本单元文字里点的是别人 → 不采用（元素 shots 需要修）");
        return "";
      }
      if ((kind === "scene" || kind === "prop") && !textHasEl(el)) {
        trace("[参考图判据] " + String(el.name || "") + " 声明出现在镜 " + inUnit.join(",")
          + "，但本单元文字里没有它 → 不采用（元素 shots 需要修）");
        return "";
      }
      return "shots:" + inUnit.join(",");
    }
    /*
     * ★ 2026-12-09 修（用户：「我记得之前都能放画风参考图的啊」）。
     *
     * 画风元素 `shots` 为空时，`looksForUnit` 的解释是「全片都用这套画风」，可这里原来的
     * 兜底是「按名字扫分镜文字」—— 而画风名**按规矩不能写进「画面内容」**（口径只写风格），
     * 于是永远扫不到：老片能出现是因为老片的画风元素 shots 是满表（agent 报名册时写的 1..N），
     * 新建片的画风元素是 `syncRefsFromNodes` 自动补的（`shots: []`）⇒ 画风参考图从来进不了
     * 参考素材，只有口径文字进了提示词。现在跟 looksForUnit 对齐：空 shots = 全片命中。
     */
    if (kind === "look") return "look";
    return refHits(text, el) ? "name" : "";
  };
  /* 单元级 opt-out（D39）：这个单元明确不要某个主体的参考图 */
  const optOut = ((refs.unitOptOut || {})[String((unit && unit.id) || '')] || []).map(String);
  /*
   * ★ 编号顺序（2026-11-06，照 sd25-pe 的「类型分组」）：
   *   人物 → 道具 → 场景 → 画风 → 其它。
   *   同类型内保持"首次出场顺序"（元素入库顺序，稳定；换图/新绑都不改编号）。
   *   画风是我们自己加的类型：它是全片口径，排在人/物/景之后，别抢 @图片1。
   */
  const KIND_RANK = { person: 0, prop: 1, scene: 2, look: 3 };
  const rankOf = (k) => (KIND_RANK[String(k || '')] === undefined ? 4 : KIND_RANK[String(k || '')]);
  /*
   * ★ 2026-11-16 改编号顺序（用户：「U7 里唐老板出现在林该出现的位置，唐老板该出现的位置是一个不认识的人」）。
   *
   * 原规则「同类型内按元素入库顺序」，于是 唐老板（先建）永远是 @图片1，不管他第几秒才出场。
   * 现场：u07（镜19/20）0-2s 是林修仪器、2-4s 才是唐老板弄货，可提示词写的是
   * 「@图片1~@图片4 唐老板，@图片5 林」—— 编号和出场顺序反着，模型按编号锚角色就会错位。
   * sd25-pe 的 FAQ 也是这条：角色对应错位 → 参考素材按人物**首次出场顺序**上传并同步编号。
   * 现在：同类型内按「本单元文字里第一次被点名」的位置排，没被点名的排最后（保持原相对顺序）。
   */
  const firstSeenAt = (el) => {
    const names = [String(el.name || ""), ...(Array.isArray(el.aliases) ? el.aliases : [])]
      .map((x) => String(x || "").trim()).filter(Boolean);
    let best = -1;
    for (const nm of names) {
      const i = text.indexOf(nm);
      if (i >= 0 && (best < 0 || i < best)) best = i;
    }
    return best;
  };
  const picked = refs.elements
    .map((el) => ({ el, why: hitWhy(el) }))
    .filter((x) => x.why)
    .sort((a, b) => {
      const dr = rankOf(a.el.kind) - rankOf(b.el.kind);
      if (dr) return dr;
      const pa = firstSeenAt(a.el), pb = firstSeenAt(b.el);
      return (pa < 0 ? Number.MAX_SAFE_INTEGER : pa) - (pb < 0 ? Number.MAX_SAFE_INTEGER : pb);
    })
  /*
   * ★ 2026-11-15 修「为什么全都有两个林」。
   *
   * 元素库里「林」被建了两条（e9 / e10，都指向同一个节点 key=程默）—— 历史遗留。
   * 人物按名字兜底之后两条都命中，于是每个单元都出现两个「林」chip、提示词里
   * 也是「@图片1用于「林」 / @图片2用于「林」」。
   * 这里按「种类 + 节点」合并：保留第一条，图片并进同一条。编号自然就只剩一个。
   */
  {
    const keyOf = (x) => String(x.el.kind || '') + '|' + String(x.el.nodeId || x.el.base || x.el.name || '');
    const seen = new Map();
    const merged = [];
    for (const x of picked) {
      const k = keyOf(x);
      const prev = seen.get(k);
      if (!prev) { seen.set(k, x); merged.push(x); continue; }
      const imgs = Array.isArray(prev.el.images) ? prev.el.images.slice() : [];
      for (const im of (x.el.images || [])) if (!imgs.includes(im)) imgs.push(im);
      prev.el.images = imgs;
      if (!prev.why && x.why) prev.why = x.why;
      trace('[参考图判据] 合并重复元素「' + String(x.el.name || '') + '」（' + String(x.el.id || '') + ' → ' + String(prev.el.id || '') + '）');
    }
    picked.length = 0;
    for (const x of merged) picked.push(x);
  }
  const OUT = picked
    .map((x) => {
      const el = x.el;
      return {
        id: String(el.id || ""),
        name: String(el.name || ""),
        base: String(el.base || el.name || ""),
        nodeId: String(el.nodeId || ""),
        kind: String(el.kind || "person"),
        /* 这个单元明确不用它（D39 opt-out）：界面上画一道删除线，可恢复 */
        off: optOut.includes(String(el.id || "")),
        aliases: Array.isArray(el.aliases) ? el.aliases.map(String) : [],
        state: String(el.state || "pending"),
        images: uniqImagesOf(root, ((refs.binding || {})[String(el.id || "")] || {}).images || []),
        /* 为什么带这张图：shots:2 或 name —— 让"凭什么"可查（见 hitWhy 注释） */
        why: x.why,
      };
    });
  PROJECT_CACHE[MEMO_KEY] = OUT;
  return OUT;
}

/**
 * 一个单元的「发送时视图」：用哪些元素、哪些手加素材、本单元的行。
 * 画布显示和点 ▶ 都用它算编号，保证人看到的 @图片N 就是真发出去的那一份。
 */
function unitViewOf(root, u, rows) {
  const refs = refsForUnit(root, u, rows);
  const materials = materialsForUnit(root, u);
  const want = new Set(((u && u.covers) || []).map(String));
  const wantRows = (rows || []).filter((r) => want.has(String(r.no)));
  /* 音色（2026-11-15）：这个单元会带哪些 @音频N —— 只看本单元台词里谁在说话 */
  const voices = voicesForUnit(root, refs, wantRows);
  return { refs, materials, relations: null, voices, rows: wantRows };
}

/** 下一个可用元素 id（e1, e2, …） */
function nextRefId(refs) {
  const used = new Set((refs.elements || []).map((x) => String(x.id)));
  for (let i = 1; i < 999; i++) if (!used.has('e' + i)) return 'e' + i;
  return 'e' + Date.now();
}

/* ══ 手加素材（2026-11-05 用户重新定义）══════════════════════════════════
 *
 * 用户原话：「元素本来就是为了 agent 批量处理素材而创造的一个东西，所以根本就不应该有
 * 新建自定义元素这个事情……那个加号的作用就应该只有“添加素材”，添加了之后系统自动标注上
 * “素材x”（其他生成单元里如果再添加相同素材那么标注也应该是相同的），具体这个素材是
 * 干什么的由用户自己去提示词里写。」
 *
 * ⇒ 元素只由 agent 提；用户能加的是**素材**（图），编号全片唯一且跟图走（同一张图 → 同一个编号）。
 *   素材**不带语义**（没有 kind、没有名字含义），提示词里由用户自己说明用途。
 */

/** 文件内容指纹：跨片复制后仍能认出"同一张图"。 */
function hashOfFile(abs) {
  try { return createHash('sha1').update(readFileSync(abs)).digest('hex').slice(0, 16); } catch { return ''; }
}

/*
 * ★ 2026-11-16（u07 事故）：同一个角色身上绑了**同一个文件的 3 份拷贝**。
 *
 * 现场：唐老板 binding.images = [image.png_0924_174517_2.png, _3.png, 20261113103008-1.jpg, _6.png]，
 * 其中 2/3/6 三个文件 sha1 完全相同（同一张三视图，被贴了三次），jpg 是**另一个男人**。
 * 提示词照字面写成「@图片1~@图片4是主体参考：保持唐老板」，模型把两套脸融合 ⇒ 生成一个谁都不像的人；
 * 4 张里 3 张同图还把参考权重压成 4:1，于是这张脸被顶到了画面里第一个出现的人身上。
 * ⇒ 同一元素内**按文件内容去重**：同一份素材不重复计数（sd25-pe：不得复用同一素材覆盖同一主体）。
 * 指纹按 (abs, size, mtime) 缓存 —— refsForUnit 在 state 轮询热路径上，不能每次重算 3MB 的 sha1。
 */
const IMG_HASH_MEMO = new Map();
function hashOfFileCached(abs) {
  try {
    const st = statSync(abs);
    const stamp = st.size + ':' + Math.round(st.mtimeMs);
    const hit = IMG_HASH_MEMO.get(abs);
    if (hit && hit.stamp === stamp) return hit.hash;
    const h = hashOfFile(abs);
    IMG_HASH_MEMO.set(abs, { stamp, hash: h });
    return h;
  } catch { return ''; }
}

/** 一个元素绑的图：同内容只留第一张。读不到文件就退化成路径判重。 */
function uniqImagesOf(root, list) {
  const out = [];
  const seen = new Set();
  for (const p of Array.isArray(list) ? list : []) {
    const rel = String(p || "").replace(/\\/g, "/");
    if (!rel) continue;
    const abs = join(root, ...rel.split("/"));
    const key = hashOfFileCached(abs) || rel;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(rel);
  }
  return out;
}

/** 这一组里用户加的素材（没限定镜号的素材 = 全片通用）。 */
function materialsForUnit(root, unit) {
  const refs = cachedRefs(root);
  const covers = ((unit && unit.covers) || []).map(String);
  return (refs.materials || [])
    .filter((m) => m && m.image)
    .filter((m) => {
      const shots = Array.isArray(m.shots) ? m.shots.map(String) : [];
      if (!shots.length) return true;
      return shots.some((no) => covers.includes(no));
    })
    .sort((a, b) => Number(String(a.label || '').replace(/\D/g, '')) - Number(String(b.label || '').replace(/\D/g, '')))
    .map((m) => ({ id: String(m.id || ''), label: String(m.label || ''), image: String(m.image), shots: (m.shots || []).map(String) }));
}

/**
 * 本单元挂的**参考视频**（2026-12-02）：和手加素材同一套规则（label 视频N、按 shots 命中单元）。
 * 参考视频 = 素材：进 @视频N、进【参考视频】段；时长/画幅自由。
 */
function videosForUnit(root, unit) {
  const refs = cachedRefs(root);
  const covers = ((unit && unit.covers) || []).map(String);
  return (refs.videos || [])
    .filter((v) => v && v.video)
    .filter((v) => {
      const shots = Array.isArray(v.shots) ? v.shots.map(String) : [];
      if (!shots.length) return true;
      return shots.some((no) => covers.includes(no));
    })
    .sort((a, b) => Number(String(a.label || '').replace(/\D/g, '')) - Number(String(b.label || '').replace(/\D/g, '')))
    .map((v) => ({ id: String(v.id || ''), label: String(v.label || ''), video: String(v.video), shots: (v.shots || []).map(String) }));
}

/** 把一条视频挂到某些镜号上（内容相同复用同一条素材编号）。 */
function attachVideoMaterial(root, { video, shots }) {
  const refs = cachedRefs(root);
  refs.videos = Array.isArray(refs.videos) ? refs.videos : [];
  if (!Number.isFinite(Number(refs.videoSeq))) refs.videoSeq = refs.videos.length;
  const rel = String(video || '').replace(/\\/g, '/');
  if (!rel) return { ok: false, error: '没有视频' };
  const hash = hashOfFile(join(root, ...rel.split('/')));
  const want = (Array.isArray(shots) ? shots : []).map(String).filter(Boolean);
  let m = (hash && refs.videos.find((x) => x.hash && String(x.hash) === hash))
    || refs.videos.find((x) => String(x.video || '') === rel);
  const reused = !!m;
  if (!m) {
    refs.videoSeq = Number(refs.videoSeq) + 1;
    m = {
      id: 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      label: '视频' + refs.videoSeq,
      video: rel,
      hash: hash || '',
      shots: [],
      at: new Date().toISOString(),
    };
    refs.videos.push(m);
  }
  for (const no of want) if (!m.shots.includes(no)) m.shots.push(no);
  writeRefs(root, refs);
  clearProjectCache();
  return { ok: true, material: m, reused };
}

/**
 * 把一张图挂到某些镜号上：内容相同的图**复用同一条素材**（编号不变），只把镜号并进去。
 * @returns {{ok:boolean, material?:object, reused?:boolean, error?:string}}
 */
function attachMaterial(root, { image, shots }) {
  const refs = cachedRefs(root);
  refs.materials = Array.isArray(refs.materials) ? refs.materials : [];
  if (!Number.isFinite(Number(refs.materialSeq))) refs.materialSeq = refs.materials.length;
  const rel = String(image || '').replace(/\\/g, '/');
  if (!rel) return { ok: false, error: '没有图' };
  const hash = hashOfFile(join(root, ...rel.split('/')));
  const want = (Array.isArray(shots) ? shots : []).map(String).filter(Boolean);
  let m = (hash && refs.materials.find((x) => x.hash && String(x.hash) === hash))
    || refs.materials.find((x) => String(x.image || '') === rel);
  const reused = !!m;
  if (m) {
    m.shots = [...new Set([...(m.shots || []).map(String), ...want])];
  } else {
    refs.materialSeq = Number(refs.materialSeq) + 1;
    m = {
      id: 'm' + refs.materialSeq,
      label: '素材' + refs.materialSeq,
      image: rel,
      hash,
      shots: want,
      at: new Date().toISOString(),
    };
    refs.materials.push(m);
  }
  writeRefs(root, refs); clearProjectCache();
  return { ok: true, material: { id: m.id, label: m.label, image: m.image, shots: (m.shots || []).map(String) }, reused };
}

/** 从这些镜号上撤掉一条素材；没有镜号再用它就从库里删（编号不回收）。 */
function detachMaterial(root, { id, shots }) {
  const refs = cachedRefs(root);
  const m = (refs.materials || []).find((x) => String(x.id) === String(id));
  if (!m) return { ok: false, error: '没有这条素材：' + id };
  const drop = (Array.isArray(shots) ? shots : []).map(String).filter(Boolean);
  m.shots = (m.shots || []).map(String).filter((no) => !drop.includes(no));
  if (!m.shots.length) refs.materials = (refs.materials || []).filter((x) => String(x.id) !== String(m.id));
  writeRefs(root, refs); clearProjectCache();
  return { ok: true, id: m.id, gone: !m.shots.length, label: String(m.label || '') };
}

/** 元素种类白名单（legacy：agents 还会传，但用户侧不再出现"种类"这个概念） */
const REF_KINDS = ['person', 'scene', 'prop', 'look'];

/** 元素出现于哪些单元（按分镜文字算，和 refsForUnit 同一口径） */
function refElementUnits(root, el) {
  const d0 = readDecl(join(root, DECL)).decl;
  const rows = storyboardRows(root, d0);
  const units = readUnits(root).units || [];
  const shots = Array.isArray(el.shots) ? el.shots.map(String).filter(Boolean) : [];
  const out = [];
  for (const u of units) {
    const covers = (u.covers || []).map(String);
    if (shots.length) {
      if (shots.some((no) => covers.includes(no))) out.push(String(u.id));
      continue;
    }
    const mine = rows.filter((r) => covers.includes(String(r.no)));
    const text = mine.map((r) => [r.shot, r.pic, r.line, r.note].join('　')).join('\n');
    if (refHits(text, el)) out.push(String(u.id));
  }
  return out;
}

/**
 * agent / 用户提的元素候选落库：按名字（含别名）归并，**保留已有 id 与绑定**。
 * 命中范围支持 `shots`（镜号，优先）或 `units`（旧写法，换算成镜号）。
 * @returns {string[]} 给回执看的说明
 */
/**
 * 这个名字是**声音/文字轨**，不是画面上的东西（2026-11-09 用户「怎么加了那么多
 * 明显有问题的参考图节点？」）。
 *
 * 现场：测试4 的台词/声音列里写着 `音效：玻璃碎裂`、`环境音：楼道滴水`、`字幕：…`，
 * 播种器把冒号前的词当成**说话人** ⇒ 元素库里多出 4 个 person：
 * 环境音 / 音效 / 录音 / 字幕，画布上跟着长出 4 个「X 参考图」节点。
 *
 * 判据分两档，避免误伤真名（音乐老师、录音笔、张阿姨都不该被砍）：
 *   · 整名等于这些词 → 砍
 *   · 名字里含这些**不会出现在人名里**的词 → 砍
 */
const NON_VISUAL_EXACT = new Set([
  '音', '声', '声音', '录音', '音频', '环境音', '背景音', '音效', '声效',
  '配乐', '音乐', '字幕', '旁白', '画外音', '独白', '台词', '语音', '音轨', '混音', 'bgm',
]);
const NON_VISUAL_SUB = /(环境音|背景音|音效|字幕|旁白|画外音|台词|混音|BGM)/i;
function looksLikeSoundOrText(name) {
  const n = String(name || '').trim();
  if (!n) return false;
  if (NON_VISUAL_EXACT.has(n.toLowerCase())) return true;
  return NON_VISUAL_SUB.test(n);
}

/**
 * 参考图盘点（2026-11-09 用户定：**道具与人物/场景同级**，跨 2 个以上生成单元
 * 就要成为元素、并长出对应节点）。
 *
 * 只报事实，不自动删元素、不自动配图：
 *   · 跨 2+ 单元、还没图 → 该配的还差谁；
 *   · 只在一个单元 → 可以不配（单元内本来就一致）。
 * @returns {string[]} 给回执/报告用的几行文本
 */
function refAuditLines(root) {
  const KIND_CN = { person: '角色', scene: '场景', prop: '道具', look: '画风' };
  const refsNow = readRefs(root);
  const need = [];
  const spare = [];
  let ready = 0;
  for (const el of refsNow.elements || []) {
    const us = refElementUnits(root, el);
    const imgs = ((refsNow.binding || {})[String(el.id)] || {}).images || [];
    const tag = '[' + (KIND_CN[String(el.kind)] || String(el.kind)) + ']';
    if (us.length >= 2) {
      if (imgs.length) ready += 1;
      else need.push(String(el.name) + tag + ' ' + us.length + '单元');
    } else {
      spare.push(String(el.name) + tag);
    }
  }
  const L = [];
  L.push('**参考图盘点**（判据：跨 2 个以上生成单元就要有图；只在一个单元的可以不给）');
  if (need.length) {
    L.push('  · 该有图、还差 ' + need.length + ' 个'
      + (need.length > 10 ? '（这里只列前 10）' : '') + ' —— ' + need.slice(0, 10).join('、')
      + (need.length > 10 ? ' …' : ''));
    L.push('    ↑ 让用户在画布「素材」列里绑；**不要**自己去猜哪张图是谁');
  } else {
    L.push('  · 跨 2+ 单元的元素都已经有图了');
  }
  if (ready) L.push('  · 已经有图 ' + ready + ' 个');
  if (spare.length) L.push('  · 只在一个单元、可省（不给参考图也对）：' + spare.join('、'));
  /*
   * 音色盘点（2026-11-15）：和参考图同一套判据、同一张表，只是素材是音频。
   * 用户问「为什么没见到把它们和单元联系起来」—— 数据其实已经挂上去了，
   * 缺的只是**把它说出来**：谁有音色、会被哪些单元用、谁该有还没有。
   */
  try {
    const withVoice = [];
    const sceneNeed = [];
    for (const el of refsNow.elements || []) {
      if (String(el.kind || '') !== 'person') continue;
      const us = refElementUnits(root, el);
      const src = voiceSrcOf(root, el);
      if (us.length >= 2) {
        if (src) withVoice.push(String(el.name) + '（' + us.length + ' 单元：' + us.slice(0, 4).join('/') + (us.length > 4 ? '…' : '') + '）');
        else sceneNeed.push(String(el.name) + ' ' + us.length + '单元');
      }
    }
    if (withVoice.length || sceneNeed.length) {
      L.push('');
      L.push('**音色盘点**（和参考图同一套判据：跨 2 个以上生成单元就该有音色参考）');
      if (withVoice.length) L.push('  · 有音色、会随单元提交：' + withVoice.join('、'));
      if (sceneNeed.length) {
        L.push('  · 该有音色、还差 ' + sceneNeed.length + ' 个：' + sceneNeed.join('、'));
        L.push('    ↑ 让用户把音频放进这个角色的**音频节点**里；不要自己编音色描述代替');
      }
    }
  } catch { /* 算不出来就算了 */ }
  return L;
}

function saveRefElements(root, incoming) {
  const notes = [];
  const refs = cachedRefs(root);
  refs.elements = Array.isArray(refs.elements) ? refs.elements : [];
  refs.binding = refs.binding && typeof refs.binding === 'object' ? refs.binding : {};
  const U = readUnits(root);
  let added = 0;
  const rejected = [];
  for (const raw of Array.isArray(incoming) ? incoming : []) {
    const name = String((raw && raw.name) || '').trim();
    if (!name) continue;
    /*
     * 声音 / 文字轨不进元素库 —— 它们没有脸、没有形状，进库只会长出一堆空参考图节点。
     * 挡在这里而不是挡在播种器：agent 交 elements 时也可能把这些写进来。
     */
    if (looksLikeSoundOrText(name)) { rejected.push(name); continue; }
    const aliases = (Array.isArray(raw && raw.aliases) ? raw.aliases : []).map(String).filter(Boolean);
    const keys = [name, ...aliases].map(refNameKey);
    let el = refs.elements.find((x) => [x.name, ...(Array.isArray(x.aliases) ? x.aliases : [])].map(refNameKey).some((k) => keys.includes(k)));
    const shots = Array.isArray(raw && raw.shots) ? raw.shots.map(String).filter(Boolean)
      : (Array.isArray(raw && raw.units) ? raw.units.flatMap((uid) => {
        const u = (U.units || []).find((x) => String(x.id) === String(uid));
        return u ? (u.covers || []).map(String) : [];
      }) : []);
    if (!el) {
      el = {
        id: nextRefId(refs), name, base: String((raw && raw.base) || name),
        kind: REF_KINDS.includes(String((raw && raw.kind) || '')) ? String(raw.kind) : 'person',
        aliases, shots, state: 'pending',
      };
      refs.elements.push(el);
      added += 1;
    } else {
      if (raw && raw.kind && REF_KINDS.includes(String(raw.kind))) el.kind = String(raw.kind);
      if (raw && raw.base) el.base = String(raw.base);
      if (aliases.length) el.aliases = [...new Set([...(el.aliases || []), ...aliases])];
      if (shots.length) el.shots = [...new Set([...(el.shots || []), ...shots])];
    }
  }
  writeRefs(root, refs); clearProjectCache();
  if (added) notes.push('新增 ' + added + ' 个元素');
  if (rejected.length) {
    notes.push('⚠ 这些是声音/文字轨，不是画面主体，**没进元素库**：'
      + [...new Set(rejected)].join('、')
      + '（环境音 / 音效 / 字幕 / 旁白 这类不该有参考图；要让某人说话就写「角色：台词」）');
  }
  const auto = autoBindRefs(root);
  if (auto) notes.push('自动匹配到 ' + auto + ' 张同名图');
  const total = readRefs(root).elements.length;
  notes.push('元素库现有 ' + total + ' 个');
  return notes;
}

/** 给画布/工具的状态包：元素 + 绑定 + 命中单元 */
function refsPayload(root) {
  try { seedRefElements(root); } catch { /* 忽略 */ }
  const refs = cachedRefs(root);
  return {
    ok: true,
    at: refs.at || '',
    binding: refs.binding || {},
    elements: (refs.elements || []).map((el) => ({
      ...el,
      images: ((refs.binding || {})[String(el.id)] || {}).images || [],
      /* 音色参考音频（2026-11-15）：来自元素绑定或它主体下的音频节点 */
      voice: (() => { try { return voiceSrcOf(root, el); } catch { return ''; } })(),
      units: refElementUnits(root, el),
    })),
    /* 画布上图片节点里装的图（上传的"光杆图片"也在里面）：2026-11-06 用户问为什么列表里没有 */
    mediaNodes: (() => {
      try {
        const idx = nodeIndexOf(root);
        const all = cachedMediaNodes(root);
        return Object.entries(all).map(([k, rec]) => ({
          key: k,
          title: (idx.get(k) && idx.get(k).title) || k,
          images: ((rec && rec.images) || []).filter((im) => im && im.src).map((im) => ({ src: String(im.src), by: String(im.by || ''), at: String(im.at || '') })),
        })).filter((x) => x.images.length);
      } catch { return []; }
    })(),
    /* 用户手加的素材（无语义，编号全片唯一） */
    materials: (refs.materials || []).map((m) => ({
      id: String(m.id || ''),
      label: String(m.label || ''),
      image: String(m.image || ''),
      shots: (m.shots || []).map(String),
      at: String(m.at || ''),
    })),
  };
}

/** 上传文件名消毒：只留中英文数字下划线短横点，其余换 _ */
function safeMaterialName(name) {
  const base = String(name || 'ref').replace(/[^\w\u4e00-\u9fa5.-]+/g, '_').replace(/^[._]+/, '');
  return (base || 'ref.jpg').slice(0, 80);
}

/* ══ 把「外面」的图搬进片子（2026-11-16 用户：「让 Agent 具备往画布节点填我直接发给它的图片的能力」）══════
 *
 * 用户在对话框里发的图，在宿主这边只有一条**没有扩展名**的附件路径
 * （`C:\Users\PC\.dsh\attachments\v1\objects\18\185a97…`）。
 * agent 有 read_image 能看，但要把图放上画布就卡住了：`filmflow_ref` 只认片目录里的
 * `素材/xx.png`。于是用户发一张图，agent 只能回"你把它拖到画布上"—— 这正是用户不要的。
 *
 * 这里补一段：给的若是**本项目之外的绝对路径**（或 file:// 、@ 开头的路径），
 *   ① 读字节嗅真身（那些附件没有扩展名，靠 magic 判断 png/jpeg/webp/gif）；
 *   ② 按内容算 sha1，`素材/` 里已有同一张就直接复用（不重复堆文件）；
 *   ③ 否则拷进 `素材/<消毒名><正确扩展名>`，返回项目内相对路径。
 * 之后绑定/成品都走原来那套，不另开数据格式。
 */
/** 只读文件头拿像素尺寸（不依赖图像库）。认 PNG / JPEG / GIF；认不出返回 null。 */
function imageDims(abs) {
  try {
    const fd = openSync(abs, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const n = readSync(fd, buf, 0, buf.length, 0);
    closeSync(fd);
    const b = buf.slice(0, n);
    /* PNG：IHDR 的宽高在 16..24 */
    if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50) {
      return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    }
    /* GIF：6 字节签名后两个小端 16 位 */
    if (b.length >= 10 && b.slice(0, 3).toString('latin1') === 'GIF') {
      return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
    }
    /* JPEG：扫 SOF0/1/2 段 */
    if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i += 1; continue; }
        const marker = b[i + 1];
        const len = b.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
    }
    return null;
  } catch { return null; }
}

/** 方舟对参考图的硬门槛：每边至少 300px（2026-11-16 实测 400：expected the width to be at least 300px） */
const REF_MIN_SIDE = 300;

function sniffImageExt(buf) {  const b = buf || Buffer.alloc(0);
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return '.png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return '.jpg';
  if (b.length >= 6 && b.slice(0, 3).toString('latin1') === 'GIF') return '.gif';
  if (b.length >= 12 && b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP') return '.webp';
  return '';
}

/** 外部路径 → 项目内相对路径（已经在本项目里的原样返回）。失败抛错，错误信息是给人看的。 */
function importImageIntoProject(root, src) {
  let s = String(src || '').trim();
  if (!s) throw new Error('没给图');
  if (/^@/.test(s)) s = s.replace(/^@+/, '').replace(/^["']|["']$/g, '');
  if (/^file:\/\//i.test(s)) {
    try { s = fileURLToPath(s); } catch { /* 当成普通路径 */ }
  }
  const rel = s.replace(/\\/g, '/').replace(/^\.?\//, '');
  /* ① 先当"项目内相对路径"试：素材/xx.png */
  const inProject = join(root, ...rel.split('/'));
  if (existsSync(inProject) && statSync(inProject).isFile()) {
    return { rel: rel.replace(/^\/+/, ''), copied: false, bytes: statSync(inProject).size };
  }
  /* ② 再当绝对路径试（附件目录、桌面、下载夹都走这条） */
  const abs = isAbsolute(s) ? s : '';
  if (!abs || !existsSync(abs) || !statSync(abs).isFile()) {
    throw new Error('找不到这张图：' + s + '（可以是片目录里的 素材/xx.png，也可以是绝对路径，比如对话框附件 C:\\Users\\PC\\.dsh\\attachments\\…）');
  }
  const st = statSync(abs);
  if (st.size > 64 * 1024 * 1024) throw new Error('这张图太大（' + (st.size / 1048576).toFixed(1) + 'MB，上限 64MB）');
  const buf = readFileSync(abs);
  const ext = sniffImageExt(buf);
  if (!ext) throw new Error('这个文件不是图片（png/jpg/webp/gif 才收）：' + abs);
  const hash = createHash('sha1').update(buf).digest('hex').slice(0, 16);
  const dir = join(root, MATERIAL_DIR);
  mkdirSync(dir, { recursive: true });
  /* ③ 同一张已经搬过 ⇒ 复用（用户 2026-11-05：同一张图全片同一个编号） */
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isFile() || !/\.(png|jpe?g|webp|gif)$/i.test(ent.name)) continue;
    const p2 = join(dir, ent.name);
    try {
      if (statSync(p2).size !== st.size) continue;
      if (hashOfFile(p2) === hash) return { rel: MATERIAL_DIR + '/' + ent.name, copied: false, bytes: st.size };
    } catch { /* 单个文件读失败不影响其它 */ }
  }
  const rawBase = basename(abs).replace(/\.[^.]+$/, '');
  const base = safeMaterialName((rawBase || 'image') + ext);
  let name = base;
  for (let i = 2; existsSync(join(dir, name)); i += 1) {
    name = safeMaterialName(rawBase + '-' + i + ext);
    if (i > 50) { name = safeMaterialName(rawBase + '-' + hash.slice(0, 6) + ext); break; }
  }
  copyFileSync(abs, join(dir, name));
  return { rel: MATERIAL_DIR + '/' + name, copied: true, bytes: st.size };
}


/**
 * 分镜「台词/声音」列里**真正要念出来的字数**（2026-11-11）。
 *
 * 只算引号里的（「」/“”/""）；没有引号就剥掉"角色："前缀再算。
 * 音效 `<>`、音乐 `()`、字幕 `【】`、括号里的动作提示（`（不答）`）都不算台词。
 * @returns 字数（去掉空白/标点不影响量级，这里只求一个量级判断）
 */
function dialogueChars(text) {
  const s0 = String(text || '');
  if (!s0.trim() || /^[（(]\s*无\s*[)）]$/.test(s0.trim())) return 0;
  /* 先整块去掉音效 `<>`、字幕 `【】`、动作提示 `（）` —— 这些不念出来 */
  const s = s0
    .replace(/<[^<>]*>/g, '')
    .replace(/【[^【】]*】/g, '')
    .replace(/（[^（）]*）/g, '')
    .replace(/\([^()]*\)/g, '');
  const quoted = [...s.matchAll(/[「“"]([^」”"]+)[」”"]/g)].map((m) => m[1]).join('');
  const body = (quoted || s.replace(/^[^：:]{0,14}[：:]/, ''))
    .replace(/[<>【】（）()「」“”"]/g, '')
    .replace(/[，。、；！？：,.;!?…—\-\s/／]/g, '');
  return body.length;
}

/** 自动预绑定：素材/、参考/ 里文件名（去扩展名）等于元素名或别名的图 */
function autoBindRefs(root) {
  const refs = cachedRefs(root);
  const dirs = [MATERIAL_DIR, '参考'];
  const files = [];
  const walkDir = (rel) => {
    let list = [];
    try { list = readdirSync(join(root, ...rel.split('/'))); } catch { return; }
    for (const name of list) {
      const childRel = rel + '/' + name;
      const abs = join(root, ...childRel.split('/'));
      let st; try { st = statSync(abs); } catch { continue; }
      if (st.isDirectory()) { walkDir(childRel); continue; }
      if (!/\.(png|jpe?g|webp|gif)$/i.test(name)) continue;
      files.push(childRel);
    }
  };
  for (const d of dirs) walkDir(d);
  let bound = 0;
  for (const el of refs.elements || []) {
    const key = String(el.id);
    const cur = (refs.binding || {})[key];
    if (cur && Array.isArray(cur.images) && cur.images.length) continue;
    const names = [String(el.name || ''), ...(Array.isArray(el.aliases) ? el.aliases : [])]
      .map((x) => refNameKey(x)).filter((x) => x.length >= 2);
    const hit = files.find((f) => {
      const base = String(f).split('/').pop().replace(/\.[^.]+$/, '');
      const bk = refNameKey(base);
      return names.some((n) => bk === n || bk.includes(n) || n.includes(bk));
    });
    if (!hit) continue;
    refs.binding = refs.binding || {};
    refs.binding[key] = { images: [hit], auto: true, at: new Date().toISOString() };
    el.state = 'bound';
    bound += 1;
  }
  if (bound) writeRefs(root, refs); clearProjectCache();
  return bound;
}

function readUnits(root) {
  const p = join(root, UNITS_FILE);
  if (!existsSync(p)) return { version: 1, units: [] };
  try {
    const j = readJsonCached(p, null);
    if (!j) throw new Error('read');
    return {
      version: 1,
      at: j && j.at ? String(j.at) : '',
      model: j && j.model ? String(j.model) : '',
      units: Array.isArray(j && j.units) ? j.units : [],
    };
  } catch {
    return { version: 1, units: [] };
  }
}

function writeUnits(root, data) {
  const p = join(root, UNITS_FILE);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  const body = { version: 1, at: new Date().toISOString(), model: String(data.model || ''), units: data.units || [] };
  writeFileSync(tmp, JSON.stringify(body, null, 2) + '\n', 'utf8');
  writeFileSync(p, readFileSync(tmp));
  try { writeFileSync(tmp, ''); } catch { /* 忽略 */ }
}

/**
 * 表里新增了行、但没有任何单元盖住它 ⇒ 自动补单元（用户 2026-11-16：「标号应该自动就有」）。
 *
 * 现场：在分镜表末尾连点「＋ 加一行」，镜号 39–45 有了，单元列却是空的 ——
 * 因为单元是 agent 分组时一次性写的，加行这条路径从来没回头补。用户看到的是
 * 「有些行有 u12、有些行空着」，也没法单行生成。
 *
 * 规则和人工分组同一条底线（不多不少）：
 *   · 只碰**没有被任何单元覆盖**的行，已有单元一个都不动；
 *   · 连续段、按分镜顺序；一段最多 3 镜、合计不超过舒适上限；
 *   · 单元时长 = max(模型最短时长, 合计向上取整)，所以一定装得下组内各行。
 * 补完立刻按现表重算提示词，画布上编号和提示词一起出来。
 */
function autoCoverUnits(root) {
  const U = readUnits(root);
  const units = Array.isArray(U.units) ? U.units.slice() : [];
  let rows = [];
  try { rows = storyboardRows(root, readDecl(join(root, DECL)).decl); } catch { return 0; }
  if (!rows.length) return 0;
  const covered = new Set();
  for (const u of units) for (const no of (u.covers || [])) covered.add(String(no));
  const missing = rows.filter((r) => !covered.has(String(r.no)));
  if (!missing.length) return 0;
  const model = String(U.model || DEFAULT_VIDEO_MODEL) || DEFAULT_VIDEO_MODEL;
  const span = VIDEO_SPAN[model] || VIDEO_SPAN[DEFAULT_VIDEO_MODEL];
  const used = new Set(units.map((u) => String(u.id)));
  let seq = 1;
  const nextId = () => {
    for (;;) {
      const id = 'u' + String(seq++).padStart(2, '0');
      if (!used.has(id)) { used.add(id); return id; }
    }
  };
  const made = [];
  let cur = [];
  let sum = 0;
  const flush = () => {
    if (!cur.length) return;
    made.push({
      id: nextId(),
      covers: cur.slice(),
      durationSec: Math.max(span.min, Math.ceil(sum)),
      why: '自动补齐：这几镜还没分组（按分镜顺序连续切，≤3 镜且合计 ≤' + UNIT_COMFORTABLE + 's）',
    });
    cur = [];
    sum = 0;
  };
  for (const r of missing) {
    const d = Number(r.dur) || 0;
    const prev = cur.length ? String(cur[cur.length - 1]) : '';
    /* 镜号断开说明中间那些镜已经被别的单元占着 —— 不能硬塞进同一组 */
    const broken = !!prev && String(r.no) !== String(Number(prev) + 1);
    if (cur.length && (cur.length >= 3 || sum + d > UNIT_COMFORTABLE || broken)) flush();
    cur.push(String(r.no));
    sum += d;
  }
  flush();
  if (!made.length) return 0;
  units.push(...made);
  try { writeUnits(root, { ...U, units, model }); } catch (e) {
    trace('[生成单元] 自动补单元写盘失败：' + String((e && e.message) || e));
    return 0;
  }
  trace('[生成单元] ' + root + ' 自动补了 ' + made.length + ' 个单元（没有分组的行）：'
    + made.map((m) => m.id + ' 镜' + m.covers.join('/') + ' ' + m.durationSec + 's').join('；'));
  try { refreshProgramPrompts(root); } catch { /* 提示词下次刷新再补 */ }
  return made.length;
}

/**
 * 分镜表里"能拿去分组的行"：镜号 + 时长（秒）+ 画面内容 + 台词。
 * 直接从 md 的第一张表读（表头按名字认列，跟 migrateStoryboardTable 一个口径）。
 * @returns {Array<{no:string, dur:number, pic:string, line:string}>}
 */
function storyboardRows(root, decl) {
  const out = [];
  const walk = (n) => {
    if (n && (String(n.template || '') === 'storyboard'
      || (n.shape && String(n.shape.kind || '') === 'table'
        && [].concat(n.md || []).some((f) => String(f).replace(/\\/g, '/').endsWith('工艺/分镜脚本.md'))))) {
      for (const rel of [].concat(n.md || []).map(String)) {
        let text;
        try { text = readFileSync(join(root, ...rel.split('/')), 'utf8'); } catch { continue; }
        const lines = text.split(/\r?\n/);
        let head = -1;
        for (let i = 0; i < lines.length - 1; i++) {
          if (!/^\s*\|/.test(lines[i])) continue;
          if (!/^\s*\|[\s:|-]*$/.test(lines[i + 1])) continue;
          head = i; break;
        }
        if (head < 0) continue;
        let end = head + 1;
        while (end + 1 < lines.length && /^\s*\|/.test(lines[end + 1])) end++;
        const split = (s) => String(s).replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((x) => x.trim());
        const h = split(lines[head]);
        const at = (names) => h.findIndex((x) => names.includes(String(x).replace(/\s+/g, '')));
        const iNo = at(['镜号']);
        const iDur = at(['时长（秒）', '时长(秒)', '时长']);
        const iShot = at(['景别']);
        const iMove = at(['机位/运镜', '机位·运镜', '运镜', '机位']);
        const iPic = at(['画面内容', '画面']);
        const iLook = at(['画风', '画面风格', '美术', '美术风格', '风格']);
        const iLine = at(['台词/声音', '台词·声音', '台词']);
        const iNote = at(['备注']);
        if (iNo < 0) continue;
        for (let i = head + 2; i <= end; i++) {
          const c = split(lines[i]);
          const no = String(c[iNo] || '').trim();
          if (!no) continue;
          const durRaw = iDur >= 0 ? String(c[iDur] || '').replace(/[^\d.]/g, '') : '';
          out.push({
            no,
            dur: durRaw ? Number(durRaw) || 0 : 0,
            shot: iShot >= 0 ? String(c[iShot] || '').trim() : '',
            move: iMove >= 0 ? String(c[iMove] || '').trim() : '',
            look: iLook >= 0 ? String(c[iLook] || '').trim() : '',
            pic: iPic >= 0 ? String(c[iPic] || '').trim() : '',
            line: iLine >= 0 ? String(c[iLine] || '').trim() : '',
            note: iNote >= 0 ? String(c[iNote] || '').trim() : '',
          });
        }
        break; // 一个节点一张表
      }
    }
    for (const c of (n && n.children) || []) walk(c);
  };
  for (const s of (decl && decl.stages) || []) walk(s);
  return out;
}

/**
 * 校验 agent 交上来的分组。**只认能校验过的**，不合格一条都不写盘。
 *
 * 规则（对应宪法/doctrine 里那份「拆生成单元」）：
 *   · 每个镜号**恰好出现一次**，顺序必须与分镜一致（不许漏、不许重、不许乱序）
 *   · 单元时长在模型区间内（2.0：4–15；2.5：4–30），且 ≥ 各行时长合计
 *   · 每个单元必须有 why（一句话说清为什么在一起、为什么在这断）
 *   · 组内合计超过舒适上限（10 秒）只警告，不拦（影视化长镜头偶尔要）
 * @returns {{ok:boolean, errors:string[], warnings:string[], units:Array}}
 */
function validateUnits(root, decl, units, model) {
  const rows = storyboardRows(root, decl);
  const lookRoot = String(root || '');
  const errors = [];
  const warnings = [];
  const span = VIDEO_SPAN[model] || VIDEO_SPAN[DEFAULT_VIDEO_MODEL];
  if (!rows.length) return { ok: false, errors: ['分镜表里没有行（先有镜号才能分组）'], warnings, units: [] };
  const durOf = new Map(rows.map((r) => [String(r.no), r.dur]));
  const order = rows.map((r) => String(r.no));
  const pos = new Map(order.map((no, i) => [no, i]));
  if (!Array.isArray(units) || !units.length) return { ok: false, errors: ['没有 units'], warnings, units: [] };

  const norm = [];
  const seen = new Map(); // 镜号 → 单元序号
  let lastPos = -1;
  for (let k = 0; k < units.length; k++) {
    const u = units[k] || {};
    const covers = (Array.isArray(u.covers) ? u.covers : []).map((x) => String(x).trim()).filter(Boolean);
    const id = String(u.id || '').trim() || 'u' + String(k + 1).padStart(2, '0');
    if (!covers.length) { errors.push(id + '：covers 是空的'); continue; }
    const why = String(u.why || '').trim();
    if (!why) errors.push(id + '：没写 why（一句话说明为什么这几镜在一起、为什么在这断）');
    let dur = Number(u.durationSec);
    if (!Number.isFinite(dur)) errors.push(id + '：durationSec 不是数字');
    dur = Math.round(dur);
    if (dur < span.min || dur > span.max) errors.push(id + '：时长 ' + dur + 's 不在 ' + span.min + '–' + span.max + 's（模型 ' + model + '）');
    let sum = 0;
    for (const no of covers) {
      if (!durOf.has(no)) { errors.push(id + '：镜号 ' + no + ' 在分镜表里不存在'); continue; }
      if (seen.has(no)) { errors.push('镜号 ' + no + ' 同时出现在 ' + seen.get(no) + ' 和 ' + id); continue; }
      const p = pos.get(no);
      if (p <= lastPos) errors.push('镜号 ' + no + ' 的顺序与分镜不一致（分组必须按分镜顺序连续切）');
      lastPos = Math.max(lastPos, p);
      seen.set(no, id);
      sum += Number(durOf.get(no)) || 0;
    }
    if (sum > dur + 0.001) {
      errors.push(id + '：各行时长合计 ' + sum.toFixed(1) + 's > 单元时长 ' + dur + 's（生成不够剪）');
    } else if (sum > 0 && dur - sum > span.min + 1) {
      warnings.push(id + '：余量 ' + (dur - sum).toFixed(1) + 's 偏大（尾部会浪费）');
    }
    if (sum > UNIT_COMFORTABLE) warnings.push(id + '：组内合计 ' + sum.toFixed(1) + 's 超过舒适上限 ' + UNIT_COMFORTABLE + 's，越长越容易漂');
    /*
     * 台词决定时长下限（2026-11-11 用户：「模型不知道语速是什么，只知道在你要求的时间内
     * 把你给的所有台词念完」）——所以「装不下台词」是硬错误，不是提醒：
     * 单词念完所需 ≈ 字数 ÷ 4（舒适语速）+ 0.8 秒起收。
     * 无台词镜头不卡（理论上多长都行，那是风格问题）。
     */
    {
      let sayChars = 0;
      for (const no of covers) {
        const r = rows.find((x) => String(x.no) === String(no));
        sayChars += dialogueChars(r && r.line);
      }
      if (sayChars > 0 && dur > 0) {
        const need = neededSeconds(sayChars);
        const rate = sayChars / dur;
        if (need > dur) {
          errors.push(id + '：台词 ' + sayChars + ' 字至少需要 ' + need + 's（4 字/秒 + 1 秒起收），单元只有 ' + dur + 's —— 模型只会把台词硬赶/吞掉。把时长抬到 ' + need + 's 或把这段台词拆出去');
        } else if (rate > 5) {
          warnings.push(id + '：台词 ' + sayChars + ' 字 / ' + dur + 's ≈ ' + rate.toFixed(1) + ' 字/秒（舒适 4–5），会偏赶');
        }
      }
    }
    norm.push({ id, covers, durationSec: dur, why });
  }
  const missing = order.filter((no) => !seen.has(no));
  if (missing.length) {
    errors.push('这些镜号没分组（共 ' + missing.length + ' 个）：' + missing.slice(0, 20).join('、') + (missing.length > 20 ? ' …' : ''));
  }
  /*
   * ★ 短镜不许单独成组（用户 2026-11-03 定的硬规矩）：
   *   任何**短于模型下限（4 秒）**的镜，必须和相邻镜并成一个单元。
   *   单镜生成 = 拿 4 秒换 1 秒，纯亏；并成一个单元后还可以按"多镜头一次生成"来写。
   */
  /*
   * 一镜一运镜（规范硬限）：运镜格写了两三种，模型会想一次做全，画面就散了。
   * 只提醒不拦 —— 那是写法问题，不该挡住用户出片。
   */
  /*
   * 画风（2026-12-09 重写）：分镜表里**没有「画风」列**了（2026-12-02 取消，画风文字改由
   * 「单套画风 → 口径」节点传进提示词的【画风】段）。所以这条提醒只能看**片子有没有画风口径**，
   * 不能再按 `r.look` 判 —— 那字段永远是空的，于是所有片子都被冤枉一条
   * 「整张表都没写「画风」」，agent 照着去补一个不存在的格子（用户 2026-12-09 截图即此）。
   * @param checkCtx 可选 `{ root }`：给了就去数这部片真有几套带文字的画风。
   */
  if (lookRoot) {
    let looksWithText = 0;
    try { looksWithText = lookStylesOf(lookRoot).filter((x) => String(x.text || '').trim()).length; } catch { looksWithText = 0; }
    if (!looksWithText) {
      warnings.push('这部片还没有可用的画风口径 —— 加一个「画风」节点，在它下面的「口径」里写一句话（媒介 + 画风 + 色调 + 质感），提示词会带上它');
    }
  } else if (rows.length && rows.every((r) => !String(r.look || '').trim())) {
    warnings.push('整张表都没写「画风」—— 生成时会由模型自己编一套，建议至少按场戏补上');
  }
  /*
   * 画风是**全片口径**（2026-11-10 用户：「画风就是一个基本全局的东西吧？在提示词里有单独一段」）：
   * 每镜的光效/材质差异属于画面内容（会进【事件脚本】），不该写成不同的画风。
   * 出现多种口径只提醒 —— 万一真是"一段实拍一段手绘"，那也该按段分组。
   */
  {
    const looks = [...new Set(rows.map((r) => String(r.look || '').replace(/\s+/g, ' ').trim()).filter(Boolean))];
    if (looks.length > 1) {
      warnings.push('「画风」列出现了 ' + looks.length + ' 种口径。两种可能：'
        + '① 真的换画风（实拍→手绘闪回、片中广告、梦境）→ 按场/段分组，别逐镜改；'
        + '② 只是光效/质感不同（屏幕红光、阴影加深、手电筒光斑）→ 那些写进「画面内容」，会进【事件脚本】。');
    }
  }

  const MOVE_WORDS = /(推|拉|摇|移|跟|升|降|环绕|甩|俯冲|手持)/g;
  for (const r of rows) {
    const cell = String(r.move || '');
    const kinds = [...new Set(cell.match(MOVE_WORDS) || [])];
    if (kinds.length > 1) {
      warnings.push('镜' + r.no + ' 的运镜写了 ' + kinds.join('、') + '（单镜只许一种；要换运镜就拆成下一个镜头）');
    }
  }

  for (const u of norm) {
    if ((u.covers || []).length !== 1) continue;
    const one = String(u.covers[0]);
    const d = Number(durOf.get(one)) || 0;
    if (d > 0 && d < span.min) {
      errors.push(u.id + '：镜' + one + ' 只有 ' + d + ' 秒（短于模型下限 ' + span.min + ' 秒），必须和相邻镜并成一个单元，不许单独生成');
    }
  }
  /*
   * ★ **一镜一个生成单元**（用户 2026-11-10 定，这次是真正的规则）：
   *
   *   并组的**唯一理由**是"模型生成不出 <4 秒的视频"——所以只有短镜才必须并。
   *   ≥4 秒的镜各自能独立生成，就没有任何理由再并到一起：
   *   并了只会让一次失败要重做更多内容、也更容易漂。
   *
   *   判据：**一个单元里最多只能有一个 ≥ 下限的镜**（短镜可以多个，它们自己生不了）。
   *   实测支撑：空白4 那 42 组（用户认可的）里，16 个合并组**全部**含短镜，
   *   "两个镜都 ≥4 秒却并在一起"的有 **0** 组；而 测试4 有 **11** 组这么并 ——
   *   镜30–47 那一段的"问题"就是这个。
   */
  for (const u of norm) {
    if ((u.covers || []).length < 2) continue;
    const longs = (u.covers || []).filter((no) => (Number(durOf.get(String(no))) || 0) >= span.min);
    if (longs.length >= 2) {
      const detail = longs.map((no) => '镜' + no + '(' + (Number(durOf.get(String(no))) || 0) + 's)').join('+');
      errors.push(u.id + '：' + detail + ' 都 ≥ ' + span.min + ' 秒，不该并成一个单元 —— 一镜一个单元；'
        + '只有短于 ' + span.min + ' 秒的镜必须和相邻镜并（用户 2026-11-10 定的）');
    }
  }
  return { ok: errors.length === 0, errors, warnings, units: errors.length ? [] : norm, rows };
}

/**
 * 分镜表体检（2026-11-26 起带剧本对账）。
 *
 * 为什么要把剧本一起喂进去：只体检表格本身，查不出「台词被改写」「剧本整段没拍」
 * 这两类错——2026-11-26 实测各命中过一次。读不到剧本就退化成原来的纯表体检，
 * 绝不因为读不到而报错。
 */
function lintStoryboardFor(root, node, text) {
  let script = '';
  try {
    const { decl } = readDecl(join(root, DECL));
    const findScript = (list) => {
      for (const x of list || []) {
        if (!x || typeof x !== 'object') continue;
        if (String(x.template || '') === 'script' || /剧本/.test(String(x.title || ''))) {
          const f = [].concat(x.md || [])[0];
          if (f) return join(root, ...String(f).replace(/\\/g, '/').split('/'));
        }
        const hit = findScript(x.children) || findScript(x.content);
        if (hit) return hit;
      }
      return '';
    };
    const abs = findScript(decl && decl.stages);
    if (abs && existsSync(abs)) script = readFileSync(abs, 'utf8');
  } catch { /* 没剧本就只做表体检 */ }
  return lintStoryboard(node && node.shape, text, { script });
}

/* ══ 自动分组：**只写死一条规则** ══════════════════════════════════════════
 *
 * 用户 2026-11-10 明确否掉了我自己拍的两条启发式：
 *   ✗「一个单元最多 2 镜」   ✗「单元时长 ≤ 12 秒」
 * 理由成立：这两条没有任何技术依据，只是我为了"控制漂移/重做半径"编的数；
 * 真实数据也早破了它 —— 空白4 的 u38/u39/u42 本来就是 12–18 秒的单镜长镜头。
 *
 * **规则**（用户 2026-11-10）：**一镜一个生成单元**；并组的**唯一理由**是
 * 模型生成不出 < 4 秒的视频 ⇒ 只有 **<4 秒的短镜**必须并入相邻镜。
 * ≥4 秒的镜各自能独立生成，再并到一起只会让「一次失败重做更多」、也更容易漂。
 * 边角保护仍在 validateUnits 里：每镜恰好一次、顺序不变、单元时长 ≥ 各镜合计、
 * ≤ 模型上限（2.5 是 30s，2.0 是 15s）。
 *
 * 实证：空白4 那 42 组里 16 个合并组全部含短镜，两个长镜并在一起的 0 组。
 * ⇒ 本函数产出的就是标准解：≥4 秒各自成组，<4 秒往后并（末尾不足并进上一组）。
 */
function autoGroupUnits(rows, model) {
  const span = VIDEO_SPAN[model] || VIDEO_SPAN[DEFAULT_VIDEO_MODEL];
  const out = [];
  const durOf = (r) => Number(r && r.dur) || 0;
  const mk = (covers, sum, why) => {
    /*
     * 台词决定下限（2026-11-11 用户：「模型不知道语速是什么，只知道在你要求的时间内
     * 把你给的所有台词念完」）⇒ 时长必须装得下台词，否则模型只会硬赶/吞字。
     * ★ 2026-11-26：算法统一走 neededSeconds()（唯一实现），这里不再自己算 —— 
     *   以前这里写 ÷4+0.8、校验那边写 ÷4+1，同一个片子两处会给出不同的下限。
     */
    const sayChars = (covers || []).reduce((acc, no) => {
      const r = (rows || []).find((x) => String(x.no) === String(no));
      return acc + dialogueChars(r && r.line);
    }, 0);
    const sayNeed = neededSeconds(sayChars);
    let dur = Math.ceil(sum + 0.4);
    let why2 = why;
    if (sayNeed > dur) { dur = sayNeed; why2 = why + '；台词 ' + sayChars + ' 字要 ' + sayNeed + 's 才念得完'; }
    if (dur < span.min) dur = span.min;
    if (dur > span.max) dur = span.max;
    return { id: 'u' + String(out.length + 1).padStart(2, '0'), covers, durationSec: dur, why: why2 };
  };
  let i = 0;
  while (i < rows.length) {
    const r = rows[i];
    const d = durOf(r);
    if (d >= span.min) {
      /* ≥4 秒：遵守"只有短镜必须并"，它自己就是一个单元（要不要再并是 agent 的判断） */
      out.push(mk([String(r.no)], d, '单镜 ' + d + 's'));
      i += 1;
      continue;
    }
    /* <4 秒：往后并（没有下一个了就并进上一个单元） */
    const covers = [String(r.no)];
    let sum = d;
    let j = i + 1;
    while (sum < span.min && j < rows.length) {
      covers.push(String(rows[j].no));
      sum += durOf(rows[j]);
      j += 1;
    }
    if (sum < span.min && out.length) {
      /* 已经是最后一行：并进上一个单元 */
      const prev = out[out.length - 1];
      prev.covers = prev.covers.concat(covers);
      const newSum = prev.durationSec + sum;
      prev.durationSec = Math.min(span.max, Math.max(span.min, Math.ceil(newSum + 0.4)));
      prev.why = prev.why + '；末尾短镜 ' + covers.join(',') + ' 并入';
      i = j;
      continue;
    }
    out.push(mk(covers, sum, '短镜必须并（' + covers.join('+') + ' 合计 ' + sum + 's）'));
    i = j;
  }
  return out;
}

function genStateOf(root, no, jobs, assets, genDoc) {
  const key = genKeyOf(no);
  /* genDoc：调用方已经读过就传进来，别每行都 JSON.parse 一遍（O(n²)） */
  const rec = (genDoc || readGen(root)).rows[String(no)] || null;
  const job = (jobs || []).find((j) => String(j.key) === key) || null;
  const list = (assets || []).filter((a) => String(a.node) === key);
  /* 同 unitStateOf：预览永远=最新（2026-11-15 用户选 A） */
  let shown = null;
  let shownIdx = -1;
  list.forEach((a, i) => {
    if (!shown) { shown = a; shownIdx = i; return; }
    const da = String(a.at || '');
    const db = String(shown.at || '');
    if (da > db || (da === db && i > shownIdx)) { shown = a; shownIdx = i; }
  });
  const status = job ? String(job.status) : (shown ? 'done' : 'idle');
  return {
    key,
    status,
    progress: job ? String(job.progress || '') : '',
    error: job ? String(job.error || '') : '',
    asset: shown ? { id: shown.id, src: shown.src, type: shown.type, at: shown.at, model: String(shown.model || ''), state: String(shown.state || 'candidate') } : null,
    acceptedId: '',
    attempts: rec && Array.isArray(rec.attempts) ? rec.attempts.slice(-5) : [],
    prompt: rec ? String(rec.prompt || '') : '',
    model: rec ? String(rec.model || '') : '',
  };
}

/**
 * 给每张分镜表补上**行内生成状态**（表行 → 状态，按镜号绑）。
 * 画布上「生成 / 预览」两格就是读这个。
 */
/**
 * agent 提了主体（元素）→ 画布上把对应节点**全部生成好**，用户只需要填图（用户 2026-11-05 第 4 条）。
 *
 * 每个元素要做到：容器（人物/场景/道具，没有就建）→ 单主体节点（标题=元素名，没有就建）
 * → 它的图片节点（没有就建；表格里已有的绑定图搬进去）。有了图片节点，连接线才会出现。
 * @returns {number} 新建的节点数
 */
function ensureImageNodes(root) {
  let made = 0;
  const refs = cachedRefs(root);
  const idx = nodeIndexOf(root);
  const CONTAINER = { person: { tpl: 'character', title: '角色' }, scene: { tpl: 'scene', title: '场景' }, prop: { tpl: 'props', title: '道具' }, look: { tpl: 'look', title: '画风' } };
  const ONE = { person: 'character-module', scene: 'scene-one', prop: 'prop-one', look: 'look-one' };
  const findKey = (map, title) => {
    for (const [k, v] of map) if (String(v.title || '').trim() === title) return k;
    return '';
  };
  for (const el of refs.elements || []) {
    /* 画风也是元素（2026-11-06 用户定）：容器 → 单套画风 → 画风参考图 */
    const kind = CONTAINER[String(el.kind || '')] ? String(el.kind) : 'person';
    if (!kind) continue;
    let subj = elementNodeKey(root, el, idx);
    /* ① 没有单主体节点 → 先补容器，再补单主体 */
    if (!subj) {
      try {
        let parentKey = findKey(idx, CONTAINER[kind].title);
        if (!parentKey) {
          const ch = structureOp(root, { type: 'add', template: CONTAINER[kind].tpl, title: CONTAINER[kind].title });
          parentKey = ch && (ch.key || '');
          if (parentKey) { idx.set(String(parentKey), { key: String(parentKey), title: CONTAINER[kind].title, kind: 'aggregate', template: CONTAINER[kind].tpl, parentKey: '' }); made += 1; }
        }
        if (parentKey) {
          const ch2 = structureOp(root, { type: 'add', template: ONE[kind], at: parentKey, title: String(el.name || '') });
          const k2 = ch2 && (ch2.key || '');
          if (k2) { subj = String(k2); idx.set(subj, { key: subj, title: String(el.name || ''), kind: 'aggregate', template: ONE[kind], parentKey: String(parentKey) }); made += 1; }
        }
      } catch { /* 建不出来就跳过这个元素 */ }
    }
    if (!subj) continue;
    /*
     * ② 没有图片节点 → 建；把表格里已有的绑定图搬进去。
     * 角色模块（2026-12-08）：structureOp 建它时 autoChildren 已经补了图片/音频，
     * 所以先按**新索引**找一眼，别重复建（一个主体只能有一个图片节点）。
     */
    const imgs = ((refs.binding || {})[String(el.id)] || {}).images || [];
    let imgKey = imageNodeKeysOf(idx, subj)[0] || '';
    if (!imgKey && kind === 'person') {
      try {
        const fresh = nodeIndexOf(root);
        imgKey = imageNodeKeysOf(fresh, subj)[0] || '';
        if (imgKey) {
          const v = fresh.get(String(imgKey));
          idx.set(String(imgKey), { key: String(imgKey), title: String((v && v.title) || ''), kind: 'media', template: 'media-image', parentKey: subj });
        }
      } catch { /* 忽略 */ }
    }
    if (!imgKey) {
      try {
        const ch3 = structureOp(root, { type: 'add', template: 'media-image', at: subj, title: String(el.name || '') + ' 参考图' });
        const k3 = ch3 && (ch3.key || '');
        if (!k3) continue;
        imgKey = String(k3);
        idx.set(imgKey, { key: imgKey, title: String(el.name || '') + ' 参考图', kind: 'media', template: 'media-image', parentKey: subj });
        made += 1;
      } catch { /* 已有/规则拒绝 → 跳过 */ }
    }
    if (imgKey && imgs.length) {
      try {
        /*
         * 2026-12-08：**只补缺，不覆盖**。
         * 原来这里直接 `all[key] = { images: [...] }` —— 每构建一次 state（画布 60 秒
         * 轮询一次）就把这个节点的媒体记录整条重写：时间戳全刷成现在、`latest`（当前
         * 在用的那张图）和 `outputs`（生成历史）被抹掉。预览框读的是 `latest`，记录一被
         * 抹，它就会"自己变回"仓库里的旧生成图（用户 2026-12-08：「唐老板图为什么突然
         * 自己变了」）。现在：已有的图一条不动，只补缺的；什么都没补就不写盘。
         */
        const all = cachedMediaNodes(root);
        const key = String(imgKey);
        const rec = all[key] && typeof all[key] === 'object' && !Array.isArray(all[key]) ? all[key] : {};
        const have = new Set((Array.isArray(rec.images) ? rec.images : [])
          .map((im) => String((im && im.src) || im || ''))
          .filter(Boolean));
        const add = [];
        for (const src of imgs) {
          const s = String(src || '');
          if (!s || have.has(s)) continue;
          have.add(s);
          /*
           * `at` 用**文件自己的 mtime**，不是"现在"。导入时间是假的先后顺序：
           * attachLatest 按时间挑「最新的一张」，写"现在"会把旧图排到新成品后面。
           */
          let ms = 0;
          try { ms = statSync(join(root, s.replace(/\\/g, '/').replace(/^\/+/, ''))).mtimeMs; } catch { ms = 0; }
          add.push({ id: 'i' + have.size, src: s, by: 'legacy', at: new Date(ms || Date.now()).toISOString() });
        }
        if (add.length) {
          rec.images = [].concat(Array.isArray(rec.images) ? rec.images : [], add);
          all[key] = rec;
          writeMediaNodes(root, all); clearProjectCache();
        }
      } catch { /* 忽略 */ }
    }
  }
  if (made) {
    try {
      /* 把 nodeId 落回去（agents 提的元素只需要名字，节点建好后身份就固定了） */
      const fresh = readRefs(root);
      const idx2 = nodeIndexOf(root);
      for (const el of fresh.elements || []) {
        const subj = elementNodeKey(root, el, idx2);
        if (subj && String(el.nodeId || '') !== subj) el.nodeId = subj;
      }
      writeRefs(root, fresh); clearProjectCache();
      syncRefsFromNodes(root);
    } catch { /* 忽略 */ }
    trace('[连接线] ' + root + ' 按元素自动建了 ' + made + ' 个节点（容器/单主体/图片节点）');
  }
  return made;
}

/** 分镜脚本节点的 shape（表头列定义）—— 画风列要按它解析/重写。 */
function storyboardShape() {
  try {
    const list = readTemplates();
    const tpl = (Array.isArray(list) ? list : []).find((x) => String(x.id) === 'storyboard');
    return tpl && tpl.shape ? tpl.shape : null;
  } catch { return null; }
}

/** 分镜脚本在项目里的相对路径（从节点 src 拿；拿不到就用约定路径）。 */
function storyboardSrc(root) {
  try {
    const decl = readDecl(join(root, DECL)).decl;
    const all = [];
    const walk = (n) => { all.push(n); for (const c of n.children || []) walk(c); };
    for (const s of decl.stages || []) walk(s);
    const hit = all.find((n) => String(n.template || '') === 'storyboard' && String(n.src || '').trim());
    if (hit) return String(hit.src).replace(/\\/g, '/');
  } catch { /* 忽略 */ }
  return '工艺/分镜脚本.md';
}

/**
 * 一套画风当前的文字 = 它覆盖的那几行「画风」列（去重、压成一行）。
 * 用户 2026-11-06 定：画风节点的正文跟表格画风列**同一份文字**，不另存文件。
 */
/** 这张画风元素覆盖了几种不同的画风文字（1 = 干净；>1 = 该拆元素）。 */
function lookVariantsOf(root, el) {
  try {
    const shape = storyboardShape();
    const abs = join(root, ...storyboardSrc(root).split('/'));
    if (!shape || !existsSync(abs)) return 0;
    const data = parseTable(readFileSync(abs, 'utf8'), shape);
    if (!data) return 0;
    const shots = (Array.isArray(el && el.shots) ? el.shots : []).map(String);
    const seen = [];
    for (const g of data.groups || []) {
      for (const r of g.rows || []) {
        const no = String(r.no || '');
        if (shots.length && !shots.includes(no)) continue;
        const v = String(r.look || '').replace(/\s+/g, ' ').trim();
        if (v && !seen.includes(v)) seen.push(v);
      }
    }
    return seen.length;
  } catch { return 0; }
}

function lookTextOf(root, el) {
  try {
    const shape = storyboardShape();
    const abs = join(root, ...storyboardSrc(root).split('/'));
    if (!shape || !existsSync(abs)) return '';
    const data = parseTable(readFileSync(abs, 'utf8'), shape);
    if (!data) return '';
    const shots = (Array.isArray(el && el.shots) ? el.shots : []).map(String);
    const seen = [];
    for (const g of data.groups || []) {
      for (const r of g.rows || []) {
        const no = String(r.no || '');
        if (shots.length && !shots.includes(no)) continue;
        const v = String(r.look || '').replace(/\s+/g, ' ').trim();
        if (!v) continue;
        const hit = seen.find((x) => x.text === v);
        if (hit) hit.n += 1;
        else seen.push({ text: v, n: 1 });
      }
    }
    /*
     * 一张画风元素可能覆盖多种画风文字（测试4 实测 28 种）：**不拼接**。
     * 拼接会把 652 字塞进节点正文，读不了、也没法编辑（改一次就把 28 种抹平）。
     * 取出现次数最多的那种当这张元素的口径；种类数由 applyLookTexts 标成 lookVariants 提示该拆。
     */
    if (!seen.length) return '';
    seen.sort((a, b) => b.n - a.n);
    return seen[0].text;
  } catch { return ''; }
}

/**
 * 把一套画风的文字写回它覆盖的那几行的「画风」列（B 规则：整组一起改）。
 * @returns {number} 改了几行
 */
function writeLookGroup(root, el, text) {
  /*
   * ★ 画风正文**只写风格**（2026-11-12 用户：「风格是风格，画面内容是画面内容，不相干也不该相干」）。
   *
   * 写盘入口在这一条：画布改画风、表格画风列变了同步元素，都走这里 ⇒ 拦在这里最全。
   * 时间 / 地点 / 天气 / 光源属于画面内容（"深蓝紫夜色"→"深蓝紫冷调"）。
   * 抛在 try 外面 —— 放里面会被下面的 catch 吞掉，界面看到的是 {ok:true, rows:0}。
   */
  {
    const bad = styleContentWords(text);
    if (bad.length) {
      throw new Error('画风只能写**风格**，不能写内容 —— 「' + bad.join('、') + '」属于画面内容。\n'
        + '画风 = 媒介 + 画风 + 色相/冷暖倾向 + 质感（例：手绘赛璐璐风，低饱和冷调，硬边阴影与纸纹颗粒）。\n'
        + '时间、地点、天气、光源写在分镜的「画面内容」列，不写在画风里。');
    }
  }
  /*
   * 这张画风覆盖多种口径时**拒绝整组写回**（2026-11-10）：
   * 否则改一行就把其它 27 种（各自不同的光效/质感）一起抹平。
   * 必须抛在 try **外面** —— 放在里面会被本函数的 catch 吞掉，界面看到的是 {ok:true, rows:0}。
   */
  {
    const variants = lookVariantsOf(root, el);
    if (variants > 1) {
      throw new Error('这张画风覆盖了 ' + variants + ' 种不同的画风文字，整组写回会把它们抹成一种。'
        + '若确实是换画风，按场/段拆成多个画风节点；若只是光效不同，把那些写进「画面内容」，再把画风列统一成一句。');
    }
  }
  let n = 0;
  try {
    const shape = storyboardShape();
    const src = storyboardSrc(root);
    const abs = join(root, ...src.split('/'));
    if (!shape || !existsSync(abs)) return 0;
    const before = readFileSync(abs, 'utf8');
    const data = parseTable(before, shape);
    if (!data) return 0;
    const want = String(text || '').replace(/\s+/g, ' ').trim();
    const shots = (Array.isArray(el && el.shots) ? el.shots : []).map(String);

    /* 改之前的画风文字（用来在已存的最终提示词里做逐字替换） */
    const oldText = lookTextOf(root, el);
    for (const g of data.groups || []) {
      for (const r of g.rows || []) {
        const no = String(r.no || '');
        if (shots.length && !shots.includes(no)) continue;
        if (String(r.look || '') === want) continue;
        r.look = want;
        n += 1;
      }
    }
    if (!n) return 0;
    const after = renderTable(data);
    if (after === before.trim()) return 0;
    try { backup(root, abs); } catch { /* 备份失败也照写 */ }
    writeFileSync(abs, after, 'utf8');
    logChange(root, { op: 'edit', key: src, title: '画风（整组）', by: 'user', why: '改画风主体 → 同步表格画风列' });
    /* 画风文案改了 ⇒ 图片节点里的「引用画风」跟着换（2026-11-13） */
    try { syncStylePrompts(root); } catch { /* 忽略 */ }
    /*
     * ★ 最终提示词也要跟着走（用户 2026-11-06：「有这个元素最终的所有地方都双向同步」）。
     *   提示词存过（agent 写 / 人改）就是快照，不会自己变 ⇒ 这里把其中的**旧画风那句**逐字换成新的。
     *   找不到旧句（agent 改写过/拆开写）就不动，只记一条 trace —— 不猜、不覆盖别人的文字。
     */
    try {
      if (oldText && oldText !== want) {
        const gen = readGen(root);
        const U = readUnits(root);
        let touched = 0;
        for (const u of (U.units || [])) {
          const covers = (u.covers || []).map(String);
          if (shots.length && !covers.some((no) => shots.includes(no))) continue;
          const row = (gen.unitRows || {})[u.id];
          if (!row || !row.prompt) continue;
          if (String(row.prompt).indexOf(oldText) < 0) continue;
          row.prompt = String(row.prompt).split(oldText).join(want);
          row.lookSyncedAt = new Date().toISOString();
          touched += 1;
        }
        if (touched) writeGen(root, gen);
      }
    } catch { /* 提示词同步失败不影响画风列 */ }
  } catch { /* 忽略 */ }
  return n;
}

/**
 * 把画风文字灌进 look-one 节点（画布上那张卡片显示的就是它）。
 * 只改 text/via，不动别的东西。
 */
/**
 * 用户 2026-11-06 定（B）：在分镜表里改某一行的「画风」列 ⇒ **同一套画风的那几行整组改**。
 * 判据：改前这一行的画风文字，等于某个画风元素当前的文字。
 * @returns {number} 顺带改掉的行数
 */
function propagateLookChange(root, beforeText, afterText) {
  let n = 0;
  try {
    const shape = storyboardShape();
    if (!shape) return 0;
    const b = parseTable(String(beforeText || ''), shape);
    const a = parseTable(String(afterText || ''), shape);
    if (!a) return 0;
    const lookOf = (data) => {
      const m = new Map();
      for (const g of (data && data.groups) || []) for (const r of g.rows || []) m.set(String(r.no || ''), String(r.look || '').replace(/\s+/g, ' ').trim());
      return m;
    };
    const before = lookOf(b);
    const after = lookOf(a);
    const refs = cachedRefs(root);
    const looks = (refs.elements || []).filter((x) => String(x.kind || '') === 'look');
    if (!looks.length) return 0;
    for (const [no, val] of after) {
      const old = before.has(no) ? before.get(no) : '';
      if (old === val) continue;
      if (!val) continue;
      const textOfEl = (el2) => {
        const shots2 = (el2.shots || []).map(String);
        const vals = [];
        for (const [no2, v2] of before) {
          if (!v2) continue;
          if (shots2.length && !shots2.includes(no2)) continue;
          if (!vals.includes(v2)) vals.push(v2);
        }
        return vals.join(' / ');
      };
      const el = looks.find((x) => (x.shots || []).map(String).includes(no) && textOfEl(x) === old);
      if (!el) continue;
      n += writeLookGroup(root, el, val);
    }
  } catch { /* 忽略 */ }
  return n;
}

function applyLookTexts(root, stages) {
  try {
    const refs = cachedRefs(root);
    const byTitle = new Map();
    for (const el of refs.elements || []) {
      if (String(el.kind || '') !== 'look') continue;
      byTitle.set(String(el.name || '').trim(), el);
    }
    if (!byTitle.size) return;
    const walk = (n) => {
      if (String(n.template || '') === 'look-one') {
        const el = byTitle.get(String(n.title || '').trim());
        if (el) {
          const txt = lookTextOf(root, el);
          /*
           * 2026-12-02：口径搬到子节点「口径」（look-text）里 —— 容器（单套画风）正文留空，
           * 文本只写到口径节点；老片没有口径子节点时才回落到容器本身。
           */
          const kid = (n.children || []).find((c) => c && String(c.template || '') === 'look-text');
          if (kid) {
            /* 2026-12-02：口径的正文在它自己的 md 里，这里只补元素 id，别覆盖 */
            kid.lookElementId = String(el.id || '');
            kid.via = 'md';
            n.lookElementId = String(el.id || '');
            n.lookVariants = lookVariantsOf(root, el);
          } else {
          const target = n;
          target.text = txt;
          /* 客户端优先读 fileText：这里必须一起写，否则画布上会显示「只有标题的 # 行」被剥成空 */
          target.fileText = txt;
          target.doc = null;
          target.via = 'look';
          target.whole = true;
          target.src = '';
          target.line = 0;
          target.shapeOk = true;
          target.lookElementId = String(el.id || '');
          n.lookElementId = String(el.id || '');
          /* 这张画风覆盖了几种口径：>1 说明该拆元素（界面/agent 都能看见） */
          n.lookVariants = lookVariantsOf(root, el);
          }
        }
      }
      for (const c of n.children || []) walk(c);
    };
    for (const s of stages || []) walk(s);
  } catch { /* 忽略 */ }
}

/* 状态构建的分段计时（2026-11-24 用户：「查」——state 从 2.5s 变 20s，先量清楚是谁） */
const ST_PROF = { rgJobs: 0, rgAssets: 0, rgUnitsRead: 0, rgGen: 0, rgUnitMap: 0, rgLinks: 0, rgOrphans: 0, rowGen: 0, attachLatest: 0, migrate: 0, ensureImageNodes: 0, seedLook: 0, applyLook: 0, syncRefs: 0, adopt: 0, attachLatestDetail: 0 };
const ST_PROF_HITS = { ensureImageNodes: 0, seedLook: 0, applyLook: 0, syncRefs: 0 };
function stProf(k, fn) {
  const t = Date.now();
  try { return fn(); } finally {
    ST_PROF[k] = (ST_PROF[k] || 0) + (Date.now() - t);
  }
}
function attachRowGen(root, stages) {
  /*
   * 人物/场景/道具节点要"自动和表格关联"（用户 2026-11-05 问「为什么人物节点没有自动与表格关联」）：
   * 元素在表格里已经绑了图、但该主体下面还没有图片节点 → 自动建一个图片节点并把绑定图搬进去。
   * 建完之后 `syncRefsFromNodes` 会让 binding 变成派生值，连接线也才有起点。
   */
  try { stProf('ensureImageNodes', () => ensureImageNodes(root)); } catch { /* 自动建节点失败不影响画布 */ }
  /* 表里有画风文字但库里没有对应元素 ⇒ 自动补一个（用户 2026-11-06 确认要自动） */
  try { stProf('seedLook', () => seedLookElements(root)); } catch { /* 忽略 */ }
  /* 画风主体节点的正文 = 分镜表「画风」列（用户 2026-11-06） */
  try { stProf('applyLook', () => applyLookTexts(root, stages)); } catch { /* 忽略 */ }
  /* 图片节点是元素图的真相：出画布前先同步一次（连接线/表格都读同步后的绑定） */
  try { stProf('syncRefs', () => syncRefsFromNodes(root)); } catch { /* 同步失败不影响画布 */ }
  /* 图片节点生成出来的图也进它自己的图集（D39：节点兼容器） */
  /* 一次读全：原来每个节点都 readMediaNodes(root) 一次，节点一多就是 O(n²)（测试4 单项目 700ms 的根因） */
  let MEDIA_NODES_CACHE = null;
  const mediaNodesOf = () => (MEDIA_NODES_CACHE || (MEDIA_NODES_CACHE = readMediaNodes(root)));
  const adoptMediaLatest = (n) => {
    try {
      const latest = n && n.kind === 'media' && n.media && n.media.latest;
      const src = latest && String(latest.src || '');
      if (!src || String(n.media.type || 'image') !== 'image') return;
      /*
       * 2026-12-08：最新一张可能正是「从本地挂上去的参考图」（attachLatest 给的 ref:true）。
       * 它不是生成成品，不许当成品抄进 outputs（会污染生成历史、还会反向影响"最新"的判定）。
       */
      if (latest.ref) return;
      /* 用户自己放进去的成品图不参与「采纳」（它已经在 latest 里，别再抄一份进 outputs） */
      if (latest.manual || String(latest.by || '') === 'user') return;
      const all = mediaNodesOf();
      const rec = all[String(n.key)] && typeof all[String(n.key)] === 'object' ? all[String(n.key)] : { images: [] };
      /*
       * ★ 2026-11-13 修：**成品图不许混进 images[]**。
       *   images[] 是「参考图」（生图的**输入**，生图时会被发给模型）；
       *   成品是「输出」，进 outputs[]。原来把生成的图也 push 进 images，
       *   于是下一次生图会把自己上一版的产物当参考图喂回去（实测：唐老板·参考图 的
       *   images 里躺着 .film/assets/…jpg 和两张重复的素材副本）。
       */
      rec.images = Array.isArray(rec.images) ? rec.images : [];
      rec.outputs = Array.isArray(rec.outputs) ? rec.outputs : [];
      const norm = (s) => String(s || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
      if (rec.outputs.some((im) => norm(im && im.src) === norm(src))) return;
      rec.outputs.push({ id: 'g' + Date.now().toString(36), src, by: 'gen', at: new Date().toISOString() });
      all[String(n.key)] = rec;
      writeMediaNodes(root, all); clearProjectCache();
      syncRefsFromNodes(root);
    } catch { /* 采纳失败不影响画布 */ }
  };
  let jobs = [];
  let assets = [];
  try { stProf('rgJobs', () => { jobs = MEDIA.listJobs(root); }); } catch { jobs = []; }
  try { stProf('rgAssets', () => { assets = MEDIA.readAssets(root).items || []; }); } catch { assets = []; }
  let UNITS = [];
  try { stProf('rgUnitsRead', () => { UNITS = readUnits(root).units || []; }); } catch { UNITS = []; }
  const seen = [];
  const walk = (n) => {
    const doc = n && n.doc;
    if (doc && doc.kind === 'table') {
      const rows = [];
      for (const g of doc.groups || []) for (const row of g.rows || []) rows.push(row);
      const nos = rows.map((r) => String(r && r.no != null ? r.no : '').trim()).filter(Boolean);
      const gen = {};
      const GEN_DOC = readGen(root);
  for (const no of nos) { gen[no] = genStateOf(root, no, jobs, assets, GEN_DOC); seen.push(no); }
      /*
       * ★ 生成单元（2026-11-03）：**几行脚本格对一格视频**。
       *   单元把状态挂到 `n.units`，每行标 `genRows[no].unit` ——
       *   画布据此把"生成/预览"两格画成**按组一行**，组内其余行只显示归属。
       */
      if (UNITS.length) {
        const byNo = new Map();
        for (const u of UNITS) for (const no of u.covers || []) byNo.set(String(no), String(u.id));
        const present = new Set(nos.map((x) => String(x)));
        stProf('rgUnitMap', () => {
        /* 2026-12-03 细分：一个单元里到底哪一步贵（画布 state 每次重建都要跑一遍） */
        const timed = (k, fn) => stProf(k, fn);
        n.units = UNITS
          .filter((u) => (u.covers || []).some((no) => present.has(String(no))))
          .map((u) => ({
            id: String(u.id),
            covers: (u.covers || []).map(String),
            durationSec: Number(u.durationSec) || 0,
            why: String(u.why || ''),
            /* 参考素材：绑了图的排在前面，没绑的排后面（画布上先显示已就绪的） */
            refs: timed('rgU.refs', () => refsForUnit(root, u, rows)).sort((a, b) => (b.images.length ? 1 : 0) - (a.images.length ? 1 : 0)),
            /* 用户手加的素材（素材1、素材2…）：和元素无关，自己带编号 */
            materials: timed('rgU.mats', () => materialsForUnit(root, u)),
            ...timed('rgU.state', () => unitStateOf(root, u, jobs, assets, unitViewOf(root, u, rows), GEN_DOC)),
          }));
        });
        for (const no of Object.keys(gen)) gen[no].unit = byNo.get(String(no)) || '';
      } else {
        n.units = [];
      }
      n.genRows = gen;
      /* 连接线：图片节点 → 这些生成单元（客户端按它画虚线，常显、不进表格） */
      stProf('rgLinks', () => { n.linkNodes = linkNodesOf(root, n.units || []); });
    }
    adoptMediaLatest(n);
    for (const c of (n && n.children) || []) walk(c);
  };
  for (const s of stages || []) walk(s);
  /* 已经不在表里的行 → 标成孤儿（成片还在素材库，别静默丢） */
  try { stProf('rgOrphans', () => {
    const gen = readGen(root);
    const orphans = [];
    for (const no of Object.keys(gen.rows)) {
      if (seen.includes(no)) continue;
      const st = gen.rows[no];
      orphans.push({ no, at: String((st && st.updatedAt) || ''), prompt: String((st && st.prompt) || '').slice(0, 200) });
    }
    if (orphans.length !== gen.orphans.length) {
      gen.orphans = orphans;
      writeGen(root, gen);
    }
  }); } catch { /* 孤儿标记失败不影响画布 */ }
}


function readProposals(root) {
  const p = join(root, PROPOSALS);
  if (!existsSync(p)) return [];
  try {
    const o = JSON.parse(readFileSync(p, 'utf8'));
    return Array.isArray(o) ? o : [];
  } catch {
    return [];
  }
}

function writeProposals(root, list) {
  const abs = join(root, PROPOSALS);
  mkdirSync(dirname(abs), { recursive: true });
  // 只留最近 200 条，别让这个文件无限长
  writeFileSync(abs, JSON.stringify(list.slice(-200), null, 2) + '\n', 'utf8');
}

/** 取某个节点"当前正文"的开头，用来给用户看改了什么。 */
function previewOf(root, node) {
  if (!node || !node.src) return '';
  const abs = join(root, ...String(node.src).split('/'));
  if (!existsSync(abs)) return '（文件还不存在）';
  try {
    const t = readFileSync(abs, 'utf8');
    return t.length > 800 ? t.slice(0, 800) + '\n…（已截断）' : t;
  } catch {
    return '（读不了）';
  }
}

/* ================================================================== *
 * 阶段 B：项目的常驻 Agent —— 把"谁给 Agent 那个回合"这一环接上
 *
 * 用户的设计原话：
 *   「我更改画布上内容时**插件会先向 Agent 发送一次调用**对吧？」
 *   「一个项目打开就是一个独立的 Agent。」
 *
 * 之前这一环是空的：你保存 → 插件落盘 + 标过期 → **没人去处理**。
 * Agent 只在你开口说话时才动。所以插件看起来"什么都没发生"。
 *
 * 现在接上：保存 → 插件叫醒那个项目的 agent → 它自己看板、判断、提提案。
 *
 * ── 机制（全部实测过，见 entry-v24/v25 的 trace）────────────────────
 *   · `ctx.agents.requireFactory()` 返回的是 **cordis 追踪代理**，
 *     真对象在 **`.target`** 后面（代理上读 `createAgent` 是 undefined）
 *   · `factory.createAgent(ownerCtx, { sessionId, meta:{cwd}, agentOptions, setup })`
 *     → `Promise<{ agent, dispose }>`
 *   · `setup(agentCtx)` 会被调到；`agentCtx.tools` / `systemPrompt` / `llm` 可读
 *   · **新起的 run 只有全局注册的工具** —— 没有 bash / pwsh / write / edit / read。
 *     所以它天生改不了文件，只能走 `filmflow_propose`。这是白送的安全边界。
 *
 * ── 这一版故意做的取舍 ──────────────────────────────────────────
 *   · `meta.cwd` 给**工作区根**（不是片目录）—— 因为 `dsh-agent-instructions`
 *     从 cwd 往上找 `.git` 定项目根，给片目录会让它读不到工作区那份 `AGENTS.md`，
 *     那里面正写着两条硬规矩。这个 Agent 的"系统提示词"就是它。
 *   · `followup` 的消息形状**不确定** —— 所以两种都试（纯字符串 / {role,content}），
 *     哪个成记哪个。包在 try/catch 里，形状不对也不连累插件。
 * ================================================================== */

/** 一个项目一个 agent run。key = 项目根（小写）。 */
const agentRuns = new Map();
  /*
   * ★ 同一个项目**同时只跑一次启动流程**（2026-11-03 修 B33）。
   * 并发叫醒（保存一次页面 → 好几路 wake）各自 resume：先抢到写句柄的那一路成功，
   * 其余几路 resume 全部失败（already owned）→ 各自 createAgent → already exists →
   * 各自换新 sessionId → session.json 被最后一路覆盖。实测 12:31 一次重启造出 4 条新会话，
   * 用户原来那条（66KB）当场变成孤儿 —— 用户：「你改完片厂总是把我和agent的历史会话给弄没有」。
   */
  const agentPending = new Map();   // key → Promise<rec|null>（进行中的启动）

/**
 * agentPreset 的名字。由 `apply()` 从插件配置读出来写进来。
 *
 * ⚠️ **这里是 v33 一个 bug 的现场**：我在 `ensureAgent()` 里直接写了
 *    `config?.agentPreset` —— 但 `ensureAgent` 是**模块级函数**，
 *    `config` 只存在于 `apply(ctx, config)` 的作用域里。
 *    结果：每次叫醒都抛 `ReferenceError: config is not defined`，
 *    **Agent 从来没被创建过** —— 而界面上看起来只是"没反应"。
 *
 *    `node --check` **查不出这种错**（语法合法，只有运行时才知道标识符不存在）。
 *    所以另加了 `tools/verify-wake.mjs`：用桩 factory 真的走一遍叫醒路径。
 */
let AGENT_PRESET = '';   // ★ 默认**不传**预设 —— 见 ensureAgent 里那段注释

/**
 * 全局注册的那四把工具的定义（`apply()` 里 `reg()` 时收集）。
 * 每个项目的 agent 会在 `setup` 里拿到**绑死自己项目**的同名副本。
 */
const AGENT_TOOLS = [];

/**
 * 片场 Agent 的**独立工作目录** —— 由 `apply()` 设成 `<工作区>/.film-agent`。
 *
 * ★ 为什么要有它（用户 2026-10-16 的方案，比我原来的想法便宜得多）：
 *
 * 原来 `meta.cwd` 给的是**工作区根**，于是 `dsh-agent-instructions` 注入的是
 * **工作区根那份 `AGENTS.md`** —— 那里面写着「本工作区的每部片（新片/、赛博故事/ …）」，
 * **等于一睁眼就告诉它有哪些别的片** ✗
 *
 * 而 `dsh-agent-instructions` 是**从 cwd 往上找项目根**的（没有 `.git` 时 cwd 就是根）
 * ⇒ **只要把 cwd 指到一个放着自己那份 `AGENTS.md` 的目录，注入的就换成它** ✓
 *
 * ⇒ **一片都不用搬。** 而且那个 agent 手里现在只有四把 filmflow 工具、
 *   **没有任何文件工具**，所以 cwd 唯一还起作用的就是"读哪份规矩" ✓
 *
 * ⚠️ 这里之前漏了 `let`，而 `apply()` 里有 `AGENT_CWD = …` ——
 *    ESM 严格模式下那是**未声明赋值 → ReferenceError → 整个插件起不来** ✗
 *    （`node --check` 查不出这种错，它就是那种"语法合法、运行时才炸"的类型。）
 */
let AGENT_CWD = '';

/**
 * ══ ★★ 写操作的令牌 —— 用户 2026-10-20：「它的能力/工具一定要限制死」 ══
 *
 * 审查发现：13 个路由里 7 个能**写**（edit / sync / approve / scope / newproject / say / agent），
 * 而**没有任何鉴权** ✗。端口虽然只绑 127.0.0.1 ✓，但**任何网页都能 POST 过来**
 * （CSRF 打 localhost 是经典手法）⇒ 你随便打开一个页面，它就能偷偷改你的剧本 ✗✗✗
 *
 * 修法：进程启动时生成一个随机令牌 ✓
 *   · 嵌进两个页面的 HTML 里（`var WRITE_TOKEN = "…"`）
 *   · 写操作必须带 `x-filmflow-token` 头
 *   · 另加一道 Origin 校验：带了 Origin 且不是本机 ⇒ 直接拒
 *
 * **为什么这能防 CSRF**：跨域的攻击者**读不到你的 HTML**（同源策略 ✓）
 * ⇒ 它拿不到令牌 ⇒ 写不进来 ✓
 */
let WRITE_TOKEN = '';

/** 只给自测脚本用（同一个信任边界内的代码才能 import 到）。 */
export function __getWriteToken() {
  return WRITE_TOKEN;
}

/**
 * 插件被 `apply()` 的时刻 —— 用来给懒唤醒**加一个启动延迟**。
 *
 * ★ 为什么需要：实测（2026-10-16）新片那份会话 resume 失败，报
 *
 *     session "filmflow-9ebda…" contains event type "side-answer/interjection"
 *     (seq 119) **unknown to this harness and not marked ignorable**; refusing to …
 *
 * 而**同一台机器、同一时刻**，赛博故事那份 resume 成功 ✓ ——
 * 差别就是**新片那份会话里被 `side-answer` 插件写进了那个事件**。
 *
 * 会话加载器不认识那个类型就**拒绝加载整个会话**。而那个类型本该由
 * `side-answer` 插件注册成"已知/可忽略" —— **注册得比我的懒唤醒晚** ✗
 *
 * ⇒ **时序问题**。所以懒唤醒推迟到插件都起来之后再跑。
 */
let PLUGIN_LOADED_AT = 0;
/** 懒唤醒的启动延迟：等别的插件把事件类型注册完。 */
const WAKE_DELAY_MS = 0;   // ★ 实测：延迟**没用**（见上）—— 那个事件类型是真的没被注册。留 0 = 不延迟。

/**
 * `ctx.agents` 的**同步快照**。由 `apply()` 在进入时立刻取好。
 *
 * ⚠️ 为什么不能等到异步回调里再取 `ctx.agents`：
 *    会抛 `cannot get required service "agents" in inactive context` ——
 *    cordis 的上下文在异步边界之后就不活跃了，取不到服务。
 *
 *    这是 2026-10-15 在 `plugins/_agentprobe` 里实测到的：
 *    探针**同步取**的那个 agent 建起来了、拿到了回复（HTTP 200 + assistant "收到了"）；
 *    而同一个探针里跑到后面才取 ctx 的那个直接抛 `inactive context`。
 *    **所以这不是理论风险，是实测过的分水岭。**
 */
let AGENTS = null;

/*
 * ★ 2026-11-13 修 `CURRENT is not defined`（用户实测：`filmflow_node` / `filmflow_search`
 *   全被这句 ReferenceError 打回，整部片读不了）。
 *
 * 根因：`let CURRENT = …` 声明在 `apply()` 里（第 10000 行附近），但**绑死项目的那层
 * execute 包装器是模块级函数 `ensureAgentOnce` 里的**，那里根本看不见 CURRENT。
 * 从前 CURRENT 是模块级的，后来被挪进 apply ⇒ 这层跨项目护栏每次调用都炸，
 * 于是所有片场工具都报 "CURRENT is not defined"。
 *
 * 修法：模块级放一份镜像，apply() 里每次改 CURRENT 时同步写这里；包装器读镜像。
 */
let CURRENT_MIRROR = '';

/**
 * 「现在人在看什么」—— 给 agent 的动态上下文（2026-11-30）。
 *
 * 用户报的现场：他打开的是角色卡《林》的画布，问 agent 加个节点，agent 却
 * 在**当前项目「图片1」**里提了结构提案 —— 因为它不知道这一屏是什么。
 *
 * 为什么用动态上下文而不是写进宪法：宪法是**静态文件**，一小时前还不知道
 * 用户会站在项目画布还是角色卡上。`systemPrompt.context({ text: fn })`
 * 每次装配都会重新求值，所以这里读的是**当下**的视图。
 *
 * @returns {string} 一段中文说明（空串 = 不贡献任何内容）
 */
function viewContextText() {
  const cur = String(CURRENT_MIRROR || '');
  if (cur.startsWith('card:')) {
    const id = cur.slice(5);
    let card = null;
    try { card = (listCards().items || []).find((x) => String(x.id) === id) || null; } catch { /* 读不到就用 id */ }
    const name = card ? String(card.name || id) : id;
    const bits = [];
    if (card) {
      const pics = cardPics(card);
      if (pics.length) bits.push('图 ' + pics.length + ' 张' + (card.outImage ? '（含成品图）' : ''));
      if (card.voice) bits.push('有音色');
      if (Array.isArray(card.extras) && card.extras.length) bits.push('自加节点 ' + card.extras.map((x) => x.title).join('、'));
    }
    return [
      '【当前在看】角色库 · 角色卡《' + name + '》（id ' + id + (bits.length ? '；' + bits.join(' · ') : '') + '）',
      '',
      '这不是某部片。角色卡是**全局**的（不属于任何片），一张卡就是一个角色的全部资料。',
      '',
      '**结构是死的（2026-12-09 用户定，硬规矩）**：',
      '- 一张卡就是一个**角色模块**：一个 md（按 `## 文字块` 分节：身份 / 外貌 / 服装 / 性格…想加哪节就加哪节）',
      '  + 两个固定媒体成员（图片 = 参考图/成品图，音色 = 成品音/参考音频）。',
      '- 文字块可以随便加（节点上的「＋块」），但**别建议建别的节点**：图片/音色是固定成员，不能单独建、也不能单独删。',
      '  你手里也没有能建节点的工具 ⇒ 不要假装加过。',
      '- 片场的项目工具（filmflow_board / filmflow_node / filmflow_apply / filmflow_write / filmflow_sync / filmflow_units / filmflow_set_media / filmflow_ref / filmflow_search / filmflow_templates）在角色卡里**一律不可用**，调用会被拒绝。别硬调。',
      '- 要了解这张卡：用 `filmflow_card` 读（只读，能拿到全部字段）。',
      '- **不要替用户改卡**：卡的正文由用户在画布上直接改（点节点写正文，图片 / 音色用节点上的按钮）。你可以指出问题、给建议，但不要假装改过。',
      '- 谈的是"这个人"：小传、外形、服装、性格、说话方式、和其他角色的关系。不要谈节点、分镜、生图流程。',
    ].join('\n');
  }
  if (cur) {
    const name = cur.split(/[\\/]/).filter(Boolean).pop() || cur;
    return '【当前在看】项目《' + name + '》（' + cur + '）\n片场的项目工具只对**这一部片**生效。';
  }
  return '【当前在看】片库（还没有进任何片或人物卡）。';
}

/**
 * 最近一次写操作的时刻（2026-11-26）—— `currentStateCached` 的 stale-while-revalidate 要用。
 * 放在模块级是因为打点在 `requireToken()`（模块级函数）里，而读点在 apply() 里。
 */
let LAST_WRITE_AT = 0;

/**
 * 角色卡的文本报告（`filmflow_card` 的返回体）。
 *
 * @param action - 'list' 列全部；其余按 read 处理
 * @param id - 卡 id（空 = 当前打开的那张）
 * @returns {string} markdown 文本
 */
function cardReport(action, id) {
  let items = [];
  try { items = listCards().items || []; } catch (e) {
    return '# 角色库读不到\n' + String((e && e.message) || e);
  }
  const one = (c) => {
    const bits = [];
    const pics = cardPics(c);
    if (pics.length) bits.push('图 ' + pics.length + ' 张' + (c.outImage ? '（含成品图）' : ''));
    bits.push(c.voice ? '有音色' : '无音色');
    if (Array.isArray(c.extras) && c.extras.length) bits.push('自加节点 ' + c.extras.length + ' 个');
    return bits.join(' · ');
  };
  if (String(action) === 'list') {
    if (!items.length) return '# 角色库\n（还是空的：素材库「角色」页顶上写个名字就能新建，或者在画布角色模块上点「入库」）';
    return ['# 角色库（' + items.length + ' 张卡，全局）', '']
      .concat(items.map((c) => '- ' + (c.name || c.id) + '（' + c.id + '）· ' + one(c)))
      .join('\n');
  }
  const cur = String(CURRENT_MIRROR || '');
  const want = String(id || '').trim() || (cur.startsWith('card:') ? cur.slice(5) : '');
  const card = want
    ? items.find((x) => String(x.id) === want || String(x.name) === want)
    : null;
  if (!card) {
    return ['# 没有这张角色卡' + (want ? '：' + want : ''),
      '',
      items.length ? '现有的卡：' + items.map((x) => x.name + '（' + x.id + '）').join('、') : '（角色库还是空的）'].join('\n');
  }
  const sections = Array.isArray(card.sections) ? card.sections : parseCardSections(cardTextOf(card));
  const out = ['# 角色卡《' + (card.name || card.id) + '》', '', 'id：' + card.id];
  if (Array.isArray(card.aliases) && card.aliases.length) out.push('别名：' + card.aliases.join('、'));
  if (card.from && card.from.project) out.push('来源：从《' + card.from.project + '》的角色「' + (card.from.node || '') + '」存入');
  out.push('');
  for (const s of sections) {
    out.push('## ' + String(s.title || ''));
    out.push(String(s.body || '').trim() || '（空）');
    out.push('');
  }
  out.push('## 参考图');
  const pics = cardPics(card);
  out.push(pics.length
    ? pics.map((im, i) => (i + 1) + '. ' + String(im.file || '') + (card.outImage && String(im.file) === String(card.outImage.file) ? '（成品图）' : '')).join('\n')
    : '（还没有图）');
  out.push('');
  out.push('## 音色');
  out.push(card.voice ? String(card.voice.file || '') + (card.voice.fromProject ? '（来自《' + card.voice.fromProject + '》）' : '') : '（还没有音色）');
  const extras = Array.isArray(card.extras) ? card.extras : [];
  if (extras.length) {
    out.push('');
    out.push('## 用户自己加的节点（' + extras.length + '）');
    for (const x of extras) {
      out.push('### ' + String(x.title || '') + '（' + (x.kind === 'image' ? '参考图组' : x.kind === 'audio' ? '音色' : '文字') + '）');
      if (x.kind === 'image') out.push(x.images && x.images.length ? x.images.map((im) => '- ' + im.file).join('\n') : '（还没有图）');
      else if (x.kind === 'audio') out.push(x.voice ? '- ' + x.voice.file : '（还没有音色）');
      else out.push(String(x.text || '').trim() || '（空）');
    }
  }
  out.push('');
  out.push('（只读。改这张卡请让用户在画布上改。）');
  return out.join('\n');
}

/** 哪些项目已经试过懒唤醒了 —— 只试一次，免得每次轮询都重试。 */
const wakeTried = new Set();

/**
 * 这个 agent run 用哪个模型。由 `apply()` 从配置写进来。
 *
 * ⚠️ 为什么怀疑这一层：v33/v35 的现象是 **turn 36 毫秒就结束、会话 0 条消息**。
 *    `agentOptions: {}` —— 没给 provider/model。虽然 profile 里装了
 *    `agent-default-model`（deepseek-official / deepseek-flash），
 *    但那个默认是给"正常路径"建的 agent 用的，插件自己 createAgent 未必吃得到。
 *    所以这里显式给上，跟 profile 里的默认保持一致。
 */
let AGENT_PROVIDER = 'deepseek-official';
let AGENT_MODEL = 'deepseek-flash';

/**
 * 片场 agent 的**全局工具白名单**（2026-10-28 用户定）。
 *
 * 「不要有跨任务的知识库检索/历史会话搜索；但要保留网络能力和文件读写能力，
 *   很多知识需要学习/总结成文件或 skill；但也一定不要有完整的 shell 能力」
 *
 * 规则（2026-10-28 两轮实测后）：
 * · 文件读写 / 上网**由 preset-filmflow 挂进 agent 作用域**。profile 级挂的它们
 *   不进 agent 的可见表（restrict 里"name unknown"），所以改装到 preset 里。
 * · 挂上之后它们**受这张 allow 表管**（实测：不在表里就不进请求头），
 *   所以这里必须和 preset 的插件列表同步点名。
 * · ⚠️ 表里写不存在的名字会让 `tools.restrict` 整体抛错（unknown names fail）。
 */
const AGENT_ALLOWED_TOOLS = [
  // 片场 8 把
  'filmflow_board', 'filmflow_node', 'filmflow_propose', 'filmflow_search',
  'filmflow_sync', 'filmflow_apply', 'filmflow_set_media', 'filmflow_ref', 'filmflow_templates',
  // 用户自建节点（R58，2026-10-30）
  'filmflow_template_save',
  // 文件读写 + 上网：2026-10-28 做成片场自己的三把（DSH 的 read/write/web_* 进不了
  // agent 的可见表 —— preset 子插件在 setup 之后才到；详见 filmflow_read/write/web 的注释）
  'filmflow_read', 'filmflow_write', 'filmflow_web',
  // 提示词写法速查（D18）
  'filmflow_model_guide',
  // 官方读图（2026-11-13 用户：「开官方读图工具」）—— 只开这一个，文件读写仍走片场自己的
  'read_image',
];

/**
 * 造一条**合法的 `UserMessage`**。
 *
 * ★ 2026-10-15 实测纠正：原来我只给 `{ role:'user', content:[{type:'text',text}] }` ——
 *   而 `dsh-llm/lib/types/message.d.ts` 里 `UserMessage extends MessageBase`，必须有：
 *
 *     readonly id: MessageId;              // 稳定身份
 *     readonly content: readonly ContentBlock[];   // 块数组（这个我给对了）
 *     readonly source: MessageSource;      // ★ 我漏了
 *
 *   而 `MessageSourceMap.user = { kind: 'user' }`（同文件 101-104 行）。
 *   官方工厂是 `createUserMessage({ content, source })` —— **id 由它生成**，
 *   但它导不进来（插件目录没有 node_modules，DSH 的包不是祖先目录），
 *   所以这里**手搓一个等价对象**。
 *
 *   缺 id/source 的后果不是报错，而是**驱动把它丢掉** —— turn 立刻结束、
 *   会话里一条消息都没有。**最难查的那种失败：不报错，只是没反应。**
 */
function userMessage(text, source) {
  return {
    id: 'ffm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    role: 'user',
    content: [{ type: 'text', text: String(text) }],
    /*
     * source.kind 决定它在界面上的样子（2026-11-09）：
     *   {kind:"user"}                                → 用户气泡（真人说的话）
     *   {kind:"filmflow",form:"notice",summary}      → 折叠的一行通知，点开才看正文
     * 程序叫醒的词走后者 —— 用户要的是"程序与 agent 的事别打在对话框里"；
     * agent 说的话（assistant 消息）照旧显示。
     * 官方投影规则（dsh-client-ui-chat messageDefinition）：user/message 且 source.kind !== "user"
     * ⇒ 折成 context / turn-trigger 行，不再画成用户气泡。
     */
    source: source && typeof source === 'object' ? source : { kind: 'user' },
  };
}

/** 这个项目已经有 agent 了吗；没有就起一个。 */
/**
 * 手里这条 rec 还算不算数。
 *
 * 自己造的：算（它的生命周期归插件）。
 * **借来的**（`borrowed`，界面那条会话）：每次都要回头问一句 `ctx.agents.get`
 * 还认不认这个对象 —— 用户在界面上把会话关掉之后，我们手里那个就是死对象，
 * 再 `followup` 只会抛，界面上表现为「叫了它没反应」。
 * @param rec - agentRuns 里的一条
 * @returns {boolean} 还能用
 */
function recAlive(rec) {
  if (!rec || !rec.handle || !rec.handle.agent) return false;
  if (!rec.borrowed) return true;
  try {
    const A = AGENTS;
    if (!A || typeof A.get !== 'function') return false;
    return A.get(rec.sessionId) === rec.handle.agent;
  } catch {
    return false;
  }
}

async function ensureAgent(ctx, projectRoot, cwd, log) {
  const key = String(projectRoot).toLowerCase();
  const cur = agentRuns.get(key);
  if (recAlive(cur)) return cur;
  if (cur) agentRuns.delete(key); // 借来的那条已经没了 ⇒ 当没有，重新接
  /*
   * ★ **单飞**：并发调用排队等同一个结果，不各跑一遍（见 agentPending 那段注释）。
   * 原来并发 N 路就建 N 条新会话，最后一条覆盖 session.json —— 这就是用户丢历史的根因。
   */
  const inflight = agentPending.get(key);
  if (inflight) {
    log('⇒ 并发叫醒命中：等同一路启动（不再各自建会话）');
    return inflight;
  }
  const p = (async () => {
    try { return await ensureAgentOnce(ctx, projectRoot, cwd, log); }
    finally { agentPending.delete(key); }
  })();
  agentPending.set(key, p);
  return p;
}
/** 这个项目已经有 agent 了吗；没有就起一个。 */
async function ensureAgentOnce(ctx, projectRoot, cwd, log) {
  const key = String(projectRoot).toLowerCase();
  const cur = agentRuns.get(key);
  if (recAlive(cur)) return cur;
  if (cur) agentRuns.delete(key);

  const reg = AGENTS; // ★ 用 apply() 里同步取好的那份，不在异步回调里现取
  if (!reg || typeof reg.requireFactory !== 'function') {
    log('ctx.agents 不可用，起不了 agent');
    return null;
  }
  const fac = reg.requireFactory().target; // ★ 必须 .target
  if (!fac || typeof fac.createAgent !== 'function') {
    log('factory.target.createAgent 不是函数');
    return null;
  }

  /*
   * ★ 2026-10-15 实测修正：**必须传 `agentPreset`。**
   *
   * 症状：不传预设时 createAgent 成功、followup 也"成功"（用 blocks 形式），
   *       但 **6 毫秒后 whenIdle 就返回了，agentMsgs = 0** —— 那次 turn 什么都没干。
   * 原因：预设（`C:\Users\PC\.dsh\.agent-presets\liangshen\`）才是**模型 + 人格 + 工具**
   *       的来源。没有它，那个 agent 是个空壳。
   *
   * 代价：预设带进来一堆危险工具（tool-bash / tool-pwsh / tool-fs / str-replace-editor…），
   *       **"天生干净的工具集"就没了** —— 所以 `setup` 里必须真的 restrict 掉它们，
   *       否则那个 Agent 可以直接 `echo > 文件`，绕过"只能提案"的硬闸门。
   */
  /*
   * ★★ **默认不传 agentPreset** —— 2026-10-16 实测确认可行。
   *
   * 为什么：预设（`liangshen`）会把**一整套 scoped 工具**（bash / pwsh / read / ls /
   * glob / grep / write / edit / str_replace）请进那个 agent 手里，而
   * `restrict` **只管全局工具**（"scoped registrations remain visible"），
   * **挡不住它们** ✗ —— 那意味着那个 agent 能读能改**任何项目的文件**，
   * 我做的提案闸门 / 白名单 / 备份在它面前全是纸糊的。
   *
   * 实测（headless + 探针，2026-10-16 08:31）：
   *     不传预设 → createAgent 成功 → followup 成功
   *     [+4s] 角色={"system":1,"user":4,"assistant":1}
   *     ★★★ 拿到回复了：收到了　总耗时 6 秒
   * **而且 `system:1` 还在** —— 系统提示词来自 `AGENTS.md`（dsh-agent-instructions），
   * **不依赖预设** ✓
   *
   * 代价：丢掉「梁神模式」的附加件（tool-bootstrap / instruction-hint /
   * custom-bash / skill-search）。对一个专给片场干活的 agent 来说，
   * **四把工具 + AGENTS.md 才是对的**。
   *
   * 配置里显式写 `agentPreset` 就能恢复旧行为。
   */
  /*
   * ★★★ **这里必须是模块级变量，不能写 `config`。**
   *
   *   2026-10-16 我又犯了一次：把 `AGENT_PRESET` 改成 `String(config?.agentPreset || '')`
   *   —— 而 `ensureAgent` 是**模块级函数**，`config` 只存在于 `apply(ctx, config)` 的
   *   作用域里 ⇒ `ReferenceError: config is not defined`，
   *   **每次叫醒都崩，Agent 从来没被创建过**。
   *
   *   而 `node --check` **查不出这种错**（语法合法，运行时才知道标识符不存在），
   *   界面上只表现为"没反应"。**v33 就是栽在这上面，v47 又栽了一次。**
   *
   *   配置由 `apply()` 读进 `AGENT_PRESET`（模块级），这里只读它。
   */
  const preset = AGENT_PRESET;

  /*
   * ★★ **稳定的 sessionId** —— 用户 2026-10-16 问「为什么我重新打开，以前的会话就没有了？」
   *
   * 原来这里是 `'filmflow-' + Date.now().toString(36)` —— **时间戳，每次重启都不一样**。
   * 所以每次重启 = 换一个新的会话，以前的对话就不在当前会话里了。
   * （它的会话其实**是持久化的** —— 只是我从来没去接回来。）
   *
   * 现在：**由项目根算一个稳定 id**，重启后还是同一个 —— 然后优先 `resume` 接回来。
   * 必须纯 ASCII：sessionId 会进 HTTP header，中文会让 fetch 抛 ByteString。
   */
  /*
   * ══ ★★★ 会话 id：**跟 DSH 原版一样，存下来，不要算出来** ══
   *
   * 用户 2026-10-16 定的原则：「**按照 dsh 原版为蓝本做减法**（一些地方添加东西）
   * 不容易出问题。」—— 我自造的两样东西正是问题来源：
   *
   *   ✗ **自造 ①：`sha1(项目路径)` 当 id**（v40 起）
   *      · 实测证明我**根本算不出插件自己用的值**：
   *        我按 `sha1(lower(路径))` 算 `E:\deepseek…\新片` 得 `e058ce85a0ad5e44`，
   *        而 trace 里插件实际用的是 `9ebda212ae73c70d` —— 对不上 ✗
   *      · 更糟：**路径一变 id 就变**。2026-10-16 我把片子搬到 `E:\filmflow\`
   *        —— 顺手把每部片的历史又切断了一次（我搬之前没检查，是疏漏）。
   *
   *   ✗ **自造 ②：resume 失败就建 `-<时间戳>` 新会话**
   *      · 实测后果（`session_projcache\sessions` 实况）：
   *            新片     → 1 个 base + **8 个孤儿**
   *            赛博故事 → 1 个 base + **6 个孤儿**
   *        而 `resume` **永远只找 base id** ⇒ 那些孤儿**永远读不回来** ✗✗✗
   *      · 我那个"保护历史"的 fallback，实际在**制造碎片**。
   *
   * ── 改法（原版的形状 + 一处添加）──
   *
   *   · id 形状用**原版那种** `session-<uuid>`（实测原版就是 `session-682adc1d-…`）
   *   · **把它存进项目目录** `.film/session.json` —— 这就是那处"添加"：
   *       DSH 原版靠会话列表让用户挑，「继续哪个」是**存下来的**，不是算出来的 ✓
   *   · ⇒ 好处：**路径变了不影响**（id 在项目里，跟着项目走）；搬家时
   *     `robocopy` 会把 `.film/session.json` 一起带过去 ⇒ **历史不断** ✓
   *   · resume 失败**不再偷偷建新的** —— 只有项目从没开过（没有 session.json）才新建 ✓
   *
   * ⚠️ 副作用：已在跑的片子的老会话（`filmflow-…`）**接不上了** ——
   *    因为 id 换形状了。但那些本来也大多读不回来（见 ②）。
   *    **这是最后一次换 id 形状**，之后它就跟着项目走了。
   */
  const sessFile = join(projectRoot, '.film', 'session.json');
  let stableId = '';
  try {
    if (existsSync(sessFile)) {
      const j = JSON.parse(readFileSync(sessFile, 'utf8'));
      stableId = String((j && j.sessionId) || '');
    }
  } catch (e) {
    log('读 .film/session.json 失败（当没有处理）: ' + String((e && e.message) || e).slice(0, 120));
  }
  /** 这个项目是不是第一次开（从没有过会话 id）。 */
  const firstRun = !stableId;
  if (firstRun) stableId = 'session-' + randomUUID();

  const sharedOpts = {
    // cwd 用片场那个独立目录（它自己的 AGENTS.md），不用工作区根。
    // 2026-10-28 起**默认带 preset-filmflow**：文件读写 / 上网 / 时间上下文都挂在它
    // 的 plugins 里，不传 preset 时这些工具根本不会进 agent 的作用域（实测 restric 报 unknown）。
    meta: (() => {
      const c = AGENT_CWD || cwd;
      return { cwd: c, ...(preset ? { agentPreset: preset } : {}) };
    })(),
    agentOptions: { provider: AGENT_PROVIDER, model: AGENT_MODEL },
    /*
     * 危险工具的名单。跟预设里那些对不上时 `restrict` 会抛，
     * 而**那个错误信息里就带着真实工具表** —— 所以下面把错误原文记进 trace，
     * 一看就知道该 deny 什么。
     */
    setup(agentCtx) {
      /*
       * ══ ★★★ 把四把工具**绑死到这个项目** ══
       *
       * 用户 2026-10-16 报的串台：agent 调 `filmflow_board` 不带参数
       * → 拿到【全部项目】的报告 → 它就聊别的片 ✗
       *
       * 做法：用同名注册一份 **scoped 副本**，`project` **写死**、忽略调用方传的值。
       * 工具文档原话："**Scoped tools shadow**" —— scoped 会遮盖同名的全局工具 ✓
       * 所以它实际上只能碰到自己那部片。
       *
       * 顺带：scoped 副本还有个好处 —— **它连"别的项目叫什么"都看不到**，
       * 因为 `pickProjects` 永远只拿到一个项目。
       */
      for (const def of AGENT_TOOLS) {
        /*
         * ★ 2026-11-03：**filmflow_write 也要绑定**（以前这里 continue 掉了它）。
         *
         * 它当初被跳过，是因为那时它还是个停用的直写口，绑上去等于把那个口子重新露出来。
         * 现在它是正经的文件工具（只写非节点文件；`.film/` 由 fsWithin 挡、节点产物由
         * isNodeArtifact 挡、参考资料由 isReferenceFile 挡），但**没被绑定** ⇒ 模型调它时
         * 拿不到 project ⇒ 永远报“这个工具必须绑在某部片上”，等于给了一把用不了的扳手
         * （2026-11-03 实测：agent 想写 资料/ 直接被这句挡住）。
         * ⇒ 和其他工具一样绑死到本项目。
         */
        try {
          agentCtx.tools.register({
            ...def,
            description:
              def.description +
              '　⚠️ **这个工具已经绑死在《' +
              String(projectRoot).split(/[\\/]/).pop() +
              '》这一部片上** —— 传 project 参数会被忽略，你只能看/改这一部。',
            // 薄壳：把 project 强行钉死，其余原样转发
            /*
             * ★ 串项目闸门（2026-11-11 事故）：切到别的片子之后，**原来那部片的回合不许再落盘**。
             *
             * 现场：切到 空白4 后 14 秒，一个带着《第十一个人》上下文的回合把剧本/分镜表
             * 写进了 空白4；测试5 的文件一个字节没动。⇒ 上下文跟着会话走，落盘却可能落到
             * 切换后的项目上。这里只放行「agent 自己的项目 == 当前画布」的调用，其余直接拒绝，
             * 让它重新 board 一轮再动手 —— 宁可让它报错，也不能默默写错片子。
             */
            execute: (args, exec) => {
              /* 读模块级镜像（CURRENT 声明在 apply() 里，这个包装器看不见它，见 CURRENT_MIRROR 注释） */
              const cur = String(CURRENT_MIRROR || '').toLowerCase();
              /* 人物卡会话里：项目工具一律作废（2026-11-30）—— 别把卡上的活写到某部片里 */
              if (cur.startsWith('card:')) {
                throw new Error(
                  '现在打开的是**人物卡**《' + cur.slice(5) + '》，不是某部片。'
                  + '片场的项目工具（board / node / apply / edit …）在人物卡里不适用 —— 这次调用作废。'
                  + '人物卡的内容请在画布上直接改（点节点写正文、按 ＋ 加参考图 / 音色）。',
                );
              }
              const own = String(projectRoot || '').toLowerCase();
              if (cur && own && cur !== own) {
                throw new Error(
                  '画布已经切到别的片子了（当前是《' + String(CURRENT_MIRROR).split(/[\\/]/).pop()
                  + '》，你这把工具绑在《' + String(projectRoot).split(/[\\/]/).pop()
                  + '》）—— 这次调用作废。先 filmflow_board 重新看一眼，确认在做哪一部再动手。',
                );
              }
              return def.execute({ ...(args || {}), project: projectRoot }, exec);
            },
          });
        } catch (e) {
          log('绑项目工具 ' + (def && def.name) + ' 失败: ' + String((e && e.message) || e).slice(0, 120));
        }
      }
      log('★ 已把 ' + AGENT_TOOLS.length + ' 把工具绑死到 ' + projectRoot);

      try {
        if (agentCtx.tools && typeof agentCtx.tools.restrict === 'function') {
          /*
           * ★★★ 2026-10-28 改：**放上网 + 文件读写，挡掉 shell 与跨会话能力**
           *
           * 用户原话：「不要有跨任务的知识库检索/历史会话搜索等；但是要保留网络能力和
           * 文件读写能力，毕竟 deepseek 不是影视专用大模型，很多知识需要学习/总结成
           * 文件或 skill」「但也一定不要有完整的 shell 能力等命令能力，要不然容易给自己搞坏」。
           *
           * `allow` 是"只保留" ⇒ 名单即白名单：
           *   · 留：片场 8 把（preset 另挂 read/write/edit/read_image/glob/grep
           *         与 web_search/web_fetch —— 它们是 scoped 注册，allow 挡不住也不用挡）
           *   · 挡：bash / pwsh（命令行）、str_replace_editor（编辑口也一并从简）
           *          skill（跨会话技能库）、kb_* / session_search（跨任务记忆）
           *          subagent / workflow / jobs / schedule / goal / plan / todo …
           *
           * 写文件由沙箱兜底：`sandbox-policy` 的 workspace-write 只允许写会话 cwd
           * （= 片库根 `roots[0]`，例如 E:\filmflow）之下 —— 出不了片库，但片库内
           * 仍是"所有片子都能写"，所以要靠宪法规则再收一层（只写自己这部片、不碰 `.film/`）。
           * 读不限（DSH 的 fs 读不设围栏）。shell 不给，所以没有"整台机器随便动"的能力。
           */
          /*
           * 名单里只要有一个**不存在**的名字，restrict 整体抛错（unknown names fail），
           * 于是一把都限制不住。所以失败时退回 8 把，并**明确记下来**。
           */
          /*
           * ★ 2026-10-28 实测定论：**preset 模式下不要 restrict。**
           *
           * preset 的子插件（tool-fs/tool-web）是在 setup **之后**才挂上来的，
           * 而 restrict 在 setup 里执行时它们还是"未知名字" ⇒ 整个 allow 抛错，
           * 退回"只留 8 把"⇒ 后到的 fs/web 正好被这份限制挡在门外
           * （实测：模型只收到 8 把，日志里 unknown tools read/write/…）。
           *
           * 现在工具集**由 preset 的插件列表决定**：preset 只挂
           * tool-fs / tool-fs-search / tool-web（+ time-context），
           * 加上插件自己注册的 8 把 —— 没有 bash / pwsh / skill / kb / session，
           * 不需要（也不该）再用 restrict 去筛。
           * 只有没配 preset 的旧模式才走 restrict。
           */
          if (preset) {
            log('★ preset 模式：工具集由 preset 决定（8 片场 + 文件 6 + 上网 2），跳过 restrict');
          } else {
            try {
              agentCtx.tools.restrict({ allow: AGENT_ALLOWED_TOOLS });
              log('★ 已 restrict：全局工具只剩片场 ' + AGENT_ALLOWED_TOOLS.length + ' 把');
            } catch (e) {
              log('✗ restrict 失败（名单里有不存在的名字？）: '
                + String((e && e.message) || e).slice(0, 300));
              agentCtx.tools.restrict({
                allow: ['filmflow_board', 'filmflow_node', 'filmflow_propose', 'filmflow_sync',
                  'filmflow_search', 'filmflow_apply', 'filmflow_set_media', 'filmflow_templates',
                  'filmflow_read', 'filmflow_write', 'filmflow_web',
                  'filmflow_model_guide', 'filmflow_ref', 'read_image'],
              });
              log('★ 已 restrict：只剩片场 12 把（同名单，只保证不抛）');
            }
          }

          /*
           * ★★ **把"它实际剩下什么工具"打出来** —— 这是"限制死了吗"的唯一硬证据。
           *
           * 不再靠"我以为限制过了"（那个错我今天犯过：名单里混进不存在的名字，
           * 整份 restrict 静默失效，而我只 log 了一行就继续跑）。
           */
          try {
            const t = agentCtx.tools;
            let names = null;
            for (const fn of ['schemas', 'sdkSchemas', 'wireSchemas']) {
              if (typeof t[fn] !== 'function') continue;
              try {
                const r = t[fn]();
                const arr = Array.isArray(r) ? r : r && Array.isArray(r.tools) ? r.tools : null;
                if (arr) {
                  names = arr.map((x) => (x && (x.name || (x.function && x.function.name))) || '?');
                  break;
                }
              } catch {
                /* 换下一个 */
              }
            }
            if (names) log('  它实际拿到的工具（' + names.length + ' 个）: ' + names.join(', '));
            else log('  （拿不到工具清单 —— schemas/view 的形状跟我猜的不一样）');
          } catch (e) {
            log('  读工具清单抛: ' + String((e && e.message) || e).slice(0, 120));
          }
        }
      } catch (e) {
        // ★ 这个错误里带着**真实工具表** —— 一抛就说明名单里有不存在的名字
        log('✗✗ restrict 失败（名单里有不存在的名字？）: ' + String((e && e.message) || e).slice(0, 900));
      }

      /*
       * ★ 工具表探针（2026-11-13，验证 read_image 有没有真挂上）
       *
       * setup 这一刻 preset 的子插件**还没挂上来**（tool-fs 是 setup 之后才到），
       * 所以上面那次 dump 看到的是"半个表"，不能当证据。这里 5 秒后再打一次 ——
       * 那时 preset 的子插件已就位，这张表 = 模型真正会收到的工具表。
       * 只读 `schemas()`，不 restrict、不改任何东西。
       */
      setTimeout(() => {
        try {
          const t = agentCtx && agentCtx.tools;
          let names = null;
          for (const fn of ['schemas', 'sdkSchemas', 'wireSchemas']) {
            if (!t || typeof t[fn] !== 'function') continue;
            try {
              const r = t[fn]();
              const arr = Array.isArray(r) ? r : (r && Array.isArray(r.tools) ? r.tools : null);
              if (arr) {
                names = arr.map((x) => (x && (x.name || (x.function && x.function.name))) || '?');
                break;
              }
            } catch { /* 换下一个 */ }
          }
          log('★[+5s 工具表] ' + (names ? names.length + ' 个（只含片场自己注册的；preset 挂的工具不在 schemas() 里）: ' + names.join(', ') : '拿不到'));
        } catch (e) {
          log('★[+5s 工具表] 抛: ' + String((e && e.message) || e).slice(0, 200));
        }
      }, 5000);

      /*
       * ══ ★★★ 把「片场宪法」注册成这个 agent 的**完整**系统提示词 ══
       *
       * 用户 2026-10-19 让我分析《测试》那个 agent：「它对自己的职责 / 整个工具的用途 /
       * 设计理念都并不太了解」。根因是：
       *
       * **它收到的是 DSH 默认的 coding-agent 系统提示词。** 实测（解会话事件日志）：
       *   · 系统提示词 3392 字符，开头是 `You are a coding agent powered by the deepseek-flash model.`
       *   · 里面写着「全局记忆使用规则 / kb_search / session_search」—— **它没有那些工具**
       *     （它自己的 reasoning：I don't have kb_search tool in my function list!）
       *   · 关于片子、节点、两条硬规矩：「片场」0 次、"AGENTS.md" 0 次、「两条硬规矩」0 次
       *   · `E:\filmflow\AGENTS.md` **从头到尾一次都没注入过**
       *     （注入标记 `Instructions from` × 0；而对照的主会话里是 × 1）
       *
       * 为什么 AGENTS.md 没进来：它靠 `dsh-agent-instructions` 在**会话首次请求**注入一次，
       * 而当时用的 preset 明确写了 `suppressedContextSources: [agent-instructions, skill-catalog]`
       * ⇒ 从第一步起就被抑制，且**永不补发**。
       *
       * 为什么不用 agent preset：**web profile 里没有 agent preset 注册表** ——
       * 它的 `cordis.patch.yml` 搜 `dsh-agent-preset` 零匹配，`meta.agentPreset` 没人接。
       * （`liangshen` 只存在于 dsh-tui 那个 profile 的 node_modules 里。）
       *
       * 所以走设计文档早就写过的正路：**`setup(agentCtx)` 里注册 prompt section**。
       * 做法照抄 `@deepseek-ai/dsh-persona` 的源码。
       *
       * **实测（2026-10-19 独立探针）：系统提示词 2729 → 130 字符，
       * `coding agent` 消失、我们的内容在位。**
       *
       * 宪法正文在 `CONSTITUTION.md`（运行时读，**唯一真源**）—— 改文件 + 重启即可，不动代码。
       */
      try {
        const sp = agentCtx.systemPrompt;
        if (!sp || typeof sp.section !== 'function') {
          log('✗ agentCtx.systemPrompt.section 不可用 —— 宪法没注入，那个 agent 会退回默认提示词');
        } else {
          let text = '';
          let src = '';
          try {
            const file = join(dirname(fileURLToPath(import.meta.url)), 'CONSTITUTION.md');
            text = readFileSync(file, 'utf8');
            src = file;
          } catch (e) {
            log('✗ 读 CONSTITUTION.md 失败: ' + String((e && e.message) || e).slice(0, 160));
          }
          if (text.trim()) {
            const order =
              typeof sp.getSectionOrder === 'function' ? sp.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') : 0;
            sp.section({
              name: 'deployment:persona-prefix',
              order,
              text,
              complete: true, // ★ 成为唯一段落 ⇒ 抑制 DSH 默认那套身份 / 工具指南 / 记忆规则
            });
            if (typeof sp.suppressRuntimeContext === 'function') sp.suppressRuntimeContext();
            log('★★ 片场宪法已注入（' + text.length + ' 字符，来自 ' + src + '）');
          }
          /*
           * 「当前在看什么」动态上下文（2026-11-30）。
           *
           * 用户现场：站在角色卡《林》的画布上问"加个节点"，agent 却在项目「图片1」里
           * 提结构提案 —— 它根本不知道这一屏是角色卡。
           *
           * `context({ text: fn })` 每次装配都会重新求值 ⇒ 进片/进卡都能对上；
           * `required: true` 保证它不会被上面那句 suppressRuntimeContext 顺带压掉。
           */
          if (typeof sp.context === 'function') {
            sp.context({
              name: 'filmflow:view',
              order: 20,
              required: true,
              text: () => {
                try { return viewContextText(); } catch (e) { return ''; }
              },
            });
            log('★★ 「当前在看」动态上下文已注册');
          } else {
            log('✗ systemPrompt.context 不可用 —— agent 不知道自己在项目还是角色卡');
          }
        }
      } catch (e) {
        log('✗✗ 注入片场宪法抛: ' + String((e && e.message) || e).slice(0, 400));
      }
    },
  };

  /*
   * ★★ **优先 resume** —— 把这个项目**以前那个会话接回来**。
   *
   * 用户 2026-10-16：「为什么我重新打开，以前的会话就没有了？」
   * 因为原来每次都用新的时间戳 sessionId。现在 sessionId 稳定了，
   * 重启之后 `resume` 就能把持久化的那个会话重新打开 —— 对话、上下文都还在。
   *
   * `dsh-agent/lib/types/index.d.ts:184` 的原文：
   *   `resume(ownerCtx, options): Promise<AgentHandle>`
   *   "Resume an agent on a persisted session. … opens the persisted session for write,
   *    reads and repairs the log, publishes it …"
   *   并且 **"must be called after `ctx.sessionPersistence` exists"** ——
   *   所以 `inject` 里加了 `sessionPersistence`。
   *
   * resume 失败（第一次跑、会话不存在、持久化层没装）就退回 createAgent ✓
   */
  let handle = null;
  let how = '';
  let resumeErr = '';   // 最后一次 resume 的原始报错，用来区分「占着」和「读不回来」
  if (!firstRun && typeof fac.resume === 'function') {
    /*
     * 「already owned by an active write handle」是**暂时性**的（上一轮还没释放/界面刚读过），
     * 直接改绑会把这个项目的历史丢在新会话外面（用户 2026-11-03：「会话历史没加载出来」）。
     * ⇒ 先重试几次（1s × 4），实在不行才换新 id。
     */
    for (let attempt = 1; attempt <= 10 && !handle; attempt++) {
      try {
        handle = await fac.resume(ctx, { resumeSessionId: stableId, ...sharedOpts });
        how = 'resume（接回了老会话）';
      } catch (e) {
        const msg = String((e && e.message) || e);
  	resumeErr = msg;
        const transient = /already owned|active write handle/i.test(msg);
        log('resume 没成（第 ' + attempt + ' 次）：' + msg.slice(0, 220));
        if (/unknown to this harness|not marked ignorable/i.test(msg)) {
          log('⇒ 这份会话被别的事件类型挡住了（见 side-answer 那条）。**保留原文件，不覆盖。**');
        }
        if (transient && attempt < 4) await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }
  if (!handle) {
    /*
     * ★ already owned by an active write handle = **暂时被占**，不等于「读不回来」（2026-11-03）。
     *
     * 那是并发叫醒时的正常竞争：先拿到写句柄的那一路成功，其余几路都报这个。
     * 从前这里失败即 createAgent ⇒ already exists ⇒ **换新 sessionId** ⇒ 用户眼前的历史换人。
     * 现在：占着就**这次不叫醒**（上面已重试 10 次 ≈ 7 秒），绝不新建 id。
     * 真正的「读不回来」（文件坏 / 事件类型不认）不走这个分支，仍按老路换 id（并记 session-history）。
     */
    if (/already owned|active write handle/i.test(resumeErr)) {
      /*
       * ★★★ 2026-11-03：**被占着就借它，别放弃** —— 这是「停止键按了没反应」的根因所在。
       *
       * 现场：
       *   界面（右侧对话）打开这部片的会话之后，**写句柄在界面那个 agent 手里**。
       *   插件每次 resume 都撞 `already owned by an active write handle`
       *   ⇒ 原来的写法是「这次不叫醒」⇒ `/filmflow/say` 返回 ok 但**什么都没发生**；
       *   用户在画布上触发的活根本没人干，右侧那条会话里也什么都没有。
       *
       * 为什么不能自己再起一个：
       *   一条会话只能有一个写句柄。插件另起 = 把用户的历史丢到另一条会话外面（2026-10-16 的老 bug）。
       *
       * 唯一正确的做法：**`ctx.agents.get(id)` 拿到界面那个活 agent，直接对它说话。**
       *   · 同一个对象 ⇒ 界面显示的流、画布的 busy、停止键的 `cancel` 全指向它 ✓
       *   · 停止键（DSH 的蓝圈）= `agent.cancel({kind:'user'})` ⇒ 按下去真的会停 ✓
       *   · 代价：它的 system prompt 是界面那套（没有片场宪法）——
       *     所以借来的 agent，唤醒文案里要自己带上规矩（见 wakeAgent 的 borrowed 分支）。
       */
      let live;
      try {
        live = AGENTS && typeof AGENTS.get === 'function' ? AGENTS.get(stableId) : undefined;
      } catch (e) {
        log('查活 agent 抛了：' + String((e && e.message) || e).slice(0, 160));
      }
      if (live) {
        const rec = {
          handle: { agent: live },
          busy: false,
          busyAt: 0,
          startedAt: Date.now(),
          sessionId: stableId,
          borrowed: true, // ★ 借来的：不许 dispose、不许当自己造的
        };
        agentRuns.set(key, rec);
        log('⇒ 会话被界面占着 —— **借用界面那个活 agent** ' + stableId);
        log('  （同一个对象：画布叫得醒它，DSH 的停止键也停得下它）');
        return rec;
      }
      log('⇒ 会话仍被占用，而且找不到那个活 agent（不是读不回来）—— 这次不叫醒，保留原会话 ' + stableId + '，不新建 id');
      return null;
    }
    /*
     * ★ **撞到"已存在"就换 id，并把 session.json 改指过去。**
     *
     * 用户 2026-10-16：「为什么又没有回复？」—— trace 原文：
     *     resume 没成：contains "side-answer/interjection"（会话读不回来）
     *     ✗ 叫醒 agent 失败: SessionAlreadyExistsError: session "session-…" already exists
     *
     * 这是**我自己造的死锁**：v52 把 fallback 改成"resume 失败也用同一个 id"，
     * 于是会话文件在、但读不回来时 —— resume 失败 ✗，create 也失败 ✗
     * ⇒ 那个项目**永远起不了 agent** ⇒ 不回复 ✓
     *
     * 修：create 撞"已存在"⇒ 换一个新 id 再 create，**并把 .film/session.json
     * 改指新 id** ✓ —— 于是"一个项目只有一个当前会话 id"这条仍然成立 ✓，
     * 而读不回来的老文件**原地留着**（哪天能读了还能捞）✓
     */
    const mk = (id) =>
      fac.createAgent(ctx, { sessionId: id, ...sharedOpts });
    try {
      handle = await mk(stableId);
      how = firstRun ? 'createAgent（这个项目第一次开）' : 'createAgent（原 id 重建）';
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (/already exists/i.test(msg)) {
        const previousId = stableId;
        stableId = 'session-' + randomUUID();
        handle = await mk(stableId);
        how = 'createAgent（原 id 读不回来 ⇒ 换新 id ' + stableId + '）';
        log('⇒ 用新 id 起了 agent，并把 .film/session.json 改指它');
        /* 把被换掉的会话 id 记下来 —— 老历史留在那个会话里，别让它变成孤魂 */
        try {
          const histFile = join(projectRoot, '.film', 'session-history.json');
          let hist = [];
          try { hist = JSON.parse(readFileSync(histFile, 'utf8')); } catch { hist = []; }
          if (!Array.isArray(hist)) hist = [];
          hist.push({ sessionId: previousId, at: new Date().toISOString(), reason: 'resume 失败（被占用）' });
          writeFileSync(histFile, JSON.stringify(hist.slice(-20), null, 2));
        } catch (e) { log('写 session-history.json 失败: ' + String((e && e.message) || e).slice(0, 120)); }
      } else {
        throw e;
      }
    }
    // ★ 把 id 存进项目目录 —— 之后它跟着项目走，路径变了也不断
    try {
      mkdirSync(join(projectRoot, '.film'), { recursive: true });
      writeFileSync(sessFile, JSON.stringify({ sessionId: stableId, at: new Date().toISOString() }, null, 2));
      log('★ 会话 id 已存进 .film/session.json（以后跟着项目走，搬家/改名都不会断）');
    } catch (e) {
      log('写 .film/session.json 失败: ' + String((e && e.message) || e).slice(0, 140));
    }
  }
  log('会话 id = ' + stableId + '　方式 = ' + how + '　（重启后还是同一个 id）');

  const rec = { handle, busy: false, startedAt: new Date().toISOString(), sessionId: stableId };
  agentRuns.set(key, rec);
  log(
    '已为项目起了一个 agent：' +
      projectRoot +
      '　agent=' +
      typeof handle.agent +
      '　followup=' +
      typeof (handle.agent && handle.agent.followup),
  );
  return rec;
}

/**
 * 给某个项目的 agent 送一条消息（叫醒它）。
 * **fire-and-forget** —— 不 await，不阻塞用户的保存动作。
 */
function wakeAgent(ctx, projectRoot, cwd, text, log, opts) {
  // silent：懒唤醒（只是接回会话，不是叫它干活）—— 不记进 feed，免得污染对话记录
  if (!opts || !opts.silent) pushFeed(projectRoot, 'plugin', text);
  const run = (async () => {
    try {
      const rec = await ensureAgent(ctx, projectRoot, cwd, log);
      if (!rec) return null;
      const a = rec.handle.agent;

      /*
       * `followup(message: UserMessage)` —— UserMessage 的确切形状我没验过，
       * 所以两种都试。哪个成，trace 里就记哪个。
       */
      /*
       * `followup(message: UserMessage)` —— 查 `dsh-llm/lib/types/message.d.ts`：
       *   `UserMessage extends MessageBase { role:'user' }`
       *   `MessageBase { id, content: readonly ContentBlock[], source }`
       *   `MessageSourceMap.user = { kind: 'user' }`
       * ⇒ 完整的那种排第一（缺 id/source 会被静默丢掉，就是这个 bug）。
       */
      /*
       * ★ 借来的 agent（界面那条会话）的 system prompt 里**没有片场宪法**，
       *   所以规矩得写在话里 —— 否则它会直接拿文件工具改片子，绕过提案闸门。
       */
      const body = rec.borrowed
        ? '【片场规矩（这个会话的系统提示词里没有宪法，这里补一遍）】\n' +
          '· 只能读、只能提案：要改内容一律走 filmflow_propose，等用户在画布上确认；不许直接改文件。\n' +
          '· 动手前先 filmflow_board 看全貌；没内容要改就直接 filmflow_sync。\n\n' +
          text
        : text;
      /*
       * ★ 界面表现（2026-11-09 用户：「程序与 Agent 之间的事情后台解决就行了」）：
       *   opts.asUser = true（用户在画布输入框里自己说的话）→ 用户气泡
       *   其它（画布改动、参考资料增删、提案被确认…）→ 插件通知：界面上是折叠的一行，
       *   点开才看到全文；agent 拿到的内容一模一样。
       */
      const quiet = String(text || "").split("\n").map((x) => String(x).trim()).find(Boolean) || "";
      const summary = quiet.replace(/^【[^】]*】/, "").trim().slice(0, 80) || "画布事件";
      const src = opts && opts.asUser
        ? { kind: "user" }
        : { kind: "filmflow", form: "notice", summary: summary };
      const tries = [
      	['完整 UserMessage（id + role + content 块 + source）', () => a.followup(userMessage(body, src))],
      	['只有 role+content', () => a.followup({ role: 'user', content: [{ type: 'text', text: body }], source: src })],
      	['纯字符串', () => a.followup(body)],
      ];
      let ok = '';
      let lastErr = '';
      for (const [name, fn] of tries) {
        try {
          fn();
          ok = name;
          break;
        } catch (e) {
          lastErr = name + ': ' + String((e && e.message) || e);
        }
      }
      if (ok) log('已叫醒 agent（followup 用 ' + ok + ' 形式）');
      else log('✗ 三种 followup 形式都失败：' + lastErr);

      rec.busy = true;
      /*
       * ⚠️ 原来这里只信 `whenIdle()`。实测：不传 agentPreset 时它 **6 毫秒就返回**，
       *    看起来"干完了"，其实那次 turn 什么都没干 —— **光看 whenIdle 会骗人**。
       *    所以加一个 12 秒后的复核：看 status、看会话里到底有没有消息。
       */
      /*
       * ★ busyWatch：whenIdle 会说谎（实测 8 秒就返回、turn 还在跑），
       * 所以 busy 改由「输出有没有在长」决定：连续 3 拍（≈4.5 秒）消息数不变、且 status 不是 running，
       * 才算这一轮结束。界面上「暂停」按钮就靠这个 busy 出现和消失。
       */
      rec.busy = true;
      rec.busyAt = Date.now();
      const msgCount = () => {
      	try { return (a.session && typeof a.session.deriveMessages === 'function' ? a.session.deriveMessages() : []).length; }
      	catch { return -1; }
      };
      let lastN = msgCount();
      let still = 0;
      let startedSeen = /running|busy|working|thinking/i.test(String(a.status || ''));
      const busyWatch = setInterval(() => {
      	let running = false;
      	try { running = /running|busy|working|thinking/i.test(String(a.status || '')); } catch { running = false; }
      	const n = msgCount();
      	if (running || n !== lastN) {
      		startedSeen = true;
      		still = 0;
      		lastN = n;
      		rec.busyAt = Date.now();
      		return;
      	}
      	/*
      	 * ★ 直接看会话事件的尾巴（2026-11-03）：
      	 *   `turn/end` 已经落进会话 ⇒ 这一轮**真的**结束了，别再等 20 拍（≈30 秒）。
      	 *   用户按了停止（或它自己收尾），画布上的「暂停」还亮着半分钟，
      	 *   看起来就是「停止键没用」。`startedSeen` 是防止把上一轮的 turn/end 当成本轮结束。
      	 */
      	let ended = false;
      	if (startedSeen) {
      		try {
      			const evs = typeof a.session?.snapshotEvents === 'function' ? a.session.snapshotEvents() : null;
      			const lastEv = evs && evs.length ? evs[evs.length - 1] : null;
      			ended = String((lastEv && lastEv.type) || '') === 'turn/end';
      		} catch { ended = false; }
      	}
      	if (ended) {
      		clearInterval(busyWatch);
      		rec.busy = false;
      		log('这一轮结束了（会话里落了 turn/end）');
      		return;
      	}
      	still += 1;
      	if (still >= 20) {
      		clearInterval(busyWatch);
      		rec.busy = false;
      		log('这一轮结束了（输出停稳 ' + still + ' 拍）');
      	}
      }, 1500);
      setTimeout(() => {
        try {
          const st = JSON.stringify(a.status || '');
          const msgs = typeof a.session?.deriveMessages === 'function' ? a.session.deriveMessages() : [];
          const nAsst = (msgs || []).filter((m) => m && m.role === 'assistant').length;
          let inboxInfo = '';
          try {
            const ib = a.inbox;
            if (ib) {
              const k = Object.keys(ib).filter((x) => x[0] !== '_');
              const pend = typeof ib.pending === 'function' ? ib.pending() : undefined;
              inboxInfo =
                '　inbox 键=[' +
                k.slice(0, 8).join(',') +
                ']' +
                (pend !== undefined ? ' pending=' + JSON.stringify(pend).slice(0, 120) : '');
            } else {
              inboxInfo = '　inbox=无';
            }
          } catch (e) {
            inboxInfo = '　读 inbox 抛: ' + String((e && e.message) || e).slice(0, 60);
          }
          log(
            '12 秒复核：status=' +
              st +
              '　会话消息 ' +
              (msgs || []).length +
              ' 条（其中 assistant ' +
              nAsst +
              ' 条）' +
              inboxInfo,
          );
          if (!(msgs || []).length) {
            log(
              '⇒ 会话里一条消息都没有 —— 那条 followup 没进会话。' +
                '要么消息形状还不对（缺 id/source？），要么这个 run 根本没驱动起来。',
            );
          }

          /*
           * ★★★ **量出模型实际收到的工具清单** —— 唯一的 ground truth。
           *
           * 为什么不能信 `agentCtx.tools.schemas()`：实测（2026-10-16 08:35）
           * 它返回的清单里 `kb_*` / `wps_*` / `practice_*` 一个不少 ——
           * 但那**可能只是因为 `schemas()` 给的是全局注册表、不是限制之后的视图** ✗
           * 我没法用它判断 `restrict` 到底生没生效。
           *
           * 而 `request/header` 事件里带着**真正发给模型的那些工具** ✓ ——
           * 那才是"它手里有什么"的事实。
           */
          try {
            const evs = typeof a.session?.snapshotEvents === 'function' ? a.session.snapshotEvents() : [];
            const rh = (evs || []).filter((ev) => String(ev && ev.type) === 'request/header').pop();
            if (!rh || !rh.data || !rh.data.header) {
              log('  （没找到 request/header 事件）');
            } else {
              const h = rh.data.header;
              const keys = Object.keys(h);
              log('  request/header 的键 = [' + keys.join(', ') + ']');
              // 找那个"工具数组"：任意一个元素带 name 的数组
              let found = null;
              for (const k of keys) {
                const v = h[k];
                if (Array.isArray(v) && v.length && v[0] && typeof v[0] === 'object' && v[0].name) {
                  found = { key: k, names: v.map((x) => x.name) };
                  break;
                }
              }
              if (found) {
                log('★★★ **模型实际收到的工具**（' + found.names.length + ' 个，字段 ' + found.key + '）: ' + found.names.join(', '));
              } else {
                log('  没在 header 里找到工具数组；各字段类型: ' + keys.map((k) => k + ':' + (Array.isArray(h[k]) ? 'array(' + h[k].length + ')' : typeof h[k])).join(' '));
              }
            }
          } catch (e) {
            log('  读 request/header 抛: ' + String((e && e.message) || e).slice(0, 140));
          }
        } catch (e) {
          log('12 秒复核抛: ' + String((e && e.message) || e));
        }
      }, 12000);
      return rec;
    } catch (e) {
      log('✗ 叫醒 agent 失败: ' + String((e && e.stack) || e));
      return null;
    }
  })();
  return run;
}

/**
 * 插件叫醒 Agent 时说的那段话。
 *
 * 用户的设计：**「插件会先向 Agent 发送一次调用」**。这就是那次调用。
 * 它必须自足 —— 那个 Agent 不知道刚才发生了什么，也不知道规矩（虽然 AGENTS.md
 * 会注入，但这里点明一次更稳）。
 */
/**
 * 参考资料变了 → 叫醒 agent 的文案（2026-11-03）。
 *
 * 用户：「参考资料里实际上多半包括非常多东西，所以我觉得 agent 虽然不应该有更改参考资料的权限，
 * 但是除此之外应该纳入自动化范围。」
 *
 * 也就是说：参考稿是**输入**，下游全部该由 agent 自动跟上；而它自己一个字都不许改参考稿。
 * 所以这条唤醒的重点是「先读、再判断哪些下游要跟着改、直接出提案，别问」。
 */
function composeRefWake(project, files, what) {
  const L = [];
  L.push('【片场插件】参考资料变了（' + String(what || '') + '）。');
  L.push('');
  L.push('项目：' + project.title + '（' + project.root + '）');
  L.push('现在的参考文件（' + files.length + ' 个）：');
  for (const f of files.slice(0, 40)) L.push('  · ' + f);
  if (files.length > 40) L.push('  · …还有 ' + (files.length - 40) + ' 个');
  L.push('');
  L.push('按规矩办：');
  L.push('1. **参考文件是用户的原稿 —— 只读，一个字都不许改**（filmflow_write 会直接拒绝）。');
  L.push('2. 需要原文就 filmflow_read 读（.docx 也能读；文件多就逐个读，别猜）。');
  L.push('3. 读完判断：哪些下游节点该跟着它变（人物名单、场景、道具、设定、剧本、分镜…）。');
  L.push('   缺节点就 propose add，内容对不上就 propose 改正文，名单少人就 propose rename/add。');
  L.push('4. **不要用自然语言问用户「要不要我按参考稿建/改」**：直接出提案卡（一张卡一件事），');
  L.push('   用户在会话框一侧的「待确认提案」里点确认。');
  L.push('5. 拿不准的地方写进提案的 why，别猜着改。');
  return L.join('\n');
}

/**
 * 参考资料增删后叫醒 agent（fire-and-forget；没有 ctx 时安静跳过）。
 * 只在 /filmflow/reference 里用 —— 那里同时有 ctx / root / cwd。
 */
function wakeForRefs(ctx, roots0, root, what, log) {
  try {
    const { decl } = readDecl(join(root, DECL));
    const files = referenceList(root, decl);
    const p0 = buildProject(root);
    wakeAgent(ctx, root, roots0, composeRefWake(p0, files, what), log);
    log('参考资料变了，已叫醒 agent（' + files.length + ' 个文件）');
  } catch (e) {
    log('[参考资料唤醒失败] ' + String((e && e.message) || e));
  }
}

function composeWake(project, changedDesc, staleList, hint, opener) {
  const L = [];
  /*
   * 开头那句必须和事实一致：结构类唤醒（改名 / 强制删除 / 空人名节点）并没有人"改正文"，
   * 沿用旧的开场白会让 agent 去找一个不存在的正文改动（2026-12-07 复查时改的）。
   */
  L.push(opener || '【片场插件】用户在画布上改了一处内容并保存了。');
  L.push('');
  L.push('项目：' + project.title + '（' + project.root + '）');
  L.push('改的是：' + changedDesc);
  if (staleList.length) {
    L.push('');
    L.push('受影响的节点（' + staleList.length + ' 个）：');
    for (const x of staleList) {
      // 带上"为什么过期"（哪个上游改了）—— agent 就不用再猜，直接能判断方向
      const why = x.staleWhy ? '　← ' + x.staleWhy : '';
      L.push('  · ' + (x.no ? x.no + ' ' : '') + x.title + (x.group ? '　[组 ' + x.group + ']' : '') + why);
    }
  } else {
    L.push('没有下游节点受影响。');
  }
  /*
   * 派生视图（2026-11-13 用户：「大纲节点和提示词不应该都是自动的吗？大纲点一下提案就行了」）：
   * 大纲这种 doctrine 写着「剧本改了整份重写」的节点，过期了就该直接 apply，不要提案、不要问。
   */
  {
    const derived = (staleList || []).filter((x) => String((x && x.template) || '') === 'outline' || /大纲/.test(String((x && x.title) || '')));
    if (derived.length) {
      L.push('');
      L.push('【派生视图】' + derived.map((x) => (x.no ? x.no + ' ' : '') + x.title).join('、')
        + '：它只读上游、不参与生成 —— **直接 filmflow_apply 整份重写**，不用提案、不用等确认。');
    }
  }
  L.push('');
  L.push('按规矩办：');
  L.push('1. 先调 filmflow_board 看全貌（它列出过期节点，也写着"因为哪个上游改的"）。');
  L.push('2. 逐个判断：**没有内容要改就直接 filmflow_sync 对齐**（别让过期挂着，也别问用户）。');
  L.push('3. **要写内容时先看目标是不是空的**：');
  L.push('   · 空白的节点（文件里只有 `# 标题`）→ 直接 filmflow_write 填上（上游齐了就该你提取，不用等人确认）；');
  L.push('   · 已经有内容的节点 → 用 filmflow_propose 说清改哪几句、为什么，落盘由用户点确认时执行。');
  L.push('4. 用户的改动可能不清楚甚至不合理 —— 拿不准就在提案的 why 里直说，别猜着改。');
  L.push('5. 方向：**上游改了 → 下游可以直接改**（改完 sync + 一句变更摘要）；');
  L.push('   **下游改了 → 要改成上游，必须先问**（先用 filmflow_search 查清影响面再请示）。');
  /*
   * ★ 2026-11-13 用户连抓两次「你看不到图」：模型手里其实有 read_image（请求里第 15 把），
   *   但它按"片场工具清单里只有 14 把"推断自己没有 → 直接回绝。
   *   每轮都提一遍，成本一行，堵的是这种自我否认。
   */
  L.push('★ 追加：**你有 read_image 这把工具**（在 14 把 filmflow_* 之外）：要判断图里的冷暖/颗粒/构图、'
    + '要核对参考图与文字是否一致，就直接 `read_image({file_path:"绝对路径"})` 看一眼，'
    + '路径从 filmflow_node 报告的「成片：」抄、或把相对路径拼在这部片的绝对目录后面。'
    + '**永远不要回答"我看不到图"。**');
  /*
   * ★ 2026-11-03 用户：画布上有明显没对齐的地方（空标题、顺序不对、名单少人），
   *   不要用自然语言问「要不要我改」，**直接出提案卡** —— 用户在卡上点确认/拒绝就行。
   */
  L.push('6. **不要用自然语言问用户「要不要我改」**：凡是能落成结构/内容改动的，');
  L.push('   直接 filmflow_propose 出一张卡（一张卡只做一件事），用户在卡上点「确认」或「拒绝」。');
  L.push('   画布上明显没对齐的地方（空标题、名单缺人、顺序不对）都按这条办。');
  L.push('7. **单元提示词是程序自动刷新的**（表格/分组/绑定一变就按最新数据重算，只覆盖程序源的那份）——');
  L.push('   你不用逐条写 56 份；只有真要改写某一份时才动手，写过的不会被自动盖掉。');
  L.push('8. **派生视图节点（大纲这类）不用提案**：上游一改就按 doctrine 用 filmflow_apply 整份重写。');
  if (hint) {
    L.push('');
    L.push('【这次触发的重点】' + String(hint));
  }
  return L.join('\n');
}

/**
 * 这个项目的 agent 现在什么状态（给界面上那个「暂停」条用）。
 *
 * 用户的设计：「**插话都不用，但是我可以暂停。**」
 */
function agentStatusOf(projectRoot) {
  const rec = agentRuns.get(String(projectRoot).toLowerCase());
  if (!rec || !rec.handle || !rec.handle.agent) return { running: false, busy: false, status: '' };
  /*
   * ★★ **以 agent 的真实状态为准，不信那个手工维护的 rec.busy。**
   *
   * 用户 2026-10-16：「好像有些时候明明在运行，它却显示待命」
   *
   * 成因：rec.busy 是**手工设/清**的（followup 时置 true、几个地方置 false）——
   * 它跟现实会脱节 ✗：turn 还在跑，而某条路径已经把它清成 false，界面就显示「待命」✗
   *
   * 而 agent **自己就有真实状态**。实测（2026-10-16 从 /filmflow/state 读到）：
   *     status = "\"idle\""     ← ★ 注意：原来用 JSON.stringify 包了一层引号 ✗
   * 所以：① 别包引号，直接读原始值 ✓  ② 用它判断忙不忙 ✓
   */
  let st = '';
  let readOk = false;
  try {
    const raw = rec.handle.agent.status;
    st = raw == null ? '' : String(raw);
    readOk = true;
  } catch (e) {
    st = '';
  }
  const realBusy = /running|busy|working|thinking/i.test(st);
  // 读到了真实状态就用它；读不到才退回那个手工标志
  /*
   * ★ 2026-11-03：**flag 与 status 取「或」**，不能“status 有值就只信 status”。
   * 实测：agent 正在跑 turn，`agent.status` 却还是 idle（whenIdle 也会提前返回），
   * 于是界面上「运行中/暂停」永远不出现。rec.busy 现在由 wakeAgent 的看门狗维护。
   */
  const busy = !!rec.busy || realBusy;
  return { running: true, busy, status: st, startedAt: rec.startedAt || '', flagBusy: !!rec.busy };
}

/** 暂停这个项目的 agent（中断当前 turn，保留队列）。 */
function pauseAgent(projectRoot, log) {
  const rec = agentRuns.get(String(projectRoot).toLowerCase());
  if (!rec || !rec.handle || !rec.handle.agent) {
    log('没有在跑的 agent，暂停无意义');
    return { ok: false, error: '这个项目还没有 agent 在跑' };
  }
  const a = rec.handle.agent;
  /* 按下这一刻它到底在不在跑 —— 回给界面，别让人以为暂停生效了其实它早就闲着 */
  let atPress = '';
  try { atPress = String(a.status || ''); } catch { atPress = ''; }
  if (typeof a.cancel !== 'function') return { ok: false, error: 'agent.cancel 不是函数' };

  /*
   * `cancel(cause, options)` —— `AgentCancelCause` 的确切形状我没验过，
   * 所以几种都试，哪个成记哪个（跟 followup 一样的打法）。
   */
  /*
   * ★ 2026-11-03：签名从类型定义核实过，别再瞎试。
   *   `dsh-agent/.../runtime-types.d.ts`：cancel(cause: AgentCancelCause, options?: CancelOptions)
   *   `dsh-session/.../types.d.ts`：AgentCancelCause = { kind: 'user' } | { kind: 'parent' } | …
   * 官方停止按钮就是 agent.cancel({ kind: 'user' }, { keepInbox: true })。
   * 以前先试 cancel('user', …)（字符串病）—— 校验宽松时**不报错也不生效**，
   * 用户说的「暂停按了没用」就是这么来的。
   */
  const tries = [
  	['{kind:user}（官方写法）', () => a.cancel({ kind: 'user' }, { keepInbox: true })],
  	['{kind:user} 不带 options', () => a.cancel({ kind: 'user' })],
  	['string', () => a.cancel('user', { keepInbox: true })],
  ];
  let ok = '';
  let lastErr = '';
  for (const [name, fn] of tries) {
    try {
      fn();
      ok = name;
      break;
    } catch (e) {
      lastErr = name + ': ' + String((e && e.message) || e);
    }
  }
  rec.busy = false;
  if (ok) {
    log('已暂停 agent（cancel 用 ' + ok + ' 形式）');
    return { ok: true, how: ok, statusAtPress: atPress };
  }
  log('✗ 三种 cancel 形式都失败：' + lastErr);
  return { ok: false, error: lastErr };
}

/**
 * 独立应用的第一页 —— **项目资产**（用户 2026-10-15 的设计）。
 *
 *   「做一个独立的UI……第一页是项目资产以及新建项目，以后在这一页还可以拓展其他资产管理。」
 *
 * 这是一个**自足的页面**（原生 JS，不用 React、不依赖 DSH 的浏览器运行时）——
 * 因为它要能在独立窗口里打开。数据全走插件自己的 HTTP 路由。
 *
 * ⚠️ 目前"点进项目"是**跳到 DSH 里的节点页**，不是内嵌大画布。
 *    内嵌画布要么把画布用原生 JS 重写一遍，要么逆向 `__DSH_BOOT__` 那套模块清单 ——
 *    两条都是独立的大工程，没做。
 */
function appPageHtml(token) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>片场 · 项目资产</title>
<style>
  :root{--bg:#fbfbfc;--fg:#1b1c1f;--dim:rgba(27,28,31,.55);--line:rgba(0,0,0,.14);
        --blue:rgba(37,99,196,.9);--warn:#b26a00}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--fg);
       font:14px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
  header{display:flex;align-items:baseline;gap:12px;padding:22px 28px 10px}
  h1{margin:0;font-size:22px;font-weight:600;letter-spacing:.5px}
  header .sub{color:var(--dim);font-size:12px}
  .wrap{padding:8px 28px 40px;max-width:1100px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;margin-top:14px}
  .card{border:1px solid var(--line);border-radius:10px;padding:14px;cursor:pointer;
        background:rgba(0,0,0,.025);transition:border-color .12s,background .12s;text-decoration:none;color:inherit;display:block}
  .card:hover{border-color:var(--blue);background:rgba(74,143,231,.08)}
  .card h3{margin:0 0 6px;font-size:15px;font-weight:600}
  .card .path{font:11px/1.5 ui-monospace,Consolas,monospace;color:var(--dim);word-break:break-all}
  .card .tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:9px}
  .tag{font-size:11px;padding:1px 7px;border-radius:4px;border:1px solid var(--line);color:var(--dim)}
  .tag.warn{border-color:var(--warn);color:var(--warn)}
  .tag.ok{border-color:rgba(63,169,106,.8);color:rgba(63,169,106,.95)}
  .new{border-style:dashed;display:flex;align-items:center;justify-content:center;
       min-height:104px;color:var(--dim);font-size:13px}
  .row{display:flex;gap:8px;margin-top:18px;align-items:center}
  input{background:rgba(0,0,0,.05);border:1px solid var(--line);color:var(--fg);
        border-radius:6px;padding:7px 10px;font:inherit;font-size:13px;min-width:240px}
  button{background:rgba(74,143,231,.22);border:1px solid var(--blue);color:var(--fg);
         border-radius:6px;padding:7px 16px;font:inherit;font-size:13px;cursor:pointer}
  button[disabled]{opacity:.4;cursor:default}
  #msg{margin-top:12px;font-size:12px;color:var(--dim);white-space:pre-wrap}
  header .sp{flex:1 1 auto}
  /* ★ 全局设置弹窗 */
  #cfgbox{position:fixed;left:0;top:0;right:0;bottom:0;background:rgba(0,0,0,.32);
          display:flex;align-items:center;justify-content:center;z-index:9999}
  .cfgm{background:#fff;border:1px solid rgba(0,0,0,.14);border-radius:10px;
        padding:18px 20px;min-width:420px;max-width:540px;box-shadow:0 10px 40px rgba(0,0,0,.18);
        color:#1b1c1f;font-size:13px}
  .cfgm h3{margin:0 0 14px;font-size:15px}
  .cfgm label{display:block;font-size:12px;color:rgba(27,28,31,.55);margin:10px 0 4px}
  .cfgm input{width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid rgba(0,0,0,.14);
              border-radius:6px;background:rgba(0,0,0,.03);color:#1b1c1f;font-size:13px;
              font-family:ui-monospace,Consolas,monospace}
  .cfgm input:focus,.cfgm select:focus{outline:none;border-color:rgba(37,99,196,.9)}
  .cfgm select{width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid rgba(0,0,0,.14);
               border-radius:6px;background:rgba(0,0,0,.03);color:#1b1c1f;font-size:13px}
  .cfghint{font-size:11.5px;color:rgba(27,28,31,.55);margin-top:6px;line-height:1.6;white-space:pre-wrap}
  .cfgrow{display:flex;gap:8px;margin-top:14px}
  .cfgm .btn{display:inline-block;padding:6px 14px;border:1px solid rgba(0,0,0,.14);
             border-radius:6px;cursor:pointer;font-size:12.5px;background:rgba(0,0,0,.03)}
  .cfgm .btn.p{background:rgba(74,143,231,.22);border-color:rgba(37,99,196,.9)}
  .cfgmsg{margin-top:10px;font-size:12px;min-height:16px;white-space:pre-wrap}
  .cfgmsg.err{color:#c0392b}
  .cfgmsg.ok{color:#1e7d32}
  .err{color:#e5707e}
</style></head><body>
<header>
  <h1>片场</h1>
  <span class="sub">影片制作工作台 · 项目资产</span>
  <span class="sp"></span>
  <button id="cfg" style="display:none;padding:5px 12px;font-size:12px">⚙ 设置</button>
</header>
<!-- ★ 全局设置弹窗 —— 必须放在脚本标签之前（脚本里 getElementById 要用它） -->
<div id="cfgbox" style="display:none">
  <div class="cfgm">
    <h3>设置</h3>
    <label>API key</label>
    <input id="cfgkey" type="password" placeholder="sk-…（留空表示不改）">
    <label>协议</label>
    <select id="cfgapi">
      <option value="anthropic-messages">anthropic-messages（DeepSeek / Claude 那类）</option>
      <option value="openai-completions">openai-completions（OpenAI / vLLM / 大多数自建）</option>
      <option value="openai-responses">openai-responses</option>
    </select>
    <label>Base URL（留空 = 官方 https://api.deepseek.com/anthropic）</label>
    <input id="cfgbase" placeholder="https://api.deepseek.com/anthropic　或 https://你的网关/v1">
    <label>模型名（留空 = deepseek-flash）</label>
    <input id="cfgmodel" placeholder="deepseek-flash">
    <div class="cfghint" id="cfginfo">读取中…</div>
    <div class="cfgrow">
      <span class="btn p" id="cfgsave">保存</span>
      <span class="btn" id="cfgtest">测试连接</span>
      <span class="btn" id="cfgclose">关闭</span>
    </div>
    <div class="cfgmsg" id="cfgmsg"></div>
  </div>
</div>
<div class="wrap">
  <div class="grid" id="grid"></div>
  <div class="row">
    <input id="newName" placeholder="新片名，例如：夜班">
    <button id="mk">新建项目</button>
  </div>
  <div id="msg"></div>
</div>
<script>
var TOKEN = ${JSON.stringify(token || '')};
function q(url){
  return fetch(url, {headers:{'Accept':'application/json'}}).then(function(r){return r.json()});
}
function render(st){
  var g = document.getElementById('grid');
  g.innerHTML = '';
  (st.projects||[]).forEach(function(p){
    var stale = 0, total = 0;
    (p.stages||[]).forEach(function walk(s){
      total++;
      if (s.stale === 'stale' || s.stale === 'unknown') stale++;
      (s.children||[]).forEach(walk);
    });
    var a = document.createElement('a');
    a.className = 'card';
    a.href = '/filmflow/project?root=' + encodeURIComponent(p.root || '');
    var tags = '<span class="tag">' + (p.stages||[]).length + ' 个顶层节点</span>';
    if (p.pendingProposals) tags += '<span class="tag warn">' + p.pendingProposals + ' 条待确认提案</span>';
    if (stale) tags += '<span class="tag warn">' + stale + ' 个节点待处理</span>';
    else tags += '<span class="tag ok">没有待处理</span>';
    if (p.agent && p.agent.running) tags += '<span class="tag ok">Agent 在跑</span>';
    a.innerHTML = '<h3>' + (p.title||p.id||'（未命名）') + '</h3>' +
                  '<div class="path">' + (p.root||'') + '</div>' +
                  '<div class="tags">' + tags + '</div>';
    g.appendChild(a);
  });
  var n = document.createElement('div');
  n.className = 'card new';
  n.textContent = '＋ 在上面输入片名，新建一个项目';
  g.appendChild(n);
}
function load(){
  q('/filmflow/state').then(render).catch(function(e){
    document.getElementById('msg').className = 'err';
    document.getElementById('msg').textContent = '取状态失败：' + e.message;
  });
}
document.getElementById('mk').addEventListener('click', function(){
  var name = document.getElementById('newName').value.trim();
  var msg = document.getElementById('msg');
  if (!name) { msg.className='err'; msg.textContent='先写个片名'; return; }
  this.disabled = true;
  var self = this;
  fetch('/filmflow/newproject', {method:'POST', headers:{'Content-Type':'application/json','x-filmflow-token':TOKEN},
       body: JSON.stringify({ title: name })})
    .then(function(r){ return r.json().then(function(j){ return {ok:r.ok, j:j}; }); })
    .then(function(x){
      self.disabled = false;
      if (!x.ok || !x.j.ok) throw new Error(x.j.error || '失败');
      msg.className=''; msg.textContent = '已创建：' + x.j.root;
      document.getElementById('newName').value = '';
      load();
    })
    .catch(function(e){ self.disabled=false; msg.className='err'; msg.textContent = String(e.message||e); });
});
load();

/* ══ ★ 全局设置（只有独立版有）══════════════════════════════════════════════
 *  API key 是**这个程序的**配置，不是某部片的 ⇒ 放在首页（资产页）✓
 *  （原来放在画布页里，位置就错了；而且弹窗 DOM 在 <script> 之后 ⇒
 *    getElementById 拿到 null ⇒ 按钮永远没有处理器 ⇒ "摆设" ✗）
 */
(function(){
  var btn = document.getElementById('cfg');
  var box = document.getElementById('cfgbox');
  var key = document.getElementById('cfgkey');
  var baseEl = document.getElementById('cfgbase');
  var apiEl = document.getElementById('cfgapi');
  var modelEl = document.getElementById('cfgmodel');
  var info = document.getElementById('cfginfo');
  var msg = document.getElementById('cfgmsg');
  if (!btn || !box || !key || !info || !msg) return;

  function say(t, cls){ msg.className = 'cfgmsg' + (cls ? ' ' + cls : ''); msg.textContent = t || ''; }

  function loadCfg(){
    fetch('/filmflow/config').then(function(r){ return r.json(); }).then(function(j){
      btn.style.display = '';
      key.value = '';
      if (!key.value) key.placeholder = j.hasKey ? ('当前：' + j.keyMasked + '（留空表示不改）') : 'sk-…';
      baseEl.value = j.baseUrl || '';
      modelEl.value = j.model || '';
      apiEl.value = j.api || 'anthropic-messages';
      info.textContent =
        '当前：' + (j.hasKey ? 'key ' + j.keyMasked : '✗ 还没配 key') + '　' +
        '端点 ' + (j.baseUrl || '官方默认') + '　模型 ' + (j.model || 'deepseek-flash') + '\\n' +
        '片子目录：' + (j.roots || []).join('  ;  ') + '　端口：' + j.port + '\\n' +
        '⚠️ 要 Anthropic 兼容的端点（不是 OpenAI 那种 /v1/chat/completions）。' +
        '官方是 https://api.deepseek.com/anthropic。填错会报 HTTP_404。保存后立刻生效。';
    }).catch(function(){ btn.style.display = 'none'; });
  }
  loadCfg();

  btn.onclick = function(){ box.style.display = 'flex'; key.focus(); say(''); };
  document.getElementById('cfgclose').onclick = function(){ box.style.display = 'none'; };
  box.onclick = function(e){ if (e.target === box) box.style.display = 'none'; };
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape') box.style.display = 'none'; });

  document.getElementById('cfgsave').onclick = function(){
    /* 三项都只在"填了"的时候提交 —— 留空表示不动这一项 ✓ */
    var payload = {};
    var v = String(key.value || '').trim();
    if (v) payload.apiKey = v;
    payload.baseUrl = String(baseEl.value || '').trim();
    payload.model = String(modelEl.value || '').trim();
    payload.api = String(apiEl.value || 'anthropic-messages');
    if (!v && !payload.baseUrl && !payload.model) { say('三项都空着，没什么可保存的', 'err'); return; }
    say('保存中…');
    fetch('/filmflow/config', {method:'POST',
      headers:{'Content-Type':'application/json','x-filmflow-token':TOKEN},
      body: JSON.stringify(payload)}
    ).then(function(r){ return r.json().then(function(j){ return {ok:r.ok, j:j}; }); })
     .then(function(x){
       if (!x.ok || !x.j.ok) throw new Error(x.j.error || '失败');
       key.value = '';
       say('✓ 已保存 —— 下一次叫醒 agent 就用新 key', 'ok');
       loadCfg();
     }).catch(function(e){ say('保存失败：' + e.message, 'err'); });
  };

  document.getElementById('cfgtest').onclick = function(){
    say('真跑一次很小的任务，验证这把 key 能用…（最多 60 秒）');
    fetch('/filmflow/config/test', {method:'POST',
      headers:{'Content-Type':'application/json','x-filmflow-token':TOKEN},
      body: JSON.stringify({})}
    ).then(function(r){ return r.json().then(function(j){ return {ok:r.ok, j:j}; }); })
     .then(function(x){
       if (!x.ok || !x.j.ok) throw new Error(x.j.error || '失败');
       say('✓ 能用。它回了：' + (x.j.reply || '（空）'), 'ok');
     }).catch(function(e){ say('✗ ' + e.message, 'err'); });
  };
})();

/* ── 把自己报的错送回宿主 ────────────────────────────────────────────────
 *  页面空白的时候，浏览器控制台里的东西我在外面看不到 ⇒ 主动上报。
 */
window.addEventListener('error', function(ev){
  try {
    fetch('/filmflow/diag', {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({
        msg: String((ev && ev.message) || '') + '  @ ' + String((ev && ev.filename) || '') + ':' + String((ev && ev.lineno) || ''),
        stack: String((ev && ev.error && ev.error.stack) || ''),
        src: 'window.onerror'
      })
    }).catch(function(){});
  } catch (e) {}
});
window.addEventListener('unhandledrejection', function(ev){
  try {
    fetch('/filmflow/diag', {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ msg: 'unhandledrejection: ' + String((ev && ev.reason && ev.reason.message) || ev && ev.reason || ''), src: 'promise' })
    }).catch(function(){});
  } catch (e) {}
});

/* ── 独立版心跳 ──────────────────────────────────────────────────────────
 *  片场的独立进程靠它判断『还有人在看』：15 秒收不到就自己退出（关窗口 = 关服务）。
 *  DSH 插件版没有这个路由 ⇒ 先问 /filmflow/ping，不是 standalone 就完全不发。
 */
(function(){
  fetch('/filmflow/ping').then(function(r){ return r.json(); }).then(function(j){
    if (!j || j.plugin !== 'filmflow-standalone') return;
    var beat = function(){ fetch('/filmflow/keepalive', {method:'POST'}).catch(function(){}); };
    beat();
    setInterval(beat, 3000);
  }).catch(function(){});
})();
</script>
</body></html>`;
}

/*
 * 2026-10-29 用户决定：**撤掉 story/board 授权分组机制**。
 * 原来的 `.film/scope.json` + 组锁 +「一次任务只准动一组」全部移除；
 * 数据里的 `group` 字段保留兼容（不再读写、不再作为权限）。
 * 以后按实际需要再设计更有用的推进机制。
 */

/**
 * 独立应用的第二页 —— **大画布**（用户 2026-10-15 的设计）。
 *
 *   「点进项目之后就是一个大画布（画布），Agent 在左边栏默认占据小比例，剩下的都是画布。」
 *
 * ── 为什么用 flex 排树，而不是把 DSH 那版的绝对定位搬过来 ──────────
 *   DSH 那版画布是**手算坐标**的（`layout()` 递归 tidy-tree + 贝塞尔曲线）。
 *   搬到原生 JS 里意味着把 ~200 行坐标数学原样重写一遍 —— 那是最容易出 bug、
 *   也最花时间的部分。**这里改用 CSS flex 直接排横向树**：
 *   父节点在左，子节点一列在右，连接靠边框。看着就是一张横向画布，
 *   而**一行坐标计算都不需要**。外面套一层 transform 做拖动/缩放。
 *
 *   代价：没有曲线连接、节点不能自由摆位。**这是有意的取舍** ——
 *   先用可靠的方式把"大画布"给你，曲线那层之后再调。
 *
 * ── 编辑 ──────────────────────────────────────────────────────
 *   点节点 → 右侧出卡片：作用 + 正文（**一个 textarea**，存的是原始 markdown）
 *   ⚠️ 这里**没有**五种形态的编辑器 —— 那是 DSH 那版才有的。这一版是纯文本框，
 *      但**内容一个字不少**（写回走同一个 `/filmflow/edit`，只是不当结构化解析）。
 *      五种形态搬过来是下一步。
 */
function projectPageHtml(writeToken) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>片场 · 画布</title>
<style>
  :root{--bg:#fbfbfc;--fg:#1b1c1f;--dim:rgba(27,28,31,.55);--line:rgba(0,0,0,.14);
        --blue:rgba(37,99,196,.9);--warn:#b26a00}
  *{box-sizing:border-box}
  html,body{height:100%;margin:0}
  body{background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;
       display:flex;overflow:hidden}
  /*
   * ══ 左侧 Agent 栏 —— 照搬 DSH 会话框（用户 2026-10-15：「可以基本照搬UI的，我比较习惯」）══
   *
   * 设计令牌全部来自 DSH 自己的设计系统（从 dsh-client-ui-chat / -conversation 的
   * bundle 里挖出来的真值，不是我自己配的颜色）：
   *
   *   LIGHT_BACKGROUND = #fff          （DSH 自己那个常量）
   *   用户气泡底  --dsw-specific-bubble        = deepseek-50  #edf3fe
   *   气泡高亮    --dsw-specific-bubble-highlight = deepseek-200 #d3e2ff
   *   圆角        radius-xl 20 / lg 16 / md 12 / sm 8 / xs 4
   *   侧栏底      neutral-bluish-50  #f9fafb      悬停 75 #f1f3f5    激活 100 #ebeef2
   *   主文字      #0f1115   次要 #61666b   三级 #81858c   caption #adb2b8
   *   边框        l1 #0000000a  l2 #0000001a  l3 #0000001f  l4 #00000029
   *   业务/链接   deepseek-500 #4176e6    警告 amber-500 #f59e0b   错误 red-600
   *
   * 结构也照搬它：转录是**阅读列**（chat-content-width），用户消息**右对齐气泡**
   * （原样式 .Sixlwa_userRow{flex-direction:column;align-items:flex-end}、
   *  .Sixlwa_userStack{max-width:min(content*.702, 82%)}），
   * 助手的回答**左对齐、不加气泡**（DSH 用 AssistantMarkdown 直接渲染 markdown），
   * 输入是一个**卡片**（composer-card = 内容宽 + 32px）。
   */
  #left{flex:none;width:340px;display:flex;flex-direction:column;min-height:0;
        border-right:1px solid var(--line);background:#f9fafb}
  #lhead{flex:none;display:flex;align-items:center;gap:8px;padding:9px 14px 4px;
         font-size:13px;font-weight:600;color:var(--fg);border-bottom:1px solid var(--line);
         flex-wrap:wrap}
  #lstatus{margin-left:auto;font-size:11px;font-weight:400;color:var(--dim);white-space:nowrap}
  /*
   * ★ 自检行单独占一行 —— 用户 2026-10-19 截图：它和标题挤在一行，
   *   把「片场助手」挤成了「片场助 手」✗。现在 flex:1 1 100% 强制换行，
   *   宽度不够就省略，绝不挤压标题 ✓
   */
  #ldiag{flex:1 1 100%;font-size:10.5px;line-height:1.4;color:#adb2b8;
         overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-bottom:5px}
  #lfeed{flex:1 1 auto;overflow-y:auto;padding:12px 12px 4px;display:flex;flex-direction:column;gap:10px}
  /* 工具调用：一行灰色小字（照官方 UI 的 tool row 做法） */
  .lrow-tool{display:flex;align-items:baseline;gap:6px;font-size:12px;color:#8a8f96;
             padding:1px 2px;font-family:ui-monospace,Consolas,monospace}
  .lrow-tool .tico{font-size:11px;opacity:.8}
  .lrow-tool .tico.err{color:#c0392b;opacity:1}
  .lrow-tool .ttx{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
  /* 系统提示：更淡 */
  .lrow-sys{font-size:11.5px;color:#adb2b8;padding:1px 2px;line-height:1.5}
  /* 用户消息：右对齐气泡（照 DSH 的 userRow/userStack） */
  .lrow-u{display:flex;flex-direction:column;align-items:flex-end;gap:4px;max-width:82%;align-self:flex-end}
  .lrow-u .bub{background:#edf3fe;border-radius:20px;padding:9px 14px;font-size:14px;line-height:1.55;
               white-space:pre-wrap;word-break:break-word;color:#0f1115}
  /* 助手回答：左对齐、裸 markdown（照 DSH 的 AssistantMarkdown） */
  .lrow-a{display:flex;flex-direction:column;align-items:flex-start;gap:4px}
  .lrow-a .md{font-size:14px;line-height:1.62;color:#0f1115;word-break:break-word;max-width:100%}
  .md p{margin:0 0 8px}.md p:last-child{margin-bottom:0}
  .md h1,.md h2,.md h3{font-size:14px;font-weight:600;margin:10px 0 6px}
  .md ul,.md ol{margin:0 0 8px;padding-left:20px}
  .md li{margin:2px 0}
  .md code{background:#f1f3f5;border-radius:4px;padding:1px 5px;font-size:12.5px;
           font-family:ui-monospace,Consolas,monospace}
  .md pre{background:#f9fafb;border:1px solid var(--line);border-radius:8px;padding:9px 11px;overflow-x:auto;margin:0 0 8px}
  .md pre code{background:none;padding:0}
  .md strong{font-weight:600}
  /* 思考链 —— 照官方 ReasoningRow：次要色 #81858c、默认折叠、点击展开 */
  .think{margin:0 0 7px;border-left:2px solid rgba(0,0,0,.12);padding-left:9px}
  .thinkh{font-size:11.5px;color:#81858c;cursor:pointer;user-select:none;display:flex;gap:7px;align-items:baseline}
  .thinkn{opacity:.6;font-size:10.5px}
  .thinkb{display:none;font-size:12.5px;line-height:1.6;color:#81858c;white-space:pre-wrap;
          margin-top:5px;max-height:260px;overflow-y:auto}
  .think.open .thinkb{display:block}
  /* 提案卡 —— 画在交互框里，不占画布（用户 2026-10-16） */
  .prop{border:1px solid rgba(240,160,60,.55);border-radius:10px;padding:9px 11px;
        background:rgba(240,160,60,.07);display:flex;flex-direction:column;gap:6px}
  .prop .ph{display:flex;gap:8px;align-items:baseline;font-size:12px;color:#b26a00;font-weight:600}
  .prop .ph b{color:#0f1115;font-weight:600}
  .prop .pw{font-size:12.5px;line-height:1.65;color:#43454a;white-space:pre-wrap;word-break:break-word}
  .prop .pf{display:flex;gap:8px}
  .md hr{border:none;border-top:1px solid var(--line);margin:10px 0}
  .md table{border-collapse:collapse;margin:0 0 8px;font-size:13px}
  .md th,.md td{border:1px solid var(--line);padding:3px 8px}
  /* 系统/插件的动作行：折叠成一行小字（照 DSH 的 context injection row / tool row） */
  .lrow-s{display:flex;align-items:baseline;gap:6px;font-size:11.5px;line-height:1.5;color:var(--dim);
          padding:1px 0}
  .lrow-s .dot{flex:none;width:5px;height:5px;border-radius:50%;background:#adb2b8;margin-top:5px}
  .lrow-s .tx{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
  .lrow-s.open .tx{white-space:pre-wrap}
  .lwho{font-size:10px;color:#adb2b8}
  /* 空态 */
  .lempty{font-size:12px;line-height:1.7;color:var(--dim);padding:6px 2px}
  /* 输入区：一个卡片（照 DSH 的 composer-card） */
  #lcomposer{flex:none;padding:8px 12px 12px}
  #lcard{border:1px solid rgba(0,0,0,.1);border-radius:16px;background:#fff;
         box-shadow:0 1px 2px rgba(0,0,0,.04);display:flex;flex-direction:column;
         transition:border-color .12s}
  #lcard:focus-within{border-color:rgba(65,118,230,.55)}
  #lsay{border:none;outline:none;background:none;color:#0f1115;resize:none;
        font:14px/1.55 inherit;padding:11px 13px 4px;min-height:46px;max-height:180px}
  #lsay::placeholder{color:#adb2b8}
  #lbar{display:flex;align-items:center;gap:8px;padding:4px 8px 7px 13px}
  #lhint{font-size:10.5px;color:#adb2b8;flex:1 1 auto}
  #lbusy{display:none;font-size:10.5px;color:#4176e6}
  #lcard.busy #lbusy{display:inline}
  #lcard.busy #lhint{display:none}
  #lsend{flex:none;border:none;border-radius:12px;padding:5px 15px;font:13px/1.4 inherit;
         cursor:pointer;background:#4176e6;color:#fff;transition:opacity .12s}
  #lsend:disabled{background:#ebeef2;color:#adb2b8;cursor:default}
  #lsend.stop{background:#fff;color:#0f1115;border:1px solid rgba(0,0,0,.17)}
  #right{flex:1 1 auto;display:flex;flex-direction:column;min-width:0;min-height:0}
  header{flex:none;display:flex;align-items:center;gap:12px;padding:9px 14px;border-bottom:1px solid var(--line)}
  header h1{margin:0;font-size:15px;font-weight:600}
  header .back{font-size:12px;color:var(--dim);cursor:pointer;text-decoration:none}
  header .sp{flex:1 1 auto}
  .bar{flex:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:4px 14px;font-size:11px;
       border-bottom:1px solid var(--line);background:rgba(0,0,0,.025)}
  .bar.warn{background:rgba(240,160,60,.10);border-bottom-color:rgba(240,160,60,.5)}
  .btn{font-size:11px;padding:1px 9px;border-radius:4px;cursor:pointer;border:1px solid var(--line);opacity:.9}
  .btn.p{border-color:var(--blue);background:rgba(74,143,231,.22)}
  .btn.w{border-color:var(--warn);background:rgba(240,160,60,.18)}
  #stage{flex:1 1 auto;position:relative;overflow:hidden;cursor:grab}
  #stage.drag{cursor:grabbing}
  #world{position:absolute;left:0;top:0;transform-origin:0 0;padding:40px}
  /*
   * ══ ★★ 画布连线：让"谁是谁的子节点"一眼可辨 ══
   *
   * 用户 2026-10-20：「画布的结构表示不太明确 / 不太容易使人看懂」
   *
   * 原来只有子列的一条**淡竖线**（border-left:1px solid var(--line)）✗ ——
   * 而兄弟节点各自的子列会**落在同一列**（1.1 的两个子和 1.2 的七个子对齐在一起），
   * ⇒ 只能靠垂直位置猜，看不出来 ✗
   *
   * 改成标准横向树：
   *   · 每个子节点左侧一条**横线**（从竖线连到它）
   *   · 子列一条**贯穿竖线**
   *   · 两者交点就是"肘"⇒ 读起来就是经典的 ⊢ 形状 ✓
   *   · 兄弟之间的间距从 6px 拉到 14px，让"子树成品"更清楚 ✓
   *   · 线色比 --line 深一点（.22 而不是 .14），不然投影上几乎看不见 ✓
   */
  /*
   * ══ ★★ 画布连线：重画（用户 2026-10-20：「完全让人看不懂结构」）══
   *
   * 原来缺的是最关键那一段：**父节点到它自己子列的连线** ✗
   *   ⇒ 整张图看起来是"一堆竖线挂着一些框"，分不清哪条竖线属于哪个父节点 ✗
   *
   * 现在的画法（经典横向树）：
   *
   *        ┌── 1.1 人物 ──┬── 周衍
   *        │              └── 苏晚
   *   ─────┤
   *        │              ┌── 记忆校验是强制的
   *        └── 1.2 世界观 ─┼── 与备份对不上…
   *                       └── …
   *
   *   · **父节点右侧一条短横线**（.tree > .node::after）→ 接上它子列的竖脊 ✓
   *   · **子列的竖脊**（.kids::before）贯穿这一列 ✓
   *   · **每个子节点的圆角肘**（.kids > .tree::before）从竖脊弯进来 ✓
   *
   * ⇒ 三层下来，"谁是谁的孩子"一眼可辨 ✓
   */
  .tree{display:flex;align-items:center;gap:16px;position:relative}
  /* 父节点 → 自己的子列：短横线（**原来就是缺这条**） */
  .tree:has(> .kids) > .node{position:relative}
  .tree:has(> .kids) > .node::after{
    content:'';position:absolute;right:-16px;top:50%;width:16px;height:1.5px;
    background:rgba(86,110,104,.5);pointer-events:none;
  }
  /* 子列：竖脊 + 每个子节点的圆角肘 */
  .kids{position:relative;display:flex;flex-direction:column;gap:13px;padding-left:30px}
  /* 竖脊：贯穿这一列（只在这一列的范围内，不会伸到别的子树） */
  .kids::before{
    content:'';position:absolute;left:0;top:-6px;bottom:-6px;width:1.5px;
    background:rgba(86,110,104,.5);border-radius:1px;pointer-events:none;
  }
  /* （这里原来画"整列竖脊"—— 画满整列会像一根独立竖线 ✗，已删除；
     竖线改由每个子节点自己画"上方那一段" ⇒ 天然从第一个连到最后一个 ✓） */
  .kids > .tree{position:relative}
  /*
   * ★ 照参照图：从竖脊**弯进**子节点，用大半径圆角画成四分之一圆弧
   *   （border-left 竖段 + border-bottom 横段 + border-bottom-left-radius）
   *   高度 = 半个间距 ⇒ 弯得开、像真正的曲线 ✓
   */
  /*
   * ★ 每个子节点画"它上方那一段竖线 + 拐进来的圆弧"
   *   top = -gap（盖住自己上方的间距）／bottom = 50%（收在自己的中线）
   *   ⇒ 第一个子节点没有上半段 ⇒ top:50% ✓
   *   ⇒ 最后一个子节点下方没有竖线 ✓（它只盖自己上方）
   *   结果：竖线正好从第一个子节点的中点连到最后一个的中点 ✓
   */
  /*
   * ★ 小圆弧：从竖脊弯进子节点（照参照图那种**短促的圆拐**）
   *   盒子只有 30×18、圆角 9px
   *   （之前写成 34×半行高 + 圆角 100% ⇒ 变成大抛物线 ✗）
   */
  .kids > .tree::before{
    content:'';position:absolute;left:-30px;top:50%;width:30px;height:18px;
    box-sizing:border-box;pointer-events:none;
    border-left:1.5px solid rgba(86,110,104,.5);
    border-bottom:1.5px solid rgba(86,110,104,.5);
    border-bottom-left-radius:9px;
    transform:translateY(-100%);
  }
  /* 第一个/最后一个不用特殊处理 —— 竖脊由 .kids::before 画，这里只负责"拐进来" ✓ */
  /* 竖脊两端收口：第一个往上、最后一个往下各留半个间距，看起来就是「从父节点分出来的」 */

  .kids > .tree::after{content:none}
  /* ★ 照参照图：默认是**纯文字**（叶子），中间层才有框 */
  /* 参照图：**所有节点都是纯文字**，没有边框和背景 */
  .node{border:none;border-radius:4px;padding:1px 2px;background:transparent;
        cursor:pointer;max-width:230px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .node:hover{border-color:var(--blue)}
  /* 叶子节点（条目 / 文件）稍微轻一点，让层级的轻重看得出来 */
  /* 叶子：纯文字、略小、次要色 */
  .node.leaf,.node.content{font-size:12.5px;background:transparent;border:none;color:rgba(27,28,31,.72);padding:1px 2px}
  /* 中间层（节点/子层）：有框、字号更大 —— 这是参照图的层级感来源 */
  .node.stage{font-weight:600;font-size:13.5px;border:none;background:transparent;padding:1px 2px}
  /* ★ 设置弹窗 */
  #cfgbox{position:fixed;left:0;top:0;right:0;bottom:0;background:rgba(0,0,0,.32);
          display:flex;align-items:center;justify-content:center;z-index:9999}
  .cfgm{background:var(--bg);border:1px solid var(--line);border-radius:10px;
        padding:18px 20px;min-width:420px;max-width:520px;box-shadow:0 10px 40px rgba(0,0,0,.18)}
  .cfgm h3{margin:0 0 14px;font-size:15px}
  .cfgm label{display:block;font-size:12px;color:var(--dim);margin:10px 0 4px}
  .cfgm input{width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--line);
              border-radius:6px;background:rgba(0,0,0,.03);color:var(--fg);font-size:13px;
              font-family:ui-monospace,Consolas,monospace}
  .cfgm input:focus{outline:none;border-color:var(--blue)}
  .cfghint{font-size:11.5px;color:var(--dim);margin-top:6px;line-height:1.6;white-space:pre-wrap}
  .cfgrow{display:flex;gap:8px;margin-top:14px}
  .cfgmsg{margin-top:10px;font-size:12px;min-height:16px;white-space:pre-wrap}
  .cfgmsg.err{color:#c0392b}
  .cfgmsg.ok{color:#1e7d32}
  .node.root{font-size:15px;font-weight:700;padding:1px 2px;border:none;background:transparent}
  /* 参照图里中间层也只是**纯文字**，靠字号和字重区分层级 */
  .node.stage{font-weight:600;border:none;background:transparent;padding:1px 2px}
  .node.sel{border-color:var(--blue);background:rgba(74,143,231,.18)}
  .node .sub{font-size:10px;color:var(--dim);font-weight:400}
  .node.warn{border-color:var(--warn);color:var(--warn)}
  #card{position:absolute;right:12px;top:12px;width:380px;max-height:calc(100% - 24px);overflow:auto;
        border:1px solid var(--blue);border-radius:10px;background:rgba(255,255,255,.985);
        box-shadow:0 10px 30px rgba(0,0,0,.16);padding:10px;display:none;flex-direction:column;gap:6px}
  #card.on{display:flex}
  #card h3{margin:0;font-size:13px}
  #card .meta{font:10px/1.5 ui-monospace,Consolas,monospace;color:var(--dim)}
  #card label{font-size:10px;color:var(--dim)}
  #card input,#card textarea{width:100%;background:rgba(0,0,0,.05);border:1px solid var(--line);
        color:var(--fg);border-radius:5px;padding:5px 7px;font:inherit;font-size:12px}
  #card textarea{min-height:220px;resize:vertical}
  #msg{font-size:11px;color:var(--dim);white-space:pre-wrap}
  .err{color:#e5707e}
</style></head><body>
<div id="main" style="display:flex;flex:1 1 auto;min-height:0;width:100%">
  <div id="left">
    <div id="lhead">
      <span>片场助手</span>
      <span id="lstatus"></span>
      <span id="lpause" class="btn w" style="display:none">暂停</span>
      <span id="ldiag"></span>
    </div>
    <div id="lfeed"></div>
    <div id="lcomposer">
      <div id="lcard">
        <textarea id="lsay" rows="1" placeholder="对这个项目说点什么…"></textarea>
        <div id="lbar">
          <span id="lhint">Enter 发送 · Shift+Enter 换行</span>
          <span id="lbusy">正在干活…（Esc Esc 停）</span>
          <button id="lsend" disabled>发送</button>
        </div>
      </div>
    </div>
  </div>
  <div id="right">
<header>
  <a class="back" href="/filmflow/app">← 项目资产</a>
  <h1 id="t">…</h1>
  <span class="sp"></span>
  <span class="btn" id="fit">适应窗口</span>
  <span class="btn" id="reload">刷新</span>
</header>
<div id="bars" style="display:none"></div>
<div id="stage"><div id="world"></div>
  <div id="card">
    <h3 id="ct">—</h3>
    <div class="meta" id="cm"></div>
    <label>作用</label><input id="crole">
    <!-- ★ 结构化条目（list 形态拆出来的子节点）→ 每个字段一个框，给人看、给人改 -->
    <div id="cfields"></div>
    <label id="ctextlab">正文（原始 markdown）</label><textarea id="ctext"></textarea>
    <div style="display:flex;gap:6px;align-items:center">
      <span class="btn p" id="csave">保存到文件</span>
      <span class="btn" id="cclose">关闭</span>
    </div>
    <div id="msg"></div>
  </div>
</div>
<script>
var Q = new URLSearchParams(location.search);
var ROOT = Q.get('root') || '';
var S = null, SEL = null, VIEW = {x:40,y:40,s:1};

function el(tag, cls, txt){ var e=document.createElement(tag); if(cls)e.className=cls; if(txt!=null)e.textContent=txt; return e; }
/* ★ 写操作令牌（服务端启动时生成、由页面注进来）—— 见 requireToken 的注释 */
var WT = ${JSON.stringify(writeToken || '')};
function post(url, body){ return fetch(url,{method:'POST',headers:{'Content-Type':'application/json','x-filmflow-token':WT},body:JSON.stringify(body)})
  .then(function(r){ return r.json().then(function(j){ if(!r.ok||!j.ok) throw new Error(j.error||('HTTP '+r.status)); return j; }); }); }
function applyView(){ document.getElementById('world').style.transform =
  'translate('+VIEW.x+'px,'+VIEW.y+'px) scale('+VIEW.s+')'; }

function nodeEl(n){
  var d = el('div','node '+(n.kind||''));
  var label = (n.no ? n.no+' ' : '') + (n.title || '');
  d.appendChild(document.createTextNode(label));
  if (n.stale === 'stale'){ d.className += ' warn'; d.appendChild(el('span','sub','　⚠ 过期')); }
  else if (n.stale === 'unknown'){ d.appendChild(el('span','sub','　· 未对齐')); }
  else if (n.group){ d.appendChild(el('span','sub','　['+n.group+']')); }
  d.addEventListener('click', function(ev){ ev.stopPropagation(); openCard(n); });
  return d;
}
function branch(n){
  var wrap = el('div','tree');
  wrap.appendChild(nodeEl(n));
  var kids = [];
  (n.children||[]).forEach(function(c){ kids.push(c); });
  (n.content||[]).forEach(function(c){ kids.push(c); });
  if (kids.length){
    var col = el('div','kids');
    kids.forEach(function(k){ col.appendChild(branch(k)); });
    wrap.appendChild(col);
  }
  return wrap;
}
var SIG = { tree: '', feed: '' };
/*
 * ★ 哪些思考块是展开的 —— 按内容指纹记。
 *
 * 不加这个，drawFeed 每次重建转录就会把用户展开的思考块折回去，
 * 看起来像"点了没用 / 没法展开" —— **用户 2026-10-16 报的就是这个。**
 */
var OPEN_THINK = {};
function draw(){
  if (!S) return;
  var p = S.projects.filter(function(x){ return x.root === ROOT; })[0] || S.projects[0];
  if (!p) return;
  /*
   * ★★ **内容没变就不重建 DOM** —— 用户 2026-10-16：
   *    「一直在不断地闪，是在刷新吗？不要这样刷」
   *
   * 原因：轮询每 600ms 调一次 draw()，而 draw() 一上来就 innerHTML = '' 把整棵树
   * 和整个转录重建一遍 —— 即使内容一个字都没变。看着就是在闪。
   *
   * 修：**分别给树和转录算签名，只有真的变了才重建。**
   * （转录单独一路，是因为 Agent 流式输出时树根本没变，不该跟着重建。）
   */
  var treeSig = JSON.stringify([p.title, p.stages, p.scope]);
  var feedSig = JSON.stringify([p.feed, p.agentMsgs, p.agent && p.agent.busy, p.agent && p.agent.running]);
  var needTree = treeSig !== SIG.tree;
  var needFeed = feedSig !== SIG.feed;
  if (!needTree && !needFeed) return;   // ★ 什么都没变 → 一个字节都不动
  SIG.tree = treeSig;
  SIG.feed = feedSig;

  document.getElementById('t').textContent = p.title || p.id;
  var w = document.getElementById('world');
  if (needTree) {
    w.innerHTML = '';
    var rootNode = { kind:'root', title:p.title, ref:p, isRoot:true };
    var top = el('div','tree');
    top.appendChild(nodeEl(rootNode));
    var col = el('div','kids');
    (p.stages||[]).forEach(function(s){ col.appendChild(branch(s)); });
    top.appendChild(col);
    w.appendChild(top);
    applyView();
    /* 第一次画完自动适应窗口 —— 树朝右长、窗口窄的时候，
       不 fit 的话节点全在屏幕外，用户看到的是"画布是空的"。 */
    if (!window.__ffFitted) {
      window.__ffFitted = true;
      setTimeout(function(){ try { fit(); } catch (e) {} }, 0);
    }
  }
  drawHead(p);
  drawFeed(p);
  drawExtras(p);   // ★ 必须在 drawFeed 之后 —— 它往 lfeed 末尾追加
  setBusy(!!(p.agent && p.agent.busy));
}
/** 左侧栏的消息流 —— 插件对它说过的 + 你对它说过的。**没有它的回话**（读不到）。 */
/* ── 转录渲染 ──────────────────────────────────────────────────────
 * 三类行，照 DSH 会话的规矩：
 *   user      → 右对齐气泡（DSH: .Sixlwa_userRow / userStack / bubble）
 *   assistant → 左对齐裸 markdown（DSH 用 AssistantMarkdown，不加气泡）
 *   plugin    → 折叠成一行小字（DSH 的 context injection row / tool row 那种）
 */
function esc2(s){
  return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
/** 极简 markdown。只覆盖会话里真会出现的东西 —— 认不出来就原样输出，绝不吞内容。 */
function md(src){
  var lines = String(src || '').split('\\n');
  var out = [], i = 0;
  function inline(t){
    return esc2(t)
      .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>')
      .replace(/\`([^\`]+)\`/g, '<code>$1</code>');
  }
  while (i < lines.length) {
    var L = lines[i];
    if (/^\\s*$/.test(L)) { i++; continue; }
    if (/^\\s*\`\`\`/.test(L)) {                       // 代码块
      i++; var code = [];
      while (i < lines.length && !/^\\s*\`\`\`/.test(lines[i])) { code.push(lines[i]); i++; }
      i++;
      out.push('<pre><code>' + esc2(code.join('\\n')) + '</code></pre>');
      continue;
    }
    var h = L.match(/^#{1,6}\\s+(.*)$/);            // 标题（会话里最多到三级，统一按 h3 排）
    if (h) { out.push('<h3>' + inline(h[1]) + '</h3>'); i++; continue; }
    if (/^\\s*([-*_])\\1{2,}\\s*$/.test(L)) { out.push('<hr>'); i++; continue; }
    if (/^\\s*\\|/.test(L)) {                       // 表格
      var rows = [];
      while (i < lines.length && /^\\s*\\|/.test(lines[i])) { rows.push(lines[i]); i++; }
      var cells = function(r){ return r.replace(/^\\s*\\||\\|\\s*$/g,'').split('|').map(function(x){return x.trim();}); };
      var html = ['<table>'];
      rows.forEach(function(r, ri){
        if (/^[\\s|:-]+$/.test(r)) return;           // 分隔行
        var tag = ri === 0 ? 'th' : 'td';
        html.push('<tr>' + cells(r).map(function(c){ return '<'+tag+'>' + inline(c) + '</'+tag+'>'; }).join('') + '</tr>');
      });
      html.push('</table>');
      out.push(html.join(''));
      continue;
    }
    if (/^\\s*([-*·]|\\d+[.)])\\s+/.test(L)) {        // 列表
      var li = [];
      while (i < lines.length && /^\\s*([-*·]|\\d+[.)])\\s+/.test(lines[i])) {
        li.push('<li>' + inline(lines[i].replace(/^\\s*([-*·]|\\d+[.)])\\s+/, '')) + '</li>');
        i++;
      }
      out.push('<ul>' + li.join('') + '</ul>');
      continue;
    }
    var buf = [];                                    // 段落
    while (i < lines.length && !/^\\s*$/.test(lines[i]) &&
           !/^(#{1,6}\\s|\\s*\`\`\`|\\s*\\||\\s*([-*·]|\\d+[.)])\\s)/.test(lines[i])) { buf.push(lines[i]); i++; }
    out.push('<p>' + inline(buf.join('\\n')).replace(/\\n/g, '<br>') + '</p>');
  }
  return out.join('');
}
function drawFeed(p){
  var host = document.getElementById('lfeed');
  /*
   * ★★ **重建前记住"用户是不是贴着底看"** —— 用户 2026-10-16 报：
   *    「有bug，我发的信息都会出现在最顶部」
   *
   * 查下来 feed 本身是**按时间**排的（pushFeed 带 at，/filmflow/say 推到末尾）✓，
   * 但 drawFeed 一上来 innerHTML = '' **把滚动位置也清了** ✗ ——
   * 重建之后视图停在**最顶上**，也就是**最老的内容**，
   * 而用户刚发的那条在**最下面、看不见** ⇒ 看起来"我发的话跑到顶上去了"。
   *
   * 规矩跟官方对话页一样：
   *   · 原本贴着底（或几乎贴着）→ 重建后**继续贴底**（新消息自然可见）
   *   · 用户往上翻着看历史 → **别抢他的位置**，保持不动
   */
  var nearBottom = host.scrollHeight - host.scrollTop - host.clientHeight < 60;
  var hadScroll = host.scrollHeight > host.clientHeight;
  host.__hadScroll = hadScroll; host.__nearBottom = nearBottom;   // ★ 挂到元素上，供函数外的恢复代码用
  host.innerHTML = '';
  var fs = (p.feed || []).slice();
  /*
   * ★★★ Agent 说过什么 + 你说过什么 —— 走 session.deriveMessages()，
   * 并进同一条时间线。
   *
   * 用户 2026-10-16 报的：「会话框依然没有历史」「我发的信息还是依然会跑到最上面」
   *
   * 真凶就是这一行（原来的写法）：
   *     fs.push({ who: m.role === 'assistant' ? 'agent' : 'told', … });
   * ⇒ 会话里 role: 'user' 的消息（真人说的话）全被当成 'told' ✗
   * ⇒ 'told' 画出来是「你刚说的：…」那种截断到 90 字的灰色注解行 ✗
   * ⇒ 于是整个面板看起来是"一堆你刚说的 + 思考过程"，
   *   既看不到自己的气泡、也看不出对话 ⇒ 用户读成"没历史""我的话跑到上面去了" ✓
   *
   * 一处 bug、两个症状。
   *
   * 修法：把 user 角色再分两种 ——
   *   · 插件自己的叫醒词（【片场插件】… / 运行时上下文）⇒ 'told'（注解行）✓
   *   · 真人说的话（被包成【用户在对你说】\n<原话>\n\n（按规矩办：…））⇒ 'user'（气泡）✓
   *     并且把那层包装剥掉，只显示他真正打的那句 ✓
   */
  (p.agentMsgs || []).forEach(function (m) {
    var role = String(m.role || '');
    if (role === 'assistant') {
      fs.push({ who: 'agent', at: '', text: m.text, reasoning: m.reasoning });
      return;
    }
    /*
     * ★ 官方那套角色名是 user / assistant / tool / system。
     *   原来这里**没有 user 分支** —— 用户消息是靠 【用户在对你说】 前缀认的
     *   （DSH 侧边栏那半的写法）✗ ⇒ 换成标准 role 之后，用户消息掉进了 told ✗
     */
    if (role === 'user') {
      fs.push({ who: 'user', at: '', text: m.text });
      return;
    }
    if (role === 'tool') {
      fs.push({ who: 'tool', at: '', text: m.text, status: m.status });
      return;
    }
    if (role === 'system') {
      fs.push({ who: 'sys', at: '', text: m.text });
      return;
    }
    var t = String(m.text || '');
    var PREFIX = '【用户在对你说】';
    if (t.indexOf(PREFIX) === 0) {
      /* 剥掉插件包的两层壳，只留他真正打的那句。
       * ⚠️ **不能用正则、不能写反斜杠转义** —— 页面 HTML 是外层模板字符串，
       *    里面的反斜杠-n 会被外层先解释成真换行，正则当场断掉
       *    （实测：Invalid regular expression: missing /）。
       *    所以这里全用 indexOf / slice 的朴素写法。 */
      var body = t.slice(PREFIX.length).trim();
      var cut = body.indexOf('（按规矩办');
      if (cut > 0) body = body.slice(0, cut).trim();
      fs.push({ who: 'user', at: '', text: body || t });
      return;
    }
    fs.push({ who: 'told', at: '', text: t });
  });
  if (!fs.length){
    var z = el('div','lempty',
      '这个项目的助手还没被叫醒过。' + '\\n' +
      '· 在下面说一句，或者\\n· 在画布上改一处内容并保存 —— 插件会自己叫它，这里会记下叫它的原因。');
    z.style.whiteSpace = 'pre-wrap';
    host.appendChild(z);
    return;
  }
  fs.forEach(function(m){
    if (m.who === 'user'){
      var row = el('div','lrow-u');
      var b = el('div','bub'); b.textContent = m.text;
      row.appendChild(b);
      if (m.at) row.appendChild(el('div','lwho', String(m.at).slice(11,19)));
      host.appendChild(row);
    } else if (m.who === 'agent'){
      var r2 = el('div','lrow-a');
      /*
       * ★ **思考链** —— 照官方 UI（dsh-client-ui-chat 的 ReasoningRow）的规矩：
       *   用次要文字色（--dsw-alias-label-tertiary = #81858c）、默认**折叠**成一行、
       *   点一下展开。跟回答分开，别混在一起。
       */
      if (m.reasoning){
        var tid = String(m.at || '') + '|' + String(m.text || '').slice(0, 24) + '|' + m.reasoning.length;
        var isOpen = !!OPEN_THINK[tid];
        var rb = el('div','think' + (isOpen ? ' open' : ''));
        var rh = el('div','thinkh');
        rh.appendChild(el('span',null, isOpen ? '▾ 思考过程' : '▸ 思考过程'));
        rh.appendChild(el('span','thinkn', String(m.reasoning.length) + ' 字'));
        rb.appendChild(rh);
        var rbody = el('div','thinkb'); rbody.textContent = m.reasoning;
        rb.appendChild(rbody);
        rh.onclick = function(){
          var on = rb.className.indexOf('open') >= 0;
          rb.className = on ? 'think' : 'think open';
          rh.firstChild.textContent = on ? '▸ 思考过程' : '▾ 思考过程';
          OPEN_THINK[tid] = !on;   // ★ 记住 —— 下次重建时还原
        };
        r2.appendChild(rb);
      }
      var d = el('div','md'); d.innerHTML = md(m.text);
      r2.appendChild(d);
      host.appendChild(r2);
    } else if (m.who === 'tool') {
      /* 工具调用 —— 照官方 UI 的做法：一行、灰色、不抢注意力 ✓ */
      var rt = el('div','lrow-tool');
      var isErr = String(m.status || '') === 'error';
      rt.appendChild(el('span','tico' + (isErr ? ' err' : ''), '⚙'));
      var ttx = el('span','ttx', String(m.text || ''));
      rt.appendChild(ttx);
      host.appendChild(rt);
    } else if (m.who === 'sys') {
      /* 系统提示（会话号 / 跑完了 / 出错）—— 最淡的一行 */
      var rs = el('div','lrow-sys');
      rs.textContent = String(m.text || '');
      host.appendChild(rs);
    } else {
      // 插件叫它 / 它被告知 —— 折叠成一行，点开看全文
      var r3 = el('div','lrow-s');
      r3.appendChild(el('span','dot'));
      var tx = el('span','tx');
      tx.textContent = (m.who === 'told' ? '你刚说的：' : '叫它干活：') + String(m.text).replace(/\\s+/g,' ').slice(0, 90);
      tx.title = m.text;
      tx.onclick = function(){ r3.className = r3.className.indexOf('open') < 0 ? 'lrow-s open' : 'lrow-s'; };
      r3.appendChild(tx);
      host.appendChild(r3);
    }
  });
  host.scrollTop = host.scrollHeight;
}

/* ── 输入区 ────────────────────────────────────────────────────────
 * 交互照 DSH 的 composer：
 *   · Enter 发送、Shift+Enter 换行（DSH：「普通 Enter 使用已配置的投递模式……Shift+Enter 插入换行」）
 *   · 纯空白草稿不能发（DSH：「没有附件的纯空白草稿无法发送」）
 *   · 空闲时按钮是「发送」，运行时同一个位置变「停止」（DSH：「可提交的文字或附件会把同一位置切换为 Send」）
 *   · Esc Esc 停止当前轮次（DSH：「连续独立按下两次 Esc，可停止当前运行轮次并保留排队消息」，默认 500ms）
 *   · 乐观提交：按下就清空草稿（DSH：「Enter 在同一事务里清空草稿」）
 */
var SAY = document.getElementById('lsay');
var BTN = document.getElementById('lsend');
var CARD = document.getElementById('lcard');
var BUSY = false, lastEsc = 0;

function autosize(){
  SAY.style.height = 'auto';
  SAY.style.height = Math.min(180, Math.max(46, SAY.scrollHeight)) + 'px';
}
function syncBtn(){
  var has = SAY.value.trim().length > 0;
  if (BUSY){ BTN.className = 'stop'; BTN.textContent = '停止'; BTN.disabled = false; }
  else { BTN.className = ''; BTN.textContent = '发送'; BTN.disabled = !has; }
  CARD.className = BUSY ? 'busy' : '';
}
function setBusy(v){ BUSY = !!v; syncBtn(); }
function stopTurn(){
  post('/filmflow/agent', { root: ROOT, action: 'pause' })
    .then(function(){ setBusy(false); return load(); })
    .catch(function(e){ alert('停不下来：' + e.message); });
}
function sendSay(){
  var t = SAY.value.trim();
  if (!t) return;
  SAY.value = ''; autosize();          // 乐观提交
  setBusy(true);
  post('/filmflow/say', { root: ROOT, text: t })
    .then(function(){ return load(); })
    .catch(function(e){ setBusy(false); SAY.value = t; autosize(); syncBtn(); alert('送不出去：' + e.message); });
}
SAY.addEventListener('input', function(){ autosize(); syncBtn(); });
SAY.addEventListener('keydown', function(e){
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing){ e.preventDefault(); sendSay(); return; }
  if (e.key === 'Escape'){
    // DSH：「连续独立按下两次 Esc，可停止当前运行轮次」，默认 500ms 内
    var now = Date.now();
    if (now - lastEsc < 500){ lastEsc = 0; e.preventDefault(); stopTurn(); }
    else lastEsc = now;
  }
});
BTN.addEventListener('click', function(){ if (BUSY) stopTurn(); else sendSay(); });
autosize(); syncBtn();
/*
 * 面板头部：Agent 状态 + 暂停。
 * 用户 2026-10-16：「确认内容直接在与 Agent 的交互框中输出，在交互框中确认，
 * **不要占用画布空间**。」⇒ 状态挪到面板头部，画布只剩画布。
 */
/*
 * ★ 恢复滚动 —— **自包含**，不依赖任何函数的局部变量。
 *   原来写成 if (!hadScroll || nearBottom) …，被放在 drawFeed 外面 ⇒
 *   ReferenceError: hadScroll is not defined（用户 2026-10-16 截图报的）。
 *   现在状态挂在 #lfeed 元素上，谁都能读。
 */
(function(){
  var f = document.getElementById('lfeed'); if (!f) return;
  if (!f.__hadScroll || f.__nearBottom) f.scrollTop = f.scrollHeight;
})();

function drawHead(p){
  var ag = p.agent || {};
  var st = document.getElementById('lstatus');
  var pb = document.getElementById('lpause');
  /*
   * ★★ **面板自检行** —— 把"它到底拿到了什么"直接显示在界面上。
   *
   * 用户 2026-10-16：「重启之后会话框里依然没有加载出之前的会话」
   * —— 而我在服务端和 DOM 桩里**都验过是对的**：
   *      服务端 12 条历史 ✓
   *      真入口 load() → draw() 画出 23 个节点 ✓
   *      CSS 正常（#lfeed flex:1 overflow-y:auto）✓
   *      Cache-Control: no-store 本来就有 ✓
   * ⇒ **我看不见他浏览器里那一层发生了什么** ✓
   *
   * 与其反复猜、反复改错地方，**不如让它自己说话**：
   *      项目名 · 会话 N 条 · 通知 M 条 · 更新时间
   * 数字为 0 或项目名不对，一眼就能看出是哪一环断的 ✓
   */
  var diag = document.getElementById('ldiag');
  if (diag) {
    var cntMsg = (p.agentMsgs || []).length;
    var cntFeed = (p.feed || []).length;
    diag.textContent =
      String(p.title || p.id || '?') + ' · 会话 ' + cntMsg + ' 条 · 通知 ' + cntFeed + ' 条 · ' +
      new Date().toTimeString().slice(0, 8);
    diag.style.color = cntMsg ? '#adb2b8' : '#c0392b';
  }
  if (!ag.running){ st.textContent = ''; pb.style.display = 'none'; return; }
  st.textContent = ag.busy ? '正在干活…' : '待命';
  st.style.color = ag.busy ? '#4176e6' : '#adb2b8';
  pb.style.display = ag.busy ? '' : 'none';
  pb.onclick = function(){
    post('/filmflow/agent', { root: ROOT, action: 'pause' })
      .then(load)
      .catch(function(e){ alert('停不下来：' + e.message); });
  };
}

/*
 * 授权条 + 提案卡 —— **画进交互框**，不占画布。
 *
 * 用户 2026-10-16 的截图：提案卡原来横在画布上方，把画布挤掉了。
 * 而它本质上是"跟 Agent 的交互" —— 该待在对话流里。
 *
 * 所以：**插在转录末尾**（也就是"最新一条"的位置），跟消息同一条时间线。
 */
function drawExtras(p){
  var host = document.getElementById('lfeed');

  // ① 授权分组已撤（2026-10-29）；这里只剩待确认提案

  // ② 待确认的提案 —— 对话流里的卡片，确认/驳回都在框里点
  fetch('/filmflow/proposals').then(function(r){ return r.json(); }).then(function(j){
    var mine = (j.proposals || []).filter(function(x){
      return String(x.root || '').toLowerCase() === ROOT.toLowerCase();
    });
    if (!mine.length) return;
    mine.forEach(function(pr){
      var card = el('div','prop');
      var hd = el('div','ph');
      hd.appendChild(el('span',null,'✎ 修改建议'));
      hd.appendChild(el('b',null,(pr.node ? pr.node + ' ' : '') + (pr.nodeTitle || pr.src)));
      card.appendChild(hd);
      var why = el('div','pw'); why.textContent = '它说：' + (pr.why || '（没写理由）');
      card.appendChild(why);
      var ft = el('div','pf');
      var ok = el('span','btn p','确认，写进画布');
      ok.onclick = function(){
        post('/filmflow/approve', { root: pr.root, id: pr.id, action: 'approve' })
          .then(load).catch(function(e){ alert(e.message); });
      };
      var no = el('span','btn','驳回');
      no.onclick = function(){
        post('/filmflow/approve', { root: pr.root, id: pr.id, action: 'reject' })
          .then(load).catch(function(e){ alert(e.message); });
      };
      ft.appendChild(ok); ft.appendChild(no);
      card.appendChild(ft);
      host.appendChild(card);
    });
    host.scrollTop = host.scrollHeight;
  }).catch(function(){});
  /*
   * ★ 恢复滚动：第一次画（还没有滚动条）也直接到底 —— 打开就该看见最新的。
   *   （官方对话页也是这个行为。）
   */
}
function openCard(n){
  SEL = n;
/*
   * ★★★ **整对象回填** —— 不再逐个字段打补丁。
   *
   * 这个坑我踩了三次：先只补 src（卡片头好了、正文还空），再补 line，第三次才发现
   * **text 也没补** ⇒ 卡片正文永远是空的 ✗（用户 2026-10-19 截图：agent 说"1.1 正文 867 字"，
   * 卡片里却是空白 ✗）
   *
   * 成因：全页面只有**根节点**被塞了 ref（ref: p），节点/子层节点走
   * branch(n) → nodeEl(n)，n.ref 是 undefined ⇒ c = {} ⇒ **所有字段都是空的** ✗
   *
   * 而节点自己**什么都有**（服务端实测：src / text / role / title / line / via / whole …）。
   * 所以直接整对象合并：n.ref 打底（根节点要靠它），节点自身字段覆盖。
   * ⇒ 一次解决 src / line / text / role / title / via / whole，不再漏字段 ✓
   */
  var c = Object.assign({}, n.ref || {}, n);
  /*
   * ★★★ **补 src：节点的源文件挂在【节点自己】身上，不在 n.ref 里。**
   *
   * 用户 2026-10-16 报的：「1.3 事实层 → 保存到文件 → 写回失败：
   *   这个文件没在 project.json 的 md / files 里声明过，拒绝写入:」（冒号后面是空的）
   * 而且卡片头上写着「（无源文件 · 这个节点没有正文可写）」
   *
   * 根因：全页面**只有根节点**被塞了 ref（另一处 ref: p），
   * 节点/子层节点走 branch(n) → nodeEl(n)，n.ref 是 undefined
   * ⇒ c = {} ⇒ c.src 空 ⇒ 头上显示"无源文件" ✗
   * ⇒ 保存时 src: c.src 送出去也是空 ✗ ⇒ 宿主护栏拒绝写入 ✗
   *
   * **一处 bug、两个症状** ✓
   *
   * 而服务端给的节点**自己是有 src 的**（实测 /filmflow/state：
   *   {"no":"1.3","title":"事实层","src":"设定/事实层.md", …}）✓
   * 所以这里回填一下就行 —— c.src / c.line 是下游所有读取的唯一入口，
   * 补这一处，**显示和保存同时修好** ✓
   */
  document.getElementById('ct').textContent = (n.no ? n.no+' ' : '') + (n.title || '');
  var cm = n.isRoot ? '.film/project.json　(root)' : (c.src ? c.src + (c.line ? '　第 '+c.line+' 行' : '') : '（无源文件 · 这个节点没有正文可写）');
  document.getElementById('cm').textContent = cm;
  document.getElementById('crole').value = c.role || '';
  /*
   * ══ ★★ 条目节点（list 形态的一个条目）→ **每个字段一个框** ══
   *
   * 用户 2026-10-19：「每个节点两个框，一个是人物名，一个是人物的简单介绍，
   * 给人看，给人改的，一个人物新建一个节点。」
   *
   * 数据来源：\`c.doc.kind === 'item'\`（服务端在 buildContent 里为每个 list 条目建的，
   * 带 \`fields\`（声明）和 \`values\`（值））。
   * ⇒ 按 fields 逐个渲染：\`type: 'line'\` 用单行 input，其余用多行 textarea ✓
   * ⇒ 同时**藏起原始 markdown 那个大框**（它的内容会从这些框拼出来）✓
   */
  var boxHost = document.getElementById('cfields');
  var lab = document.getElementById('ctextlab');
  var ta = document.getElementById('ctext');
  boxHost.innerHTML = '';
  var isItem = !!(c.doc && c.doc.kind === 'item' && Array.isArray(c.doc.fields));
  if (isItem) {
    lab.style.display = 'none';
    ta.style.display = 'none';
    for (var fi = 0; fi < c.doc.fields.length; fi++) {
      var f = c.doc.fields[fi];
      var w = el('div');
      var lb = el('label', null, String(f.label || f.key));
      var val = String((c.doc.values && c.doc.values[f.key]) || '');
      var inp;
      if (String(f.type) === 'line') {
        inp = el('input');
        inp.value = val;
      } else {
        inp = el('textarea');
        inp.rows = 3;
        inp.value = val;
      }
      inp.setAttribute('data-field', String(f.key));
      inp.setAttribute('data-quote', f.quote ? '1' : '');
      inp.setAttribute('data-type', String(f.type || 'text'));
      inp.setAttribute('data-label', String(f.label || f.key));
      w.appendChild(lb);
      w.appendChild(inp);
      boxHost.appendChild(w);
    }
  } else {
    lab.style.display = '';
    ta.style.display = '';
  }
  document.getElementById('ctext').value = n.isRoot ? (c.note || '') : (c.text || '');
  document.getElementById('crole').disabled = !!n.isRoot;
  document.getElementById('ctext').disabled = !!n.isRoot;
  document.getElementById('csave').style.display = n.isRoot ? 'none' : '';
  document.getElementById('msg').textContent = '';
  document.getElementById('card').className = 'on';
  Array.prototype.forEach.call(document.querySelectorAll('.node.sel'), function(x){ x.className = x.className.replace(' sel',''); });
}
document.getElementById('cclose').onclick = function(){ document.getElementById('card').className=''; };
document.getElementById('csave').onclick = function(){
  var n = SEL; if (!n) return;
/*
   * ★★★ **整对象回填** —— 不再逐个字段打补丁。
   *
   * 这个坑我踩了三次：先只补 src（卡片头好了、正文还空），再补 line，第三次才发现
   * **text 也没补** ⇒ 卡片正文永远是空的 ✗（用户 2026-10-19 截图：agent 说"1.1 正文 867 字"，
   * 卡片里却是空白 ✗）
   *
   * 成因：全页面只有**根节点**被塞了 ref（ref: p），节点/子层节点走
   * branch(n) → nodeEl(n)，n.ref 是 undefined ⇒ c = {} ⇒ **所有字段都是空的** ✗
   *
   * 而节点自己**什么都有**（服务端实测：src / text / role / title / line / via / whole …）。
   * 所以直接整对象合并：n.ref 打底（根节点要靠它），节点自身字段覆盖。
   * ⇒ 一次解决 src / line / text / role / title / via / whole，不再漏字段 ✓
   */
  var c = Object.assign({}, n.ref || {}, n);
  /*
   * ★★★ 跟 openCard 里同一处回填 —— 少了这两行，"保存"送出去的 src 就是空的。
   *
   * 上轮我只修了 openCard 里的 c，于是：卡片头正确地显示出文件名 ✓，
   * 一点保存却仍然报「这个文件没在 project.json 的 md / files 里声明过，拒绝写入:」
   * （冒号后空）✗ —— 因为**保存处理器是另一个闭包，它自己又 n.ref || {} 了一遍** ✗
   *
   * 节点/子层节点没有 ref（全页面只有根节点有），src 挂在**节点自己**身上。
   */
  var msg = document.getElementById('msg'); msg.className=''; msg.textContent='保存中…';
  /*
   * ★ **条目节点：正文从字段框拼出来。**
   *
   * 用户 2026-10-19：「每个节点两个框…给人看，给人改的」
   * ⇒ 卡片上是独立的小框（姓名 / 简介…），保存时按该条目的格式拼回一段 markdown，
   *   连 itemTitle 一起发给宿主 —— 宿主按 ## 标题 定位、**只替换那一段** ✓
   *   （不整份重写文件，免得把别人手动写的部分冲掉）
   */
  var saveText = document.getElementById('ctext').value;
  var itemTitle = '';
  var fieldsBox = document.getElementById('cfields');
  if (c.doc && c.doc.kind === 'item' && fieldsBox && fieldsBox.children.length) {
    var L = [];
    var kids = fieldsBox.children;
    for (var bi = 0; bi < kids.length; bi++) {
      var inp = kids[bi].children[kids[bi].children.length - 1];
      var v = String((inp && inp.value) || '').trim();
      if (!v) continue;
      var lb = String(inp && inp.getAttribute && inp.getAttribute('data-label') || '').trim();
      var isQuote = !!(inp && inp.getAttribute && inp.getAttribute('data-quote'));
      var ftype = String((inp && inp.getAttribute && inp.getAttribute('data-type')) || 'text');
      if (ftype === 'line') L.push(isQuote && lb ? '> ' + lb + '：' + v : v);
      else L.push(v);
      L.push('');
    }
    saveText = L.join('\\n').trim();
    itemTitle = String((c.doc.values && c.doc.values.title) || c.title || n.title || '').trim();
  }
  post('/filmflow/edit', { root: ROOT, src: c.src, line: c.line, whole: !!c.whole,
      title: c.title, kind: n.kind, via: c.via, itemTitle: itemTitle,
      role: document.getElementById('crole').value, text: saveText })
    .then(function(){ msg.textContent='已写回 '+c.src; return load(); })
    .catch(function(e){ msg.className='err'; msg.textContent='写回失败：'+e.message; });
};
document.getElementById('reload').onclick = function(){ load(); };
document.getElementById('fit').onclick = function(){ fit(); };
function fit(){
  var st = document.getElementById('stage'), w = document.getElementById('world');
  var r = w.getBoundingClientRect(), s0 = VIEW.s;
  var bw = r.width/s0, bh = r.height/s0;
  var s = Math.min((st.clientWidth-50)/bw, (st.clientHeight-50)/bh, 1.2);
  VIEW.s = s; VIEW.x = 25; VIEW.y = 25; applyView();
}
/* 拖动 + 滚轮缩放 */
(function(){
  var st = document.getElementById('stage'), drag = null;
  st.addEventListener('mousedown', function(e){
    if (e.target.closest('#card')) return;
    drag = { x:e.clientX-VIEW.x, y:e.clientY-VIEW.y }; st.className='drag'; e.preventDefault();
  });
  window.addEventListener('mousemove', function(e){
    if (!drag) return; VIEW.x = e.clientX-drag.x; VIEW.y = e.clientY-drag.y; applyView();
  });
  window.addEventListener('mouseup', function(){ drag=null; st.className=''; });
  st.addEventListener('wheel', function(e){
    if (e.target.closest('#card')) return;
    e.preventDefault();
    var k = e.deltaY < 0 ? 1.1 : 1/1.1, ns = Math.max(.25, Math.min(2.5, VIEW.s*k));
    var r = st.getBoundingClientRect(), mx = e.clientX-r.left, my = e.clientY-r.top;
    VIEW.x = mx - (mx-VIEW.x)*(ns/VIEW.s); VIEW.y = my - (my-VIEW.y)*(ns/VIEW.s); VIEW.s = ns; applyView();
  }, {passive:false});
  st.addEventListener('mousedown', function(e){ if (e.target === st) document.getElementById('card').className=''; });
})();
function load(){
  return fetch('/filmflow/state').then(function(r){return r.json();}).then(function(j){
    S = j; draw();
  }).catch(function(e){
    /*
     * ★ 以前这里没有 catch ⇒ draw() 一抛就变成未处理的 rejection ⇒ **静默吞掉** ✗
     *   （实测：页面全白、标题还是 "…"、控制台什么都没报）
     * 现在：把错误送回宿主（/filmflow/diag），外面就能查到 ✓
     */
    try {
      fetch('/filmflow/diag', {method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ msg: 'canvas load/draw failed: ' + String((e && e.message) || e),
                               stack: String((e && e.stack) || ''), src: 'canvas.load' })}).catch(function(){});
    } catch (x) {}
    throw e;
  });
}
load();
/*
 * ★★ **轮询** —— 用户 2026-10-16 的第 2 条抱怨就是缺这个：
 *   「每发一句，都不知道它有没有思考好，需要一直手动点刷新。」
 *
 *   原来这一页**只在用户操作时** load() 一次（发送 / 保存 / 改授权 / 点刷新按钮），
 *   没有任何定时轮询 —— 所以 Agent 在后台想出来了，界面永远不知道。
 *
 *   现在：**空闲 1.5 秒一轮，Agent 在干活时 600 毫秒一轮** ——
 *   思考状态和它的输出基本是"跟着走"的。
 *   （真正的 token 级流式要 assistant/live-chunk，那是 API 层
 *    dsh-api-session-controller 发给官方前端的，插件这边够不着 ——
 *    所以这是**准实时**，不是逐字流。）
 */
var POLL_IDLE = 1500, POLL_BUSY = 600, pollTimer = null;
function schedulePoll(){
  if (pollTimer) clearTimeout(pollTimer);
  var busy = false;
  try {
    var p = (S && S.projects || []).filter(function(x){ return x.root === ROOT; })[0];
    busy = !!(p && p.agent && p.agent.busy);
  } catch (e) { /* ignore */ }
  pollTimer = setTimeout(function(){
    load().then(schedulePoll, schedulePoll);
  }, busy ? POLL_BUSY : POLL_IDLE);
}
schedulePoll();

/* ── 把自己报的错送回宿主 ────────────────────────────────────────────────
 *  页面空白的时候，浏览器控制台里的东西我在外面看不到 ⇒ 主动上报。
 */
window.addEventListener('error', function(ev){
  try {
    fetch('/filmflow/diag', {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({
        msg: String((ev && ev.message) || '') + '  @ ' + String((ev && ev.filename) || '') + ':' + String((ev && ev.lineno) || ''),
        stack: String((ev && ev.error && ev.error.stack) || ''),
        src: 'window.onerror'
      })
    }).catch(function(){});
  } catch (e) {}
});
window.addEventListener('unhandledrejection', function(ev){
  try {
    fetch('/filmflow/diag', {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ msg: 'unhandledrejection: ' + String((ev && ev.reason && ev.reason.message) || ev && ev.reason || ''), src: 'promise' })
    }).catch(function(){});
  } catch (e) {}
});

/* ── 独立版心跳 ──────────────────────────────────────────────────────────
 *  片场的独立进程靠它判断『还有人在看』：15 秒收不到就自己退出（关窗口 = 关服务）。
 *  DSH 插件版没有这个路由 ⇒ 先问 /filmflow/ping，不是 standalone 就完全不发。
 */
(function(){
  fetch('/filmflow/ping').then(function(r){ return r.json(); }).then(function(j){
    if (!j || j.plugin !== 'filmflow-standalone') return;
    var beat = function(){ fetch('/filmflow/keepalive', {method:'POST'}).catch(function(){}); };
    beat();
    setInterval(beat, 3000);
  }).catch(function(){});
})();
</script>



  </div>
</div>
</body></html>`;
}

/**
 * 每个项目的**消息流** —— 左侧 Agent 栏要显示的东西。
 *
 *   「你对它说过什么」+「插件对它说过什么」
 *
 * ⚠️ **读不到 Agent 的回复文本** —— 它自己的会话日志没有已知的读取接口。
 *    所以这一栏里**不会有它的回话**。它的产出（提案）显示在提案条上，
 *    那本来就是它该出现的地方。用户在栏里输入 → `followup` → 它干活 → 出提案。
 *
 * 内存里存，进程重启就清空（这些都是过程性信息，不值得落盘）。
 */
const agentFeed = new Map();

function pushFeed(root, who, text) {
  const k = String(root).toLowerCase();
  const a = agentFeed.get(k) || [];
  a.push({ at: new Date().toISOString(), who: String(who), text: String(text).slice(0, 4000) });
  while (a.length > 60) a.shift();
  agentFeed.set(k, a);
}

function readFeed(root) {
  return agentFeed.get(String(root).toLowerCase()) || [];
}

/**
 * 读这个项目的 agent 说过什么。
 *
 * ★ **2026-10-15 实测纠正**：我一开始以为"读不到 Agent 的回复文本"——
 *   那是没查到底。`dsh-session/lib/types/index.d.ts:303` 有：
 *
 *     deriveMessages(): Message[];      // Message = dsh-llm 的 UserMessage|AssistantMessage|…
 *
 *   `Message.content` 是 **`readonly ContentBlock[]`**（块数组，不是字符串），
 *   所以要把每块的文字拼起来。**块数组也是 `followup()` 要的形状** ——
 *   同一份类型定义两边都用。
 *
 * 全包在 try/catch 里：这是个探测性调用（`deriveMessages` 是新发现，
 * 运行时行为没验过），读不到就当作没有，不连累页面。
 */
function readAgentMessages(projectRoot, limit) {
  const rec = agentRuns.get(String(projectRoot).toLowerCase());
  if (!rec || !rec.handle || !rec.handle.agent) return [];
  try {
    const s = rec.handle.agent.session;
    if (!s || typeof s.deriveMessages !== 'function') return [];
    const msgs = s.deriveMessages();
    if (!Array.isArray(msgs)) return [];
    const out = [];
    for (const m of msgs) {
      const role = String((m && m.role) || '');
      // 只看对话双方；developer(工具增删) 和 tool(工具结果) 是噪音
      if (role !== 'assistant' && role !== 'user') continue;
      let text = '';
      let reasoning = '';
      const blocks = (m && m.content) || [];
      if (Array.isArray(blocks)) {
        for (const b of blocks) {
          if (!b) continue;
          /*
           * ★ **思考链和回答是两种不同的块** —— 必须分开收。
           *   证据：`dsh-llm/lib/types/assistant-stream.d.ts` 里有
           *   `reasoning-delta` / `reasoning-chunks`；`dsh-session` 的 assembler
           *   文档说 "open **text/reasoning** blocks with non-whitespace content, in stream order"。
           *
           *   原来我把所有块的 `.text` 拼在一起 → **思考链和回答混成一坨**，
           *   界面上就看不出哪句是"它在想"哪句是"它在答"。用户 2026-10-16 提的就是这个。
           *
           *   官方 UI（`dsh-client-ui-chat` 的 ReasoningRow）把思考渲染成
           *   `color: var(--dsw-alias-label-tertiary)` 的次要文字 —— 也就是 #81858c。
           */
          const t = String(b.type || '');
          const s = typeof b.text === 'string' ? b.text : typeof b.content === 'string' ? b.content : '';
          if (!s) continue;
          if (t === 'reasoning' || t === 'thinking' || /reason/i.test(t)) reasoning += s;
          else text += s;
        }
      }
      text = text.trim();
      reasoning = reasoning.trim();
      // 有回答就按回答算；只有思考也算一条（让用户看见它在想什么）
      if (!text && !reasoning) continue;
      out.push({ role, text: text.slice(0, 4000), reasoning: reasoning.slice(0, 6000) });
    }
    return out.slice(-(limit || 30));
  } catch {
    return [];
  }
}

/**
 * stages 缓存（2026-11-27）。键 = 声明文件集合的最新 mtime + 总字节数。
 * 为什么只缓存 stages：buildProject 里 agent / feed / agentMsgs 是活的，
 * 而读 md + 算过期才是每次 2–3 秒的开销。
 */
const STAGES_CACHE = new Map();
const STAGES_STAT = { hit: 0, miss: 0, lastMiss: '' };

/** 声明里所有会读到的文件（+ .film 下影响过期判定的几个）的指纹 */
function declStamp(root, decl) {
  let max = 0;
  let bytes = 0;
  const seen = new Set();
  const add = (abs) => {
    try {
      const st = statSync(abs);
      if (st.mtimeMs > max) max = st.mtimeMs;
      bytes += st.size;
    } catch { /* 没这个文件就不算 */ }
  };
  add(join(root, DECL));
  /* 只有 sync.json 会影响过期判定；units/generation 每次状态都可能被重写，算进来会让缓存永远失效 */
  add(join(root, '.film', 'sync.json'));
  /*
   * ★ 2026-12-09 修（用户截图：绑了图，分镜「素材」格一直空着，重启才好）：
   *
   * 这一层的 stamp 原来只算「声明 + sync.json + 各节点 md」。**绑定和媒体不在里面** ——
   * 于是只改了 refs.json（绑参考图、给元素写 shots）或 media.json（上传/生成图）时，
   * 整个 stages 从缓存里原样端出来：素材格、提示词、@图片N 全部是旧的，只有重启才刷新。
   * 这两个文件恰恰是"变了就必须重算"的东西，代价只有两次 stat，算进来。
   */
  add(join(root, '.film', 'refs.json'));
  add(join(root, '.film', 'media.json'));
  const walk = (list) => {
    for (const nd of list || []) {
      for (const md of [].concat(nd.md || [])) {
        const rel = String(md).replace(/\\/g, '/');
        if (seen.has(rel)) continue;
        seen.add(rel);
        add(join(root, ...rel.split('/')));
      }
      walk(nd.children);
      walk(nd.content);
    }
  };
  walk(decl && decl.stages);
  return max + ':' + bytes + ':' + seen.size;
}

function buildProject(projectRoot) {
  const declPath = join(projectRoot, DECL);

  if (!existsSync(declPath)) {
    return { ok: false, root: projectRoot, error: '找不到项目声明：' + declPath, stages: [] };
  }

  const { decl, error: parseError } = readDecl(declPath);
  if (parseError) {
    return { ok: false, root: projectRoot, error: parseError, stages: [] };
  }

  let stages = null;
  let error = '';
  const ckey = String(projectRoot).toLowerCase();
  const stamp = declStamp(projectRoot, decl);
  const hit = STAGES_CACHE.get(ckey);
  if (hit && hit.stamp === stamp) {
    try { stages = JSON.parse(hit.json); } catch { stages = null; }
  }
  if (stages) STAGES_STAT.hit++;
  else { STAGES_STAT.miss++; STAGES_STAT.lastMiss = projectRoot + ' ' + String(stamp).slice(0, 40); }
  if (!stages) {
    stages = [];
    try {
      stages = (Array.isArray(decl?.stages) ? decl.stages : []).map((s, i) =>
        buildStage(projectRoot, s, 's' + i, 'stages/' + i, '', 'root'),
      );
    } catch (e) {
      error = String((e && e.stack) || e);
    }

    // 依赖与过期（核心功能的「粗」层）。算不出来不算致命，只记错误。
    if (error === '') {
      try {
        // 先把依赖统一成 key（老数据写的是编号，兼容换成 key），再判过期
        resolveDepKeys(stages);
        markStale(stages, readSync(projectRoot));
        /* 只有在没出错时才缓存 —— 出错的那份别冻住 */
        try { STAGES_CACHE.set(ckey, { stamp, json: JSON.stringify(stages) }); } catch { /* 存不下就不存 */ }
      } catch (e) {
        error = '过期检测失败：' + String((e && e.message) || e);
      }
    }
  }

  /*
   * ★ 2026-11-15 修「我上传了音频，但 agent 看不到」。
   *
   * 现场：用户把 `唐老板声音.mp3` 放进「唐老板 音色」音频节点，画布上显示正常，
   * 但 agent 说「成片：还没有」。根因：`media.latest` **只在 `/filmflow/state` 路由里**
   * 由 `MEDIA.attachLatest(...)` 补上，而 agent 的工具走 `pickProjects → buildProject`，
   * 那条路上根本不补 ⇒ 所有媒体节点的"有没有成品/音频"对 agent 永远是空的。
   * 现在补在 buildProject 里：画布与工具读同一份，谁都不会再瞎。
   */
  try { MEDIA.attachLatest(projectRoot, stages); } catch { /* 补不上不影响其它字段 */ }

  return {
    ok: error === '',
    root: projectRoot,
    declPath,
    id: String(decl?.id ?? ''),
    title: String(decl?.title ?? decl?.id ?? projectRoot),
    error,
    // 这个项目的 agent 在不在跑（界面上那个「暂停」条要用）
    agent: agentStatusOf(projectRoot),
    // 待确认的提案数（画布上那个提案栏要用）
    pendingProposals: readProposals(projectRoot).filter((x) => x.status === 'pending').length,
    /* 剪辑节点开关（2026-12-04）：默认关，用户在「分镜脚本」的 ＋ 里打开才挂出来 */
    clip: decl?.clip === true,
    // 左侧 Agent 栏要显示的消息流
    feed: readFeed(projectRoot),
    // ★ Agent 自己说过什么（走 session.deriveMessages()）
    agentMsgs: readAgentMessages(projectRoot, 30),
    stages,
  };
}

/* ------------------------------------------------------------------ *
 * HTTP
 * ------------------------------------------------------------------ */

/** 发一段 JSON，禁缓存（状态要即时）。 */
/**
 * ★★ 写操作的闸门。返回 true = 放行；返回 false = 已经回过响应，调用方直接 return。
 *
 * 两道：
 *   ① `x-filmflow-token` 必须等于本进程的 WRITE_TOKEN（防 CSRF —— 跨域读不到页面就抄不到令牌）
 *   ② 带了 `Origin` 且不是本机 ⇒ 直接拒（双保险；curl 之类的无 Origin 请求靠令牌拦）
 */
function requireToken(req, res) {
  const h = (req && req.headers) || {};
  const tok = String(h['x-filmflow-token'] || '');
  if (tok !== WRITE_TOKEN) {
    sendJson(res, 403, {
      ok: false,
      error: '写操作需要令牌。请从画布/资产页发起（页面上会带上），不要直接 POST 这个地址。',
    });
    return false;
  }
  const origin = String(h['origin'] || '');
  if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin)) {
    sendJson(res, 403, { ok: false, error: '跨站写请求已拒绝：' + origin });
    return false;
  }
  LAST_WRITE_AT = Date.now();   // 写操作打点：state 的 stale-while-revalidate 靠它
  return true;
}

function sendJson(res, code, value, opts) {
  /* compact=true：大响应（state 3.6MB）不再缩进 —— 缩进白白多传 1.2MB，前端还要多解析 */
  const body = (opts && opts.compact) ? JSON.stringify(value) : JSON.stringify(value, null, 2);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/** GET/HEAD-only 守卫；不是就自己回 405 并返回 true。 */
function rejectNonGet(req, res) {
  if (req.method === 'GET' || req.method === 'HEAD') return false;
  res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET' });
  res.end('只支持 GET');
  return true;
}

/**
 * 读请求体（有上限）。读不到就返回空串，绝不抛。
 * @param req node:http 请求
 * @returns 请求体文本
 */
function readBody(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let over = false;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size <= max) chunks.push(c);
      else over = true;
    });
    req.on('end', () => {
      /*
       * 以前超限是**静默丢掉后面的块** ⇒ 调用方拿到半截 JSON ⇒ 报「Unterminated string」。
       * 现在明确报错，让调用方回 400 并说清多少 MB。
       */
      if (over) {
        reject(new Error('请求体太大（' + (size / 1048576).toFixed(1) + 'MB，上限 ' + (max / 1048576).toFixed(1) + 'MB）'));
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => resolve(''));
  });
}

/* ------------------------------------------------------------------ *
 * 插件入口
 * ------------------------------------------------------------------ */

/*
 * 会话文件的体量/最近写入时间 —— 会话历史列表里用来区分「哪条是你真正聊过的那条」（2026-11-03）。
 *
 * 只 stat，不解压：一条会话可能几十 MB，列表要能秒开。
 * 目录形如 %LOCALAPPDATA%\FilmFlow\dsh-home\sessions\--E-filmflow--\session-<uuid>\session.v4.jsonl.zstd，
 * 不同工作区目录名不同，所以逐个工作区目录找一遍（几十个目录，开销可忽略）。
 */
function sessionFileMeta(sessionId) {
  const id = String(sessionId || '').trim();
  if (!id) return null;
  const bases = [
    join(process.env.LOCALAPPDATA || '', 'FilmFlow', 'dsh-home', 'sessions'),
    join(process.env.APPDATA || '', 'FilmFlow', 'dsh-home', 'sessions'),
  ];
  for (const base of bases) {
    if (!base || !existsSync(base)) continue;
    let dirs = [];
    try { dirs = readdirSync(base); } catch { continue; }
    for (const d of dirs) {
      const f = join(base, d, id, 'session.v4.jsonl.zstd');
      try {
        if (!existsSync(f)) continue;
        const st = statSync(f);
        return { size: st.size, mtime: st.mtime.toISOString(), dir: d };
      } catch { /* 单个文件读不到不影响别的 */ }
    }
  }
  return null;
}

export function apply(ctx, config) {
  try { rotateTrace(); } catch { /* 忽略 */ }

  /*
   * ★ 规则表自检（2026-10-29）：菜单必须 ⊆ 法定、生成节点的父必须能当依赖。
   * 表写歪了不会崩，只会悄悄放行/多列一项，所以启动就打一行日志；
   * 真出问题在 `node tools/selftest.mjs` 里会红（它把这两条当断言）。
   */
  try {
    const warns = ruleWarnings();
    if (warns.length) {
      for (const w of warns) trace('[规则] ✗ ' + w);
    } else {
      trace('[规则] 层级表自检通过（菜单 ⊆ 法定，生成节点的父都能当依赖）');
    }
    /* 下位白名单（R57）：每个模板声明的下位必须存在、角色合法、与身份表一致 */
    const kidsWarns = childrenWarnings(readTemplates());
    if (kidsWarns.length) {
      for (const w of kidsWarns) trace('[规则] ✗ ' + w);
    } else {
      trace('[规则] 下位表自检通过（每个模板的 ＋ 菜单 = 落盘判据）');
    }
  } catch (e) {
    trace('[规则] 自检脚本本身出错：' + (e && e.message));
  }

  /*
   * ★ roots 的来源（按优先级）：
   *   ① 配置里的 roots 数组
   *   ② 环境变量 FILMFLOW_ROOTS（多个用 ; 隔开）
   * 为什么加 ②：打包后的 profile 里**不能用 !!js 生成数组** ——
   *   实测 YAMLException: unknown tag !!js（标量行，数组不行）。
   *   所以 profile 里干脆不写 roots，改由 spawn 时传环境变量 ✓
   */
  const envRoots = String(process.env.FILMFLOW_ROOTS || '')
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean);
  const roots = Array.isArray(config?.roots) && config.roots.length
    ? config.roots.map((p) => String(p)).filter(Boolean)
    : envRoots;
  /** 用户保存后自动叫醒这个项目的 agent？默认开 —— 这就是用户要的「随叫随到」。 */
  const autoWake = config?.autoAgent !== false;

  /*
   * ★★ **当前正在做的片**（2026-10-20，新架构必需）
   *
   * 片场现在就是**一个** dsh web 进程：左边一栏是官方对话，右边一块是画布。
   * 画布上有选片下拉 —— 用户选哪部片，agent 的四把工具就必须只认那部片。
   *
   * 不给这个状态会出什么事（已经踩过一次）：`pickProjects()` 拿不到 `want`
   * 就返回**全部项目**，于是问《测试2》的时候它把《新片》的人物一起端出来
   * —— 串台，而且是设计级的入口。
   *
   * 取值优先级：
   *   ① 用户在画布上点的（`POST /filmflow/select` 写这里）
   *   ② 启动时 `FILMFLOW_PROJECT`（一条快捷方式绑死一部片的情形）
   *   ③ 都没有 ⇒ 空 ⇒ `pickProjects` 会明确报错并列出可用项目，而不是瞎猜
   */
  let CURRENT = String(process.env.FILMFLOW_PROJECT || '').trim();
  CURRENT_MIRROR = CURRENT;   // ⇒ 模块级镜像，见 CURRENT_MIRROR 注释

  /*
   * ★★ 2026-11-03：**CURRENT 要落盘**。
   *
   * 从前它只在内存里 ⇒ 每次重启都回到空 ⇒ `/filmflow/state` 的 `current` 是空串
   * ⇒ 画布靠 `list[0]` 兜底、会话靠客户端 localStorage 兜底 —— **两边各猜一次**。
   * 现场就是这个：宿主把工具绑在 空白3，客户端把会话绑在 空白4 的会话上，
   * 用户在对话里按停止 ⇒ 停的是一条空闲会话 ⇒ 「停止键没用」。
   * ⇒ 认哪部片是**宿主的事实**，存下来，重启后照旧。
   */
  const currentFile = roots && roots[0] ? join(roots[0], '.filmflow-current.json') : '';
  if (!CURRENT && currentFile) {
    try {
      const j = JSON.parse(readFileSync(currentFile, 'utf8'));
      const r = String((j && j.root) || '').trim();
      if (r && existsSync(r)) {
        CURRENT = r;
        trace('当前项目（上次的）：' + CURRENT);
      }
    } catch { /* 没有就没有：等客户端 select 过来 */ }
  }
  const saveCurrent = () => {
    if (!currentFile) return;
    try {
      mkdirSync(join(roots[0]), { recursive: true });
      writeFileSync(currentFile, JSON.stringify({ root: CURRENT, at: new Date().toISOString() }, null, 2));
    } catch { /* 存不下不影响这一轮 */ }
  };

  /*
   * ★ 启动时生成写操作令牌（每个进程一个，重启就换）。
   *   嵌进两个页面，写操作必须带回它 —— 见 WRITE_TOKEN 的注释。
   */
  if (!WRITE_TOKEN) {
    try {
      WRITE_TOKEN = randomBytes(18).toString('base64url');
    } catch {
      WRITE_TOKEN = String(Date.now()) + String(Math.random()).slice(2);
    }
  }

  /*
   * ★ 把配置里的 preset 交给模块级函数用。
   *   模块级函数拿不到 `config`（那是 apply 的形参）—— v33 就是栽在这上面。
   */
  /*
   * 2026-10-28：默认用 preset-filmflow。文件读写与上网挂在 preset 的 plugins 里，
   * 不传 agentPreset 时它们不会进 agent 作用域（restrict 报 unknown 就是这么来的）。
   * 想回到"只有 8 把片场工具"的旧行为，把 agentPreset 显式配成空字符串即可。
   */
  AGENT_PRESET = String(config?.agentPreset ?? 'filmflow');
  PLUGIN_LOADED_AT = Date.now();
  // ★ 片场 Agent 的独立工作目录（见 AGENT_CWD 那段）—— 一片都不用搬
  try {
    AGENT_CWD = roots[0];   // ★ 2026-10-16：片场有了独立工作区（E:\filmflow），它就是 cwd
    //（原来是 join(roots[0], '.film-agent') —— 那个临时目录已完成使命）
    trace('agent cwd = ' + AGENT_CWD + '（它的 AGENTS.md 从这里读）');
  } catch (e) {
    trace('设 AGENT_CWD 失败: ' + String((e && e.message) || e));
  }
  // ★ 同步抓住 agents 服务 —— 异步回调里再取会 "inactive context"（实测过）
  AGENTS = ctx.agents;
  AGENT_PROVIDER = String(config?.agentProvider || 'deepseek-official');
  AGENT_MODEL = String(config?.agentModel || 'deepseek-flash');
  /*
   * 用户在「API 设置」里填的模型名优先于叠加层默认值。
   * baseURL 不在这里读 —— 那个是 DSH 的 llm provider 配置，改完要重启。
   */
  try {
    const u = readAgentApi();
    if (u && typeof u.model === 'string' && u.model.trim()) {
      AGENT_MODEL = u.model.trim();
      trace('agent model ← 用户配置：' + AGENT_MODEL);
    }
  } catch { /* 没配过就用默认 */ }
  trace(
    'agent 配置：preset=' + AGENT_PRESET + '　model=' + AGENT_PROVIDER + '/' + AGENT_MODEL + '　autoWake=' + autoWake,
  );

  const explicit = Array.isArray(config?.projects)
    ? config.projects.map((p) => String(p)).filter(Boolean)
    : [];

  /* 「规则里不许出现别的片名」那道兜底的名单（见 maskForeignNames）—— 先填一次，
     之后每次建 state 都会刷新（新建/删除项目立刻生效）。 */
  try {
    setKnownProjectNames(discoverProjects(roots, explicit));
  } catch { /* 扫不到就等 state 那次 */ }

  /*
   * ★ 旧片层级迁移（R47）：只处理还没打过 `.film/structure-v2.json` 的片子。
   * 用户 2026-10-28：「旧片违规的全都改，现在的旧片全都是测试用途的，没有成本」。
   */
  try {
    const migrated = migrateAllProjects(roots, explicit);
    const changed = migrated.filter((r) => r && r.ok && r.changed);
    if (changed.length) trace('[迁移] 完成：' + changed.length + ' 部片有改动');
  } catch (e) {
    trace('[迁移] 整体失败：' + String((e && e.stack) || e));
  }
  /* 角色库：老卡（四个字段）→ 角色.md（2026-12-08 用户：库里交互要和画布一致） */
  try {
    const n = migrateCards();
    if (n) trace('[角色库] 已把 ' + n + ' 张老卡迁到 角色.md');
  } catch (e) {
    trace('[角色库] 迁移失败：' + String((e && e.stack) || e));
  }

  trace(
    'apply() 进入; ctx.webServer=' + typeof (() => { try { return ctx?.get('webServer'); } catch { return null; } })() +
      '; roots=' + roots.length + '; explicit=' + explicit.length,
  );
  for (const r of roots) trace('  root: ' + r + '  存在=' + existsSync(r));

  /*
   * ── 探针：插件能不能注册"模型可见的工具" ──────────────────────────
   *
   * 这是"插件 ↔ Agent 协作"的主路候选。为什么重要：
   *   · 客户端那条（`remote.commands.execute`）是**推**，只有用户点按钮才触发，
   *     帮不了一个已经在干活的 Agent。
   *   · 宿主注册工具是**拉**，Agent 干到一半想知道"1.3 要什么格式"就能自己调。
   *
   * 已知：`piano-practice` 用了 `inject: ['tools']`，说明服务大概率存在，
   * 但 **API 我完全不知道** —— 所以先探，不先写实现。
   *
   * ⚠️ 现在是走 inject 拿到的（`export const inject = ['webServer','tools']`），
   *    所以这次应该能读到真的 API。上一版没 inject，报的是
   *    `cannot get property "tools" without inject` —— 那条错误本身就是"名字对"的证据。
   */
  try {
    const t = ctx?.tools;
    const proto = t ? Object.getOwnPropertyNames(Object.getPrototypeOf(t)) : [];
    trace(
      '[工具探针] ' +
        JSON.stringify({
          hasTools: !!t,
          keys: t ? Object.keys(t).slice(0, 60) : [],
          proto: proto.slice(0, 60),
          candidates: t
            ? ['register', 'registerTool', 'add', 'define', 'tool', 'create', 'list', 'get'].filter(
                (k) => typeof t[k] === 'function',
              )
            : [],
        }),
    );
  } catch (e) {
    trace('[工具探针] 读 ctx.tools 抛了：' + String((e && e.message) || e));
  }

  /*
   * ── 探针：插件能不能**自己起一个 agent run** ────────────────────────
   *
   * 为什么要探这个：用户要的是「一个独立的 Agent，既能传统对话、也能驱动画布，
   * 不依赖原厂会话」。而这套东西的机制死结是「谁给 Agent 回合」。
   * 如果插件能自己 createAgent，触发器就在插件手里，死结自解。
   *
   * 类型声明里已经读到（dsh-agent / dsh-agent-loop）：
   *   · AgentFactory.createAgent(ownerCtx, options) → Promise<AgentHandle>
   *   · options.setup(agentCtx) 里可以注册 **scoped tools / prompt sections /
   *     restrict()** —— 也就是说"定制系统提示词 + 限定工具集"都能做到
   *   · ownerCtx 决定**作用域归属**（"carrying the create() caller's fiber and scope"）
   * 但那是 E2（读文档），这里要的是 E1（跑起来看）。
   */
  try {
    const A = ctx.agents;
    const proto = A ? Object.getOwnPropertyNames(Object.getPrototypeOf(A)) : [];
    trace(
      '[agent 探针] ' +
        JSON.stringify({
          has: !!A,
          keys: A ? Object.keys(A).filter((k) => k[0] !== '_').slice(0, 40) : [],
          proto: proto.filter((k) => k !== 'constructor').slice(0, 40),
          createAgent: A ? typeof A.createAgent : 'n/a',
          create: A ? typeof A.create : 'n/a',
        }),
    );
  } catch (e) {
    trace('[agent 探针] 读 ctx.agents 抛了：' + String((e && e.message) || e));
  }
  /*
   * ══ agent 实验（阶段 B 的第一步：只验能不能跑，不做功能）════════════
   *
   * 为什么先做这个而不是先做 UI（用户 2026-10-15 纠正，他是对的）：
   *   独立页面是**零信息增量**的活 —— 搬位置、放大。而全部未知都在这儿：
   *     · 插件的 fiber 起不起得来 createAgent？
   *     · setup(agentCtx) 真能拿到吗？restrict() 真挡得住 bash 吗？
   *     · followup() 送一句话，回复从哪儿收？
   *   先做 UI = 围着假设搭壳。跑不通，壳全废。
   *
   * 只验四件事，一个字节的功能都不做：
   *   ① factory 拿得到吗（requireFactory / .factory）
   *   ② createAgent 起得来吗（用 config 里的开关，别每次启动都跑）
   *   ③ setup(agentCtx) 给到什么（prompt / tools / restrict 是不是真在）
   *   ④ followup 之后有没有回复进来（听 session 事件或看 whenIdle 之后的状态）
   *
   * ⚠️ 只在 config.probeAgent === true 时跑 —— 它要花真 token。
   */
  if (config?.probeAgent === true) {
    const seen = [];
    const say = (m) => {
      seen.push(m);
      trace('[agent 实验] ' + m);
    };
    try {
      const reg = ctx.agents;
      say('registry 有 requireFactory = ' + typeof reg.requireFactory + ' / .factory = ' + typeof reg.factory);
      const fac = typeof reg.requireFactory === 'function' ? reg.requireFactory() : reg.factory;
      say('factory = ' + typeof fac + ' / createAgent = ' + (fac ? typeof fac.createAgent : 'n/a'));
      /*
       * ⚠️ 实测（2026-10-15）：`requireFactory()` 返回一个 object，但它的
       *    `createAgent` 是 **undefined** —— 那个带 `setup(agentCtx)` 的接口
       *    **不在 ctx.agents 暴露的 factory 上**。
       *    而 `ctx.agents.create` 是函数，签名 `create(id, AgentOptions, meta)`，
       *    偏偏 `AgentOptions` 只有 provider/model/reasoningEffort/maxTokens —— 没有 setup。
       *    所以这一轮先把 factory 的**真实方法表** dump 出来，找 setup 到底从哪进。
       */
      try {
        say('factory 自有键: ' + Object.keys(fac).filter((k) => k[0] !== '_').slice(0, 40).join(','));
        const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(fac));
        say('factory 原型方法: ' + proto.filter((k) => k !== 'constructor').slice(0, 60).join(','));
        say('registry 自有键: ' + Object.keys(reg).filter((k) => k[0] !== '_').slice(0, 40).join(','));
        say(
          'factory 关键方法: ' +
            ['createAgent', 'create', 'setup', 'withSetup']
              .map((k) => {
                let t = 'n/a';
                try {
                  t = typeof fac[k];
                } catch (e) {
                  t = 'throw:' + String(e.message).slice(0, 30);
                }
                return k + '=' + t;
              })
              .join(' '),
        );
      } catch (e) {
        say('dump factory 抛: ' + String(e.message));
      }
      /*
       * ★ 实测（2026-10-15）：requireFactory() 返回的是 **cordis 的追踪代理** ——
       *   自有键只有 `target`，原型上只有 Object.prototype 那一套，所有业务方法
       *   都读成 undefined。真对象在 **`.target`** 后面。
       *   （追踪代理会记录"这个插件读了哪些属性"，用来算依赖 —— 所以方法名读不到。）
       *   下面把 target 也 dump 一遍，找 setup 到底从哪进。
       */
      try {
        const real = fac && fac.target ? fac.target : null;
        say('fac.target = ' + typeof real);
        if (real) {
          say('  target 自有键: ' + Object.keys(real).filter((k) => k[0] !== '_').slice(0, 50).join(','));
          const p2 = Object.getOwnPropertyNames(Object.getPrototypeOf(real));
          say('  target 原型方法: ' + p2.filter((k) => k !== 'constructor').slice(0, 70).join(','));
          say(
            '  target 关键方法: ' +
              ['createAgent', 'create', 'setup', 'withSetup', 'resume']
                .map((k) => {
                  let t = 'n/a';
                  try {
                    t = typeof real[k];
                  } catch (e) {
                    t = 'throw';
                  }
                  return k + '=' + t;
                })
                .join(' '),
          );
        }
      } catch (e) {
        say('dump target 抛: ' + String(e.message));
      }

      /*
       * ★★ 真正调一次 createAgent —— 前面的 dump 只证明"方法在"，
       *     这一步才证明"调得通、setup 会被调到"。
       *
       * 关键：走 **`.target`**（cordis 追踪代理后面的真对象）。
       *
       * 不调 followup —— 那会花真 token。createAgent 本身只是建 agent，
       * 发消息才触发模型调用。验完立刻 dispose，不留一个空跑的 agent。
       */
      try {
        const realFac = fac && fac.target ? fac.target : null;
        if (realFac && typeof realFac.createAgent === 'function') {
          const sid = 'filmflow-probe-' + Date.now();
          say('★★ 开始真的 createAgent, sessionId = ' + sid);
          realFac
            .createAgent(ctx, {
              sessionId: sid,
              meta: { cwd: roots[0] },
              agentOptions: {},
              setup(agentCtx) {
                say('★★★ setup 被调到了！agentCtx = ' + typeof agentCtx);
                try {
                  say('  agentCtx 顶层键: ' + Object.keys(agentCtx).slice(0, 40).join(','));
                } catch (e) {
                  say('  读 agentCtx 键抛: ' + String(e.message));
                }
                for (const k of ['prompt', 'tools', 'systemPrompt', 'session', 'agent', 'llm']) {
                  try {
                    say('  agentCtx.' + k + ' = ' + typeof agentCtx[k]);
                  } catch (e) {
                    say('  agentCtx.' + k + ' 抛: ' + String(e.message));
                  }
                }
                try {
                  if (agentCtx.tools && typeof agentCtx.tools.restrict === 'function') {
                    agentCtx.tools.restrict({ deny: ['bash', 'pwsh'] });
                    say('★★ restrict({deny:[bash,pwsh]}) 调用成功（能不能真挡住，另行验）');
                  } else {
                    say('  agentCtx.tools.restrict 不可用');
                  }
                } catch (e) {
                  say('  restrict 抛: ' + String(e.message));
                }
              },
            })
            .then((h) => {
              say('★★★ createAgent 成功！handle 键 = ' + Object.keys(h).join(','));
              say('  agent = ' + typeof h.agent);
              try {
                say('  status = ' + JSON.stringify(h.agent && h.agent.status));
              } catch (e) {
                say('  读 status 抛');
              }
              say(
                '  followup=' +
                  typeof (h.agent && h.agent.followup) +
                  ' cancel=' +
                  typeof (h.agent && h.agent.cancel) +
                  ' whenIdle=' +
                  typeof (h.agent && h.agent.whenIdle) +
                  ' inbox=' +
                  typeof (h.agent && h.agent.inbox),
              );
              return typeof h.dispose === 'function' ? h.dispose() : null;
            })
            .then(() => say('  已 dispose（不留空跑的 agent）'))
            .catch((e) => say('✗ createAgent 抛: ' + String((e && e.stack) || e)));
        } else {
          say('✗ target.createAgent 不是函数，调用这一步跳过');
        }
      } catch (e) {
        say('✗ createAgent 实验外层抛: ' + String((e && e.stack) || e));
      }
      if (fac && typeof fac.createAgent === 'function') {
        const sid = 'filmflow-probe-' + Date.now();
        say('开始 createAgent, sessionId = ' + sid);
        fac
          .createAgent(ctx, {
            sessionId: sid,
            meta: { cwd: roots[0] },
            agentOptions: {},
            setup(agentCtx) {
              say('★ setup 被调到了，agentCtx = ' + typeof agentCtx);
              try {
                say('agentCtx 顶层键: ' + Object.keys(agentCtx).slice(0, 40).join(','));
              } catch (e) {
                say('读 agentCtx 键抛: ' + String(e.message));
              }
              for (const k of ['prompt', 'tools', 'systemPrompt', 'session', 'agent']) {
                try {
                  say('  agentCtx.' + k + ' = ' + typeof agentCtx[k]);
                } catch (e) {
                  say('  agentCtx.' + k + ' 抛: ' + String(e.message));
                }
              }
              try {
                if (agentCtx.tools && typeof agentCtx.tools.restrict === 'function') {
                  agentCtx.tools.restrict({ deny: ['bash', 'pwsh'] });
                  say('★ restrict({deny:[bash,pwsh]}) 调用成功（能不能真挡住还没验）');
                } else {
                  say('agentCtx.tools.restrict 不可用');
                }
              } catch (e) {
                say('restrict 抛: ' + String(e.message));
              }
            },
          })
          .then((h) => {
            say('★★ createAgent 成功！handle 键 = ' + Object.keys(h).join(','));
            say('  agent = ' + typeof h.agent + ' / status = ' + JSON.stringify(h.agent && h.agent.status));
            say('  agent.ctx = ' + typeof (h.agent && h.agent.ctx) + ' / followup = ' + typeof (h.agent && h.agent.followup));
            say('  session = ' + typeof (h.agent && h.agent.session));
            return h;
          })
          .catch((e) => say('✗ createAgent 抛了: ' + String((e && e.stack) || e)));
      }
    } catch (e) {
      say('✗ 实验外层抛了: ' + String((e && e.stack) || e));
    }
  }

  if (!ctx || typeof ctx.effect !== 'function') {
    trace('中止：ctx.effect 不是函数');
    return;
  }
  /*
   * ══ ★★ 在 agent 作用域里自绑工具集（独立版 / headless 形态）══
   *
   * 发现（2026-10-20 实测）：`dsh --profile headless` 里 agent 拿到的是**核心默认工具**
   * （read / write / edit / glob / grep / pwsh / working_directory / read_image）——
   * 它们来自 `dsh-base`，**不受 agent preset 的 `plugins` 列表影响** ✗
   * ⇒ 用户要的「能力限制死」在这个形态下**不成立** ✗（它能 pwsh 改任意文件）
   *
   * 真正的闸门是 `ctx.tools.restrict()` —— 而它必须在 **agent 作用域** 调。
   * 本插件被 preset 加载时，`ctx` 就是 agent 作用域 ✓
   * 判据：**没有 webServer 服务** ⇒ 不是 profile 级（web 里一定有）
   * ⇒ 这时把可见工具**限定成四把片场工具**，核心工具全部挡掉 ✓
   */
  const webServer = (() => {
    /*
     * 先看 `ctx.webServer`（DSH 的正常形态，也是自测脚本里假 ctx 的形态），
     * 再退回 `ctx.get('webServer')`（不注入时的惰性获取）。
     * ⚠️ 顺序不能反：自测的假 ctx 没有 `get` 方法，反了就是"路由一个都没注册" ✗
     */
    try {
      if (ctx.webServer && typeof ctx.webServer.register === 'function') return ctx.webServer;
    } catch {
      /* 忽略 */
    }
    try {
      const real = ctx.get('webServer');
      if (real && typeof real.register === 'function') return real;
    } catch {
      /* 没这个服务 */
    }
    /*
     * ★★ **没有 webServer 时给一个空壳** —— 这是让插件在 headless 里也能用的关键。
     *
     * 2026-10-20 实测（`C:\Users\PC\.dsh\filmflow-trace.log`）：
     *     apply() 进入; ctx.webServer=undefined
     *     中止：webServer.register 不可用
     * ⇒ **早退把后面的四个工具注册全跳过了** ✗ ⇒ headless 的 agent 拿不到片场工具 ✗
     *
     * 现在：register 变成无操作（返回空 disposer）⇒ 13 个路由在这里等于不存在，
     * 但代码**继续往下走**，四个工具照常注册 ✓✓✓
     * （headless 本来就不需要 HTTP 路由 —— 画布是独立进程那边的事）
     */
    return { register: () => () => {} };
  })();
  const isAgentScope = !webServer;
  if (isAgentScope && ctx.tools && typeof ctx.tools.restrict === 'function') {
    try {
      /*
       * 2026-10-28：用户要求 agent 保留**上网**与**读写文件**，但要挡掉 shell 与跨片/跨会话能力。
       * 全量名单见下面 AGENT_ALLOWED_TOOLS；这里只放列表里确实起了作用的那几把。
       */
      ctx.tools.restrict({ allow: ['filmflow_board', 'filmflow_node', 'filmflow_propose', 'filmflow_sync'] });
      trace('★★ agent 作用域：已把可见工具限定成四把片场工具');
    } catch (e) {
      trace('★★ restrict 失败: ' + String((e && e.message) || e));
    }
  }
  // （早退已删除 —— 见上面 webServer 空壳的注释）

  /** 每次请求现发现 + 现算，所以加文件、改声明、建新片都只需刷新。 */
  /* 迁移检查的缓存：文件没变就别再解析一遍（2026-11-10 片库慢） */
  const MIG_STAMP = new Map();
  const migKey = (root) => {
    try {
      const a = statSync(join(root, DECL)).mtimeMs;
      let b = 0;
      try { b = statSync(join(root, '工艺', '分镜脚本.md')).mtimeMs; } catch { /* 没有就没有 */ }
      let c = 0;
      try { c = statSync(TEMPLATES).mtimeMs; } catch { /* 忽略 */ }
      return a + '|' + b + '|' + c;
    } catch { return '0'; }
  };

  /*
   * 全量 state 的**短缓存 + 并发合并**（2026-11-10）。
   *
   * 现场：一次 currentState() 实测 2.3–3.1 秒（19 个项目、每项目要解析 md/refs/gen 并算过期）。
   * 画布每 2.5 秒轮询一次、片库每 3 秒一次 ⇒ 请求排队，连 /filmflow/token（60 字节）
   * 都要 3 秒才回，界面就是"片库一直转圈"。这里：
   *   · 800ms 内复用同一份结果（轮询本来就不需要毫秒级新鲜）
   *   · 正在算的时候后来的请求直接**等同一个 promise**，不再各自算一遍
   * 任何写操作之后最多 800ms 就能看到新状态，肉眼无感。
   */
  /* ttl 2s → 5s（2026-12-03）：一次全量重建 0.4–2.7 秒，2 秒就过期等于一直重建。
   * 界面靠 /filmflow/rev 判断"有没有变"，这里的缓存只兜底，不必这么短。 */
  const STATE_CACHE = { at: 0, value: null, building: null, ttl: 5000 };
  /**
   * 最近一次写操作的时刻（2026-11-26）。
   *
   * 全量 state 现在要 5–6 秒（24 个项目、2.4MB），而画布每 2 秒轮询一次 ——
   * 缓存一过 2 秒就得再等一次完整构建，界面一直转圈。规则：
   *   · 刚写过（1.5 秒内）⇒ 等新结果（不能让你刚改的东西看不见）；
   *   · 闲着 ⇒ 先返回上一次的结果，后台重建（最多旧一轮）。
   * 写操作全要过 requireToken，在那里打点就够，不必改每一条路由。
   */
  /**
   * @param {{fresh?: boolean}} [opts] - fresh=true 跳过 2 秒缓存（自测与排障用：
   *   写完立刻读 state 时，缓存会把旧结果还给你，selftest 里连着几条断言就是这么假失败的）
   */
  /**
   * 重建全量 state（同一时刻只跑一份，后来的复用同一个 promise）。
   * @returns {Promise<object>}
   */
  function rebuildState() {
    if (STATE_CACHE.building) return STATE_CACHE.building;
    STATE_CACHE.building = Promise.resolve().then(() => {
      try {
        const v = currentState();
        STATE_CACHE.value = v;
        STATE_CACHE.at = Date.now();
        return v;
      } finally {
        STATE_CACHE.building = null;
      }
    });
    return STATE_CACHE.building;
  }

  function currentStateCached(opts = {}) {
    const now = Date.now();
    if (!opts.fresh) {
      if (STATE_CACHE.value && now - STATE_CACHE.at < STATE_CACHE.ttl) return STATE_CACHE.value;
      /*
       * ★ 2026-12-03 修（用户：「进一个项目加载的好慢」）：
       *
       * 现场实测（25 个片）：一次全量重建 **0.4–2.7 秒**、响应 2.5MB；
       * 而这里原来写着 `if (STATE_CACHE.building) return STATE_CACHE.building;`
       * ——**只要后台正在重建，下一个读请求就排在它后面等**。
       * 用户点进片的那一下如果正好撞上重建，就是干等 2 秒多，体感"进项目很慢"。
       *
       * 现在：手里有旧值就先给旧值（最多旧一轮，肉眼无感），绝不让读请求去等重建。
       * 只有"刚写过（1.5 秒内）"和"手里一份都没有（冷启动）"才等 —— 那两种情况下
       * 旧值要么会骗人，要么根本不存在。
       */
      if (STATE_CACHE.value && now - LAST_WRITE_AT > 1500) {
        void rebuildState();
        return STATE_CACHE.value;
      }
      if (STATE_CACHE.value) {
        /* 刚写过：给旧值会让人以为改动丢了 ⇒ 这次等真的新结果 */
        return rebuildState();
      }
      return rebuildState();
    }
    return rebuildState();
  }

  /** 片库只需要这一小撮字段：不解析 md、不算过期、不跑迁移。 */
  function currentStateLight() {
    const out = { ok: true, light: true, generatedAt: new Date().toISOString(), roots, current: CURRENT, projects: [] };
    let list = [];
    try { list = discoverProjects(roots, explicit); } catch (e) {
      out.error = '发现项目失败：' + String((e && e.message) || e);
      return out;
    }
    for (const root of list) {
      try {
        const { decl } = readDecl(join(root, DECL));
        if (decl && decl.hidden === true) continue;
        out.projects.push({
          ok: true,
          root,
          id: String((decl && decl.id) || ''),
          title: String((decl && decl.title) || root.split(/[\\/]/).pop() || ''),
          stageCount: Array.isArray(decl && decl.stages) ? decl.stages.length : 0,
          note: String((decl && decl.note) || '').split('\n')[0],
        });
      } catch (e) {
        out.projects.push({ ok: false, root, error: String((e && e.message) || e), stageCount: 0 });
      }
    }
    out.projects.sort((a, b) => stampOfProject(b.root) - stampOfProject(a.root));
    return out;
  }

  /**
   * 片子的"创建时间"——排序用（新片排最前，2026-10-23 用户定）。
   * 全量 state 和轻量 state **必须用同一个**，否则切进片库时顺序会跳
   * （2026-11-10 用户报"顺序貌似变了"：轻量接口当时按路径字母排的）。
   */
  function stampOfProject(root) {
    try {
      const st = statSync(join(root, '.film', 'project.json'));
      return st.birthtimeMs || st.mtimeMs || 0;
    } catch { return 0; }
  }

/**
 * 项目迁移（2026-11-27）：表结构升级 / 内联列与指令同步 / 旧生成节点搬成表行。
 *
 * 为什么从读接口挪出来：这段会**写盘**（project.json、storyboard-v3、genrows-v3），
 * 而它原来挂在每次 GET /filmflow/state 上 —— 读一个状态在改文件，还会让 stages
 * 缓存永远失效（测试4 每轮被重写一次，单项目 600ms）。现在只在启动后跑一遍，
 * MIG_STAMP 保证同一个版本不会重复迁移。
 */
function migrateProjectOnce(root) {
  	/* 分镜表列升级 + 内联声明同步（2026-11-03：**每次建 state 都跑**）。
  	 * 规则（列、doctrine）会一直演进，只在"第一次"同步就等于让它过期；
  	 * 代价只是读一遍 project.json 比字符串，而 buildProject 本来就把所有 md 读了一遍。 */
  	try {
  		const stamp = migKey(root);
  		if (MIG_STAMP.get(root) === stamp) throw { ffSkipMig: true };
  		MIG_STAMP.set(root, stamp);
  		const d0 = readDecl(join(root, DECL)).decl;
  		const mr = migrateStoryboardTable(root, d0);
  		/* 老片子的内联列/内联指令跟着换 */
  		if (mr.declChanged) {
  			try {
  				writeFileSync(join(root, '.film', 'project.json.bak-' + Date.now().toString(36)), readFileSync(join(root, DECL)));
  			} catch { /* 备份失败也照写，下面有 trace */ }
  			writeFileSync(join(root, DECL), JSON.stringify(d0, null, 2) + '\n', 'utf8');
  			trace('[分镜表升级] ' + root + ' 声明已同步（内联列/指令）' + (mr.doctrineSynced ? '，指令 ' + mr.doctrineSynced + ' 处' : ''));
  		}
  		if (mr.changed) {
  			try {
  				writeFileSync(join(root, '.film', 'storyboard-v3.json'), JSON.stringify({ at: new Date().toISOString(), ...mr }, null, 2) + '\n', 'utf8');
  			} catch { /* 标记写不下不影响这轮 */ }
  		}
  		/* 旧式生成节点 → 表行（自己一个标记，别跟表头升级混在一起） */
  		try {
  			const gmFile = join(root, '.film', 'genrows-v3.json');
  			if (!existsSync(gmFile)) {
  				const d1 = readDecl(join(root, DECL)).decl;
  				const gm = migrateGenNodesToRows(root, d1);
  				if (gm.moved) writeFileSync(join(root, DECL), JSON.stringify(d1, null, 2) + '\n', 'utf8');
  				writeFileSync(gmFile, JSON.stringify({ at: new Date().toISOString(), ...gm }, null, 2) + '\n', 'utf8');
  				if (gm.moved) trace('[生成节点→表行] ' + root + ' 搬了 ' + gm.moved + ' 个，留着 ' + gm.kept + ' 个');
  			}
  		} catch (e) {
  			trace('[生成节点→表行] 跳过：' + String((e && e.message) || e));
  		}
  } catch (e) {
  	if (!(e && e.ffSkipMig)) trace('[分镜表升级] 跳过：' + String((e && e.message) || e));
  }
}

  function currentState() {
    SEED_ONCE.clear();   /* 每次请求只播一次元素（见 refsForUnit） */
    const out = { ok: true, generatedAt: new Date().toISOString(), roots, current: CURRENT, projects: [] };
    /* 计时（2026-11-10 用户：「为什么每次到片库界面都要加载很久」）—— 只记慢的，正常时一个字都不打 */
    const T0 = Date.now();
    const COST = { build: 0, media: 0, migrate: 0 };
    for (const k of Object.keys(ST_PROF)) ST_PROF[k] = 0;
    let slowest = { title: '', ms: 0 };

    let roots0 = [];
    try {
      roots0 = discoverProjects(roots, explicit);
      /* 「规则里不许出现别的片名」这道兜底要知道有哪些片名（见 maskForeignNames） */
      setKnownProjectNames(roots0);
    } catch (e) {
      out.error = '发现项目失败：' + String((e && e.message) || e);
      return out;
    }

    for (const root of roots0) {
      const pT0 = Date.now();
      try {
        const p = buildProject(root);
        COST.build += Date.now() - pT0;
        /*
         * 唯一板块已经在片里 ⇒ 菜单里不再列（2026-12-08 用户：「不应该允许重复建立某个模块」）。
         * 落盘校验已经会拒（placementIssue），这里只是让「＋」菜单干净：没有可重复点的项。
         */
        try {
          const present = new Set();
          const walkT = (l) => { for (const n of l || []) { if (n && n.template) present.add(String(n.template)); walkT(n && n.children); } };
          walkT(p.stages || []);
          const strip = (ids) => (Array.isArray(ids) ? ids.filter((x) => !(isUniqueTemplate(x) && present.has(String(x)))) : ids);
          const walkC = (l) => { for (const n of l || []) { if (n) n.canAdd = strip(n.canAdd); walkC(n && n.children); } };
          walkC(p.stages || []);
          p.rootCanAdd = strip(rootCanAddTemplates(readTemplates()));
        } catch { /* 菜单过滤失败不影响主流程：落盘那层仍会拒 */ }
        // 声明里写 hidden: true 就不列出来。比改全局配置合理 —— 局部决定。
        let hidden = false;
        if (existsSync(join(root, DECL))) {
          const { decl } = readDecl(join(root, DECL));
          hidden = decl?.hidden === true;
        }
        if (!hidden) {
          /*
           * 媒体节点：把「该节点最新的一条素材 + 当前任务状态」补进去。
           * 用户定的：画布上一个节点只展示**最新**生成的素材（历史都在素材库里）。
           */
          const pM0 = Date.now();
          try {
            stProf('attachLatest', () => MEDIA.attachLatest(root, p.stages || []));
            stProf('rowGen', () => attachRowGen(root, p.stages || []));
            COST.media += Date.now() - pM0;
            const pMs = Date.now() - pT0;
            if (pMs > slowest.ms) slowest = { title: String(p.title || root), ms: pMs };
          } catch (e) {
            trace('[媒体] 补 latest 失败：' + String((e && e.message) || e));
          }
          out.projects.push(p);
        }
      } catch (e) {
        out.projects.push({ ok: false, root, error: String((e && e.stack) || e), stages: [] });
      }
    }
    /*
     * 新项目排最前（用户 2026-10-23）。
     * 排序依据：`.film/project.json` 的创建时间（没有就退到文件 mtime）——
     * 这样**新建的片一定在最前面**，老片之间保持相对顺序不变。
     */
    /* 排序规则必须和轻量接口**完全一致**（同一个函数），否则切进片库顺序会跳 */
    out.projects.sort((a, b) => stampOfProject(b.root) - stampOfProject(a.root));
    const total = Date.now() - T0;
    if (total > 1500) {
      /* 明细只在诊断时看，但一直留着 —— 下次再有人问"哪里慢"不用重新加计时 */
      const prof = Object.entries(ST_PROF).filter(([, v]) => v > 0).map(([k, v]) => k + '=' + v + 'ms').join('，');
      trace('[state 慢] 总 ' + total + 'ms：buildProject ' + COST.build + 'ms，媒体/迁移 ' + COST.media
        + 'ms，最慢的项目「' + slowest.title + '」' + slowest.ms + 'ms，项目 ' + out.projects.length + ' 个，'
        + '响应约 ' + Math.round(JSON.stringify(out).length / 1024) + 'KB'
        + (prof ? '\n   明细：' + prof : ''));
    }
    return out;
  }

  /*
   * ══ 页面心跳 + 空闲自退 ═══════════════════════════════════════════════
   *
   * 用户 2026-10-20 的要求：「双击一个快捷方式即开前端 + 启动服务；
   * **关掉前端，服务也自己停**。」
   *
   * 为什么不用"端口有没有连接"来判断：
   *   dsh 只是被浏览器连过一次，断开之后进程照旧活着 —— 关掉窗口它不会退。
   *
   * 为什么不用"精确的断开事件"：
   *   `connection` 服务没有对外暴露"最后一个客户端走了"的事件（查过 d.ts）。
   *   硬去 hook 它的内部 Peer 表，等于把自己的稳定性绑在别人的私有实现上。
   *
   * ⇒ 用**心跳 + 长超时**：
   *   · 页面每 20 秒打一次 `/filmflow/keepalive`（画布/资产页有请求也会更新）
   *   · 超过 `FILMFLOW_IDLE_EXIT_MIN` 分钟（默认 20）没有心跳 ⇒ 退出进程
   *
   * 为什么是 20 分钟，不是 2 分钟：
   *   Chrome 会把**后台标签页**的定时器压到约 1 分钟一次，甚至冻结。
   *   超时设短了，"切到别的窗口干会儿活"就会被误判成"人走了"而自杀
   *   —— 这个坑我踩过（独立版 15 秒看门狗，用户当时报的就是"一会说没连接"）。
   *   20 分钟足够长，只收掉真正被关掉的窗口。
   */
  let LAST_SEEN = 0;
  const touch = () => { LAST_SEEN = Date.now(); };

  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/keepalive',
          handler: (req, res) => {
            touch();
            sendJson(res, 200, { ok: true, seen: new Date(LAST_SEEN).toISOString() });
          },
        }),
      'filmflow: POST /filmflow/keepalive',
    );
    trace('已注册路由 /filmflow/keepalive');
  } catch (e) {
    trace('注册 /filmflow/keepalive 抛出: ' + String((e && e.stack) || e));
  }

  const IDLE_EXIT_MIN = Number(process.env.FILMFLOW_IDLE_EXIT_MIN || 0);
  if (IDLE_EXIT_MIN > 0) {
    /*
     * ★ 休眠/时钟跳变保护（2026-10-28 实测踩到）：
     *   笔记本合盖过夜/休眠后，本进程和页面**同时**被冻住；醒来时定时器先跳，
     *   页面还没来得及发心跳 ⇒ 21 分钟"没心跳"被误判成"人走了"，服务自退、
     *   窗口留在那儿，用户点「新建片子」只看到 `Failed to fetch`。
     * 判据：本定时器自己的间隔是 60s；若两次 tick 之间实际过了 >90s，
     *   说明机器被挂起过 —— 把这段空白从"空闲"里扣掉，重置心跳，不退出。
     */
    let prevTick = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const gap = now - prevTick;
      prevTick = now;
      if (gap > 90000) {
        if (LAST_SEEN) LAST_SEEN = now;
        trace('[空闲自退] 时钟跳变 ' + Math.round(gap / 1000) + ' 秒（疑似休眠/挂起），已重置心跳');
        return;
      }
      // 从来没有页面连过 ⇒ 不动。可能是后台预启，也可能是有人在用别的方式访问。
      if (!LAST_SEEN) return;
      const idleMs = now - LAST_SEEN;
      if (idleMs < IDLE_EXIT_MIN * 60000) return;
      trace('[空闲自退] ' + Math.round(idleMs / 60000) + ' 分钟没有页面心跳，退出进程');
      process.exit(0);
    }, 60000);
    if (typeof timer.unref === 'function') timer.unref();
    ctx.effect(() => () => clearInterval(timer), 'filmflow: idle watchdog');
    trace('空闲自退已启用：' + IDLE_EXIT_MIN + ' 分钟');
  }

  /*
   * ★ 2026-11-15（用户：「生成好的必须出现在程序上」）：进程重启后**认领**上次没跑完的生成任务。
   *   现场：u01/u05 在方舟都已 succeeded，但宿主轮询被重启掐断，jobs.json 停在 running、
   *   assets 里什么都没有，界面就是"生成了却不见"。这里启动 3 秒后扫一遍所有项目。
   */
  setTimeout(() => {
    for (const r of discoverProjects(roots, explicit)) {
      try { const n = MEDIA.resumeJobs(r); if (n) trace("[认领] " + r + " 认领 " + n + " 个未完成任务"); } catch (e) { trace("[认领] " + r + " 抛: " + String((e && e.message) || e)); }
    }
    /*
     * 上次关程序时可能刚加过行（没走到写回）⇒ 启动补一次单元编号。
     * **只补当前这部**（用户 2026-11-16 只要求"我这部的标号自动就有"）；
     * 2026-11-16 实测：全项目扫会把 空白3 那种几十镜没分组的片子一次灌进上百个单元 —— 越权。
     */
    if (CURRENT && existsSync(CURRENT)) {
      try { autoCoverUnits(CURRENT); } catch (e) { trace('[生成单元] 启动补单元失败：' + String((e && e.message) || e)); }
      /* 顺手把这部片里空着的模板壳目录清掉（只清空的，只清当前这部） */
    }
  }, 3000);
  /* ---- GET /filmflow/ping ---- */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/ping',
          handler: (req, res) => {
            if (rejectNonGet(req, res)) return;
            touch();
            /* 诊断字段（2026-10-30）：用户模板文件在哪、读到了几条 —— 排查"存了没生效"用 */
            sendJson(res, 200, {
              ok: true,
              plugin: name,
              t: new Date().toISOString(),
              userTemplates: userTemplatesPath(),
              userCount: readUserTemplates().length,
              tplCount: readTemplates().length,
              /* 诊断（2026-12-02）：agent 拿到的「当前在看」第一句 —— 排查"它不知道自己在角色卡上"用 */
              view: (() => { try { return String(viewContextText()).split("\n")[0]; } catch { return ""; } })(),
            });
          },
        }),
      'filmflow: GET /filmflow/ping',
    );
    trace('已注册路由 /filmflow/ping');
  } catch (e) {
    trace('注册 /filmflow/ping 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- GET /filmflow/token ----
   *
   * 把写操作令牌发给**同源的片场页面**。
   *
   * 为什么需要这个路由：画布现在是官方 Web UI 里的一个客户端插件（浏览器半边），
   * 它拿不到插件启动时内联进 HTML 的 `var WRITE_TOKEN = "…"`。
   *
   * 为什么不降低安全性：令牌本来就是「跨站拿不到」的东西 ——
   *   · 浏览器发同源请求时一定带 `Sec-Fetch-Site: same-origin`
   *   · 跨站页面哪怕是 <script> / <img> / fetch，带的都是 cross-site
   *   · 无 Sec-Fetch-* 的老客户端（curl 之类）必须没有 Origin，或 Origin 是本机
   * ⇒ 与"内联进页面"等价：别的站点读不到，本机页面读得到。
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/token',
          handler: (req, res) => {
            if (rejectNonGet(req, res)) return;
            const h = req.headers || {};
            const sfs = String(h['sec-fetch-site'] || '');
            const origin = String(h['origin'] || '');
            const localOrigin = !origin || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin);
            if (!(sfs === 'same-origin' || sfs === 'none' || (!sfs && localOrigin))) {
              sendJson(res, 403, { ok: false, error: '跨站取令牌已拒绝' });
              return;
            }
            sendJson(res, 200, { ok: true, token: WRITE_TOKEN });
          },
        }),
      'filmflow: GET /filmflow/token',
    );
    trace('已注册路由 /filmflow/token');
  } catch (e) {
    trace('注册 /filmflow/token 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- POST /filmflow/select ----
   *
   * 画布上换了片 ⇒ 告诉宿主"现在做的是这部"。
   * 之后 agent 的四把工具不传 project 也只会认这一部 —— 见 CURRENT 那段注释。
   *
   * 只接受**已经发现到的项目**（按 root 精确匹配），不接受任意路径：
   * 否则一个手滑的路径就能让 agent 去别的目录读写。
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/select',
          handler: async (req, res) => {
            if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '只接受 POST' });
            if (!requireToken(req, res)) return;
            let body = {};
            try {
              body = JSON.parse((await readBody(req)) || '{}');
            } catch {
              return sendJson(res, 400, { ok: false, error: '请求体不是 JSON' });
            }
            const norm = (s) => String(s || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
            /*
             * 人物卡（2026-11-30）：卡也有自己的画布和会话。这里把它记成「当前在看什么」，
             * 但**不是**当前项目 —— CURRENT 置空，`CURRENT_MIRROR` 记成 `card:<id>`。
             *
             * 为什么要记：agent 的项目工具是绑死某个 projectRoot 的（见 ensureAgentOnce 的护栏）。
             * 在人物卡的会话里，如果 CURRENT 还停在上一部片，护栏就形同虚设 ——
             * agent 会把「改一下林的外貌」写进那部片。所以这里必须让"当前"变成卡，
             * 让项目工具在卡会话里**根本调不动**（宁可报错，也不能默默写错地方）。
             */
            const rawRoot = String(body.root || body.id || '');
            if (rawRoot.startsWith('card:')) {
              const cardId = rawRoot.slice(5);
              try {
                const cards = listCards().items || [];
                const card = cards.find((x) => String(x.id) === cardId);
                if (!card) return sendJson(res, 404, { ok: false, error: '没有这张人物卡：' + cardId });
                CURRENT = '';
                CURRENT_MIRROR = 'card:' + cardId;
                saveCurrent();
                trace('当前视图切换为人物卡 ' + cardId + '（项目工具在卡会话里不可用）');
                return sendJson(res, 200, { ok: true, card: cardId, current: '', title: card.name || cardId });
              } catch (e) {
                return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
              }
            }
            const want = norm(rawRoot);
            if (!want) return sendJson(res, 400, { ok: false, error: '要给我 root 或 id' });
            let hit = null;
            try {
              for (const r of discoverProjects(roots, explicit)) {
                const p = buildProject(r);
                if (!p.ok) continue;
                if (norm(p.root) === want || norm(p.id) === want) { hit = p; break; }
              }
            } catch (e) {
              return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
            if (!hit) return sendJson(res, 404, { ok: false, error: '没有这个项目：' + String(body.root || body.id) });
            CURRENT = hit.root;
            CURRENT_MIRROR = CURRENT;
            saveCurrent();
            trace('当前项目切换为 ' + CURRENT);
            return sendJson(res, 200, { ok: true, current: CURRENT, title: hit.title });
          },
        }),
      'filmflow: POST /filmflow/select',
    );
    trace('已注册路由 /filmflow/select');
  } catch (e) {
    trace('注册 /filmflow/select 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- GET/POST /filmflow/session ----
   *
   * 「一个项目绑定一个会话」：每部片记一个 DSH SessionId，存在片子的
   * `.film/session.json` 里（跟着项目走，换机器/搬家都还在）。
   *
   * 为什么存在片上、而不是插件内存里：
   *   重启片场、换一台机器打开同一个项目，都该接回**同一条会话** ——
   *   这是"一个项目一条会话"的物理含义。内存里丢一次就等于换了个新会话。
   *
   * 宿主不认识 SessionId 的语义，只当它是个字符串存着 —— 会话存不存在由客户端判断：
   * 客户端 `openSession` 失败时会自己重建一条，然后回写这里覆盖陈旧的 id。
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/session',
          handler: async (req, res) => {
            const norm = (s) => String(s || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
            let body = {};
            if (req.method === 'POST') {
              if (!requireToken(req, res)) return;
              try {
                body = JSON.parse((await readBody(req)) || '{}');
              } catch {
                return sendJson(res, 400, { ok: false, error: '请求体不是 JSON' });
              }
            } else if (req.method !== 'GET') {
              return sendJson(res, 405, { ok: false, error: '只接受 GET / POST' });
            }

            let want = '';
            if (req.method === 'GET') {
              const u = new URL(req.url || '/', 'http://127.0.0.1');
              want = norm(u.searchParams.get('root') || '');
            } else {
              want = norm(body.root || '');
            }
            if (!want) return sendJson(res, 400, { ok: false, error: '要给我 root' });

            /*
             * ★ 人物卡也有自己的会话（2026-11-30 用户：「人物库中的每一个人物旁边的 Agent
             *   会话都是完全独立的、新的，这点规则跟项目一样」）。
             * 卡不是项目，所以在项目查表之前先分叉：root 形如 `card:<卡id>`，
             * 会话 id 存在 card.json 的 sessionId 里（等价于项目的 .film/session.json）。
             * ⚠ 这里必须用**原始大小写**：卡 id 是中文/大小写混排（林-mx30g40g），norm 会小写化。
             */
            const rawRoot = req.method === 'GET'
              ? String(new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('root') || '')
              : String(body.root || '');
            if (rawRoot.startsWith('card:')) {
              const cardId = rawRoot.slice(5);
              try {
                if (req.method === 'GET') {
                  return sendJson(res, 200, { ok: true, sessionId: getCardSession(cardId), history: [] });
                }
                const r = setCardSession(cardId, String(body.sessionId || ''));
                trace('[人物卡会话] ' + cardId + ' → ' + String(body.sessionId || ''));
                return sendJson(res, 200, { ok: true, sessionId: r.sessionId });
              } catch (e) {
                return sendJson(res, 404, { ok: false, error: String((e && e.message) || e) });
              }
            }

            let root = null;
            try {
              for (const r of discoverProjects(roots, explicit)) {
                if (norm(r) === want) { root = r; break; }
              }
            } catch (e) {
              return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
            if (!root) return sendJson(res, 404, { ok: false, error: '没有这个项目' });

            const file = join(root, '.film', 'session.json');
            if (req.method === 'GET') {
              let sessionId = '';
              try {
                sessionId = String(JSON.parse(readFileSync(file, 'utf8')).sessionId || '');
              } catch { /* 还没绑过 */ }
              /* 顺带把「被换掉的历史会话」也带出去，方便界面上切回（2026-11-03） */
              let history = [];
              try {
                history = JSON.parse(readFileSync(join(root, '.film', 'session-history.json'), 'utf8'));
              } catch { history = []; }
              const rich = (Array.isArray(history) ? history : []).map((h) => ({ ...h, meta: sessionFileMeta(h && h.sessionId) }));
              const curMeta = sessionFileMeta(sessionId);
              return sendJson(res, 200, { ok: true, root, sessionId, meta: curMeta, history: rich });
            }

            const sessionId = String(body.sessionId || '').trim();
            if (!sessionId) return sendJson(res, 400, { ok: false, error: '要给我 sessionId' });
            try {
              mkdirSync(dirname(file), { recursive: true });
              writeFileSync(file, JSON.stringify({ sessionId, at: new Date().toISOString() }, null, 2) + '\n', 'utf8');
            } catch (e) {
              return sendJson(res, 500, { ok: false, error: '写不进去：' + String((e && e.message) || e) });
            }
            trace('[会话绑定] ' + root + ' -> ' + sessionId);
            return sendJson(res, 200, { ok: true, root, sessionId });
          },
        }),
      'filmflow: /filmflow/session',
    );
    trace('已注册路由 /filmflow/session');
  } catch (e) {
    trace('注册 /filmflow/session 抛出: ' + String((e && e.stack) || e));
  }

  /**
   * 影响 state 的文件指纹（2026-11-10 性能）。
   *
   * 画布每 2.5 秒要判断"有没有变化"。以前是直接拉全量 state（1.5MB、1.5–2.3 秒），
   * 等于每 2.5 秒把整个宿主堵一次。现在先问这个（只做几十次 statSync，几毫秒），
   * 指纹没变就什么都不用算。**任何**会进 state 的文件（声明/分镜/单元/生成/参考/素材）都算进来，
   * 所以不会漏更新。
   */
  function stateRev() {
    let acc = 0;
    let files = 0;
    let list = [];
    try { list = discoverProjects(roots, explicit); } catch { return '0'; }
    const mix = (f) => {
      try {
        const st = statSync(f);
        acc = (acc * 31 + Math.round(st.mtimeMs) + st.size) % 1e12;
        files += 1;
      } catch { /* 没有就算了 */ }
    };
    /*
     * 2026-12-09 用户：「画布反应速度非常慢，让 Agent 改了好几个东西后好一阵子才反应过来」。
     * 根因：指纹只混了 `工艺/` **第一层**文件 —— 角色模块的正文在 `工艺/人物/<名字>/角色.md`
     * （以及 `剧本/`、`设定/` 下的正文），改了它们指纹不变 ⇒ 画布根本不知道要刷新。
     * ⇒ 递归混进文本目录（跳过 .film / 素材 / 参考资料；只 stat，不读内容）。
     */
    const walkMix = (dir, depth) => {
      if (depth > 4) return;
      let ents;
      try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (e.name.startsWith('.')) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name === '素材' || e.name === '参考资料' || e.name === 'node_modules') continue;
          walkMix(p, depth + 1);
        } else mix(p);
      }
    };
    for (const root of list) {
      mix(join(root, DECL));
      for (const rel of ['.film/units.json', '.film/generation.json', '.film/refs.json', '.film/media.json',
        '.film/sync.json', '.film/assets.json', '.film/nodes.json', '.film/media-nodes.json']) {
        mix(join(root, ...rel.split('/')));
      }
      for (const sub of ['工艺', '剧本', '设定', '资料']) walkMix(join(root, sub), 0);
    }
    return String(acc) + '-' + files + '-' + list.length;
  }

  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/rev',
          handler: (req, res) => {
            if (rejectNonGet(req, res)) return;
            try { sendJson(res, 200, { ok: true, rev: stateRev() }); }
            catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }); }
          },
        }),
      'filmflow: GET /filmflow/rev',
    );
  } catch (e) {
    trace('注册 /filmflow/rev 抛出：' + String((e && e.message) || e));
  }

  /* ---- GET /filmflow/state ---- */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/state',
          handler: async (req, res) => {
            if (rejectNonGet(req, res)) return;
            touch();   // 画布每 2 秒读一次状态，本身也是一次心跳
            try {
              const u0 = new URL(req.url || '/', 'http://x');
              const st = String(u0.searchParams.get('light') || '') === '1'
                ? currentStateLight()
                : await currentStateCached({ fresh: String(u0.searchParams.get('fresh') || '') === '1' });
              if (String(u0.searchParams.get('dbg') || '') === '1' && st && typeof st === 'object') {
                st.dbg = { ...STAGES_STAT, cacheSize: STAGES_CACHE.size };
              }
              sendJson(res, 200, st, { compact: true });

              /*
               * ★ 懒唤醒已删除（2026-10-22，用户：「为什么每次打开都有这个」）。
               *
               * 这里原来在**每次读 state** 时，给每个还没有 agent 的项目发一条
               * 「【片场插件】用户打开了这个项目……不要为此调用工具」的唤醒消息，
               * 想借 resume 把历史接回来。但它是一条**真的对话消息**：
               *   · 每开一次片，历史里就多一对「你打开了这个项目 / 在。」
               *   · 一次启动把四部片全唤醒一遍，白烧 token
               *   · silent 只是不进 feed，仍然会进会话历史
               * 现在会话接回由客户端 `openSession(bound)` 直接打开（实测有效），
               * 根本不需要往对话里塞话 ⇒ 整段删掉。
               */
            } catch (e) {
              trace('构造状态抛出: ' + String((e && e.stack) || e));
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: GET /filmflow/state',
    );
    trace('已注册路由 /filmflow/state');
  } catch (e) {
    trace('注册 /filmflow/state 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- POST /filmflow/diag ---- */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/diag',
          handler: async (req, res) => {
            if (req.method !== 'POST') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST' });
              res.end('只支持 POST');
              return;
            }
            const raw = await readBody(req);
            let parsed;
            try {
              parsed = JSON.parse(raw);
            } catch {
              parsed = { raw: raw.slice(0, 500) };
            }
            trace('[浏览器侧] ' + JSON.stringify(parsed));
            sendJson(res, 200, { ok: true });
          },
        }),
      'filmflow: POST /filmflow/diag',
    );
    trace('已注册路由 /filmflow/diag');
  } catch (e) {
    trace('注册 /filmflow/diag 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- POST /filmflow/refresh-prompts ---- 按当前分镜表/绑定重算单元提示词（确定性，不经 agent） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: "exact",
          path: "/filmflow/refresh-prompts",
          handler: async (req, res) => {
            try {
              let body = {};
              try { body = JSON.parse(await readBody(req)); } catch { body = {}; }
              const want = String(body?.root || CURRENT || "").replace(/[\\/]+$/, "").toLowerCase();
              const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === want);
              if (!root) return sendJson(res, 400, { ok: false, error: "root 不在已发现的项目里" });
              const n = refreshProgramPrompts(root, { force: body.force === true });
              sendJson(res, 200, { ok: true, root, updated: n, force: body.force === true });
            } catch (e) {
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      "filmflow: POST /filmflow/refresh-prompts",
    );
    trace("已注册路由 /filmflow/refresh-prompts");
  } catch (e) {
    trace("注册 /filmflow/refresh-prompts 抛出: " + String((e && e.stack) || e));
  }
  /* ---- GET /filmflow/unit-plan ----
   *
   * 「这个单元真发出去的会是哪几张图、@图片N 各是谁」—— 只读、不花钱、不写文件。
   * 2026-11-15 的 u07 事故（唐老板出现在林的位置）事后复盘时最大的障碍是：
   * 提示词里写着 @图片1~4 是唐老板，实际请求里是另外几张图，**没有一处能查这个映射**。
   * 所以把 refsForUnit + refsBlock 的结果直接摊开给人看；点 ▶ 之前先用它对一遍。
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: "exact",
          path: "/filmflow/unit-plan",
          handler: async (req, res) => {
            try {
              const u0 = new URL(req.url || "/", "http://x");
              const want = String(u0.searchParams.get("root") || CURRENT || "").replace(/[\\/]+$/, "").toLowerCase();
              const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === want);
              if (!root) return sendJson(res, 400, { ok: false, error: "root 不在已发现的项目里" });
              const id = String(u0.searchParams.get("id") || "");
              const U = readUnits(root);
              const u = (U.units || []).find((x) => String(x.id) === id);
              if (!u) return sendJson(res, 404, { ok: false, error: "没有这个生成单元：" + id });
              const allRows = storyboardRows(root, readDecl(join(root, DECL)).decl);
              const covers = (u.covers || []).map(String);
              const rowsIn = allRows.filter((r) => covers.includes(String(r.no)));
              const refList = refsForUnit(root, u, allRows);
              const matList = materialsForUnit(root, u);
              const voicesIn = voicesForUnit(root, refList, rowsIn);
              const dur = rowsIn.reduce((a, r) => a + (Number(r.dur) || 0), 0) || Number(u.durationSec) || 0;
              const block = refsBlock(rowsIn, refList, matList, voicesIn);
              const prompt = composeUnitPromptV2({ rows: rowsIn, refs: refList, durationSec: dur, voices: voicesIn, looks: looksForUnit(root, u.covers), videos: videosForUnit(root, u) });
              const gen = readGen(root);
              const stored = (gen.unitRows || {})[id] || {};
              sendJson(res, 200, {
                ok: true, root, id, covers, durationSec: dur,
                /* 真发出去的那一份（顺序 = 请求里 content 的顺序） */
                images: block.images.map((p, i) => ({ no: i + 1, path: String(p) })),
                audios: block.audios.map((p, i) => ({ no: i + 1, path: String(p) })),
                duties: block.duties,
                /* 程序按同一批 refs 拼出来的提示词 */
                prompt,
                stored: { source: String(stored.source || ""), prompt: String(stored.prompt || "") },
              });
            } catch (e) {
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      "filmflow: GET /filmflow/unit-plan",
    );
    trace("已注册路由 /filmflow/unit-plan");
  } catch (e) {
    trace("注册 /filmflow/unit-plan 抛出: " + String((e && e.stack) || e));
  }
  /* ---- POST /filmflow/import-image ----
   *
   * 把"外面的图"（对话框附件、桌面、下载夹）搬进这部片的 素材/，返回项目内相对路径。
   * 和 agent 的 `filmflow_ref({use:"C:\\…\\attachments\\…"})` 同一条路径（都调 importImageIntoProject），
   * 单独开一条 HTTP 是为了**能测**：不给 node 就只搬不绑，给 node 就顺手绑上去。
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: "exact",
          path: "/filmflow/import-image",
          handler: async (req, res) => {
            try {
              if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "只支持 POST" });
              if (!requireToken(req, res)) return;
              const body = JSON.parse(await readBody(req));
              const want = String(body.root || CURRENT || "").replace(/[\\/]+$/, "").toLowerCase();
              const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === want);
              if (!root) return sendJson(res, 400, { ok: false, error: "root 不在已发现的项目里" });
              const src = String(body.src || body.path || body.file || "");
              const got = importImageIntoProject(root, src);
              let bound = "";
              const nodeWant = String(body.node || "").trim();
              if (nodeWant) {
                const stages = readDecl(join(root, DECL)).decl && readDecl(join(root, DECL)).decl.stages;
                const loc = locateNodeLoose(stages || [], nodeWant);
                if (!loc) return sendJson(res, 404, { ok: false, error: "没有这个节点：" + nodeWant, imported: got });
                const key = String(loc.node.key || "");
                const all = cachedMediaNodes(root);
                const rec = all[key] && typeof all[key] === "object" ? all[key] : { images: [] };
                rec.images = Array.isArray(rec.images) ? rec.images : [];
                if (String(body.action || "add") === "latest") {
                  rec.latest = { src: got.rel, type: "image", at: new Date().toISOString(), by: "user", bytes: got.bytes, manual: true };
                } else if (!rec.images.some((im) => String((im && im.src) || im) === got.rel)) {
                  rec.images.push({ id: "i" + (rec.images.length + 1) + "_" + Date.now().toString(36), src: got.rel, by: "user", at: new Date().toISOString() });
                }
                all[key] = rec;
                writeMediaNodes(root, all); clearProjectCache();
                try { syncRefsFromNodes(root); } catch { /* 忽略 */ }
                bound = String(loc.node.title || nodeWant);
              }
              sendJson(res, 200, { ok: true, root, rel: got.rel, copied: got.copied, bytes: got.bytes, node: bound });
            } catch (e) {
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      "filmflow: POST /filmflow/import-image",
    );
    trace("已注册路由 /filmflow/import-image");
  } catch (e) {
    trace("注册 /filmflow/import-image 抛出: " + String((e && e.stack) || e));
  }
  /* ---- POST /filmflow/sync-style ---- 把画风口径重新同步到所有图片节点（确定性，不经过 agent） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/sync-style',
          handler: async (req, res) => {
            try {
              let body = {};
              try { body = JSON.parse(await readBody(req)); } catch { body = {}; }
              const want = String(body?.root || CURRENT || '').replace(/[\\/]+$/, '').toLowerCase();
              const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === want);
              if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
              const n = syncStylePrompts(root);
              sendJson(res, 200, { ok: true, root, updated: n });
            } catch (e) {
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: POST /filmflow/sync-style',
    );
    trace('已注册路由 /filmflow/sync-style');
  } catch (e) {
    trace('注册 /filmflow/sync-style 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- GET/POST /filmflow/probe-tools ---- 临时探针：只读，不发起任何模型请求 */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/probe-tools',
          handler: async (req, res) => {
            const out = { steps: [] };
            /* 一切可序列化的兜底：任何一个字段带上 circular/函数都不能把回应弄崩 */
            const safe = (v) => {
              try { return JSON.parse(JSON.stringify(v)); } catch (e) {
                return '[不可序列化: ' + String((e && e.message) || e).slice(0, 120) + ']';
              }
            };
            try {
              const root = CURRENT || roots[0];
              out.root = root;
              const rec = await ensureAgent(ctx, root, roots[0], (m) => trace('[探针] ' + m));
              if (!rec) {
                out.err = 'ensureAgent 返回 null';
              } else {
                const a = rec.handle.agent;
                out.borrowed = !!rec.borrowed;
                try { out.agentKeys = Object.keys(a || {}).slice(0, 40); } catch { /* ignore */ }
                const cands = [];
                try { if (a && a.ctx) cands.push(['a.ctx', a.ctx]); } catch { /* ignore */ }
                cands.push(['a', a]);
                for (const [label, c] of cands) {
                  let t = null;
                  try { t = c && c.tools; } catch { /* ignore */ }
                  if (!t) continue;
                  out.steps.push(label + '.tools 有');
                  for (const fn of ['schemas', 'sdkSchemas', 'wireSchemas']) {
                    if (typeof t[fn] !== 'function') continue;
                    try {
                      const r = t[fn]();
                      const arr = Array.isArray(r) ? r : (r && Array.isArray(r.tools) ? r.tools : null);
                      if (arr) {
                        out.tools = arr.map((x) => (x && (x.name || (x.function && x.function.name))) || '?');
                        out.toolsFrom = label + '.' + fn;
                        break;
                      }
                    } catch (e) {
                      out.steps.push(label + '.' + fn + ' 抛: ' + String((e && e.message) || e).slice(0, 120));
                    }
                  }
                  if (out.tools) break;
                }
              }
            } catch (e) {
              out.err = String((e && e.stack) || e).slice(0, 500);
            }
            /* preset 侧的实况：哪些 preset 坏了、preset 里到底挂了哪些插件 */
            await new Promise((resolve) => {
              let settled = false;
              const finish = () => { if (!settled) { settled = true; resolve(); } };
              const timer = setTimeout(() => { out.presetProbeErr = 'ctx.inject 3 秒没回调'; finish(); }, 3000);
              try {
                ctx.inject(['agentPresets'], async (c) => {
                  try {
                    const ap = c.agentPresets;
                    try {
                      const rows = await ap.list();
                      out.presets = (rows || []).map((r) => ({ id: r.id, broken: r.broken ? String(r.broken).slice(0, 800) : undefined }));
                    } catch (e) { out.presetsErr = String((e && e.message) || e).slice(0, 500); }
                    try {
                      if (typeof ap.inspectCompositions === 'function') {
                        out.compositions = (ap.inspectCompositions() || []).map((cc) => ({
                          id: String(cc.id),
                          modules: (cc.modules || []).map((m) => String(m.moduleName)),
                          leaked: (cc.leakedServices || []).map(String),
                        }));
                      }
                    } catch (e) { out.compErr = String((e && e.message) || e).slice(0, 500); }
                  } catch (e) {
                    out.presetProbeErr = String((e && e.message) || e).slice(0, 400);
                  } finally {
                    clearTimeout(timer);
                    finish();
                  }
                });
              } catch (e) {
                out.presetProbeErr = 'ctx.inject 抛: ' + String((e && e.message) || e).slice(0, 300);
                clearTimeout(timer);
                finish();
              }
            });
            const payload = safe(out);
            trace('[探针] ' + (typeof payload === 'string' ? payload : JSON.stringify(payload)).slice(0, 3000));
            sendJson(res, 200, payload);
          },
        }),
      'filmflow: /filmflow/probe-tools',
    );
    trace('已注册路由 /filmflow/probe-tools');
  } catch (e) {
    trace('注册 /filmflow/probe-tools 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- POST /filmflow/edit ---- 唯一会改用户文件的入口，三道护栏见文件上部 */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/edit',
          handler: async (req, res) => {
            /* ★ 写操作闸门 —— 见 requireToken 的注释 */
            if (!requireToken(req, res)) return;
            if (req.method !== 'POST') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST' });
              res.end('只支持 POST');
              return;
            }

            let body;
            try {
              body = JSON.parse(await readBody(req));
            } catch {
              sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
              return;
            }

            /*
             * ★ 人物卡（全局库）的正文也走这条路由 —— 用户 2026-11-30：
             *   「点进卡片之后…像正常工程项目一样的全屏画布」。
             * 卡不是项目（没有 project.json），所以在 discoverProjects 之前分叉：
             * root = `card:<id>`，src = 字段名（身份 / 外貌 / 服装 / 性格）。
             */
            if (String(body?.root || '').startsWith('card:')) {
              const id = String(body.root).slice(5);
              const srcKey = String(body?.src || body?.key || '').trim();
              /* 用户自己加的节点：src = `x:<节点id>` */
              if (srcKey.startsWith('x:')) {
                try {
                  const r = setCardNodeText(id, srcKey.slice(2), String(body?.text ?? ''));
                  trace('[人物卡写回] ' + id + ' · ' + srcKey + ' · ' + String(body?.text ?? '').length + ' 字');
                  sendJson(res, 200, { ok: true, card: r.card });
                } catch (e) {
                  sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
                }
                return;
              }
              /*
               * 卡片正文（2026-12-08 起）= `角色.md` 里的 `## 文字块`。
               * 客户端传 src="角色.md" + 小节标题（或标题行号），这里只改那一段。
               */
              try {
                const r = writeCardSection(id, {
                  title: String(body?.title || ''),
                  line: Number(body?.line || 0),
                  text: String(body?.text ?? ''),
                });
                trace('[人物卡写回] ' + id + ' · 文字块 · ' + String(body?.text ?? '').length + ' 字');
                sendJson(res, 200, { ok: true, mode: 'section', card: r.card });
              } catch (e) {
                sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
              }
              return;
            }

            // 项目必须是已发现的那几个之一，不能由客户端随便指一个目录
            const wanted = String(body?.root || '').replace(/[\\/]+$/, '').toLowerCase();
            const root = discoverProjects(roots, explicit).find(
              (r) => r.toLowerCase() === wanted,
            );
            if (!root) {
              sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里：' + String(body?.root || '') });
              return;
            }

            // ---- 改声明（节点 / 子层 / 片名）----
            if (body?.target === 'decl') {
              try {
                const r = editDecl(root, body.declPath, body.fields);
                trace('[写声明] ' + JSON.stringify(r));
                sendJson(res, 200, { ok: true, ...r });
              } catch (e) {
                trace('[写声明失败] ' + String((e && e.message) || e));
                sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
              }
              return;
            }

            /*
             * ══ ★★ itemTitle：只替换文件里 `## <标题>` 那一段 ══
             *
             * 用户 2026-10-19：「每个节点两个框…给人看，给人改的」——
             * 一个角色一个节点（list 形态拆出来的条目节点）。卡片上是独立的小框，
             * 保存时按条目的格式拼回一段 markdown 送过来，**带 itemTitle 说明是哪一条**。
             *
             * 这里**只动那一段**，不整份重写文件 —— 免得把用户手动写的其他部分冲掉。
             */
            /*
             * ★★ 画风主体节点（look-one）的正文不是一个文件 —— 它就是分镜表「画风」列。
             *    用户 2026-11-06 定：改这里 = 改它覆盖的那几行（B 规则：整组一起改）。
             */
            if (String(body?.via || '') === 'look' || String(body?.kind || '') === 'look') {
              try {
                const refs = cachedRefs(root);
                const title = String(body?.title || '').trim();
                const elId = String(body?.lookElementId || '');
                /*
                 * 2026-12-02：口径节点的标题是「口径」，按名字找不到画风元素
                 * ⇒ 客户端把 lookElementId 一起发回来，按 id 认。
                 */
                const el = (elId && (refs.elements || []).find((x) => String(x.kind || '') === 'look' && String(x.id || '') === elId))
                  || (refs.elements || []).find((x) => String(x.kind || '') === 'look' && String(x.name || '').trim() === title);
                if (!el) return sendJson(res, 404, { ok: false, error: '没有这个画风元素：' + title });
                const n = writeLookGroup(root, el, String(body?.text || ''));
                trace('[画风整组写回] ' + title + ' → ' + n + ' 行');
                return sendJson(res, 200, { ok: true, rows: n });
              } catch (e) {
                return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
              }
            }

            if (body?.itemTitle) {
              const rel2 = String(body?.src || '').replace(/\\/g, '/');
              const abs2 = rel2 ? join(root, ...rel2.split('/')) : '';
              if (!abs2 || !existsSync(abs2)) {
                sendJson(res, 404, { ok: false, error: '文件还不存在：' + rel2 });
                return;
              }
              const want = String(body.itemTitle).trim();
              const raw2 = readFileSync(abs2, 'utf8');
              const ls2 = raw2.split(/\r?\n/);
              // 找 `## <want>`（标题可能带前后缀，用包含匹配）
              let s0 = -1;
              for (let i = 0; i < ls2.length; i++) {
                const m2 = ls2[i].match(/^(#{2,6})\s+(.*)$/);
                if (m2 && String(m2[2]).trim().indexOf(want) >= 0) {
                  s0 = i;
                  break;
                }
              }
              if (s0 < 0) {
                sendJson(res, 404, {
                  ok: false,
                  error: '文件里找不到 `## ' + want + '` 这一段：' + rel2 + '（可能是刚刚改名了，刷新后再试）',
                });
                return;
              }
              // 结束位置：下一个 **同级或更高级** 标题
              const lvl = (ls2[s0].match(/^(#{2,6})/) || ['', '##'])[1].length;
              let e0 = ls2.length;
              for (let i = s0 + 1; i < ls2.length; i++) {
                const m3 = ls2[i].match(/^(#{2,6})\s+/);
                if (m3 && m3[1].length <= lvl) {
                  e0 = i;
                  break;
                }
              }
              const head2 = ls2[s0];
              const newBody = String(body.text || '');
              const out2 = [...ls2.slice(0, s0), head2, '', newBody, ''];
              const rest2 = ls2.slice(e0);
              if (rest2.length) out2.push(...rest2);
              const backup2 = abs2 + '.bak-' + Date.now().toString(36);
              try {
                writeFileSync(backup2, raw2, 'utf8');
              } catch {
                /* 备份失败不拦 */
              }
              writeFileSync(abs2, out2.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') + '\n', 'utf8');
              trace('[改条目] ' + rel2 + ' §' + want + ' → ' + newBody.length + ' 字符');
              sendJson(res, 200, { ok: true, mode: 'item', src: rel2, item: want, backup: backup2 });
              return;
            }
            const { decl, error: declErr } = readDecl(join(root, DECL));
            if (declErr) {
              sendJson(res, 500, { ok: false, error: declErr });
              return;
            }

            const rel = String(body?.src || '').replace(/\\/g, '/');
            const abs = join(root, ...rel.split('/'));
            if (!isWritable(root, decl, abs)) {
              trace('[写回被拒] 不在声明白名单里: ' + abs);
              sendJson(res, 403, {
                ok: false,
                error: '这个文件没在 project.json 的 md / files 里声明过，拒绝写入：' + rel,
              });
              return;
            }

            try {
              /*
               * 注意：**正文改动不做自动传播**（用户 2026-10-22：
               * 「我说的自动不是全自动，之前规定的必须先有提案手动确认的，就保持」）。
               * 正文是内容 ⇒ 走 propose + 人工确认；
               * 只有**改名**（确定性替换）才自动统一，见 structureOp 里的 autoUnify。
               */
              let beforeText = '';
              try {
                beforeText = readFileSync(abs, 'utf8');
              } catch { /* 文件还不存在：那就是第一次写，算有内容 */ }
              const r = applyEdit(root, body);
              trace('[写回] ' + JSON.stringify(r));
              /*
               * 表被改了（尤其「＋ 加一行」）⇒ 新行还没有单元。
               * 立刻补单元，否则画布上那几行的单元列是空的、也不能单行生成。
               */
              try { const made = autoCoverUnits(root); if (made) r.unitsMade = made; } catch { /* 忽略 */ }
              sendJson(res, 200, { ok: true, ...r });

              /*
               * ★ 「插件先向 Agent 发送一次调用」—— 就是这儿。
               *   但**只在这回写真的改了内容时**才叫（2026-11-03，用户：
               *   「我就手动添加一行空表格程序有必要触发 agent 吗？」）。
               *   加一行空行 / 删空行 / 调格式都不叫 —— 那是版面操作，
               *   它除了回一句「没有下游节点受影响」什么也干不了。
               */
              let afterText = '';
              try {
                afterText = readFileSync(abs, 'utf8');
              } catch { afterText = ''; }
              /* 改的就是分镜表 ⇒ 程序源提示词跟着重算（2026-11-13） */
              try {
                if (String(body?.src || '').replace(/\\/g, '/') === storyboardSrc(root)) {
                  refreshProgramPrompts(root);
                  syncStylePrompts(root);
                }
              } catch { /* 忽略 */ }
              /*
             * ★ 画风列的整组同步（用户 2026-11-06 定 B）：改一行 = 改这套画风的所有行。
             */
            try {
              const sbSrc = storyboardSrc(root);
              if (sbSrc && rel === sbSrc) {
                const moved = propagateLookChange(root, beforeText, afterText);
                if (moved) trace('[画风整组同步] 顺带改了 ' + moved + ' 行');
              }
            } catch { /* 忽略 */ }
            const substantive = beforeText === '' || editHasSubstance(beforeText, afterText);
              if (!substantive) {
                trace('[不叫醒] 这次写回只是版面改动（空行/空表格行/格式），没有内容要 agent 判断');
              } else if (autoWake) {
                try {
                  const p0 = buildProject(root);
                  wakeAgent(
                    ctx,
                    root,
                    roots[0],
                    composeWake(p0, String(body?.src || '') + '（' + r.mode + '）', staleOf(p0)),
                    trace,
                  );
                } catch (e) {
                  trace('[叫醒失败] ' + String((e && e.message) || e));
                }
              }
            } catch (e) {
              trace('[写回失败] ' + String((e && e.message) || e));
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: POST /filmflow/edit',
    );
    trace('已注册路由 /filmflow/edit');
  } catch (e) {
    trace('注册 /filmflow/edit 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- GET /filmflow/videoopts ---- 生成参数的选项（清晰度/模型/比例），界面只让选不让填 */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/videoopts',
          handler: async (req, res) => {
            const models = Object.keys(VIDEO_MODELS || {}).map((id) => ({
              id,
              label: String((VIDEO_MODELS[id] || {}).label || id),
              resolutions: ((VIDEO_MODELS[id] || {}).resolutions || []).slice(),
              ratios: ((VIDEO_MODELS[id] || {}).ratios || []).slice(),
              durations: ((VIDEO_MODELS[id] || {}).durations || []).slice(),
            }));
            sendJson(res, 200, {
              ok: true,
              default: { model: DEFAULT_VIDEO_MODEL, resolution: '720p', ratio: '16:9' },
              models,
            });
          },
        }),
      'filmflow: /filmflow/videoopts',
    );
    trace('已注册路由 /filmflow/videoopts');
  } catch (e) {
    trace('注册 /filmflow/videoopts 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- /filmflow/units ---- 生成单元（镜头组）：读 / 交（校验后落盘） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/units',
          handler: async (req, res) => {
            try {
              const u0 = new URL(req.url || '/', 'http://x');
              const want = String(u0.searchParams.get('root') || '').replace(/[\\/]+$/, '').toLowerCase();
              let root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === want);
              if (!root && req.method === 'POST') {
                let b0 = {};
                try { b0 = JSON.parse(await readBody(req)); } catch { /* 下面报错 */ }
                const w2 = String(b0?.root || '').replace(/[\\/]+$/, '').toLowerCase();
                root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === w2);
                if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
                if (!requireToken(req, res)) return;
                const d0 = readDecl(join(root, DECL)).decl;
                const model = String(b0?.model || DEFAULT_VIDEO_MODEL);
                const v = validateUnits(root, d0, b0?.units, model);
                if (!v.ok) {
                  trace('[生成单元被拒] ' + root + '：' + v.errors.slice(0, 3).join('；'));
                  return sendJson(res, 400, { ok: false, errors: v.errors, warnings: v.warnings });
                }
                writeUnits(root, { model, units: v.units });
                /*
                 * ★ 提示词**在分组那一刻就落库**（2026-11-04）。
                 *   用户问："现场拼接怎么让人提前浏览和手动编辑？"
                 *   ⇒ 拼出来就存进 generation.json 的 unitRows[id].prompt（source=program），
                 *     画布上打开参数卡就能看到/改；点 ▶ 时只是消费这份，不再临时拼。
                 *   已有 agent 写的 / 人手改过的，不覆盖。
                 */
                try {
                  const gen0 = readGen(root);
                  const byNo0 = new Map(v.rows.map((r) => [String(r.no), r]));
                  let made = 0;
                  for (const u of v.units) {
                    const cur = (gen0.unitRows || {})[u.id] || {};
                    const kept = String(cur.prompt || '').trim();
                    if (kept && String(cur.source || '') !== 'program') continue;
                    const rowsIn = (u.covers || []).map((no) => byNo0.get(String(no))).filter(Boolean);
                    /* v.rows 而不是 rows —— 别处的 const rows 在下面才声明，这里引用会踩 TDZ（2026-11-09 修）*/
                    const text = composeUnitPrompt(rowsIn, refsForUnit(root, u, v.rows), materialsForUnit(root, u), looksForUnit(root, u.covers).map((x) => x.text).join('；'));
                    if (!text) continue;
                    gen0.unitRows = gen0.unitRows || {};
                    gen0.unitRows[u.id] = { ...cur, id: u.id, covers: (u.covers || []).map(String), prompt: text, durationSec: Number(u.durationSec) || 0, source: 'program', updatedAt: new Date().toISOString() };
                    made += 1;
                  }
                  if (made) {
                    writeGen(root, gen0);
                    trace('[生成单元] 顺手写好 ' + made + ' 份提示词草稿（可在参数卡里改）');
                  }
                } catch (e) {
                  trace('[生成单元] 物化提示词失败：' + String((e && e.message) || e));
                }
                trace('[生成单元] ' + root + ' 收了 ' + v.units.length + ' 个单元（' + v.rows.length + ' 行）');
                return sendJson(res, 200, { ok: true, units: v.units, warnings: v.warnings });
              }
              if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
              const d0 = readDecl(join(root, DECL)).decl;
              const rows = storyboardRows(root, d0);
              const cur = readUnits(root);
              const model = cur.model || DEFAULT_VIDEO_MODEL;
              /* GET ?auto=1 = **只看不写**：按写死的规则算一遍分组给你看（画布/排障用） */
              if (String(u0.searchParams.get('auto') || '') === '1') {
                const auto0 = autoGroupUnits(rows, model);
                const v0 = validateUnits(root, d0, auto0, model);
                return sendJson(res, 200, {
                  ok: true, auto: true, rows: rows.length, model,
                  units: auto0,
                  check: { ok: v0.ok, errors: v0.errors, warnings: v0.warnings },
                });
              }
              /* 顺带把"当前这份分组还能不能过校验"算出来 —— 分镜改过之后就能看出它过期了 */
              let check = { ok: true, errors: [], warnings: [] };
              if (cur.units.length) {
                const v = validateUnits(root, d0, cur.units, model);
                check = { ok: v.ok, errors: v.errors, warnings: v.warnings };
              }
              return sendJson(res, 200, {
                ok: true,
                rows,
                model,
                span: VIDEO_SPAN[model] || VIDEO_SPAN[DEFAULT_VIDEO_MODEL],
                comfortable: UNIT_COMFORTABLE,
                units: cur.units,
                at: cur.at || '',
                check,
              });
            } catch (e) {
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/units',
    );
    trace('已注册路由 /filmflow/units');
  } catch (e) {
    trace('注册 /filmflow/units 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- GET/POST /filmflow/refs ---- 参考素材：元素库 + 绑定（设计见 设计-参考素材.md） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/refs',
          handler: async (req, res) => {
            try {
              const u0 = new URL(req.url || '/', 'http://x');
              let body = {};
              if (req.method === 'POST') body = JSON.parse(await readBody(req, MAX_UPLOAD_BODY));
              const want = String(req.method === 'POST' ? (body.root || '') : (u0.searchParams.get('root') || ''))
                .replace(/[\\/]+$/, '').toLowerCase();
              const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === want);
              if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
              if (req.method !== 'POST') return sendJson(res, 200, refsPayload(root));
              if (!requireToken(req, res)) return;
              const action = String(body.action || '');
              const refs = cachedRefs(root);
              refs.elements = Array.isArray(refs.elements) ? refs.elements : [];
              refs.binding = refs.binding && typeof refs.binding === 'object' ? refs.binding : {};
              const notes = [];
              let droppedNodes = 0;   /* 删元素时顺带删掉的画布节点数（回执用） */
              const findEl = (id) => refs.elements.find((x) => String(x.id) === String(id));

              if (action === 'save' || action === 'add') {
                const incoming = Array.isArray(body.elements) ? body.elements : (body.name ? [body] : []);
                notes.push(...saveRefElements(root, incoming));
                const fresh = readRefs(root);
                refs.elements = fresh.elements;
                refs.binding = fresh.binding;              } else if (action === 'bind') {
                const el = findEl(body.id);
                if (!el) return sendJson(res, 404, { ok: false, error: '没有这个元素：' + body.id });
                const imgs = (Array.isArray(body.images) ? body.images : [body.image]).map(String).filter(Boolean);
                for (const rel of imgs) {
                  const abs = join(root, ...rel.replace(/\\/g, '/').split('/'));
                  if (!existsSync(abs)) return sendJson(res, 400, { ok: false, error: '图不存在：' + rel });
                }
                refs.binding[String(el.id)] = { images: imgs, at: new Date().toISOString() };
                el.state = imgs.length ? 'bound' : 'pending';
              } else if (action === 'unbind') {
                const el = findEl(body.id);
                if (!el) return sendJson(res, 404, { ok: false, error: '没有这个元素' });
                delete refs.binding[String(el.id)];
                el.state = 'pending';
              } else if (action === 'skip') {
                const el = findEl(body.id);
                if (!el) return sendJson(res, 404, { ok: false, error: '没有这个元素' });
                const on = body.skip !== false;
                const hasImg = ((refs.binding[String(el.id)] || {}).images || []).length > 0;
                el.state = on ? 'skip' : (hasImg ? 'bound' : 'pending');
              } else if (action === 'rename') {
                const el = findEl(body.id);
                if (!el) return sendJson(res, 404, { ok: false, error: '没有这个元素' });
                const name = String(body.name || '').trim();
                if (!name) return sendJson(res, 400, { ok: false, error: '名字不能为空' });
                /*
                 * ★ 2026-11-13 用户：「一切应该按我最后改的为准，我改完一个地方其他该同步的地方
                 *   就全部立刻同步。这种问题有点低级」。
                 *
                 * 从前这里只写 `el.name = name` —— 卡片改名了，分镜表里还叫旧名、剧本里还叫旧名、
                 * 单元提示词的快照里还叫旧名，全靠 agent 事后发现再补。改成**确定性同步**：
                 *   ① 全片已声明文件（md/txt）+ 快照（units/generation）按词边界换掉旧名；
                 *   ② 画布上对应的主体节点标题跟着改（元素在哪张卡上，卡片就叫新名）。
                 */
                const oldName = String(el.name || '').trim();
                el.name = name;
                if (body.base) el.base = String(body.base);
                if (oldName && oldName !== name) {
                  try {
                    const u = autoUnify(root, oldName, name, '');
                    trace('[元素改名同步] ' + oldName + ' → ' + name + ' 共 ' + u.total + ' 处 / ' + u.files.length + ' 个文件');
                  } catch (e) {
                    trace('[元素改名同步失败] ' + String((e && e.message) || e).slice(0, 160));
                  }
                  try {
                    /* 画布上那张主体卡片的标题也跟着改（structureOp 自己会跳过一次 autoUnify，已换过的不会再变） */
                    const nodeKey = String(el.nodeId || el.base || '');
                    if (nodeKey) structureOp(root, { type: 'rename', key: nodeKey, title: name, by: 'user', why: '元素改名同步' });
                  } catch { /* 节点标题同步失败不影响元素改名 */ }
                }
              } else if (action === 'remove') {
                const goneEl = refs.elements.find((x) => String(x.id) === String(body.id)) || null;
                refs.elements = refs.elements.filter((x) => String(x.id) !== String(body.id));
                delete refs.binding[String(body.id)];
                /* 元素没了，画布上对应的主体/图片节点也一起撤掉（用户 11-06 定） */
                if (goneEl) { try { droppedNodes += dropElementNodes(root, goneEl, '元素已删除'); } catch { /* 忽略 */ } }
              } else if (action === 'merge') {
                const ids = (Array.isArray(body.ids) ? body.ids : []).map(String);
                const els = refs.elements.filter((x) => ids.includes(String(x.id)));
                if (els.length < 2) return sendJson(res, 400, { ok: false, error: '合并至少要两个元素' });
                const keep = els[0];
                const imgs = [];
                const shots = [];
                const aliases = [];
                for (const x of els) {
                  imgs.push(...(((refs.binding[String(x.id)] || {}).images) || []));
                  shots.push(...(x.shots || []));
                  aliases.push(String(x.name), ...(x.aliases || []));
                  delete refs.binding[String(x.id)];
                }
                refs.elements = refs.elements.filter((x) => String(x.id) === String(keep.id) || !ids.includes(String(x.id)));
                refs.binding[String(keep.id)] = { images: [...new Set(imgs)], at: new Date().toISOString() };
                keep.shots = [...new Set(shots)];
                keep.aliases = [...new Set(aliases.filter((x) => refNameKey(x) !== refNameKey(keep.name)))];
                if (String(body.name || '').trim()) keep.name = String(body.name).trim();
                keep.state = (((refs.binding[String(keep.id)] || {}).images) || []).length ? 'bound' : 'pending';
                /* 被并掉的那几个元素，画布上的节点一起撤掉（保留下来的那个不动） */
                for (const x of els) {
                  if (String(x.id) === String(keep.id)) continue;
                  try { droppedNodes += dropElementNodes(root, x, '元素已合并到「' + String(keep.name) + '」'); } catch { /* 忽略 */ }
                }
              } else if (action === 'split') {
                /* 把一个元素按镜号切成两个（唐老板 → 唐老板 + 唐老板·年轻版 这类） */
                const el = findEl(body.id);
                if (!el) return sendJson(res, 404, { ok: false, error: '没有这个元素' });
                const move = (Array.isArray(body.shots) ? body.shots : []).map(String).filter(Boolean);
                if (!move.length) return sendJson(res, 400, { ok: false, error: '要给出要切出去的镜号 shots' });
                const name = String(body.name || '').trim();
                if (!name) return sendJson(res, 400, { ok: false, error: '新元素要有个名字' });
                const keepShots = (el.shots || []).map(String).filter((no) => !move.includes(no));
                el.shots = keepShots;
                refs.elements.push({
                  id: nextRefId(refs), name, base: String(body.base || el.base || el.name),
                  kind: REF_KINDS.includes(String(body.kind || el.kind)) ? String(body.kind || el.kind) : 'person',
                  aliases: Array.isArray(body.aliases) ? body.aliases.map(String) : [],
                  shots: move, state: 'pending',
                });
                notes.push('切出「' + name + '」（镜 ' + move.join(',') + '）');
              } else if (action === 'fromAsset') {
                /*
                 * 从素材库挑一张图绑到元素。素材库是**全局**的（用户 2026-11-05：
                 * 片里选素材看到的应该和全局素材库一样，不要过滤掉别的项目），
                 * 所以这里支持 `fromRoot`：图在别的片里就**复制进本片**再绑，
                 * 不引用外片路径（否则搬片/打包就断）。
                 */
                const el = findEl(body.id);
                if (!el) return sendJson(res, 404, { ok: false, error: '没有这个元素' });
                let src = String(body.src || '').replace(/\\/g, '/');
                if (src.includes('..')) return sendJson(res, 400, { ok: false, error: '路径不合法' });
                const fromRaw = String(body.fromRoot || '').replace(/[\\/]+$/, '');
                const fromRoot = fromRaw ? discoverProjects(roots, explicit).find((r) => r.toLowerCase() === fromRaw.toLowerCase()) : root;
                if (fromRaw && !fromRoot) return sendJson(res, 400, { ok: false, error: '来源项目不在已发现的项目里' });
                const sameFilm = String(fromRoot).toLowerCase() === String(root).toLowerCase();
                if (sameFilm && !src.startsWith('.film/assets/') && !src.startsWith(MATERIAL_DIR + '/')) {
                  return sendJson(res, 400, { ok: false, error: '只能从素材库或 素材/ 里选' });
                }
                const absSrc = join(fromRoot, ...src.split('/'));
                if (!existsSync(absSrc)) return sendJson(res, 404, { ok: false, error: '素材文件不在了：' + src });
                if (!sameFilm) {
                  /* 跨片：复制进本片 .film/assets/refs/，绑定指向副本 */
                  const base = safeMaterialName(src.split('/').pop() || 'ref');
                  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 12);
                  const rel = REF_COPY_DIR + '/' + stamp + '-' + base;
                  const absOut = join(root, ...rel.split('/'));
                  try {
                    mkdirSync(dirname(absOut), { recursive: true });
                    copyFileSync(absSrc, absOut);
                  } catch (e) {
                    return sendJson(res, 500, { ok: false, error: '复制失败：' + String((e && e.message) || e) });
                  }
                  notes.push('从「' + String(fromRoot).split(/[\\/]/).pop() + '」复制 1 张进来');
                  src = rel;
                }
                const curA = ((refs.binding[String(el.id)] || {}).images || []).slice();
                const nextA = body.replace ? [src] : [...new Set([...curA, src])];
                refs.binding[String(el.id)] = { images: nextA, at: new Date().toISOString() };
                el.state = 'bound';
                notes.push('从素材库绑了 1 张（' + nextA.length + ' 张）');
              } else if (action === 'upload') {
                /* body: {name, dataUrl} → 落盘到 素材/，返回相对路径；绑定由后续 bind 完成 */
                /* 2026-11-15：音频也走这条（音色参考音频由用户本地选进来） */
                const m = /^data:(image|audio)\/([a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(String(body.dataUrl || ''));
                if (!m) return sendJson(res, 400, { ok: false, error: '只收 base64 图片/音频' });
                const kindIn = m[1].toLowerCase();
                const extMap = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
                  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav',
                  'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.aac', 'audio/ogg': '.ogg', 'audio/flac': '.flac', 'audio/x-flac': '.flac' };
                const ext = extMap[String(kindIn + '/' + m[2]).toLowerCase()] || (kindIn === 'audio' ? '.mp3' : '.png');
                const buf = Buffer.from(m[3].replace(/\s+/g, ''), 'base64');
                const capMB = kindIn === 'audio' ? 20 : 12;
                if (buf.length > capMB * 1024 * 1024) return sendJson(res, 400, { ok: false, error: (kindIn === 'audio' ? '音频' : '图') + '太大（上限 ' + capMB + 'MB）' });
                const baseName = safeMaterialName(String(body.name || 'ref')).replace(/\.[^.]+$/,'');
                let rel = MATERIAL_DIR + '/' + baseName + ext;
                let k = 2;
                while (existsSync(join(root, ...rel.split('/')))) { rel = MATERIAL_DIR + '/' + baseName + '_' + k + ext; k += 1; }
                const absOut = join(root, ...rel.split('/'));
                mkdirSync(dirname(absOut), { recursive: true });
                writeFileSync(absOut, buf);
                return sendJson(res, 200, { ok: true, path: rel, bytes: buf.length });
              } else if (action === 'addMaterial') {
                /*
                 * 用户手加素材（2026-11-05 用户重新定义）：
                 * 元素只由 agent 提；**用户的加号只加素材**，系统自动编号「素材N」，
                 * 同一张图（内容指纹相同）在任何单元里再加都是同一个编号。
                 * 素材没有语义，用途由用户自己在提示词里写。
                 */
                let src = String(body.src || '').replace(/\\/g, '/');
                if (!src || src.includes('..')) return sendJson(res, 400, { ok: false, error: '路径不合法' });
                const fromRaw = String(body.fromRoot || '').replace(/[\\/]+$/, '');
                const fromRoot = fromRaw ? discoverProjects(roots, explicit).find((r) => r.toLowerCase() === fromRaw.toLowerCase()) : root;
                if (fromRaw && !fromRoot) return sendJson(res, 400, { ok: false, error: '来源项目不在已发现的项目里' });
                const sameFilm = String(fromRoot).toLowerCase() === String(root).toLowerCase();
                if (!/\.(png|jpe?g|webp|gif)$/i.test(src)) return sendJson(res, 400, { ok: false, error: '参考素材只能是图片' });
                const absSrc = join(fromRoot, ...src.split('/'));
                if (!existsSync(absSrc)) return sendJson(res, 404, { ok: false, error: '图不在了：' + src });
                if (!sameFilm) {
                  const base = safeMaterialName(src.split('/').pop() || 'ref');
                  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 12);
                  const rel = REF_COPY_DIR + '/' + stamp + '-' + base;
                  const absOut = join(root, ...rel.split('/'));
                  try {
                    mkdirSync(dirname(absOut), { recursive: true });
                    copyFileSync(absSrc, absOut);
                  } catch (e) {
                    return sendJson(res, 500, { ok: false, error: '复制失败：' + String((e && e.message) || e) });
                  }
                  src = rel;
                  notes.push('从「' + String(fromRoot).split(/[\\/]/).pop() + '」复制 1 张进来');
                }
                const added = attachMaterial(root, { image: src, shots: (Array.isArray(body.shots) ? body.shots : []).map(String) });
                if (!added.ok) return sendJson(res, 400, added);
                notes.push((added.reused ? '这张图已经在库里：' : '加了 ') + added.material.label
                  + '（镜 ' + (added.material.shots || []).join('/') + '）');
                /* 立刻回：后面那段 writeRefs(refs) 用的是进路由时读的旧对象，会把新素材冲掉 */
                trace('[参考素材] ' + root + ' addMaterial（' + notes.join('；') + '）');
                return sendJson(res, 200, { ...refsPayload(root), notes, droppedNodes });
              } else if (action === 'addVideoMaterial') {
                /*
                 * 参考视频（2026-12-02）：和 addMaterial 同一套规则 —— 本片直接挂，
                 * 别片的复制一份进来；内容相同复用同一条「视频N」。
                 */
                let src = String(body.src || '').replace(/\\/g, '/');
                if (!src || src.includes('..')) return sendJson(res, 400, { ok: false, error: '路径不合法' });
                if (!/\.(mp4|mov|webm)$/i.test(src)) return sendJson(res, 400, { ok: false, error: '参考视频只能是 mp4/mov/webm' });
                const fromRawV = String(body.fromRoot || '').replace(/[\\/]+$/, '');
                const fromRootV = fromRawV ? discoverProjects(roots, explicit).find((r) => r.toLowerCase() === fromRawV.toLowerCase()) : root;
                if (fromRawV && !fromRootV) return sendJson(res, 400, { ok: false, error: '来源项目不在已发现的项目里' });
                const absSrcV = join(fromRootV, ...src.split('/'));
                if (!existsSync(absSrcV)) return sendJson(res, 404, { ok: false, error: '视频不在了：' + src });
                if (String(fromRootV).toLowerCase() !== String(root).toLowerCase()) {
                  const base = safeMaterialName(src.split('/').pop() || 'ref.mp4');
                  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 12);
                  const rel = REF_COPY_DIR + '/' + stamp + '-' + base;
                  const absOut = join(root, ...rel.split('/'));
                  try {
                    mkdirSync(dirname(absOut), { recursive: true });
                    copyFileSync(absSrcV, absOut);
                  } catch (e) {
                    return sendJson(res, 500, { ok: false, error: '复制失败：' + String((e && e.message) || e) });
                  }
                  src = rel;
                  notes.push('从「' + String(fromRootV).split(/[\\/]/).pop() + '」复制 1 条视频进来');
                }
                const addedV = attachVideoMaterial(root, { video: src, shots: (Array.isArray(body.shots) ? body.shots : []).map(String) });
                if (!addedV.ok) return sendJson(res, 400, addedV);
                notes.push((addedV.reused ? '这条视频已经在库里：' : '加了 ') + addedV.material.label);
                trace('[参考视频] ' + root + ' addVideoMaterial（' + notes.join('；') + '）');
                return sendJson(res, 200, { ...refsPayload(root), notes, droppedNodes });
              } else if (action === 'dropMaterial') {
                const dropped = detachMaterial(root, { id: String(body.id || ''), shots: (Array.isArray(body.shots) ? body.shots : []).map(String) });
                if (!dropped.ok) return sendJson(res, 404, dropped);
                notes.push(dropped.gone ? ('删掉了 ' + dropped.label) : (dropped.label + ' 从这几镜撤掉'));
                trace('[参考素材] ' + root + ' dropMaterial（' + notes.join('；') + '）');
                return sendJson(res, 200, { ...refsPayload(root), notes });
              } else if (action === 'unitOptOut') {
                /* 单元级：这个单元不用某个主体的参考图（D39） */
                const unitId = String(body.unitId || '');
                const elId = String(body.elementId || '');
                if (!unitId || !elId) return sendJson(res, 400, { ok: false, error: '缺 unitId / elementId' });
                refs.unitOptOut = refs.unitOptOut && typeof refs.unitOptOut === 'object' ? refs.unitOptOut : {};
                const curOpt = (refs.unitOptOut[unitId] || []).map(String);
                const off = body.off !== false;
                refs.unitOptOut[unitId] = off ? [...new Set([...curOpt, elId])] : curOpt.filter((x) => x !== elId);
                if (!refs.unitOptOut[unitId].length) delete refs.unitOptOut[unitId];
                notes.push(off ? ('这个单元不用 ' + elId) : ('这个单元恢复 ' + elId));
              } else if (action === 'autobind') {
                const n = autoBindRefs(root);
                notes.push('自动匹配 ' + n + ' 个元素');
              } else {
                return sendJson(res, 400, { ok: false, error: '不认识的 action：' + action });
              }

              for (const el of refs.elements) {
                const imgs = ((refs.binding[String(el.id)] || {}).images) || [];
                if (String(el.state || '') !== 'skip') el.state = imgs.length ? 'bound' : 'pending';
              }
              writeRefs(root, refs); clearProjectCache();
              trace('[参考素材] ' + root + ' ' + action + (notes.length ? '（' + notes.join('；') + '）' : ''));
              return sendJson(res, 200, { ...refsPayload(root), notes });
            } catch (e) {
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/refs',
    );
    trace('已注册路由 /filmflow/refs');
  } catch (e) {
    trace('注册 /filmflow/refs 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- GET /filmflow/refs/file ---- 参考图缩略图（只伺服项目内的图片） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/refs/file',
          handler: async (req, res) => {
            try {
              const u0 = new URL(req.url || '/', 'http://x');
              const want = String(u0.searchParams.get('root') || '').replace(/[\\/]+$/, '').toLowerCase();
              const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === want);
              if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
              const rel = String(u0.searchParams.get('p') || '').replace(/\\/g, '/');
              if (!rel || rel.includes('..')) return sendJson(res, 400, { ok: false, error: '路径不合法' });
              const abs = join(root, ...rel.split('/'));
              if (!existsSync(abs)) return sendJson(res, 404, { ok: false, error: '没有这个文件' });
              const type = /\.(png)$/i.test(abs) ? 'image/png'
                : /\.(jpe?g)$/i.test(abs) ? 'image/jpeg'
                  : /\.(webp)$/i.test(abs) ? 'image/webp'
                    : /\.(gif)$/i.test(abs) ? 'image/gif' : '';
              if (!type) return sendJson(res, 400, { ok: false, error: '只伺服图片' });
              const buf = readFileSync(abs);
              res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400' });
              res.end(buf);
            } catch (e) {
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/refs/file',
    );
    trace('已注册路由 /filmflow/refs/file');
  } catch (e) {
    trace('注册 /filmflow/refs/file 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- /filmflow/media-node ---- 图片节点兼容器（D39 连接线）：
   *   GET  ?root=&key=         → 这个图片节点里有哪些图、归属哪个主体/元素、连到哪些单元
   *   POST {root,key,action}   → add（本地已落盘路径 / 跨片复制）/ remove
   * 写完立刻同步元素绑定（binding 是派生值）。
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/media-node',
          handler: async (req, res) => {
            try {
              const u0 = new URL(req.url || '/', 'http://x');
              let body = {};
              if (req.method === 'POST') body = JSON.parse(await readBody(req, MAX_UPLOAD_BODY));
              const want = String(req.method === 'POST' ? (body.root || '') : (u0.searchParams.get('root') || ''))
                .replace(/[\\/]+$/, '').toLowerCase();
              const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === want);
              if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
              const key = String(req.method === 'POST' ? (body.key || '') : (u0.searchParams.get('key') || ''));
              const idx = nodeIndexOf(root);
              const node = idx.get(key);
              if (!node) return sendJson(res, 404, { ok: false, error: '没有这个节点：' + key });
              const subject = node.parentKey;
              const subjNode = subject ? idx.get(subject) : null;
              const refs = cachedRefs(root);
              const element = (refs.elements || []).find((el) => String(el.nodeId || '') === subject
                || (!el.nodeId && subjNode && String(el.name || '').trim() === String(subjNode.title || '').trim())) || null;
              const unitsOf = () => {
                if (!element) return [];
                try {
                  const units = readUnits(root).units || [];
                  return units.filter((u) => {
                    const covers = (u.covers || []).map(String);
                    const shots = Array.isArray(element.shots) ? element.shots.map(String) : [];
                    if (shots.length) return shots.some((no) => covers.includes(no));
                    return false;
                  }).map((u) => String(u.id));
                } catch { return []; }
              };

              if (req.method !== 'POST') {
                return sendJson(res, 200, {
                  ok: true, key, title: String(node.title || ''),
                  subjectKey: subject, subjectTitle: subjNode ? String(subjNode.title || '') : '',
                  elementId: element ? String(element.id) : '', elementName: element ? String(element.name || '') : '',
                  units: unitsOf(),
                  images: mediaNodeImages(root, key),
                });
              }
              if (!requireToken(req, res)) return;
              const action = String(body.action || '');
              const all = cachedMediaNodes(root);
              const rec = all[key] && typeof all[key] === 'object' ? all[key] : { images: [] };
              rec.images = Array.isArray(rec.images) ? rec.images : [];
              /*
               * ★ 2026-11-13（用户：「两种情况都有，所以应该要两个按钮」）：
               *   'add'      = 参考图（生图的**输入**，生图时随请求发给模型）
               *   'setLatest'= **成品图**（已经做好的一张图，直接当这个节点的成片，不生成、不花钱）
               * 两者都写 .film/media.json，但落在不同字段：images[] vs latest。
               */
              if (action === 'setLatest') {
                let src = String(body.src || '').replace(/\\/g, '/');
                if (!src || src.includes('..')) return sendJson(res, 400, { ok: false, error: '路径不合法' });
                if (!/\.(png|jpe?g|webp|gif|mp3|wav|m4a|aac|ogg|flac)$/i.test(src)) return sendJson(res, 400, { ok: false, error: '媒体节点只收图片/音频' });
                const fromRaw0 = String(body.fromRoot || '').replace(/[\\/]+$/, '');
                const fromRoot0 = fromRaw0 ? discoverProjects(roots, explicit).find((r) => r.toLowerCase() === fromRaw0.toLowerCase()) : root;
                if (fromRaw0 && !fromRoot0) return sendJson(res, 400, { ok: false, error: '来源项目不在已发现的项目里' });
                const absSrc0 = join(fromRoot0, ...src.split('/'));
                if (!existsSync(absSrc0)) return sendJson(res, 404, { ok: false, error: '图不在了：' + src });
                if (String(fromRoot0).toLowerCase() !== String(root).toLowerCase()) {
                  const base0 = safeMaterialName(src.split('/').pop() || 'out');
                  const stamp0 = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 12);
                  const rel0 = REF_COPY_DIR + '/' + stamp0 + '-' + base0;
                  const absOut0 = join(root, ...rel0.split('/'));
                  try {
                    mkdirSync(dirname(absOut0), { recursive: true });
                    copyFileSync(absSrc0, absOut0);
                  } catch (e) {
                    return sendJson(res, 500, { ok: false, error: '复制失败：' + String((e && e.message) || e) });
                  }
                  src = rel0;
                }
                const size0 = (() => { try { return statSync(join(root, ...src.split('/'))).size; } catch { return 0; } })();
                rec.latest = { src, type: String(body.type || '') === 'audio' ? 'audio' : 'image', at: new Date().toISOString(), by: 'user', manual: true, bytes: size0 };
                all[key] = rec;
                writeMediaNodes(root, all); clearProjectCache();
                try { syncRefsFromNodes(root); } catch { /* 忽略 */ }
                trace('[图片节点] ' + root + ' ' + key + ' 放成品图 ' + src);
                return sendJson(res, 200, { ok: true, key, latest: rec.latest, images: mediaNodeImages(root, key) });
              }
              /*
               * 清掉这个节点的那张图（2026-12-10：图片节点只有一张图，换图=setLatest，删=clearLatest）。
               * 老的 `images[]` 也一并清 —— 那个字段已经废弃（迁移时收成一张了）。
               */
              if (action === 'clearLatest') {
                delete rec.latest;
                if (Array.isArray(rec.images)) rec.images = [];
                all[key] = rec;
                writeMediaNodes(root, all); clearProjectCache();
                try { syncRefsFromNodes(root); } catch { /* 忽略 */ }
                trace('[图片节点] ' + root + ' ' + key + ' 清掉图');
                return sendJson(res, 200, { ok: true, key, latest: null, images: mediaNodeImages(root, key) });
              }
              if (action === 'add') {
                let src = String(body.src || '').replace(/\\/g, '/');
                if (!src || src.includes('..')) return sendJson(res, 400, { ok: false, error: '路径不合法' });
                if (!/\.(png|jpe?g|webp|gif|mp3|wav|m4a|aac|ogg|flac)$/i.test(src)) return sendJson(res, 400, { ok: false, error: '媒体节点只收图片/音频' });
                const fromRaw = String(body.fromRoot || '').replace(/[\\/]+$/, '');
                const fromRoot = fromRaw ? discoverProjects(roots, explicit).find((r) => r.toLowerCase() === fromRaw.toLowerCase()) : root;
                if (fromRaw && !fromRoot) return sendJson(res, 400, { ok: false, error: '来源项目不在已发现的项目里' });
                const absSrc = join(fromRoot, ...src.split('/'));
                if (!existsSync(absSrc)) return sendJson(res, 404, { ok: false, error: '图不在了：' + src });
                if (String(fromRoot).toLowerCase() !== String(root).toLowerCase()) {
                  const base = safeMaterialName(src.split('/').pop() || 'ref');
                  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 12);
                  const rel = REF_COPY_DIR + '/' + stamp + '-' + base;
                  const absOut = join(root, ...rel.split('/'));
                  try {
                    mkdirSync(dirname(absOut), { recursive: true });
                    copyFileSync(absSrc, absOut);
                  } catch (e) {
                    return sendJson(res, 500, { ok: false, error: '复制失败：' + String((e && e.message) || e) });
                  }
                  src = rel;
                }
                if (!rec.images.some((im) => String(im.src) === src)) {
                  rec.images.push({ id: 'i' + (rec.images.length + 1) + '_' + Date.now().toString(36), src, by: 'upload', at: new Date().toISOString() });
                }
                all[key] = rec;
                writeMediaNodes(root, all); clearProjectCache();
                try { syncRefsFromNodes(root); } catch { /* 忽略 */ }
                trace('[图片节点] ' + root + ' ' + key + ' 加图 ' + src);
                /*
                 * ★ 画风参考图换了 ⇒ 叫醒 agent 重写口径（2026-11-10 用户：「图改了文字到底会不会改」）。
                 * 现状是**不会**：图在生成时实时取，文字是抄过去的快照。宿主没法自己"看图重写"，
                 * 所以这里把活派给它，并把三处要改的地方一次说清。
                 */
                try {
                  if (autoWake && element && String(element.kind || '') === 'look') {
                    /* ★ 只给文件名时 agent 说"我看不到图"（2026-11-13 17:23 实测）—— 连绝对路径一起给。 */
                    const names = mediaNodeImages(root, key).map((im) => {
                      const rel = String(im.src || '');
                      return rel.split('/').pop() + '（' + join(root, ...rel.split('/')) + '）';
                    });
                    wakeAgent(ctx, root, roots[0],
                      '【片场插件】画风参考图变了（现在 ' + names.length + ' 张：' + names.join(' / ') + '）。\n'
                      + '口径文字还是旧的——图是生成时实时带上的，文字是抄过去的。**先用 read_image 把上面这些图看一遍**（路径已经给了），再照着新图重写三处：\n'
                      + '1) 画风节点正文（一句话口径：媒介 + 画风 + 色调 + 质感）；\n'
                      + '2) 分镜「画风」列的所有行；\n'
                      + '3) 各元素图片节点的风格提示词。\n'
                      + '改完拿旧口径的关键词搜一遍，命中 0 才算完。', trace);
                  }
                } catch (e) { trace('[叫醒失败] ' + String((e && e.message) || e)); }
                return sendJson(res, 200, { ok: true, key, images: mediaNodeImages(root, key), units: unitsOf(), elementId: element ? String(element.id) : '' });
              }
              if (action === 'remove') {
                const want2 = String(body.src || '');
                rec.images = rec.images.filter((im) => String(im.src) !== want2);
                all[key] = rec;
                writeMediaNodes(root, all); clearProjectCache();
                try { syncRefsFromNodes(root); } catch { /* 忽略 */ }
                /* 画风图画少了也要重写口径（同 add 分支） */
                try {
                  if (autoWake && element && String(element.kind || '') === 'look') {
                    /* ★ 只给文件名时 agent 说"我看不到图"（2026-11-13 17:23 实测）—— 连绝对路径一起给。 */
                    const names = mediaNodeImages(root, key).map((im) => {
                      const rel = String(im.src || '');
                      return rel.split('/').pop() + '（' + join(root, ...rel.split('/')) + '）';
                    });
                    wakeAgent(ctx, root, roots[0],
                      '【片场插件】画风参考图被撤掉了（现在 ' + names.length + ' 张' + (names.length ? '：' + names.join(' / ') : '') + '）。\n'
                      + '**先 read_image 看一眼现在的图**（路径已经给了），再重写口径：画风节点正文 → 分镜「画风」列 → 各元素图片的风格提示词；没图了就说清"风格只靠文字"。',
                      trace);
                  }
                } catch (e) { trace('[叫醒失败] ' + String((e && e.message) || e)); }
                return sendJson(res, 200, { ok: true, key, images: mediaNodeImages(root, key) });
              }
              return sendJson(res, 400, { ok: false, error: '不认识的 action：' + action });
            } catch (e) {
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/media-node',
    );
    trace('已注册路由 /filmflow/media-node');
  } catch (e) {
    trace('注册 /filmflow/media-node 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- POST /filmflow/apply ---- 下游直写（上游改动引起过期时，agent 可直接写） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/apply',
          handler: async (req, res) => {
            if (req.method !== 'POST') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST' });
              res.end('只支持 POST');
              return;
            }
            let body;
            try {
              body = JSON.parse(await readBody(req));
            } catch {
              sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
              return;
            }
            const wanted = String(body?.root || '').replace(/[\\/]+$/, '').toLowerCase();
            const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === wanted);
            if (!root) {
              sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
              return;
            }
            try {
              const r = applyDownstream(root, body || {});
              /* 下游直写也会改行数（加镜/删镜）⇒ 先补单元，再按新表重算提示词 */
              try { const made = autoCoverUnits(root); if (made) r.unitsMade = made; } catch { /* 忽略 */ }
              /* 表格变了 ⇒ 程序源的单元提示词立刻按新表重算（2026-11-13：自动，不用重交分组） */
              try { const made = refreshProgramPrompts(root); if (made) r.refreshed = made; } catch { /* 忽略 */ }
              try { const sp = syncStylePrompts(root); if (sp) r.styleSynced = sp; } catch { /* 忽略 */ }
              sendJson(res, 200, r);
            } catch (e) {
              const msg = String((e && e.message) || e);
              trace('[下游直写被拒] ' + msg);
              sendJson(res, 409, { ok: false, error: msg });
            }
          },
        }),
      'filmflow: POST /filmflow/apply',
    );
    trace('已注册路由 /filmflow/apply');
  } catch (e) {
    trace('注册 /filmflow/apply 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- 媒体生成：模型 / 提交 / 状态 / 取消 ---- */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/media',
          handler: async (req, res) => {
            let body = {};
            let action = 'models';
            try {
              const u = new URL(req.url || '/', 'http://127.0.0.1');
              action = String(u.searchParams.get('action') || 'models');
              if (req.method === 'POST') {
                body = JSON.parse(await readBody(req));
                action = String(body.action || action);
              }
              const wantRoot = String(
                req.method === 'POST' ? body.root : new URL(req.url, 'http://x').searchParams.get('root') || '',
              ).replace(/[\\/]+$/, '').toLowerCase();
              const root = wantRoot
                ? discoverProjects(roots, explicit).find((r) => r.toLowerCase() === wantRoot)
                : '';

              if (action === 'models') {
                const isArk = MEDIA.providerName() === "ark";
                sendJson(res, 200, {
                  ok: true,
                  provider: isArk ? "ark" : "pippit",
                  image: isArk ? MEDIA.arkModels('image') : MEDIA.IMAGE_MODELS,
                  video: isArk ? MEDIA.arkModels('video') : MEDIA.VIDEO_MODELS,
                  /* 音频：2026-12-02 用户定「只先接方舟的 Seed Audio 1.5」
                   * ⇒ 只下发 AUDIO_PUBLIC_MODELS；1.0（豆包语音）/ 3.0（未授权）不出现 */
                  audio: isArk ? MEDIA.AUDIO_PUBLIC_MODELS : {},
                  credit: isArk ? "" : await MEDIA.credit(),
                  hasKey: MEDIA.hasKey(),
                });
                return;
              }
              if (action === 'credit') {
                sendJson(res, 200, { ok: true, credit: await MEDIA.credit() });
                return;
              }
              if (action === 'usage') {
                /* 画布右上角要显示：实时余额 + 最近生成记录（本地记的，官方没有用量接口） */
                const wantRoot2 = String(body.root || '').replace(/[\\/]+$/, '').toLowerCase();
                const root2 = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === wantRoot2) || '';
                sendJson(res, 200, {
                  ok: true,
                    credit: MEDIA.providerName() === "ark" ? "" : await MEDIA.credit(),
                  usage: root2 ? MEDIA.readUsage(root2, 20) : [],
                });
                return;
              }
              if (!root) {
                if (action === 'usage') {
                  sendJson(res, 200, { ok: true, credit: await MEDIA.credit(), usage: [] });
                  return;
                }
                sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
                return;
              }
              if (action === 'jobs') {
                sendJson(res, 200, { ok: true, jobs: MEDIA.listJobs(root) });
                return;
              }
              /* 下面这些都是**写**操作：用户点按钮才会走到；带写令牌 */
              if (!requireToken(req, res)) return;
              if (action === 'gen') {
                const p = buildProject(root);
                const r = MEDIA.startJob(root, p.stages || [], String(body.key || ''));
                trace('[媒体] 用户点了生成：' + String(body.key || ''));
                sendJson(res, 200, r);
                return;
              }
              if (action === 'cancel') {
                sendJson(res, 200, MEDIA.cancelJob(root, String(body.key || '')));
                return;
              }
              if (action === 'set') {
                /* 只改**配置**（提示词/模型/参数），不触发生成 —— agent 也走这条。 */
                const declPathAbs = join(root, DECL);
                const { decl } = readDecl(declPathAbs);
                const ch = structureOp(root, {
                  type: 'setMedia',
                  key: String(body.key || ''),
                  fields: body.fields || {},
                });
                sendJson(res, 200, ch);
                return;
              }
              sendJson(res, 400, { ok: false, error: '不认识的 action：' + action });
            } catch (e) {
              const msg = String((e && e.message) || e);
              trace('[媒体] 失败：' + msg);
              sendJson(res, 400, { ok: false, error: msg });
            }
          },
        }),
      'filmflow: /filmflow/media',
    );

    /* ---- /filmflow/gen ---- 分镜表的**行内生成**（2026-11-03：生成不再是一个节点） ----
     *
     * 行不是节点，但生成器要一个带 key/media 的对象 ⇒ 见 media service 的 startJobFor。
     * 归属键统一 `镜<镜号>`，资产/用量都记在它名下（行删了成片也还在素材库里）。
     */
    try {
      ctx.effect(
        () =>
          webServer.register({
            kind: 'exact',
            path: '/filmflow/gen',
            handler: async (req, res) => {
              try {
                const u0 = new URL(req.url || '/', 'http://x');
                const wantRoot = String(
                  req.method === 'POST' ? '' : (u0.searchParams.get('root') || ''),
                ).replace(/[\\/]+$/, '').toLowerCase();
                let body = {};
                if (req.method === 'POST') {
                  body = JSON.parse(await readBody(req));
                }
                const want = String(req.method === 'POST' ? (body.root || '') : u0.searchParams.get('root') || '')
                  .replace(/[\\/]+$/, '').toLowerCase();
                const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === want);
                if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });

                if (req.method !== 'POST') {
                  /* 读：每一行现在是什么状态 */
                  const jobs = MEDIA.listJobs(root);
                  const assets = MEDIA.readAssets(root).items || [];
                  const gen = readGen(root);
                  const rows = {};
                  const nos = new Set([...Object.keys(gen.rows), ...jobs.map((j) => String(j.key).replace(/^镜/, ''))]);
                  for (const no of nos) rows[no] = genStateOf(root, no, jobs, assets);
                  return sendJson(res, 200, { ok: true, rows, orphans: gen.orphans });
                }

                if (!requireToken(req, res)) return;
                const action = String(body.action || 'gen');
                const no = String(body.no == null ? '' : body.no).trim();

                /*
                 * ★ 单元级操作（2026-11-03）：一个单元 = 一次生成任务，覆盖 1..N 个镜。
                 *   genUnit / cancelUnit / setUnitPrompt —— 键统一 `组<id>`，
                 *   成片和用量都记在单元名下，组内各行只是"分到哪一段"。
                 */
                const unitId = String(body.id || '').trim();
                /*
                 * 存生成参数（清晰度/模型/比例）。界面只给下拉选择，不让人手填；
                 * 参数跟着"生成单元"走 —— 一次任务只有一套参数。
                 */
                if (action === 'setParams') {
                  const gen = readGen(root);
                  const P = body.params && typeof body.params === 'object' ? body.params : {};
                  const clean = {};
                  for (const k of ['model', 'resolution', 'ratio', 'durationSec']) {
                    if (P[k] !== undefined && P[k] !== null && String(P[k]) !== '') clean[k] = P[k];
                  }
                  if (unitId) {
                    const cur0 = (gen.unitRows || {})[unitId] || { attempts: [] };
                    cur0.params = { ...(cur0.params || {}), ...clean };
                    /* 参数是谁定的：用户在画布上改 ⇒ human（agent 的写入会标 agent） */
                    cur0.paramsSource = 'human';
                    cur0.updatedAt = new Date().toISOString();
                    gen.unitRows = { ...(gen.unitRows || {}), [unitId]: cur0 };
                    writeGen(root, gen);
                    return sendJson(res, 200, { ok: true, id: unitId, params: cur0.params });
                  }
                  if (!no) return sendJson(res, 400, { ok: false, error: '要给镜号（no）或单元号（id）' });
                  const cur1 = gen.rows[no] || { attempts: [] };
                  cur1.params = { ...(cur1.params || {}), ...clean };
                  cur1.paramsSource = 'human';
                  cur1.updatedAt = new Date().toISOString();
                  gen.rows[no] = cur1;
                  writeGen(root, gen);
                  return sendJson(res, 200, { ok: true, no, params: cur1.params });
                }
                if (unitId && ['genUnit', 'cancelUnit', 'setUnitPrompt', 'editAsset', 'extendAsset'].includes(action)) {
                  const U = readUnits(root);
                  const u = U.units.find((x) => String(x.id) === unitId);
                  if (!u) return sendJson(res, 404, { ok: false, error: '没有这个生成单元：' + unitId + '（先用 filmflow_units 分好组）' });
                  const key = unitKeyOf(unitId);
                  if (action === 'cancelUnit') return sendJson(res, 200, MEDIA.cancelJob(root, key));
                  /*
                   * 视频编辑 / 延长（2026-12-02）：对**已有成片**动手，不当参考、不重新生成。
                   * 官方：编辑 duration=-1、ratio=adaptive；延长可设 4–30、ratio=adaptive。
                   * 提示词动词由程序注入 —— 否则模型按"参考"处理，给你重拍一条。
                   */
                  if (action === 'editAsset' || action === 'extendAsset') {
                    const assetId = String(body.assetId || '');
                    const items = (MEDIA.readAssets(root).items || []);
                    const srcAsset = items.find((a) => String(a.id || '') === assetId);
                    if (!srcAsset || !srcAsset.src) return sendJson(res, 404, { ok: false, error: '找不到这条成片：' + assetId });
                    const instr = String(body.text || '').trim();
                    if (!instr) return sendJson(res, 400, { ok: false, error: '写一句要改什么（编辑）或续写什么（延长）' });
                    const isExtend = action === 'extendAsset';
                    const prompt = isExtend
                      ? ('延长视频，衔接 @视频1 画面内容和主体继续生成：' + instr + '。保持人物主体、场景、画面风格、声音音效一致。')
                      : ('编辑 @视频1，保持人物、动作及画风不变，仅：' + instr);
                    const durE = isExtend ? Math.max(4, Math.min(30, Number(body.durationSec) || 5)) : -1;
                    const rE = MEDIA.startJobFor(root, {
                      key,
                      title: '组' + unitId + (isExtend ? '（延长）' : '（编辑）'),
                      media: {
                        type: 'video',
                        model: String(body.model || 'doubao-seedance-2-5-260628'),
                        prompt,
                        videoUrls: [String(srcAsset.src)],
                        durationSec: durE,
                        ratio: 'adaptive',
                        resolution: String(body.resolution || (srcAsset.params && srcAsset.params.resolution) || '720p'),
                        generateAudio: true,
                        watermark: false,
                        taskType: isExtend ? 'extend' : 'edit',
                        from: assetId,
                      },
                    });
                    trace('[视频' + (isExtend ? '延长' : '编辑') + '] ' + unitId + ' ← ' + assetId + '：' + instr.slice(0, 40));
                    return sendJson(res, 200, { ok: true, id: unitId, assetId, mode: isExtend ? 'extend' : 'edit', taskId: String((rE && rE.taskId) || '') });
                  }
                  const gen = readGen(root);
                  const cur = (gen.unitRows || {})[unitId] || { attempts: [] };
                  if (action === 'setUnitPrompt') {
                    const txt = String(body.prompt == null ? '' : body.prompt);
                    cur.id = unitId;
                    cur.covers = (u.covers || []).map(String);
                    cur.prompt = txt;
                    /*
                     * 「保存提示词」不等于「我改过」（2026-11-15 实测踩到）：
                     * 打开弹层看一眼就点保存，会把当时的程序稿冻成 human，从此再也不跟着表格重算 ——
                     * 测试6 的 u03 就是这么留成旧格式的（文字和上一次提交的稿一字不差）。
                     * 所以先比一次程序稿：一模一样就还记 program（还要不要 human 的语义，看的是"有没有改"）。
                     */
                    let sameAsProgram = false;
                    try {
                      const rowsAllS = storyboardRows(root, readDecl(join(root, DECL)).decl);
                      const wantS = new Set((u.covers || []).map(String));
                      const rowsS = rowsAllS.filter((r) => wantS.has(String(r.no)));
                      const refsS = refsForUnit(root, u, rowsAllS);
                      const durS = rowsS.reduce((a, r) => a + (Number(r.dur) || 0), 0) || Number(u.durationSec) || 0;
                      const progS = composeUnitPromptV2({ rows: rowsS, refs: refsS, durationSec: durS, voices: voicesForUnit(root, refsS, rowsS), looks: looksForUnit(root, u.covers), videos: videosForUnit(root, u) });
                      const norm = (s) => String(s || '').replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
                      sameAsProgram = !!norm(progS) && norm(progS) === norm(txt);
                    } catch { /* 比不出来就当人改过，保守 */ }
                    cur.source = sameAsProgram ? 'program' : 'human';
                    cur.updatedAt = new Date().toISOString();
                    gen.unitRows = { ...(gen.unitRows || {}), [unitId]: cur };
                    writeGen(root, gen);
                    return sendJson(res, 200, { ok: true, id: unitId, prompt: cur.prompt, source: cur.source, sameAsProgram });
                  }
                  const decl0 = readDecl(join(root, DECL)).decl;
                  const wantNos = new Set((u.covers || []).map(String));
                  const allRows0 = storyboardRows(root, decl0);
                  const rowsIn = allRows0.filter((r) => wantNos.has(String(r.no)));
                  /* 参考素材：每次生成前按当前绑定重算编号（换图/新绑都不需要改提示词） */
                  const refList = refsForUnit(root, u, allRows0);
                  const matList = materialsForUnit(root, u);
                  /* 音色（参考音频）：按当前绑定/音频节点现算，编号进提示词，路径进请求 */
                  const voicesIn = voicesForUnit(root, refList, rowsIn);
                  const lookLine0 = lookTextForShots(root, u.covers || []);
                  /*
                   * ★ 2026-11-15：**发送时重新按 V2 拼**，不再走 injectLookSection/withFreshRefs（旧格式）。
                   *   原因：老 composer 会把【参考素材职责】【画风】整段剥掉再按旧写法塞回，
                   *   于是"存着的是合规的、发出去的还是旧的"—— 这就是上一轮看起来改好了其实没生效的坑。
                   *   `source==="human"`（用户手改过）的稿子原样发，程序不覆盖人的字。
                   */
                  const durRows = rowsIn.reduce((a, r) => a + (Number(r.dur) || 0), 0) || Number(u.durationSec) || 0;
                  const human = String(cur.source || "") === "human" && String(cur.prompt || "").trim() && (body.prompt == null);
                  let prompt = "";
                  if (human) {
                    prompt = String(cur.prompt).trim();
                  } else if (body.prompt != null && String(body.prompt).trim()) {
                    prompt = String(body.prompt).trim();   /* 画布上传进来的那一份（人临时改的） */
                  } else {
                    try { prompt = composeUnitPromptV2({ rows: rowsIn, refs: refList, durationSec: durRows, voices: voicesIn }); } catch (e) { trace("[单元生成] V2 拼装失败：" + String((e && e.message) || e)); }
                    prompt = appendMaterialDuties(prompt, refList, matList);
                    if (!prompt) prompt = injectLookSection(withFreshRefs(composeUnitPrompt(rowsIn, refList, matList, looksForUnit(root, u.covers).map((x) => x.text).join('；')), rowsIn, refList, matList, voicesIn), lookLine0);
                  }
                  trace("[单元生成] 提示词口径=" + (human ? "human(原样)" : (body.prompt != null ? "画布传入" : "program-v2")) + "，字数=" + prompt.length);
                  if (!prompt) return sendJson(res, 400, { ok: false, error: '这个单元没有提示词（组内各镜的画面/台词都是空？）' });
                  const model = String(body.model || cur.model || U.model || DEFAULT_VIDEO_MODEL);
                  const stored = cur.params && typeof cur.params === 'object' ? cur.params : {};
                  /* 参考图 / 音色参考的实际提交清单（2026-11-15：V2 重写时把这两个变量漏掉了 ⇒ refImgs is not defined） */
                  const refBlockNow = refsBlock(rowsIn, refList, matList, voicesIn);
                  const refImgs = refBlockNow.images;
                  /*
                   * 事后可核对：提示词里的 @图片N 到底对应哪张图、尺寸多大、发出去是什么顺序。
                   * 2026-11-16 用户问过两次"新图到底请求上去了吗"——只记名字（"设备台面"）证明不了
                   * 换没换图，所以这里连**文件名和像素**一起记。
                   */
                  if (refBlockNow.numbered && refBlockNow.numbered.length) {
                    const parts = [];
                    let k = 0;
                    for (const x of refBlockNow.numbered) {
                      const rng = '@图片' + x.from + (x.to > x.from ? '~' + x.to : '');
                      const imgs = refImgs.slice(k, k + (x.to - x.from + 1)).map((rel) => {
                        const abs0 = join(root, ...String(rel).split('/'));
                        const d = imageDims(abs0);
                        return String(rel).split('/').pop() + (d ? ' ' + d.w + '×' + d.h : '');
                      });
                      k += x.to - x.from + 1;
                      parts.push(rng + '=' + x.name + '[' + imgs.join(', ') + ']');
                    }
                    trace('[单元生成] ' + unitId + ' 图序：' + parts.join('；') + '（共 ' + refImgs.length + ' 张）');
                  }
                  const audioRefs = refBlockNow.audios || [];
                  if (audioRefs.length) trace('[单元生成] ' + unitId + ' 带音色参考 ' + audioRefs.length + ' 段：' + audioRefs.join(' / '));
                  /*
                   * ★ 2026-11-16 预检（用户：「帮我看看我刚刚重新生成的 U13 有没有生成成功」→ 没成功）：
                   *   那次把一张 265×384 的截图设成设备台面参考图，方舟直接 400：
                   *   「expected the width to be at least 300px」—— 任务已经提交出去才报错，白等一轮。
                   *   参考图每边至少 300px 是硬门槛，提交前先量，不合格就别发出去。
                   */
                  {
                    const bad = [];
                    for (const rel of refImgs) {
                      const abs0 = join(root, ...String(rel).split('/'));
                      const d = imageDims(abs0);
                      if (d && (d.w < REF_MIN_SIDE || d.h < REF_MIN_SIDE)) bad.push(String(rel) + '（' + d.w + '×' + d.h + '）');
                    }
                    if (bad.length) {
                      const msg = '参考图太小，方舟不收（每边至少 ' + REF_MIN_SIDE + 'px）：' + bad.join('、')
                        + ' —— 换成大图，或把这张放大后再绑（画布上换完再点生成；这次没有提交、没花钱）';
                      trace('[单元生成] ' + unitId + ' 拦下：' + msg);
                      return sendJson(res, 400, { ok: false, error: msg });
                    }
                  }
                  const r = MEDIA.startJobFor(root, {
                    key,
                    title: '组' + unitId + '（镜' + (u.covers || []).join('/') + '）',
                    media: {
                      ...stored,
                      ...(body.params || {}),
                      type: 'video',
                      model,
                      prompt,
                      imageUrls: refImgs,
                      videoUrls: (videosForUnit(root, u) || []).map((v) => v.video),
                      audioUrls: audioRefs,
                      durationSec: Number(u.durationSec) || 0,
                    },
                  });
                  cur.id = unitId;
                  cur.covers = (u.covers || []).map(String);
                  cur.prompt = prompt;
                  cur.model = model;
                  cur.durationSec = Number(u.durationSec) || 0;
                  cur.attempts = [...(cur.attempts || []), { at: new Date().toISOString(), model, prompt: prompt.slice(0, 400) }].slice(-20);
                  cur.updatedAt = new Date().toISOString();
                  gen.unitRows = { ...(gen.unitRows || {}), [unitId]: cur };
                  writeGen(root, gen);
                  trace('[单元生成] ' + unitId + ' 镜' + (u.covers || []).join('/') + ' ' + model + ' ' + (Number(u.durationSec) || '?') + 's');
                  return sendJson(res, 200, r);
                }
                if (!no) return sendJson(res, 400, { ok: false, error: '要给镜号（no）' });

                if (action === 'cancel') {
                  return sendJson(res, 200, MEDIA.cancelJob(root, genKeyOf(no)));
                }
                if (action === 'setPrompt') {
                  const gen = readGen(root);
                  const cur = gen.rows[no] || { attempts: [] };
                  cur.prompt = String(body.prompt == null ? '' : body.prompt);
                  cur.source = 'human';
                  if (body.model) cur.model = String(body.model);
                  cur.updatedAt = new Date().toISOString();
                  gen.rows[no] = cur;
                  writeGen(root, gen);
                  return sendJson(res, 200, { ok: true, no, prompt: cur.prompt });
                }
                if (action === 'gen') {
                  const gen = readGen(root);
                  const cur = gen.rows[no] || { attempts: [] };
                  const prompt = String(body.prompt != null && String(body.prompt).trim()
                    ? body.prompt
                    : (cur.prompt || '')).trim();
                  if (!prompt) {
                    return sendJson(res, 400, { ok: false, error: '这一行还没有提示词：先让 agent 汇总，或在行详情里写' });
                  }
                  const type = String(body.type || cur.type || 'video');
                  const model = String(body.model || cur.model || '');
                  const storedRow = cur.params && typeof cur.params === 'object' ? cur.params : {};
                  const r = MEDIA.startJobFor(root, {
                    key: genKeyOf(no),
                    title: '镜' + no,
                    media: { ...storedRow, ...(body.params || {}), type, model, prompt },
                  });
                  cur.prompt = prompt;
                  cur.model = model;
                  cur.type = type;
                  cur.attempts = [...(cur.attempts || []), { at: new Date().toISOString(), model, type, prompt: prompt.slice(0, 400) }].slice(-20);
                  cur.updatedAt = new Date().toISOString();
                  gen.rows[no] = cur;
                  writeGen(root, gen);
                  trace('[行内生成] 镜' + no + ' ' + type + ' ' + model);
                  return sendJson(res, 200, r);
                }
                return sendJson(res, 400, { ok: false, error: '不认识的 action：' + action });
              } catch (e) {
                const msg = String((e && e.message) || e);
                trace('[行内生成] 失败：' + msg);
                sendJson(res, 400, { ok: false, error: msg });
              }
            },
          }),
        'filmflow: /filmflow/gen',
      );
      trace('已注册路由 /filmflow/gen');
    } catch (e) {
      trace('注册 /filmflow/gen 抛出: ' + String((e && e.stack) || e));
    }

    /* ---- POST /filmflow/reference ---- 参考资料文件（2026-11-02：点按钮选文件，不手填） */
    try {
      ctx.effect(
        () =>
          webServer.register({
            kind: 'exact',
            path: '/filmflow/reference',
            handler: async (req, res) => {
              if (!requireToken(req, res)) return;
              if (req.method !== 'POST') {
                res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST' });
                res.end('只支持 POST');
                return;
              }
              let body = {};
              try {
                /* 上限 64MB：base64 之后大概能装 45MB 的原稿，够用了 */
                body = JSON.parse((await readBody(req, 64 * 1024 * 1024)) || '{}');
              } catch {
                sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
                return;
              }
              try {
                const wantRoot = String(body.root || '').replace(/[\\/]+$/, '').toLowerCase();
                const root = wantRoot
                  ? discoverProjects(roots, explicit).find((r) => r.toLowerCase() === wantRoot)
                  : '';
                if (!root) throw new Error('没有这个项目：' + String(body.root || ''));
                const dir = join(root, '参考');
                const ONLY = new Set(['.docx', '.txt', '.md', '.markdown']);
                const safeName = (raw) => {
                  const base = String(raw || '').split(/[\\/]/).pop().replace(/[<>:"|?*\u0000-\u001f]/g, '').trim();
                  if (!base || base === '.' || base === '..') throw new Error('文件名不合法：' + String(raw || ''));
                  const ext = ('.' + (String(base).split('.').pop() || '')).toLowerCase();
                  if (!ONLY.has(ext)) throw new Error('只收 Word(.docx) / TXT / Markdown：' + base);
                  return base;
                };
                const action = String(body.action || 'add');
                if (action === 'add') {
                  const list = Array.isArray(body.files) ? body.files : [];
                  if (!list.length) throw new Error('没有文件');
                  mkdirSync(dir, { recursive: true });
                  const added = [];
                  for (const f of list) {
                    const name = safeName(f && f.name);
                    const buf = Buffer.from(String((f && f.data) || ''), 'base64');
                    if (!buf.length) throw new Error('文件是空的：' + name);
                    if (buf.length > 20 * 1024 * 1024) throw new Error('单个文件不能超过 20MB：' + name);
                    writeFileSync(join(dir, name), buf);
                    added.push(name);
                  }
                  sendJson(res, 200, { ok: true, added });
                  wakeForRefs(ctx, roots[0], root, '加了 ' + added.length + ' 个文件：' + added.join('、'), trace);
                  return;
                }
                if (action === 'remove') {
                  const name = safeName(body.name);
                  /*
                   * ⚠ 这里**不能用 rmSync**（2026-11-02 实测）：Node 24.13 在这台机器上删文件名带《》的文件
                   * 会**原生崩进程**（退出码 0xC0000409，try/catch 都兜不住）—— 用户桌面上就是这么把片场服务弄挂的。
                   * unlinkSync 同样删文件、不崩。
                   */
                  if (existsSync(join(dir, name))) unlinkSync(join(dir, name));
                  sendJson(res, 200, { ok: true, removed: name });
                  wakeForRefs(ctx, roots[0], root, '删掉了 ' + name, trace);
                  return;
                }
                throw new Error('不认识的 action：' + action);
              } catch (e) {
                sendJson(res, 400, { ok: false, error: String((e && e.message) || e) });
              }
            },
          }),
        'filmflow: POST /filmflow/reference',
      );
      trace('已注册路由 /filmflow/reference');
    } catch (e) {
      trace('注册 /filmflow/reference 抛出: ' + String((e && e.stack) || e));
    }

    trace('已注册路由 /filmflow/media');
  } catch (e) {
    trace('注册 /filmflow/media 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- 设置：API Key（开箱即用必需 —— 用户自己填，不回显） ---- */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/keys',
          handler: async (req, res) => {
            try {
              const home = process.env.DSH_HOME || join(process.env.USERPROFILE || '', '.dsh');
              const file = join(home, '.credentials.yaml');
              const read = () => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
              /*
               * 凭据文件两种写法都要认（2026-10-28 实测：DSH 设置页写出的是**流式**
               * `refs: { DEEPSEEK_API_KEY: sk-… }`，不是块式缩进）：
               *   · 流式：refs: { KEY: value, KEY2: value2 }
               *   · 块式：refs:\n  KEY: value\n  KEY2: value2
               * 只认块式的话 GET 会误报"未配置"，upsert 还会写出重复的 refs 段（YAML 直接坏）。
               */
              const keyRe = (k) => new RegExp('(^|[\\s{,])\\s*' + k + '\\s*:\\s*("[^"]*"|[^,}\\r\\n]*)');
              const has = (raw, k) => {
                const m = keyRe(k).exec(String(raw || ''));
                return !!m && String(m[2] || '').trim().replace(/^"|"$/g, '') !== '';
              };
              const upsert = (raw, k, v) => {
                const val = /^[\w.-]+$/.test(v) ? v : JSON.stringify(v);
                const re = new RegExp('(^|[\\s{,])(\\s*' + k + '\\s*:\\s*)("[^"]*"|[^,}\\r\\n]*)');
                if (re.test(raw)) return raw.replace(re, (m0, pre) => pre + k + ': ' + val);
                if (/refs:\s*\{/.test(raw)) {
                  if (/refs:\s*\{\s*\}/.test(raw)) {
                    return raw.replace(/refs:\s*\{\s*\}/, 'refs: { ' + k + ': ' + val + ' }');
                  }
                  return raw.replace(/refs:\s*\{([^}]*)\}/, (m0, inner) => {
                    const body = String(inner || '').trim().replace(/,\s*$/, '');
                    return 'refs: { ' + (body ? body + ', ' : '') + k + ': ' + val + ' }';
                  });
                }
                if (/^refs:\s*$/m.test(raw)) return raw.replace(/^refs:\s*$/m, 'refs:\n  ' + k + ': ' + val);
                return raw.replace(/\s*$/, '\n') + 'refs:\n  ' + k + ': ' + val + '\n';
              };
              const drop = (raw, k) => {
                let out = raw.replace(new RegExp('(^|[\\s{,])\\s*' + k + '\\s*:\\s*("[^"]*"|[^,}\\r\\n]*)\\s*,?', 'g'), '$1');
                out = out.replace(new RegExp('^\\s*' + k + '\\s*:.*\\r?\\n?', 'm'), '');
                out = out.replace(/,\s*\}/g, ' }').replace(/\{\s*,/g, '{ ');
                // 块式删空后会剩下一个光秃秃的 `refs:`（null）—— 那正是 B15 的 YAML 报错形态
                out = out.replace(/^refs:\s*\r?\n(?=\S|$)/m, 'refs: {}\n');
                return out;
              };

              if (req.method === 'GET') {
                const raw = read();
                sendJson(res, 200, {
                  ok: true,
                  deepseek: has(raw, 'DEEPSEEK_API_KEY'),
                  ark: has(raw, 'ARK_API_KEY'),
                  pippit: has(raw, 'PIPPIT_ACCESS_KEY'),
                  provider: MEDIA.providerName(),
                });
                return;
              }
              if (!requireToken(req, res)) return;
              const body = JSON.parse(await readBody(req));
              let raw = read();
              /* 只接受 ark- 开头的方舟 key；空字符串表示"删除这把 key" */
              const ark = String(body.ark == null ? '' : body.ark).trim();
              const pippit = String(body.pippit == null ? '' : body.pippit).trim();
              /*
               * 模型 API Key（DeepSeek）。用户 2026-10-28 要求「设置都固化，只留 API 更改项」，
               * 官方设置菜单去掉之后，这是改模型 key 的唯一入口。
               * provider 在启动时读凭据 ⇒ 保存后要重启片场才生效（界面会明说）。
               */
              const deepseek = String(body.deepseek == null ? '' : body.deepseek).trim();
              if (deepseek) {
                if (/\s/.test(deepseek) || deepseek.length < 8) {
                  sendJson(res, 400, { ok: false, error: '模型 Key 不能有空格，且至少 8 位' });
                  return;
                }
                raw = upsert(raw, 'DEEPSEEK_API_KEY', deepseek);
              }
              if (ark) {
                if (!/^ark-[\w-]{20,}$/.test(ark)) { sendJson(res, 400, { ok: false, error: '方舟 key 应该以 ark- 开头' }); return; }
                raw = upsert(raw, 'ARK_API_KEY', ark);
              }
              if (pippit) raw = upsert(raw, 'PIPPIT_ACCESS_KEY', pippit);
              if (body.clearDeepseek === true) raw = drop(raw, 'DEEPSEEK_API_KEY');
              if (body.clearArk === true) raw = drop(raw, 'ARK_API_KEY');
              if (body.clearPippit === true) raw = drop(raw, 'PIPPIT_ACCESS_KEY');
              mkdirSync(dirname(file), { recursive: true });
              writeFileSync(file, raw, 'utf8');
              trace('[设置] key 已更新（不记内容）');
              const raw2 = read();
              sendJson(res, 200, {
                ok: true,
                deepseek: has(raw2, 'DEEPSEEK_API_KEY'),
                ark: has(raw2, 'ARK_API_KEY'),
                pippit: has(raw2, 'PIPPIT_ACCESS_KEY'),
              });
            } catch (e) {
              sendJson(res, 400, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/keys',
    );
    trace('已注册路由 /filmflow/keys');
  } catch (e) {
    trace('注册 /filmflow/keys 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- /filmflow/agent-api ---- Agent 的 key / baseURL / model（用户自己填） ---- */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/agent-api',
          handler: async (req, res) => {
            try {
              const home = agentHome();
              const credFile = join(home, '.credentials.yaml');
              const profileFile = join(home, 'profiles', 'filmflow', 'cordis.patch.yml');
              const rd = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
              const curBase = () => {
                const m = /-\s*id:\s*llm-deepseek[\s\S]*?baseURL:\s*(\S+)/.exec(rd(profileFile));
                return m ? String(m[1]).replace(/^["']|["']$/g, '') : 'https://api.deepseek.com/anthropic';
              };
              if (req.method === 'GET') {
                const cfg = readAgentApi();
                const rawCred = rd(credFile);
                sendJson(res, 200, {
                  ok: true,
                  key: credHas(rawCred, 'DEEPSEEK_API_KEY'),
                  // 用户 2026-10-28：「已配置的要写出来」→ 界面直接显示这把 key（本机、不回传别处）
                  keyValue: credGet(rawCred, 'DEEPSEEK_API_KEY'),
                  baseURL: curBase(),
                  model: String(cfg.model || AGENT_MODEL || 'deepseek-flash'),
                  provider: AGENT_PROVIDER,
                  savedAt: String(cfg.savedAt || ''),
                });
                return;
              }
              if (!requireToken(req, res)) return;
              const body = JSON.parse(await readBody(req));
              const key = String(body.key == null ? '' : body.key).trim();
              const url = String(body.baseURL == null ? '' : body.baseURL).trim();
              const model = String(body.model == null ? '' : body.model).trim();
              const changed = [];
              if (key) {
                if (/\s/.test(key) || key.length < 8) throw new Error('Key 不能有空格，且至少 8 位');
                const raw = rd(credFile);
                try { if (existsSync(credFile)) copyFileSync(credFile, credFile + '.bak-' + Date.now()); } catch { /* 备份失败不拦 */ }
                mkdirSync(dirname(credFile), { recursive: true });
                writeFileSync(credFile, credUpsert(raw, 'DEEPSEEK_API_KEY', key), 'utf8');
                changed.push('key');
              }
              if (body.clearKey === true) {
                const raw = rd(credFile);
                if (raw) {
                  try { copyFileSync(credFile, credFile + '.bak-' + Date.now()); } catch { /* 忽略 */ }
                  writeFileSync(credFile, credDrop(raw, 'DEEPSEEK_API_KEY'), 'utf8');
                  changed.push('key:cleared');
                }
              }
              if (url) {
                if (!/^https?:\/\/\S+$/i.test(url)) throw new Error('Base URL 必须是 http(s):// 开头');
                if (!existsSync(profileFile)) throw new Error('找不到 profile 文件：' + profileFile);
                writeProfileBaseURL(profileFile, url);
                changed.push('baseURL');
              }
              if (model) {
                if (/\s/.test(model)) throw new Error('模型名不能有空格');
                writeAgentApi({ model, baseURL: url || curBase() });
                changed.push('model');
              }
              trace('[Agent API] 已更新：' + changed.join(','));
              sendJson(res, 200, { ok: true, changed, needsRestart: changed.length > 0 });
            } catch (e) {
              sendJson(res, 400, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/agent-api',
    );
    trace('已注册路由 /filmflow/agent-api');
  } catch (e) {
    trace('注册 /filmflow/agent-api 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- /filmflow/aigc ----
   * AIGC 生成用的**火山引擎**凭据（2026-10-30 用户要求）。
   *
   * 用户原话：「在 agent 的 api 设置下面再创建一个 aigc 的 api 设置，只让填火山的，
   * 保证接上后程序能正常使用」。
   * ⇒ 只认两家（其实都是火山）：方舟 Ark（Seedance 视频 / Seedream 图片）、
   *   豆包语音（音频生成）。别的厂商一律不做入口。
   *
   * 和 agent 那把 key 的区别：
   *   · 它走 DSH 的模型 provider，改完要重启；
   *   · 这两把是**每次生成时现读**（见 MEDIA 的 readArkKey / readSpeechKey）⇒ 保存即生效。
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/aigc',
          handler: async (req, res) => {
            try {
              const credFile = join(agentHome(), '.credentials.yaml');
              const rd = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
              if (req.method === 'GET') {
                const raw = rd(credFile);
                sendJson(res, 200, {
                  ok: true,
                  provider: MEDIA.providerName(),
                  ark: { configured: credHas(raw, 'ARK_API_KEY'), value: credGet(raw, 'ARK_API_KEY') },
                  speech: { configured: credHas(raw, 'SPEECH_API_KEY'), value: credGet(raw, 'SPEECH_API_KEY') },
                });
                return;
              }
              if (!requireToken(req, res)) return;
              const body = JSON.parse(await readBody(req));
              let raw = rd(credFile);
              const changed = [];
              const ark = String(body.ark == null ? '' : body.ark).trim();
              const speech = String(body.speech == null ? '' : body.speech).trim();
              if (ark) {
                if (!/^ark-[\w-]{20,}$/.test(ark)) throw new Error('火山方舟 API Key 应该以 ark- 开头（控制台 → 方舟 → API Key）');
                raw = credUpsert(raw, 'ARK_API_KEY', ark);
                changed.push('ark');
              }
              if (speech) {
                if (/\s/.test(speech) || speech.length < 8) throw new Error('豆包语音 API Key 不能有空格，且至少 8 位');
                raw = credUpsert(raw, 'SPEECH_API_KEY', speech);
                changed.push('speech');
              }
              if (body.clearArk === true) { raw = credDrop(raw, 'ARK_API_KEY'); changed.push('ark:cleared'); }
              if (body.clearSpeech === true) { raw = credDrop(raw, 'SPEECH_API_KEY'); changed.push('speech:cleared'); }
              if (changed.length) {
                try { if (existsSync(credFile)) copyFileSync(credFile, credFile + '.bak-' + Date.now()); } catch { /* 备份失败不拦 */ }
                mkdirSync(dirname(credFile), { recursive: true });
                writeFileSync(credFile, raw, 'utf8');
                trace('[AIGC] 已更新：' + changed.join(','));
              }
              sendJson(res, 200, {
                ok: true,
                changed,
                needsRestart: false,
                ark: { configured: credHas(raw, 'ARK_API_KEY') },
                speech: { configured: credHas(raw, 'SPEECH_API_KEY') },
              });
            } catch (e) {
              sendJson(res, 400, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/aigc',
    );
    trace('已注册路由 /filmflow/aigc');
  } catch (e) {
    trace('注册 /filmflow/aigc 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- 素材库：列表 / 收藏 / 删除 / 取文件 ---- */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/assets',
          handler: async (req, res) => {
            try {
              const u = new URL(req.url || '/', 'http://127.0.0.1');
              let body = {};
              if (req.method === 'POST') body = JSON.parse(await readBody(req));
              const rawRoot = String(
                req.method === 'POST' ? body.root : u.searchParams.get('root') || '',
              ).replace(/[\\/]+$/, '').toLowerCase();
              const action = String(req.method === 'POST' ? body.action : u.searchParams.get('action') || 'list');
              const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === rawRoot);
              /*
               * 素材库要能**跨片**列（用户 2026-10-23：「素材库里面没有我生成的素材」——
               * 素材在另一部片里）。所以 list 在没有 root 时不报错，直接聚合所有片子。
               */
              if (!root && action !== 'list' && action !== 'roles') {
                sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
                return;
              }

              if (action === 'file') {
                /*
                 * ★ 2026-11-15 修（用户：「生成好的视频预览点开预览不动」）：
                 *   原来这里 readFileSync 整份塞回去、200、**没有 Content-Length、不支持 Range**。
                 *   实测：Range: bytes=0-1023 也回 200 + 整个 4MB 文件 ⇒ Chrome 的 <video> 拿不到
                 *   分段数据、算不出时长，表现就是"卡在第一帧不动、拖不动进度"。
                 *   现在按 HTTP 规范支持 206 分段 + Accept-Ranges + Content-Length。
                 */
                const rel = req.method === 'POST' ? String(body.p || '') : String(u.searchParams.get('p') || '');
                const abs = MEDIA.assetPath(root, rel);
                const type = contentTypeOf(abs);
                if (!type) {
                  sendJson(res, 400, { ok: false, error: '只伺服媒体文件' });
                  return;
                }
                let size = 0;
                try { size = statSync(abs).size; } catch {
                  sendJson(res, 404, { ok: false, error: '文件不在了：' + rel });
                  return;
                }
                const common = {
                  'Content-Type': type,
                  'Accept-Ranges': 'bytes',
                  'Cache-Control': 'private, max-age=86400',
                };
                const wantRange = String(req.headers.range || '').trim();
                const m = /^bytes=(\d*)-(\d*)$/.exec(wantRange);
                if (m) {
                  let start;
                  let end;
                  if (m[1] === '') {
                    /* 后缀区间：bytes=-1024 = 最后 1024 字节 */
                    const back = Number(m[2]) || 0;
                    start = Math.max(0, size - back);
                    end = size - 1;
                  } else {
                    start = Number(m[1]);
                    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
                  }
                  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
                    res.writeHead(416, { 'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes' });
                    res.end();
                    return;
                  }
                  res.writeHead(206, { ...common, 'Content-Range': 'bytes ' + start + '-' + end + '/' + size, 'Content-Length': end - start + 1 });
                  createReadStream(abs, { start, end }).pipe(res);
                  return;
                }
                res.writeHead(200, { ...common, 'Content-Length': size });
                createReadStream(abs).pipe(res);
                return;
              }
              if (action === "list") {
                /*
                 * 素材库是**全局**的（用户 2026-10-22：「所有生成内容全都存进那个库」）。
                 * 不带 root ⇒ 合并所有片子的素材，每条带 film/root；
                 * 带 root ⇒ 只列那部片（保留"只看本片"的能力）。
                 */
                const wantOne = String((req.method === "POST" ? body.root : u.searchParams.get("root")) || "").trim();
                if (!wantOne) {
                  const all = [];
                  for (const r0 of discoverProjects(roots, explicit)) {
                    const base = r0.split(/[\\\\/]/).pop();
                    for (const it of MEDIA.listAssets(r0)) all.push({ ...it, film: base, root: r0 });
                  }
                  all.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
                  sendJson(res, 200, { ok: true, all: true, items: all });
                  return;
                }
                sendJson(res, 200, { ok: true, root, items: MEDIA.listAssets(root) });
                return;
              }
              /*
               * 角色库（2026-11-05）：跨项目的角色图 = 素材上挂了 `role.name` 的那些。
               * 用户明确：**元素的数据结构不变**（agent 列的元素还是元素），
               * 角色库只是给人挑参考图更方便的一个视图。
               */
              if (action === 'roles') {
                const all = [];
                for (const r0 of discoverProjects(roots, explicit)) {
                  const base = r0.split(/[\\\\/]/).pop();
                  for (const it of MEDIA.listAssets(r0)) {
                    if (!it.role || !String(it.role.name || '').trim()) continue;
                    all.push({ ...it, film: base, root: r0 });
                  }
                }
                all.sort((a, b) => String((b.role && b.role.at) || b.at || '').localeCompare(String((a.role && a.role.at) || a.at || '')));
                sendJson(res, 200, { ok: true, roles: true, items: all });
                return;
              }
              if (!requireToken(req, res)) return;
              if (action === 'star') {
                sendJson(res, 200, MEDIA.starAsset(root, String(body.id || ''), !!body.star));
                return;
              }
              if (action === 'state') {
                sendJson(res, 200, MEDIA.setAssetState(root, String(body.id || ''), String(body.state || 'candidate')));
                return;
              }
              if (action === 'role') {
                sendJson(res, 200, MEDIA.setAssetRole(root, String(body.id || ''), String(body.name || '')));
                return;
              }
              if (action === 'remove') {
                /* 引用保护：正被元素当参考图的素材不能删（先解绑），否则生成会指向一个空文件 */
                const id0 = String(body.id || '');
                const hit = MEDIA.readAssets(root).items.find((x) => String(x.id) === id0);
                if (hit) {
                  const src = String(hit.src || '');
                  let usedBy = [];
                  try {
                    const refs = cachedRefs(root);
                    usedBy = (refs.elements || []).filter((el) => ((refs.binding || {})[String(el.id)] || { images: [] }).images.includes(src)).map((el) => String(el.name || el.id));
                  } catch { usedBy = []; }
                  if (usedBy.length) {
                    sendJson(res, 400, { ok: false, error: '这张图正被「' + usedBy.join('、') + '」当参考图，先解绑再删' });
                    return;
                  }
                }
                sendJson(res, 200, MEDIA.removeAsset(root, id0));
                return;
              }
              sendJson(res, 400, { ok: false, error: '不认识的 action：' + action });
            } catch (e) {
              sendJson(res, 400, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/assets',
    );
    trace('已注册路由 /filmflow/assets');
  } catch (e) {
    trace('注册 /filmflow/assets 抛出: ' + String((e && e.stack) || e));
  }


  /* ---- /filmflow/subject —— 场景库 / 道具库（2026-12-10 用户：「可以」）----
   *
   * GET  ?action=list&kind=scene|prop          → 列
   * GET  ?action=file&kind&id&f=images/x.png   → 取图
   * POST { action: save|delete|ingest|use, kind, ... }
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/subject',
          handler: async (req, res) => {
            const u = new URL(req.url || '/', 'http://x');
            let body = {};
            if (req.method === 'POST') {
              if (!requireToken(req, res)) return;
              try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return sendJson(res, 400, { ok: false, error: '请求体不是 JSON' }); }
            } else if (!rejectNonGet(req, res)) {
              /* GET 继续 */
            } else return;
            const q = req.method === 'POST' ? body : Object.fromEntries(u.searchParams.entries());
            const action = String(req.method === 'POST' ? body.action : u.searchParams.get('action') || 'list');
            const kind = String(q.kind || 'scene');
            try {
              if (action === 'list') return sendJson(res, 200, listSubjects(kind));
              if (action === 'file') {
                const id = String(u.searchParams.get('id') || q.id || '');
                const f = String(u.searchParams.get('f') || q.f || '');
                const abs = subjectFilePath(kind, id, f);
                if (!abs) return sendJson(res, 404, { ok: false, error: '库里没有这个文件' });
                const ext = String(f).toLowerCase();
                const type = /\.png$/.test(ext) ? 'image/png' : /\.(jpe?g)$/.test(ext) ? 'image/jpeg'
                  : /\.webp$/.test(ext) ? 'image/webp' : /\.gif$/.test(ext) ? 'image/gif' : 'application/octet-stream';
                const buf = readFileSync(abs);
                res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400' });
                res.end(buf);
                return;
              }
              if (action === 'save') return sendJson(res, 200, saveSubject(kind, body.card || body));
              if (action === 'writeText') return sendJson(res, 200, writeSubjectText(kind, String(body.id || ''), String(body.text || '')));
              if (action === 'delete') return sendJson(res, 200, deleteSubject(kind, String(body.id || '')));
              if (action === 'removeFile') return sendJson(res, 200, removeSubjectFile(kind, String(body.id || ''), String(body.file || '')));
              if (action === 'use') {
                const wanted = String(body.root || '').replace(/[\\/]+$/, '').toLowerCase();
                const root = discoverProjects(roots, explicit).find((x) => x.toLowerCase() === wanted);
                if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
                return sendJson(res, 200, useSubjectInProject(root, kind, String(body.id || ''), String(body.at || '')));
              }
              if (action === 'ingest') {
                const wanted = String(body.root || '').replace(/[\\/]+$/, '').toLowerCase();
                const root = discoverProjects(roots, explicit).find((x) => x.toLowerCase() === wanted);
                if (!root) throw new Error('root 不在已发现的项目里');
                const p0 = buildProject(root);
                const nodes = [];
                const walk = (x) => { if (!x || typeof x !== 'object') return; nodes.push(x); for (const c of x.children || []) walk(c); for (const c of x.content || []) walk(c); };
                (p0.stages || []).forEach(walk);
                const want = String(body.node || '');
                const subject = nodes.find((x) => String(x.title || '') === want) || nodes.find((x) => String(x.key || '') === want);
                if (!subject) throw new Error('找不到节点：' + want);
                /* 文字取框里的文字节点；图取图片节点的 latest */
                const texts = (subject.children || []).filter((c) => ['frame-text', 'look-text', 'blank'].includes(String(c.template || '')));
                const one = texts[0] || null;
                const text = one ? String(one.fileText || one.text || '').replace(/^#[^\n]*\n?/, '').trim() : '';
                const saved = saveSubject(kind, {
                  name: String(body.name || subject.title || '未命名'),
                  text,
                  from: { project: String(root).split(/[\\/]/).pop(), node: String(subject.title || '') },
                });
                const files = [];
                for (const c of subject.children || []) {
                  if (String(c.kind || '') !== 'media' || String(c.template || '') !== 'media-image') continue;
                  const src = String((c.media && c.media.latest && c.media.latest.src) || '');
                  if (!src) continue;
                  files.push({ abs: join(root, ...src.replace(/\\/g, '/').split('/')), from: { project: String(root).split(/[\\/]/).pop() } });
                  break;
                }
                const added = files.length ? addSubjectFiles(kind, saved.card.id, files) : { added: 0 };
                return sendJson(res, 200, { ok: true, card: saved.card, added: added.added });
              }
              return sendJson(res, 400, { ok: false, error: '不认识的 action：' + action });
            } catch (e) {
              return sendJson(res, 400, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/subject',
    );
    trace('已注册路由 /filmflow/subject');
  } catch (e) {
    trace('注册 /filmflow/subject 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- /filmflow/library —— 全局人物库（人物卡，2026-11-29 重做）----
   *
   * 用户定的单位是**主体**不是"一张图"：
   *   卡片 = 名字 / 别名 / 身份·外貌·服装·性格 / 若干参考图 / 一条音色。
   *   入库入口在画布的**角色节点**上（不是图片节点）。
   *
   * GET  ?action=list                    → 列卡
   * GET  ?action=file&id&f=images/x.jpg  → 取卡里的图/音频
   * POST { action: save|ingest|delete, ... }
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/library',
          handler: async (req, res) => {
            const u = new URL(req.url || '/', 'http://x');
            let body = {};
            if (req.method === 'POST') {
              if (!requireToken(req, res)) return;
              try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return sendJson(res, 400, { ok: false, error: '请求体不是 JSON' }); }
            } else if (!rejectNonGet(req, res)) {
              /* GET 继续 */
            } else return;

            const action = String(req.method === 'POST' ? body.action : u.searchParams.get('action') || 'list');
            try {
              if (action === 'list') return sendJson(res, 200, listCards());
              if (action === 'file') {
                const id = String(u.searchParams.get('id') || '');
                const f = String(u.searchParams.get('f') || '');
                const abs = cardFilePath(id, f);
                if (!abs) return sendJson(res, 404, { ok: false, error: '卡里没有这个文件' });
                const ext = String(f).toLowerCase();
                const type = /\.png$/.test(ext) ? 'image/png'
                  : /\.(jpe?g)$/.test(ext) ? 'image/jpeg'
                    : /\.webp$/.test(ext) ? 'image/webp'
                      : /\.gif$/.test(ext) ? 'image/gif'
                        : /\.(mp3)$/.test(ext) ? 'audio/mpeg'
                          : /\.(wav)$/.test(ext) ? 'audio/wav'
                            : /\.(m4a|aac)$/.test(ext) ? 'audio/mp4'
                              : /\.(ogg|flac)$/.test(ext) ? 'audio/ogg' : 'application/octet-stream';
                const buf = readFileSync(abs);
                res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400' });
                res.end(buf);
                return;
              }
              if (action === 'save') return sendJson(res, 200, saveCard(body.card || body));
              /*
               * 取卡进片子（2026-12-09 用户）：画布「人物 ＋」的两个选项之一。
               * 复制一份（文字块 + 参考图 + 音色），不引用全局卡。
               */
              if (action === 'use') {
                const wanted = String(body.root || '').replace(/[\\/]+$/, '').toLowerCase();
                const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === wanted);
                if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
                try {
                  return sendJson(res, 200, useCardInProject(root, String(body.cardId || ''), String(body.at || '')));
                } catch (e) {
                  return sendJson(res, 400, { ok: false, error: String((e && e.message) || e) });
                }
              }
              /* 卡片正文 = 角色.md（2026-12-08）：整份写 / 单个文字块写 / 追加 / 改名 */
              if (action === 'writeText') return sendJson(res, 200, writeCardText(String(body.id || ''), String(body.text || '')));
              if (action === 'writeSection') {
                return sendJson(res, 200, writeCardSection(String(body.id || ''), {
                  title: body.title, line: body.line, text: body.text,
                }));
              }
              if (action === 'appendSection') return sendJson(res, 200, appendCardSection(String(body.id || ''), String(body.title || '')));
              if (action === 'renameSection') {
                return sendJson(res, 200, renameCardSection(String(body.id || ''), String(body.title || ''), String(body.newTitle || '')));
              }
              if (action === 'delete') return sendJson(res, 200, deleteCard(String(body.id || '')));
              /* 卡片上自己加的节点（2026-11-30 用户选 B）：文字 / 再一组参考图 / 再一条音色 */
              if (action === 'addNode') {
                return sendJson(res, 200, addCardNode(String(body.id || ''), { title: body.title, kind: body.kind }));
              }
              if (action === 'removeNode') {
                return sendJson(res, 200, removeCardNode(String(body.id || ''), String(body.node || '')));
              }
              if (action === 'addFile') {
                const kind = String(body.kind || 'image');
                const buf = Buffer.from(String(body.data || ''), 'base64');
                /* 带 node = 加进那个人物下面的某个额外节点（图组 / 音色组） */
                if (body.node) {
                  return sendJson(res, 200, addCardNodeFile(String(body.id || ''), String(body.node), kind === 'voice' ? 'audio' : kind, String(body.filename || ''), buf));
                }
                return sendJson(res, 200, addCardFile(String(body.id || ''), kind, String(body.filename || ''), buf));
              }
              if (action === 'removeFile') {
                if (body.node) {
                  return sendJson(res, 200, removeCardNodeFile(String(body.id || ''), String(body.node), String(body.file || ''), String(body.kind || 'image') === 'voice' ? 'audio' : String(body.kind || 'image')));
                }
                return sendJson(res, 200, removeCardFile(String(body.id || ''), String(body.file || ''), String(body.kind || 'image')));
              }
              if (action === 'ingest') {
                const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === String(body.root || '').replace(/[\\/]+$/, '').toLowerCase());
                if (!root) throw new Error('root 不在已发现的项目里');
                const p0 = buildProject(root);
                const all = [];
                const walkAll = (x) => { if (!x || typeof x !== 'object') return; all.push(x); for (const c of x.children || []) walkAll(c); for (const c of x.content || []) walkAll(c); };
                (p0.stages || []).forEach(walkAll);
                const want = String(body.node || '');
                const subject = all.find((x) => String(x.title || '') === want)
                  || all.find((x) => String(x.key || '') === want);
                if (!subject) throw new Error('找不到角色节点：' + want);

                /*
                 * 文字：搬进卡的 `角色.md`。
                 * 2026-12-10 起主体是「元素框 + 普通节点」：文字在框里的**文字节点**上
                 * （每个节点一个 md，标题=节点标题）；老的角色模块（迁移前）仍有 subject.content。
                 */
                const sections = [];
                const textKids = (subject.children || []).filter((c) => String(c.template || '') === 'frame-text');
                for (const c of textKids) {
                  const raw = String(c.fileText || c.text || '');
                  const lines = raw.split(/\r?\n/);
                  let i = 0;
                  while (i < lines.length && !lines[i].trim()) i++;
                  if (i < lines.length && /^#\s/.test(lines[i])) i++;
                  const body = lines.slice(i).join('\n').trim();
                  const title = String(c.title || '').trim();
                  if (title) sections.push({ title, body });
                }
                for (const c of subject.content || []) {
                  const lines = String(c.text || '').split(/\r?\n/);
                  let i = 0;
                  while (i < lines.length && !lines[i].trim()) i++;
                  if (i < lines.length) i++;
                  const body = lines.slice(i).join('\n').trim();
                  if (String(c.title || '').trim()) sections.push({ title: String(c.title).trim(), body });
                }
                if (!sections.length) sections.push({ title: '身份', body: '' });
                /* 图片/音频：这个角色下面的媒体节点（buildProject 已经把 media.latest 补上） */
                const files = [];
                const fromInfo = { project: String(root).split(/[\\/]/).pop(), node: String(subject.title || '') };
                /** 已经在清单里的绝对路径（同一张图只进卡一次，别既当参考图又当成品图） */
                const seen = new Set();
                const addFile = (src, kind, label) => {
                  const rel = String(src || '').replace(/\\/g, '/');
                  if (!rel) return;
                  const abs = join(root, ...rel.split('/'));
                  if (seen.has(abs.toLowerCase())) return;
                  seen.add(abs.toLowerCase());
                  files.push({ abs, kind, label: String(label || ''), from: fromInfo });
                };
                /*
                 * 2026-12-09 用户：「入库必须复制用户直接上传到图片节点的图片」。
                 * 画布上四摊媒体 ↔ 卡里四摊字段，一一对上（参考图/成品图/音色/参考音频）：
                 *   · 图片节点的 mediaImages + 用户手放的成品图（mediaNodeImages 已把 latest.manual 并进来）
                 *   · 音频节点的 media.latest（成品音）+ media.refAudios（参考音频）
                 */
                const walkSub = (x) => {
                  if (!x || typeof x !== 'object') return;
                  if (String(x.kind || '') === 'media') {
                    const tpl = String(x.template || '');
                    const key = String(x.key || '');
                    const type = String((x.media && x.media.type) || (tpl === 'media-audio' ? 'audio' : 'image'));
                    const latestSrc = String((x.media && x.media.latest && x.media.latest.src) || '');
                    if (type === 'audio') {
                      if (latestSrc) addFile(latestSrc, 'audio');
                      for (const p of (Array.isArray(x.media && x.media.refAudios) ? x.media.refAudios : [])) addFile(p, 'audioRef');
                    } else {
                      const list = mediaNodeImages(root, key).map((im) => String(im.src || ''));
                      const man = latestSrc.replace(/\\/g, '/');
                      for (const src of list) {
                        addFile(src, man && String(src).replace(/\\/g, '/') === man ? 'out' : 'image');
                      }
                      /* 生成出来的成品图不在 mediaImages 里：也算这个节点的成品图 */
                      if (man && !list.some((s) => String(s).replace(/\\/g, '/') === man)) addFile(man, 'out');
                    }
                  }
                  for (const c of x.children || []) walkSub(c);
                };
                walkSub(subject);
                /* 元素绑定里的图：参考图不一定在图片节点上（林就是这样，只在 refs.binding 里） */
                try {
                  const rfs = readRefs(root);
                  const els = (rfs.elements || []).filter((e) => String(e.nodeId || '') === String(subject.key || '')
                    || String(e.base || '') === String(subject.key || '')
                    || String(e.name || '') === String(subject.title || ''));
                  for (const el of els) {
                    const b = ((rfs.binding || {})[String(el.id)] || {});
                    const list = [].concat(el.images || [], b.images || []);
                    for (const src of list) addFile(src, 'image');
                  }
                } catch { /* 没有 refs 就算了 */ }

                const saved = saveCard({
                  id: String(body.id || ''),
                  name: String(body.name || subject.title || '未命名'),
                  aliases: String(body.aliases || ''),
                  sections,
                  from: { project: String(root).split(/[\\/]/).pop(), node: String(subject.title || '') },
                });
                const added = addToCard(saved.card.id, files);
                trace('[人物库] 入库 ' + saved.card.name + '：图/音 ' + added.added.length + '，跳过 ' + added.skipped.length);
                return sendJson(res, 200, { ok: true, card: added.card, added: added.added.length, skipped: added.skipped });
              }
              return sendJson(res, 400, { ok: false, error: '不认识的 action：' + action });
            } catch (e) {
              return sendJson(res, 400, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/library',
    );
    trace('已注册路由 /filmflow/library');
  } catch (e) {
    trace('注册 /filmflow/library 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- /filmflow/style-library —— 全局画风库（2026-12-09 用户）----
   *
   * 一套画风 = 名字 + 一段口径 + 若干参考图；机制抄角色库：
   *   GET  ?action=list | file&id&f
   *   POST save / writeText / addFile / removeFile / delete / ingest / use
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/style-library',
          handler: async (req, res) => {
            const u = new URL(req.url || '/', 'http://x');
            let body = {};
            if (req.method === 'POST') {
              if (!requireToken(req, res)) return;
              try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return sendJson(res, 400, { ok: false, error: '请求体不是 JSON' }); }
            } else if (rejectNonGet(req, res)) return;

            const action = String(req.method === 'POST' ? body.action : u.searchParams.get('action') || 'list');
            try {
              if (action === 'list') return sendJson(res, 200, listStyles());
              if (action === 'file') {
                const id = String(u.searchParams.get('id') || '');
                const f = String(u.searchParams.get('f') || '');
                const abs = styleFilePath(id, f);
                if (!abs) return sendJson(res, 404, { ok: false, error: '没有这个文件' });
                const ext = String(f).toLowerCase();
                const type = /\.png$/.test(ext) ? 'image/png'
                  : /\.(jpe?g)$/.test(ext) ? 'image/jpeg'
                    : /\.webp$/.test(ext) ? 'image/webp' : 'application/octet-stream';
                const buf = readFileSync(abs);
                res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400' });
                res.end(buf);
                return;
              }
              if (action === 'save') return sendJson(res, 200, saveStyle(body.card || body));
              if (action === 'writeText') return sendJson(res, 200, writeStyleText(String(body.id || ''), String(body.text || '')));
              if (action === 'addFile') {
                const buf = Buffer.from(String(body.data || ''), 'base64');
                const dir = join(process.env.TEMP || '.', 'ff-style-tmp');
                mkdirSync(dir, { recursive: true });
                const tmp = join(dir, 'up-' + Date.now() + '-' + Math.round(Math.random() * 1e6) + (extname(String(body.filename || '')) || '.png'));
                writeFileSync(tmp, buf);
                const j = addStyleFiles(String(body.id || ''), [{ abs: tmp, from: { project: '' } }]);
                try { rmSync(tmp); } catch { /* 忽略 */ }
                return sendJson(res, 200, j);
              }
              if (action === 'removeFile') return sendJson(res, 200, removeStyleFile(String(body.id || ''), String(body.file || '')));
              if (action === 'delete') return sendJson(res, 200, deleteStyle(String(body.id || '')));
              if (action === 'ingest') {
                const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === String(body.root || '').replace(/[\\/]+$/, '').toLowerCase());
                if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
                return sendJson(res, 200, ingestStyleFromNode(root, String(body.node || '')));
              }
              if (action === 'use') {
                const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === String(body.root || '').replace(/[\\/]+$/, '').toLowerCase());
                if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
                return sendJson(res, 200, useStyleInProject(root, String(body.cardId || ''), String(body.at || '')));
              }
              return sendJson(res, 400, { ok: false, error: '不认识的 action：' + action });
            } catch (e) {
              return sendJson(res, 400, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/style-library',
    );
    trace('已注册路由 /filmflow/style-library');
  } catch (e) {
    trace('注册 /filmflow/style-library 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- /filmflow/edit —— 剪辑节点（2026-11-30）
   *
   * 用户定的口径：分镜表 + 生成单元 + 素材都是现成的，**不做任何分析**，
   * 点「导入」就把整片的轨排出来；多镜单元按镜数均分（标 est，人可拖）；
   * 顺序锁死（真源是分镜表）；拆镜不切文件，只记 in/out。
   *
   * GET  ?action=timeline&root=     读已存的时间轴（没存过回 null）
   * GET  ?action=build&root=        试算（不落盘）
   * GET  ?action=status&root=       出片任务进度
   * POST { action: build|save|render|reset, root, clips? }
   *
   * 刻意**不注册成 agent 工具**：剪辑是合成工具，不是 agent 的活。
   */
  try {
    const EDIT_JOBS = new Map(); // root → { status, progress, out, error, at }
    const editRootOf = async (root) => {
      const st = await currentStateCached();
      const p = (st.projects || []).find((x) => String(x.root) === String(root));
      return p || null;
    };
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/cut',
          handler: async (req, res) => {
            const u = new URL(req.url || '/', 'http://x');
            let body = {};
            if (req.method === 'POST') {
              if (!requireToken(req, res)) return;
              /* 本地视频上传走这里：base64 会把体积撑大 1/3，上限单独放宽 */
              try { body = JSON.parse((await readBody(req, 200 * 1024 * 1024)) || '{}'); } catch { return sendJson(res, 400, { ok: false, error: '请求体不是 JSON' }); }
            } else if (!rejectNonGet(req, res)) {
              /* GET 继续 */
            } else return;

            const action = String(req.method === 'POST' ? body.action : u.searchParams.get('action') || 'timeline');
            const root = String(req.method === 'POST' ? (body.root || '') : (u.searchParams.get('root') || ''));
            try {
              if (!root) return sendJson(res, 400, { ok: false, error: '要给 root' });
              const proj = await editRootOf(root);
              if (!proj || proj.ok === false) return sendJson(res, 400, { ok: false, error: '这不是一部已发现的片：' + root });

              if (action === 'timeline') {
                const t = readTimeline(root);
                return sendJson(res, 200, { ok: true, timeline: t, job: EDIT_JOBS.get(root) || null });
              }
              if (action === 'status') {
                return sendJson(res, 200, { ok: true, job: EDIT_JOBS.get(root) || null });
              }
              if (action === 'build') {
                /* 出片时不许重导：会同时跑两套 ffmpeg，且同步探时长跟异步子进程混用 */
                const running0 = EDIT_JOBS.get(root);
                if (running0 && running0.status === 'running') return sendJson(res, 409, { ok: false, error: '正在出片，等它跑完再导入' });
                const prev = readTimeline(root);
                const made = buildTimeline(root, proj, prev);
                if (!made.ok) return sendJson(res, 400, made);
                if (req.method === 'POST') writeTimeline(root, made);
                trace('[剪辑] 导入 ' + root + '：' + made.clips.length + ' 段，缺 ' + made.missingCount + '，估计切点 ' + made.splitCount);
                return sendJson(res, 200, { ok: true, timeline: made, saved: req.method === 'POST' });
              }
              if (action === 'save') {
                const clips = Array.isArray(body.clips) ? body.clips : null;
                if (!clips) return sendJson(res, 400, { ok: false, error: '要给 clips' });
                const prev = readTimeline(root) || {};
                const saved = writeTimeline(root, { ...prev, clips, fps: body.fps || prev.fps, size: body.size || prev.size });
                return sendJson(res, 200, { ok: true, timeline: saved });
              }
              if (action === 'addLocal') {
                const m2 = /^data:video\/([a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(String(body.dataUrl || ''));
                if (!m2) return sendJson(res, 400, { ok: false, error: '只收 base64 视频' });
                const buf = Buffer.from(m2[2].replace(/\s+/g, ''), 'base64');
                if (buf.length > 180 * 1024 * 1024) return sendJson(res, 400, { ok: false, error: '视频太大（上限 180MB）' });
                const name = String(body.name || ('clip.' + (m2[1] === 'quicktime' ? 'mov' : m2[1])));
                const r = saveLocalVideo(root, name, buf);
                if (!r.ok) return sendJson(res, 400, r);
                trace('[剪辑] 本地素材入库 ' + root + '：' + r.src + '（' + r.seconds + 's）');
                return sendJson(res, 200, r);
              }
              if (action === 'probe') {
                const list = Array.isArray(body.srcs) ? body.srcs.map(String) : [];
                if (!list.length) return sendJson(res, 400, { ok: false, error: '要给 srcs' });
                return sendJson(res, 200, { ok: true, dur: probeSrcs(root, list.slice(0, 40)) });
              }
              if (action === 'export') {
                const tl = readTimeline(root);
                if (!tl) return sendJson(res, 400, { ok: false, error: '还没有时间轴' });
                const r = exportEdl(root, tl);
                if (!r.ok) return sendJson(res, 400, r);
                trace('[剪辑] 导出 EDL ' + root + '：' + r.clips + ' 条 / ' + r.seconds + 's');
                return sendJson(res, 200, r);
              }
              if (action === 'cancel') {
                const j0 = EDIT_JOBS.get(root);
                if (!j0 || j0.status !== 'running') return sendJson(res, 400, { ok: false, error: '现在没有在出片' });
                try { j0.control && j0.control.abort(); } catch { /* 忽略 */ }
                j0.status = 'cancelled';
                j0.progress = '已停止';
                return sendJson(res, 200, { ok: true, job: j0 });
              }
              if (action === 'reset') {
                try { unlinkSync(join(root, '.film', 'timeline.json')); } catch { /* 没有就算了 */ }
                EDIT_JOBS.delete(root);
                return sendJson(res, 200, { ok: true });
              }
              if (action === 'render') {
                const running = EDIT_JOBS.get(root);
                if (running && running.status === 'running') return sendJson(res, 409, { ok: false, error: '已经在出片了' });
                const data = readTimeline(root) || (body.timeline && body.timeline.clips ? body.timeline : null);
                if (!data) return sendJson(res, 400, { ok: false, error: '还没有时间轴：先点「导入分镜」' });
                const ctl = makeRenderControl();
                const job = { status: 'running', progress: '准备中…', out: '', error: '', at: new Date().toISOString(), made: 0, reused: 0, control: ctl };
                EDIT_JOBS.set(root, job);
                (async () => {
                  try {
                    const r = await renderTimeline(root, data, (p) => {
                      if (p.phase === 'seg') {
                        job.progress = '第 ' + p.i + '/' + p.n + ' 段（' + p.row + '）'
                          + (p.reused ? ' · 复用 ' + p.reused : '') + (p.made ? ' · 新渲 ' + p.made : '');
                        job.made = p.made; job.reused = p.reused;
                      }
                    }, ctl);
                    if (r.cancelled) {
                      job.status = 'cancelled';
                      job.progress = '已停止';
                      trace('[剪辑] 用户停止了出片 ' + root);
                    } else if (r.ok) {
                      job.status = 'done';
                      job.out = r.out;
                      job.progress = '出片完成：' + r.seconds + ' 秒，新渲 ' + r.made + ' 段、复用 ' + r.reused + ' 段';
                      trace('[剪辑] 出片完成 ' + root + '：' + job.progress);
                    } else {
                      job.status = 'failed';
                      job.error = String(r.error || '未知错误');
                      trace('[剪辑] 出片失败 ' + root + '：' + job.error);
                    }
                  } catch (e) {
                    job.status = 'failed';
                    job.error = String((e && e.message) || e);
                    trace('[剪辑] 出片抛出 ' + root + '：' + String((e && e.stack) || e));
                  }
                })();
                return sendJson(res, 200, { ok: true, job });
              }
              return sendJson(res, 400, { ok: false, error: '不认识的 action：' + action });
            } catch (e) {
              return sendJson(res, 400, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: /filmflow/cut',
    );
    trace('已注册路由 /filmflow/cut');
  } catch (e) {
    trace('注册 /filmflow/cut 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- fs 根目录闸门（没装成会 trace；装了会打印一行证据）----
   *
   * 结论（2026-10-28 查源码后）：
   *   · 写/改 已经天然被沙箱挡住 —— `fs-sandbox` + `sandbox-policy(mode=workspace-write)`
   *     只允许写「会话 cwd 之下」，而片场 agent 的 cwd 就是这部片
   *     （`AGENT_CWD`，由 meta.cwd 传进去）。所以它写不到别的片、也动不了系统。
   *   · **读**是敞的：README 原文「File reads follow the composed filesystem's read
   *     access, including paths outside the workspace」。
   * ⇒ 这里找一遍 `ctx.fs` 有没有可用的读限制钩子；`dsh-api-workspace-files` 没有
   *   `guard()`（查过 lib/index.js），所以多半找不到 —— 那就如实记一行，不假装装上了。
   *   真要收紧读，办法是：不注册 tool-fs（只留 web），或给 agent 换 fs 后端。
   */
  try {
    const fsSvc = (() => {
      try { if (ctx.fs) return ctx.fs; } catch { /* 忽略 */ }
      try { return ctx.get('fs') || null; } catch { return null; }
    })();
    const hooks = ['guard', 'restrict', 'setGuard', 'allowRead'];
    const found = fsSvc ? hooks.filter((k) => typeof fsSvc[k] === 'function') : [];
    if (found.length) {
      trace('★ fs 服务上发现可用钩子: ' + found.join(', ') + '（尚未接线，需先确认语义）');
    } else {
      trace('★ fs 读限制钩子不可用（fs 服务键: '
        + (fsSvc ? Object.keys(fsSvc).slice(0, 12).join(',') : '无') + '）'
        + ' —— 写由 workspace-write 沙箱限定在片目录；读不限。'); 
    }
  } catch (e) {
    trace('★ fs 钩子探测抛出: ' + String((e && e.message) || e));
  }

  /* ---- GET /filmflow/changes ---- 最近的变更留痕（B6） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/changes',
          handler: async (req, res) => {
            if (rejectNonGet(req, res)) return;
            let root = '';
            try {
              const u = new URL(req.url || '/', 'http://127.0.0.1');
              const want = String(u.searchParams.get('root') || '').replace(/[\\/]+\$/, '').toLowerCase();
              root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === want) || '';
            } catch { root = ''; }
            if (!root) {
              root = discoverProjects(roots, explicit)[0] || '';
            }
            if (!root) { sendJson(res, 404, { ok: false, error: '没有可用的项目' }); return; }
            sendJson(res, 200, { ok: true, root, changes: readChanges(root, 30) });
          },
        }),
      'filmflow: GET /filmflow/changes',
    );
    trace('已注册路由 /filmflow/changes');
  } catch (e) {
    trace('注册 /filmflow/changes 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- GET /filmflow/templates ---- 画布「新建节点」+ 节点库页面
   *
   * `?full=1` 时多给 shape / doctrine / 出现在哪些预设里 ——
   * 节点库页面要标注「这个节点干什么、怎么用」，光有标题不够（2026-10-28 用户要求）。
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/templates',
          handler: async (req, res) => {
            if (req.method !== 'GET') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET' });
              res.end('只支持 GET');
              return;
            }
            let full = false;
            try {
              const u = new URL(req.url || '/', 'http://127.0.0.1');
              full = String(u.searchParams.get('full') || '') === '1';
            } catch { /* 参数坏了就当普通列表 */ }

            // 预设 → 每个模板出现在哪些预设里（节点库的「在哪能用」）
            const packList = readPacks();
            const packOf = new Map();
            const walkTree = (items, pid, ptitle) => {
              for (const it of (Array.isArray(items) ? items : [])) {
                const tid = String((it && it.t) || '');
                if (tid) {
                  if (!packOf.has(tid)) packOf.set(tid, []);
                  const arr = packOf.get(tid);
                  const label = ptitle || pid;
                  if (!arr.some((x) => x.id === pid)) arr.push({ id: pid, title: label });
                }
                walkTree(it && it.children, pid, ptitle);
              }
            };
            for (const p of packList) walkTree(p.tree, String(p.id || ''), String(p.title || p.id || ''));

            // 只给画布需要的字段；full 才带 doctrine（长）
            const list = readTemplates().map((t) => {
              const base = {
                id: String(t.id || ''),
                title: String(t.title || ''),
                group: String(t.group || ''),
                feed: String(t.feed || 'up'),
                note: String(t.note || ''),
                kind: String(t.kind || ''),
                mediaType: String(t.mediaType || ''),
                model: String(t.model || ''),
                /** 层级角色：画布靠它过滤「＋」菜单（R47）。 */
                role: roleOfTemplate(t),
              };
              if (!full) return base;
              return {
                ...base,
                shape: t.shape && typeof t.shape === 'object' ? t.shape : null,
                files: t.files ? String(t.files) : '',
                doctrine: String(t.doctrine || ''),
                packs: packOf.get(base.id) || [],
              };
            });

            const countTree = (items) => {
              let n = 0;
              for (const it of (Array.isArray(items) ? items : [])) {
                n += 1 + countTree(it && it.children);
              }
              return n;
            };
            const packs = packList.map((p) => ({
              id: String(p.id || ''),
              title: String(p.title || ''),
              note: String(p.note || ''),
              // tree 型预设按树数；老的 `add` 型按数组长度
              count: Array.isArray(p.tree) ? countTree(p.tree) : (Array.isArray(p.add) ? p.add.length : 0),
            }));
            /*
             * 层级规则也一起下发：画布用 `menu` 过滤「＋」菜单、
             * 用 `labels` 写提示；不让浏览器再抄一份矩阵（抄了就会不同步）。
             */
            const roleLabels = {};
            for (const r of Object.keys(ROLE_PARENTS)) roleLabels[r] = roleLabel(r);
            const roles = {
              labels: roleLabels,
              /* 逆表（子 → 父）= 校验真源；正向表（父 → 子）由它算出来，方便人读。 */
              parents: ROLE_PARENTS,
              children: roleChildrenTable(),
              /* 菜单 = 法定 ∩ 展示白名单（见 node-rules.menuTable）：不手抄，所以不会越界。 */
              menu: menuTable(),
              /* 主从层（R52/R54/R56）：节点身份 + 它名下只收谁。画布用 parent.identity 查这张表 */
              identity: identityTable(),
              /* 顶层能建什么（R57）：画布的「＋ 节点」用它过滤 */
              rootCanAdd: rootCanAddTemplates(readTemplates()),
              terminal: [...TERMINAL_ROLES],
            };
            sendJson(res, 200, { ok: true, templates: list, packs, roles });
          },
        }),
      'filmflow: GET /filmflow/templates',
    );
    trace('已注册路由 /filmflow/templates');
  } catch (e) {
    trace('注册 /filmflow/templates 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- POST /filmflow/structure ---- 画布上的增 / 删 / 改名 / 移动
   *
   * 为什么这些不进 agent 的工具（2026-10-21 用户的设计）：
   *   「结构归宿主、正文归 agent」—— 增删节点是确定性操作（改 JSON + 建空文件 + 查依赖），
   *   交给 agent 只会让结构变得不可预测。用户直接在画布上操作。
   */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/structure',
          handler: async (req, res) => {
            if (!requireToken(req, res)) return;
            if (req.method !== 'POST') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST' });
              res.end('只支持 POST');
              return;
            }
            let body;
            try {
              body = JSON.parse(await readBody(req));
            } catch {
              sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
              return;
            }
            const wanted = String(body?.root || '').replace(/[\\/]+$/, '').toLowerCase();
            const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === wanted);
            if (!root) {
              sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里：' + String(body?.root || '') });
              return;
            }
            try {
              const r = structureOp(root, body?.op || {});
              trace('[结构] ' + JSON.stringify({ op: body?.op?.type, key: r.key, ok: r.ok }));
              sendJson(res, 200, r);
              /*
               * ★ 结构改动是否叫醒 agent（2026-10-22 起叫醒；2026-12-07 两次收窄）。
               *
               * 判据不是"点了哪个按钮"，而是：**这次操作有没有换掉已有正文的依据。**
               *
               *   · 改名（rename / 文件里的小节标题 renameSection）⇒ 叫。
               *     2026-10-22 的起因就是「人物名字改了后其他层没有同步」。autoUnify 会做确定性
               *     替换，但中文没有词边界（实测「主角」当泛称时也会被换掉），语义要人判断。
               *   · 强制删除（有别的节点依赖它，删时依赖被改接到它的上游）⇒ 叫。
               *     这是唯一会让已有内容**悄悄失去依据**的结构操作：被删节点没有上游时，
               *     下游 dependsOn 直接被清空 ⇒ markStale 判 `none`，连「未同步」都不会亮。
               *   · 新建「单个角色」空节点 ⇒ 叫。这是刻意的触发点（空标题 = 等人填名字），
               *     不是结构信号，见下面 hint。
               *   · 增 / 普通删除 / 同级移动 / 展开 / 剪辑开关 ⇒ 不叫。它们不碰任何已有正文；
               *     新节点自己的依赖和过期状态画布上就有，用户往里填内容时那次内容唤醒会一起带上。
               *
               * 2026-12-07 用户：「在新建的空项目里随便新增又删除了几个节点，Agent 就收到一大堆指令。」
               * 同一天又追问「确定不该叫醒吗？不要我说什么就是什么」—— 复查后保留上面三条，
               * 补回「强制删除」这一例（上一轮收窄时漏了，它恰恰是唯一会静默失效的）。
               */
              try {
                const opType = String(body?.op?.type || '');
                const template = String(body?.op?.template || '');
                const emptyPersonNode = opType === 'add' && template === 'character-module';
                const rewired = Array.isArray(r?.removedDependents) ? r.removedDependents.length : 0;
                const meaningful = r && r.ok !== false && r.changed !== false
                  && (opType === 'renameSection' || opType === 'rename' || emptyPersonNode
                    || (opType === 'delete' && rewired > 0));
                if (meaningful) {
                  const p0 = buildProject(root);
                  /*
                   * 受影响清单：默认取过期节点；强制删除时**把被改接的下游也带上** ——
                   * 被删节点没有上游时它们判 `none`，staleOf 看不到，而这一次恰恰必须看。
                   */
                  const affected = staleOf(p0);
                  const rewiredNames = [];
                  if (opType === 'delete' && rewired) {
                    const findNode = (list, key) => {
                      for (const n of list || []) {
                        if (String(n.key) === key) return n;
                        const hit = findNode(n.children, key);
                        if (hit) return hit;
                      }
                      return null;
                    };
                    const seen = new Set(affected.map((n) => String(n.key)));
                    for (const k of r.removedDependents.map(String)) {
                      const n = findNode(p0.stages, k);
                      if (!n) continue;
                      rewiredNames.push((n.no ? n.no + ' ' : '') + String(n.title || k));
                      if (seen.has(k)) continue;
                      affected.push({ ...n, staleWhy: '依据「' + String(r.title || r.key) + '」被强制删除，依赖已改接' });
                      seen.add(k);
                    }
                  }
                  const what = opType === 'renameSection'
                    ? '「' + String(r.before || '') + '」改名为「' + String(r.title || '') + '」（' + String(r.src || '') + '）'
                    : (opType === 'delete'
                      ? ('强制删除「' + String(r.title || r.key || '') + '」——' + rewired + ' 个下游的依赖被改接：' + rewiredNames.join('、'))
                      : ('结构变更：' + opType + (template ? '（模板 ' + template + '）' : '')));
                  /*
                   * 新建空人名节点 = 一个明确的触发点：agent 应该**直接提结构提案**把名字填上，
                   * 而不是回一句「要我按名单填上去吗？」（用户 2026-11-03 明确不要那种问法）。
                   */
                  const hint = emptyPersonNode
                    ? ('刚在「' + String(body?.op?.at || '角色') + '」下面建了一个**空标题**的人名节点（key ' + String(r.key || '') + '）。'
                      + '如果参考资料/名单里有对应的人名，**直接 filmflow_propose({struct:{op:"rename",key:"' + String(r.key || '') + '",title:"那个人名"}, why:"..."})** 出一张卡让用户确认；'
                      + '不要在对话里问「要不要填」。')
                    : ((opType === 'delete' && rewired)
                      ? ('被删的「' + String(r.title || r.key || '') + '」有 ' + rewired + ' 个下游节点（' + rewiredNames.join('、') + '），'
                        + '它们的依赖已经被程序改接到「' + String(r.title || r.key || '') + '」自己的上游。'
                        + '这些正文当初是照着被删节点写的：先 filmflow_board 看它们，逐句核有没有提到被删的名字、或引用它的内容；'
                        + '要改就直接改（依据变了，下游可以直接改），改完 filmflow_sync 对齐。'
                        + (r.removedElements ? ('另外，元素库里跟着删掉了 ' + r.removedElements + ' 个元素，绑过它们的分镜单素材列会空出来 ——'
                          + '**绑图只有用户能做**，你在回话里点一句即可，别自己补。') : ''))
                      : '');
                  wakeAgent(ctx, root, roots[0],
                    composeWake(p0, what, affected, hint, '【片场插件】画布上的节点结构有变动（这次不是改正文）。'),
                    trace);
                }
              } catch (e) {
                trace('[结构-叫醒失败] ' + String((e && e.message) || e));
              }
            } catch (e) {
              const msg = String((e && e.message) || e);
              trace('[结构失败] ' + msg);
              sendJson(res, 400, { ok: false, error: msg });
            }
          },
        }),
      'filmflow: POST /filmflow/structure',
    );
    trace('已注册路由 /filmflow/structure');
  } catch (e) {
    trace('注册 /filmflow/structure 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- POST /filmflow/sync ---- 跟依赖对齐（Agent 传播完之后调它） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/sync',
          handler: async (req, res) => {
            /* ★ 写操作闸门 —— 见 requireToken 的注释 */
            if (!requireToken(req, res)) return;
            if (req.method !== 'POST') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST' });
              res.end('只支持 POST');
              return;
            }
            let body;
            try {
              body = JSON.parse(await readBody(req));
            } catch {
              sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
              return;
            }
            const wanted = String(body?.root || '').replace(/[\\/]+$/, '').toLowerCase();
            const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === wanted);
            if (!root) {
              sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
              return;
            }
            try {
              const r = syncNodes(root, body?.no);
              trace('[对齐] ' + JSON.stringify(r));
              sendJson(res, 200, { ok: true, ...r });
            } catch (e) {
              trace('[对齐失败] ' + String((e && e.message) || e));
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: POST /filmflow/sync',
    );
    trace('已注册路由 /filmflow/sync');
  } catch (e) {
    trace('注册 /filmflow/sync 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- GET /filmflow/proposals ---- 看有哪些待确认的提案 */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/proposals',
          handler: (req, res) => {
            if (req.method !== 'GET') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET' });
              res.end('只支持 GET');
              return;
            }
            const u = new URL(req.url, 'http://x');
            const want = String(u.searchParams.get('root') || '').replace(/[\\/]+$/, '').toLowerCase();
            const out = [];
            for (const r of discoverProjects(roots, explicit)) {
              if (want && r.toLowerCase() !== want) continue;
              for (const pr of readProposals(r)) {
                if (pr.status === 'pending') out.push({ ...pr, root: r });
              }
            }
            sendJson(res, 200, { ok: true, proposals: out });
          },
        }),
      'filmflow: GET /filmflow/proposals',
    );
    trace('已注册路由 /filmflow/proposals');
  } catch (e) {
    trace('注册 /filmflow/proposals 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- POST /filmflow/approve ---- 用户点【确认】/【驳回】→ **宿主**落盘 */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/approve',
          handler: async (req, res) => {
            /* ★ 写操作闸门 —— 见 requireToken 的注释 */
            if (!requireToken(req, res)) return;
            if (req.method !== 'POST') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST' });
              res.end('只支持 POST');
              return;
            }
            let body;
            try {
              body = JSON.parse(await readBody(req));
            } catch {
              sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
              return;
            }
            const wanted = String(body?.root || '').replace(/[\\/]+$/, '').toLowerCase();
            const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === wanted);
            if (!root) {
              sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
              return;
            }
            const list = readProposals(root);
            const pr = list.find((x) => x.id === body?.id);
            if (!pr) {
              sendJson(res, 404, { ok: false, error: '没有这条提案：' + String(body?.id || '') });
              return;
            }
            if (pr.status !== 'pending') {
              sendJson(res, 409, { ok: false, error: '这条提案已经处理过了（' + pr.status + '）' });
              return;
            }

            // ---- 驳回：只改状态 ----
            if (body?.action === 'reject') {
              pr.status = 'rejected';
              pr.handledAt = new Date().toISOString();
              writeProposals(root, list);
              trace('[提案驳回] ' + pr.id + ' ' + pr.src);
              sendJson(res, 200, { ok: true, action: 'rejected', id: pr.id });
              return;
            }

            /*
             * ---- 确认：**宿主**落盘。
             * 这里就是原来 filmflow_write 的那段施工逻辑 —— 三道护栏原样复用，
             * 只是触发者从"Agent 调用"换成了"用户点确认"。
             */
            /*
             * 结构提案（kind='struct'）：用户点确认后，由宿主执行结构操作。
             * 走的是和画布按钮同一个 structureOp —— 护栏（备份/编号/依赖/拒绝）全一样。
             */
            if (pr.kind === 'struct' && pr.struct) {
              try {
                /*
                 * 提案里存的是 `op`（给人读的语义），`structureOp` 认的是 `type` ——
                 * 这里做一次归一，别让两边叫法不同就把整条执行链卡死（实测踩过：
                 * 报「不认识的结构操作：」空字符串）。
                 */
                const s = pr.struct;
                const batchKeys = Array.isArray(s.keys) ? s.keys.map(String).filter(Boolean) : [];
                let r;
                if (String(s.op || s.type || '') === 'delete' && batchKeys.length > 1) {
                  /*
                   * 批量删除（2026-11-03）：41 个「镜XX」节点一条卡一次点，别让人点 41 次。
                   * 逐个走 structureOp（每次都重新读盘、按 key 定位）⇒ key 稳定，删一个不影响下一个。
                   */
                  const done = [];
                  const failed = [];
                  const skipped = [];
                  for (const k of batchKeys) {
                    try { done.push(structureOp(root, { ...s, keys: undefined, key: k, type: 'delete', by: 'agent', why: String(pr.why || '') })); }
                    catch (e) {
                      const msg = String((e && e.message) || e);
                      /*
                       * 已经随父节点一起删掉了（2026-11-11）：用户/agent 同时选了父和子，
                       * 删完父节点再删子会报「没有这个节点」——那不是失败，是**已经删了**。
                       */
                      if (/^没有这个节点/.test(msg)) skipped.push(k);
                      else failed.push(k + '：' + msg);
                    }
                  }
                  if (!done.length && failed.length) throw new Error('一个都没删掉：' + failed.slice(0, 3).join('；'));
                  r = { ok: failed.length === 0, type: 'delete', count: done.length, failed: failed.slice(0, 20), skipped };
                  trace('[批量删除] 成功 ' + done.length + ' / 跳过 ' + skipped.length + ' / 失败 ' + failed.length);
                } else {
                  r = structureOp(root, { ...s, type: String(s.type || s.op || ''), by: 'agent', why: String(pr.why || '') });
                }
                /*
                 * 结构提案带正文（2026-11-09 用户：「人物节点和场景节点等不会自动填充吗？」）：
                 * 建节点和写正文本来就是一件事 —— 用户确认一次就该看到内容，
                 * 不该再等 agent 下一轮。正文走和内容提案完全一样的落盘护栏（备份 + 白名单）。
                 */
                let wrote = null;
                const bodyText = String(pr.after == null ? '' : pr.after);
                if (bodyText.trim() && r && r.md) {
                  try {
                    const base = (() => { const s = String(r.md).split("/"); return s[s.length - 1].replace(/\.md$/i, ""); })();
                    const w = applyEdit(root, {
                      src: String(r.md),
                      whole: true,
                      title: String(r.title || base),
                      kind: 'text',
                      via: 'md',
                      text: bodyText,
                    });
                    wrote = { src: String(r.md), chars: bodyText.length, backup: w && w.backup };
                    trace('[结构提案带正文] ' + pr.id + ' → ' + String(r.md) + '（' + bodyText.length + ' 字符）');
                  } catch (e) {
                    pr.writeError = String((e && e.message) || e);
                    trace('[结构提案带正文失败] ' + pr.id + '：' + pr.writeError);
                  }
                }
                pr.status = 'approved';
                pr.handledAt = new Date().toISOString();
                pr.result = r;
                if (wrote) pr.wrote = wrote;
                writeProposals(root, list);
                trace('[结构提案确认] ' + pr.id + ' ' + JSON.stringify(pr.struct));
                /*
                 * ★ 结构提案也要叫醒 agent（2026-11-11 用户：「点完提案，Agent 执行完之后并不会
                 *   在会话框返回什么信息」）。
                 *
                 * 实测：内容提案（[提案确认]）后面每一条都跟着「已叫醒 agent」，
                 * 而结构提案（建节点 / 删节点 / 改名 —— [结构提案确认]）**从来没有**叫醒过一次。
                 * 结果是：用户点完确认，画布变了，会话框里一个字都没有 —— 像它没干活。
                 *
                 * 结构一变下游就过期，正好让它接着对齐（composeWake 会把过期节点一起带上）。
                 */
                if (autoWake) {
                  try {
                    const after = buildProject(root);
                    const op = String((s && (s.op || s.type)) || '结构');
                    const what =
                      op +
                      '　' +
                      String((s && s.title) || (s && s.key) || (batchKeys.length > 1 ? batchKeys.length + ' 个节点' : ''));
                    wakeAgent(ctx, root, roots[0], composeWake(after, '（结构提案被用户确认了）' + what, staleOf(after)), trace);
                  } catch (e) {
                    trace('[叫醒失败] ' + String((e && e.message) || e));
                  }
                }
                sendJson(res, 200, { ok: true, action: 'approved', kind: 'struct', id: pr.id, result: r, wrote: pr.wrote || null, writeError: pr.writeError || '' });
              } catch (e) {
                const msg = String((e && e.message) || e);
                trace('[结构提案执行失败] ' + pr.id + ' ' + msg);
                /*
                 * 「没有这个节点」= 提案目标已经不在了（被删/被改名重编号）⇒ 永远执行不了，作废。
                 * 其它错误（例如"还有下游依赖"）属于**可以解决的前提条件**，保留待确认并显示原因。
                 */
                if (/没有这个节点/.test(msg)) {
                  pr.status = 'invalid';
                  pr.handledAt = new Date().toISOString();
                  pr.invalidReason = msg;
                  writeProposals(root, list);
                  trace('[提案作废] ' + pr.id + ' ' + msg);
                  sendJson(res, 200, { ok: true, action: 'invalid', id: pr.id, reason: msg });
                  return;
                }
                sendJson(res, 400, { ok: false, error: msg, id: pr.id });
              }
              return;
            }

            try {
              const { decl } = readDecl(join(root, DECL));
              const abs = join(root, ...String(pr.src).split('/'));
              if (!isWritable(root, decl, abs)) {
                /*
                 * 这条提案指向的文件已经**不属于任何节点**（典型：节点被删了、
                 * 或文件被移出了声明）⇒ 它永远不可能执行成功，留着只会让人反复点。
                 * ⇒ 作废并写明原因，返回 ok 让界面把它从"待确认"里拿掉。
                 */
                pr.status = 'invalid';
                pr.handledAt = new Date().toISOString();
                pr.invalidReason = pr.src + ' 已经不属于任何节点了（节点可能被删了）';
                writeProposals(root, list);
                trace('[提案作废] ' + pr.id + ' ' + pr.invalidReason);
                sendJson(res, 200, { ok: true, action: 'invalid', id: pr.id, reason: pr.invalidReason });
                return;
              }
              const p = buildProject(root);
              const n = findNode(p, pr.node || pr.src);
              const r = applyEdit(root, {
                src: pr.src,
                line: n ? n.line : 0,
                whole: n ? !!n.whole : false,
                title: n ? n.title : pr.nodeTitle,
                kind: 'node',
                via: n ? n.via : 'md',
                text: String(pr.after ?? ''),
              });
              pr.status = 'approved';
              pr.handledAt = new Date().toISOString();
              pr.result = r;
              writeProposals(root, list);

              const after = buildProject(root);
              const st = staleOf(after);
              trace('[提案确认] ' + pr.id + ' → ' + JSON.stringify(r));
              // 落盘之后下游又会变 —— 也叫醒一次，让它接着往下想
              if (autoWake) {
                try {
                  wakeAgent(
                    ctx,
                    root,
                    roots[0],
                    composeWake(after, '（你刚提的提案被用户确认了）' + pr.src, st),
                    trace,
                  );
                } catch (e) {
                  trace('[叫醒失败] ' + String((e && e.message) || e));
                }
              }
              sendJson(res, 200, {
                ok: true,
                action: 'approved',
                id: pr.id,
                mode: r.mode,
                backup: r.backup,
                staleDownstream: st.map((x) => ({ no: x.no, title: x.title })),
              });
            } catch (e) {
              trace('[提案确认失败] ' + String((e && e.message) || e));
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: POST /filmflow/approve',
    );
    trace('已注册路由 /filmflow/approve');
  } catch (e) {
    trace('注册 /filmflow/approve 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- POST /filmflow/agent ---- 暂停（用户：「插话都不用，但是我可以暂停」） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/agent',
          handler: async (req, res) => {
            /* ★ 写操作闸门 —— 见 requireToken 的注释 */
            if (!requireToken(req, res)) return;
            if (req.method !== 'POST') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST' });
              res.end('只支持 POST');
              return;
            }
            let body;
            try {
              body = JSON.parse(await readBody(req));
            } catch {
              sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
              return;
            }
            const wanted = String(body?.root || '').replace(/[\\/]+$/, '').toLowerCase();
            const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === wanted);
            if (!root) {
              sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
              return;
            }
            const action = String(body?.action || 'status');
            if (action === 'pause') {
              const r = pauseAgent(root, trace);
              sendJson(res, r.ok ? 200 : 500, r);
              return;
            }
            sendJson(res, 200, { ok: true, agent: agentStatusOf(root) });
          },
        }),
      'filmflow: POST /filmflow/agent',
    );
    trace('已注册路由 /filmflow/agent');
  } catch (e) {
    trace('注册 /filmflow/agent 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- GET /filmflow/app ---- 独立应用的第一页（项目资产） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/app',
          handler: (req, res) => {
            const u = new URL(req.url, 'http://x');
            const html = appPageHtml(WRITE_TOKEN);
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
            });
            res.end(html);
          },
        }),
      'filmflow: GET /filmflow/app',
    );
    trace('已注册路由 /filmflow/app');
  } catch (e) {
    trace('注册 /filmflow/app 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- GET /filmflow/project ---- 独立应用的第二页（大画布） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/project',
          handler: (req, res) => {
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
            });
            res.end(projectPageHtml(WRITE_TOKEN));
          },
        }),
      'filmflow: GET /filmflow/project',
    );
    trace('已注册路由 /filmflow/project');
  } catch (e) {
    trace('注册 /filmflow/project 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- POST /filmflow/newproject ---- 新建项目（复制模板） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/newproject',
          handler: async (req, res) => {
            /* ★ 写操作闸门 —— 见 requireToken 的注释 */
            if (!requireToken(req, res)) return;
            if (req.method !== 'POST') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST' });
              res.end('只支持 POST');
              return;
            }
            let body;
            try {
              body = JSON.parse(await readBody(req));
            } catch {
              sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
              return;
            }
            try {
              const name = String(body?.title || '').trim();
              if (!name) throw new Error('片名不能为空');
              if (/[\\/:*?"<>|]/.test(name)) throw new Error('片名里不能有 \\ / : * ? " < > |');
              if (name.length > 40) throw new Error('片名太长了');

              const dest = join(roots[0], name);
              if (existsSync(dest)) throw new Error('已经有一个叫「' + name + '」的了');

              // 以「新片」那份通用模板为底；模板目录不存在时用内置骨架（打包不带项目数据，2026-10-29）
              /*
               * ★ 2026-11-03：**固定用内置骨架**，不再读 `新片/` 那份 project.json。
               *
               * 原因：片子格式在演进（生成内化成表格里的一格、分镜表 8 列），而 `新片/` 是一份
               * 真实项目文件 —— 它没跟着升级时，新建出来的片子又退回老骨架（生成视频阶段 + 3 列表）。
               * 内置骨架（host/default-project.js）才是唯一真源，改了这里不用再去动某个项目。
               */
              const decl = defaultProject();
              /*
               * 新建片子时把声明里提到的 md 文件**建出来**（内容只有一行标题）。
               *
               * 不建的话，分镜表这类节点当天就没有正文文件 ⇒ 画布判 `editable=false` ⇒
               * 连「＋ 加一行」都不给（2026-11-03 实测：新建的片子点不了加行）。
               */
              const createDeclaredFiles = (root, d) => {
                const made = [];
                const walk = (list) => {
                  for (const n of list || []) {
                    for (const rel of [].concat(n.md || []).map(String)) {
                      const abs = join(root, ...rel.split('/'));
                      if (existsSync(abs)) continue;
                      try {
                        mkdirSync(dirname(abs), { recursive: true });
                        writeFileSync(abs, '# ' + String(n.title || '') + '\n', 'utf8');
                        made.push(rel);
                      } catch { /* 单个失败不影响建片 */ }
                    }
                    walk(n.children);
                  }
                };
                walk(d && d.stages);
                return made;
              };
              /*
               * 片名后缀 / 项目说明跟着**选的预设**走。
               * 原来无论选什么包都写「对白悬疑片」，做纪录片时标题和 note 都是错的
               * （2026-10-28 用户实测：新建「纪录片1」得到「纪录片1 · 对白悬疑片」）。
               */
              const packIdEarly = String(body?.pack || '').trim();
              const packMeta = (packIdEarly && packIdEarly !== 'plain')
                ? readPacks().find((p) => String(p.id) === packIdEarly) || null
                : null;
              /*
               * ★ 空白预设（2026-11-02 用户：「不要标准五个节点，新建一个空白预设」）：
               *   选它 = **一个节点都不铺**，建出来就是空画布，自己在上面加。
               */
              const isBlank = !!(packMeta && packMeta.empty);
              if (isBlank) decl.stages = [];
              decl.id = name;
              decl.title = isBlank ? name : (name + ' · ' + (packMeta ? String(packMeta.title || '') : '对白悬疑片'));
              const baseFirst = String(decl.note || '').split('\n')[0];
              decl.note = isBlank
                ? ('【这是什么项目】空白项目：节点自己在画布上加\n【这一部】' + name)
                : ((packMeta
                  ? '【这是什么项目】' + String(packMeta.title || '') + '（预设：' + String(packMeta.id || '') + '）'
                    + (packMeta.note ? '\n【整体流程】' + String(packMeta.note) : '')
                  : baseFirst)
                  + '\n【这一部】' + name);

              mkdirSync(join(dest, '.film'), { recursive: true });
              writeFileSync(join(dest, DECL), JSON.stringify(decl, null, 2) + '\n', 'utf8');
              try {
                const made = createDeclaredFiles(dest, decl);
                if (made.length) trace('[新建片] 建了 ' + made.length + ' 个正文文件');
              } catch (e) { trace('[新建片] 建正文文件失败：' + String((e && e.message) || e)); }
              /* 2026-11-20：不再预建 设定/剧本/视频提示词/音频提示词/tools —— 写到哪建到哪（见 applyPackTree 里的注释） */
              /*
               * 骨架包：新建时选一套，就在标准五个节点之上再铺节点。
               * 用 structureOp 逐个加（自带备份 / 编号重算 / 依赖连线），不是手写 JSON。
               */
              let packResult = null;
              const packId = String(body?.pack || '').trim();
              if (packId && packId !== 'plain' && !isBlank) {
                try {
                  packResult = applyPack(dest, packId);
                } catch (e) {
                  trace('[骨架包失败] ' + String((e && e.message) || e));
                  packResult = { pack: packId, error: String((e && e.message) || e) };
                }
              }
              trace('[新建项目] ' + dest + (packResult ? ' pack=' + packResult.pack : ''));
              /*
               * 新建片子的指令按当前模板校准（2026-11-25）：内置骨架是快照，
               * 不校准的话新片会带着建包那天的旧规则出生（实测分镜 644 字 vs 模板 2439 字）。
               */
              try {
                const stamped = stampDoctrinesFromTemplates(dest);
                if (stamped) trace('[新建片] 按模板校准指令 ' + stamped + ' 处');
              } catch (e) { trace('[新建片] 校准指令失败：' + String((e && e.message) || e)); }
              sendJson(res, 200, { ok: true, root: dest, title: decl.title, pack: packResult });
            } catch (e) {
              trace('[新建项目失败] ' + String((e && e.message) || e));
              sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
            }
          },
        }),
      'filmflow: POST /filmflow/newproject',
    );
    trace('已注册路由 /filmflow/newproject');

  /* ---- POST /filmflow/deleteproject ---- 把一部片挪进「_已删除」（可找回，不永久删） */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/deleteproject',
          handler: async (req, res) => {
            if (!requireToken(req, res)) return;
            if (req.method !== 'POST') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST' });
              res.end('只支持 POST');
              return;
            }
            let body;
            try {
              body = JSON.parse(await readBody(req));
            } catch {
              return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
            }
            const wanted = String(body?.root || '').replace(/[\\/]+$/, '').toLowerCase();
            const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === wanted);
            if (!root) return sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
            /*
             * 二次确认：必须把**目录名**原样发回来。
             * 这是删东西的入口，一个 root 字符串太容易点错/被前端 bug 传错。
             */
            const name = basename(root);
            if (String(body?.confirm || '').trim() !== name) {
              return sendJson(res, 400, { ok: false, error: '确认名不对：要删的话把目录名「' + name + '」原样发回来' });
            }
            /*
             * ★ 不永久删：挪到同级的 `_已删除\<名字>-<时间戳>`。
             * 用户的项目里全是手写正文，删错了没法重来；挪走还能自己搬回来。
             * `_已删除` 目录里没有 `.film/project.json` 的直系子目录，discoverProjects 不会把它当片子。
             */
            const parent = dirname(root);
            const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
            const target = join(parent, '_已删除', name + '-' + stamp);
            try {
              mkdirSync(dirname(target), { recursive: true });
              renameSync(root, target);
            } catch (e) {
              return sendJson(res, 500, { ok: false, error: '挪不动：' + String((e && e.message) || e) });
            }
            trace('[删项目] ' + root + ' → ' + target);
            if (String(CURRENT || '').replace(/[\\/]+$/, '').toLowerCase() === wanted) { CURRENT = ''; CURRENT_MIRROR = ''; saveCurrent(); }
            sendJson(res, 200, { ok: true, name, movedTo: target });
          },
        }),
      'filmflow: POST /filmflow/deleteproject',
    );
    trace('已注册路由 /filmflow/deleteproject');
  } catch (e) {
    trace('注册 /filmflow/deleteproject 抛出: ' + String((e && e.stack) || e));
  }
  } catch (e) {
    trace('注册 /filmflow/newproject 抛出: ' + String((e && e.stack) || e));
  }

  /* ---- POST /filmflow/say ---- 用户在左侧栏对 Agent 说话 */
  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: '/filmflow/say',
          handler: async (req, res) => {
            /* ★ 写操作闸门 —— 见 requireToken 的注释 */
            if (!requireToken(req, res)) return;
            if (req.method !== 'POST') {
              res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST' });
              res.end('只支持 POST');
              return;
            }
            let body;
            try {
              body = JSON.parse(await readBody(req));
            } catch {
              sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
              return;
            }
            const wanted = String(body?.root || '').replace(/[\\/]+$/, '').toLowerCase();
            const root = discoverProjects(roots, explicit).find((r) => r.toLowerCase() === wanted);
            if (!root) {
              sendJson(res, 400, { ok: false, error: 'root 不在已发现的项目里' });
              return;
            }
            const text = String(body?.text || '').trim();
            if (!text) {
              sendJson(res, 400, { ok: false, error: '没说话' });
              return;
            }
            pushFeed(root, 'user', text);
            /*
             * 用户说的话原样送进去，前面加一句上下文（那个 Agent 不知道是谁在说）
             *
             * ★ 2026-11-03：这里**必须等**结果再回 —— 从前是 fire-and-forget，
             *   叫不醒也回 `{ok:true}`，界面那边就是「点了没反应、也没报错」。
             */
            const rec = await wakeAgent(ctx, root, roots[0], '【用户在对你说】\n' + text + '\n\n（按规矩办：先 filmflow_board 看全貌；没内容要改就直接 sync，要改内容再用 filmflow_propose 提案。）', trace, { asUser: true });
            if (!rec) {
              sendJson(res, 503, { ok: false, error: '这条会话被别处占着，叫不醒（看 filmflow-trace.log 里 resume 那几行）' });
              return;
            }
            sendJson(res, 200, { ok: true, sessionId: rec.sessionId || '', borrowed: !!rec.borrowed });
          },
        }),
      'filmflow: POST /filmflow/say',
    );
    trace('已注册路由 /filmflow/say');
  } catch (e) {
    trace('注册 /filmflow/say 抛出: ' + String((e && e.stack) || e));
  }

  /* ================================================================== *
   * 给 Agent 的工具 —— 插件 ↔ Agent 协作的**唯一活路**
   *
   * 为什么是这条路（2026-10-14 实测）：
   *   · 客户端 `ctx.remote.commands.execute` 存在且可用，但只能跑 6 个斜杠命令
   *     （compact/export/feedback/goal/permission/plan）—— **没有"往对话里送任意
   *     文字"的能力**，所以"插件主动推消息给 Agent"是死的。
   *   · `ctx.tools.register` 可用 → Agent **主动拉**。
   *
   * 为什么手写对象而不是 `defineTool`：`defineTool` 从 `@deepseek-ai/dsh-tools` 导出，
   * 而本插件目录没有 node_modules、那个包也不在祖先路径上，import 解析不到。
   * 好在 `defineTool` 干的只是"把一套 DSL 编译成标准 JSON Schema 再拼出对象"，
   * **拼出来的形状用的就是标准 JSON Schema** —— 手写一份完全等价，还保持零依赖。
   *
   * 用户的核心要求是「Agent 要根据任意节点中任意内容的改动自动改其他节点的内容」。
   * 这四个工具就是它的手脚：
   *   filmflow_board  —— 看整张图 + **哪些节点过期了**（每一步开头先调它）
   *   filmflow_node   —— 看一个节点的完整指令、读什么、写到哪、谁依赖它
   *   filmflow_write  —— 把内容写回源文件（走同一套护栏）
   *   filmflow_sync   —— 把下游改完之后对齐，清掉过期标记
   * ================================================================== */

  const OUT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    properties: { report: { type: 'string' } },
    required: ['report'],
  };
  const OUT_RENDER = (_args, value) => [
    { type: 'text', text: String((value && value.report) || '') },
  ];
  const params = (properties, required) => ({
    type: 'object',
    additionalProperties: false,
    properties: properties || {},
    required: required || [],
  });
  const pStr = (desc) => ({ type: 'string', description: desc });
  /** 对象型参数（用于 struct 这种结构化入参）。 */
  const pObj = (desc) => ({ type: 'object', description: desc, additionalProperties: true });
  const pNum = (desc) => ({ type: 'number', description: desc });
const pBool = (desc) => ({ type: 'boolean', description: desc });
  /** 数组型参数（生成单元的那种 `[{id,covers,durationSec,why}]`）。 */
  const pArr = (desc) => ({ type: 'array', description: desc, items: { type: 'object', additionalProperties: true } });

  /** 按名字/路径挑项目；不给就全部。 */
  const pickProjects = (want) => {
    const all = [];
    for (const r of discoverProjects(roots, explicit)) {
      const p = buildProject(r);
      if (p.ok) all.push(p);
    }
    /*
     * ★ **没传 project 时的默认项目**（2026-10-20，独立版必需）
     *
     * 在 DSH 里，四把工具是 **scoped 副本**、`project` 被写死（见 setup）。
     * 但在 headless 形态下没有 `ensureAgent`/`setup` ⇒ 用的是这些**全局**工具、
     * `project` 参数没人填 ⇒ `want` 是空的 ⇒ 返回**全部项目** ✗
     * ⇒ 实测后果：独立版问《测试2》，它却把《新片》《测试》混在一起答，
     *   答出"在项目「新片」里…陈默、江屹、医生"（那是《测试》的人物）✗
     *
     * 所以：独立版 spawn headless 时带 `FILMFLOW_PROJECT=<项目根>`，
     * 这里兜底取它 ⇒ 工具就只认这一部片 ✓
     */
    if (!want) want = CURRENT || process.env.FILMFLOW_PROJECT || '';
    if (!want) return all;
    const w = String(want).trim().toLowerCase();
    /*
     * ★★ **找不到就报错，不再静默返回全部项目。**
     *
     * 原来这行是 `return keep.length ? keep : all;` ✗ ——
     * 传错项目名（大小写、正斜杠/反斜杠、少一层目录）都会**悄悄拿到全部项目**，
     * 然后 agent 就在别的片子上干活 —— **这是串台的设计级入口** ✗
     * （实测：我用 `E:/filmflow/测试`（正斜杠）打过去，它返回了三部片，
     *   我只看了前 42 行，还误以为它"硬编码了新片" ✗）
     *
     * 现在：先按明确 id 找；再按包含匹配找；**都不中 → 抛错并列出可用项目** ✓
     */
    /*
     * ★★ **匹配顺序（2026-10-19 实测补的一条）**
     *
     * 原来只有「包含匹配」✗ —— 实测踩到：请求 `E:\filmflow\测试`，
     * 而 `E:\filmflow\测试2` **包含** `E:\filmflow\测试` ⇒ **两个都命中**，
     * 报告里《测试2》排在了《测试》前面 ✗
     *
     * 所以顺序必须是：
     *   ① **root 精确相等**（规范化斜杠、去尾斜杠、忽略大小写）
     *   ② 标题或 root **完全相等**
     *   ③ 才退到包含匹配；且**命中多个时取 root 最短的那个**（最具体）
     */
    const norm = (s) => String(s || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const nw = norm(want);
    const exactRoot = all.filter((p) => norm(p.root) === nw);
    if (exactRoot.length) return exactRoot.slice(0, 1);
    const exactName = all.filter((p) => p.title.toLowerCase() === w || norm(p.title) === nw);
    if (exactName.length) return exactName.slice(0, 1);
    const exactId = all.filter((p) => String(p.id).toLowerCase() === w);
    if (exactId.length) return exactId.slice(0, 1);
    const keep = all.filter((p) => p.title.toLowerCase().includes(w) || norm(p.root).includes(nw));
    if (keep.length) {
      // 命中多个 ⇒ 取 root 最短的（最具体，避开「测试」被「测试2」裹住的情况）
      return keep.slice().sort((a, b) => norm(a.root).length - norm(b.root).length).slice(0, 1);
    }
    const avail = all.map((p) => '「' + p.title + '」' + p.root).join('　');
    throw new Error(
      '找不到这个项目：' + String(want) + '　可用的有：' + (avail || '（一个都没有）'),
    );
  };

  /**
   * 按**编号 / 源文件路径 / 标题**找一个节点。
   *
   * 为什么不能只按编号找：④⑤ 那两步是「一个任务一个文件」，图上的叶子是
   * `audio-001.txt` 这类**内容节点，没有编号**。只认编号的话 Agent 够不着它们，
   * 只能绕开插件用自己的 write 工具 —— 白名单护栏就白设了。
   *
   * 找不到返回 null，调用方负责给出可用清单。
   */
  const findNode = (p, key) => {
    const k = String(key == null ? '' : key).trim();
    if (!k) return null;
    const all = [];
    const walk = (n) => {
      all.push(n);
      for (const c of n.children || []) walk(c);
      for (const c of n.content || []) walk(c);
    };
    for (const s of p.stages) walk(s);

    const norm = (x) => String(x || '').replace(/\\/g, '/').toLowerCase().replace(/^\.\//, '');
    return (
      // key 优先：它是稳定身份，插入/重编号之后依然指得准
      all.find((n) => n.key && String(n.key) === k) ||
      all.find((n) => n.no !== undefined && String(n.no) === k) ||
      all.find((n) => n.src && norm(n.src) === norm(k)) ||
      all.find((n) => n.src && norm(n.src).endsWith('/' + norm(k))) ||
      all.find((n) => String(n.title || '') === k) ||
      null
    );
  };

  /**
   * 把依赖标识渲染成人能读的样子：`k1-3` → `1.3 事实层`。
   * 依赖现在存的是 key（稳定身份），但人读的是编号和标题。
   * @param p - 项目
   * @param ds - 依赖标识数组
   * @returns 一段可读文本
   */
  const depLabel = (p, ds) => {
    const all = [];
    const walk = (n) => {
      all.push(n);
      for (const c of n.children || []) walk(c);
      for (const c of n.content || []) walk(c);
    };
    for (const s of p.stages) walk(s);
    const one = (d) => {
      const t = all.find((n) => String(n.key) === String(d) || String(n.no) === String(d));
      if (!t) return String(d) + '（找不到这个节点）';
      return String(t.no) + ' ' + String(t.title);
    };
    return (ds || []).map(one).join(' / ');
  };

  /** 报「找不到」时给一份可用的钥匙清单，别让 Agent 干猜。 */
  const nodeKeys = (p) => {
    const nos = [];
    const srcs = [];
    const walk = (n) => {
      // 编号带上 key —— key 是稳定身份，重编号之后仍然指得准
      if (n.no !== undefined && String(n.no) !== '') {
        nos.push(n.key && String(n.key) !== deriveKey(n.no) ? String(n.no) + '(' + n.key + ')' : String(n.no));
      }
      if (n.src) srcs.push(String(n.src));
      for (const c of n.children || []) walk(c);
      for (const c of n.content || []) walk(c);
    };
    for (const s of p.stages) walk(s);
    return (
      '编号：' +
      nos.join(' / ') +
      (srcs.length ? '\n或源文件路径（前面任意一段可省）：' + srcs.slice(0, 40).join(' / ') : '')
    );
  };

  /** 哪些节点过期了（图上标 ⚠ 的那些）。 */
  const staleOf = (p) => {
    const out = [];
    const walk = (n) => {
      if (n.stale === 'stale') out.push(n);
      for (const c of n.children || []) walk(c);
    };
    for (const s of p.stages) walk(s);
    return out;
  };

  /** 整张图的文字报告。 */
  const boardReport = (projects) => {
    const L = [];
    /*
     * ★ 产品边界（2026-11-10，用户：「agent 有严重的认知漂移你没有发现吗」）。
     *
     * 实测：agent 在 剧本→分镜 之间问「这片你是实拍，还是要 AI 生成？」，并且按
     * "实拍可以一口气拍完" 设计机位。片厂只有一条路 —— 生成 —— 它的 15 个模板里
     * 没有任何实拍环节。原来没有任何一处明说过这件事，所以它按行业默认分叉去问了。
     * 这段每轮都会出现在 board 报告最上面，成本很低，防的就是这种默认假设。
     */
    L.push('==== 这是什么工具 ====');
    L.push('  一条路：剧本 → 分镜 → 生成单元 → AI 生成。**没有实拍**：没有摄影机、演员、场地、灯光组、剪辑台。');
    L.push('  · 每一行分镜都会变成一次视频生成（单元 4–30 秒），时长按模型区间估。');
    L.push('  · 「实拍还是 AI 生成」这种问题不成立；问到它就是跑偏了，直接按生成写。');
    L.push('');
    for (const p of projects) {
      L.push('【' + p.title + '】' + p.root);
      const st = staleOf(p);
      if (st.length) {
        L.push('');
        L.push('⚠ **' + st.length + ' 个节点过期** —— 它们的上游改过了，内容可能已经不对：');
        for (const n of st) {
          /*
           * 每个过期节点都带上**为什么过期**（哪几个上游改了）。
           * 用户 2026-10-21：「上游改了 agent 可以直接同步下游；下游改了要请示」——
           * 要让它敢自动做，就得把"因为谁"摆出来，而不是让它自己猜。
           */
          const why = n.staleWhy ? '　← ' + n.staleWhy : '';
          L.push('     · ' + n.no + ' ' + n.title + why);
        }
        L.push('   → 用 filmflow_node 看详情：**要改就按 §二·五 处理**（同方向可直接改，反向先问）。');
        L.push('   → **没内容要改就直接 filmflow_sync 对齐**；别把「过期」当成人要处理的待办。');
      } else {
        L.push('✓ 没有过期节点。');
      }
      if (p.note) {
        L.push('');
        L.push('【项目说明】' + p.note);
      }
      /*
       * ★ 空画布 / 跳步（2026-11-10 用户报 测试5）：空白骨架的项目一个节点都没有，
       *   原来的报告里「节点」下面是空的、「下一步」照样让 agent 挑节点 —— 它只能自己发明，
       *   于是先建了分镜脚本、后又建剧本，编号倒着来。
       *   ⇒ 这里直接把**起手顺序**写在报告里，空项目第一眼就能看到该按什么顺序铺。
       */
      const flat = roleEntriesOf(p.stages);
      if (!flat.length) {
        L.push('');
        L.push('==== ⚠ 空画布：一个节点都没有 ====');
        L.push('  按这个顺序建，**别从分镜开始**（分镜是拆剧本拆出来的）：');
        L.push('  剧本 →（人物 / 世界观挂在剧本下面，从剧本里长出来）→ 场景 / 道具 / 画风 → 分镜脚本 →（再交生成单元）');
        L.push('  建法：filmflow_propose({struct:{op:"add", template:"script", title:"剧本"}, text:"<这一步的正文>", why:"…"})');
        L.push('  · 建「剧本」时，人物和世界观会**自动**挂在它下面，不用一个一个提');
        L.push('  · 副节点挂上去用 at:"<父节点 key>"（参数就叫 at，不是 root / parent）');
        L.push('  · 读上游的节点加 dependsOn:["<上游 key>"]，线才连得上');
        L.push('  · 模板 id 用 filmflow_templates 查；一次提案 = 建节点 + 带正文，别分两次');
        L.push('  · 用户还没说要拍什么就先问，别建空节点占位');
      } else {
        /* 已经建了分镜、但上游一格都没写 ⇒ 顺序反了，就地指出来 */
        const isBoard = (e) => /storyboard/.test(String((e.node && e.node.template) || '')) || /分镜/.test(String(e.title || ''));
        const textLen = (e) => String((e.node && e.node.text) || '').replace(/\s+/g, '').length;
        const boardNodes = flat.filter(isBoard);
        const written = flat.filter((e) => !isBoard(e) && /content/.test(String(e.role || '')) && textLen(e) > 0);
        if (boardNodes.length && !written.length) {
          L.push('');
          L.push('⚠ **节点顺序反了**：分镜已经有了，但上游（剧本 / 人物 / 场景 / 道具）一格正文都没有。');
          L.push('   → 分镜是拆剧本拆出来的。先把上游写出来，再回来拆镜头；空上游上排出来的镜头只能靠猜。');
        }
        /*
         * 有剧本、有分镜，却没有 人物/场景/道具：分镜拆完要交 elements 绑参考图，
         * 这三类节点是参考图的落脚处（跨 2 个以上生成单元才收录）。缺了它们，
         * 单元提示词里就会出现"这个人是照哪张图"的空白。
         */
        const hasScript = flat.some((e) => /script/.test(String((e.node && e.node.template) || '')) || /剧本/.test(String(e.title || '')));
        const has = (re) => flat.some((e) => re.test(String(e.title || '')));
        if (hasScript && boardNodes.length) {
          const miss = [['人物', /人物|角色/], ['场景', /场景/], ['道具', /道具/]]
            .filter(([, re]) => !has(re)).map(([n]) => n);
          if (miss.length) {
            L.push('');
            L.push('⚠ **上游缺件**：有剧本、有分镜，但 ' + miss.join(' / ') + ' 还没有节点。');
            L.push('   → 分镜拆完要交 elements 绑参考图（人物 / 场景 / 道具，跨 2 个以上生成单元才收录）；没有这些节点，图就没地方绑。');
          }
        }
      }
      const dump = (n, depth) => {
        const pad = '  '.repeat(depth);
        const bits = [];
        if (n.dependsOn && n.dependsOn.length) bits.push('读←' + depLabel(p, n.dependsOn));
        /*
         * ★ **状态就地释义** —— 用户 2026-10-19 那个 agent 的原话：
         *   "board said 状态 na for 1.1-1.5 which might mean 未开始... but contents
         *    are there. Hmm, maybe na = 状态 not applicable? Let me not over-interpret"
         * ⇒ `na` 的真实含义是**「没声明产物」**（见 outputStatus 的注释），
         *   跟「正文写没写」完全无关。不解释它，agent 只能瞎猜。
         */
        const ST_TXT = {
          ok: 'ok（产物齐全）',
          partial: 'partial（产物不全）',
          missing: 'missing（产物都没建）',
          na: 'na（未声明产物，不是没开工）',
        };
        bits.push('状态 ' + (ST_TXT[n.status] || n.status || 'na'));
        /* 真 key 必须给出去：结构提案要用它，用编号/标题很容易对不上（2026-11-03） */
        bits.push('key ' + String(n.key || ''));
        /*
         * ★ **正文有没有内容** —— 这是 agent 判断"这一步做完没有"真正该看的。
         *   原来只有一个含义不明的 `内容 N`，而且 contentTotal 为 0 时干脆不显示 ✗
         */
        const bodyLen = String(n.text || '').replace(/\s+/g, '').length;
        bits.push('正文 ' + (bodyLen ? '有（' + bodyLen + ' 字）' : '无'));
        if (n.md && n.md.length) bits.push('写 ' + n.md.join(' '));
        if (n.files && n.files.length) bits.push('写 ' + n.files.join(' '));
        /* 参考资料（2026-11-02）：把文件名直接摆给 agent —— 它看不到目录，不说就不知道读什么 */
        if (n.refFiles && n.refFiles.length) bits.push('参考 ' + n.refFiles.map((f) => f.path).join(' '));
        /*
         * ★ 媒体节点「填没填」（2026-11-09，用户：「agent 不用具备观测图片的能力，
         *   但至少要知道一个图片/音频/视频节点是否已被填充」）。
         *   图存在 .film/media.json（那个目录 agent 读不到），所以必须在这里抖出来 ——
         *   判据只看**条数**和文件名，不给像素。
         */
        if (String(n.template || '') === 'media-image') {
          const imgs = Array.isArray(n.mediaImages) ? n.mediaImages : [];
          const latest = n.media && n.media.latest && n.media.latest.src ? String(n.media.latest.src) : '';
          const extra = latest && !imgs.some((im) => String(im.src) === latest) ? latest : '';
          /* 生成的图只在 latest 里、不在 mediaImages 里（2026-12-10）：别再说「图 空」 */
          const k = imgs.length + (extra ? 1 : 0);
          if (!k) bits.push('图 空（这个图片节点还没绑图）');
          else {
            const names = imgs.slice(0, 3).map((im) => String(im.src || '').split('/').pop());
            if (extra) names.push(String(extra).split('/').pop());
            bits.push('图 ' + k + ' 张（' + names.slice(0, 3).join(' / ') + (k > 3 ? ' …' : '') + '）');
          }
        }
        /*
         * 主体节点（人物/场景/道具/单套画风）**能不能绑图**，看它下面有没有图片节点。
         * 没有的话 agent 以前会说"没有挂载位置"——那其实是个明确动作：给它建一个。
         */
        if (/^(character-module|scene-one|prop-one|look-one)$/.test(String(n.template || ''))) {
          const picKid = (n.children || []).concat(n.content || []).some((c) => /media-image/.test(String(c.template || '')));
          bits.push(picKid ? '配图节点 有' : '配图节点 无（要给它绑图，先建一个「图片节点」）');
        }
        /* 图片节点的「成片」已经并进上面那行「图 N 张」了，别再重复一遍 */
        if (n.media && n.media.latest && n.media.latest.src && String(n.template || '') !== 'media-image') {
          bits.push('成片 有（' + String(n.media.latest.src).split('/').pop() + '）');
        }
        if (n.stale === 'stale') bits.push('⚠过期（去看一眼，不一定要改）');
        else if (n.stale === 'unknown') bits.push('未同步（从没跟上游对齐过）');
        /* 规则过期（2026-11-25）：这份节点的指令不是模板最新版；内容不会被自动改 */
        if (n.doctrineStale) bits.push('⚠规则过期（指令是旧版；要不要同步先问用户）');
        L.push('');
        L.push(pad + (n.no ? n.no + ' ' : '') + n.title + '　[' + bits.join(' · ') + ']');
        if (n.doctrine) for (const ln of String(n.doctrine).split('\n')) L.push(pad + '  ' + ln);
        /*
         * ★ 生成单元速览（2026-11-09）：agent 以前读不到单元的提示词/成片状态，
         *   于是把"42 个单元提示词全是空的"当成事实报给用户（其实它看不到）。
         *   只报**有没有**，不贴全文（全文在画布参数卡里改）。
         *   注意：board 走的是 buildProject（不是画布那份 state），拿不到 n.units，
         *   所以这里直接读 .film/units.json + generation.json。
         */
        if (String(n.template || '') === 'storyboard'
          || (n.shape && String(n.shape.kind || '') === 'table'
            && [].concat(n.md || []).some((f) => String(f).replace(/\\/g, '/').endsWith('工艺/分镜脚本.md')))) {
          try {
            const us = readUnits(p.root).units || [];
            const ur = readGen(p.root).unitRows || {};
            const hasP = (u) => !!String((ur[u.id] || {}).prompt || '').trim();
            const withP = us.filter(hasP).length;
            L.push(pad + '  ▸ 生成单元 ' + us.length + ' 个：提示词 ' + withP + '/' + us.length + ' 有');
            const need = us.filter((u) => !hasP(u)).map((u) => String(u.id));
            if (need.length) L.push(pad + '    还没提示词的：' + need.slice(0, 12).join('、') + (need.length > 12 ? ' …' : ''));
          } catch { /* 读不到就不报 */ }
          /*
           * 画面体检（2026-11-25）：跟生成单元并列的一行 —— agent 每轮读 board 就能看到
           * 「这张表有什么能机械判定的毛病」，不用等用户挑刺。只报不拦。
           */
          try {
            let txt = String(n.text || '');
            if (!txt && n.src) {
              try { txt = readFileSync(join(p.root, ...String(n.src).split('/')), 'utf8'); } catch { txt = ''; }
            }
            const line = txt ? lintLine(lintStoryboardFor(p.root, n, txt)) : '';
            if (line) L.push(pad + '  ▸ ' + line);
          } catch { /* 表读不出来就不报 */ }
        }
        for (const c of n.children || []) dump(c, depth + 1);
        // ★ list 形态拆出来的条目节点在 content 里（画布的 branch() 两个都遍历）
        for (const c of n.content || []) dump(c, depth + 1);
      };
      L.push('');
      /*
       * ★ **词汇表** —— 一次说清，省得它每次猜。
       *   用户 2026-10-19 那个 agent 就在 `状态 na` 上卡住过（原话见上面 dump 里的注释）。
       */
      L.push('==== 怎么读这份报告 ====');
      L.push('  状态 ok / partial / missing = 声明的【产物文件】齐全 / 不全 / 都没建');
      L.push('  状态 na                      = 这个节点【没声明产物】—— **不是"没开工"**，与正文无关');
      L.push('  正文 有（N 字）/ 无           = 它的源文件里**有没有内容** ← 判断"这一步做完没有"看这个');
      L.push('  图 N 张 / 图 空               = **图片节点里已经绑了几张图**（图本身你看不到，但填没填这里说了算）');
      L.push('  成片 有 / 还没有              = 媒体节点里有没有生成/上传好的成品（音频、视频也在这里）');
      L.push('  配图节点 有 / 无              = 人物/场景/道具/单套画风下面**有没有图片节点**（没有就先建一个再绑图）');
      L.push('  ⚠过期                        = 上游被改过，内容**可能**对不上 → **去看一眼**，不一定要改');
      L.push('  未同步                        = 从没跟上游对齐过');
      L.push('  ⚠规则过期                    = 这个节点的**指令**（doctrine）不是模板最新版；');
      L.push('                                  它大概率是这部片建得早。内容不会被自动改 ——');
      L.push('                                  先按旧指令干活没问题，但要同步得让用户点头。');
      L.push('');
      L.push('==== 节点 ====');
      for (const s of p.stages) dump(s, 0);
      /*
       * ★ **"下一步"** —— 用户 2026-10-19 问「如何让他明白工具的使用方法」。
       *   官方文档说得明白：模型只看得见 name/description/parameters，
       *   **没有"工具手册"这种通道**。所以"教用法"只能落在两处：
       *     ① description 里写决策表（已做）
       *     ② **返回值里带"下一步"** ← 这就是 ②
       *   ② 比 ① 更强：它永远跟当前状态一致，不会像文档那样腐烂。
       */
      L.push('');
      L.push('==== 下一步 ====');
      L.push('  挑一个要紧的节点（⚠过期 的优先，或者用户点名的那一步）');
      L.push('  → filmflow_node({node:"1.3"})   读它的指令和当前正文');
      L.push('  → 判断：到底要不要改？改哪几句？');
      L.push('  → 要改就 filmflow_propose({node, text, why})   等用户在图点确认');
      L.push('  → 不用改（核对过一致）就 filmflow_sync({node})  把标记对齐');
    }
    if (!projects.length) L.push('没有找到任何项目。检查 .film/project.json 是否存在。');
    return L.join('\n');
  };

  /** 一个节点的详细报告。`key` 可以是编号、源文件路径或标题。 */
  const nodeReport = (p, key) => {
    const n = findNode(p, key);
    if (!n) {
      return '【' + p.title + '】里找不到「' + key + '」。可用的钥匙：\n' + nodeKeys(p);
    }
    const L = [];
    L.push('【' + p.title + '】' + (n.no ? n.no + ' ' : '') + n.title);
    L.push('');
    L.push('指令：');
    L.push(n.doctrine || '（这个节点没有写指令 —— 那是个缺陷，别自己猜，问用户）');
    if (n.note) {
      L.push('');
      /* 注也是规则的一部分 —— 里面同样不许出现别的片名（见 maskForeignNames） */
      L.push('注：' + maskForeignNames(n.note, p.root));
    }
    L.push('');
    L.push('读 ← ' + ((n.dependsOn || []).length ? depLabel(p, n.dependsOn) : '（没有声明上游）'));
    L.push('写 → ' + (n.md && n.md.length ? n.md.join(' / ') : n.files && n.files.length ? n.files.join(' / ') : '（没声明产物路径）'));
    /* 参考资料（2026-11-02）：把它读到的原稿列给 agent，并给出读法 */
    if (Array.isArray(n.refFiles) && n.refFiles.length) {
      L.push('参考文件：' + n.refFiles.map((f) => f.path + '（' + Math.max(1, Math.round((f.bytes || 0) / 1024)) + ' KB）').join(' / '));
      L.push('  ↑ 用户自己的原稿，只读；要看内容就 filmflow_read({path:"' + n.refFiles[0].path + '"})');
    }
    L.push('形态：' + ((n.shape && n.shape.kind) || 'text'));
    L.push('key：' + String(n.key || '') + '（提结构提案时用它；编号也行）');
    /*
     * ★ 媒体节点「填没填」（2026-11-09，用户：「agent 不用具备观测图片的能力，
     *   但至少要知道一个图片/音频/视频节点是否已被填充」）。
     *
     * 图片节点是**图集容器**：图在 `.film/media.json`（按节点 key 存），
     * 而那个目录 agent 读不到 —— 以前它只能看到「正文 无」，于是判断成"空节点"。
     * 这里按**条数 + 文件名**说清楚，绝对路径给出来（**你能用 read_image 看图**，要确认内容就直接看）。
     */
    if (String(n.template || '') === 'media-image') {
      const imgs = Array.isArray(n.mediaImages) ? n.mediaImages : [];
      /*
       * ★ 2026-12-10（用户：「Agent 读画布上图片的能力有问题」）：
       * **生成出来的图不在 mediaImages 里**（那里面只放参考图/上传的图），它只记在
       * media.latest。以前这个分支只念 mediaImages ⇒ 刚生成完、画布上明明有图，
       * 报告却说「节点里的图：空」，agent 于是当成空节点。
       * ⇒ 先把「画布上这张图」（latest）单独说清楚，再列参考图清单。
       */
      const latest = n.media && n.media.latest && n.media.latest.src ? String(n.media.latest.src) : '';
      const inList = latest && imgs.some((im) => String(im.src) === latest);
      if (latest && !inList) {
        const absL = join(p.root, ...latest.split('/'));
        L.push('画布上这张图：' + latest + '　' + (existsSync(absL) ? '（在盘上）' : '（⚠ 文件不在了）') + '　' + absL);
        L.push('  ↑ 节点里现在显示的就是这张（最近一次生成/上传）；要看画面内容就 read_image 这个绝对路径');
      }
      if (!imgs.length) {
        if (!latest) L.push('节点里的图：**空** —— 这个图片节点还没绑图（不是"没做完"，是"没有图"）');
        else L.push('参考图：无（只有上面那张生成的图）');
      } else {
        L.push('节点里的图：' + imgs.length + ' 张');
        for (const im of imgs.slice(0, 8)) {
          const rel = String(im.src || '');
          const abs = join(p.root, ...rel.split('/'));
          L.push('  · ' + rel + '　' + (existsSync(abs) ? '（在盘上）' : '（⚠ 文件不在了）') + '　' + abs);
        }
        if (imgs.length > 8) L.push('  …还有 ' + (imgs.length - 8) + ' 张（board 里能看到总数）');
        L.push('  ↑ 要确认"是不是想要的那张"，用 read_image 看上面那张的绝对路径');
      }
    } else if (n.media && n.media.latest && n.media.latest.src) {
      const absFile = join(p.root, ...String(n.media.latest.src).split('/'));
      /*
       * 音频节点（2026-11-15）：这里的文件是**音色参考 / 音频**，不该叫「成片」。
       * 用户上传音频后 agent 说「成片：还没有」，就是因为报告只认图片那套说法。
       */
      const isAudioNode = String(n.template || '') === 'media-audio'
        || String((n.media.latest && n.media.latest.type) || '') === 'audio';
      if (isAudioNode) {
        L.push('音频：' + absFile);
        L.push('  ↑ 已放好；视频生成时它作为音色参考（`@音频N`）随任务提交，Agent 不能改它');
      } else {
        L.push('成片：' + absFile);
      }
      if (/\.(png|jpe?g|webp|gif)$/i.test(absFile)) L.push('  ↑ 图片，可以用 read_image 看一眼');
    } else if (n.media) {
      L.push('成片：**还没有**（这个节点能生成/放' + String(n.media.type || 'image') + '，但里面是空的）');
    }
    L.push(
      '同步状态：' +
        (n.stale === 'stale'
          ? '⚠ 过期 —— 上游改过了'
          : n.stale === 'unknown'
            ? '未同步（还没跟依赖对齐过）'
            : n.stale === 'ok'
              ? '与依赖一致'
              : '不适用（没有依赖）'),
    );
    const kids = (p.stages || []).length ? [] : [];
    L.push('');
    /*
     * ★ 子节点要**两处都算**：`children` 是 project.json 里声明的，
     *   `content` 是文件解析出来的（list 形态一个条目一个节点就在这儿）。
     *   画布的 `branch()` 本来就两个都遍历 ✓，这里之前只算 children ✗
     *   ⇒ agent 在报告里看不到「周衍」「陈默」这些条目节点，以为没有。
     */
    const allKids = [...(n.children || []), ...(n.content || [])];
    L.push(
      '子节点：' +
        (allKids.length
          ? allKids.map((c) => (c.no ? c.no + ' ' : '') + c.title).join(' / ')
          : '（无）'),
    );
    void kids;
    L.push('');
    L.push('当前正文（原样 markdown）：');
    L.push(String(n.text || '（空）'));
    /* ★ 下一步（同上：返回值里教学，永远跟状态一致） */
    L.push('');
    L.push('==== 下一步 ====');
    if (n.stale === 'stale') L.push('  这个节点标着 ⚠过期 —— 先判断它的内容跟上游是否真的对不上。');
    L.push('  要改 → filmflow_propose({node:"' + (n.no || n.title) + '", text:<完整正文>, why:<一句话为什么>})');
    L.push('         提案**不会立刻生效**，等用户在图上的卡片里点「确认，写进画布」。');
    L.push('  核对过其实一致 → filmflow_sync({node:"' + (n.no || n.title) + '"}) 把 ⚠过期 清掉，正文不用动。');
    return L.join('\n');
  };

  try {
    if (!ctx.tools || typeof ctx.tools.register !== 'function') {
      trace('[工具] ctx.tools.register 不可用，跳过注册');
    } else {
      /*
       * 注册一个工具，并把注销函数收起来。
       * `register` 返回的是**精确的注销器** —— apply 退出时要还回去，
       * 否则插件卸载后会在工具表里留下幽灵工具（跟路由那边 ctx.effect 是一个道理）。
       */
      const toolDisposers = [];
      const reg = (def) => {
        toolDisposers.push(ctx.tools.register(def));
        /*
         * ★★ **把定义记下来** —— 每个项目的 agent 要拿到"绑死自己项目"的副本。
         *
         * 用户 2026-10-16 报的串台：那个 agent 调 `filmflow_board` **不带参数**
         * → 拿到【全部项目】的报告 → 赛博故事内容多 → 它就聊赛博故事 ✗
         * 而这个口子在"工具限制死"之后**仍然开着**（那四把工具本来就在它手里）。
         */
        AGENT_TOOLS.push(def);
      };

      reg({
        name: 'filmflow_board',
        description: [
          '看这部片的全片节点图：每个节点的任务、产物路径、**正文有没有内容**、**哪些节点过期**、**媒体节点里有没有图/成片**。',
          '',
          '**必须调**：每次任务的第一步（先看全貌再动手）；你准备改任何内容之前；用户问"做到哪了"时。',
          '**不必调**：本轮已经调过、且期间没人改过画布 —— 内容不会变。',
          '',
          '**返回**一张树状报告。先读开头的「怎么读这份报告」—— 那里解释 `状态 na` / `正文` / `图 N 张` / `⚠过期` 各是什么意思。',
          '',
          '⚠ 关于素材：**你看不到图的像素**（没有视觉），但报告里的 `图 N 张（文件名…）` / `成片 有`',
          '就是"这个图片/音频/视频节点填没填"的**权威答案** —— 别再说"我看不到、所以不知道你绑没绑"。',
          '要确认某张图是不是对的那张：用 `filmflow_node` 拿到绝对路径后 `read_image` 看；仍拿不准就问用户。',
        ].join('\n'),
        parameters: params({ project: pStr('已绑死到当前项目，传了也会被忽略') }),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          return { report: boardReport(pickProjects(args && args.project)) };
        },
      });

      reg({
        name: 'filmflow_node',
        description: [
          '读**一个节点**的完整说明：这一步做什么、从哪读、写到哪、按什么格式、有什么规矩、完成判据，以及它当前的正文。',
          '',
          '**必须调**：要动哪个节点之前 —— 它的任务/格式/规矩只在这份说明里，**别凭猜测写**。',
          '**不必调**：只是回答"做到哪了"（看 board 就够，省 token）。',
          '',
          '**返回**指令全文 + 当前正文。**写法必须照抄它的「格式」那一段** —— 图上的编辑器按它解析。',
          '图片节点还会给出 `节点里的图：N 张` 和每张的**绝对路径**（附"文件还在不在盘上"）——',
          '"有没有绑图、绑了几张、文件还在不在"这里全都有；要看画面内容就用 `read_image` 那个绝对路径。',
        ].join('\n'),
        parameters: params(
          {
            project: pStr('已绑死到当前项目，传了也会被忽略'),
            node: pStr('节点编号，例如 "1.3" 或 "3"'),
          },
          ['node'],
        ),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const ps = pickProjects(args && args.project);
          if (!ps.length) return { report: '没找到项目。' };
          return { report: nodeReport(ps[0], String((args && args.node) || '')) };
        },
      });

      /*
       * ★ 唯一的写入入口：**提案**，不是落盘。
       *   用户 2026-10-15：「你的改动有些时候可能是不太合理或者是不太清晰的，
       *   所以你要先对我进行询问，我确认之后，他再写进画布。」
       */
      reg({
        name: 'filmflow_propose',
        description: [
          '提交一处修改建议，等用户在图上的卡片里点「确认」才生效。',
          '',
          '**表格节点不要用我**（分镜脚本、人物表这类 `shape.kind = table` 的）：',
          '这类改动是批量的，直接用 `filmflow_apply` 写进去（表头/镜号会自动校验，写前有备份）。',
          '本工具留给**正文类节点**：剧本、认知层、提示词、以及要改结构（增删挪节点）的时候。',
          '',
          '**调它之前**：先用 board 看全貌、用 node 读那个节点的指令，并且已经想清楚"改哪几句、为什么"。',
          '**不该调**：还在判断中（先读 node）；或者核对后发现内容其实不用改（那就直接 filmflow_sync）。',
          '',
          '**写法**：',
          '· `text` 给**完整正文**（不是 diff、不是"建议加一句"），格式照该节点「格式」那段',
          '· `why` 一句话说清"为什么这么改" —— 用户不看你的思考过程，只看这一句',
          '· 拿不准就把"拿不准"写进 `why`，别猜着改',
          '',
          '**返回**提案 id。**它还没生效** —— 等用户在图上的卡片里点「确认，写进画布」。',
        ].join('\n'),
        parameters: params(
          {
            project: pStr('已绑死到当前项目，传了也会被忽略'),
            node: pStr('节点编号 / key / 源文件路径，例如 "1.4" 或 "k1-4" 或 "设定/认知层.md"'),
            text: pStr('你建议改成的正文（markdown，按该节点指令里的格式写）。改结构时可不填'),
            why: pStr('为什么这么改 —— 用户要看的就这一句，说人话，别复述指令'),
            struct: pObj(
              '要**改结构**时填它（用户 2026-10-21：agent 也可以提议增删节点）。'
              + ' 形如 {"op":"delete","key":"k5"}（**批量删除用 {"op":"delete","keys":["k5","k6",…]}**，一张卡删多个，别一个节点一张卡） / {"op":"add","at":"k1","template":"facts"}'
              + ' / {"op":"move","key":"k1-3","dir":"up"} / {"op":"rename","key":"k1-3","title":"事实列"}。'
              + ' **删父节点会连它的子节点一起删**（比如场景下面挂的参考图），子节点不会挡着；只有子树之外还有节点依赖它时才需要 force。'
              + ' add 也可以自建：title（节点名）、doctrine（五段指令）、'
              + ' shape（{"kind":"list|table|matrix|text",…}；list/matrix 要 fields，table 要 columns）、'
              + ' md（产物路径，如 "设定/人物关系.md"；不填就落在 工艺/<标题>.md，'
              + ' doctrine 的【写】必须和它一致）、dependsOn（数组，只写真正读的节点 key）。'
              + ' 新建前先调 filmflow_templates 看有没有现成的，别重复造。'
              + ' **父子组合有硬约束**：生成节点只能挂同类型提示词或顶层且依赖它；'
              + '模型节点只能挂同类型提示词/分镜/顶层；模型与生成节点是叶子。'
              + ' 非法组合会在提案时被拒（报错会写"只能放在…"），先看清再提。'
              + ' **可以和 text 一起给**：新建节点时 text 就是它的正文，用户一次确认 = 建节点 + 写正文，别让人点两次。用户确认后由宿主执行。',
            ),
          },
          ['why'],
        ),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const ps = pickProjects(args && args.project);
          if (!ps.length) throw new Error('没找到项目');
          const p = ps[0];

          /*
           * ★ 结构提案（2026-10-21 用户报"agent 只能拒绝，不能删节点"）。
           *
           * 用户的设计从来是「agent 出提案 → 人确认 → 宿主执行」。改内容走这条路，
           * 改**结构**也该走同一条路：agent 能说"我建议删掉 ⑤"，但不能自己删。
           * 宿主在这里只**记**提案，真正动手在 /filmflow/approve 里。
           */
          /*
           * ★ 入参是**冻结对象**：框架把 tool 参数 Object.freeze 了，
           *   往 struct.key 上赋值会抛 `Cannot assign to read only property 'key'`
           *   （2026-11-03 实测：agent 每次 delete 提案都报这个，41 个「镜XX」节点删不掉）。
           *   ⇒ 归一化一律在**副本**上做，原入参只读。
           */
          const rawStruct = args && args.struct;
          const struct = rawStruct && typeof rawStruct === 'object' ? { ...rawStruct } : rawStruct;
          if (struct && typeof struct === 'object') {
            const op = String(struct.op || '');
            const allowed = ['add', 'delete', 'move', 'rename', 'expand'];
            if (!allowed.includes(op)) throw new Error('struct.op 只认：' + allowed.join(' / '));
            /* 结构合法性：在提案时就挡住（R47）。改内容不经过这里。 */
            if (op === 'add') validateAddProposal(p.root, struct);
            /*
             * 2026-11-03：把 key/编号/标题统一解析成**真 key** 再存提案。
             * 解析不到就当场报错，并把它能用的写法列出来 —— 别等用户点确认才「作废」。
             */
            if (op !== 'add') {
              const { decl } = readDecl(join(p.root, DECL));
              const want = Array.isArray(struct.keys) ? struct.keys.map(String) : [String(struct.key || '')];
              const got = [];
              const bad = [];
              for (const one of want) {
                const loc = locateNodeLoose(decl.stages || [], one);
                if (loc) { const k = String(loc.node.key || ''); if (k && !got.includes(k)) got.push(k); }
                else bad.push(one);
              }
              if (bad.length) {
                const names = [];
                const walkN = (list) => { for (const n of list || []) { names.push((n.no ? n.no + ' ' : '') + String(n.title || '') + '（key ' + String(n.key) + '）'); walkN(n.children); } };
                walkN(decl.stages || []);
                throw new Error('找不到节点：' + bad.join('、') + '。现成的节点：\n' + names.slice(0, 40).join('\n'));
              }
              struct.key = got[0] || '';
              if (got.length > 1) struct.keys = got;
            }
            const label = (() => {
              if (op === 'add') return '在「' + String(struct.at || '') + '」下新建' + (struct.template ? '（模板 ' + struct.template + '）' : '');
              if (op === 'delete' && Array.isArray(struct.keys) && struct.keys.length > 1) return '删除 ' + struct.keys.length + ' 个节点（' + struct.keys.slice(0, 3).join('、') + (struct.keys.length > 3 ? '…' : '') + '）';
              if (op === 'delete') return '删除节点「' + String(struct.key || '') + '」';
              if (op === 'move') return '把「' + String(struct.key || '') + '」' + (struct.dir === 'up' ? '上移' : '下移');
              if (op === 'rename') return '把「' + String(struct.key || '') + '」改名为「' + String(struct.title || '') + '」';
              return '按文件展开「' + String(struct.key || '') + '」';
            })();
            const list = readProposals(p.root);
            const id = 'p' + Date.now().toString(36);
            list.push({
              id,
              at: new Date().toISOString(),
              project: p.title,
              node: String(struct.key || struct.at || ''),
              nodeTitle: label,
              src: '',
              group: '',
              why: String(args.why || ''),
              kind: 'struct',
              struct: { ...struct, op },
              before: '',
              /* 结构提案也可以带正文（2026-11-09）：确认时先建节点、再按同一套护栏写正文 */
              after: String(args.text ?? ''),
              status: 'pending',
            });
            writeProposals(p.root, list);
            trace('[结构提案] ' + id + ' ' + label);
            return {
              report:
                '结构提案已提交（id ' + id + '）：' + label + '\n'
                + '理由：' + String(args.why || '（没写）') + '\n'
                + '**还没生效** —— 等用户在画布上点「确认」。\n'
                + '在用户确认之前不要重复提交同一条，也不要试图绕过它。',
            };
          }

          const n = findNode(p, args && args.node);
          if (!n) throw new Error('找不到「' + (args && args.node) + '」这个节点。可用的钥匙：\n' + nodeKeys(p));
          /*
           * ★ 参考资料节点只读（2026-11-03 用户）。
           * 它没有 src（文件是用户在画布上选的），所以本来就落不了盘；这里把话说清楚，
           * 免得 agent 反复试 propose 再反复失败。
           */
          if (Array.isArray(n.refFiles) && n.refFiles.length) {
            throw new Error('「' + (n.no || n.title) + '」是**参考资料** —— 用户的原稿，只读。'
              + ' 参考资料只有一份原稿，别改它；要基于它产出内容，就 propose 改**下游节点**（人物/场景/剧本/分镜…）。');
          }
          if (!n.src) throw new Error('节点「' + (n.no || n.title) + '」没有声明源文件，没法提案');

          const { decl } = readDecl(join(p.root, DECL));
          const abs = join(p.root, ...String(n.src).split('/'));
          if (!isWritable(p.root, decl, abs)) {
            throw new Error('拒绝：' + n.src + ' 没在 project.json 的 md / files 里声明过');
          }

          const list = readProposals(p.root);
          const id = 'p' + Date.now().toString(36);
          list.push({
            id,
            at: new Date().toISOString(),
            project: p.title,
            node: String(n.no || ''),
            nodeTitle: String(n.title || ''),
            src: String(n.src),
            group: String(n.group || ''),
            why: String(args.why || ''),
            before: previewOf(p.root, n),
            after: String(args.text ?? ''),
            status: 'pending',
          });
          writeProposals(p.root, list);
          return {
            report:
              '提案已提交（id ' +
              id +
              '），**现在等用户在图上确认**。\n' +
              '目标：' +
              (n.no ? n.no + ' ' : '') +
              n.title +
              '　→ ' +
              n.src +
              '\n' +
              '你写的理由：' +
              String(args.why || '（没写）') +
              '\n' +
              '在用户点确认之前，**不要重复提交同一条提案**，也不要试图绕过它去写文件。' +
              '你可以继续用 filmflow_node / filmflow_board 读，或者告诉用户你在等什么。',
          };
        },
      });

      /*
       * ⛔ 这里原来还注册过一个 `filmflow_write`（直接落盘的施工口）。
       *    2026-10-15 按用户要求闸死，2026-10-20 干脆**整个删掉**：
       *
       *      · 它已经不接受任何写入，调用只会抛错
       *      · 但 agent 在工具清单里看得见它，于是每轮都要花一句话解释"这个停用了"
       *        （实测：第一次自检它就主动补了一句「filmflow_write 已停用，不把它算作可用工具」）
       *      · 而 CONSTITUTION.md 写的是"四把工具"，多一把死的就自相矛盾
       *
       *    ⇒ 少一把没用的工具，比多一句解释便宜。
       *    路由 `/filmflow/edit` **保留**：画布上的卡片保存走它，不经过 agent。
       */

      reg({
        name: 'filmflow_sync',
        description: [
          '把节点跟它依赖的上游对齐 —— 记录当前指纹、清掉「⚠ 过期」标记。',
          '',
          '**什么时候调**：你已经**逐一核对过**这个节点的内容和它的上游一致（哪怕一个字没改）。',
          '**什么时候不要调**：还没核对、或者你打算改但还没改 —— 那会**把真的不一致盖掉**，以后再也看不出来。',
          '',
          '**⚠ 它不改内容**，只改"已对齐"这个标记。改内容只能用 filmflow_propose。',
          '',
          '**返回**哪些节点被对齐了。对齐之后**再调一次 board** 确认没有 ⚠ 过期 了。',
        ].join('\n'),
        parameters: params({
          project: pStr('已绑死到当前项目，传了也会被忽略'),
          node: pStr('只对齐这一个节点编号；省略=整部片'),
        }),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const ps = pickProjects(args && args.project);
          if (!ps.length) throw new Error('没找到项目');
          const r = syncNodes(ps[0].root, args && args.node);
          return {
            report:
              '已对齐：' +
              (r.synced.length ? r.synced.join(' / ') : '（没有需要对齐的节点）') +
              '\n时间：' +
              r.at +
              /* ★ 下一步（返回值里教学，永远跟状态一致） */
              '\n\n==== 下一步 ====' +
              '\n  调一次 filmflow_board 确认没有 ⚠过期 了。' +
              '\n  如果还有，说明那条链路你还没处理完 —— 回到 filmflow_node 读它。' +
              '\n  如果全干净了，把这次做完的事**用一句人话**告诉用户（改了什么、为什么），别只报"已对齐"。',
          };
        },
      });

      /*
       * ★ 第五把工具：filmflow_search —— 给 agent 的"检索清单"。
       *
       * 用户 2026-10-21 决定**不给正文加词条标注**（"2026 年了 agent 处理文本够可靠"）。
       * 那就必须换一种方式防漏改：把「这串字出现在哪些节点、哪一行」机械地列出来。
       *
       * 它**不改任何东西**，只供料 —— 与"agent 驱动同步"完全一致：
       * agent 判断要不要改，宿主保证它不漏看。
       */
      /*
       * 第六把工具：**下游直写**。
       *
       * 用户 2026-10-21 定了"上游改→下游可直接改，下游改→上游必须先问"，
       * 但之前只给了 propose ⇒ 两个方向都被迫走提案，那条授权等于没有。
       * 这个工具就是那条授权的入口，判据由宿主算（节点必须真的因上游改动而过期），
       * agent 自己声明的方向不算数。
       */
      reg({
        name: 'filmflow_apply',
        description: [
          '把内容**直接写进节点**（不需要提案、不需要用户点确认）。',
          '',
          '**两类节点，两套规矩**：',
          '',
          '① **表格节点**（分镜脚本这类，`shape.kind = table`）：**随时可写，不用等过期、不用提案**。',
          '   用户 2026-11-04：「分镜脚本添加很多东西是批量的，每一处都要用户手动确认的话根本点不完」。',
          '   所以整份表格一次给全，别一行一次调用。落盘前宿主会校验：',
          '   表头必须与节点声明的列**一字不差、顺序不变**；至少一条数据行；镜号每行唯一。',
          '   不合格一个字节都不写，报错里会给出「应该长什么样」。',
          '   空表格不是清空手段 —— 要清空让用户在画布上删行。',
          '',
          '   ★ **只想改一列时传 `columns`**（2026-11-26）：例如 `columns:["画面内容"]` ⇒ 只有这一列采用你给的值，',
          '   其余列按镜号从旧文件搬回来；不能加行、不能删行、不能改表头。做「画面加浓」这种活必须用它 ——',
          '   实测整份重写会把台词列清空。',
          '',
          '② **正文类节点**（剧本 / 认知层 / 提示词……）：**只在它标着 `⚠ 过期` 且原因是「上游改过」时**才能写，',
          '   也就是「上游改、下游跟着改」这个方向（用户已授权）。改完自动对齐，不用再 sync。',
          '   不是这种情况 ⇒ 宿主拒绝，让你去 `filmflow_propose` 提案（那是「下游改、上游跟着改」的方向，必须先问用户）。别试图绕过。',
          '',
          '**写法**：`text` 给**完整正文**（不是 diff），格式照该节点 `filmflow_node` 里的「格式」那段。',
        ].join('\n'),
        parameters: params(
          {
            project: pStr('已绑死到当前项目，传了也会被忽略'),
            node: pStr('节点编号 / key / 源文件路径，例如 "1.4" 或 "k1-4"'),
            text: pStr('完整正文（markdown，按该节点指令里的格式写）'),
            why: pStr('一句话说清依据：上游哪一处改了、所以这里跟着改什么'),
            columns: pArr('可选：只改这几列（表头名或 key），其余列按旧值保留。例：["画面内容"]'),
          },
          ['node', 'text', 'why'],
        ),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const ps = pickProjects(args && args.project);
          if (!ps.length) throw new Error('没找到项目');
          const p = ps[0];
          const r = applyDownstream(p.root, args || {});
          const L = [];
          L.push('已直接写入「' + r.node + '」　→ ' + r.src);
          if (r.merge) L.push('　' + r.merge + '（没列进去的列按旧值保留，不会丢）');
          if (r.table) {
            L.push('表格：' + (r.table.before || 0) + ' 行 → ' + r.table.rows + ' 行（表头、镜号已校验；改动前已备份）');
            if (r.table.note) L.push('注意：' + r.table.note);
            /* 2026-11-09：改完表格要立刻告诉它"哪些镜还没分组"（宿主在 applyDownstream 里算好了） */
            if (r.ungrouped && r.ungrouped.length) {
              L.push('⚠ 有 ' + r.ungrouped.length + ' 个镜号还没分组：' + r.ungrouped.slice(0, 20).join('、') + (r.ungrouped.length > 20 ? ' …' : '')
                + ' —— 生成前先调 filmflow_units 重新分组（同时交 elements，把新人物/新场景列出来）。');
            }
          }
          L.push('依据：' + String(args.why || '（没写）'));
          /*
           * 画面体检（2026-11-25）：分镜表写完顺带报一遍**能用 if 判定**的毛病。
           * 只报不拦 —— 先让 agent 看到真实命中率，再由用户决定哪条升成拒写。
           * 查的是「空、越界、连排、缺件、装不下」，不查好不好看（那要靠 doctrine）。
           */
          if (r.lint) {
            L.push('');
            L.push('▸ ' + lintLine(r.lint));
            for (const e of (r.lint.errors || []).slice(0, 3)) L.push('  ✗ ' + e);
            for (const w of (r.lint.warnings || []).slice(0, 4)) L.push('  · ' + w);
            if ((r.lint.warnings || []).length > 4) L.push('  · …还有 ' + (r.lint.warnings.length - 4) + ' 条');
            L.push('  （体检只报不改。要改就改表格列本身；改完可以再交一次看数字）');
          }
          /* 风格 / 内容分家：内容里出现画风词只提醒（不拦），提醒它把这些词挪回画风列 */
          if (Array.isArray(r.styleNotes) && r.styleNotes.length) {
            L.push('');
            L.push('⚠ 风格提醒（' + r.styleNotes.length + ' 条，只提醒不改数据）：');
            for (const x of r.styleNotes.slice(0, 8)) L.push('  · ' + x);
            if (r.styleNotes.length > 8) L.push('  …还有 ' + (r.styleNotes.length - 8) + ' 条');
          }
          L.push(r.table
            ? '这是批量写表格，不需要提案；回话里一句话说清改了哪几处就行。'
            : '这是"上游改→下游"的授权方向，不需要提案；记得在回话里说一句改了哪几处。');
          return { report: L.join('\n') };
        },
      });
      /*
       * 第七把工具：**填提示词**（不生成）。
       *
       * 用户 2026-10-22：「程序有填入提示词的权限，没请求生成的权限，
       * 确认生成由用户手动点击生成节点上的按钮完成。」
       * ⇒ 这个工具只能改媒体节点的提示词/模型/参数；**没有任何参数能让它发起生成**。
       */
      /*
       * 第八把工具：**划分生成单元**（只分组，不生成、不改分镜）。
       *
       * 用户 2026-11-03 指出的硬矛盾：分镜里大量 1 秒以内的镜头，
       * 而 Seedance 最短 4 秒 ⇒ 生成任务和分镜行**不是 1:1**；
       * 为了让连续动作不抖，还经常要几镜一次生成再剪开。
       * ⇒ 分镜是**剪辑单位**，生成单元是**素材单位**，两层。
       */
      reg({
        name: 'filmflow_units',
        description: [
          '划分「生成单元」：一次生成任务覆盖哪几个镜头。**只决定分组**，不改分镜内容、不发起生成。',
          '',
          '**分镜定稿之后才有这一步**：它只决定"哪几镜共用一次生成"，不改分镜内容。',
          '',
          '为什么不传 units 时先调一次：它会返回**分镜每一行的镜号+时长**、当前分组、以及模型的最短/最长时长。',
          '',
          '**一条硬规矩：短于 4 秒的镜头必须和相邻镜并成一个单元**，不许单独生成（单镜生成 = 拿 4 秒换 1 秒，纯亏）。并组只决定"这一镜跟谁共用一次生成"，**不改它的景别、机位和画面**。',
          '**≥4 秒的镜各自成组，不要并**：并了只会让一次失败重做更多、也更容易漂（单元里出现两个以上 ≥4 秒的镜会被校验拒绝）。',
          '',
          '**表格改过（增行/删行/改镜号/改台词）就要重交一次 units**：units 必须覆盖全表，没分组的镜头生成不了（2026-11-09 用户定的硬规矩）。',
          '**画风**：不用点名，也**不在分镜表里**（表里没有画风列，2026-12-02 取消）—— 提示词的【画风】段来自「画风节点 → 口径」节点的正文，画风参考图由程序自动带上；要让某套画风只管某几个镜，就在 elements 里给那条画风写 `shots`。',

          '**参考素材（elements）**：图只能由用户在画布上绑 —— 你不知道“哪个元素对应哪张图”，那是用户绑的。但**图本身你看得到**：任何 .png/.jpg/.webp/.gif 都直接用 read_image 打开看（filmflow_node 报告的「成片：」就是绝对路径；参考素材给相对路径时拼在这部片的绝对目录后面）。**不许再说“我看不到图里的像素”** —— 看不到就先用 read_image 看。你要做的是把“这一镜需要哪些元素的参考图”列出来：',
          '`elements:[{name:"角色名",kind:"person",aliases:["别名"],shots:["1","2"]},{name:"场景名",kind:"scene",aliases:["别名"],shots:["1","2"]}]`。',
          '**收录判据**：凡是要在**两个以上生成单元**里保持同一外观的人/场景/道具都要列 —— 一次生成（一个单元）内部本来就一致，同一单元里的东西不必给参考图。',
          '**只收画面上的东西**：人、场景、道具、画风。`环境音 / 音效 / 配乐 / 旁白 / 画外音 / 字幕 / 录音 / 台词` 是**声音或文字轨**，',
          '没有脸也没有形状 —— 写进 elements 会被程序丢掉（它们不需要参考图）。要表达谁在说话，写 `角色：台词`；音效写在台词列里的「音效：…」即可，但那不是角色。',
          '**道具与人物 / 场景同级**：只要它跨 **2 个以上生成单元**、外观要保持一致，就必须列进 elements（用户 2026-11-09 明确要求），',
          '程序会给它建好 容器 → 主体 → 图片节点，用户只负责填图。只在一个单元里出现的道具可以不列（文字写清就够）。',
          '**拆分判据**：同一实体外观换了一套才是新元素（`角色名·年轻版`、`换上病号服`）；只是剧情/状态变化（坐下、喝茶、笑）不要拆。',
          '命中范围写 `shots`（镜号），别写单元号 —— 重划分组时镜号是稳的。',
          '',
          '**音色（参考音频）不由你点名**（2026-11-15）：用户把现成音频放进画布上的「音频节点」（挂在角色下面），',
          '程序自动把它编成 `@音频N` 写进单元提示词，并在生成时作为 `reference_audio` 发出去。',
          '所以：① 台词照旧写 `角色：台词`；② **不要自己编音色描述代替参考音频**（"沙哑男声"只是兜底）；',
          '③ 你**不能**给节点放音频、也不能改音色绑定；某个角色没有音色参考时直说"它还没有音色"，别硬编。',

          '**`@图片N` 的编号你不用写**：程序按 **人物 → 道具 → 场景 → 画风 → 用户素材** 分组编号，组内按本单元首次出场顺序',
          '（即 sd25-pe 的「按类型分组」）。你只写主体名（「角色名」「场景名」），编号由程序在合成前现算 —— 自己写编号必错，且换图后就失效。',
          '**`@音频N`（音色参考）同理也由程序编**（2026-11-15）：用户给角色挂的音频节点会变成 `@音频N`，',
          '你不用写、也写不出正确编号；台词只写 `角色：台词`。要在提示词里点名音色时写「参考@音频N中的音色」也没意义 —— 程序已经写好了。',

          '**一次生成可以装多个镜头**：一次生成覆盖 2–3 个分镜时，程序把它们按**整数秒时间轴**串成一段连续动作（`0-3s：…` / `3-6s：…`），模型按时间轴连续出画面。并组**不是**把短镜变成邻镜的一个节拍 —— 每一镜的景别、机位、画面内容照分镜原样写：',
          '`0-3s：特写，固定机位，闹钟在走，秒针在响` `3-6s：中景，固定机位，林睁开眼，从床上坐起来` ……（秒数按各镜 `时长（秒）` 累加，你不写、也写不进提示词）。',
          '',
          '**时长**：单元时长 = max(4, ceil(各镜时长合计 + 0.3~0.5))，整秒；2.5 是 4–30s，2.0 是 4–15s。',
          '组内合计超过 10 秒只提醒（越长越漂）；超模型上限必须拆，拆点放在动作完成或视线转移之后。',
          '',
          '**一镜一个生成单元**（2026-11-10 用户定）：并组的**唯一理由**是模型生成不出 < 4 秒的视频。',
          '所以：**≥4 秒的镜各自成组，不要并**（并了只会让一次失败重做更多、也更容易漂）；**<4 秒的镜必须并进相邻镜**。',
          '⇒ `filmflow_units({auto:true})` 直接按这条规则分组（≥4 秒各自成组、短镜并入相邻）。单元里出现两个以上 ≥4 秒的镜会被校验**拒绝**。',
          '',
          '**必须能过校验（不合格一个字节都不写）**：每镜恰好出现一次、顺序与分镜一致、时长在区间内且 ≥ 合计、每单元都写 why、短镜不许单独成组。',
          '',
          '**不许**：改分镜内容；把一句台词切在两个单元之间（口型和气口会断）；静默丢镜。',
          '',
          '**什么时候重划**：分镜增删或改了时长/场景之后，只重算受影响的相邻组，不要整体重排；用户手动调过的组不要动。',
          '',
          '**提示词不用你写（2026-11-15 起完全程序化）**：每个单元点 ▶ 发出去的那份，由程序按分镜表的列逐段拼 ——',
          '`【生成目标】`（场景 / 主体 / 首尾事件）→ `【画风】`（画风节点的口径）→ `【参考素材职责】`（@图片N、@音频N 都由程序编号）→ `【主体与关系】` → `【事件脚本】`（**整数秒时间轴**，秒数按各镜时长累加）→ `【保持一致】`（同场景 / 同脸同衣 / 备注列的硬要求）。',
          '所以要改提示词，就改**分镜表那几列**：画面内容 / 台词 / 备注 / 画风。传到 prompts 里的稿**不落盘、也不发出去**（只拿来回你一句哪里不合格）。',
          '`【事件脚本】` 里**永远不出现「镜头N：」**（那是 2.0 的写法）：2.5 只认 `0-3s：景别，机位，动作`。你手写「镜头1：…」会被判不合格并按表格重算。',
          '台词写进表格的台词列就行（程序会包成 `{}`）；音效 `<>`、音乐 `()`、字幕 `【】` 这些记号在表格里照写，程序原样带过去。',
          '**不要自动加**画质包 / 稳定包 / 水印 / 不要字幕这类通用负向约束 —— 用户没要求就不写；',
          '确实需要的约束（不要BGM / 保留雨声 / 不要字幕 / 人物面部稳定）写进**备注列**，程序会并进【保持一致】。',

          /** 让 agent 也能改生成参数（模型/清晰度/比例） */
          '',
          '**你也能改生成参数**：params:{u01:{model,resolution,ratio}}（键可以是单元号，也可以是镜号）。',
          '模型：doubao-seedance-2-5-260628 / -2-0-260128 / -2-0-fast-260128 / -2-0-mini-260615；清晰度 480p/720p/1080p（2.0 还支持 4k）；比例 21:9/16:9/4:3/1:1/3:4/9:16。',
          '改就给理由（例：这一组是竖屏手机画面，改 9:16）；拿不准别动。',
        ].join('\n'),
        parameters: params(
          {
            project: pStr('已绑死到当前项目，传了也会被忽略'),
            units: pArr('分组结果：[{id,covers:["12","13"],durationSec:6,why:"同机位连续动作；镜12抬手，镜13放下"}]；**不传就只读**当前分组与规则'),
            auto: pBool('可选：true = 按规则自动分组（一镜一个单元；<4 秒的镜并入相邻镜）。传了 auto 就不用再给 units'),
            prompts: pObj('**别写**（2026-11-15 起）：提示词的结构与文字由程序按分镜表逐列生成（生成目标 / 画风 / 参考素材职责 / 主体与关系 / 整数秒时间轴 / 保持一致）。要改内容就改分镜表那几列（画面内容 / 台词 / 备注 / 画风），程序会重算；写进这里的内容下次重算时会被结构覆盖。'),
            params: pObj('可选：{单元号或镜号: {model, resolution, ratio}}。改这一组的生成参数，值只能从枚举里选'),
            elements: pArr('可选：参考素材的元素候选 [{name, kind, base?, aliases?, shots:[镜号]}]。只提“这里需要一个参考图”，不要提图片文件'),
            model: pStr('可选：按哪个视频模型算时长区间（默认取上次存的那个，否则 Seedance 2.5）'),
          },
          [],
        ),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const ps = pickProjects(args && args.project);
          if (!ps.length) throw new Error('没找到项目');
          const p = ps[0];
          const d0 = readDecl(join(p.root, DECL)).decl;
          const cur = readUnits(p.root);
          const model = String((args && args.model) || cur.model || DEFAULT_VIDEO_MODEL);
          const span = VIDEO_SPAN[model] || VIDEO_SPAN[DEFAULT_VIDEO_MODEL];
          /*
           * ★ `auto:true` —— 按**写死的规则**分组（2026-11-10 用户：
           *   「"什么情况下多少镜头共用一个生成单元"不应该是写死的吗？」）。
           *   规则在 autoGroupUnits() 里：≤2 镜 / ≤12 秒 / ≥10 秒长镜单独 /
           *   <4 秒必并 / 换场景·换机位·换说话人必切。
           *   给了 units 就用手工那份（用户可以要求例外），两样都没给才只读。
           */
          if ((!args || !Array.isArray(args.units) || !args.units.length) && args && args.auto === true) {
            const autoRows = storyboardRows(p.root, d0);
            const autoUnits = autoGroupUnits(autoRows, model);
            args = { ...args, units: autoUnits };
            trace('[生成单元] auto=true 按规则分了 ' + autoUnits.length + ' 个单元（' + autoRows.length + ' 行）');
          }

          /*
           * 生成参数（模型/清晰度/比例）：agent 也能改，而且**可以单独改**（不重交分组）。
           * 值只认枚举 —— 传错就报错说清，别静默写进去让人后面排错。
           * @returns {string[]} 逐条说明（改了什么 / 为什么没改）
           */
          const applyParams = (unitsList, wants) => {
            const notes = [];
            if (!wants || typeof wants !== 'object' || Array.isArray(wants)) return notes;
            if (!Array.isArray(unitsList) || !unitsList.length) {
              notes.push('当前还没有分组 —— 先交 units 把单元划出来，再改参数');
              return notes;
            }
            try {
              const gen1 = readGen(p.root);
              gen1.unitRows = gen1.unitRows || {};
              const byId = new Map(unitsList.map((u) => [String(u.id), u]));
              const byNo = new Map();
              for (const u of unitsList) for (const no of u.covers || []) byNo.set(String(no), u);
              const modelLabel = (id) => String((VIDEO_MODELS[id] || {}).label || id);
              const ALL_MODELS = Object.keys(VIDEO_MODELS || {});
              /* 键容错：u01 / 组u01 / 30 / 镜30 都认 */
              const bare = (s) => String(s || '').trim().replace(/^[镜组]\s*/, '');
              for (const keyRaw of Object.keys(wants)) {
                const key = String(keyRaw).trim();
                const u = byId.get(key) || byNo.get(key) || byNo.get(bare(key)) || byId.get(bare(key));
                if (!u) { notes.push('没有这个单元/镜号：' + key); continue; }
                const want = wants[keyRaw] || {};
                const clean = {};
                const model = String(want.model || '').trim();
                if (model) {
                  const hit = ALL_MODELS.find((id) => id === model)
                    || ALL_MODELS.find((id) => modelLabel(id).toLowerCase() === model.toLowerCase())
                    || ALL_MODELS.find((id) => id.includes(model));
                  if (!hit) { notes.push(key + '：模型不认识（可选 ' + ALL_MODELS.map(modelLabel).join(' / ') + '）'); continue; }
                  clean.model = hit;
                }
                const cur = (gen1.unitRows[u.id] || {}).params || {};
                const m = VIDEO_MODELS[clean.model || cur.model || DEFAULT_VIDEO_MODEL] || {};
                const res = String(want.resolution || '').trim();
                if (res) {
                  if (!(m.resolutions || []).includes(res)) { notes.push(key + '：清晰度 ' + res + ' 不在 ' + modelLabel(clean.model || cur.model || DEFAULT_VIDEO_MODEL) + ' 的选项里（' + (m.resolutions || []).join('/') + '）'); continue; }
                  clean.resolution = res;
                }
                const ratio = String(want.ratio || '').trim();
                if (ratio) {
                  if (!(m.ratios || []).includes(ratio)) { notes.push(key + '：比例 ' + ratio + ' 不在选项里（' + (m.ratios || []).join('/') + '）'); continue; }
                  clean.ratio = ratio;
                }
                if (!Object.keys(clean).length) { notes.push(key + '：没给 model/resolution/ratio 里的任何一个'); continue; }
                const cur0 = gen1.unitRows[u.id] || {};
                const merged = { ...(cur0.params || {}), ...clean };
                /* 换模型之后，原来选过的清晰度可能在新模型上没有 → 回到 720p（不然生成时接口会拒） */
                const mm = VIDEO_MODELS[merged.model || DEFAULT_VIDEO_MODEL] || {};
                if (merged.resolution && !(mm.resolutions || []).includes(merged.resolution)) {
                  notes.push(u.id + '：' + modelLabel(merged.model || DEFAULT_VIDEO_MODEL) + ' 没有 ' + merged.resolution + '，清晰度回到 720p');
                  merged.resolution = '720p';
                }
                gen1.unitRows[u.id] = { ...cur0, id: u.id, covers: (u.covers || []).map(String), params: merged, paramsSource: 'agent', updatedAt: new Date().toISOString() };
                notes.push(u.id + '：改 ' + Object.entries(clean).map(([k2, v2]) => k2 + '=' + v2).join(' ') + ' ⇒ ' + (merged.resolution || '默认') + '·' + modelLabel(merged.model || DEFAULT_VIDEO_MODEL) + '·' + (merged.ratio || '默认'));
              }
              writeGen(p.root, gen1);
              if (notes.length) trace('[生成单元] 参数：' + notes.join('；').slice(0, 300));
            } catch (e) {
              trace('[生成单元] 写参数失败：' + String((e && e.message) || e));
              notes.push('写参数时出错：' + String((e && e.message) || e));
            }
            return notes;
          };
          if (!args || !Array.isArray(args.units) || !args.units.length) {
            const rows = storyboardRows(p.root, d0);
            const L = [];
            L.push('项目：' + p.title + '（' + p.root + '）');
            L.push('分镜行 ' + rows.length + ' 个；模型 ' + model + '，单元时长 ' + span.min + '–' + span.max + ' 秒，组内舒适上限 ' + UNIT_COMFORTABLE + ' 秒。');
            L.push('');
            L.push('各行（镜号｜时长秒｜画面内容前 24 字｜台词前 16 字）：');
            for (const r of rows.slice(0, 200)) {
              L.push('  ' + r.no + '｜' + (r.dur || '?') + '｜' + r.pic.slice(0, 24) + '｜' + r.line.slice(0, 16));
            }
            if (rows.length > 200) L.push('  …（还有 ' + (rows.length - 200) + ' 行，用 filmflow_node 读全文）');
            L.push('');
            if (cur.units.length) {
              const v = validateUnits(p.root, d0, cur.units, model);
              const genRead = readGen(p.root);
              const hasPrompt = (u) => !!String(((genRead.unitRows || {})[u.id] || {}).prompt || '').trim();
              const withP = cur.units.filter(hasPrompt).length;
              L.push('当前分组 ' + cur.units.length + ' 个单元（' + (cur.at || '') + '）：' + (v.ok ? '仍然通过校验' : '已过期：' + v.errors.slice(0, 3).join('；'))
                + '；提示词 ' + withP + '/' + cur.units.length + ' 有');
              /* 每组后面挂上它的生成参数 —— 要改就得先看得见 */
              for (const u of cur.units) {
                const pr = (genRead.unitRows[u.id] || {}).params || {};
                const pstr = (pr.resolution || '默认') + '·' + String((VIDEO_MODELS[pr.model] || {}).label || 'Seedance 2.5') + '·' + (pr.ratio || '默认');
                L.push('  · ' + u.id + ' ' + u.durationSec + 's ← 镜 ' + (u.covers || []).join(',') + '｜' + pstr
                  + '｜' + (hasPrompt(u) ? '提示词 有' : '提示词 空') + '｜' + String(u.why || '').slice(0, 40));
                /*
                 * ★ 提示词**开头**也给它（2026-11-09）：agent 以前只知道"有/空"，看不到内容，
                 *   于是既判断不了程序草稿的质量、也不知道自己该不该重写。只给前 90 字，省 token。
                 */
                const ptxt = String(((genRead.unitRows || {})[u.id] || {}).prompt || '').replace(/\s+/g, ' ').trim();
                if (ptxt) L.push('      └ 前 90 字：' + ptxt.slice(0, 90) + (ptxt.length > 90 ? ' …' : ''));
              }
              L.push('  （竖列顺序是 清晰度·模型·比例；要改就传 params，别去改分镜。）');
              /* 参考图盘点也放在这里：读一次当前分组就能看到"该配图还差谁"（2026-11-09） */
              try {
                const audit = refAuditLines(p.root);
                if (audit.length) { L.push(''); L.push(...audit); }
              } catch { /* 算不出来就算了 */ }
              /*
               * 音色缺口（2026-11-15）：音色和参考图同一套判据 —— 跨 2 个以上单元才需要参考。
               * 这几镜有人说话、那人也有音频，但这个单元没把他列进 elements ⇒ 不会带 @音频N。
               */
              try {
                const rowsAll2 = storyboardRows(p.root, d0);
                const byNo2 = new Map(rowsAll2.map((r) => [String(r.no), r]));
                const gapsAll = [];
                for (const u of cur.units || []) {
                  const rowsIn = (u.covers || []).map((no) => byNo2.get(String(no))).filter(Boolean);
                  const refsIn = refsForUnit(p.root, u, rowsAll2);
                  for (const g of voiceGapsOf(p.root, rowsIn, refsIn)) gapsAll.push({ unit: String(u.id), ...g });
                }
                if (gapsAll.length) {
                  L.push('');
                  L.push('**音色没带上**（这几镜有人说话、那人的音频也有了，但这个单元没把他列进 elements —— 和"没列元素就没有参考图"是同一类缺口）：');
                  for (const g of gapsAll.slice(0, 8)) {
                    L.push('  · ' + g.unit + '　' + g.name + '（镜 ' + (g.shots.join('/') || '?') + ' 有台词）');
                  }
                  L.push('  要带音色就在 units 的对应元素里把这几镜写进 `shots`；确认这一镜不需要音色，就别列。');
                }
              } catch { /* 算不出来就算了 */ }
            } else {
              L.push('当前还没有分组。');
            }
            L.push('');
            L.push('按工具说明里的硬边界与合并条件分组，然后**再调一次本工具并传 units**。');
            /* 只改参数、不动分组也走得通 —— 改完把结果一起报出来 */
            const notesA = applyParams(cur.units, args && args.params);
            if (notesA.length) {
              L.push('');
              L.push('参数改动：');
              for (const x of notesA) L.push('  · ' + x);
            }
            return { report: L.join('\n') };
          }

          const v = validateUnits(p.root, d0, args.units, model);
          if (!v.ok) {
            throw new Error('分组没通过校验（一个字节都没写）：\n- ' + v.errors.join('\n- '));
          }
          writeUnits(p.root, { model, units: v.units });
          /* 参考素材：agent 只提元素候选，不动图片（绑定永远由人做） */
          let refNotes = [];
          if (args && Array.isArray(args.elements) && args.elements.length) {
            try {
              refNotes = saveRefElements(p.root, args.elements);
            } catch (e) {
              refNotes = ['元素库没写进去：' + String((e && e.message) || e)];
            }
          }
          /*
           * 提示词不再收 agent 的稿（2026-11-15 第二次收紧，第三次才是最终口径）。
           *
           * 六段全由程序按「分镜表的列 + 当前绑定」拼：
           *   生成目标 / 画风 / 参考素材职责 / 主体与关系 / 整数秒时间轴 / 保持一致。
           * agent 交上来的 prompts **只拿来挑刺，不落盘**。
           *
           * why：实测 12/12 份 agent 稿都是「镜头1：…。镜头2：…」的 2.0 一行流水账 ——
           * 丢机位、丢秒数、还把三镜挤在一行；而点 ▶ 时发出去的本来就是程序拼的那份。
           * 存一份不一样的，只会让画布显示（读的是存的那份）和实际请求对不上，
           * 用户看到的就是"改了没生效"。单一事实来源 = 分镜表。
           */
          let recomputed = 0;
          const promptNotes = [];
          try {
            const gives = args && args.prompts && typeof args.prompts === 'object' ? args.prompts : null;
            if (gives) {
              promptNotes.push('提示词没收你的稿：六段由程序按分镜表拼（要改内容就改 画面内容 / 台词 / 备注 / 画风 这几列）。');
              for (const u of v.units) {
                const raw0 = String(gives[u.id] || '').trim();
                if (!raw0) continue;
                if (/镜头\s*\d+\s*[：:]/.test(raw0)) {
                  promptNotes.push(u.id + '：写的是「镜头N：」—— 2.5 只认整数秒时间轴，已按表格重算');
                }
                for (const iss of (lintUnitPrompt(raw0).issues || [])) promptNotes.push(u.id + '：' + iss);
              }
            }
            /* 分组落盘之后立刻按新分组重算（units.json 已写，函数从磁盘读） */
            recomputed = refreshProgramPrompts(p.root, { force: true });
          } catch (e) {
            trace('[生成单元] 重算提示词失败：' + String((e && e.message) || e));
          }
          const paramNotes = applyParams(v.units, args && args.params);
          trace('[生成单元] ' + p.root + ' agent 交了 ' + v.units.length + ' 个单元（' + v.rows.length + ' 行）' + (recomputed ? '、程序重算 ' + recomputed + ' 份提示词' : ''));
          const L = [];
          L.push('已写入 ' + v.units.length + ' 个生成单元，覆盖 ' + v.rows.length + ' 个镜头（模型 ' + model + '）。');
          L.push('提示词：' + (recomputed ? '程序按分镜表重算了 ' + recomputed + ' 份' : '已是最新，不用重算')
            + '（六段 + 整数秒时间轴，都是程序拼的）。');
          for (const u of v.units) {
            const sum = (u.covers || []).reduce((a, no) => a + ((v.rows.find((r) => String(r.no) === String(no)) || {}).dur || 0), 0);
            L.push('  · ' + u.id + ' ' + u.durationSec + 's ← 镜 ' + u.covers.join(',') + '（合计 ' + sum + 's）');
          }
          if (refNotes.length) {
            L.push('');
            L.push('参考素材：' + refNotes.join('；'));
            L.push('  （图片要用户在画布的「素材」列里绑；提示词里只写元素名，编号由程序替换）');
          }
          /*
           * 参考图盘点（判据见 refAuditLines）：提交分组后把"该配图还差谁"点出来。
           */
          try {
            const lines = refAuditLines(p.root);
            if (lines.length) { L.push(''); L.push(...lines); }
          } catch { /* 覆盖率算不出来不影响分组 */ }
          if (promptNotes.length) {
            L.push('');
            L.push('提示词（口径：内容只认分镜表，格式只认整数秒时间轴）：');
            for (const x of promptNotes) L.push('  · ' + x);
          }
          if (v.warnings.length) {
            L.push('');
            L.push('提醒：');
            for (const w of v.warnings) L.push('  ! ' + w);
          }
          L.push('');
          L.push('分组只决定"哪几镜一起生成"，**不会**自己发任务；生成由你在画布上点。');
          if (paramNotes.length) {
            L.push('');
            L.push('参数改动：');
            for (const x of paramNotes) L.push('  · ' + x);
          }
          return { report: L.join('\n') };
        },
      });

      reg({
        name: 'filmflow_set_media',
        description: [
          '把提示词（和模型/分辨率等参数）写进一个**媒体节点**。',
          '',
          '**只写提示词，不会生成。** 生成必须由用户在画布上点节点里的「生成」按钮 ——',
          '这是用户定的：花钱的动作只能人按。',
          '',
          '写完之后，在回话里告诉用户：我在「节点名」里写好了提示词，你点「生成」就会出图。',
          '',
          '**写提示词前先看 docs/提示词-按模型规范.md**：视频按 Seedance 2.0 的进阶公式',
          '（主体+动作+场景+光影+运镜+风格+画质+约束），有参考素材用「参考<图片N>中的<主体N>」句式',
          '（这里写的是**一个媒体节点自己的图**，N 由你按上传顺序写；生成单元的 `@图片N` 反过来由程序编，你不写）；',
          'Seedance 2.5 用整数秒时间轴（≤30s）；Seedance 2.0 只认镜头序号、不认时间戳；',
          'Seedream 图片提示词要简洁（官方：简洁精确优于堆词），要渲染的文字放双引号。',
          '写 2.5 的提示词请按 docs/sd25-pe-SKILL.md 的模板重组；画幅/时长/分辨率不要写进提示词正文。',
          '',
          '**画幅比例用 `ratio` 参数传**（16:9 / 9:16 / 4:3 / 3:4 / 1:1）：图片按它算像素尺寸，视频就是画幅。',
          '用户说"图片要跟视频一个比例"时，就把视频那个比例写进图片节点的 `ratio` —— 别回答说接口没有这个参数。',
          '',
          '**图片节点有两栏，别写混（2026-11-10）**：',
          '· `stylePrompt`（风格提示词）= 画风口径，画风 / 色调 / 质感全写这一栏，' +
          '它会被拼在画面描述**前面**，并且宿主会把 `lookKey` 指向的画风节点绑的参考图自动带进模型；',
          '· `prompt` = 只管画面（主体、动作、构图），**不要再重复风格词**。',
          '不传 `lookKey` 时：全片只有一个「单套画风」就自动认它，多套画风必须显式指定 key。',
          '风格词从画风节点同步（节点正文就是口径），别自己另编一套。',
        ].join('\n'),
        parameters: params(
          {
            project: pStr('已绑死到当前项目，传了也会被忽略'),
            node: pStr('媒体节点的编号 / key / 标题'),
            prompt: pStr('要写进去的提示词（完整、可直接发给模型）；图片节点这里只写画面，不写风格'),
            stylePrompt: pStr('图片节点专用：风格口径（画风/色调/质感）。写在这里 = 生图时拼在画面描述前，并自动带画风参考图'),
            lookKey: pStr('图片节点专用：引用哪个「单套画风」节点（key）。不填则全片唯一画风自动认'),
            model: pStr('可选：图片 seedream_5.0_pro；视频 Seedance_2.5 / seedance2.0_vision 等'),
            resolution: pStr('可选：图片 1K/2K/4K；视频 480p/720p/1080p'),
            ratio: pStr('可选：画幅比例 16:9 / 9:16 / 4:3 / 3:4 / 1:1（图片按它算像素尺寸；视频就是画幅）。用户要"跟视频一致"就传视频那个比例'),
            durationSec: pNum('可选：视频时长（秒）'),
            why: pStr('为什么这么写 —— 用户要看的那一句'),
          },
          ['node', 'prompt', 'why'],
        ),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const ps = pickProjects(args && args.project);
          if (!ps.length) throw new Error('没找到项目');
          const p = ps[0];
          const r = structureOp(p.root, {
            type: 'setMedia',
            key: String(args.node || ''),
            by: 'agent',
            why: String(args.why || ''),
            fields: {
              prompt: String(args.prompt || ''),
              ...(args.stylePrompt !== undefined ? { stylePrompt: String(args.stylePrompt) } : {}),
              ...(args.lookKey ? { lookKey: String(args.lookKey) } : {}),
              ...(args.model ? { model: String(args.model) } : {}),
              ...(args.resolution ? { resolution: String(args.resolution) } : {}),
              ...(args.ratio ? { ratio: String(args.ratio).replace(/：/g, ':').trim() } : {}),
              ...(args.durationSec ? { durationSec: Number(args.durationSec) } : {}),
            },
          });
          return {
            report:
              '提示词已写进「' + String(args.node || '') + '」（改了：' + (r.changed || []).join('/') + '）。\n'
              + '**没有生成** —— 生成要用户自己在画布上点那个节点里的「生成」按钮。\n'
              + '依据：' + String(args.why || '（没写）'),
          };
        },
      });
      	reg({
        name: 'filmflow_ref',
        description: [
          '给一个**图片节点**配参考图：查看 / 加 / 换 / 删 / 清空 / 设为成品图。参考图会随生图一起发给模型（2026-11-13 起生效）。',
          '',
          '**它能引用画布上任意一张图**（"照着这张画"就是这么做的）：',
          '· `node:3.1.1` —— 那个节点**当前的那张图**（生成的成片优先，没有就用它绑的参考图）',
          '· `素材/林.png` —— 片目录里的相对路径（素材库的图都在 `素材/` 下）',
          '· `C:\\Users\\PC\\.dsh\\attachments\\v1\\objects\\xx\\yyyy` —— **用户在对话框里发给你的图**（2026-11-16 新增）：' +
          '附件没有扩展名也认，程序按内容判断格式、拷进 `素材/`（同一张只存一次），再绑上去。',
          '',
          '**用户发图给你并说"放到某个节点上"时**：把他给的附件路径直接当 `use` 传进来，别回"请你拖到画布上"。',
          '要"这个节点的成品图"（预览框显示的那张）→ `action:"latest"`；要"生图时的参考"→ `action:"add"`。',
          '',
          '**先查再用**：`action:"list"` 列出这部片所有能当参考图的图（带绝对路径、来源、属于哪个节点）。',
          '绑图是**确定性动作**（不用提案），但**用户没让你换图时别自作主张**动别人的参考图。',
          '删/换之前一定先说清是哪个节点、哪张图。',
          '',
          '**音频不走这个工具**（2026-11-15）：音色参考音频由用户在画布上的「音频节点」里放，' +
          '程序自动编成 @音频N 并随生成提交。你只能看（ilmflow_node 会报音频有没有），不能放、不能绑。',
        ].join('\n'),
        parameters: params(
          {
            project: pStr('已绑死到当前项目，传了也会被忽略'),
            action: pStr('list（默认）/ add / replace / remove / clear / latest'),
            node: pStr('目标图片节点：编号 / key / 标题'),
            use: pStr('图：`node:3.1.1`、`素材/xx.png`，或**绝对路径**（对话框附件路径可直接给）；remove 时是要删的那张（可省略 = 全清）'),
            why: pStr('为什么 —— 用户要看的那一句'),
          },
          ['why'],
        ),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const ps = pickProjects(args && args.project);
          if (!ps.length) throw new Error('没找到项目');
          const p = ps[0];
          const root = p.root;
          const action = String((args && args.action) || 'list').toLowerCase();
          const stages = p.stages || [];
          const noOfKey = new Map();
          const walkNo = (l) => {
            for (const x of l || []) {
              if (!x) continue;
              if (x.key) noOfKey.set(String(x.key), String(x.no || ''));
              walkNo(x.children);
            }
          };
          walkNo(stages);

          if (action === 'list') {
            const L = [];
            L.push('【这部片能当参考图的图】');
            const media = readMediaNodes(root);
            for (const key of Object.keys(media)) {
              const rec = media[key] || {};
              const rels = [];
              if (rec.latest && rec.latest.src) rels.push(String(rec.latest.src));
              for (const im of rec.images || []) rels.push(String((im && im.src) || im));
              if (!rels.length) continue;
              const no = noOfKey.get(key) || '';
              for (const rel of [...new Set(rels)]) {
                L.push('  · node:' + (no || key) + '　' + rel + '　' + join(root, ...rel.split('/')));
              }
            }
            try {
              const refs = cachedRefs(root);
              for (const el of refs.elements || []) {
                const imgs = ((refs.binding || {})[String(el.id || '')] || {}).images || [];
                for (const rel of imgs) {
                  L.push('  · 元素「' + String(el.name || el.id) + '」绑图　' + String(rel) + '　' + join(root, ...String(rel).split('/')));
                }
              }
            } catch { /* 没有元素库 */ }
            try {
              const dir = join(root, '素材');
              if (existsSync(dir)) {
                for (const ent of readdirSync(dir, { withFileTypes: true })) {
                  if (!ent.isFile() || !/\.(png|jpe?g|webp|gif)$/i.test(ent.name)) continue;
                  L.push('  · 素材　素材/' + ent.name + '　' + join(dir, ent.name));
                }
              }
            } catch { /* 没素材目录 */ }
            L.push('');
            L.push('用 `filmflow_ref({action:"add", node:"<要配参考图的节点>", use:"node:…" 或 "素材/…"})` 绑上去。');
            return { report: L.join('\n') };
          }

          const want = String((args && args.node) || '').trim();
          if (!want) throw new Error('要指定 node（哪个图片节点）');
          const loc = locateNodeLoose(stages, want);
          if (!loc) throw new Error('没有这个节点：' + want);
          const nodeKey = String(loc.node.key || '');
          const tpl = String(loc.node.t || loc.node.template || '');
          if (tpl && !/^media-(image|video|audio)$/.test(tpl) && !/^media/.test(tpl)) {
            throw new Error('「' + String(loc.node.title || want) + '」不是媒体节点，参考图只能绑在图片/视频节点上');
          }
          const all = cachedMediaNodes(root);
          const rec = all[nodeKey] || { images: [] };
          rec.images = Array.isArray(rec.images) ? rec.images : [];

          const resolveUse = (u) => {
            const s = String(u || '').trim();
            if (!s) return '';
            if (/^node:/i.test(s)) {
              const ref = s.slice(5).trim();
              const l2 = locateNodeLoose(stages, ref);
              if (!l2) throw new Error('`' + s + '` 指向的节点不存在');
              const k2 = String(l2.node.key || '');
              const r2 = all[k2] || {};
              const rel = (r2.latest && r2.latest.src) || ((r2.images || [])[0] && ((r2.images || [])[0].src || (r2.images || [])[0])) || '';
              if (!rel) throw new Error('`' + s + '` 那个节点里还没有图（先生成或先给它绑图）');
              return String(rel);
            }
            const rel = s.replace(/\\/g, '/').replace(/^\.?\//, '');
            if (existsSync(join(root, ...rel.split('/')))) return rel;
            /*
             * 项目外的图（对话框附件 / 桌面 / 下载夹）：拷进 素材/ 再用。
             * 用户 2026-11-16：「让 Agent 具备往画布节点填我直接发给它的图片的能力」——
             * 附件路径往往没有扩展名，靠 importImageIntoProject 里的 magic 判断。
             */
            const got = importImageIntoProject(root, s);
            if (got.copied) trace('[参考素材] 外部图拷进片子：' + s + ' → ' + got.rel);
            return got.rel;
          };

          if (action === 'clear') {
            const n0 = rec.images.length;
            rec.images = [];
            all[nodeKey] = rec;
            writeMediaNodes(root, all); clearProjectCache();
            return { report: '已清空「' + String(loc.node.title || want) + '」的参考图（' + n0 + ' 张）。依据：' + String(args.why || '（没写）') };
          }
          if (action === 'remove') {
            const rel = (args && args.use) ? resolveUse(args.use) : '';
            const beforeN = rec.images.length;
            rec.images = rel
              ? rec.images.filter((im) => String((im && im.src) || im) !== rel)
              : [];
            all[nodeKey] = rec;
            writeMediaNodes(root, all); clearProjectCache();
            return { report: '已从「' + String(loc.node.title || want) + '」删掉 ' + (beforeN - rec.images.length) + ' 张参考图（现在 ' + rec.images.length + ' 张）。' };
          }
          /*
           * `latest`：把一张图直接设成这个节点的**成品图**（预览框里就是它，不生成、不花钱）。
           * 和画布上"传成品图"是同一个字段（media.json 的 latest），只是让 agent 也能做。
           */
          if (action === 'latest') {
            const rel0 = resolveUse(args && args.use);
            if (!rel0) throw new Error('要给我 use（哪张图当成品）');
            let bytes = 0;
            try { bytes = statSync(join(root, ...rel0.split('/'))).size; } catch { /* 大小取不到就算了 */ }
            rec.latest = { src: rel0, type: 'image', at: new Date().toISOString(), by: 'agent', bytes, manual: true };
            all[nodeKey] = rec;
            writeMediaNodes(root, all); clearProjectCache();
            try { syncRefsFromNodes(root); } catch { /* 忽略 */ }
            return {
              report: '已把 ' + rel0 + ' 设成「' + String(loc.node.title || want) + '」的成品图 —— 画布预览框里现在显示这张。\n'
                + '**没有生成、没有花钱**。依据：' + String(args.why || '（没写）'),
            };
          }
          /* add / replace */
          const rel = resolveUse(args && args.use);
          if (!rel) throw new Error('要给我 use（哪张图）');          if (action === 'replace') rec.images = [];
          if (!rec.images.some((im) => String((im && im.src) || im) === rel)) {
            rec.images.push({ id: 'i' + (rec.images.length + 1) + '_' + Date.now().toString(36), src: rel, by: 'agent', at: new Date().toISOString() });
          }
          all[nodeKey] = rec;
          writeMediaNodes(root, all); clearProjectCache();
          try { syncRefsFromNodes(root); } catch { /* 忽略 */ }
          return {
            report:
              '已给「' + String(loc.node.title || want) + '」' + (action === 'replace' ? '换' : '加') + '上参考图：' + rel + '\n'
              + '现在这个节点有 ' + rec.images.length + ' 张参考图，生图时会**一起发给模型**。\n'
              + '**没有生成** —— 生成要用户在画布上点那个节点里的「生成」。\n'
              + '依据：' + String(args.why || '（没写）'),
          };
        },
      });
      reg({
        name: 'filmflow_search',
        description: [
          '在一部片的所有节点正文里检索一段文字，列出**出现位置**（节点 / 文件 / 行号 / 那句话）。',
          '',
          '**什么时候用**（这是同步改动的必备动作）：',
          '· 用户改了下游的某个说法（人名、术语、规则），你要同步上游 —— 先用它查清上游**哪些地方**提到了它',
          '· 你要改某个概念，先查它散落在哪些节点里，避免只改一处',
          '· 核对某段描述是否还有残留（改完再查一次，结果应为空）',
          '',
          '**它只读**，不改任何文件。大小写不敏感；一次最多返回 40 条。',
          '**注意**：它按**字面**检索，所以同义词、代词查不到 —— 那些要靠你读 filmflow_node。',
          '',
          '**下一步**：拿到清单后逐个 filmflow_node 读上下文，再决定改哪几处（改内容只能 filmflow_propose）。',
        ].join('\n'),
        parameters: params({
          project: pStr('已绑死到当前项目，传了也会被忽略'),
          text: pStr('要检索的文字（必填）'),
        }),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const ps = pickProjects(args && args.project);
          if (!ps.length) throw new Error('没找到项目');
          const q = String((args && args.text) || '').trim();
          if (!q) throw new Error('要给我要检索的文字（text）');
          const r = searchInProject(ps[0].root, q);
          const L = [];
          L.push('检索「' + q + '」：' + r.总命中 + ' 处，分布在 ' + r.节点数 + ' 个节点。');
          if (!r.总命中) {
            L.push('');
            L.push('一个字都没找到。可能是：① 已经改干净了 ② 你查的词和正文里的写法不一样（同义词/简写）');
            L.push('→ 换个更短的词再查一次（比如只查人名的一部分）。');
          }
          for (const hit of r.hits) {
            L.push('');
            L.push('· ' + hit.no + ' ' + hit.title + '　（' + hit.src + '）');
            for (const m of hit.matches) {
              L.push('    第 ' + m.line + ' 行：' + m.text);
            }
          }
          if (r.hits.length < r.节点数) L.push('\n（只列了前 40 条命中）');
          L.push('');
          L.push('==== 下一步 ====');
          L.push('  ① 对每一处 filmflow_node({node:"…"}) 读上下文');
          L.push('  ② 决定改哪几句 → filmflow_propose({node, text, why})');
          L.push('  ③ 改完**再调一次本工具**，确认该改的都改了（结果应为空或只剩故意保留的）');
          L.push('  ④ 最后 filmflow_sync 对齐');
          return { report: L.join('\n') };
        },
      });

      /*
       * 模板库（只读）：让 agent 在自建节点前先看清"已经有什么"。
       * 用户 2026-10-27：「片厂的 agent 要和你一样清楚，才能自己设计新节点不出问题」。
       */
      reg({
        name: 'filmflow_templates',
        description: [
          '列出本机模板库：**已有节点模板**（按类别）和**项目预设**。只读，不改任何东西。',
          '',
          '**什么时候调**：准备 `filmflow_propose {struct:{op:"add",…}}` 新建节点之前 —— 先看有没有现成的，别重复造。',
          '也可以不传参数；传 `category` 只看一类（如「人物」「视觉」「流程」）。',
          '',
          '**返回**每行：`id | 标题 | 形态 | 组 | feed | 角色 | 说明`。',
          '新建时把 `template` 设成这个 id；确实没有合适的，再给 title/shape/doctrine 自建。',
          '**父子组合有硬约束**：生成节点只能挂同类型提示词（或顶层且依赖它）；模型节点只能挂同类型提示词/分镜/顶层；',
          '模型与生成节点是叶子。非法组合会在提案时被拒，报错里会写"只能放在…"。',
        ].join('\n'),
        parameters: params({
          category: pStr('可选：只看某一类（流程/人物/世界/视觉/类型/剧集/广告/纪录片/MV/企业/风格/模型/媒体）'),
        }),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const cat = String((args && args.category) || '').trim();
          const tpls = readTemplates();
          const shapeOf = (t) => {
            const s = t && t.shape;
            if (!s) return (t && t.files) ? 'files' : 'text';
            return String(s.kind || 'text');
          };
          const tag = (t) => {
            if (t.kind === 'media') return '媒体';
            if (/-model$/.test(String(t.id || ''))) return '模型';
            const id = String(t.id || '');
            if (['facts', 'script', 'storyboard', 'audio-prompt', 'video-prompt', 'video-gen', 'blank'].includes(id)) return '流程';
            if (/^(character|identity|personality|appearance|costume)/.test(id)) return '角色';
            if (/^(worldview|cognition|timeline|scene|props)$/.test(id)) return '世界';
            if (/^(visual|art-style|color|lighting|camera|aspect)$/.test(id)) return '视觉';
            if (/^(scifi-setting|theme-image|factions|power-system|comedy-beat)$/.test(id)) return '类型';
            if (/^(project-brief|drama-outline|episode-outline|foreshadow|arc)$/.test(id)) return '剧集';
            if (/^(selling-points|creative-concept|version-matrix)$/.test(id)) return '广告';
            if (/^(topic-thesis|interviewees|interview-outline|footage)$/.test(id)) return '纪录片';
            if (/^(song-structure|beat-map|visual-motif)$/.test(id)) return 'MV';
            if (/^(structure-script)$/.test(id)) return '企业';
            if (/^(style|model|audio-style|animation-style)$/.test(id)) return '风格';
            return '其它';
          };
          const list = tpls.filter((t) => !cat || tag(t) === cat || String(t.title || '').includes(cat));
          const L = [];
          L.push('模板库：共 ' + tpls.length + ' 个节点模板、' + readPacks().length + ' 套项目预设。');
          L.push('');
          let last = '';
          for (const t of list) {
            const g = tag(t);
            if (g !== last) { L.push('【' + g + '】'); last = g; }
            L.push('  ' + String(t.id) + ' | ' + String(t.title || '') + ' | ' + shapeOf(t)
              + ' | ' + String(t.group || '') + ' | ' + String(t.feed || 'up')
              + ' | ' + roleLabel(roleOfTemplate(t))
              + ' | ' + String(t.note || '').slice(0, 40));
          }
          if (!cat) {
            L.push('');
            L.push('【项目预设】（新建片子时用，不是节点）');
            for (const p of readPacks()) {
              L.push('  ' + String(p.id) + ' | ' + String(p.title || '') + ' | ' + String(p.note || '').slice(0, 60));
            }
          }
          L.push('');
          L.push('新建节点前先在这里找：能复用就填 template；确实要自建，再给 title/shape/doctrine。');
          return { report: L.join('\n') };
        },
      });

      /*
       * ══ 2026-10-28：文件读写 + 上网，做成片场自己的三把工具 ══
       *
       * 为什么不用官方 read/write/glob/web_*：实测两轮 ——
       *   · 挂 profile 级：agent 的可见工具表里不出现（restrict 报 unknown）
       *   · 挂 preset 子插件：setup 之后才到，且请求头里仍然只有 8 把
       *   ⇒ 与其继续猜 DSH 的装配顺序，不如把这三种能力做成**自己的工具**：
       *     一定可见（和 board/propose 同一套注册）、路径由宿主校验、语义可控。
       *   · 写之前自动备份；`.film/` 一律不许碰；只在本片目录内
       *   · 节点正文仍然必须走 filmflow_propose（这里不提供"直接改节点"的捷径）
       */
      /*
       * ★ 文件工具**必须带 project**（scoped 副本会注入）。
       *   不许走 pickProjects 的 CURRENT 兜底 —— 2026-10-28 实测踩到：
       *   用户在 UI 切到另一部片后，全局副本用了 CURRENT，
       *   结果「写 资料/写入测试.md」写进了别的片。
       */
      const boundProject = (args) => {
        const want = String((args && args.project) || '').trim();
        if (!want) {
          throw new Error('这个工具必须绑在某部片上（project 参数缺失）——'
            + '请从画布进入这部片后再让我做，别直接调用。');
        }
        const ps = pickProjects(want);
        if (ps.length !== 1) throw new Error('项目不唯一：' + want);
        return ps[0];
      };

      /*
       * ══ 2026-10-30（R58）：用户自建节点 —— 写进模板库 ══
       *
       * 用户定的流程（原话）：「节点加号里都有一个"自定义节点"，点击那个节点后
       * 侧边栏 agent 就会主动发一句"想建什么节点？"，然后用户自然语言描述，
       * agent 判断合理性（可以给任何建议），然后由 agent 来编写节点，
       * 然后自动存入节点模板库。」
       *
       * 为什么"存模板"和"挂实例"合成一把工具：用户点的是某个节点的 ＋，
       * 他要的是"这一步多一个节点"；模板只是让它以后还能复用。传了 at 就一起做。
       */
      reg({
        name: 'filmflow_template_save',
        description: [
          '把**一个新节点**存进片厂模板库（用户以后能在 ＋ 菜单里反复用）。用户点了「自定义节点」之后用它。',
          '',
          '**先问清楚再存**：用户描述完，先判断"现有节点能不能干这个活"；能就别新建，直接建议。',
          '真要新建，按下面五项填全（缺一项会被拒）：',
          '1. `title`：节点名（≤24 字，画布上显示的就是它）。',
          '2. `note`：一句话用途（节点库卡片和搜索都用它）。',
          '3. `doctrine`：五段不能少 —— 【任务】【读】【写】【格式】【规矩】，最后补完成判据。',
          '4. `shape`：正文形态。{kind:"text"} / {kind:"list",fields:[…]} / {kind:"table",columns:[…]} /',
          '   {kind:"matrix",fields:[…]} / {kind:"select",options:[…]}。字段名写中文、短。',
          '5. `at`：挂在哪个父节点下（父节点 key）。不传就只存模板、不建实例。',
          '',
          '可选：`role` 默认 content（内容节点）；`usableUnder` 它以后能出现在哪些父节点下',
          '（父模板 id 数组；不传就自动 = 当前这个父；顶层写 "root"）；`children` 它下面能建什么（默认叶子）。',
          '',
          '**存完必须回报**：模板名、它现在能在哪些节点的 ＋ 里出现、挂在哪个位置。',
          '**不许**自己给 id（自动生成 u-xxx）；**不许**建模型/生成节点（会花钱，走内置模板）。',
        ].join('\n'),
        parameters: params({
          title: pStr('必填：节点名（画布上显示的名字，≤24 字）'),
          note: pStr('必填：一句话用途（节点库卡片用）'),
          doctrine: pStr('必填：五段【任务】【读】【写】【格式】【规矩】，末尾补完成判据'),
          shape: pObj('必填：正文形态，见工具说明（text/list/table/matrix/select）'),
          at: pStr('可选：挂到哪个父节点下（父节点 key）；不填只存模板'),
          role: pStr('可选：content（默认）/ style / prompt-video / prompt-audio / other'),
          usableUnder: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：以后能出现在哪些父模板下（父模板 id 数组，或 "root"）；不填=当前父',
          },
          children: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：它下面能建哪些模板 id（默认空=叶子）',
          },
        }, ['title', 'note', 'doctrine', 'shape']),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const project = boundProject(args);
          const tpls = readTemplates();
          const at = String((args && args.at) || '').trim();
          let usableUnder = Array.isArray(args && args.usableUnder) ? args.usableUnder : [];
          if (!usableUnder.length) {
            if (at) {
              let parentTpl = '';
              try {
                const decl = JSON.parse(readFileSync(join(project.root, DECL), 'utf8'));
                const loc = locateNode(decl.stages, at);
                parentTpl = loc ? (templateIdOf(loc.node, tpls) || '') : '';
              } catch { /* 交给后面 structureOp 报 */ }
              usableUnder = [parentTpl || 'root'];
            } else {
              usableUnder = ['root'];
            }
          }
          const saved = saveUserTemplate({ ...(args || {}), usableUnder }, tpls);
          const L = [];
          L.push('已存进模板库：' + saved.id + '（' + saved.title + '）');
          L.push('  形态：' + String((saved.shape && saved.shape.kind) || 'text')
            + '　角色：' + roleLabel(saved.role)
            + '　可用位置：' + saved.usableUnder.join(' / '));
          if (at) {
            try {
              const r = structureOp(project.root, { type: 'add', at, template: saved.id });
              L.push('  已挂在这一步下面：' + (r.no ? r.no + ' ' : '') + r.title + '（key=' + r.key + '）');
            } catch (e) {
              L.push('  ⚠ 模板已存，但挂到这一步失败：' + String((e && e.message) || e));
              L.push('  可以换个父节点再试；模板已经能用。');
            }
          } else {
            L.push('  （没有建实例；用户要的是模板）');
          }
          L.push('下一步：告诉用户"这个节点以后会出现在哪些 ＋ 里、怎么用"。');
          return { report: L.join('\n') };
        },
      });

      const fsWithin = (root, rel) => {
        let s = String(rel == null ? '' : rel).trim().replace(/\\/g, '/');
        if (!s) throw new Error('要给我文件路径（相对片目录，例如 资料/参考.md）');
        const lowRoot = String(root).replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
        const absLike = /^[a-zA-Z]:\//.test(s) || s.startsWith('/');
        const segs = absLike ? [] : s.split('/').filter(Boolean);
        if (segs.some((x) => x === '..')) throw new Error('路径里不许有 ..（只能在本片目录里）');
        if (segs.some((x) => x.toLowerCase() === '.film')) throw new Error('.film/ 是宿主的账本，不许读写');
        const abs = absLike ? s : join(root, ...segs);
        const low = abs.replace(/\\/g, '/').toLowerCase();
        if (!(low === lowRoot || low.startsWith(lowRoot + '/'))) {
          throw new Error('只能在本片目录（' + root + '）里读写');
        }
        if (/\/\.film(\/|$)/.test(low)) throw new Error('.film/ 是宿主的账本，不许读写');
        return abs;
      };

      /*
       * 这个文件是不是某个节点的产物（project.json 里声明的 md）。
       * 是的话，`filmflow_write` 拒绝 —— 节点正文必须走 propose（用户点确认才落盘），
       * 文件工具只写「资料/」这类非节点文件。这样提案闸门在物理上也关得住。
       */
      const isNodeArtifact = (root, abs) => {
        let decl;
        try { decl = readDecl(join(root, DECL)).decl; } catch { return false; }
        if (!decl || !Array.isArray(decl.stages)) return false;
        const low = abs.replace(/\\/g, '/').toLowerCase();
        const walk = (n) => {
          for (const m of [].concat((n && n.md) || []).map(String)) {
            const a = join(root, ...m.split('/')).replace(/\\/g, '/').toLowerCase();
            if (a === low) return true;
          }
          for (const c of (n && n.children) || []) {
            if (walk(c)) return true;
          }
          return false;
        };
        return decl.stages.some(walk);
      };

      const webSvc = (() => {
        try { if (ctx.web) return ctx.web; } catch { /* 忽略 */ }
        try { return (typeof ctx.get === 'function' ? ctx.get('web') : null) || null; } catch { return null; }
      })();

      reg({
        name: 'filmflow_read',
        description: [
          '读这部片目录里的一个文本文件（相对路径，如 资料/参考.md、剧本/第1集.md）。',
          '',
          '**什么时候用**：要看素材、笔记、别的节点写下的文件原文；`filmflow_node` 已经给了节点正文，',
          '读节点正文优先用 `filmflow_node`（它带那一步的指令和格式）。',
          '',
          '**返回**带行号的内容；文件不存在会明确说。大文件从 `from` 行开始读，`lines` 控制行数（默认 400）。',
        ].join('\n'),
        parameters: params({
          project: pStr('已绑死到当前项目，传了也会被忽略'),
          path: pStr('相对片目录的路径，例如 "资料/参考.md"'),
          from: pStr('可选：从第几行开始（1 起）'),
          lines: pStr('可选：最多读多少行（默认 400）'),
        }),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const root = boundProject(args).root;
          const abs = fsWithin(root, args && args.path);
          if (!existsSync(abs)) throw new Error('文件不存在：' + String(args && args.path));
          const st = statSync(abs);
          /* 2026-11-02：给目录就列文件 —— agent 看不到画布目录，列一次胜过瞎猜路径 */
          if (st.isDirectory()) {
            const items = readdirSync(abs, { withFileTypes: true })
              .map((d) => ({ name: d.name, dir: d.isDirectory() }))
              .sort((a2, b2) => (a2.dir === b2.dir ? a2.name.localeCompare(b2.name) : a2.dir ? -1 : 1));
            const lines = items.map((d) => (d.dir ? '[目录] ' : '       ') + d.name);
            return {
              report: '目录：' + String(args && args.path) + '（' + items.length + ' 项）\n' + (lines.join('\n') || '（空）')
                + '\n\n下一步：filmflow_read({path:"' + String(args && args.path).replace(/\/+$/, '') + '/文件名"})',
            };
          }
          if (!st.isFile()) throw new Error('不是文件：' + String(args && args.path));
          const low = String(args && args.path).toLowerCase();
          if (low.endsWith('.doc')) throw new Error('旧版 .doc 是二进制格式，读不了；请另存为 .docx 或 .txt/.md 再放进来。');
          if (/\.(png|jpe?g|webp|gif|mp4|mov|mp3|wav|zip|pdf)$/.test(low)) {
            throw new Error('这是二进制/媒体文件，filmflow_read 只读文本；Word 请存成 .docx。');
          }
          const raw = low.endsWith('.docx') ? docxToText(abs) : readFileSync(abs, 'utf8');
          const all = raw.split(/\r?\n/);
          const from = Math.max(1, Number(args && args.from) || 1);
          const take = Math.max(1, Math.min(2000, Number(args && args.lines) || 400));
          const slice = all.slice(from - 1, from - 1 + take);
          const body = slice.map((ln, i) => String(from + i).padStart(5) + '  ' + ln).join('\n');
          return {
            report:
              '文件：' + String(args && args.path) + '（' + all.length + ' 行，' + raw.length + ' 字符）\n'
              + '----\n' + body
              + (from - 1 + take < all.length ? '\n…（后面还有，用 from=' + (from + take) + ' 继续）' : ''),
          };
        },
      });

      reg({
        name: 'filmflow_write',
        description: [
          '在本片目录里新建或覆盖一个文本文件（相对路径）。**自动备份旧文件**。',
          '',
          '**什么时候用**：把学到/查到的东西落成文件（例如 `资料/行业考据.md`，带来源 URL），',
          '或者写图片说明、素材清单。',
          '',
          '**节点正文分两种**：',
          '· **空白节点**（文件里除了 `# 标题` 什么都没有）→ 可以直接写，不用提案。上游资料齐了就按它的格式把正文提出来写上。',
          '· **已有内容的节点** → 改写必须走 `filmflow_propose`（你写会改掉别人的东西，得有人点确认）。',
          '更不要碰 `.film/`（project.json / 提案 / 备份，那是宿主的账本）。',
          '',
          '`append: true` 表示追加到文件末尾（不存在就新建）。',
        ].join('\n'),
        parameters: params(
          {
            project: pStr('已绑死到当前项目，传了也会被忽略'),
            path: pStr('相对片目录的路径，例如 "资料/参考.md"'),
            text: pStr('要写入的完整文本（append 时这段会追加到末尾）'),
            append: pStr('可选：true = 追加；省略或 false = 覆盖'),
            why: pStr('可选：一句话说明为什么写这个文件（会进变更留痕）'),
          },
          ['path', 'text'],
        ),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const root = boundProject(args).root;
          const abs = fsWithin(root, args && args.path);
          /*
           * ★ 参考资料**只读**（2026-11-03 用户）：那是用户自己的原稿，agent 一律不许改。
           * 要落东西就写 资料/ 之类的新文件；要基于参考稿产出内容，走 filmflow_propose 改下游节点。
           */
          try {
            const { decl: d0 } = readDecl(join(root, DECL));
            if (isReferenceFile(root, d0, abs)) {
              throw new Error('「' + String(args && args.path) + '」是**参考资料**（用户的原稿）—— 只读，不许改。'
                + ' 要放你写的东西，写到 资料/ 下；要改画布上的文字，用 filmflow_propose。');
            }
          } catch (e) {
            if (/参考资料/.test(String((e && e.message) || e))) throw e;
          }
          if (isNodeArtifact(root, abs)) {
            /*
             * 2026-11-09 用户：「只要上游节点都有，Agent 应该自动提取吧？」
             * 闸门只该拦**改写已有内容**；空白节点（除了标题行什么都没有）的首次填充
             * 是流水活，不需要人工确认 —— 否则一个空项目要点几十次确认。
             */
            const cur = existsSync(abs) ? readFileSync(abs, "utf8") : "";
            const bodyOnly = cur.split(/\r?\n/).filter((l) => !/^\s*#\s/.test(l)).join("").trim();
            if (bodyOnly) {
              throw new Error('「' + String(args && args.path) + '」里已经有内容了 —— '
                + '改写已有正文请用 filmflow_propose（用户点确认后由宿主落盘）；'
                + '文件工具只直接填**空白节点**（除了标题行什么都没有）。');
            }
          }
          const text = String(args && args.text != null ? args.text : '');
          const append = String((args && args.append) || '') === 'true' || (args && args.append) === true;
          mkdirSync(dirname(abs), { recursive: true });
          let bak = '';
          if (existsSync(abs)) {
            try {
              bak = backup(root, abs);
            } catch { /* 备份失败不拦 */ }
          }
          if (append) writeFileSync(abs, (existsSync(abs) ? readFileSync(abs, 'utf8') : '') + text, 'utf8');
          else writeFileSync(abs, text, 'utf8');
          trace('[文件写] ' + String(args && args.path) + ' ' + text.length + ' 字'
            + (append ? '（追加）' : '') + (bak ? ' 备份 ' + bak : ''));
          return {
            report:
              '已写入：' + String(args && args.path) + '（' + text.length + ' 字符'
              + (append ? '，追加' : '，覆盖') + '）'
              + (bak ? '\n备份：' + bak : '')
              + '\n\n==== 下一步 ====\n  在回复里告诉用户你写了哪个文件；'
              + '如果这是查资料得来的结论，记得在文件里注明来源 URL。',
          };
        },
      });

      reg({
        name: 'filmflow_web',
        description: [
          '上网：`mode:"search"` 搜索，`mode:"fetch"` 抓一个网页的正文。',
          '',
          '**什么时候用**：需要片外的真实知识（行业、道具、史实、技术、片名考据）时；',
          '先 search 看来源，再 fetch 读关键页。',
          '',
          '**规矩**：查到的东西要**落成文件**（`filmflow_write` 到 `资料/`），并在回复里给出 URL；',
          '不要把长段原文直接倒进对话。',
          '',
          '**返回**：search 给摘要 + 来源列表；fetch 给 HTTP 状态 + 正文（可能被截断）。',
        ].join('\n'),
        parameters: params(
          {
            mode: pStr('search 或 fetch'),
            query: pStr('mode=search 时的检索词（1–4 条，用 | 分隔）'),
            url: pStr('mode=fetch 时的网址'),
          },
          ['mode'],
        ),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const mode = String((args && args.mode) || '').trim();
          if (!webSvc) throw new Error('这个环境没装上网服务（ctx.web 不可用）');
          if (mode === 'search') {
            const qs = String((args && args.query) || '').split('|').map((s) => s.trim()).filter(Boolean);
            if (!qs.length) throw new Error('search 要给 query');
            const lines = [];
            for (const q of qs.slice(0, 4)) {
              const r = await webSvc.search({ query: q, maxResults: 6 });
              lines.push('## ' + q);
              if (r.content) lines.push(String(r.content).slice(0, 4000));
              for (const s of r.sources || []) {
                lines.push('- [' + String(s.title || s.url) + '](' + s.url + ')'
                  + (s.snippet ? '　' + String(s.snippet).slice(0, 200) : ''));
              }
              lines.push('');
            }
            return {
              report: lines.join('\n')
                + '\n==== 下一步 ====\n  把有用的结论写成 资料/*.md（filmflow_write），注明来源 URL，再回复用户。',
            };
          }
          if (mode === 'fetch') {
            const url = String((args && args.url) || '').trim();
            if (!url) throw new Error('fetch 要给 url');
            const r = await webSvc.fetch({ url });
            const body = r.body && typeof r.body.content === 'string' ? r.body.content : '';
            return {
              report: 'URL：' + r.url + '\nHTTP ' + r.statusCode + '（' + (r.body && r.body.kind) + '）'
                + (r.truncated ? '　已截断' : '') + '\n----\n' + body.slice(0, 60000),
            };
          }
          throw new Error('mode 只能是 search 或 fetch');
        },
      });

      /*
       * ══ 2026-10-28：把「每个模型的提示词写法」配给 agent ══
       * 用户：「上网找每个模型的提示词 Skill（有些已经给过你了）并配给片厂 agent」。
       * 现有 sd2-pe / sd25-pe 是 69KB/22KB 的完整 skill，塞进人格或工具描述都不现实；
       * 折成每人一份速查（guides/*.md，1–3KB），按模型名/ID 取。
       */
      reg({
        name: 'filmflow_model_guide',
        description: [
          '查某个生成模型的**提示词写法**（Seedance 2.5 / 2.0 系列、Seedream 5/4 系列、音频模型）。',
          '',
          '**必须什么时候调**：写或改任何视频/图片提示词**之前** —— 先确认这部片「视频模型 / 图片模型」节点选的是谁，',
          '再按那个模型的写法写。2.0 与 2.5 的规则冲突（时间戳、运镜、兜底约束），混用会出错。',
          '',
          '`model` 可以给模型 id（`doubao-seedance-2-5-260628`）或名字（`Seedance 2.5` / `Seedream 5.0` / `音频`）。',
          '返回：该模型的硬指标、结构公式、可用句式、负向控制、常见坑。',
          '**图片模型现在只有文生图**（请求不带参考图）：图像编辑、参考图/多图、组图都不支持 —— 别写这类提示词，也别让用户传参考图。',
          '',
          '`full: true` = 连**完整 skill 全文**一起给：Seedance 2.5 → docs/sd25-pe-SKILL.md；Seedance 2.0 → docs/sd2-pe-SKILL.md；Seedream 4.0–5.0 → docs/seedream-pe-SKILL.md；音频（Seed Audio 1.5）→ docs/seed-audio-1.5-pe-SKILL.md（官方提示词指南原文）。',
          '要用在多宫格分镜、参考素材编号编排、编辑/首尾帧/延长、画面文字渲染、图像编辑（增删改替）、多图输入输出这类**步骤化**写法时再要全文；',
          '日常一镜一条提示词用速查就够，不必为了简单镜头拉几万字。',
        ].join('\n'),
        parameters: params({
          model: pStr('模型 id 或名字，例如 "Seedance 2.5"、"doubao-seedream-5-5-261028"、"Seedream 5.5"、"音频"（= Seed Audio 1.5）'),
          full: pBool('要完整 skill 全文就传 true（Seedance 2.0 / 2.5、Seedream 4.0–5.0、音频 Seed Audio 1.5 都有全文）'),
          /*
           * 2026-12-03：片厂 agent 的 filmflow_read **只能在当前片目录里读**（fsWithin），
           * 插件目录下的 skills/references 它读不到。所以参考全文必须由这个工具直接吐回去。
           */
          doc: pStr('可选：要哪一份参考全文（目前只有音频）—— guide=声音写作指南 / api=接口规则 / troubleshoot=疑难处理'),
          from: pStr('可选：参考全文从第几行开始（默认 1）'),
          lines: pStr('可选：一次读多少行（默认 400，上限 4000）'),
        }),
        output: { schema: OUT_SCHEMA, render: OUT_RENDER },
        async execute(args) {
          const raw = String((args && args.model) || '').trim();
          if (!raw) throw new Error('要给我模型名或 id');
          const s = raw.toLowerCase();
                    let file = '';
          let family = '';
          if (/audio|音频|seed-audio|音频生成/.test(s)) { file = 'seed-audio-1.md'; family = 'audio'; }
          else if (/seedance|视频|视频生成/.test(s)) {
            const is25 = /2[.\-]?5/.test(s);
            file = is25 ? 'seedance-2.5.md' : 'seedance-2.0.md';
            family = is25 ? 'sd25' : 'sd2';
          } else if (/seedream|图片|图片生成/.test(s)) {
            file = /4[.\-]?[05]/.test(s) ? 'seedream-4.md' : 'seedream-5.md';
            family = 'seedream';
          } else {
            file = '';
          }
          if (!file) {
            throw new Error('不认识这个模型：' + raw
              + '\n可用：Seedance 2.5 / Seedance 2.0（含 fast、mini）/ Seedream 5.5、5.0 系列 / Seedream 4.5、4.0 / 音频（Seed Audio 1.5）');
          }
          const GDIR = join(dirname(fileURLToPath(import.meta.url)), 'guides');
          let text = '';
          try {
            text = readFileSync(join(GDIR, file), 'utf8');
          } catch (e) {
            throw new Error('指南文件读不到（' + file + '）：' + String((e && e.message) || e));
          }
          /*
           * 2026-11-02（用户：「所有视频图片的 prompt skill 片厂都装上了吗」）：
           * 速查只有 1–3KB；多宫格分镜、参考素材编号编排、编辑/首尾帧/延长、画面文字渲染
           * 这些步骤化写法都在完整 skill 里 —— 要细节就 full=true 给全文，日常镜头仍用速查。
           */
          if (args && args.full) {
            /* 2026-12-03：音频也有全文了 —— 官方 Skill `seed-audio-1-5-pe`（含 references/）。
             * 查找顺序 docs/ → skills/，两处都没有才算没有全文。 */
            const FULL = { sd25: 'sd25-pe-SKILL.md', sd2: 'sd2-pe-SKILL.md', seedream: 'seedream-pe-SKILL.md', audio: 'seed-audio-1-5-pe/SKILL.md' };
            const fn = FULL[family];
            if (fn) {
              const R = dirname(fileURLToPath(import.meta.url));
              let fullText = '';
              const tried = [];
              for (const base of [join(R, 'docs'), join(R, 'skills')]) {
                const p = join(base, fn);
                tried.push(p);
                try { fullText = readFileSync(p, 'utf8'); break; } catch { /* 试下一个 */ }
              }
              if (!fullText) throw new Error('完整 skill 读不到（' + fn + '）：' + tried.join(' | '));
              return {
                report: '【' + raw + '】完整提示词 skill（' + fn + '，' + fullText.length + ' 字）\n\n'
                  + fullText.slice(0, 45000)
                  + '\n\n==== 速查版（日常镜头看这份就够）====\n\n' + text.slice(0, 6000)
                  + '\n\n==== 更细的参考（用这个工具取，别用 filmflow_read —— 它只能在片目录里读）====\n'
                  + '  filmflow_model_guide({model:"音频", doc:"guide"})        声音写作指南（分轨/时间轴/画面转声音都在里面，53KB，可分页）\n'
                  + '  filmflow_model_guide({model:"音频", doc:"api"})          接口能力与限制\n'
                  + '  filmflow_model_guide({model:"音频", doc:"troubleshoot"}) 疑难处理\n'
                  + '  大文件用 from / lines 翻页（默认 400 行）。',
              };
            }
          }
          /*
           * 2026-12-03：参考全文（references/*.md）直接由工具吐回 ——
           * 片厂 agent 的 filmflow_read 走 `fsWithin(片目录)`，插件目录下的 skills/ 它读不到。
           */
          {
            const docKey = String((args && args.doc) || '').trim().toLowerCase();
            if (docKey) {
              const DOCS = {
                audio: { guide: 'sound-writing-guide.md', api: 'api-rules.md', troubleshoot: 'troubleshooting.md' },
              };
              const map = DOCS[family];
              if (!map) throw new Error('这个模型没有参考全文（目前只有音频：doc=guide / api / troubleshoot）');
              const nm = map[docKey];
              if (!nm) throw new Error('doc 只能是 ' + Object.keys(map).join(' / ') + '（音频）');
              const p = join(dirname(fileURLToPath(import.meta.url)), 'skills', 'seed-audio-1-5-pe', 'references', nm);
              let body = '';
              try { body = readFileSync(p, 'utf8'); } catch (e) {
                throw new Error('参考全文读不到（' + p + '）：' + String((e && e.message) || e));
              }
              const all = body.split(/\r?\n/);
              const fromLine = Math.max(1, Number(args && args.from) || 1);
              const want = Math.min(4000, Math.max(1, Number(args && args.lines) || 400));
              const endLine = Math.min(all.length, fromLine - 1 + want);
              const part = all.slice(fromLine - 1, endLine)
                .map((ln, i) => String(fromLine + i).padStart(5) + '| ' + ln)
                .join('\n');
              const more = endLine < all.length
                ? '\n\n==== 还有 ' + (all.length - endLine) + ' 行 ====\n  接着读：filmflow_model_guide({model:"' + raw + '", doc:"' + docKey + '", from:' + (endLine + 1) + '})'
                : '';
              return {
                report: '【' + raw + '】' + nm + '（共 ' + all.length + ' 行，这里是 ' + fromLine + '–' + endLine + ' 行）\n'
                  + '来源：官方 Skill seed-audio-1-5-pe/references/' + nm + '\n\n' + part + more,
              };
            }
          }
          const tail = (args && args.full)
            ? '\n\n==== 说明 ====\n  这个模型没有完整 skill 全文，上面就是全部；画幅/时长/分辨率写进节点参数。'
            :
              '\n\n==== 下一步 ====\n  按这份写法改提示词；画幅/时长/分辨率/声音开关写进节点参数，不要写进正文。'
                + '\n  要步骤化细节（多宫格分镜／参考素材编排／编辑与延长／画面文字）就再调一次带 full: true。';
          return {
            report: '【' + raw + '】提示词写法速查（来自片厂 guides/' + file + '）\n\n'
              + text.slice(0, 12000) + tail,
          };
        },
      });

      /*
       * ★★ `filmflow_craft` —— 分镜判据库（2026-11-25）。
       *
       * 为什么**不走 `reg()`**：`reg()` 会把定义塞进 `AGENT_TOOLS`，而 `AGENT_TOOLS`
       * 是「每部片的 agent 再注册一份绑死本项目的副本」的来源。craft 不针对任何一部片，
       * 进去就会变成：描述尾巴被追加《片名》、execute 被强塞 project 参数、
       * 跨片切换时还会撞上「画布已切到别的片子」那条闸门 ⇒ 白报错。
       * ⇒ 直接 `ctx.tools.register`，只进全局工具表。
       */
      try {
        toolDisposers.push(ctx.tools.register({
          name: 'filmflow_craft',
          description: [
            '查「分镜判据库」：构图、光、色、调度、切点与时长、范例对照。',
            '',
            '**什么时候调**：拆一场戏之前、写「画面内容」之前；或者发现每一格都长一样的时候。',
            '**先读哪几篇**：先看目录，然后至少读 **构图 / 光 / 调度** 三篇（它们决定画面里有什么）；切点与时长、范例对照按需。别只读一篇——只读一篇的收益约等于没读。',
            '不带参数 = 目录；带 `topic` = 那一篇全文；再加 `query` = 只取含这个词的小节。',
            '',
            '**它是什么**：镜头设计层的判据（观众看什么、怎么切、多长），不是提示词规范。',
            '**与用户的分镜稿冲突时照用户的**；只读，不改任何文件。',
          ].join('\n'),
          parameters: params({
            topic: pStr('主题名，例如 "构图" / "光" / "切点与时长" / "范例对照"（不带参数先看目录）'),
            query: pStr('可选：只取包含这个词的小节，例如 "夜"（长文用它省上下文）'),
          }),
          output: { schema: OUT_SCHEMA, render: OUT_RENDER },
          async execute(args) {
            const dir = join(dirname(fileURLToPath(import.meta.url)), 'docs', 'craft');
            return { report: craftReport(dir, String((args && args.topic) || ''), String((args && args.query) || '')) };
          },
        }));
      } catch (e) {
        trace('[工具] filmflow_craft 注册失败: ' + String((e && e.message) || e).slice(0, 160));
      }

      /*
       * ★★ `filmflow_card` —— 读角色库（2026-11-30）。
       *
       * 用户现场：站在角色卡《林》的画布上，agent 却在项目「图片1」里提结构提案 ——
       * 它既不知道这一屏是什么，也没有任何能读这张卡的手段。
       * 项目工具在卡里是被拒的（护栏见 ensureAgentOnce），所以这里给一把**只读**的卡工具：
       * 让 agent 至少能看见"这个人是谁"，而不是瞎猜。
       *
       * 为什么也**不走 `reg()`**：理由同 filmflow_craft —— 它不属于任何一部片，
       * 进 AGENT_TOOLS 就会被绑死项目 + 撞「画布已切到别的片子」那条闸门。
       * 只读：改卡归用户（画布上改），agent 不许代笔。
       */
      try {
        toolDisposers.push(ctx.tools.register({
          name: 'filmflow_card',
          description: [
            '读角色库里的角色卡。角色卡是**全局**的：一个人 = 一张卡 = 一块画布（身份 / 外貌 / 服装 / 性格 + 参考图 + 音色 + 用户自加的节点）。',
            '',
            '**什么时候调**：用户当前站在角色卡的画布上（系统上下文会写明）；用户问"这张卡上写了什么"；要把人物卡里的设定当素材用之前。',
            '**不必调**：在做某部片的时候 —— 那是项目的事，看 `filmflow_board`。',
            '',
            '**只读**。卡的正文由用户在画布上直接改；你不要代改，也不要假装改过。',
            '不带参数 = 当前打开的那张卡；`action:"list"` = 角色库里所有卡。',
          ].join('\n'),
          parameters: params({
            action: pStr('read（默认）= 读一张卡；list = 列出角色库里所有卡'),
            id: pStr('卡 id（不传 = 当前打开的那张）'),
          }),
          output: { schema: OUT_SCHEMA, render: OUT_RENDER },
          async execute(args) {
            return { report: cardReport(String((args && args.action) || 'read'), String((args && args.id) || '')) };
          },
        }));
      } catch (e) {
        trace('[工具] filmflow_card 注册失败: ' + String((e && e.message) || e).slice(0, 160));
      }

      trace('[工具] 已注册 ' + AGENT_TOOLS.length + ' 把：'
        + AGENT_TOOLS.map((d) => String(d && d.name).replace(/^filmflow_/, '')).join(' / '));

      /*
       * ══ 崩溃诊断（2026-12-02）════════════════════════════════════════
       *
       * 用户报「片场已退出 · 后台服务异常退出（code 4294967295）」。翻日志：
       * dsh.log 里 13 次退出，12 次是 `3221226505`（= 0xC0000409，原生 abort），
       * 最后一次是 `4294967295`（= -1，被外部终结）。**都没有任何 JS 栈**，
       * 说明不是普通异常，得先把"死在哪儿 / 死前内存多少"留下来：
       *
       *   ① 未处理拒绝 → 只记一行，**不退出**（DSH 里零星拒绝很常见，不能一见就死）
       *   ② 未捕获异常 → 先记栈，再按 Node 默认走（exit 1），比 -1 好认
       *   ③ 每 5 分钟记一次 rss/heap —— 判断是不是涨上去被 V8 abort 掉的
       */
      try {
        process.on('unhandledRejection', (e) => {
          try { trace('[未处理拒绝] ' + String((e && (e.stack || e.message)) || e).slice(0, 600)); } catch { /* 忽略 */ }
        });
        process.on('uncaughtException', (e) => {
          try { trace('[未捕获异常] ' + String((e && e.stack) || e).slice(0, 1200)); } catch { /* 忽略 */ }
          process.exit(1);
        });
        const memTimer = setInterval(() => {
          try {
            const m = process.memoryUsage();
            trace('[进程] rss=' + Math.round(m.rss / 1048576) + 'MB heap=' + Math.round(m.heapUsed / 1048576)
              + '/' + Math.round(m.heapTotal / 1048576) + 'MB ext=' + Math.round(m.external / 1048576) + 'MB');
          } catch { /* 忽略 */ }
        }, 5 * 60 * 1000);
        if (memTimer.unref) memTimer.unref();
        ctx.effect(() => () => clearInterval(memTimer), 'filmflow: memory heartbeat');
        trace('[诊断] 崩溃留痕已挂上（未捕获异常 / 未处理拒绝 / 5 分钟内存心跳）');
      } catch (e) {
        trace('[诊断] 挂不上：' + String((e && e.message) || e));
      }

      /* 启动后跑一次迁移（读接口不再写盘） */
      setTimeout(() => {
        try {
          for (const r of discoverProjects(roots, explicit)) migrateProjectOnce(r);
        } catch (e) {
          trace('[迁移] 批量失败：' + String((e && e.message) || e));
        }
      }, 1500);

      // 还回去：插件卸载时把这四个工具注销掉
      return () => {
        for (const d of toolDisposers) {
          try {
            if (typeof d === 'function') d();
          } catch (e) {
            trace('[工具] 注销抛了: ' + String((e && e.message) || e));
          }
        }
      };
    }
  } catch (e) {
    trace('注册工具抛出: ' + String((e && e.stack) || e));
  }
}
/* ------------------------------------------------------------------ *
 * ★ 独立版复用出口（2026-10-20）
 *
 * 用户决定：片场要能装在没有 DSH 的机器上。
 * ⇒ 用一个独立进程当"画布 + 数据层"，Agent 用 `dsh --profile headless`（已实测跑通）。
 *
 * 这个独立进程**不重写**任何数据逻辑 —— 它 import 的就是这里的函数。
 * （用户原话：「能从dsh上拿/改的东西就不要自己重头写」。）
 *
 * 注意：本文件被 import 时**没有任何副作用** —— `apply()` 只由 DSH 调用。
 * ------------------------------------------------------------------ */
export {
  discoverProjects,
  buildProject,
  applyEdit,
  projectPageHtml,
  appPageHtml,
  readProposals,
  writeProposals,
  syncNodes,
  readDecl,
  isWritable,
  composeUnitPrompt,
  refreshProgramPrompts,
  syncStylePrompts,
  storyboardRows,
  readRefs,
  writeRefs,
  refsForUnit,
  materialsForUnit,
  attachMaterial,
  detachMaterial,
  refsPayload,
  saveRefElements,
  autoBindRefs,
  requireToken,
  sendJson,
  readBody,
};
/** 独立版启动时设置写令牌（等价于 apply() 里那次生成）。 */
export function setWriteToken(t) {
  WRITE_TOKEN = String(t || '');
}
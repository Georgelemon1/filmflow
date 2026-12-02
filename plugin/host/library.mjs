/**
 * library.mjs —— 全局「人物库」（2026-11-29 重做：从存图改为存**人物卡**）
 *
 * 用户定的单位是「主体」不是「文件」：
 *   一张人物卡 = 名字 + 别名 + 身份 / 外貌 / 服装 / 性格 + 若干参考图 + 一条音色。
 *   复用一张卡 = 一次把一个角色连同它的图、声音、文字装进一部片。
 *
 * 目录（全局，不按项目分）：
 *   %LOCALAPPDATA%\FilmFlow\library\characters\<卡id>\
 *     card.json       名字/字段/图清单/音色/来源
 *     images\01.jpg…
 *     voice\voice.mp3
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync, unlinkSync, rmdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, extname } from 'node:path';

const DATA_HOME = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, 'FilmFlow')
  : (process.env.APPDATA ? join(process.env.APPDATA, 'FilmFlow') : process.cwd());

export const LIB_ROOT = join(DATA_HOME, 'library');
export const CARD_DIR = join(LIB_ROOT, 'characters');
const MEDIA_EXT = /\.(png|jpe?g|webp|gif)$/i;
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|flac)$/i;

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'card';
const sha256 = (abs) => createHash('sha256').update(readFileSync(abs)).digest('hex');
const safeText = (s) => String(s == null ? '' : s).slice(0, 20000);
const ensure = () => { mkdirSync(CARD_DIR, { recursive: true }); };

/**
 * 删文件/删目录（不用 fs.rmSync：这个 Node 上 rmSync 会触发 0xC0000409 硬崩，
 * 2026-11-30 实测——删一张卡里的图直接把宿主进程带走了）。
 */
function removePath(abs) {
  try {
    const st = statSync(abs);
    if (st.isDirectory()) {
      for (const f of readdirSync(abs)) removePath(join(abs, f));
      rmdirSync(abs);
    } else {
      unlinkSync(abs);
    }
  } catch { /* 不存在/被占用都算了 */ }
}

function readCard(dir) {
  try { return JSON.parse(readFileSync(join(dir, 'card.json'), 'utf8')); } catch { return null; }
}

function writeCard(dir, card) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'card.json'), JSON.stringify(card, null, 2) + '\n', 'utf8');
}

/** 列全部人物卡（按更新时间倒序） */
export function listCards() {
  ensure();
  const out = [];
  let ents = [];
  try { ents = readdirSync(CARD_DIR, { withFileTypes: true }); } catch { /* 空库 */ }
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const dir = join(CARD_DIR, e.name);
    const card = readCard(dir);
    if (!card) continue;
    card.id = e.name;
    /* 卡片目录的绝对路径：客户端要拿它当 DSH 工作区（一个人物一条会话，跟项目一样） */
    card.dir = dir;
    out.push(card);
  }
  out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { ok: true, root: CARD_DIR, items: out };
}

/**
 * 新建或更新一张卡。没有 id 时：同名卡直接并进去（避免重复建人）。
 * @param {{id?:string,name?:string,aliases?:any,identity?:string,appearance?:string,costume?:string,personality?:string,from?:object}} p
 */
export function saveCard(p) {
  ensure();
  const name = String((p && p.name) || '').trim() || '未命名';
  let id = String((p && p.id) || '').trim();
  let card = null;
  let dir = '';
  if (id) { dir = join(CARD_DIR, id); card = readCard(dir); }
  if (!card) {
    const same = listCards().items.find((x) => String(x.name || '').trim() === name);
    if (same) { id = same.id; dir = join(CARD_DIR, id); card = readCard(dir); }
  }
  if (!card) {
    id = slug(name) + '-' + Date.now().toString(36);
    dir = join(CARD_DIR, id);
    card = {
      id, name, aliases: [], identity: '', appearance: '', costume: '', personality: '',
      images: [], voice: null, from: (p && p.from) || null, at: new Date().toISOString(),
    };
  }
  for (const k of ['name', 'identity', 'appearance', 'costume', 'personality']) {
    if (p && p[k] !== undefined) card[k] = safeText(p[k]);
  }
  if (p && p.aliases !== undefined) {
    card.aliases = Array.isArray(p.aliases)
      ? p.aliases.map(String).map((s) => s.trim()).filter(Boolean)
      : String(p.aliases || '').split(/[,，、\s]+/).filter(Boolean);
  }
  if (p && p.from) card.from = p.from;
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card };
}

/** 把项目里的图/音频复制进卡片目录（按 sha 去重） */
export function addToCard(id, files) {
  const dir = join(CARD_DIR, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这张卡：' + id);
  const added = [];
  const skipped = [];
  for (const f of files || []) {
    const abs = String((f && f.abs) || '');
    if (!abs || !existsSync(abs)) { skipped.push({ src: abs, why: '文件不存在' }); continue; }
    const isAudio = AUDIO_EXT.test(abs);
    const isImage = MEDIA_EXT.test(abs);
    if (!isAudio && !isImage) { skipped.push({ src: abs, why: '不是图片/音频' }); continue; }
    const sha = sha256(abs);
    if (isImage) {
      card.images = Array.isArray(card.images) ? card.images : [];
      if (card.images.some((x) => x.sha === sha)) { skipped.push({ src: abs, why: '这张图已经在卡里' }); continue; }
      const rel = 'images/' + (f.label ? slug(f.label) + '-' : '') + sha.slice(0, 8) + (extname(abs).toLowerCase() || '.png');
      mkdirSync(join(dir, 'images'), { recursive: true });
      copyFileSync(abs, join(dir, rel));
      const rec = { file: rel, label: String(f.label || ''), sha, at: new Date().toISOString() };
      card.images.push(rec);
      added.push(rec);
    } else {
      if (card.voice && card.voice.sha === sha) { skipped.push({ src: abs, why: '这条音色已经在卡里' }); continue; }
      const rel = 'voice/' + sha.slice(0, 8) + (extname(abs).toLowerCase() || '.mp3');
      mkdirSync(join(dir, 'voice'), { recursive: true });
      copyFileSync(abs, join(dir, rel));
      card.voice = { file: rel, sha, at: new Date().toISOString(), fromProject: String((f.from && f.from.project) || '') };
      added.push(card.voice);
    }
  }
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card, added, skipped };
}

export function deleteCard(id) {
  const dir = join(CARD_DIR, String(id || ''));
  if (!existsSync(dir)) throw new Error('没有这张卡：' + id);
  removePath(dir);
  return { ok: true, removed: String(id) };
}

/** 卡片里的文件绝对路径（图片/音频）；拒绝越界 */
export function cardFilePath(id, rel) {
  const clean = String(rel || '').replace(/\\/g, '/');
  if (!clean || clean.includes('..')) return '';
  const base = join(CARD_DIR, String(id || ''));
  const abs = join(base, ...clean.split('/'));
  if (!abs.startsWith(base)) return '';
  return existsSync(abs) ? abs : '';
}

/** 往卡里加一条文件（图片或音色）。data 是 Buffer。替换音色 = 先删再加。 */
export function addCardFile(id, kind, filename, buf) {
  const dir = join(CARD_DIR, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这张卡：' + id);
  if (!buf || !buf.length) throw new Error('空文件');
  const isVoice = String(kind) === 'voice';
  const sha = createHash('sha256').update(buf).digest('hex');
  const ext = extname(String(filename || '')).toLowerCase() || (isVoice ? '.mp3' : '.png');
  if (isVoice) {
    const rel = 'voice/' + sha.slice(0, 8) + ext;
    mkdirSync(join(dir, 'voice'), { recursive: true });
    writeFileSync(join(dir, rel), buf);
    card.voice = { file: rel, sha, at: new Date().toISOString(), fromProject: '' };
  } else {
    card.images = Array.isArray(card.images) ? card.images : [];
    if (card.images.some((x) => x.sha === sha)) return { ok: true, card, dup: true };
    const rel = 'images/' + sha.slice(0, 8) + ext;
    mkdirSync(join(dir, 'images'), { recursive: true });
    writeFileSync(join(dir, rel), buf);
    card.images.push({ file: rel, label: '', sha, at: new Date().toISOString() });
  }
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card };
}

/** 删卡里的一条图（rel）或整条音色（kind='voice'） */
export function removeCardFile(id, rel, kind) {
  const dir = join(CARD_DIR, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这张卡：' + id);
  if (String(kind) === 'voice') {
    if (card.voice) { try { removePath(join(dir, card.voice.file)); } catch { /* 没了也算删 */ } }
    card.voice = null;
  } else {
    const clean = String(rel || '');
    card.images = (card.images || []).filter((x) => String(x.file) !== clean);
    try { removePath(join(dir, ...clean.split('/'))); } catch { /* 忽略 */ }
  }
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card };
}

/* ────────────────────────────────────────────────────────────────────
 * 卡片上"自己加的节点"（2026-11-30 用户选 B）
 *
 * 一张卡的固定五样是：身份 / 外貌 / 服装 / 性格 + 参考图 + 音色。
 * 用户还可以在这个人下面继续加**人物需要的**节点：
 *   · 文字（随身物 / 口头禅 / 家庭关系 …，自己起名）
 *   · 再来一组参考图（表情参考、服装参考 …）
 *   · 再来一条音色（少年时期 …）
 * 都存进 card.json 的 extras[]，画布把它们当额外的 stages 画出来。
 * ──────────────────────────────────────────────────────────────────── */

/** 读一张卡，读不到就抛。 */
function mustCard(id) {
  const dir = join(CARD_DIR, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这张卡：' + id);
  return { dir, card };
}

/** 找卡片上的一个额外节点。 */
function findExtra(card, nodeId) {
  const list = Array.isArray(card.extras) ? card.extras : [];
  const hit = list.find((x) => String(x.id) === String(nodeId));
  if (!hit) throw new Error('这张卡没有这个节点：' + nodeId);
  return hit;
}

/**
 * 这张卡绑的 Agent 会话 id（2026-11-30 用户：每个人物一条独立的会话，规则跟项目一样）。
 * 项目存在 `.film/session.json`；卡片本身就一个目录，直接写回 card.json。
 */
export function getCardSession(id) {
  const { card } = mustCard(id);
  return String(card.sessionId || '');
}

/** 记下这张卡绑的会话。 */
export function setCardSession(id, sessionId) {
  const { dir, card } = mustCard(id);
  card.sessionId = String(sessionId || '');
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, sessionId: card.sessionId };
}

/** 新建一个额外节点。kind: text | image | audio */
export function addCardNode(id, p) {
  const { dir, card } = mustCard(id);
  const kind = ['text', 'image', 'audio'].includes(String(p && p.kind)) ? String(p.kind) : 'text';
  const title = String((p && p.title) || '').trim() || (kind === 'text' ? '补充' : kind === 'audio' ? '音色' : '参考图');
  card.extras = Array.isArray(card.extras) ? card.extras : [];
  const node = {
    id: 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    title, kind, text: '',
    ...(kind === 'image' ? { images: [] } : {}),
    ...(kind === 'audio' ? { voice: null } : {}),
  };
  card.extras.push(node);
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card, node };
}

/** 删掉一个额外节点（连同它自己的图 / 音）。 */
export function removeCardNode(id, nodeId) {
  const { dir, card } = mustCard(id);
  const node = findExtra(card, nodeId);
  for (const im of node.images || []) { try { removePath(join(dir, ...String(im.file).split('/'))); } catch { /* 忽略 */ } }
  if (node.voice && node.voice.file) { try { removePath(join(dir, ...String(node.voice.file).split('/'))); } catch { /* 忽略 */ } }
  card.extras = (card.extras || []).filter((x) => String(x.id) !== String(nodeId));
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card };
}

/** 改一个额外节点的正文。 */
export function setCardNodeText(id, nodeId, text) {
  const { dir, card } = mustCard(id);
  const node = findExtra(card, nodeId);
  node.text = String(text || '');
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card };
}

/** 往一个额外节点里加文件（image / audio）。 */
export function addCardNodeFile(id, nodeId, kind, filename, buf) {
  const { dir, card } = mustCard(id);
  const node = findExtra(card, nodeId);
  if (!buf || !buf.length) throw new Error('空文件');
  const isAudio = String(kind) === 'audio';
  const sha = createHash('sha256').update(buf).digest('hex');
  const ext = extname(String(filename || '')).toLowerCase() || (isAudio ? '.mp3' : '.png');
  const rel = (isAudio ? 'voice/' : 'images/') + sha.slice(0, 8) + ext;
  mkdirSync(join(dir, isAudio ? 'voice' : 'images'), { recursive: true });
  writeFileSync(join(dir, rel), buf);
  if (isAudio) {
    node.voice = { file: rel, sha, at: new Date().toISOString() };
  } else {
    node.images = Array.isArray(node.images) ? node.images : [];
    if (node.images.some((x) => x.sha === sha)) return { ok: true, card, dup: true };
    node.images.push({ file: rel, label: '', sha, at: new Date().toISOString() });
  }
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card };
}

/** 删一个额外节点里的图（rel）或整条音（kind='audio'）。 */
export function removeCardNodeFile(id, nodeId, rel, kind) {
  const { dir, card } = mustCard(id);
  const node = findExtra(card, nodeId);
  if (String(kind) === 'audio') {
    if (node.voice) { try { removePath(join(dir, node.voice.file)); } catch { /* 忽略 */ } }
    node.voice = null;
  } else {
    const clean = String(rel || '');
    node.images = (node.images || []).filter((x) => String(x.file) !== clean);
    try { removePath(join(dir, ...clean.split('/'))); } catch { /* 忽略 */ }
  }
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card };
}

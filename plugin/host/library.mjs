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

/* ── 卡片正文 = 一个 md（2026-12-08 用户：「库里的交互模式应该和画布上一致」）────────
 *
 * 和项目里的「角色模块」同构：`characters/<id>/角色.md`，文字块 = `## 小节`；
 * card.json 只留名字/别名/来源/图/音这些元数据。老的四个字段卡由 migrateCards() 转过来。
 */
const CARD_TEXT = '角色.md';

/** md → [{title, body, line}]（只认 `##`；其余标题在写入时降成加粗，不在这里处理）。 */
export function parseCardSections(text) {
  const out = [];
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^##\s+(.*)$/);
    if (m) {
      if (cur) out.push(cur);
      cur = { title: m[1].trim(), body: [], line: i + 1 };
      continue;
    }
    if (cur) cur.body.push(lines[i]);
  }
  if (cur) out.push(cur);
  const clean = (s) => {
    const ls = [];
    for (const l of s.body) {
      const m = l.match(/^#{1,6}\s+(.*)$/);
      ls.push(m ? '**' + m[1].trim() + '**' : l);
    }
    return ls.join('\n').trim();
  };
  return out.map((s) => ({ title: s.title, body: clean(s), line: s.line }));
}

/** [{title, body}] → 整份 md（`# 名字` + 每个文字块）。正文里的标题降成加粗，免得打断小节。 */
export function renderCardMd(name, sections) {
  const head = '# ' + (String(name || '').trim() || '未命名');
  const parts = [head];
  for (const s of sections || []) {
    const body = String((s && s.body) || '')
      .split(/\r?\n/)
      .map((l) => {
        const m = l.match(/^#{1,6}\s+(.*)$/);
        return m ? '**' + m[1].trim() + '**' : l;
      })
      .join('\n')
      .trim();
    parts.push('## ' + (String((s && s.title) || '').trim() || '文字块') + '\n\n' + body);
  }
  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** 卡的文字（真源）；老卡还没迁移时用旧字段拼一份（只读、不落盘）。 */
export function cardTextOf(card) {
  if (!card) return '';
  const dir = card.dir || join(CARD_DIR, String(card.id || ''));
  try { return readFileSync(join(dir, CARD_TEXT), 'utf8'); } catch { /* 老卡 */ }
  const parts = ['# ' + String(card.name || '未命名')];
  for (const [t, v] of [['身份', card.identity], ['外貌', card.appearance], ['服装', card.costume], ['性格', card.personality]]) {
    if (String(v || '').trim()) parts.push('## ' + t + '\n\n' + String(v).trim());
  }
  for (const x of Array.isArray(card.extras) ? card.extras : []) {
    if (String(x.kind || 'text') === 'text' && String(x.text || '').trim()) {
      parts.push('## ' + String(x.title || '补充') + '\n\n' + String(x.text).trim());
    }
  }
  return parts.join('\n\n') + '\n';
}

function mustCardDir(id) {
  const dir = join(CARD_DIR, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这张卡：' + id);
  return { dir, card };
}

/** 写整份 md（备份上一版）。 */
export function writeCardText(id, text) {
  const { dir, card } = mustCardDir(id);
  const p = join(dir, CARD_TEXT);
  if (existsSync(p)) { try { copyFileSync(p, p + '.bak'); } catch { /* 备份失败不拦 */ } }
  writeFileSync(p, String(text || ''), 'utf8');
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card, text: String(text || ''), sections: parseCardSections(String(text || '')) };
}

/** 追加一个文字块。 */
export function appendCardSection(id, title) {
  const { dir } = mustCardDir(id);
  const p = join(dir, CARD_TEXT);
  let text = '';
  try { text = readFileSync(p, 'utf8'); } catch { /* 老卡 */ }
  const used = new Set(parseCardSections(text).map((s) => s.title));
  const base = String(title || '新文字块').trim() || '新文字块';
  let name = base;
  for (let i = 2; used.has(name); i++) name = base + '-' + i;
  const out = String(text || '').replace(/\s+$/, '') + '\n\n## ' + name + '\n\n';
  return { ...writeCardText(id, out), section: name };
}

/** 改一个文字块的标题。 */
export function renameCardSection(id, oldTitle, newTitle) {
  const { dir, card } = mustCardDir(id);
  const p = join(dir, CARD_TEXT);
  let text = '';
  try { text = readFileSync(p, 'utf8'); } catch { /* 空 */ }
  const lines = String(text).split(/\r?\n/);
  const from = String(oldTitle || '').trim();
  const to = String(newTitle || '').trim();
  if (!from || !to) throw new Error('原标题和新标题都要给');
  let hit = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^##\s+(.*)$/);
    if (m && m[1].trim() === from) { hit = i; break; }
  }
  if (hit < 0) throw new Error('这个卡里没有标题为「' + from + '」的文字块');
  if (existsSync(p)) { try { copyFileSync(p, p + '.bak'); } catch { /* 忽略 */ } }
  lines[hit] = '## ' + to;
  const out = lines.join('\n');
  writeFileSync(p, out, 'utf8');
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card, sections: parseCardSections(out), before: from, title: to };
}

/** 改一个文字块的正文（按标题或按标题行号定位，和项目里 `## 小节` 一样只动那一段）。 */
export function writeCardSection(id, opts) {
  const { dir, card } = mustCardDir(id);
  const p = join(dir, CARD_TEXT);
  const raw = readFileSync(p, 'utf8');
  const lines = raw.split(/\r?\n/);
  const wantTitle = String((opts && opts.title) || '').trim();
  const wantLine = Number((opts && opts.line) || 0);
  let hit = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^##\s+(.*)$/);
    if (!m) continue;
    if (wantTitle && m[1].trim() === wantTitle) { hit = i; break; }
    if (!wantTitle && wantLine && i + 1 === wantLine) { hit = i; break; }
  }
  if (hit < 0) throw new Error('找不到要改的文字块' + (wantTitle ? '：「' + wantTitle + '」' : '（第 ' + wantLine + ' 行）'));
  let end = lines.length;
  for (let i = hit + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) { end = i; break; }
  }
  const body = String((opts && opts.text) || '').trim();
  const out = lines.slice(0, hit + 1).concat([''], body ? body.split(/\r?\n/) : [''], ['']).concat(lines.slice(end));
  const text = out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') + '\n';
  if (existsSync(p)) { try { copyFileSync(p, p + '.bak'); } catch { /* 忽略 */ } }
  writeFileSync(p, text, 'utf8');
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card, sections: parseCardSections(text) };
}

/**
 * 老卡迁移：四个字段 + 文字类 extras → `角色.md`；图类 extras 并进 images；音类留着。
 * 幂等（已经有 md 的卡跳过）。
 */
export function migrateCards() {
  let changed = 0;
  const items = listCards().items || [];
  for (const card of items) {
    const dir = card.dir;
    if (!dir || existsSync(join(dir, CARD_TEXT))) continue;
    const sections = [];
    for (const [title, key] of [['身份', 'identity'], ['外貌', 'appearance'], ['服装', 'costume'], ['性格', 'personality']]) {
      if (String(card[key] || '').trim()) sections.push({ title, body: String(card[key]).trim() });
    }
    const keep = [];
    for (const x of Array.isArray(card.extras) ? card.extras : []) {
      const kind = String(x.kind || 'text');
      if (kind === 'text') {
        if (String(x.text || '').trim()) sections.push({ title: String(x.title || '补充'), body: String(x.text).trim() });
      } else if (kind === 'image') {
        for (const im of x.images || []) {
          card.images = Array.isArray(card.images) ? card.images : [];
          card.images.push({ file: String(im.file || ''), label: String(x.title || ''), sha: String(im.sha || ''), at: String(im.at || '') });
        }
      } else {
        keep.push(x);
      }
    }
    try {
      copyFileSync(join(dir, 'card.json'), join(dir, 'card.json.bak-model2'));
    } catch { /* 备份失败不拦 */ }
    writeFileSync(join(dir, CARD_TEXT), renderCardMd(card.name, sections), 'utf8');
    for (const k of ['identity', 'appearance', 'costume', 'personality']) delete card[k];
    card.extras = keep;
    card.schema = 2;
    card.updatedAt = new Date().toISOString();
    writeCard(dir, card);
    changed += 1;
  }
  return changed;
}

/**
 * 卡里的「图」= 参考图 `images[]` + 成品图 `outImage`。
 *
 * 2026-12-09 用户截图：「明明有内容啊」——
 * 成品图是这轮加的字段，可列表/报告还只数 `images[]`，于是有图的卡显示「图 0 / 还没有图」。
 * 凡是「这张卡有几张图 / 第一张图是哪张」的判断，一律走这里，别再各数各的。
 */
export function cardPics(card) {
  const out = Array.isArray(card && card.images) ? card.images.slice() : [];
  const o = card && card.outImage;
  if (o && o.file && !out.some((x) => String(x.file) === String(o.file))) out.push(o);
  return out;
}

/** 一张卡的代表图（列表缩略图用）：成品图优先，其次第一张参考图。 */
export function cardCover(card) {
  const o = card && card.outImage;
  if (o && o.file) return o;
  const first = Array.isArray(card && card.images) ? card.images[0] : null;
  return first && first.file ? first : null;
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
    /* 文字 = 角色.md（老卡还没迁移时用字段兜底拼一份，客户端拿到的永远是一个 md） */
    card.text = cardTextOf(card);
    card.sections = parseCardSections(card.text);
    out.push(card);
  }
  out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { ok: true, root: CARD_DIR, items: out };
}

/**
 * 新建或更新一张卡。没有 id 时：同名卡直接并进去（避免重复建人）。
 *
 * 文字是 `角色.md`（2026-12-08 起）。`sections: [{title, body}]` 或 `text`（整份 md）
 * 二选一；两个都没给时保留原文件。
 * @param {{id?:string,name?:string,aliases?:any,sections?:Array,text?:string,from?:object}} p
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
      id, name, aliases: [], images: [], outImage: null, voice: null, voiceRefs: [], extras: [], from: (p && p.from) || null,
      at: new Date().toISOString(), schema: 2,
    };
  }
  if (p && p.name !== undefined) card.name = safeText(p.name) || card.name;
  if (p && p.aliases !== undefined) {
    card.aliases = Array.isArray(p.aliases)
      ? p.aliases.map(String).map((s) => s.trim()).filter(Boolean)
      : String(p.aliases || '').split(/[,，、\s]+/).filter(Boolean);
  }
  if (p && p.from) card.from = p.from;
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);

  /* 文字：显式 sections/text 优先；都没有时，老卡按旧字段补一份（一次性） */
  const mdPath = join(dir, CARD_TEXT);
  if (p && Array.isArray(p.sections)) {
    writeFileSync(mdPath, renderCardMd(card.name, p.sections), 'utf8');
  } else if (p && typeof p.text === 'string') {
    writeFileSync(mdPath, String(p.text), 'utf8');
  } else if (!existsSync(mdPath)) {
    const legacy = [];
    for (const [t, k] of [['身份', 'identity'], ['外貌', 'appearance'], ['服装', 'costume'], ['性格', 'personality']]) {
      if (String(card[k] || '').trim()) legacy.push({ title: t, body: String(card[k]).trim() });
    }
    writeFileSync(mdPath, renderCardMd(card.name, legacy), 'utf8');
  }
  const text = cardTextOf(card);
  return { ok: true, card: { ...card, dir, text, sections: parseCardSections(text) } };
}

/** 把项目里的图/音频复制进卡片目录（按 sha 去重）
 *  files[]：{ abs, label, kind?, from? } —— kind：image（参考图，默认）｜out（成品图）｜audio｜audioRef。
 *  入库时画布上的四摊媒体按 kind 落到卡里对应的四摊，跟卡自己的四个按钮写入同一套字段。 */
export function addToCard(id, files) {
  const dir = join(CARD_DIR, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这张卡：' + id);
  const added = [];
  const skipped = [];
  for (const f of files || []) {
    const abs = String((f && f.abs) || '');
    const hint = String((f && f.kind) || '');
    if (!abs || !existsSync(abs)) { skipped.push({ src: abs, why: '文件不存在' }); continue; }
    const isAudio = hint === 'audio' || hint === 'audioRef' || AUDIO_EXT.test(abs);
    const isImage = MEDIA_EXT.test(abs) && !isAudio;
    if (!isAudio && !isImage) { skipped.push({ src: abs, why: '不是图片/音频' }); continue; }
    const sha = sha256(abs);
    const at = new Date().toISOString();
    const fromProject = String((f.from && f.from.project) || '');
    if (isImage) {
      const isOut = hint === 'out';
      if (isOut) {
        if (card.outImage && card.outImage.sha === sha) { skipped.push({ src: abs, why: '这张成品图已经在卡里' }); continue; }
      } else {
        card.images = Array.isArray(card.images) ? card.images : [];
        if (card.images.some((x) => x.sha === sha)) { skipped.push({ src: abs, why: '这张图已经在卡里' }); continue; }
      }
      const rel = 'images/' + (f.label && !isOut ? slug(f.label) + '-' : '') + sha.slice(0, 8) + (extname(abs).toLowerCase() || '.png');
      mkdirSync(join(dir, 'images'), { recursive: true });
      copyFileSync(abs, join(dir, rel));
      const rec = { file: rel, label: String(f.label || ''), sha, at, fromProject };
      if (isOut) card.outImage = rec;
      else card.images.push(rec);
      added.push(rec);
    } else {
      card.voiceRefs = Array.isArray(card.voiceRefs) ? card.voiceRefs : [];
      if (card.voice && card.voice.sha === sha) { skipped.push({ src: abs, why: '这条音色已经在卡里' }); continue; }
      if (card.voiceRefs.some((x) => x.sha === sha)) { skipped.push({ src: abs, why: '这条参考音频已经在卡里' }); continue; }
      const rel = 'voice/' + sha.slice(0, 8) + (extname(abs).toLowerCase() || '.mp3');
      mkdirSync(join(dir, 'voice'), { recursive: true });
      copyFileSync(abs, join(dir, rel));
      const rec = { file: rel, sha, at, fromProject };
      /*
       * 第一条音频当「音色」（latest），后面的进 voiceRefs（参考音频）——
       * 跟画布上的音频节点一样：一条成品音色 + 任意多条参考音频。
       */
      if (!card.voice) card.voice = rec;
      else card.voiceRefs.push(rec);
      added.push(rec);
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

/**
 * 这张卡里还有谁在用同一个文件（删文件前查一下，免得删掉别人还在用的）。
 * 卡的媒体分四摊：参考图 images / 成品图 outImage / 音色 voice / 参考音频 voiceRefs。
 */
function fileUsers(card, file) {
  const f = String(file || '');
  const users = [];
  if ((card.images || []).some((x) => String(x.file) === f)) users.push('image');
  if (card.outImage && String(card.outImage.file) === f) users.push('outImage');
  if (card.voice && String(card.voice.file) === f) users.push('voice');
  if ((card.voiceRefs || []).some((x) => String(x.file) === f)) users.push('voiceRef');
  for (const x of card.extras || []) {
    if ((x.images || []).some((im) => String(im.file) === f)) users.push('extra');
    if (x.voice && String(x.voice.file) === f) users.push('extra');
  }
  return users;
}

/** 从磁盘删掉卡里的一个文件 —— 还有别人在用就留着。 */
function dropCardFile(dir, card, file) {
  const clean = String(file || '');
  if (!clean || fileUsers(card, clean).length) return;
  try { removePath(join(dir, ...clean.split('/'))); } catch { /* 没了也算删 */ }
}

/**
 * 往卡里加一条文件（参考图 / 成品图 / 音色 / 参考音频）。data 是 Buffer。
 *
 * **四个动作跟画布上的媒体节点一一对应**（2026-12-09 用户：库里的角色模块，操作逻辑和代码
 * 都要跟画布上的角色模块接近）：
 *   image     → 参考图（`images[]`，跟节点的 mediaImages 同构）
 *   outImage  → 成品图（`outImage`，跟节点的 media.latest 同构）
 *   voice     → 音色（`voice`，跟音频节点的 media.latest 同构）
 *   voiceRef  → 参考音频（`voiceRefs[]`，跟音频节点的 media.refAudios 同构）
 */
export function addCardFile(id, kind, filename, buf) {
  const dir = join(CARD_DIR, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这张卡：' + id);
  if (!buf || !buf.length) throw new Error('空文件');
  const k = String(kind || 'image');
  const isVoice = k === 'voice';
  const isVoiceRef = k === 'voiceRef';
  const isOut = k === 'outImage';
  const sha = createHash('sha256').update(buf).digest('hex');
  const ext = extname(String(filename || '')).toLowerCase() || (isVoice || isVoiceRef ? '.mp3' : '.png');
  const rec = { file: (isVoice || isVoiceRef ? 'voice/' : 'images/') + sha.slice(0, 8) + ext, sha, at: new Date().toISOString(), fromProject: '' };
  if (isVoice || isVoiceRef) {
    card.voiceRefs = Array.isArray(card.voiceRefs) ? card.voiceRefs : [];
    if (card.voice && card.voice.sha === sha) return { ok: true, card, dup: true };
    if (card.voiceRefs.some((x) => x.sha === sha)) return { ok: true, card, dup: true };
    mkdirSync(join(dir, 'voice'), { recursive: true });
    writeFileSync(join(dir, rec.file), buf);
    /* 第一条音频默认当音色（卡里总得有个人声），后来的进参考音频 */
    if (isVoice) card.voice = rec;
    else if (!card.voice) card.voice = rec;
    else card.voiceRefs.push(rec);
  } else if (isOut) {
    if (card.outImage && card.outImage.sha === sha) return { ok: true, card, dup: true };
    mkdirSync(join(dir, 'images'), { recursive: true });
    writeFileSync(join(dir, rec.file), buf);
    card.outImage = rec;
  } else {
    card.images = Array.isArray(card.images) ? card.images : [];
    if (card.images.some((x) => x.sha === sha)) return { ok: true, card, dup: true };
    mkdirSync(join(dir, 'images'), { recursive: true });
    writeFileSync(join(dir, rec.file), buf);
    card.images.push({ ...rec, label: '' });
  }
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card };
}

/** 删卡里的一条媒体。kind：image（按 file 删参考图）｜outImage｜voice｜voiceRef。 */
export function removeCardFile(id, rel, kind) {
  const dir = join(CARD_DIR, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这张卡：' + id);
  const k = String(kind || 'image');
  const clean = String(rel || '');
  card.voiceRefs = Array.isArray(card.voiceRefs) ? card.voiceRefs : [];
  if (k === 'voice') {
    const f = card.voice ? String(card.voice.file) : '';
    card.voice = null;
    dropCardFile(dir, card, f);
  } else if (k === 'voiceRef') {
    card.voiceRefs = card.voiceRefs.filter((x) => String(x.file) !== clean);
    dropCardFile(dir, card, clean);
  } else if (k === 'outImage') {
    const f = card.outImage ? String(card.outImage.file) : '';
    card.outImage = null;
    dropCardFile(dir, card, f);
  } else {
    card.images = (card.images || []).filter((x) => String(x.file) !== clean);
    dropCardFile(dir, card, clean);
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

/* ══════════════════════════════════════════════════════════════════════
 * 画风库（2026-12-09 用户：「在素材库里面再建一个画风库，机制与角色库基本相同」）
 *
 * 一套画风 = 名字 + 一段口径（文字）+ 若干参考图。目录：
 *   %LOCALAPPDATA%\FilmFlow\library\styles\<卡id>\
 *     card.json     名字 / 图清单 / 来源
 *     画风.md       口径正文（跟片里的「口径」节点同构：就是一段话）
 *     images\…
 * ══════════════════════════════════════════════════════════════════════ */
export const STYLE_DIR = join(LIB_ROOT, 'styles');
const STYLE_TEXT = '画风.md';
const ensureStyles = () => { mkdirSync(STYLE_DIR, { recursive: true }); };

/** 卡里的文件路径（只许 images/ 下，防目录穿越）。 */
export function styleFilePath(id, f) {
  const dir = join(STYLE_DIR, String(id || ''));
  const rel = String(f || '').replace(/\\/g, '/');
  if (!rel || rel.includes('..') || rel.startsWith('/')) return null;
  const abs = join(dir, ...rel.split('/'));
  return existsSync(abs) ? abs : null;
}

export function styleTextOf(card) {
  const id = String((card && card.id) || '');
  try { return readFileSync(join(STYLE_DIR, id, STYLE_TEXT), 'utf8'); } catch { return String((card && card.text) || ''); }
}

export function writeStyleText(id, text) {
  const dir = join(STYLE_DIR, String(id || ''));
  if (!existsSync(join(dir, 'card.json'))) throw new Error('没有这套画风：' + id);
  writeFileSync(join(dir, STYLE_TEXT), String(text || ''), 'utf8');
  const card = readCard(dir);
  if (card) { card.updatedAt = new Date().toISOString(); writeCard(dir, card); }
  return { ok: true, text: String(text || '') };
}

/** 列全部画风卡（按更新时间倒序）。 */
export function listStyles() {
  ensureStyles();
  const out = [];
  let ents = [];
  try { ents = readdirSync(STYLE_DIR, { withFileTypes: true }); } catch { /* 空库 */ }
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const dir = join(STYLE_DIR, e.name);
    const card = readCard(dir);
    if (!card) continue;
    card.id = e.name;
    card.dir = dir;
    card.text = styleTextOf(card);
    out.push(card);
  }
  out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { ok: true, root: STYLE_DIR, items: out };
}

/** 新建 / 更新一套画风（同名并进去，跟角色卡一致）。 */
export function saveStyle(p) {
  ensureStyles();
  const name = String((p && p.name) || '').trim() || '未命名';
  let id = String((p && p.id) || '').trim();
  let card = null;
  let dir = '';
  if (id) { dir = join(STYLE_DIR, id); card = readCard(dir); }
  if (!card) {
    const same = listStyles().items.find((x) => String(x.name || '').trim() === name);
    if (same) { id = same.id; dir = join(STYLE_DIR, id); card = readCard(dir); }
  }
  if (!card) {
    id = slug(name) + '-' + Date.now().toString(36);
    dir = join(STYLE_DIR, id);
    card = { id, name, images: [], from: (p && p.from) || null, at: new Date().toISOString() };
  }
  if (p && p.name !== undefined) card.name = safeText(p.name) || card.name;
  if (p && p.from) card.from = p.from;
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  if (p && typeof p.text === 'string') writeFileSync(join(dir, STYLE_TEXT), String(p.text), 'utf8');
  else if (!existsSync(join(dir, STYLE_TEXT))) writeFileSync(join(dir, STYLE_TEXT), '', 'utf8');
  return { ok: true, card: { ...card, dir, text: styleTextOf(card) } };
}

/** 把图复制进这套画风（按 sha 去重）。 */
export function addStyleFiles(id, files) {
  const dir = join(STYLE_DIR, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这套画风：' + id);
  const added = [];
  const skipped = [];
  const imgs = Array.isArray(card.images) ? card.images : (card.images = []);
  for (const f of files || []) {
    const abs = String((f && f.abs) || '');
    if (!abs || !existsSync(abs)) { skipped.push({ src: abs, why: '文件不存在' }); continue; }
    if (!MEDIA_EXT.test(abs)) { skipped.push({ src: abs, why: '不是图片' }); continue; }
    const sha = sha256(abs);
    if (imgs.some((x) => x.sha === sha)) { skipped.push({ src: abs, why: '这张图已经在里面' }); continue; }
    const ext = (extname(abs) || '.png').toLowerCase();
    const name = sha.slice(0, 8) + ext;
    mkdirSync(join(dir, 'images'), { recursive: true });
    copyFileSync(abs, join(dir, 'images', name));
    const rec = { file: 'images/' + name, sha, at: new Date().toISOString(), from: (f && f.from) || null };
    imgs.push(rec);
    added.push(rec);
  }
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, added: added.length, skipped, card };
}

/** 删掉卡里的一张图。 */
export function removeStyleFile(id, rel) {
  const dir = join(STYLE_DIR, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这套画风：' + id);
  const clean = String(rel || '');
  card.images = (card.images || []).filter((x) => String(x.file) !== clean);
  try { removePath(join(dir, ...clean.split('/'))); } catch { /* 忽略 */ }
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card };
}

/** 删一整套画风。 */
export function deleteStyle(id) {
  const dir = join(STYLE_DIR, String(id || ''));
  if (!existsSync(join(dir, 'card.json'))) throw new Error('没有这套画风：' + id);
  removePath(dir);
  return { ok: true };
}

/* ══════════════════════════════════════════════════════════════════════
 * 场景库 / 道具库（2026-12-10 用户：「可以」—— 跟角色库、画风库同级）
 *
 * 跟画风库同一套形态（名字 + 一段说明 + 若干参考图），只是分目录、文字文件不同：
 *   %LOCALAPPDATA%\FilmFlow\library\scenes\<id>\   card.json + 场景.md + images/
 *   %LOCALAPPDATA%\FilmFlow\library\props\<id>\    card.json + 道具.md + images/
 * ══════════════════════════════════════════════════════════════════════ */

const SUBJECT_LIBS = {
  scene: { root: join(LIB_ROOT, 'scenes'), text: '场景.md', label: '场景' },
  prop: { root: join(LIB_ROOT, 'props'), text: '道具.md', label: '道具' },
};

function subjectLib(kind) {
  const hit = SUBJECT_LIBS[String(kind || '')];
  if (!hit) throw new Error('不认识的库：' + kind + '（只有 scene / prop）');
  return hit;
}

export function subjectFilePath(kind, id, f) {
  const lib = subjectLib(kind);
  const dir = join(lib.root, String(id || ''));
  const rel = String(f || '').replace(/\\/g, '/');
  if (!rel || rel.includes('..') || rel.startsWith('/')) return null;
  const abs = join(dir, ...rel.split('/'));
  return existsSync(abs) ? abs : null;
}

export function subjectTextOf(kind, card) {
  const lib = subjectLib(kind);
  const id = String((card && card.id) || '');
  try { return readFileSync(join(lib.root, id, lib.text), 'utf8'); } catch { return String((card && card.text) || ''); }
}

export function writeSubjectText(kind, id, text) {
  const lib = subjectLib(kind);
  const dir = join(lib.root, String(id || ''));
  if (!existsSync(join(dir, 'card.json'))) throw new Error('没有这个' + lib.label + '：' + id);
  writeFileSync(join(dir, lib.text), String(text || ''), 'utf8');
  const card = readCard(dir);
  if (card) { card.updatedAt = new Date().toISOString(); writeCard(dir, card); }
  return { ok: true, text: String(text || '') };
}

/** 列全部（按更新时间倒序）。 */
export function listSubjects(kind) {
  const lib = subjectLib(kind);
  mkdirSync(lib.root, { recursive: true });
  const out = [];
  let ents = [];
  try { ents = readdirSync(lib.root, { withFileTypes: true }); } catch { /* 空库 */ }
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const dir = join(lib.root, e.name);
    const card = readCard(dir);
    if (!card) continue;
    card.id = e.name;
    card.dir = dir;
    card.text = subjectTextOf(kind, card);
    out.push(card);
  }
  out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { ok: true, root: lib.root, items: out };
}

/** 新建 / 更新（同名并进去，跟角色卡/画风卡一致）。 */
export function saveSubject(kind, p) {
  const lib = subjectLib(kind);
  mkdirSync(lib.root, { recursive: true });
  const name = String((p && p.name) || '').trim() || ('未命名' + lib.label);
  let id = String((p && p.id) || '').trim();
  let card = null;
  let dir = '';
  if (id) { dir = join(lib.root, id); card = readCard(dir); }
  if (!card) {
    const same = listSubjects(kind).items.find((x) => String(x.name || '').trim() === name);
    if (same) { id = same.id; dir = join(lib.root, id); card = readCard(dir); }
  }
  if (!card) {
    id = slug(name) + '-' + Date.now().toString(36);
    dir = join(lib.root, id);
    card = { id, name, images: [], from: (p && p.from) || null, at: new Date().toISOString() };
  }
  if (p && p.name !== undefined) card.name = safeText(p.name) || card.name;
  if (p && p.from) card.from = p.from;
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  const textFile = join(dir, lib.text);
  if (p && typeof p.text === 'string') writeFileSync(textFile, String(p.text), 'utf8');
  else if (!existsSync(textFile)) writeFileSync(textFile, '', 'utf8');
  return { ok: true, card: { ...card, dir, text: subjectTextOf(kind, card) } };
}

/** 把图复制进来（按 sha 去重）。 */
export function addSubjectFiles(kind, id, files) {
  const lib = subjectLib(kind);
  const dir = join(lib.root, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这个' + lib.label + '：' + id);
  const added = [];
  const skipped = [];
  const imgs = Array.isArray(card.images) ? card.images : (card.images = []);
  for (const f of files || []) {
    const abs = String((f && f.abs) || '');
    if (!abs || !existsSync(abs)) { skipped.push({ src: abs, why: '文件不存在' }); continue; }
    if (!MEDIA_EXT.test(abs)) { skipped.push({ src: abs, why: '不是图片' }); continue; }
    const sha = sha256(abs);
    if (imgs.some((x) => x.sha === sha)) { skipped.push({ src: abs, why: '这张图已经在里面' }); continue; }
    const ext = (extname(abs) || '.png').toLowerCase();
    const name = sha.slice(0, 8) + ext;
    mkdirSync(join(dir, 'images'), { recursive: true });
    copyFileSync(abs, join(dir, 'images', name));
    const rec = { file: 'images/' + name, sha, at: new Date().toISOString(), from: (f && f.from) || null };
    imgs.push(rec);
    added.push(rec);
  }
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, added: added.length, skipped, card };
}

/** 删掉一张图。 */
export function removeSubjectFile(kind, id, rel) {
  const lib = subjectLib(kind);
  const dir = join(lib.root, String(id || ''));
  const card = readCard(dir);
  if (!card) throw new Error('没有这个' + lib.label + '：' + id);
  const clean = String(rel || '');
  card.images = (card.images || []).filter((x) => String(x.file) !== clean);
  try { removePath(join(dir, ...clean.split('/'))); } catch { /* 忽略 */ }
  card.updatedAt = new Date().toISOString();
  writeCard(dir, card);
  return { ok: true, card };
}

export function deleteSubject(kind, id) {
  const lib = subjectLib(kind);
  const dir = join(lib.root, String(id || ''));
  if (!existsSync(join(dir, 'card.json'))) throw new Error('没有这个' + lib.label + '：' + id);
  removePath(dir);
  return { ok: true };
}

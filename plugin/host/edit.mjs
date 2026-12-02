/**
 * 剪辑节点（2026-11-30）—— 时间轴数据 + ffmpeg 渲染。
 *
 * 设计口径（用户 2026-11-30 定）：
 *   · 分镜表行序 × 生成单元 × 素材，**不需要任何分析**，点一下导入就成一条时间轴；
 *   · 一半单元只有一个镜：单镜单元直接落轨，**只拆多镜单元**（按镜数均分，标 est）；
 *   · 拆镜不切文件：只记 in/out（帧号/秒），渲染时现取；
 *   · 顺序锁定：剪辑不许改顺序，顺序的真源永远是分镜表；
 *   · 剪辑是合成工具，**不暴露给 agent**（没有工具入口，只有画布上的按钮）。
 *
 * 数据：`.film/timeline.json`（可删了重建）
 * 产物：`cut/preview.mp4`（中间版）、`cut/cache/*.mp4`（片段缓存，随便删）
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, unlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

export const EDIT_FILE = join('.film', 'timeline.json');
export const CUT_DIR = 'cut';
const PROBE_CACHE_FILE = join('.film', 'edit-probe.json');

/** 允许的媒体扩展名（视频才进主轨）。 */
const VIDEO_RE = /\.(mp4|mov|m4v|webm|mkv)$/i;

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

/** 读时间轴；坏文件当空（不炸画布）。 */
export function readTimeline(root) {
  const p = join(root, EDIT_FILE);
  if (!existsSync(p)) return null;
  try {
    const j = JSON.parse(readFileSync(p, 'utf8'));
    if (!j || !Array.isArray(j.clips)) return null;
    return j;
  } catch {
    return null;
  }
}

/** 写时间轴（先临时文件再改名）。 */
export function writeTimeline(root, data) {
  const p = join(root, EDIT_FILE);
  mkdirSync(dirname(p), { recursive: true });
  const body = {
    version: 1,
    at: new Date().toISOString(),
    fps: Number(data.fps) || 24,
    size: Array.isArray(data.size) ? data.size : [1920, 1080],
    clips: Array.isArray(data.clips) ? data.clips : [],
    /* 定版记录只增不改（v1、v2…）——重写时间轴不能把它抹掉 */
    versions: Array.isArray(data.versions) ? data.versions : [],
  };
  const tmp = p + '.tmp';
  writeFileSync(tmp, JSON.stringify(body, null, 2) + '\n', 'utf8');
  writeFileSync(p, readFileSync(tmp));
  try { unlinkSync(tmp); } catch { /* 忽略 */ }
  return body;
}

/* ── 时长探测 ──────────────────────────────────────────────────────────── */

const PROBE_MEM = new Map(); // abs|mtime|size → seconds
const AUDIO_MEM = new Map(); // abs|mtime|size → 有没有音轨

/**
 * 这条素材自带音轨吗（AI 生成的片段通常没有）。
 *
 * ⚠ 必须用 **异步** spawn：这里在渲染循环里被调用，同一个进程里还有别的
 * spawn 子进程的句柄在收尾。混用 spawnSync + 异步 spawn，2026-11-30 实测
 * 会把内嵌 DSH 服务打崩（进程直接消失，日志无栈）—— 所以渲染路径里一个
 * spawnSync 都不许出现。
 */
async function hasAudioStream(abs, st) {
  const key = abs + '|' + (st ? st.mtimeMs : 0) + '|' + (st ? st.size : 0);
  if (AUDIO_MEM.has(key)) return AUDIO_MEM.get(key);
  let yes = false;
  try {
    const r = await run(FFPROBE, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', abs]);
    yes = String(r.out || '').trim().startsWith('audio');
  } catch { /* 探不到就当没有 */ }
  AUDIO_MEM.set(key, yes);
  return yes;
}

function probeCacheLoad(root) {
  const p = join(root, PROBE_CACHE_FILE);
  if (!existsSync(p)) return {};
  try { return JSON.parse(readFileSync(p, 'utf8')) || {}; } catch { return {}; }
}

let probeDirty = false;
function probeCacheSave(root, data) {
  try {
    const p = join(root, PROBE_CACHE_FILE);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(data, null, 2) + '\n', 'utf8');
  } catch { /* 缓存写不进去不影响功能 */ }
}

/**
 * 一个素材多长（秒）。
 *
 * 用 ffprobe 读容器时长，结果按「路径+mtime+大小」缓存 —— 同一个文件重算一百次
 * 也只探一次。探不到返回 0（调用方据此标「探不到时长」，不要假装知道）。
 */
export function probeSeconds(root, src, cache) {
  const abs = join(root, ...String(src).split('/'));
  let st;
  try { st = statSync(abs); } catch { return 0; }
  const key = abs + '|' + st.mtimeMs + '|' + st.size;
  if (PROBE_MEM.has(key)) return PROBE_MEM.get(key);
  const c = cache || (cache = probeCacheLoad(root));
  if (c[key] != null) { PROBE_MEM.set(key, Number(c[key]) || 0); return Number(c[key]) || 0; }
  let sec = 0;
  try {
    const r = spawnSync(FFPROBE, [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', abs,
    ], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
    const v = parseFloat(String(r.stdout || '').trim());
    if (Number.isFinite(v) && v > 0) sec = Math.round(v * 1000) / 1000;
  } catch { /* 探不到就 0 */ }
  PROBE_MEM.set(key, sec);
  c[key] = sec;
  probeDirty = true;
  return sec;
}

/**
 * 用户从本地拖/选进来的视频：落到 `素材/`，探好时长返回。
 *
 * 命名单调：`<原名>-<时间戳>.mp4` —— 重名不覆盖（素材是不可再生的东西）。
 */
export function saveLocalVideo(root, name, buf) {
  const raw = String(name || 'clip.mp4');
  const m = /\.([A-Za-z0-9]{2,5})$/.exec(raw);
  const ext = (m ? m[1] : 'mp4').toLowerCase();
  if (!/^(mp4|mov|m4v|webm|mkv)$/.test(ext)) return { ok: false, error: '只收视频（mp4/mov/m4v/webm/mkv）' };
  const base = raw.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40) || 'clip';
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const rel = '素材/' + base + '-' + stamp + '.' + ext;
  const abs = join(root, ...rel.split('/'));
  try {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, buf);
  } catch (e) {
    return { ok: false, error: '写不进去：' + String((e && e.message) || e) };
  }
  const cache = probeCacheLoad(root);
  const sec = probeSeconds(root, rel, cache);
  flushProbeCache(root, cache);
  if (!(sec > 0)) return { ok: false, error: '文件写进去了，但探不到时长（可能不是完整视频）' };
  return { ok: true, src: rel, seconds: sec, bytes: buf.length };
}

/** 批量探时长（客户端换素材后用）：{ src: 秒 }。探不到的给 0。 */
export function probeSrcs(root, list) {
  const cache = probeCacheLoad(root);
  const out = {};
  for (const rel of (Array.isArray(list) ? list : [])) {
    const s = String(rel || '');
    if (!s) continue;
    out[s] = probeSeconds(root, s, cache);
  }
  flushProbeCache(root, cache);
  return out;
}

export function flushProbeCache(root, cache) {
  if (!probeDirty || !cache) return;
  probeCacheSave(root, cache);
  probeDirty = false;
}

/* ── 导入：分镜行 × 生成单元 × 素材 → 一条时间轴 ──────────────────────── */

/** 把 state 里某一部片的工序树摊成「有表格的分镜工序」（可能有多张表，取第一张有镜号的）。 */
function storyboardStageOf(project) {
  let found = null;
  const walk = (n) => {
    if (!n || found) return;
    const doc = n && n.doc;
    if (doc && doc.kind === 'table' && Array.isArray(doc.groups)) {
      const rows = [];
      for (const g of doc.groups) for (const r of (g.rows || [])) rows.push(r);
      if (rows.some((r) => String((r && r.no) || '').trim())) { found = { node: n, rows }; return; }
    }
    for (const c of (n.children || [])) walk(c);
  };
  for (const s of (project.stages || [])) walk(s);
  return found;
}

/**
 * 构建（或重建）时间轴。
 *
 * 规则（都是用户定的，别在这里加"聪明"）：
 *   ① 行序 = 分镜表行序，一分不差；
 *   ② 单镜单元 → 一块完整素材；
 *   ③ 多镜单元（covers 里 K 个镜）→ 按 K 均分，切点标 `est`（可拖）；
 *   ④ 没单元 / 没素材 → 占位块（missing），不猜、不补；
 *   ⑤ 已有时间轴里 `cutSrc==='manual'` 且 src 没变的段 → **原样保留**（人拖过的切点不再均分）。
 */
export function buildTimeline(root, project, prev) {
  const found = storyboardStageOf(project);
  if (!found) return { ok: false, error: '这部片没有可分镜的表格工序' };
  const stage = found.node;
  const rows = found.rows.map((r) => String((r && r.no) || '').trim()).filter(Boolean);
  const units = Array.isArray(stage.units) ? stage.units : [];
  const present = new Set(rows);
  /* 单元 → 它在表里实际盖住的行（顺序按 covers 自己的顺序） */
  const coverOf = new Map();
  for (const u of units) {
    const covers = (u.covers || []).map(String).filter((no) => present.has(no));
    if (covers.length) coverOf.set(String(u.id), covers);
  }
  const unitByNo = new Map();
  for (const [id, covers] of coverOf) for (const no of covers) unitByNo.set(no, id);

  const cache = probeCacheLoad(root);
  const prevByRow = new Map();
  for (const c of ((prev && prev.clips) || [])) if (c && c.row) prevByRow.set(String(c.row), c);

  const clips = [];
  for (const no of rows) {
    const uid = unitByNo.get(no) || '';
    const u = uid ? units.find((x) => String(x.id) === uid) : null;
    const asset = u && u.asset && u.asset.src ? u.asset : null;
    const src = asset && VIDEO_RE.test(String(asset.src)) ? String(asset.src) : '';
    if (!u) {
      clips.push({ row: no, unit: '', missing: 'no-unit', dur: 0, in: 0, out: 0 });
      continue;
    }
    if (!src) {
      clips.push({ row: no, unit: uid, missing: asset ? 'not-video' : 'no-media', dur: 0, in: 0, out: 0 });
      continue;
    }
    const covers = coverOf.get(uid) || [no];
    const k = covers.length;
    const idx = Math.max(0, covers.indexOf(no));
    const dur = probeSeconds(root, src, cache);
    if (!(dur > 0)) {
      clips.push({ row: no, unit: uid, src, missing: 'unprobed', dur: 0, in: 0, out: 0 });
      continue;
    }
    const fpsT = Number(prev && prev.fps) || 24;
    const qf = (x) => Math.round(Number(x) * fpsT) / fpsT;
    const p = prevByRow.get(no);
    const keep = p && String(p.src || '') === src
      && String(p.cutSrc || '') === 'manual'
      && Number.isFinite(Number(p.in)) && Number.isFinite(Number(p.out));
    let i0, i1;
    if (keep) { i0 = Number(p.in); i1 = Number(p.out); }
    else if (k > 1) { i0 = (dur * idx) / k; i1 = (dur * (idx + 1)) / k; }
    else { i0 = 0; i1 = dur; }
    /*
     * 量化到整帧：视频只有帧，音频却有采样 —— 两边必须落在同一套时间点上。
     * 还要**按素材实际剩余帧数封顶**：qf 四舍五入可能把出点推到素材末尾之外，
     * 那几帧根本不存在，渲染时就会少帧（2026-12-01 实测 43 段少了 7 帧）。
     */
    i0 = qf(i0);
    i1 = qf(i1);
    const availFrames = Math.max(1, Math.floor((dur - i0) * fpsT + 1e-6));
    const wantFrames = Math.max(1, Math.round((i1 - i0) * fpsT));
    if (wantFrames > availFrames) i1 = i0 + availFrames / fpsT;
    if (!(i1 > i0)) i1 = i0 + 1 / fpsT;
    clips.push({
      row: no,
      unit: uid,
      src,
      dur,
      in: Math.round(i0 * 1000) / 1000,
      out: Math.round(i1 * 1000) / 1000,
      cutSrc: keep ? 'manual' : (k > 1 ? 'est' : 'single'),
      /* 「不用这段」是人的意思，重新导入时不能丢（哪怕素材换了也还是不用） */
      ...(p && p.skip ? { skip: true } : {}),
      shot: String(u.shot || '').slice(0, 40),
      /* 拆镜要用：这条素材里有几个镜、本段是第几个（换素材后按同样比例重算 in/out） */
      k,
      idx,
      /* 同一个单元的其它尝试：画布上可"换素材"（用户 2026-11-30 定的四个微调之一） */
      alts: (Array.isArray(u.assets) ? u.assets : [])
        .filter((a) => a && VIDEO_RE.test(String(a.src || '')) && String(a.src) !== src)
        .slice(0, 8)
        .map((a) => ({ src: String(a.src), at: String(a.at || '') })),
    });
  }
  flushProbeCache(root, cache);
  /*
   * 共用切点：两个相邻片段来自同一条素材时，那条缝是**同一个切点**。
   * 重建时要保证两边对齐 —— 否则「左边重算均分、右边保留手动」会让
   * 时间轴上凭空多出或少掉一段（这曾是剪错片子的根因）。
   * 以**手动的那一侧**为准。
   */
  for (let i = 0; i + 1 < clips.length; i++) {
    const a = clips[i];
    const b = clips[i + 1];
    if (a.missing || b.missing) continue;
    if (String(a.src) !== String(b.src)) continue;
    let bound = null;
    if (b.cutSrc === 'manual') bound = b.in;
    else if (a.cutSrc === 'manual') bound = a.out;
    if (bound == null) continue;
    bound = Math.max(0.02, Math.min(Number(a.dur) - 0.02, Number(bound)));
    a.out = Math.round(bound * 1000) / 1000;
    b.in = Math.round(bound * 1000) / 1000;
    /* 这条缝被人定过了 ⇒ 两边都不再是「估计」 */
    a.cutSrc = 'manual';
    b.cutSrc = 'manual';
  }
  const total = clips.reduce((a, c) => a + (c.missing ? 0 : Math.max(0, c.out - c.in)), 0);
  return {
    ok: true,
    fps: (prev && Number(prev.fps)) || 24,
    size: (prev && Array.isArray(prev.size) && prev.size.length === 2) ? prev.size : [1920, 1080],
    clips,
    total: Math.round(total * 1000) / 1000,
    missingCount: clips.filter((c) => c.missing).length,
    splitCount: clips.filter((c) => c.cutSrc === 'est').length,
  };
}

/* ── 渲染 ──────────────────────────────────────────────────────────────── */

function run(cmd, args, control) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true });
    } catch (e) {
      resolve({ code: -1, out: '', err: String((e && e.message) || e) });
      return;
    }
    if (control && control.children) control.children.add(child);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); if (err.length > 20000) err = err.slice(-10000); });
    const done = (r) => { if (control && control.children) control.children.delete(child); resolve(r); };
    child.on('error', (e) => done({ code: -1, out, err: String((e && e.message) || e) }));
    child.on('close', (code) => done({ code: code == null ? -1 : code, out, err }));
  });
}

/** 一次出片的控制柄：调用方拿它取消（客户端点「停止」）。 */
export function makeRenderControl() {
  const children = new Set();
  const state = { aborted: false };
  return {
    signal: state,
    children,
    abort() {
      state.aborted = true;
      for (const c of children) { try { c.kill(); } catch { /* 已经死了 */ } }
    },
  };
}

/* 视频段的编码参数。声音不在这里：视频段一律 -an，音频另外走 PCM（见 renderTimeline）。 */
const SEG_OPTS = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];

/**
 * 出片：每段先渲成缓存片段（片段 key 由「源+入出点+规格」哈希决定），再无损 concat。
 *
 * 分片的意义：改一段只重跑那一段。全片 concat 是毫秒级。
 * 输出到 `cut/preview.mp4`；定版由调用方另存（本函数不管版本）。
 */
export async function renderTimeline(root, data, onProgress = () => {}, control = null) {
  const aborted = () => !!(control && control.signal && control.signal.aborted);
  /* 被 kill 的子进程会回非 0：这里要先认「是用户停的」，别报成渲染失败 */
  const bail = () => (aborted() ? { ok: false, cancelled: true, error: '已停止' } : null);
  const fps = Number(data.fps) || 24;
  const [W, H] = (Array.isArray(data.size) && data.size.length === 2) ? data.size.map(Number) : [1920, 1080];
  const clips = (data.clips || []).filter((c) => c && !c.missing && !c.skip && c.src);
  if (!clips.length) return { ok: false, error: '时间轴里没有可渲染的片段' };
  const cutAbs = join(root, CUT_DIR);
  const cacheAbs = join(cutAbs, 'cache');
  mkdirSync(cacheAbs, { recursive: true });
  const listLines = [];
  const audioLines = [];
  let made = 0;
  let reused = 0;
  let audioMade = 0;
  const skipped = [];
  for (let i = 0; i < clips.length; i++) {
    if (aborted()) return { ok: false, cancelled: true, error: '已停止' };
    const c = clips[i];
    const absSrc = join(root, ...String(c.src).split('/'));
    /* 素材中途被删/挪走：跳过这一段继续出片，别让整片失败 */
    if (!existsSync(absSrc)) {
      skipped.push({ row: c.row, src: c.src, why: '文件不在了' });
      onProgress({ phase: 'skip', i: i + 1, n: clips.length, row: c.row, why: '缺文件' });
      continue;
    }
    let st;
    try { st = statSync(absSrc); } catch { st = { mtimeMs: 0, size: 0 }; }
    /*
     * 时长**量化到整帧**：视频只能按帧存在，音频却能精确到采样。
     * 不量化的话 43 段各差半帧，成片会比时间轴短/长半秒（2026-12-01 实测：
     * 每段 AAC 时代多 0.47s、PCM 时代少 0.48s，根都在这里）。
     * 现在两边都用同一个 durArg = 整帧数 / fps，音画天然等长。
     */
    const durFrames = Math.max(1, Math.round((Number(c.out) - Number(c.in)) * fps));
    const durArg = durFrames / fps;
    const base = createHash('sha1')
      .update([c.src, st.size, Math.round(st.mtimeMs), Number(c.in).toFixed(3), Number(c.out).toFixed(3), fps, W, H, durFrames].join('|'))
      .digest('hex').slice(0, 16);

    /* ── 视频段：不带音轨（-an）→ 后面 concat 只拼画面 ── */
    const seg = join(cacheAbs, base + '.mp4');
    if (existsSync(seg) && statSync(seg).size > 1024) {
      reused += 1;
    } else {
      const vf = 'fps=' + fps + ',scale=' + W + ':' + H + ':force_original_aspect_ratio=decrease,'
        + 'pad=' + W + ':' + H + ':(ow-iw)/2:(oh-ih)/2,setsar=1';
      const r = await run(FFMPEG, [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-ss', String(Number(c.in).toFixed(3)), '-i', absSrc,
        '-vf', vf + ',setpts=PTS-STARTPTS',
        '-frames:v', String(durFrames), '-an', ...SEG_OPTS, seg,
      ], control);
      const b1 = bail();
      if (b1) return b1;
      if (r.code !== 0 || !existsSync(seg)) {
        return { ok: false, error: '第 ' + c.row + ' 段渲染失败：' + String(r.err || '').slice(-400) };
      }
      made += 1;
    }

    /*
     * ── 音频段：一律 PCM（48k / s16 / stereo），长度**精确等于** durArg ──
     *
     * 为什么不用每段 AAC：AAC 每段有约 11ms 的帧间填充，43 段累加就是 0.47 秒，
     * 接上旁白就是音画不同步（2026-11-30 实测）。PCM 拼完只在最后编一次 AAC。
     */
    const wav = join(cacheAbs, 'a_' + base + '.wav');
    if (existsSync(wav) && statSync(wav).size > 1024) {
      /* 音频段也吃缓存 */
    } else {
      const hasA = await hasAudioStream(absSrc, st);
      const args = hasA
        ? ['-hide_banner', '-loglevel', 'error', '-y',
          '-ss', String(Number(c.in).toFixed(3)), '-i', absSrc,
          '-t', String(durArg.toFixed(3)),
          '-vn', '-af', 'aresample=48000,apad', '-ac', '2', '-c:a', 'pcm_s16le', wav]
        : ['-hide_banner', '-loglevel', 'error', '-y',
          '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
          '-t', String(durArg.toFixed(3)),
          '-c:a', 'pcm_s16le', wav];
      const ra = await run(FFMPEG, args, control);
      const b2 = bail();
      if (b2) return b2;
      if (ra.code !== 0 || !existsSync(wav)) {
        return { ok: false, error: '第 ' + c.row + ' 段音频失败：' + String(ra.err || '').slice(-300) };
      }
      audioMade += 1;
    }
    audioLines.push("file '" + resolve(wav).replace(/\\/g, '/').replace(/'/g, "'\\''") + "'");
    listLines.push("file '" + resolve(seg).replace(/\\/g, '/').replace(/'/g, "'\\''") + "'");
    onProgress({ phase: 'seg', i: i + 1, n: clips.length, row: c.row, made, reused, audioMade });
  }

  /* ── 画面拼接（无损）── */
  const listAbs = resolve(cacheAbs, '_v_' + createHash('sha1').update(listLines.join('\n')).digest('hex').slice(0, 12) + '.txt');
  writeFileSync(listAbs, listLines.join('\n') + '\n', 'utf8');
  const videoAbs = resolve(cacheAbs, '_video.mp4');
  const r2 = await run(FFMPEG, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'concat', '-safe', '0', '-i', listAbs,
    '-c', 'copy', '-movflags', '+faststart', videoAbs,
  ], control);
  const b3 = bail();
  if (b3) return b3;
  if (r2.code !== 0 || !existsSync(videoAbs)) {
    return { ok: false, error: '画面拼接失败：' + String(r2.err || '').slice(-400) };
  }

  /* ── 声音拼接（PCM 无损）── */
  const alistAbs = resolve(cacheAbs, '_a_' + createHash('sha1').update(audioLines.join('\n')).digest('hex').slice(0, 12) + '.txt');
  writeFileSync(alistAbs, audioLines.join('\n') + '\n', 'utf8');
  const audioAbs = resolve(cacheAbs, '_audio.wav');
  const r3 = await run(FFMPEG, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'concat', '-safe', '0', '-i', alistAbs,
    '-c', 'copy', audioAbs,
  ], control);
  const b4 = bail();
  if (b4) return b4;
  if (r3.code !== 0 || !existsSync(audioAbs)) {
    return { ok: false, error: '声音拼接失败：' + String(r3.err || '').slice(-400) };
  }

  /* ── 合成：画面 copy + 声音只编一次 AAC ── */
  const outAbs = resolve(cutAbs, 'preview.mp4');
  const r4 = await run(FFMPEG, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', videoAbs, '-i', audioAbs,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-shortest', '-movflags', '+faststart', outAbs,
  ], control);
  const b5 = bail();
  if (b5) return b5;
  if (r4.code !== 0 || !existsSync(outAbs)) {
    return { ok: false, error: '合成失败：' + String(r4.err || '').slice(-400) };
  }

  const total = clips.reduce((a, c) => a + Math.max(1, Math.round((Number(c.out) - Number(c.in)) * fps)) / fps, 0);
  return {
    ok: true,
    out: CUT_DIR + '/preview.mp4',
    bytes: statSync(outAbs).size,
    seconds: Math.round(total * 1000) / 1000,
    made,
    reused,
    audioMade,
    skipped,
  };
}


/* ── 导出 EDL（要精剪就进 Resolve / Premiere，那边认这个）─────────────── */

const pad2 = (n) => String(Math.max(0, Math.floor(n))).padStart(2, '0');

/** 秒 → 非丢帧时码 HH:MM:SS:FF */
function timecode(sec, fps) {
  const f = Math.max(1, Math.round(fps));
  const total = Math.round(Math.max(0, sec) * f);
  const ff = total % f;
  const s = Math.floor(total / f);
  return pad2(Math.floor(s / 3600)) + ':' + pad2(Math.floor((s % 3600) / 60)) + ':' + pad2(s % 60) + ':' + pad2(ff);
}

/**
 * 把时间轴导成 CMX 3600 EDL → `cut/preview.edl`。
 *
 * 为什么要有：片厂只做装配；真要逐帧精剪、调色、加转场，还是得进 NLE。
 * 开源剪辑工具（auto-editor / video-use）都留了这个出口，我们照做 —— 这是
 * 「剪辑在片厂里是合成工具」这条定位的兜底：切不动的地方，交出去。
 */
export function exportEdl(root, data) {
  const fps = Number(data && data.fps) || 24;
  const clips = ((data && data.clips) || []).filter((c) => c && !c.missing && !c.skip && c.src);
  if (!clips.length) return { ok: false, error: '时间轴里没有可导出的片段' };
  const lines = [];
  lines.push('TITLE: filmflow');
  lines.push('FCM: NON-DROP FRAME');
  lines.push('');
  let rec = 0;
  clips.forEach((c, i) => {
    const len = Math.max(0.04, Number(c.out) - Number(c.in));
    const base = String(c.src).split('/').pop();
    const name = base.replace(/[^A-Za-z0-9_.\-]+/g, '_').slice(0, 32);
    lines.push(
      String(i + 1).padStart(3, '0') + '  ' + (name + ' '.repeat(32)).slice(0, 32)
      + ' V     C        '
      + timecode(Number(c.in), fps) + ' ' + timecode(Number(c.out), fps) + ' '
      + timecode(rec, fps) + ' ' + timecode(rec + len, fps),
    );
    lines.push('* FROM CLIP NAME: ' + base);
    if (c.row) lines.push('* 镜号: ' + String(c.row));
    rec += len;
  });
  lines.push('');
  const abs = join(root, CUT_DIR, 'preview.edl');
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, lines.join('\n'), 'utf8');
  return { ok: true, file: CUT_DIR + '/preview.edl', clips: clips.length, seconds: Math.round(rec * 1000) / 1000 };
}

/**
 * 媒体生成服务：资产库 + 任务队列。
 *
 * 分工：
 *   pippit.js  —— 只讲协议（提交/查询/下载）
 *   本文件     —— 排队、轮询、落盘、记资产、报状态
 *   index.js   —— 只做路由（读请求、调这里、回 JSON）
 *
 * 两条用户定的硬规矩（2026-10-22）：
 *   1. **程序不能自己发起生成** —— 只有画布上的按钮（带写令牌）能调 `startJob`；
 *      agent 只能改 `media.prompt`，碰不到这里。
 *   2. **所有产物进素材库**，画布节点只显示"该节点最新的一条"。
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, readdirSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { openSync, readSync, closeSync } from 'node:fs';
import * as ark from './ark.js';

import {
  DEFAULT_BASE,
  IMAGE_MODELS,
  VIDEO_MODELS,
  submit,
  query,
  getThreadAssets,
  download,
  getCredit,
} from './pippit.js';

const ASSETS_FILE = '.film/assets.json';
  /* 用户自己放进来的素材目录（上传的图/音频都在这；2026-11-15 起并入素材库列表） */
  const MATERIAL_DIR = '素材';
const ASSETS_DIR = '.film/assets';

/** 运行中的任务（内存）。进程重启后这里会空，`assets.json` 里已完成的不会丢。 */
const jobs = new Map();

/**
 * 建一个媒体服务实例。
 * @param opts `{ readKey: () => string, trace: (m: string) => void, baseUrl?: string, concurrency?: number }`
 * @returns 服务对象
 */
/* ============================================================ *
 * 额外模型（2026-11-09）：Seedream 5.5 这类「官方还没上架 / 想先试」的模型，
 * 写进 models.json 就能出现在画布下拉里，不用改代码、不用重启（刷新页面即可）。
 *
 * 文件位置：%LOCALAPPDATA%\FilmFlow\models.json
 * 格式：{ "image": { "<模型 id>": { "label": "显示名", "tiers": ["1K","2K"] } }, "video": {…} }
 * 想先留位但别上架：给那条加 "enabled": false。
 * ============================================================ */
const EXTRA_MODELS_FILE = join(process.env.LOCALAPPDATA || process.env.HOME || '.', 'FilmFlow', 'models.json');

/** 读额外模型文件（坏文件当空，不炸）。 */
const readExtraModels = () => {
  try {
    if (!existsSync(EXTRA_MODELS_FILE)) return {};
    const j = JSON.parse(readFileSync(EXTRA_MODELS_FILE, 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch { return {}; }
};

/** 第一次访问时把模板写出来，方便用户知道去哪加。 */
const ensureExtraModelsFile = () => {
  try {
    if (existsSync(EXTRA_MODELS_FILE)) return;
    mkdirSync(dirname(EXTRA_MODELS_FILE), { recursive: true });
    writeFileSync(EXTRA_MODELS_FILE, JSON.stringify({
      _note: "额外生成模型。上架后把 id 填进 image / video 里即可，刷新页面生效；想先留位但不上架就加 enabled:false。",
      image: {
        "doubao-seedream-5-5-261028": { enabled: true, label: "Seedream 5.5", tiers: ["1K", "2K"] },
      },
      video: {},
    }, null, 2) + '\n', 'utf8');
  } catch { /* 写不了就算了 */ }
};

/** 合并：内置表 + models.json（跳过 _ 开头、enabled:false 的条目）。 */
const mergeModels = (base, kind) => {
  ensureExtraModelsFile();
  const extra = readExtraModels()[kind];
  if (!extra || typeof extra !== 'object') return base;
  const out = { ...base };
  for (const [id, spec] of Object.entries(extra)) {
    if (!id || id.startsWith('_')) continue;
    if (!spec || typeof spec !== 'object' || spec.enabled === false) continue;
    const clean = { ...spec };
    delete clean.enabled;
    out[id] = { ...(out[id] || {}), ...clean };
  }
  return out;
};

/** 每次调用都重新读：改完 models.json 刷页面就能看到新模型。 */
const arkModels = (kind) => (kind === 'video' ? mergeModels(ark.VIDEO_MODELS, 'video') : mergeModels(ark.IMAGE_MODELS, 'image'));

export function createMediaService(opts) {
  const trace = (opts && opts.trace) || (() => {});
  const readKey = (opts && opts.readKey) || (() => '');
  /** 火山方舟的 key（与 pippit 分开读，互不影响） */
  const readArkKey = (opts && opts.readArkKey) || (() => '');
  /** 豆包语音的 key（音频生成用；和 Ark key 不是同一把） */
  const readSpeechKey = (opts && opts.readSpeechKey) || (() => '');
  const baseUrl = (opts && opts.baseUrl) || DEFAULT_BASE;
  const maxParallel = Number((opts && opts.concurrency) || 1);   // 默认串行，稳且省额度

  /* ── 资产库 ─────────────────────────────────────────────── */

  /** 读 assets.json（坏文件当空，不炸）。 */
  const readAssets = (root) => {
    const p = join(root, ASSETS_FILE);
    if (!existsSync(p)) return { version: 1, items: [] };
    try {
      const j = JSON.parse(readFileSync(p, 'utf8'));
      return { version: 1, items: Array.isArray(j.items) ? j.items : [] };
    } catch {
      return { version: 1, items: [] };
    }
  };

  /** 写 assets.json（**先写临时文件再改名**，避免半截文件）。 */
  const writeAssets = (root, data) => {
    const p = join(root, ASSETS_FILE);
    mkdirSync(dirname(p), { recursive: true });
    const tmp = p + '.tmp';
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    writeFileSync(p, readFileSync(tmp));
    try { writeFileSync(tmp, ''); } catch { /* 忽略 */ }
  };

  /** 提示词 + 参数的短指纹：用来判重（同一句话同一组参数，不该再花第二次钱）。 */
  const promptHashOf = (prompt, params) => {
    try {
      return 'p_' + createHash('sha1').update(String(prompt || '') + '|' + JSON.stringify(params || {})).digest('hex').slice(0, 10);
    } catch { return ''; }
  };

  /**
   * 某节点最新的一条素材。
   * @param items 资产数组
   * @param nodeKey 节点 key
   * @returns 最新一条或 null
   */
  const latestOf = (items, nodeKey) => {
    let best = null;
    for (const a of items) {
      if (String(a.node) !== String(nodeKey)) continue;
      if (!best || String(a.at) > String(best.at)) best = a;
    }
    return best;
  };

  /**
   * 给项目里所有媒体节点补上 `media.latest`（state 用）。
   * @param root 片子根
   * @param stages 节点树（会被就地改）
   */
  const attachLatest = (root, stages) => {
    const { items } = readAssets(root);
    /*
     * ★ 2026-11-13 修「换成品图没反应」。
     *
     * 现场：用户在预览框点「成品图」→ 宿主把 `.film/media.json[key].latest` 写好了（200 返回），
     * 但画布上一点变化都没有 —— 因为 state 的 `media.latest` **只从 assets.json 算**
     * （`latestOf(items, key)`），手放的那张图根本没人读。
     * ⇒ 这里把 media.json 里 manual 的那条也纳入，取 `at` 更新的那个。
     *
     * ★ 2026-12-08 用户定规则：「无论是在画布上生成的，还是我从本地挂上去的，只展示最新的。」
     * 候选 = 生成成品（assets.json）＋ 手选的当前图（media.json.latest）＋ 挂上去的图
     * （media.json.images[]），取**真实时间**最大的那个。
     * legacy 条目要用**文件 mtime**：旧数据导入时 `at` 被写成了"导入那一刻"，
     * 直接比时间会把很久以前挂的图排到新成品后面（唐老板的围裙三视图就是被这么盖掉的）。
     */
    let manualMap = {};
    try { manualMap = JSON.parse(readFileSync(join(root, '.film', 'media.json'), 'utf8')) || {}; } catch { manualMap = {}; }
    const normRel = (s) => String(s || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    const fileMs = (rel) => {
      try { return statSync(join(root, normRel(rel))).mtimeMs || 0; } catch { return 0; }
    };
    const atMs = (rec) => {
      const t = Date.parse(String((rec && rec.at) || ''));
      const ms = Number.isFinite(t) ? t : 0;
      if (rec && String(rec.by || '') === 'legacy') {
        const f = fileMs(rec.src);
        if (f) return f;
      }
      return ms;
    };
    const newestOf = (cands) => {
      let best = null;
      let bestMs = -1;
      for (const c of cands) {
        if (!c || !c.src) continue;
        const ms = atMs(c);
        if (ms > bestMs) { best = c; bestMs = ms; }
      }
      return best;
    };
    const walk = (n) => {
      if (n && n.kind === 'media') {
        const rec = manualMap[String(n.key)];
        const gen = latestOf(items, n.key);
        const man = rec && rec.latest && rec.latest.src ? { ...rec.latest, ref: false } : null;
        const refs = (rec && Array.isArray(rec.images) ? rec.images : [])
          .map((im) => (typeof im === 'string' ? { src: im, by: 'legacy' } : im))
          .filter((im) => im && im.src)
          .map((im) => ({ ...im, ref: true }));
        const pick = newestOf([gen, man, ...refs].filter(Boolean));
        n.media = { ...(n.media || {}), latest: pick || null, status: (jobs.get(jobId(root, n.key)) || {}).status || 'idle' };
        const job = jobs.get(jobId(root, n.key));
        if (job) n.media.status = job.status, n.media.progress = job.progress || '';
      }
      for (const c of n.children || []) walk(c);
    };
    for (const s of stages || []) walk(s);
  };

  /* ── 队列 ──────────────────────────────────────────────── */

  const jobId = (root, key) => String(root).toLowerCase() + '#' + String(key);

  /**
   * 当前**正在跑**的任务数。
   * ⚠ 只数 running，**不能数 queued** —— 第一版这里把 queued 也算了，
   * 于是新任务一进来就把并发占满、pump() 立刻 return，任务永远排队不动（实测死锁）。
   */
  const runningCount = () => {
    let n = 0;
    for (const j of jobs.values()) if (j.status === 'running') n += 1;
    return n;
  };

/**
 * 本地图片 → `data:image/...;base64,...`。
 *
 * 为什么不用本地 http 地址：Ark 在公网侧取图，127.0.0.1 它够不着。
 * 官方限制：单图 ≤30MB、请求体 ≤64MB（大文件别用 base64）——所以这里自己先拦一道。
 */
const REF_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif',
};
function inlineImageUrl(root, rel) {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('..')) throw new Error('参考图路径不合法：' + rel);
  const abs = join(root, ...clean.split('/'));
  if (!existsSync(abs)) throw new Error('参考图不见了：' + clean + '（重新绑定一下）');
  const st = statSync(abs);
  if (st.size > 12 * 1024 * 1024) {
    throw new Error('参考图太大（' + (st.size / 1048576).toFixed(1) + 'MB，上限 12MB）：' + clean + '，先压缩再绑');
  }
  const mime = REF_MIME[extname(abs).toLowerCase()] || 'image/png';
  return 'data:' + mime + ';base64,' + readFileSync(abs).toString('base64');
}

/**
 * 参考音频 → data URL（2026-11-15，音色参考用）。
 * 和图片一样：方舟在公网侧取不到 127.0.0.1，本地文件必须内联。
 * @param root 片子根
 * @param rel 片目录内的相对路径
 * @returns {string} data URL；文件不存在/太大时抛错（错误信息要说清怎么修）
 */
/**
 * 参考视频 / 编辑源视频 → data URL（2026-12-02）。
 * 和图片/音频一样必须内联：方舟在公网侧取不到 127.0.0.1。
 * 官方限制：单文件 ≤200MB，但请求体 ≤64MB ⇒ 这里按 base64 膨胀 4/3 反算，卡 40MB。
 */
function inlineVideoUrl(root, rel) {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('..')) throw new Error('参考视频路径不合法：' + rel);
  const abs = join(root, ...clean.split('/'));
  if (!existsSync(abs)) throw new Error('参考视频不见了：' + clean + '（重新选一次）');
  const st = statSync(abs);
  if (st.size > 40 * 1024 * 1024) {
    throw new Error('参考视频太大（' + (st.size / 1048576).toFixed(1) + 'MB，内联上限 40MB）：' + clean + '，先压小或换一条');
  }
  const VT = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };
  const mime = VT[extname(abs).toLowerCase()] || 'video/mp4';
  return 'data:' + mime + ';base64,' + readFileSync(abs).toString('base64');
}

function inlineAudioUrl(root, rel) {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('..')) throw new Error('参考音频路径不合法：' + rel);
  const abs = join(root, ...clean.split('/'));
  if (!existsSync(abs)) throw new Error('参考音频不见了：' + clean + '（重新放一次）');
  const st = statSync(abs);
  if (st.size > 20 * 1024 * 1024) {
    throw new Error('参考音频太大（' + (st.size / 1048576).toFixed(1) + 'MB，上限 20MB）：' + clean + '，先压小再放');
  }
  const AUDIO_MIME = {
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
    '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.opus': 'audio/opus',
  };
  const mime = AUDIO_MIME[extname(abs).toLowerCase()] || 'audio/mpeg';
  return 'data:' + mime + ';base64,' + readFileSync(abs).toString('base64');
}

/**
 * Seed Audio 1.5 的参考音频（2026-12-02 实测）。
 *
 * 方舟这条线对 data URL 的子类型**只认 wav / mp3**，而且 mp3 必须写成 `audio/mp3`：
 *   `data:audio/mpeg;…` → 400 InvalidParameter.UnsupportedAudioFormat
 * 所以这里单独一个转换函数，别和上面那条（给视频用的）混。
 * @param root 片子根
 * @param rel 相对路径
 * @returns data URL
 */
function inlineAudioRef15(root, rel) {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('..')) throw new Error('参考音频路径不合法：' + rel);
  const ext = extname(clean).toLowerCase();
  if (ext !== '.mp3' && ext !== '.wav') {
    throw new Error('参考音频只收 mp3 / wav（方舟限制），这段是 ' + (ext || '无扩展名') + '：' + clean);
  }
  const abs = join(root, ...clean.split('/'));
  if (!existsSync(abs)) throw new Error('参考音频不见了：' + clean + '（重新放一次）');
  const st = statSync(abs);
  if (st.size > 20 * 1024 * 1024) {
    throw new Error('参考音频太大（' + (st.size / 1048576).toFixed(1) + 'MB，上限 20MB）：' + clean + '，先压小再放');
  }
  return 'data:' + (ext === '.wav' ? 'audio/wav' : 'audio/mp3') + ';base64,' + readFileSync(abs).toString('base64');
}

  /**
   * 执行一个任务（内部）：提交 → 轮询 → 下载 → 记资产。
   *
   * **两个 provider**（2026-10-26 起默认火山直连）：
   *   · `ark`    —— 火山方舟，参数精确、可关水印、返回 seed/usage
   *   · `pippit` —— 小云雀，保留但默认不再走（除非没有 ARK key 或显式指定）
   * @param job 任务对象
   * @param node 节点（含 media 配置）
   * @param root 片子根
   */
  const runJob = async (job, node, root) => {
    const media = node.media || {};
    const type = String(media.type || 'image');
    const arkKey = typeof readArkKey === 'function' ? readArkKey() : '';
    const pippitKey = readKey();
    /*
     * 用户 2026-10-28：「火山的 api 定死」——媒体生成只走火山方舟，
     * 没有 key 就明确报错，不再静默退回小云雀（模型选项也会对不上）。
     * `FILMFLOW_PROVIDER=pippit` 只留作开发逃生口。
     */
    const provider = process.env.FILMFLOW_PROVIDER === 'pippit' ? 'pippit' : 'ark';
    job.provider = provider;

    const prompt = String(media.prompt || '').trim() || String(node.promptFallback || '').trim();
    if (!prompt) throw new Error('这个节点还没有提示词：先在节点上填，或让 agent 填');

    if (provider === 'ark') {
      if (!arkKey) throw new Error('还没配置火山方舟 API Key（凭据文件里要有 ARK_API_KEY）');
      job.status = 'running';
      saveJobs();
      job.startedAt = new Date().toISOString();

      /*
       * 音频生成（豆包语音《音频生成》，2026-10-28 接入）。
       * 与图/视频不同：同步返回 base64（或 2 小时有效的 url），没有任务轮询。
       */
      if (type === 'audio') {
        /* 音频线（2026-12-02 用户定：**只上架** Seed Audio 1.5，其余实现留着不暴露）：
         *   seed-audio-1.5 → 方舟（ARK_API_KEY，ark-…），端点 /contents/generations，产物 wav
         *   seed-audio-1.0 / seed-tts-3.0 → 豆包语音（SPEECH_API_KEY，UUID），产物 mp3（菜单里不再出现）
         * 混用会 401/45000030 —— 别图省事统一成一把。 */
        const isArkAudio = !!ark.AUDIO15_MODELS[String(media.model || '')];
        const speechKey = readSpeechKey() || arkKey;
        const useKey = isArkAudio ? arkKey : speechKey;
        if (!useKey) throw new Error(isArkAudio ? '还没配置火山方舟 API Key（ARK_API_KEY）' : '还没配置豆包语音 API Key（凭据文件里要有 SPEECH_API_KEY）');
        const fmt = isArkAudio ? 'wav' : 'mp3';
        /*
         * 参考音频（2026-12-02）：音频节点和图片节点同构 —— 节点里那几段"参考音频"
         * 就是这次生成的输入，按 data URL 内联进 content（role=reference_audio）。
         * 只有方舟那条线支持；豆包语音的 1.0 没有这个参数，带了会被它忽略/报错，所以不外传。
         */
        const refPaths = (Array.isArray(media.refAudios) ? media.refAudios : []).map(String).filter(Boolean).slice(0, 3);
        let audioRefs = [];
        if (isArkAudio && refPaths.length) {
          audioRefs = refPaths.map((p) => inlineAudioRef15(root, p));
          trace('[媒体] 音频参考 ' + audioRefs.length + ' 段随任务提交（' + node.title + '）');
        }
        job.progress = '生成中…';
        /* ⚠ 别把 service 的 baseUrl 传进去：那个是**小云雀**的域名（pippit.js 的 DEFAULT_BASE），
         * 传了方舟的请求就会打到 xyq.jianying.com（实测 200 + 一张 HTML 页面）。
         * 方舟的地址由 ark.js 自己的 DEFAULT_BASE 决定。 */
        const r = await ark.generateAudio({ ak: useKey, model: media.model, prompt, format: fmt, audioRefs });
        const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
        const rel = join(ASSETS_DIR, String(node.key || 'misc'), stamp + '-1.' + fmt).replace(/\\/g, '/');
        const abs = join(root, ...rel.split('/'));
        mkdirSync(dirname(abs), { recursive: true });
        let bytes = 0;
        if (r.audioB64) {
          const buf = Buffer.from(r.audioB64, 'base64');
          writeFileSync(abs, buf);
          bytes = buf.length;
        } else if (r.url) {
          const dl = await ark.download(r.url, abs);
          bytes = dl.bytes;
        }
        const dataA = readAssets(root);
        const idA = 'a_' + createHash('sha1').update(rel).digest('hex').slice(0, 10);
        const itemA = {
          id: idA,
          node: String(node.key || ''),
          nodeTitle: String(node.title || ''),
          type: 'audio',
          src: rel,
          bytes,
          provider: 'ark',
          model: String(media.model || 'seed-audio-1.0'),
          params: {
            format: fmt,
            duration: r.duration || 0,
            originalDuration: r.originalDuration || 0,
          },
          prompt,
          at: new Date().toISOString(),
          star: false,
          taskId: '',
          /* 2026-11-05：素材库要能收敛（采用/废弃）、判重、挂角色名 */
          kind: 'output',
          state: 'candidate',
          role: null,
          promptHash: promptHashOf(prompt, { model: media.model || 'seed-audio-1.0', format: fmt }),
        };
        dataA.items.push(itemA);
        writeAssets(root, dataA);
        job.assets = [idA];
        job.status = 'done';
        saveJobs();
        job.finishedAt = new Date().toISOString();
        job.progress = '完成（1 个）';
        saveJobs();
        job.durationSec = r.duration || 0;
        trace('[媒体] 完成(ark/audio) ' + node.title + '：' + Math.round(bytes / 1024) + ' KB，'
          + (r.duration ? r.duration.toFixed(1) + 's' : '时长未知'));
        usage(root, {
          node: String(node.key || ''), title: String(node.title || ''), type: 'audio',
          model: String(media.model || 'seed-audio-1.0'), status: 'done', count: 1,
          provider: 'ark', tokens: null,
        });
        return;
      }

      let urls = [];
      if (type === 'video') {
        /* 参考图：本地文件 → base64 data URL（Ark 在公网侧取不到 127.0.0.1） */
        const refImages = (Array.isArray(media.imageUrls) ? media.imageUrls : [])
          .map((p) => inlineImageUrl(root, p));
        if (refImages.length) trace('[媒体] 参考图 ' + refImages.length + ' 张随任务提交（' + node.title + '）');
        /*
         * 音色参考音频（2026-11-15）：本地音频同样要内联成 data URL（方舟取不到 127.0.0.1），
         * 并且按 skill 的限额挡一道：≤10 段、总时长 ≤30s（时长拿不到就只挡段数，交给方舟报错）。
         */
        const refAudios = [];
        for (const p of (Array.isArray(media.audioUrls) ? media.audioUrls : []).slice(0, 10)) {
          const u = inlineAudioUrl(root, p);
          if (!u) continue;
          refAudios.push(u);
          if (refAudios.length >= 10) break;
        }
        if (refAudios.length) trace('[媒体] 音色参考音频 ' + refAudios.length + ' 段随任务提交（' + node.title + '）');
        /* 参考视频 / 编辑源视频（2026-12-02）：同样内联；≤10 段 */
        const refVideos = [];
        for (const p of (Array.isArray(media.videoUrls) ? media.videoUrls : []).slice(0, 10)) {
          const u = inlineVideoUrl(root, p);
          if (!u) continue;
          refVideos.push(u);
        }
        if (refVideos.length) trace('[媒体] 参考视频 ' + refVideos.length + ' 段随任务提交（' + node.title + '）' + (media.taskType ? '｜' + media.taskType : ''));
        const sub = await ark.submitVideo({
          ak: arkKey,
          model: media.model,
          prompt,
          imageUrls: refImages,
          audioUrls: refAudios,
          videoUrls: refVideos,
          durationSec: media.durationSec,
          ratio: media.ratio,
          resolution: media.resolution,
          generateAudio: media.generateAudio,
          watermark: media.watermark === true,
        });
        job.taskId = sub.taskId;
        saveJobs();
        trace('[媒体] 已提交(ark) ' + node.title + ' task=' + sub.taskId);
        const deadline = Date.now() + 30 * 60 * 1000;
        while (Date.now() < deadline) {
          if (job.canceled) throw new Error('已取消');
          await new Promise((r) => setTimeout(r, 5000));
          /*
           * ★ 2026-11-15 修「点了一次生成，最后失败：连不上方舟：fetch failed」。
           *
           * 现场：任务**已经提交成功**（task=cgt-…），2 分钟后一次轮询遇到网络抖动，
           * `fetch failed` 直接把整个任务判失败、产物也没下载 ⇒ 用户看到"没生成"。
           * 任务本身在方舟那边可能已经跑完 —— 丢的只是我们这边的轮询。
           * 现在：轮询容错，连续 6 次（约 30 秒）都连不上才判失败；中间成功一次就清零。
           */
          let q = null;
          let netFails = 0;
          for (;;) {
            try {
              q = await ark.queryVideo({ ak: arkKey, taskId: job.taskId });
              netFails = 0;
              break;
            } catch (e) {
              const msg = String((e && e.message) || e);
              const transient = /fetch failed|NETWORK|ECONN|EAI_AGAIN|ETIMEDOUT|socket/i.test(msg);
              netFails += 1;
              if (!transient || netFails >= 6) {
                throw new Error(transient
                  ? '轮询连不上方舟（连续 ' + netFails + ' 次）：' + msg + '　任务 ' + job.taskId + ' 仍在方舟，可稍后重试'
                  : msg);
              }
              job.progress = '等网络（第 ' + netFails + ' 次重试）';
              trace('[媒体] 轮询失败重试 ' + netFails + '/6：' + msg.slice(0, 80));
              await new Promise((r) => setTimeout(r, 5000));
            }
          }
          job.progress = q.state === 'running' ? '生成中…' : q.state;
          if (q.state === 'failed') throw new Error(q.failReason || '生成失败');
          if (q.state === 'done') {
            urls = q.videoUrls;
            job.usage = q.usage || null;
            job.seed = q.seed;
            break;
          }
        }
      } else {
        /*
         * 图片：两条新通道（2026-11-10 用户）
         *   ① 风格提示词单独一栏（media.stylePrompt）—— 生图时拼在画面描述前面；
         *   ② 风格参考图（media.lookKey 指向的画风节点绑的图）—— 内联成 data URL 传给模型。
         */
        const lookKey = String(media.lookKey || '');
        /*
         * 风格口径：优先用这一栏里存的快照；没存就现读画风节点的正文（第一行非标题），
         * 保证「画风改了、图片栏还空着」时也不会退回纯文字裸奔（2026-11-10）。
         */
        let styleTxt = String(media.stylePrompt || '').trim();
        if (!styleTxt && lookKey) {
          try {
            const declFile = JSON.parse(readFileSync(join(root, '.film', 'project.json'), 'utf8'));
            let lookNode = null;
            const walkLook = (l) => { for (const x of l || []) { if (!x) continue; if (String(x.key || '') === lookKey) lookNode = x; walkLook(x.children); } };
            walkLook(declFile.stages || []);
            const lmd = lookNode && Array.isArray(lookNode.md) ? lookNode.md.find(Boolean) : '';
            if (lmd) {
              const raw = readFileSync(join(root, ...String(lmd).split('/')), 'utf8');
              styleTxt = raw.split(/\r?\n/).map((s) => s.trim()).find((s) => s && !s.startsWith('#')) || '';
            }
          } catch { /* 读不到就不加风格段 */ }
        }
        const finalPrompt0 = styleTxt ? (styleTxt + '\n' + prompt) : prompt;
        let lookImgs = [];
        if (lookKey) {
          try {
            const refsFile = join(root, '.film', 'refs.json');
            const refs = JSON.parse(readFileSync(refsFile, 'utf8'));
            const binding = refs.binding || {};
            for (const el of refs.elements || []) {
              if (String(el.nodeId || '') !== lookKey) continue;
              const imgs = ((binding[String(el.id || '')] || {}).images || []);
              lookImgs.push(...imgs.map(String));
            }
          } catch { /* 读不到就当没有 */ }
        }
        /*
         * ★ 2026-11-13（用户：「我们是不是还没做给图片节点上传参考图的功能？现在的那个添加参考图
         *   按键是用来换生成完的图的」）：
         *   以前生图**只**把画风节点绑的图发出去；图片节点上「＋ 上传参考图」传的图
         *   （存在 `.film/media.json[nodeKey].images`）和该主体元素绑定的图（refs.binding）
         *   一张都没用上 —— 传了等于没传。
         *   现在三路合并：画风图 + 节点自己的参考图 + 该主体元素绑定的图，去重、上限 10 张。
         */
        const ownImgs = [];
        try {
          const mf = JSON.parse(readFileSync(join(root, '.film', 'media.json'), 'utf8'));
          const rec = mf[String(node.key || key)] || {};
          for (const im of rec.images || []) ownImgs.push(String((im && im.src) || im));
          /* 用户手放的成品图也当参考图用（只收 manual；生成出来的 latest 不收，免得自己喂自己） */
          if (rec.latest && rec.latest.manual && rec.latest.src) ownImgs.push(String(rec.latest.src));
        } catch { /* 没有就是没有 */ }
        try {
          const refs2 = JSON.parse(readFileSync(join(root, '.film', 'refs.json'), 'utf8'));
          const b2 = refs2.binding || {};
          for (const el of refs2.elements || []) {
            if (String(el.nodeId || '') !== String(node.key || key)) continue;
            for (const p of ((b2[String(el.id || '')] || {}).images || [])) ownImgs.push(String(p));
          }
        } catch { /* 同上 */ }
        const refPaths = [...new Set([...lookImgs, ...ownImgs].filter(Boolean))].slice(0, 10);
        const refUrls = refPaths.map((p) => inlineImageUrl(root, p)).filter(Boolean);
        /*
         * ★ 参考图职责声明（2026-11-13 用户：「提示词跟参考图的关系是否正确？」）。
         *
         * 原来的 finalPrompt = 画风一句 + 画面描述，**一个字都没提那几张图**；
         * 多图时（例如唐老板那张：1 张画风 + 3 张自己的）模型只能自己猜哪张管什么，
         * 常见后果：把画风图里的"内容/构图"也抄进去，或者把主体图当成风格参考。
         *
         * 这里按**提交顺序**自动写清职责（顺序是确定的：画风图在前，节点/元素自己的图在后），
         * 职责由程序声明，不指望 agent 记得写、也不指望用户手写。
         */
        let dutyLine = '';
        if (refUrls.length) {
          const nLook = [...new Set(lookImgs.filter(Boolean))].filter((p) => refPaths.includes(p)).length;
          const nOwn = refPaths.length - nLook;
          const parts = [];
          if (nLook === 1) {
            parts.push('第1张是**画风参考**：只取它的媒介、笔触、色域、质感与颗粒，'
              + '不要照抄它画的是什么、也不要沿用它的构图');
          } else if (nLook > 1) {
            parts.push('前' + nLook + '张是**画风参考**：只取媒介、笔触、色域、质感与颗粒，不照抄内容与构图');
          }
          if (nOwn === 1) {
            parts.push('第' + (nLook + 1) + '张是**主体参考**：保持它的长相/形制/材质一致，其余按下面的画面描述生成');
          } else if (nOwn > 1) {
            parts.push('第' + (nLook + 1) + '~' + refPaths.length + '张是**主体参考**：'
              + '保持这几张里的同一主体（长相/服装/形制）一致，其余按下面的画面描述生成');
          }
          if (parts.length) dutyLine = '【参考图职责】' + parts.join('；') + '。';
        }
        const finalPrompt = dutyLine ? [styleTxt, dutyLine, prompt].filter(Boolean).join('\n') : finalPrompt0;
        if (refUrls.length) {
          trace('[媒体] 生图参考图 ' + refUrls.length + ' 张随生图提交（' + node.title + '）'
            + (ownImgs.length ? '　含节点/元素自己的 ' + [...new Set(ownImgs)].length + ' 张' : ''));
        }
        const r = await ark.generateImage({
          ak: arkKey,
          model: media.model,
          prompt: finalPrompt,
          imageUrls: refUrls,
          tier: media.resolution,
          ratio: media.ratio,
          watermark: media.watermark === true,
        });
        urls = r.urls;
        job.usage = r.usage || null;
        job.progress = '已生成';
      }
      if (!urls.length) throw new Error('没等到产物（可点重试；视频最长 30 分钟）');

      /* 落盘 + 记资产 */
      const data = readAssets(root);
      const made = [];
      let i = 0;
      for (const url of urls) {
        i += 1;
        const guessExt = type === 'video' ? 'mp4' : 'png';
        const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
        const rel = join(ASSETS_DIR, String(node.key || 'misc'), stamp + '-' + i + '.' + guessExt).replace(/\\/g, '/');
        const abs = join(root, ...rel.split('/'));
        const dl = await ark.download(url, abs);
        const realRel = rel.slice(0, rel.length - guessExt.length - 1) + dl.path.slice(dl.path.lastIndexOf('.'));
        const id = 'a_' + createHash('sha1').update(realRel).digest('hex').slice(0, 10);
        const item = {
          id,
          node: String(node.key || ''),
          nodeTitle: String(node.title || ''),
          type,
          src: realRel,
          bytes: dl.bytes,
          provider: 'ark',
          model: String(media.model || ''),
          params: {
            resolution: media.resolution || '',
            durationSec: media.durationSec || 0,
            ratio: media.ratio || '',
            seed: Number.isFinite(Number(job.seed)) ? Number(job.seed) : null,
            tokens: job.usage && job.usage.total_tokens ? job.usage.total_tokens : null,
          },
          prompt,
          at: new Date().toISOString(),
          star: false,
          taskId: job.taskId || '',
          /* 2026-12-02：编辑/延长产物记来源，便于溯源（显示规则不变，仍按时间排最右） */
          from: String(media.from || ''),
          taskType: String(media.taskType || ''),
          /* 2026-11-05：素材库要能收敛（采用/废弃）、判重、挂角色名 */
          kind: 'output',
          state: 'candidate',
          role: null,
          promptHash: promptHashOf(prompt, { resolution: media.resolution || '', ratio: media.ratio || '', durationSec: media.durationSec || 0 }),
        };
        data.items.push(item);
        made.push(item);
      }
      writeAssets(root, data);
      job.assets = made.map((x) => x.id);
      job.status = 'done';
      saveJobs();
      job.finishedAt = new Date().toISOString();
      job.progress = '完成（' + made.length + ' 个）';
      trace('[媒体] 完成(ark) ' + node.title + '：' + made.length + ' 个产物'
        + (job.usage && job.usage.total_tokens ? '，' + job.usage.total_tokens + ' tokens' : ''));
      usage(root, {
        node: String(node.key || ''), title: String(node.title || ''), type,
        model: String(media.model || ''), status: 'done', count: made.length,
        provider: 'ark', tokens: job.usage && job.usage.total_tokens ? job.usage.total_tokens : null,
      });
      return;
    }

    /* ── 小云雀（legacy）──────────────────────────────────────── */
    const ak = pippitKey;
    if (!ak) throw new Error('还没配置小云雀 AK（设置里填 PIPPIT_ACCESS_KEY）');
    job.status = 'running';
    saveJobs();
    job.startedAt = new Date().toISOString();
    const sub = await submit({
      base: baseUrl,
      ak,
      type,
      prompt,
      model: media.model,
      resolution: media.resolution,
      count: Number(media.count) || 1,
      durationSec: media.durationSec,
      ratio: media.ratio,
      seed: media.seed,
    });
    job.runId = sub.runId;
    job.threadId = sub.threadId;
    job.webThreadLink = sub.webThreadLink || '';
    trace('[媒体] 已提交 ' + node.title + ' run=' + sub.runId);

    const deadline = Date.now() + 15 * 60 * 1000;
    let urls = [];
    while (Date.now() < deadline) {
      if (job.canceled) throw new Error('已取消');
      await new Promise((r) => setTimeout(r, 3000));
      const q = await query({ base: baseUrl, ak, threadId: job.threadId, runId: job.runId });
      job.progress = q.state === 'running' ? '生成中…' : q.state;
      if (q.state === 'failed') throw new Error(q.failReason || '生成失败');
      if (q.state === 'done') {
        urls = q.imageUrls.concat(q.videoUrls);
        break;
      }
      if (q.runState >= 3 && !urls.length) {
        const extra = await getThreadAssets({ base: baseUrl, ak, threadId: job.threadId, runId: job.runId }).catch(() => []);
        if (extra.length) { urls = extra.map((x) => x.url); break; }
      }
    }
    if (!urls.length) throw new Error('等了 15 分钟还没产物（可以点重试）');

    const data2 = readAssets(root);
    const made2 = [];
    let i2 = 0;
    for (const url of urls) {
      i2 += 1;
      const guessExt2 = (() => {
        const m = /\.(png|jpe?g|webp|mp4|mov|webm|mp3|wav|m4a)(?:\?|$)/i.exec(url);
        if (m) return m[1].toLowerCase().replace('jpeg', 'jpg');
        return type === 'video' ? 'mp4' : (type === 'audio' ? 'mp3' : 'png');
      })();
      const stamp2 = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
      const rel2 = join(ASSETS_DIR, String(node.key || 'misc'), stamp2 + '-' + i2 + '.' + guessExt2).replace(/\\/g, '/');
      const abs2 = join(root, ...rel2.split('/'));
      const dl2 = await download(url, abs2);
      const realRel2 = rel2.slice(0, rel2.length - guessExt2.length - 1) + dl2.path.slice(dl2.path.lastIndexOf('.'));
      const id2 = 'a_' + createHash('sha1').update(realRel2).digest('hex').slice(0, 10);
      const item2 = {
        id: id2,
        node: String(node.key || ''),
        nodeTitle: String(node.title || ''),
        type,
        src: realRel2,
        bytes: dl2.bytes,
        provider: 'pippit',
        model: String(media.model || ''),
        params: {
          resolution: media.resolution || '',
          durationSec: media.durationSec || 0,
          ratio: media.ratio || '',
          seed: Number.isFinite(Number(media.seed)) ? Number(media.seed) : null,
        },
        prompt,
        at: new Date().toISOString(),
        star: false,
        runId: job.runId,
        threadId: job.threadId,
      };
      data2.items.push(item2);
      made2.push(item2);
    }
    writeAssets(root, data2);
    job.assets = made2.map((x) => x.id);
    job.status = 'done';
    saveJobs();
    job.finishedAt = new Date().toISOString();
    job.progress = '完成（' + made2.length + ' 个）';
    trace('[媒体] 完成 ' + node.title + '：' + made2.length + ' 个产物');
    usage(root, { node: String(node.key || ''), title: String(node.title || ''), type, model: String(media.model || ''), status: 'done', count: made2.length, runId: job.runId, provider: 'pippit' });
  };

  const pump = () => {
    if (runningCount() >= maxParallel) return;
    for (const job of jobs.values()) {
      if (job.status !== 'queued') continue;
      if (runningCount() >= maxParallel) break;
      job.status = 'running';
      /*
       * ★ 2026-11-15 修死锁（用户：「u06 一直排队」）：
       *   pump() 只在 startJob/startJobFor 时被调；**任务跑完或失败后没有人再调 pump**，
       *   于是"并发 1 + 前一个还在跑时点的新任务"会永远停在 queued（u06 实测卡了十几分钟）。
       *   这里在每条任务链的 finally 里再排一次，形成自动接力。
       */
      void runJob(job, job.node, job.root).catch((e) => {
        job.status = 'failed';
        saveJobs();
        job.error = String((e && e.message) || e);
        saveJobs();
        job.finishedAt = new Date().toISOString();
        job.progress = '失败';
        trace('[媒体] 失败 ' + String(job.node && job.node.title) + '：' + job.error);
        try {
          usage(job.root, { node: String(job.key || ''), title: String(job.node && job.node.title || ''), type: 'unknown', model: '', status: 'failed', count: 0, error: String(job.error).slice(0, 160) });
        } catch { /* 忽略 */ }
      }).finally(() => { try { pump(); } catch { /* 忽略 */ } });
      break;
    }
  };

  /**
   * 让用户点按钮后启动一次生成。**只有这条路**能真花钱。
   * @param root 片子根
   * @param stages 节点树（找节点用）
   * @param key 节点 key
   * @returns `{ok, jobId}`
   */
  const startJob = (root, stages, key) => {
    const node = findMediaNode(stages, key);
    if (!node) throw new Error('没有这个媒体节点：' + key);
    const id = jobId(root, key);
    const old = jobs.get(id);
    if (old && (old.status === 'running' || old.status === 'queued')) {
      throw new Error('这个节点正在生成，等它结束或先取消');
    }
    const job = {
      id,
      root,
      key: String(key),
      node,
      status: 'queued',
      progress: '排队中…',
      createdAt: new Date().toISOString(),
    };
    jobs.set(id, job);
    pump();
    return { ok: true, jobId: id };
  };

  /** 取消（本地立刻生效；上游任务通常会继续跑完，钱不退）。 */
  /**
   * 起一个**不挂在节点树上**的生成任务（2026-11-03：分镜表的行内生成）。
   *
   * 表行不是节点，但生成器要的是「一个有 key/title/media 的对象」，而 key 又是
   * 资产库和用量记录的归属键 ⇒ 表行统一用 `镜<镜号>` 当 key：
   *   · assets.json 里按 node='镜12' 记，`latestOf` 自然就能取到这行的最新成片；
   *   · 删了行以后这些资产仍在素材库里（不静默丢）。
   * @param root 片子根
   * @param spec `{ key, title, media }`
   */
  const startJobFor = (root, spec) => {
    const key = String((spec && spec.key) || '').trim();
    if (!key) throw new Error('起生成任务要给 key');
    const media = (spec && spec.media) || {};
    if (!String(media.prompt || '').trim()) throw new Error('这一行还没有提示词');
    const id = jobId(root, key);
    const old = jobs.get(id);
    if (old && (old.status === 'running' || old.status === 'queued')) {
      throw new Error('这一行正在生成，等它结束或先取消');
    }
    const node = {
      key,
      title: String((spec && spec.title) || key),
      kind: 'media',
      media: { ...media },
      promptFallback: String((spec && spec.promptFallback) || ''),
    };
    const job = {
      id, root, key, node,
      status: 'queued', progress: '排队中…',
      createdAt: new Date().toISOString(),
    };
    jobs.set(id, job);
    pump();
    return { ok: true, jobId: id };
  };
  
  const cancelJob = (root, key) => {
    const job = jobs.get(jobId(root, key));
    if (!job) return { ok: false, error: '没有在跑的任务' };
    job.canceled = true;
    if (job.status === 'queued') job.status = 'failed', job.error = '已取消';
    return { ok: true };
  };

  /** 所有任务状态（给界面轮询）。 */
  /*
   * ★ 2026-11-15（用户：「u03 为什么没出现在预览」）：
   *   现场：18:39:30 点了 u03 生成，trace 里只有「[单元生成] u03 … 5s」，
   *   再没有「已提交(ark) task=…」—— 紧接着进程被我重启，**还没提交的任务直接消失**，
   *   界面上就是"点了没反应、预览里什么都没有"。
   * 现在把任务落盘（.film/jobs.json），重启后把「有 taskId 但没跑完」的标成中断，
   * 至少界面上能看见"这条断了"，而不是静悄悄地没了。
   */
  const JOBS_FILE = '.film/jobs.json';
  const saveJobs = () => {
    try {
      const byRoot = new Map();
      for (const j of jobs.values()) {
        const r = String(j.root || '');
        if (!r) continue;
        if (!byRoot.has(r)) byRoot.set(r, []);
        byRoot.get(r).push({
          key: j.key, title: j.title || '', status: j.status, taskId: j.taskId || '',
          progress: j.progress || '', error: j.error || '', type: (j.media && j.media.type) || '',
          startedAt: j.startedAt || '', finishedAt: j.finishedAt || '',
        });
      }
      for (const [r, list] of byRoot) {
        try { writeFileSync(join(r, JOBS_FILE), JSON.stringify({ version: 1, jobs: list }, null, 2) + '\n', 'utf8'); } catch { /* 写不了就算了 */ }
      }
    } catch { /* 忽略 */ }
  };

  const listJobs = (root) => {
    const out = [];
    for (const j of jobs.values()) {
      if (String(j.root).toLowerCase() !== String(root).toLowerCase()) continue;
      out.push({
        key: j.key, status: j.status, progress: j.progress || '',
        error: j.error || '', assets: j.assets || [],
        startedAt: j.startedAt || '', finishedAt: j.finishedAt || '',
      });
    }
    /* 落盘里有、内存里没有 ⇒ 上次进程在它跑完前退出了：明确标成中断，别让它静默消失 */
    try {
      const f = join(root, JOBS_FILE);
      if (existsSync(f)) {
        const mem = new Set(out.map((x) => String(x.key)));
        const disk = JSON.parse(readFileSync(f, 'utf8'));
        for (const d of disk.jobs || []) {
          const k = String(d.key || '');
          if (!k || mem.has(k)) continue;
          if (String(d.status) === 'done') continue;
          out.push({
            key: k, status: 'interrupted',
            progress: d.taskId ? '任务曾在方舟提交（' + d.taskId + '）' : '还没提交就退出了',
            error: '进程重启，这次生成被打断（' + (d.taskId ? '方舟任务 ' + d.taskId + '，可在控制台按 id 查' : '尚未提交到方舟') + '）；要结果就再点一次 ▶',
            assets: [], startedAt: d.startedAt || '', finishedAt: d.finishedAt || '',
          });
          /*
           * ★ 2026-11-15（用户：「u06 呢」）：这些残留记录原来只出现在返回值里，
           *   **jobs.json 里仍写着 running / queued** —— 下次读盘还是"在跑"，永远不收敛。
           *   这里把它们写回盘（status=interrupted），画布与重启认领都以盘为准。
           */
          try {
            const all = (disk.jobs || []).map((x) => (String(x.key) === k
              ? { ...x, status: 'interrupted', error: '进程重启，这次生成被打断', finishedAt: new Date().toISOString() }
              : x));
            writeFileSync(f, JSON.stringify({ version: 1, jobs: all }, null, 2) + '\n', 'utf8');
            trace('[媒体] 把残留任务标成 interrupted：' + k);
          } catch { /* 写不了就算了 */ }
        }
      }
    } catch { /* 读不到就算了 */ }
    return out;
  };

  /** 从节点树里找媒体节点。 */
  const findMediaNode = (stages, key) => {
    let hit = null;
    const walk = (n) => {
      if (hit) return;
      if (n && String(n.key) === String(key)) { hit = n; return; }
      for (const c of n.children || []) walk(c);
    };
    for (const s of stages || []) walk(s);
    return hit;
  };

  /**
   * 记一条用量（`.film/media-usage.jsonl`，一行一条）。
   * 官方没有"用量明细"接口，所以只能自己记：谁在什么时候生成了什么、成功还是失败。
   * 余额是实时查的；这条只是**本地历史**，用来"积分使用记录"。
   */
  const usage = (root, rec) => {
    try {
      const p = join(root, '.film', 'media-usage.jsonl');
      mkdirSync(dirname(p), { recursive: true });
      const line = JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n';
      writeFileSync(p, line, { flag: 'a' });
    } catch (e) {
      trace('[媒体] 用量记录写不进去：' + String((e && e.message) || e));
    }
  };

  /** 最近 N 条用量（新的在前）。 */
  const readUsage = (root, limit = 30) => {
    try {
      const p = join(root, '.film', 'media-usage.jsonl');
      if (!existsSync(p)) return [];
      const lines = readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean);
      return lines.slice(-limit).reverse().map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean);
    } catch {
      return [];
    }
  };

  /** 查积分余额（只读）。 */
  /** 当前 provider 的那把 key 在不在（不返回内容）。 */
  const hasKey = () => (providerName() === 'ark' ? !!readArkKey() : !!readKey());

  /** 当前生效的 provider（定死 ark；`FILMFLOW_PROVIDER=pippit` 仅开发用）。 */
  const providerName = () => (process.env.FILMFLOW_PROVIDER === 'pippit' ? 'pippit' : 'ark');

  /** 查积分余额（只读）。 */
  const credit = async () => {
    try {
      return await getCredit({ base: baseUrl, ak: readKey() });
    } catch {
      return '';
    }
  };

  /** 素材库列表（带节点标题、按时间倒序）。 */
  const listAssets = (root) => {
    const { items } = readAssets(root);
    /*
     * ★ 2026-11-15 修（用户：「素材库里只有老素材，新上传的、新生成的都看不见」）。
     *
     * 原因有两个，各修一处：
     *   ① 这里原来**只列 assets.json**（= 生成/下载的产物）。用户「上传/放进去」的图
     *      落在 `素材/` 目录里，压根不进 assets.json ⇒ 素材库永远看不到它们。
     *      现在把 `素材/` 下的图片/音频也并进来（同路径去重，按修改时间当 at）。
     *   ② 新生成的产物，只要 assets.json 有记录就会出现 —— 若看不到，多半是前端停在「视频/图片」
     *      某个视图或没重开面板（前端每次打开都会重取，见 AssetsOverlay）。
     */
    const out = [...items].map((x) => ({ ...x }));
    const seen = new Set(out.map((x) => String(x.src || '')));
    const walkDir = (rel) => {
      let ents = [];
      try { ents = readdirSync(join(root, ...rel.split('/')), { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (String(e.name).startsWith('.')) continue;
        const childRel = rel + '/' + e.name;
        if (e.isDirectory()) { walkDir(childRel); continue; }
        if (!/\.(png|jpe?g|webp|gif|mp3|wav|m4a|aac|ogg|flac)$/i.test(e.name)) continue;
        if (seen.has(childRel)) continue;
        const abs = join(root, ...childRel.split('/'));
        let st = null;
        try { st = statSync(abs); } catch { continue; }
        const ext = extname(e.name).toLowerCase();
        const type = /^(\.png|\.jpe?g|\.webp|\.gif)$/.test(ext) ? 'image'
          : /^(\.mp3|\.wav|\.m4a|\.aac|\.ogg|\.flac)$/.test(ext) ? 'audio' : 'video';
        seen.add(childRel);
        out.push({
          id: 'file:' + childRel,
          src: childRel,
          type,
          node: '(素材目录)',
          nodeTitle: e.name,
          model: '',
          at: new Date(st.mtimeMs || Date.now()).toISOString(),
          state: 'source',
          byUpload: true,
        });
      }
    };
    walkDir(MATERIAL_DIR);
    return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  };

  /** 删一条素材（文件 + 记录）。 */
  const removeAsset = (root, id) => {
    const data = readAssets(root);
    const idx = data.items.findIndex((x) => x.id === id);
    if (idx < 0) throw new Error('没有这条素材：' + id);
    const [item] = data.items.splice(idx, 1);
    writeAssets(root, data);
    try {
      const abs = join(root, ...String(item.src).split('/'));
      if (existsSync(abs)) writeFileSync(abs, '');
    } catch { /* 忽略 */ }
    return { ok: true, removed: item.id };
  };

  /** 收藏 / 取消收藏。 */
  const starAsset = (root, id, star) => {
    const data = readAssets(root);
    const item = data.items.find((x) => x.id === id);
    if (!item) throw new Error('没有这条素材：' + id);
    item.star = !!star;
    writeAssets(root, data);
    return { ok: true, id, star: item.star };
  };

  /**
   * 采用 / 废弃 / 回到候选。
   *
   * 采用是**每个生成单元一条**：同一 `node` 下只留一条 accepted，其余回落 candidate。
   * 画布「预览」列读它，成片拼接也读它 —— 不能靠"最新一条"隐式决定用哪条（2026-11-05）。
   */
  const setAssetState = (root, id, state) => {
    const data = readAssets(root);
    const item = data.items.find((x) => x.id === id);
    if (!item) throw new Error('没有这条素材：' + id);
    const want = ['accepted', 'rejected', 'candidate'].includes(String(state)) ? String(state) : 'candidate';
    if (want === 'accepted') {
      for (const x of data.items) {
        if (x.id !== item.id && String(x.node) === String(item.node) && String(x.state) === 'accepted') x.state = 'candidate';
      }
    }
    item.state = want;
    item.stateAt = new Date().toISOString();
    writeAssets(root, data);
    return { ok: true, id, state: want, node: String(item.node || '') };
  };

  /**
   * 角色库标记：给一条素材挂上角色名（跨项目全局可见），空名 = 取消。
   * **只是素材上的一个标签**，不改元素、不改绑定 —— 用户 2026-11-05：
   * 「agent 列出的参考元素在数据上不要有区别，只是用户选择参考文件时更方便」。
   */
  const setAssetRole = (root, id, name) => {
    const data = readAssets(root);
    const item = data.items.find((x) => x.id === id);
    if (!item) throw new Error('没有这条素材：' + id);
    const nm = String(name || '').trim();
    if (nm) item.role = { name: nm, at: new Date().toISOString() };
    else delete item.role;
    writeAssets(root, data);
    return { ok: true, id, role: item.role || null };
  };

  /** 资产文件绝对路径（给路由伺服用，带越界检查）。 */
  const assetPath = (root, rel) => {
    const clean = String(rel || '').replace(/\\/g, '/').replace(/^\.?\//, '');
    /*
     * ★ 2026-11-13 修「从本地选的图一直加载不出来」。
     *
     * 原来只放行 `.film/assets/` 下的生成产物；用户手放的**成品图**存在 `素材/`，
     * 预览框照样走这个路由 ⇒ 400「非法路径」⇒ 界面就是那个碎图图标
     * （实测：/filmflow/assets?action=file&p=素材/image.png… → 400，
     *   同一张图走 /filmflow/refs/file → 200）。
     * 现在放行片目录里的文件（仍挡 `..` 与盘符绝对路径），文件名/后缀由调用方校验。
     */
    if (!clean || clean.includes('..') || /^[A-Za-z]:/.test(clean)) throw new Error('非法路径');
    const abs = join(root, ...clean.split('/'));
    if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error('文件不存在');
    return abs;
  };

  /**
   * ★ 2026-11-15（用户：「那当然啊，生成好的必须出现在程序上」）：
   *   **重启后认领** jobs.json 里带 taskId、但没跑完的任务 —— 继续轮询并把产物下载回来。
   *
   * 现场：u01/u05 的方舟任务都已 succeeded，但宿主轮询循环被进程重启掐断，
   *       jobs.json 里永远停在 running，assets 里什么都没有，界面就是"生成了却不见"。
   *
   * 只在"内存里没有这个 key"时接手；内存里活着的任务不动（避免两个轮询者抢同一个任务）。
   * @returns 认领的任务数
   */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const resumeJobs = (root) => {
    const f = join(root, JOBS_FILE);
    if (!existsSync(f)) return 0;
    let disk = null;
    try { disk = JSON.parse(readFileSync(f, 'utf8')); } catch { return 0; }
    let resumed = 0;
    for (const d of disk.jobs || []) {
      const taskId = String(d.taskId || '');
      if (!taskId || String(d.status) === 'done') continue;
      const key = String(d.key || '');
      if (!key) continue;
      const id = jobId(root, key);
      if (jobs.has(id)) continue;
      const job = {
        id, root, key,
        status: 'running',
        progress: '认领上次的任务…',
        node: { key, title: String(d.title || key), kind: 'media', media: {} },
        taskId,
        createdAt: d.startedAt || new Date().toISOString(),
      };
      jobs.set(id, job);
      resumed += 1;
      trace('[媒体] 认领上次未完成的任务 ' + key + ' task=' + taskId);
      (async () => {
        try {
          let q = null;
          const deadline = Date.now() + 30 * 60 * 1000;
          while (Date.now() < deadline) {
            try {
              q = await ark.queryVideo({ ak: readArkKey(), taskId });
            } catch (e) {
              job.progress = '等网络…';
              await sleep(8000);
              continue;
            }
            job.progress = q.state === 'running' ? '生成中…' : String(q.state || '');
            if (q.state === 'failed') throw new Error(q.failReason || '生成失败');
            if (q.state === 'done') break;
            await sleep(8000);
          }
          if (!q || q.state !== 'done') throw new Error('认领后等太久没等到结果（任务 ' + taskId + '）');
          const urls = (q.videoUrls || []).slice();
          if (!urls.length) throw new Error('任务完成了但没有 video_url');
          const data = readAssets(root);
          let i = 0;
          let made = 0;
          for (const url of urls) {
            i += 1;
            const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
            const rel = join(ASSETS_DIR, key, stamp + '-' + i + '.mp4').replace(/\\/g, '/');
            const abs = join(root, ...rel.split('/'));
            const dl = await ark.download(url, abs);
            /* ▼ 原来写 slice(0, rel.length - 5)：.mp4 只有 4 个字符，多砍了 1 个就把文件名里的序号吃掉，
             *   结果登记出来的 src 指向一个不存在的文件（2026-11-15 实测：组u05/20261115132706-.mp4） */
            const realRel = rel.replace(/\.[^.]+$/, '') + dl.path.slice(dl.path.lastIndexOf('.'));
            data.items.push({
              id: 'a_' + createHash('sha1').update(realRel).digest('hex').slice(0, 10),
              node: key,
              nodeTitle: String(job.node.title || key),
              type: 'video',
              src: realRel,
              bytes: dl.bytes,
              provider: 'ark',
              model: '',
              params: { tokens: (q.usage && q.usage.total_tokens) || null, seed: q.seed || null },
              prompt: '',
              at: new Date().toISOString(),
              star: false,
              taskId,
              kind: 'output',
              state: 'candidate',
              role: null,
              note: '认领补取（轮询被进程重启打断）',
            });
            made += 1;
          }
          writeAssets(root, data);
          job.assets = [];
          job.status = 'done';
          job.finishedAt = new Date().toISOString();
          job.progress = '完成（补取 ' + made + ' 个）';
          saveJobs();
          trace('[媒体] 认领完成 ' + key + '：补取 ' + made + ' 个产物（task=' + taskId + '）');
        } catch (e) {
          job.status = 'failed';
          job.error = String((e && e.message) || e);
          saveJobs();
          trace('[媒体] 认领失败 ' + key + '：' + job.error.slice(0, 160));
        }
      })();
    }
    return resumed;
  };
  return {
    inlineImageUrl,
    IMAGE_MODELS,
    VIDEO_MODELS,
    attachLatest,
    credit,
    providerName,
    hasKey,
    ARK_VIDEO_MODELS: arkModels('video'),
    ARK_IMAGE_MODELS: arkModels('image'),
    /* 三个音频模型的全集（实现都在，菜单**只暴露** AUDIO_PUBLIC_MODELS） */
    ARK_AUDIO_MODELS: { ...ark.AUDIO_MODELS, ...ark.AUDIO15_MODELS, ...ark.TTS3_MODELS },
    /*
     * 2026-12-02 用户定：「先不接（TTS 3.0），只先给片厂接火山方舟的 Seed Audio 1.5。」
     * ⇒ 画布音频节点只上架这一个；1.0（豆包语音）和 3.0（未授权）留在代码里，不显示。
     */
    AUDIO_PUBLIC_MODELS: { ...ark.AUDIO15_MODELS },
    arkModels,
    arkPixelSize: ark.pixelSize,
    usage,
    readUsage,
    startJob,
    startJobFor,
    cancelJob,
    listJobs,
    resumeJobs,
    listAssets,
    removeAsset,
    starAsset,
    setAssetState,
    setAssetRole,
    promptHashOf,
    assetPath,
    readAssets,
  };
}

/** 按扩展名给 content-type（只认媒体，别的拒）。 */
export function contentTypeOf(p) {
  /*
   * ⚠ 不能只看扩展名：实测（2026-10-23）一个 .jpg 里装的是 PNG 字节，
   * 路由按原名发 image/jpeg，浏览器就**解码失败**（naturalWidth=0、图上空白）。
   * ⇒ 先读文件头判断真实格式，认不出来再退回扩展名。
   */
  const byMagic = (b) => {
    if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
    if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57) return 'image/webp';
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
    if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79) return 'video/mp4';
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return 'audio/mpeg';
    return '';
  };
  try {
    const fd = openSync(p, 'r');
    const head = Buffer.alloc(16);
    readSync(fd, head, 0, 16, 0);
    closeSync(fd);
    const m = byMagic(head);
    if (m) return m;
  } catch {
    /* 读不到就按扩展名兜底 */
  }
  const ext = extname(String(p)).toLowerCase();
  const map = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  };
  return map[ext] || '';
}
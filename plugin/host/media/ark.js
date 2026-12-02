/**
 * 火山方舟（Ark）媒体 provider —— 直连模型，不经小云雀。
 *
 * 依据：官方《视频生成教程》＋ 用户提供的调用/查询示例（2026-10-26 实测通过图片）；
 * 完整契约见 `docs/火山Ark-视频生成API.md`。
 *
 * 与 pippit 那层的三个本质差异（也正是换过来的原因）：
 *   1. `watermark: false` 真的能关
 *   2. `size` / `ratio` 是精确参数，不靠提示词去猜
 *   3. 视频任务返回 `seed`、`usage`，可复现、可记账
 */

const DEFAULT_BASE = 'https://ark.cn-beijing.volces.com/api/v3';

/** 视频模型（Model ID 以官方 models.json 的 models[].primaryVersion 为准）。 */
export const VIDEO_MODELS = {
  'doubao-seedance-2-5-260628': {
    label: 'Seedance 2.5', durations: [4, 30], resolutions: ['480p', '720p', '1080p'],
    ratios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], audio: true,
  },
  'doubao-seedance-2-0-260128': {
    label: 'Seedance 2.0', durations: [4, 15], resolutions: ['480p', '720p', '1080p', '4k'],
    ratios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], audio: true,
  },
  'doubao-seedance-2-0-fast-260128': {
    label: 'Seedance 2.0 fast', durations: [4, 15], resolutions: ['480p', '720p', '1080p'],
    ratios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], audio: true,
  },
  'doubao-seedance-2-0-mini-260615': {
    label: 'Seedance 2.0 mini', durations: [4, 15], resolutions: ['480p', '720p', '1080p'],
    ratios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], audio: true,
  },
};

/** 图片模型 */
export const IMAGE_MODELS = {
  /*
   * Seedream 5.5（2026-11-13 用户：「给片厂接上最新的 seedream5.5，api 就用之前的」）。
   *
   * 全部实测，不是查文档抄的（用本机现有 ARK_API_KEY 直接打）：
   *   · id：GET /api/v3/models 返回里有 `doubao-seedream-5-5-261028`
   *   · 账号已开通（控制台显示"已开通"）；开通前那次调用的 404 ModelNotOpen 已复测转 200
   *   · 1K 1024x1024   → 200，size 原样返回
   *   · 2K 2848x1600   → 200
   *   · 4K 5504x3040   → **400 InvalidParameter**：
   *       "image area must be at most 4624220 pixels"
   *     ⇒ 这张表的"像素面积上限 4,624,220"就是 2K 档封顶（2848x1600 = 4.56M 刚好在线上），
   *       所以 tiers 只能给 1K / 2K；3K、4K 一律会 400，别放进去让用户白点。
   *
   * 面积上限对所有比例都适用（SIZE_MAP 里 2K 各比例最大 3136x1344=4.21M、2304x1728=3.98M，
   * 都在线内），所以「1K/2K + 任意比例」是安全区。
   */
  'doubao-seedream-5-5-261028': { label: 'Seedream 5.5', tiers: ['1K', '2K'] },
  'doubao-seedream-5-0-pro-260628': { label: 'Seedream 5.0 pro', tiers: ['1K', '2K', '3K', '4K'] },
  /* 官方已下线（AgentPlan skill v5.2.6：请求前直接拒绝 Lite），留档只为认旧项目 */
  'doubao-seedream-5-0-260128': { label: 'Seedream 5.0 lite（已下线）', tiers: ['1K', '2K', '4K'] },
  'doubao-seedream-5-0-flash-260915': { label: 'Seedream 5.0 flash', tiers: ['1K', '2K', '4K'] },
  'doubao-seedream-4-5-251128': { label: 'Seedream 4.5', tiers: ['2K', '4K'] },
  'doubao-seedream-4-0-250828': { label: 'Seedream 4.0', tiers: ['1K', '2K', '4K'] },
};

/**
 * 音频生成模型（豆包语音《音频生成》接口）。
 *
 * ⚠ 它**不是** Ark 的 `/api/v3`：主机是 `openspeech.bytedance.com`，
 * 鉴权是单头 `X-Api-Key`，同步返回 base64 音频（或 2 小时有效的 url）。
 * 依据：桌面上的《豆包语音_音频生成》PDF（2026-10-28 用户提供）。
 */
export const AUDIO_MODELS = {
  'seed-audio-1.0': {
    label: 'Doubao-音频生成-1.0',
    maxSec: 120,
    formats: ['wav', 'mp3', 'pcm', 'ogg_opus'],
  },
};

/**
 * Seed Audio 1.5 —— **方舟**的音频创作模型（2026-12-02 接，用户已开通）。
 *
 * ⚠ 它跟「豆包语音」那条线完全不同，别再把 key 弄混：
 *   · 主机：`ark.cn-beijing.volces.com/api/v3`（方舟），用的是 **ARK_API_KEY（ark-…）**
 *   · 端点：`POST /contents/generations`（同步，不是 /tasks）
 *   · 体：`{ model, content:[{type:'text', text:'…'}] }`
 *   · 返回：`{ id, model, content:{ audios:[{ url }] }, usage:{ duration_ms, final_duration_ms } }`
 *           URL 是 TOS 签名地址，要下载下来存本地
 * 实测（2026-12-02）：HTTP 200，WAV，112KB。
 * 模型 id 来自方舟 `/api/v3/models`：`doubao-seed-audio-1-5-261128`（name=doubao-seed-audio-1-5）。
 * 版本号带上日期后缀，官方出新版时改这一个字段即可。
 */
export const AUDIO15_MODELS = {
  'seed-audio-1.5': {
    label: 'Doubao-音频生成-1.5（Seed Audio 1.5）',
    model: 'doubao-seed-audio-1-5-261128',
    kind: 'ark-audio',
    maxSec: 360,
    formats: ['wav'],
  },
};

/**
 * 语音合成大模型 3.0（Seed TTS 3.0，2026-12-02 接）。
 *
 * ⚠ 它跟上面的「音频生成」**不是同一条接口**：
 *   · 端点：`POST https://openspeech.bytedance.com/api/v3/tts/unidirectional`（同步，JSON 返回）
 *           流式版是 `…/unidirectional/sse`
 *   · 头：`X-Api-Key` + **`X-Api-Resource-Id: seed-tts-3.0`** + `X-Api-Request-Id`
 *   · 体：`{ user:{uid}, req_params:{ text, speaker, sample_rate, audio_params, additions } }`
 * 依据：字节官方样例 bytedance/agentkit-samples 的 `byted-text-to-speech/scripts/text_to_speech.py`
 *      （2026-12-02 抓原文）＋ 对真实端点逐个探测（`/api/v3/tts/sync` 404、`/unidirectional` 403=资源未开通）。
 *
 * ⚠ 账号侧前提：控制台要**开通「语音合成大模型 3.0」**这个资源，否则一律回
 *   `45000030 requested resource not granted`（2026-12-02 实测：这个 key 连 2.0 也没开）。
 */
export const TTS3_MODELS = {
  'seed-tts-3.0': {
    label: 'Doubao-TTS-3.0',
    resourceId: 'seed-tts-3.0',
    /* 3.0 是"按字符计费"的 TTS（$20/百万字符），没有 2 分钟这种时长上限 */
    maxChars: 3000,
    formats: ['mp3', 'pcm', 'ogg_opus'],
    speaker: 'zh_female_vv_uranus_bigtts',
    kind: 'tts3',
  },
};
const SPEECH_BASE = 'https://openspeech.bytedance.com';

/**
 * 分辨率 + 比例 → 精确像素（官方 size 表）。
 * 图片接口只认像素，不认"1K/16:9"这种说法。
 */
const SIZE_MAP = {
  '1K:1:1': '1024x1024', '1K:4:3': '1152x864', '1K:3:4': '864x1152',
  '1K:16:9': '1280x720', '1K:9:16': '720x1280', '1K:3:2': '1248x832', '1K:2:3': '832x1248',
  '2K:1:1': '2048x2048', '2K:4:3': '2304x1728', '2K:3:4': '1728x2304',
  '2K:16:9': '2848x1600', '2K:9:16': '1600x2848', '2K:21:9': '3136x1344',
  '3K:1:1': '3072x3072', '3K:4:3': '3456x2592', '3K:3:4': '2592x3456',
  '3K:16:9': '4096x2304', '3K:9:16': '2304x4096',
  '4K:1:1': '4096x4096', '4K:4:3': '4704x3520', '4K:3:4': '3520x4704',
  '4K:16:9': '5504x3040', '4K:9:16': '3040x5504', '4K:21:9': '6240x2656',
};

/** 算像素尺寸；给了 ratio 就用表，没给就按 1:1。 */
export function pixelSize(tier, ratio) {
  const t = String(tier || '1K').toUpperCase();
  const r = String(ratio || '1:1');
  return SIZE_MAP[t + ':' + r] || SIZE_MAP[t + ':1:1'] || '1024x1024';
}

export class ArkError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'ArkError';
    Object.assign(this, extra);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(base, ak, path, init = {}) {
  const url = (base || DEFAULT_BASE).replace(/\/+$/, '') + path;
  let res;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        authorization: 'Bearer ' + ak,
        'content-type': 'application/json',
        ...(init.headers || {}),
      },
    });
  } catch (e) {
    throw new ArkError('连不上方舟：' + String((e && e.message) || e), { code: 'NETWORK' });
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || text.slice(0, 200) || ('HTTP ' + res.status);
    throw new ArkError('方舟返回 ' + res.status + '：' + msg, { code: String(res.status), body: json });
  }
  if (!json) throw new ArkError('方舟返回了非 JSON 内容（HTTP ' + res.status + ' ' + url + '）：' + (text.slice(0, 200) || '空响应'), { code: 'BAD_BODY' });
  return json;
}

/**
 * 生成图片（同步：一次请求直接拿结果）。
 * @param opts `{ ak, base, model, prompt, tier, ratio, watermark }`
 * @returns `{ urls, size, usage }`
 */
export async function generateImage(opts) {
  /*
   * 认任何 doubao-seedream-* 的 id（2026-11-09）：新模型（例如还没上架的 5.5）
   * 只要把 id 写进 models.json 就能直接用，不用改这里。
   */
  const wantImg = String(opts.model || '').trim();
  /*
   * 老项目里存的模型值是**旧写法**（实测 测试6 十几个图片节点全是 `seedream_5.0_pro`），
   * 它既不是真 id 也不匹配 `doubao-seedream-*` ⇒ 会静默落到默认模型。
   * 2026-11-13 加别名表：旧写法 / 中文显示名 → 真 id，避免"我明明存了 5.0 pro、
   * 实际却按 5.5 出图"这种无声换模型。别名表里没有的、也不像真 id 的，才落默认。
   */
  const ALIASES = {
    seedream_5_0_pro: 'doubao-seedream-5-0-pro-260628',
    'seedream-5.0-pro': 'doubao-seedream-5-0-pro-260628',
    seedream_5_5: 'doubao-seedream-5-5-261028',
    'seedream-5.5': 'doubao-seedream-5-5-261028',
    seedream_5_0_flash: 'doubao-seedream-5-0-flash-260915',
    seedream_4_5: 'doubao-seedream-4-5-251128',
    seedream_4_0: 'doubao-seedream-4-0-250828',
  };
  const labelHit = Object.keys(IMAGE_MODELS).find(
    (id) => String(IMAGE_MODELS[id].label || '').toLowerCase() === wantImg.toLowerCase(),
  );
  const canon = ALIASES[wantImg.toLowerCase()] || (wantImg === '' ? '' : wantImg) || labelHit || '';
  /* 没指定/不认识时落到 **Seedream 5.5**（2026-11-13，实测已开通、1K/2K 均 200、参考图也 200） */
  const model = (IMAGE_MODELS[canon] || /^doubao-seedream-[\w.-]+$/i.test(canon))
    ? canon : 'doubao-seedream-5-5-261028';
  const size = pixelSize(opts.tier, opts.ratio);
  const body = {
    model,
    prompt: String(opts.prompt || ''),
    size,
    watermark: opts.watermark === true,
    response_format: 'url',
  };
  /*
   * 参考图（2026-11-10）：Seedream 的 images/generations 支持 `image`（单张给字符串、
   * 多张给数组，最多 10 张）。以前这里没接，元素图只能靠文字描述风格。
   * 现在由 service 层把「画风节点绑的图」内联成 data URL 传进来。
   */
  const refs = (Array.isArray(opts.imageUrls) ? opts.imageUrls : []).filter(Boolean).slice(0, 10);
  if (refs.length) body.image = refs.length === 1 ? refs[0] : refs;
  const j = await call(opts.base, opts.ak, '/images/generations', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const items = Array.isArray(j.data) ? j.data : [];
  const urls = items.map((d) => d && d.url).filter(Boolean);
  if (!urls.length) {
    const err = items.find((d) => d && d.error);
    throw new ArkError('图片生成没返回 URL' + (err ? '：' + JSON.stringify(err.error) : ''), { code: 'NO_URL' });
  }
  return { urls, size: items[0].size || size, usage: j.usage || null };
}

/**
 * 提交视频任务。
 * @param opts `{ ak, base, model, prompt, durationSec, ratio, watermark, generateAudio, imageUrls, audioUrls, returnLastFrame }`
 * @returns `{ taskId }`
 */
export async function submitVideo(opts) {
  const model = VIDEO_MODELS[opts.model] ? opts.model : 'doubao-seedance-2-5-260628';
  const cap = VIDEO_MODELS[model];
  /*
   * 2026-12-02：-1 = 跟随输入视频时长（编辑任务）。
   * 官方：编辑时 duration=-1、ratio=adaptive；延长可设 4–30。
   */
  const wantDur = Number(opts.durationSec);
  const dur = wantDur === -1 ? -1 : Math.max(cap.durations[0], Math.min(cap.durations[1], wantDur || 5));
  const content = [{ type: 'text', text: String(opts.prompt || '') }];
  for (const url of opts.imageUrls || []) {
    content.push({ type: 'image_url', image_url: { url: String(url) }, role: 'reference_image' });
  }
  /*
   * 音色参考（2026-11-15）：Seedance 走**全模态参考**，音频和图片一样是 content 里的一项，
   * role 用 `reference_audio`。依据：官方/第三方对接文档明确写了
   * 「first_frame / last_frame 不能与 reference_image / reference_video / reference_audio 混用」，
   * 即 reference_* 是一族、和首尾帧互斥（我们一直只用 reference_image，所以同一族可以并存）。
   * 上限按 skill：音频 ≤10 段、总时长 ≤30s —— 段数在这里挡，时长由调用方（宿主）挡。
   */
  const audioUrls = (Array.isArray(opts.audioUrls) ? opts.audioUrls : []).filter(Boolean).slice(0, 10);
  for (const url of audioUrls) {
    content.push({ type: 'audio_url', audio_url: { url: String(url) }, role: 'reference_audio' });
  }
  /*
   * 参考视频（2026-12-02）：Seedance 2.5 支持最多 10 段、合计 ≤30s。
   * 和 reference_image / reference_audio 同族，可与它们并存（与首尾帧互斥，宿主侧拦）。
   */
  const videoUrls = (Array.isArray(opts.videoUrls) ? opts.videoUrls : []).filter(Boolean).slice(0, 10);
  for (const url of videoUrls) {
    content.push({ type: 'video_url', video_url: { url: String(url) }, role: 'reference_video' });
  }
  const body = {
    model,
    content,
    generate_audio: opts.generateAudio !== false && cap.audio,
    ratio: String(opts.ratio || '16:9'),
    duration: dur,
    watermark: opts.watermark === true,
  };
  if (opts.resolution) body.resolution = String(opts.resolution);
  if (opts.returnLastFrame) body.return_last_frame = true;
  const j = await call(opts.base, opts.ak, '/contents/generations/tasks', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (!j.id) throw new ArkError('提交成功但没拿到任务 id', { code: 'BAD_RESPONSE' });
  return { taskId: String(j.id) };
}

/**
 * 查视频任务。
 * @returns `{ state: 'running'|'done'|'failed', videoUrls, lastFrameUrl, failReason, usage, seed, resolution }`
 */
export async function queryVideo(opts) {
  const j = await call(opts.base, opts.ak, '/contents/generations/tasks/' + encodeURIComponent(opts.taskId), {
    method: 'GET',
  });
  const status = String(j.status || '');
  const urls = j.content && j.content.video_url ? [String(j.content.video_url)] : [];
  const failReason = j.error ? String(j.error.message || j.error.code || '') : '';
  let state = 'running';
  if (status === 'succeeded' && urls.length) state = 'done';
  else if (status === 'failed' || status === 'expired') state = 'failed';
  return {
    state,
    videoUrls: urls,
    lastFrameUrl: j.content && j.content.last_frame_url ? String(j.content.last_frame_url) : '',
    failReason: failReason || (status === 'expired' ? '任务已过期' : ''),
    usage: j.usage || null,
    seed: j.seed,
    resolution: j.resolution,
    status,
  };
}

/**
 * 下载产物到本地（方舟 URL 只活 24 小时、最多下载 100 次，必须立刻落盘）。
 * @returns `{ bytes, path }`
 */
export async function download(url, destPath) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new ArkError('下载产物失败 HTTP ' + res.status, { code: 'DOWNLOAD' });
  const buf = Buffer.from(await res.arrayBuffer());
  const fs = await import('node:fs');
  const path = await import('node:path');
  const sniff = (b) => {
    if (b[0] === 0xff && b[1] === 0xd8) return '.jpg';
    if (b[0] === 0x89 && b[1] === 0x50) return '.png';
    /* RIFF 是个"盒子"：第 8–11 字节才是真类型。WAV = 'WAVE'，WebP = 'WEBP'。
       2026-12-02：Seed Audio 1.5 返回的 wav 被当成 .webp 存了下来（803KB 的"图"），这条就是补的。 */
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) {
      const tag = Buffer.from(b.slice(8, 12)).toString('ascii');
      if (tag === 'WAVE') return '.wav';
      if (tag === 'WEBP') return '.webp';
      return '.wav';
    }
    if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79) return '.mp4';
    return '';
  };
  let finalPath = destPath;
  const real = sniff(buf);
  const cur = path.extname(destPath).toLowerCase();
  if (real && real !== cur) finalPath = destPath.slice(0, destPath.length - cur.length) + real;
  fs.mkdirSync(path.dirname(finalPath), { recursive: true });
  fs.writeFileSync(finalPath, buf);
  return { bytes: buf.length, path: finalPath };
}

/** 从凭据文件读 ARK_API_KEY。永远不要把返回值打到日志里。 */
export function readAccessKey(fs, file) {
  try {
    const m = /ARK_API_KEY\s*:\s*["']?([A-Za-z0-9_\-]+)/.exec(fs.readFileSync(file, 'utf8'));
	/* 同上：流式 refs 用逗号连写，\S+ 会把逗号吞进去（2026-11-03） */
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

/**
 * 音频生成（豆包语音 / 音频生成，非流式 HTTP）。
 *
 * 接口：`POST https://openspeech.bytedance.com/api/v3/tts/create`
 * 鉴权：`X-Api-Key`（新版控制台的 API Key；旧版是 X-Api-App-Id + X-Api-Access-Key）
 * 返回：`{ audio: base64, url: 2h有效地址, duration, original_duration, subtitle? }`
 *
 * @param opts `{ ak, model, prompt, format?, speaker?, sampleRate? }`
 * @returns `{ audioB64, url, duration, originalDuration }`
 */
export async function generateAudio(opts) {
  /* 语音合成大模型 3.0 走的是另一套请求（req_params + X-Api-Resource-Id），见 generateTts3。
     这里只做分发，service.js 那边一个字节都不用改。 */
  const wantModel = String((opts && opts.model) || '');
  /* 三条音频线按模型名分发（2026-12-02）：
   *   seed-audio-1.5 → 方舟 /contents/generations（Seed Audio 1.5，账号已开通）
   *   seed-tts-3.0   → 豆包语音 /api/v3/tts/unidirectional（TTS 3.0，账号未开通）
   *   其它           → 豆包语音 /api/v3/tts/create（音频生成 1.0）
   * ⚠ 前两者用的 key 不是同一把（方舟 ark-… / 豆包语音 UUID）——由 service.js 的 audio 分支挑 key。 */
  if (AUDIO15_MODELS[wantModel]) return generateAudioArk15(opts);
  if (TTS3_MODELS[wantModel]) return generateTts3(opts);
  const model = AUDIO_MODELS[opts.model] ? opts.model : 'seed-audio-1.0';
  const format = String(opts.format || 'mp3');
  const body = {
    model,
    text_prompt: String(opts.prompt || '').slice(0, 3000),
    audio_config: { format },
  };
  if (opts.speaker) body.references = [{ speaker: String(opts.speaker) }];
  if (opts.sampleRate) body.audio_config.sample_rate = Number(opts.sampleRate);

  let reqId = '';
  try { reqId = globalThis.crypto && globalThis.crypto.randomUUID ? globalThis.crypto.randomUUID() : ''; } catch { /* 忽略 */ }
  const res = await fetch(SPEECH_BASE + '/api/v3/tts/create', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': String(opts.ak || ''),
      ...(reqId ? { 'X-Api-Request-Id': reqId } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let j = null;
  try { j = JSON.parse(text); } catch { /* 非 JSON 就当错误处理 */ }
  if (!res.ok) {
    throw new ArkError('音频生成 HTTP ' + res.status + '：' + ((j && (j.message || j.msg)) || text.slice(0, 200)), { code: 'AUDIO_HTTP' });
  }
  if (!j) throw new ArkError('音频生成返回不是 JSON：' + text.slice(0, 200), { code: 'AUDIO_BAD' });

  const audioB64 = String(j.audio || (j.data && j.data.audio) || '');
  const url = String(j.url || (j.data && j.data.url) || '');
  // code 的成功值文档没写死；只要带了音频数据/地址就当成功（失败时不会带）
  if (!audioB64 && !url) {
    throw new ArkError('音频生成失败 code=' + String(j.code) + '：' + String(j.message || j.msg || ''), { code: String(j.code || 'AUDIO_FAIL') });
  }
  return {
    audioB64,
    url,
    duration: Number(j.duration || (j.data && j.data.duration) || 0) || 0,
    originalDuration: Number(j.original_duration || (j.data && j.data.original_duration) || 0) || 0,
  };
}

/**
 * Seed Audio 1.5（方舟 /contents/generations，同步）。
 *
 * @param opts `{ ak（**方舟** key）, base, model, prompt }`
 * @returns 与 generateAudio 同形状 `{ audioB64:'', url, duration, originalDuration }`
 *          —— URL 交给 service.js 的 `ark.download()` 落地成本地 wav。
 */
export async function generateAudioArk15(opts) {
  const key = String((opts && opts.model) || '');
  const conf = AUDIO15_MODELS[key] || AUDIO15_MODELS['seed-audio-1.5'];
  const text = String((opts && opts.prompt) || '').slice(0, 3000);
  if (!text.trim()) throw new ArkError('音频生成 1.5 没有文本', { code: 'AUDIO_EMPTY' });

  /*
   * 参考音频（2026-12-02 实测通了，别自己编字段）：
   *   content 里加一条 audio_url，**必须**带 role，否则 400：
   *     "is required for audio_url; supported values: reference_audio, separate_audio"
   *   · role=reference_audio → 用这段音频的音色去念 text（音色参考）
   *   · role=separate_audio  → 把这段音频按 text 的要求分离/改写
   *   音频写法是 data URL，且**子类型只收 wav / mp3**
   *     （`data:audio/mpeg;…` 会被拒：UnsupportedAudioFormat，必须是 `data:audio/mp3;…`）
   * 实测返回 200，产物仍是 TOS 签名 URL 的 WAV。
   */
  const refs = (Array.isArray(opts && opts.audioRefs) ? opts.audioRefs : [])
    .map((x) => String(x || ''))
    .filter(Boolean)
    .slice(0, 3);
  const content = [{ type: 'text', text }];
  for (const url of refs) {
    content.push({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' });
  }

  const j = await call(opts.base, opts.ak, '/contents/generations', {
    method: 'POST',
    body: JSON.stringify({ model: conf.model, content }),
  });
  const audios = (j && j.content && Array.isArray(j.content.audios)) ? j.content.audios : [];
  const url = String((audios[0] && audios[0].url) || '');
  if (!url) {
    throw new ArkError('音频生成 1.5 没返回音频：' + JSON.stringify(j || {}).slice(0, 200), { code: 'AUDIO_FAIL' });
  }
  const u = (j && j.usage) || {};
  return {
    audioB64: '',
    url,
    duration: Number(u.final_duration_ms || u.duration_ms || 0) / 1000,
    originalDuration: Number(u.duration_ms || 0) / 1000,
    model: String((j && j.model) || conf.model),
    requestId: String((j && j.id) || ''),
  };
}

/**
 * 语音合成大模型 3.0（Seed TTS 3.0）—— 同步接口。
 *
 * 请求体/头和「音频生成」完全不同，别混用（混了会 400 或 45000030）：
 * ```json
 * { "user": { "uid": "filmflow" },
 *   "req_params": { "text": "…", "speaker": "zh_female_vv_uranus_bigtts",
 *                   "sample_rate": 24000,
 *                   "audio_params": { "format": "mp3", "speech_rate": 0 },
 *                   "additions": "{\"disable_markdown_filter\":true}" } }
 * ```
 * 返回：JSON（同步）里的 `audio`(base64) / `url` / `duration`；也兼容 SSE 形态（逐行 data:）。
 *
 * @param opts `{ ak, model, prompt, format?, speaker?, sampleRate?, speechRate? }`
 * @returns 与 generateAudio 同形状 `{ audioB64, url, duration, originalDuration }`
 */
export async function generateTts3(opts) {
  const model = TTS3_MODELS[String(opts && opts.model)] ? String(opts.model) : 'seed-tts-3.0';
  const conf = TTS3_MODELS[model];
  const format = ['mp3', 'pcm', 'ogg_opus'].includes(String(opts.format)) ? String(opts.format) : 'mp3';
  const text = String((opts && opts.prompt) || '').slice(0, conf.maxChars);
  if (!text.trim()) throw new ArkError('TTS 3.0 没有文本', { code: 'AUDIO_EMPTY' });

  const audioParams = { format };
  if (Number.isFinite(Number(opts.speechRate))) audioParams.speech_rate = Number(opts.speechRate);
  const body = {
    user: { uid: 'filmflow' },
    req_params: {
      text,
      speaker: String(opts.speaker || conf.speaker),
      sample_rate: Number(opts.sampleRate || 24000),
      audio_params: audioParams,
      /* 这几个开关在官方样例里是"塞进 JSON 字符串"的，不是对象 */
      additions: JSON.stringify({ disable_markdown_filter: true, enable_latex_tn: false }),
    },
  };

  let reqId = '';
  try { reqId = globalThis.crypto && globalThis.crypto.randomUUID ? globalThis.crypto.randomUUID() : ''; } catch { /* 忽略 */ }
  const res = await fetch(SPEECH_BASE + '/api/v3/tts/unidirectional', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': String(opts.ak || ''),
      'X-Api-Resource-Id': conf.resourceId,
      ...(reqId ? { 'X-Api-Request-Id': reqId } : {}),
    },
    body: JSON.stringify(body),
  });
  const raw = await res.text();

  /* ① 同步 JSON */
  let j = null;
  try { j = JSON.parse(raw); } catch { /* 可能是 SSE */ }

  /* ② SSE：逐行 `data: {…}`，把 data 里的 base64 拼起来 */
  if (!j && /(^|\n)data:/.test(raw)) {
    const chunks = [];
    let code = 0; let msg = '';
    for (const line of raw.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      try {
        const d = JSON.parse(line.slice(5).trim());
        if (d.code !== undefined && d.code !== 0 && d.code !== 20000000) { code = d.code; msg = String(d.message || ''); }
        if (d.data) chunks.push(d.data);
      } catch { /* 忽略非 JSON 行 */ }
    }
    if (!chunks.length) {
      throw new ArkError('TTS 3.0 失败 code=' + code + '：' + (msg || raw.slice(0, 200)), { code: String(code || 'TTS3_FAIL') });
    }
    return { audioB64: chunks.join(''), url: '', duration: 0, originalDuration: 0 };
  }

  if (!j) throw new ArkError('TTS 3.0 返回不是 JSON：' + raw.slice(0, 200), { code: 'AUDIO_BAD' });
  /* 同步接口的 code/message 有时包在 header 里：`{header:{code,message}, data:{audio|url}}` */
  const head = (j && j.header) || {};
  const audioB64 = String(j.audio || (j.data && j.data.audio) || '');
  const url = String(j.url || (j.data && j.data.url) || j.audio_url || '');
  const apiCode = (j.code !== undefined ? j.code : head.code);
  if (!res.ok || (!audioB64 && !url)) {
    const code = String(apiCode !== undefined ? apiCode : res.status);
    const m = String(j.message || j.msg || head.message || raw.slice(0, 200));
    /* 把最常见的"资源没开通"翻成人话，别让人对着 45000030 猜 */
    const hint = code === '45000030'
      ? '（火山控制台还没开通「语音合成大模型 3.0」这个资源：控制台 → 豆包语音 → 语音合成大模型3.0 → 开通）'
      : '';
    throw new ArkError('TTS 3.0 失败 code=' + code + '：' + m + hint, { code });
  }
  return {
    audioB64,
    url,
    duration: Number(j.duration || (j.data && j.data.duration) || 0) || 0,
    originalDuration: Number(j.original_duration || 0) || 0,
  };
}
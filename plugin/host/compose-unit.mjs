/**
 * 生成单元提示词（Seedance 2.5 口径）—— 六段结构 + 整数秒时间轴。
 *
 * 为什么单独一个文件（2026-11-15）：用户问「测试6 的视频提示词是否符合 sd2.5」——
 * 实测 14/14 都不合格：全是「镜头N」分段（2.0 写法）、0 份带【画风】、0 份带【参考素材职责】。
 * 根因是旧 composer 只会拼「【事件脚本】+【保持一致】」，而 agent 写的东西会整份盖上去。
 * 现在**结构由程序钉死**，agent 只负责事件脚本的文字（见 index.js 里 adoptAgentScript）。
 *
 * 依据：docs/sd25-pe-SKILL.md、docs/提示词-按模型规范.md §二、guides/seedance-2.5.md
 */

/** 段标题（顺序即输出顺序） */
const SECTIONS = ['【生成目标】', '【画风】', '【参考素材职责】', '【主体与关系】', '【事件脚本】', '【保持一致】'];

/** 秒数格式化：整数秒，最多一位小数（时长列可能有 2.5 这种） */
const secOf = (n) => {
  const v = Math.round(Number(n) * 10) / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
};

/** 去句末标点 */
const cleanTail = (s) => String(s || '').replace(/[\s　]+$/, '').replace(/[。．.；;，,]+$/, '');

/** 场景前缀：`卧室｜林睁开眼。` → `卧室` */
function scenePrefix(pic) {
  const m = /^([^｜|]{1,16})[｜|]/.exec(String(pic || ''));
  return m ? m[1].trim() : '';
}

/** 画面正文（去掉 场景｜ 前缀） */
function picBody(pic) {
  const s = String(pic || '');
  const i = s.search(/[｜|]/);
  let body = i >= 0 ? s.slice(i + 1) : s;
  /* 「地上：楼与楼之间的旧街…」这种短标签前缀去掉，别让时间轴读成"地上：…" */
  const m = /^([^：:]{1,6})[：:]\s*(.+)$/.exec(body);
  if (m && !/[，。]/.test(m[1])) body = m[2];
  return cleanTail(body);
}

/**
 * 台词/声音列 → 括号里的内容。
 * 支持 `音效：xxx`、`{角色：台词}`、`角色：台词`、多种用「；」分隔。
 */
function lineToParen(line) {
  const raw = String(line || '').trim();
  if (!raw) return '';
  const bits = raw.split(/[；;]/).map((x) => x.trim()).filter(Boolean);
  const outs = [];
  for (const b of bits) {
    const sfx = /^(音效|环境音|音效声)[：:]\s*(.+)$/.exec(b);
    if (sfx) {
      outs.push('音效：' + cleanTail(sfx[2]));
      continue;
    }
    /* 台词列可能写成「林（语气迟疑）：就一次」——语气要单独前置，不要塞进 {…} 里 */
    const tone = /^([^（(]{1,12})[（(]([^）)]{2,20})[）)]\s*[：:]\s*(.+)$/.exec(b);
    if (tone) {
      outs.push('（' + tone[2] + '）' + tone[1].trim() + '：{' + cleanTail(tone[3]) + '}');
      continue;
    }
    const br = /^\{(.+?)[：:]\s*(.+?)\}$/.exec(b);
    if (br) {
      outs.push(br[1].trim() + '：{' + cleanTail(br[2]) + '}');
      continue;
    }
    const sp = /^([^：:]{1,12})[：:]\s*(.+)$/.exec(b);
    if (sp) {
      outs.push(sp[1].trim() + '：{' + cleanTail(sp[2]) + '}');
      continue;
    }
    /* 纯描述（没有「音效：」前缀）当音效处理，别丢 */
    outs.push('音效：' + cleanTail(b));
  }
  return outs.join('；');
}

/** 时间轴切段：按 rows 的时长累加 */
function sliceTimeline(rows, totalSec) {
  const durs = rows.map((r) => Math.max(0, Number(r.dur) || 0));
  let sum = durs.reduce((a, b) => a + b, 0);
  const want = Number(totalSec) || sum;
  /* 时长缺失/对不上：按行数均分，保证末段 = total */
  if (!sum || Math.abs(sum - want) > 0.51) {
    const each = want / Math.max(1, rows.length);
    for (let i = 0; i < durs.length; i += 1) durs[i] = each;
    sum = want;
  }
  const out = [];
  let t = 0;
  const sec = (n) => (Number.isInteger(n) ? String(n) : Number(n).toFixed(1));
  for (let i = 0; i < rows.length; i += 1) {
    const start = t;
    const end = i === rows.length - 1 ? want : Math.round((t + durs[i]) * 10) / 10;
    out.push({ start, end, startLabel: sec(start) + '-' + sec(end) + 's', endLabel: sec(end) + 's', row: rows[i] });
    t = end;
  }
  return out;
}

/** 有图主体的定位句（只用名字与 kind，不编造参考图里看不出的细节） */
function subjectLine(kind, name) {
  if (kind === 'person') return name + '是画面里的人物，长相与服装以 @图片 参考为准';
  if (kind === 'scene') return name + '是这一镜的场所，空间关系与陈设以 @图片 参考为准';
  if (kind === 'prop') return name + '是画面里的道具，形制与材质以 @图片 参考为准';
  return name;
}

/**
 * 拼一份单元提示词。
 * @param {object} input `{ rows, refs, durationSec, title }`
 * @returns {string}
 */
export function composeUnitPromptV2(input) {
  const rows = Array.isArray(input && input.rows) ? input.rows.filter(Boolean) : [];
  /*
   * 编号必须和**实际提交的图**一一对应（2026-11-16 u07 人物错位事故）：
   * refsBlock 只发 `state!=='skip' && !off && 有图` 的元素，这里就必须按同一个筛子编号 ——
   * 否则某个主体被"这一片不用/跳过"之后，提示词里的 @图片N 整体前移一位，脸就贴错了。
   */
  const refs = Array.isArray(input && input.refs)
    ? input.refs.filter((r) => r && r.state !== 'skip' && !r.off && (r.images || []).length)
    : [];
  const totalSec = Number(input && input.durationSec) || rows.reduce((a, r) => a + (Number(r.dur) || 0), 0);
  if (!rows.length) return '';

  /* ── 编号：按 refs 顺序，同元素多图合并成一个区间 ── */
  const numbered = [];
  let n = 0;
  for (const r of refs) {
    const k = Math.max(1, (r.images || []).length);
    /* 同一个名字的元素相邻出现（refs.json 里重复建过两条「林」）→ 合并成一个编号区间，
       否则职责段会写两遍"保林的长相"，而实际提交的图是两张。 */
    const prev = numbered[numbered.length - 1];
    if (prev && prev.kind === r.kind && prev.name === r.name) {
      prev.to = n + k;
      prev.images = [...(prev.images || []), ...(r.images || [])];
      n += k;
      continue;
    }
    numbered.push({ ...r, from: n + 1, to: n + k });
    n += k;
  }

  /* ── ① 生成目标 ── */
  const scenes = [...new Set(rows.map((r) => scenePrefix(r.pic)).filter(Boolean))];
  const sceneTxt = scenes.length === 1 ? scenes[0] : scenes.join(' → ');
  const named = [...new Set(numbered.filter((x) => x.kind === 'person').map((x) => x.name))];
  const who = named.length ? named.join('与') : '';
  const first = picBody(rows[0].pic);
  const last = picBody(rows[rows.length - 1].pic);
  const eventTxt = first === last ? first : first + '，随后' + last;
  /* 认得人物就「谁在哪儿，干了什么」；认不出就「哪儿，干了什么」——别硬写"画面在…" */
  const place = sceneTxt ? sceneTxt + '，' : '';
  /*
   * 画面内容自己就以人物名开头时，别再补「谁在…」——
   * 否则出「林在家，林在桌前吃早餐」这种叠字（2026-11-15 实测，u03 就是这样）。
   *
   * 也不写「共 N 秒」：总时长是接口参数（sd25-pe：总体输出时长由生成参数设置，不要另写"生成 N 秒视频"）。
   * 之前这里写的是各镜之和，而实际提交的 duration 是向上取整 ⇒ 提示词说 4 秒、请求发 5 秒，自己跟自己打架。
   */
  const body = eventTxt || '推进';
  const startsWithWho = !!who && named.some((nm) => body.startsWith(nm));
  const goal = (who && !startsWithWho ? who + '在' + place : place) + body + '。';

  /* ── ② 画风 ── */
  /*
   * 逐镜画风不同时才分段。分段记号必须和 ⑤ 同一种：整数秒时间轴。
   * 以前这里写 `镜头1：…`（2.0/故事板的写法），2.5 的提示词里不该出现 —— 用户 2026-11-15 定的。
   */
  /*
   * 2026-12-02：表格「画风」列取消，画风文字由调用方传进来（来自「口径」节点）；
   * 没传才回落到旧的行内 look 列（迁移期的老数据）。
   */
  const looksIn = Array.isArray(input && input.looks)
    ? input.looks.map((x) => String((x && x.text) || '').trim()).filter(Boolean)
    : [];
  let lookTxt = '';
  if (looksIn.length === 1) lookTxt = looksIn[0];
  else if (looksIn.length > 1) {
    const uniq = [...new Set(looksIn)];
    lookTxt = uniq.join('；');
  } else {
    const looksAll = rows.map((r) => String(r.look || '').trim());
    const uniqLooks = [...new Set(looksAll.filter(Boolean))];
    if (uniqLooks.length === 1) lookTxt = uniqLooks[0];
    else if (uniqLooks.length > 1) {
      const per = [];
      const ticks0 = sliceTimeline(rows, totalSec);
      looksAll.forEach((x, i) => { if (x) per.push((ticks0[i] ? ticks0[i].startLabel : '第' + (i + 1) + '段') + '：' + x); });
      lookTxt = per.join('；');
    }
  }

  /* ── ③' 参考视频（2026-12-02）── */
  const videosIn = Array.isArray(input && input.videos) ? input.videos.filter(Boolean) : [];
  const videoLines = [];
  videosIn.forEach((v, i) => {
    videoLines.push('@视频' + (i + 1) + ' 参考' + String(v.duty || '画面运镜与动作节奏') + '，不照抄片中人物身份与场景');
  });

  /* ── ③ 参考素材职责 ── */
  const duties = [];
  for (const x of numbered) {
    const rng = x.from === x.to ? '@图片' + x.from : '@图片' + x.from + '~@图片' + x.to;
    /* 一个主体配多张图时必须说清「同一个人」，否则模型会当成多个人，或者按第一张定脸（u07 事故）。 */
    const same = (x.from === x.to ? '' : '（同一' + (x.kind === 'person' ? '人' : '物') + '的不同视角或状态，只生成一个）');
    if (x.kind === 'look') {
      duties.push(rng + '是画风参考：只取媒介、笔触、色域、质感与颗粒，不照抄内容与构图');
    } else if (x.kind === 'person') {
      duties.push(rng + '是主体参考' + same + '：保持' + x.name + '的长相、发型与服装一致');
    } else if (x.kind === 'scene') {
      duties.push(rng + '是场景参考' + same + '：只取' + x.name + '的空间关系与陈设，不照抄它的光线与构图');
    } else if (x.kind === 'prop') {
      duties.push(rng + '是道具参考' + same + '：保持' + x.name + '的形制与材质一致');
    } else {
      duties.push(rng + '是参考图：用途以事件脚本为准');
    }
  }

  /*
   * ── ③·音 音色参考（2026-11-15）──
   * 用户可以给角色挂一段现成音频（音频节点里"放音频"或元素绑定），单元要对它写
   * 「参考@音频N中的音色」，提交时同一批路径作为 reference_audio 发出去。
   * 编号独立于图片，按 refs 顺序，避免和 @图片N 互相挤号。
   */
  const voicesIn = Array.isArray(input && input.voices) ? input.voices.filter((v) => v && v.src) : [];
  let an = 0;
  for (const v of voicesIn) {
    an += 1;
    const nm = String((v.el && v.el.name) || v.name || '');
    duties.push('@音频' + an + '是' + (nm ? '「' + nm + '」的音色' : '音色') + '参考：说话时参考@音频' + an + '中的音色，只取嗓音，不照搬它的语气与内容');
  }

  /* ── ④ 主体与关系 ── */
  const subjects = [];
  const seenName = new Set();
  for (const x of numbered) {
    if (x.kind === 'look' || seenName.has(x.name)) continue;
    seenName.add(x.name);
    subjects.push(subjectLine(x.kind, x.name));
  }
  /* 出现在画面里但没有参考图的场景/道具：明说"按文字生成"，别让模型去猜图 */
  const noImgScenes = scenes.filter((s) => !numbered.some((x) => x.name === s));
  if (noImgScenes.length) subjects.push(noImgScenes.join('、') + ' 没有参考图，按文字生成');
  subjects.push('画面里不出现参考图之外的陌生人物');

  /* ── ⑤ 事件脚本（整数秒时间轴） ── */
  const beats = [];
  /*
   * 官方 sd25-pe SKILL（.agents/skills/sd25-pe/SKILL.md:370-373）给的事件脚本骨架是：
   *   开始时：<人物、道具和场景状态>
   *   主要事件：<连续动作或事件>
   *   结束时：<人物位置、道具归属或最终画面状态>
   * 我们只写「0-3s：景别，机位，动作」是**分镜清单**，缺首尾状态，模型不知道从什么状态开始、
   * 要落到什么状态 —— 这就是"草率"的实质。现在把首尾状态补上，时间轴作为"主要事件"的细分保留。
   */
  /*
   * 开始时/结束时只写**表格里真的写了状态**的那种（"已经""正坐着""手里拿着"…）。
   * 表格只写了一个动作时，把它们抄一遍只是重复 —— 官方 sd25-pe SKILL:379 明确说
   * 「不要为了填满模板编造用户没有要求的…」，所以宁可不写，也不拿动作冒充状态。
   */
  const STATE_RE = /(已经|正在|正|坐在|站在|躺在|靠在|手里|手上|怀里|身上穿|戴着|背着|门开|门关|空无一人|没有人)/;
  /*
   * 代词换成名字（2026-11-15 体检一直在报：「他/她」在事件脚本里没有指代对象）。
   * 视频模型不看上下文猜代词，"抬起头看她" 有一半概率被安到错的人身上（u07 人物错位的同类）
   * sd25-pe:420 也是这条：站位和台词不互换，写能观察到的具体对象。
   * 只做**能确定**的替换：本单元人物固定、且这一句里只点到一个人时，剩下的他/她就是另一个人。
   * 「它」**不换**（2026-11-16 实测踩到）：表里写「抓住设备的边缘，把它往旁边推开」，
   * 把「它」当人换成了「把林往旁边推开」—— 对象直接反了。它指东西，前面点名过就够模型认。
   */
  const personsOf = [...new Set(numbered.filter((x) => x.kind === 'person').map((x) => x.name))];
  const resolvePronoun = (txt) => {
    const s = String(txt || '');
    if (!/[他她]/.test(s) || !personsOf.length) return s;
    const named = personsOf.filter((nm) => s.includes(nm));
    if (named.length > 1) return s;
    const target = named.length === 1 ? personsOf.find((nm) => nm !== named[0]) : (personsOf.length === 1 ? personsOf[0] : '');
    if (!target) return s;
    return s
      .replace(/([看朝望])[他她]/g, (m, v) => v + '向' + target)   /* 看她 → 看向林 */
      .replace(/对[他她]/g, '对' + target)                          /* 对她说 → 对林说（"对向…说"不成话） */
      .replace(/[他她]/g, target);
  };
  const stateOf = (r) => { const b = picBody(r.pic); return STATE_RE.test(b) ? b : ''; };
  const sceneFirst = scenePrefix(rows[0].pic);
  const stFirst = resolvePronoun(stateOf(rows[0]));
  const startState = stFirst ? '开始时：' + (sceneFirst ? sceneFirst + '里，' : '') + stFirst + '。' : '';
  for (const t of sliceTimeline(rows, totalSec)) {
    const r = t.row;
    const shot = String(r.shot || '').trim() || '中景';
    const mv = String(r.move || '').trim();
    const cam = !mv || /^(固定|固定镜头|不动|静止|固定机位)$/.test(mv) ? '固定机位' : mv;
    const body = resolvePronoun(picBody(r.pic));
    const paren = lineToParen(r.line);
    const head = secOf(t.start) + '-' + secOf(t.end) + 's：' + shot + '，' + cam + '，';
    beats.push(head + body + (paren ? '（' + paren + '）' : ''));
  }

  /* ── ⑥ 保持一致 ── */
  const keep = [];
  if (scenes.length) keep.push('同一场景：' + scenes.join(' → '));
  const personsAll = [...new Set(numbered.filter((x) => x.kind === 'person').map((x) => x.name))];
  if (personsAll.length) keep.push(personsAll.map((x) => x + '同一张脸、同一件衣服').join('；'));
  const scenesAll = [...new Set(numbered.filter((x) => x.kind === 'scene').map((x) => x.name))];
  if (scenesAll.length) keep.push(scenesAll.map((x) => x + '同一空间关系与陈设').join('；'));
  const propsAll = [...new Set(numbered.filter((x) => x.kind === 'prop').map((x) => x.name))];
  if (propsAll.length) keep.push(propsAll.map((x) => x + '同一形制与材质').join('；'));
  for (const r of rows) {
    for (const piece of String(r.note || '').split(/[；;]/).map((x) => x.trim()).filter(Boolean)) {
      /* `结束状态：…` 是旧表迁移进来的字段，不是给模型的约束（和 notePiecesOf 同一口径） */
      if (/^结束状态[：:]/.test(piece)) continue;
      /* 备注写「不要BGM」时别再挂一遍 —— 下面 tail 已经硬性带了，重复两句只是噪音 */
      if (/^不要\s*BGM$/i.test(piece)) continue;
      /*
       * 备注把 tail 那几句又抄了一遍时也别重复（2026-11-16 实测：u13 的【保持一致】里
       * 「只保留环境音…不要字幕…」出现了两遍，因为备注列也写了同样的句子）。
       * 判据：这一片断里只要同时出现"不要 BGM / 画面里不出现任何文字 / 只保留环境音"之一，
       * 就认为它在重复 tail 的语义，跳过。
       */
      if (/不要\s*BGM|不要字幕|不要水印|画面里不出现任何文字|只保留环境音/i.test(piece)) continue;
      if (!keep.includes(piece)) keep.push(piece);
    }
  }
  const tail = '只保留环境音与动作音效，**不要 BGM**；不要字幕、不要水印，画面里不出现任何文字。**不要 BGM**';
  keep.push(tail);

  const parts = [];
  parts.push(SECTIONS[0]);
  parts.push(goal);
  if (videoLines.length) { parts.push('【参考视频】'); parts.push(videoLines.join('\n')); }
  if (lookTxt) { parts.push(SECTIONS[1]); parts.push(lookTxt); }
  if (duties.length) { parts.push(SECTIONS[2]); parts.push(duties.join('；') + '。'); }
  parts.push(SECTIONS[3]);
  parts.push(subjects.join('；') + '。');
  parts.push(SECTIONS[4]);
  if (startState) parts.push(startState);
  parts.push(beats.join('\n'));
  const stLast = resolvePronoun(stateOf(rows[rows.length - 1]));
  /*
   * 末镜的"状态"本来就是末段动作的原话（同一个 pic 派生出来的），再抄一遍「结束时：…」
   * 只是噪音 —— 用户 2026-11-15 说的"草率"里就有这个：骨架填满了，信息量是零。
   * 只有当它真带了末段动作里没有的字（例如时长 0、该镜没进时间轴）才写。
   */
  const lastBeat = beats.length ? beats[beats.length - 1] : '';
  const endIsDup = !!stLast && lastBeat.includes(stLast);
  if (stLast && !endIsDup && !(rows.length === 1 && stLast === stFirst)) parts.push('结束时：' + stLast + '。');
  /* 多镜一单元时明说"动作连续"，否则模型容易按切镜处理，人物位置/朝向会跳 */
  if (rows.length > 1) parts.push('（以上为同一段连续动作，镜间不切场景、人物位置与朝向连续变化）');
  parts.push(SECTIONS[5]);
  parts.push(keep.join('；') + '。');
  return parts.join('\n');
}

/**
 * 体检：只报"违反规范"的硬项，不改文字。
 * @param {string} text 拼好的提示词
 * @param {{durationSec?:number, rows?:Array}} [opts]
 * @returns {{ok:boolean, issues:string[]}}
 */
export function lintComposedPrompt(text, opts) {
  const s = String(text || '');
  const issues = [];
  const o = opts || {};
  for (const sec of [SECTIONS[0], SECTIONS[3], SECTIONS[4], SECTIONS[5]]) {
    if (!s.includes(sec)) issues.push('缺段：' + sec);
  }
  const body = s.split(SECTIONS[4])[1] ? s.split(SECTIONS[4])[1].split(SECTIONS[5])[0] : '';
  if (/镜头\s*\d+\s*[：:]/.test(body)) issues.push('【事件脚本】里用了「镜头N：」，2.5 要用整数秒时间轴');
  const times = [...body.matchAll(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*s/g)].map((m) => [Number(m[1]), Number(m[2])]);
  if (!times.length) {
    if (body.trim()) issues.push('【事件脚本】没有整数秒时间轴（形如 0-3s：…）');
  } else {
    if (times[0][0] !== 0) issues.push('时间轴没有从 0s 开始');
    for (let i = 1; i < times.length; i += 1) {
      if (Math.abs(times[i][0] - times[i - 1][1]) > 0.01) {
        issues.push('时间轴不连续：' + times[i - 1][1] + 's → ' + times[i][0] + 's');
        break;
      }
    }
    const want = Number(o.durationSec) || 0;
    if (want && Math.abs(times[times.length - 1][1] - want) > 0.51) {
      issues.push('时间轴末段 ' + times[times.length - 1][1] + 's ≠ 单元时长 ' + want + 's');
    }
  }
  if (/16:9|9:16|4:3|3:4|1:1/.test(s)) issues.push('正文里出现了画幅参数（应交给参数面板）');
  if (/\b\d{3,4}\s*p\b/i.test(s)) issues.push('正文里出现了清晰度参数');
  if (/\b\d{1,2}\s*fps\b/i.test(s)) issues.push('正文里出现了帧率参数');
  /* ① 无指代的人称代词（用户 2026-11-15：「他」是个什么？）*/
  if (/[他她它]|他们|她们|它们/.test(body)) {
    issues.push('【事件脚本】出现无指代的人称代词（他/她/它）：要么写成人物名，要么写成具体朝向（如"看向画外右侧的柜台方向"）');
  }
  /* ② 台词没有语气/情绪（官方 sd25-pe SKILL:141 允许并建议补"表情、动作和语气"）*/
  for (const line of body.split('\n')) {
    if (!/台词：\{/.test(line)) continue;
    const before = line.split('台词：')[0];
    if (!/(语气|低声|小声|喃喃|迟疑|停顿|压低|急促|平静|冷淡|发抖|颤|笑着说|叹气|喊|吼|轻声|沉声|咬牙|急促)/.test(before)) {
      issues.push('台词没有语气或情绪：' + line.slice(0, 40) + '…（应写成"语气迟疑，压低声音：{林：就一次}"）');
    }
  }
  /* ③ 开始时/结束时只是把首末镜画面又抄了一遍，没有写状态 */
  if (/开始时：/.test(s) && /结束时：/.test(s)) {
    const g = (k, next) => { const i = s.indexOf(k); if (i < 0) return ''; const r = s.slice(i + k.length); const j = r.indexOf(next); return (j >= 0 ? r.slice(0, j) : r).trim(); };
    const st = g('开始时：', '\n'), en = g('结束时：', '\n');
    const firstBeat = (body.match(/s\s*[：:]\s*([^\n]+)/) || ['', ''])[1] || '';
    const lastBeat = (body.match(/s\s*[：:]\s*([^\n]+)(?![\s\S]*s\s*[：:])/) || ['', ''])[1] || '';
    if (st && (firstBeat.includes(st.replace(/^.*，/, '').replace(/。$/, '')) || st.replace(/^[^，]*，/, '').replace(/。$/, '') === firstBeat.replace(/。/g, ''))) {
      issues.push('「开始时：」只是重复首镜画面，应写状态（谁在哪、什么姿势、道具在哪）');
    }
    if (en && lastBeat && en.replace(/。$/, '') === lastBeat.replace(/。/g, '')) {
      issues.push('「结束时：」只是重复末镜画面，应写落点状态（人物位置、道具归属、最终画面）');
    }
  }
  
  const bgm = (s.match(/不要\s*BGM/gi) || []).length;
  if (bgm < 2) issues.push('「不要 BGM」要在首尾各写一次（sd2.5 的 BGM 约束靠重复）');
  if (/<[^<>\n]{1,20}(声|音)[^<>\n]{0,10}>/.test(s)) issues.push('声音用了尖括号记号，应写成「音效：…」');
  return { ok: issues.length === 0, issues };
}

export { SECTIONS };

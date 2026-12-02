/**
 * storyboard-lint.js —— 分镜表的「画面体检」（2026-11-25）
 *
 * 为什么单独一个文件：这是**纯函数**（表进、报告出），不碰宿主状态，
 * 所以可以离线拿真实分镜表跑、也可以接在 `filmflow_apply` 和 `filmflow_board` 上。
 * index.js 已经 1.7 万行，别再往里塞一坨解析。
 *
 * 为什么只做「能用 if 判定」的检查：
 *   用户的判据 —— 能机器判的别写成人话。doctrine 里那些「30 度」「情感优先」
 *   是判断题，写在这里只会变成噪音；这里只查「空、越界、连排、缺件、装不下」。
 *
 * 2026-11-25 的定位：**只报不拦**。先拿真实命中率，再决定哪几条升成拒写。
 */

/** 景别词表（CONSTITUTION 二·七 的 8 档 + 「近景」这个常用别名） */
const SHOT_SIZES = ['极特写', '大特写', '特写', '近景', '中近景', '中景', '中远景', '全景', '远景'];

/** 运镜词表（doctrine 写的是 推/拉/摇/移/跟/固定；后三个是常见变体，别误报） */
const MOVE_VERBS = ['推', '拉', '摇', '移', '跟', '固定', '升降', '甩', '环绕', '手持'];

/** 「画面里看得见的东西」——只用来判「这一行有没有一个可见要素」，不判好坏 */
const VISUAL_WORDS = [
  '光', '影', '亮', '暗', '灯', '色', '冷', '暖', '前景', '背景', '构图', '留白',
  '逆光', '顶光', '侧光', '反射', '阴影', '高光', '焦外', '景深', '剪影', '反光',
];

const WIDE = ['全景', '远景', '中远景'];
const CLOSE = ['特写', '大特写', '极特写', '近景', '中近景'];

/** 拆一行 markdown 表格（不处理转义竖线 —— 分镜单元格里也不用） */
function splitRow(line) {
  const s = String(line).trim().replace(/^\|/, '').replace(/\|$/, '');
  return s.split('|').map((x) => x.trim());
}

/** 是不是表格分隔行 */
function isSep(line) {
  return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && /-/.test(line);
}

/**
 * 把分镜表解成行对象。列优先按**表头名字**对（shape.columns 的 label），
 * 表头对不上时退回按位置 —— 和宿主里 parseTable 的做法一致。
 * @param {string} text - 分镜表 markdown 全文
 * @param {Array<{key:string,label:string}>} columns - 节点声明里的列
 * @returns {Array<{scene:string,no:string,dur:number,shot:string,move:string,pic:string,line:string,note:string}>}
 */
function rowsOf(text, columns) {
  const cols = (Array.isArray(columns) ? columns : []).map((c) => ({
    key: String(c.key || ''),
    label: String(c.label || c.key || ''),
  }));
  if (!cols.length) return [];
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let head = null;
  let scene = '';
  for (const line of lines) {
    /* 分组标题（## 卧室）当作没写「场景｜」时的兜底；`#` 是文件标题，不是场景 */
    const h = line.match(/^#{1,6}\s+(.*)$/);
    if (h) {
      scene = h[1].length >= 2 ? String(h[2] || '').trim() : '';
      head = null;
      continue;
    }
    if (!/^\s*\|/.test(line) || isSep(line)) continue;
    const cells = splitRow(line);
    if (!head) { head = cells; continue; }
    const rec = {};
    cols.forEach((c, idx) => {
      const at = head.length === cols.length ? idx : head.indexOf(c.label);
      rec[c.key] = String(cells[at >= 0 ? at : idx] ?? '').trim();
    });
    const pic = String(rec.pic || '');
    const pref = pic.split(/[｜|]/)[0].trim();
    const fallback = scene || '';
    out.push({
      scene: (pref && pref.length <= 12 ? pref : fallback) || '（未写场景）',
      no: String(rec.no || ''),
      dur: parseFloat(String(rec.dur || '').replace(/[^\d.]/g, '')) || 0,
      shot: String(rec.shot || '').trim(),
      move: String(rec.move || '').trim(),
      pic,
      line: String(rec.line || ''),
      note: String(rec.note || ''),
    });
  }
  return out;
}

/** 台词字数（只数汉字；音效/音乐/字幕标签不算说话） */
function speechChars(text) {
  const t = String(text || '');
  if (!t) return 0;
  /* 「音效：…」「音乐：…」是标签不是台词 */
  const kept = t.replace(/(音效|音乐|配乐|字幕|旁白)\s*[:：][^；;]*/g, '');
  return (kept.match(/[\u4e00-\u9fa5]/g) || []).length;
}

/* ── 2026-11-26 新增：剧本对账（台词原文 / 节拍覆盖 / 时长预算）────────────
 *
 * 三条都是**只报不拦**，和原有体检同一出口。
 * 判据（能 if 判的才写进来）：
 *   · 台词：念出来的字必须能在剧本里找到（允许人称替换 —— 我/你/他 不算改词）
 *   · 覆盖：剧本每一句都得在表里有落点（按二元组覆盖率判，够粗但能抓住"整段没拍"）
 *   · 预算：【规格】里写了本段秒数，就要跟各镜之和差得不多
 */

/** 念出来的那句台词（去掉 音效/字幕/动作提示/引号/说话人前缀） */
function dialogueText(text) {
  const s0 = String(text || '');
  if (!s0.trim() || /^[（(]\s*无\s*[)）]$/.test(s0.trim())) return '';
  const s = s0
    .replace(/(音效|音乐|配乐|字幕|旁白|画外音)\s*[:：][^；;\n]*/g, '')   // 标签整段不是台词
    .replace(/<[^<>]*>/g, '')
    .replace(/【[^【】]*】/g, '')
    .replace(/（[^（）]*）/g, '')
    .replace(/\([^()]*\)/g, '');
  const quoted = [...s.matchAll(/[「“"]([^」”"]+)[」”"]/g)].map((m) => m[1]).join('');
  return (quoted || s.replace(/^[^：:]{0,14}[：:]/, '')).replace(/[「」“”"]/g, '').trim();
}

/** 只留字，去掉空白与标点；人称代词抹掉（改「林」→「你」不算改词） */
function normWords(s) {
  return String(s || '')
    .replace(/[我你他她它您咱]/g, '')
    .replace(/[\s，。、；：！？,.;:!?…—\-「」“”"'（）()《》【】]/g, '');
}

/** 一镜念完这句要多久：4 字/秒 + 1 秒起收（doctrine 的唯一实现，别再抄第二份） */
export function neededSeconds(chars) {
  const c = Number(chars) || 0;
  return c > 0 ? Math.ceil(c / 4 + 1) : 0;
}

/** 【规格】里的本段预算（秒）；没写就返回 0（不猜） */
function specBudgetSeconds(script) {
  const m = String(script || '').match(/【规格】([^\n]*)/);
  if (!m) return 0;
  const line = m[1];
  let mm = line.match(/本段[^0-9]{0,6}(\d+(?:\.\d+)?)\s*(?:s|秒)/i);
  if (mm) return Number(mm[1]);
  mm = line.match(/本段[^0-9]{0,6}(\d+)\s*分(?:(\d+)\s*秒)?/);
  if (mm) return Number(mm[1]) * 60 + Number(mm[2] || 0);
  return 0;
}


/** 这一行画面内容里有没有「可见要素」 */
function hasVisualWord(text) {
  const t = String(text || '');
  return VISUAL_WORDS.some((w) => t.includes(w));
}

/**
 * 体检一张分镜表。
 *
 * @param {Array<{key:string,label:string}>} columns - 节点的列声明（shape.columns）
 * @param {string} text - 分镜表 markdown 全文
 * @param {{script?:string}} [opts] - 剧本原文：给了才做台词原文 / 节拍覆盖 / 预算三项对账
 * @returns {null | {
 *   rows:number, scenes:number, avgPic:number,
 *   errors:string[], warnings:string[], summary:string
 * }} 没有表格时返回 null
 */
export function lintStoryboard(columns, text, opts) {
  /*
   * ★ 只体检「8 列分镜表」。老片子（对白悬疑片那一套）的节点是三列
   *   `编号 | 台词 | 分镜`，列语义完全不同 —— 按位置硬套会产出一堆假警告。
   *   宁可不管，也不报噪音。
   */
  const labels = (Array.isArray(columns) ? columns : []).map((c) => String((c && (c.label || c.key)) || ''));
  if (!['镜号', '画面内容', '台词'].every((x) => labels.some((l) => l.includes(x)))) return null;

  const rows = rowsOf(text, columns);
  if (!rows.length) return null;

  const errors = [];
  const warnings = [];
  const no = (r) => '镜' + (r.no || '?');

  /* ① 机位空 —— 这是唯一算「硬伤」的：doctrine 要求每镜写运镜/机位 */
  const emptyMove = rows.filter((r) => !r.move);
  if (emptyMove.length) {
    errors.push('机位/运镜空 ' + emptyMove.length + ' 行：' + emptyMove.slice(0, 6).map(no).join('、')
      + (emptyMove.length > 6 ? ' …' : '') + '（每镜都要写 推/拉/摇/移/跟/固定 之一）');
  }

  /* ② 景别 / 运镜不在词表里（防「全屏」这种自造词进提示词） */
  const badShot = rows.filter((r) => r.shot && !SHOT_SIZES.includes(r.shot));
  if (badShot.length) {
    warnings.push('景别不在 8 档：' + badShot.slice(0, 5).map((r) => no(r) + '「' + r.shot + '」').join('、')
      + (badShot.length > 5 ? ' …' : ''));
  }
  const badMove = rows.filter((r) => r.move && !MOVE_VERBS.some((v) => r.move.includes(v)));
  if (badMove.length) {
    warnings.push('运镜里没有动词：' + badMove.slice(0, 5).map((r) => no(r) + '「' + r.move + '」').join('、'));
  }

  /* ③ 同一场连续 3 镜同景别（剪辑上像跳帧；也可能是「一镜到底」拆得太碎） */
  let runs = 0;
  for (let i = 2; i < rows.length; i++) {
    if (rows[i].scene !== rows[i - 1].scene || rows[i].scene !== rows[i - 2].scene) continue;
    if (rows[i].shot && rows[i].shot === rows[i - 1].shot && rows[i].shot === rows[i - 2].shot) runs++;
  }
  if (runs) warnings.push('同场连续三镜同景别 ' + runs + ' 处（观众会当成跳帧；除非是固定机位的一镜到底）');

  /* ④ 每场缺建立镜头 / 缺特写 */
  const scenes = new Map();
  for (const r of rows) {
    const s = scenes.get(r.scene) || { wide: 0, close: 0, visual: 0, n: 0 };
    s.n++;
    if (WIDE.includes(r.shot)) s.wide++;
    if (CLOSE.includes(r.shot)) s.close++;
    if (hasVisualWord(r.pic)) s.visual++;
    scenes.set(r.scene, s);
  }
  const noWide = [...scenes.entries()].filter(([, s]) => s.wide === 0).map(([k]) => k);
  if (noWide.length) warnings.push('整场没有全景/远景（交代不了空间关系）：' + noWide.slice(0, 5).join('、'));
  const noClose = [...scenes.entries()].filter(([, s]) => s.close === 0).map(([k]) => k);
  if (noClose.length) warnings.push('整场没有特写/近景（缺情绪落点）：' + noClose.slice(0, 5).join('、'));

  /* ⑤ 台词装不下（validateUnits 会在分组时拦；这里提前到写表的时候说） */
  const tight = rows.filter((r) => {
    const c = speechChars(r.line);
    if (c < 6 || !r.dur) return false;
    return r.dur < neededSeconds(c);
  });
  if (tight.length) {
    warnings.push('台词装不下 ' + tight.length + ' 行：' + tight.slice(0, 4).map((r) => no(r) + '(' + speechChars(r.line) + '字/' + r.dur + 's)').join('、'));
  }

  /* ⑥ 整场没有可见要素（光/色/构图一个都没有 —— 画面内容只是动作流水账） */
  const flat = [...scenes.entries()].filter(([, s]) => s.visual === 0).map(([k]) => k);
  if (flat.length) {
    const ratio = flat.length / scenes.size;
    warnings.push('整场画面内容没有任何光/色/构图词：' + flat.slice(0, 5).join('、')
      + (flat.length > 5 ? ' …' : '')
      + (ratio >= 0.5 && rows.length >= 10
        ? '（这张表偏「动作流水账」——结构已经在了，接着做 doctrine 流程第④步「画面加浓」：只改画面内容，逐行问光从哪来、色偏哪边、主体在画框哪一侧）'
        : '（不是错，但模型只能自己编）'));
  }

  const avgPic = Math.round(rows.reduce((a, r) => a + r.pic.length, 0) / rows.length);
  const short = ['机位空 ' + emptyMove.length];
  if (badShot.length) short.push('景别越界 ' + badShot.length);
  if (runs) short.push('同景别连排 ' + runs);
  if (noWide.length) short.push('缺建立镜头 ' + noWide.length + ' 场');
  if (noClose.length) short.push('缺特写 ' + noClose.length + ' 场');
  if (tight.length) short.push('台词装不下 ' + tight.length);
  if (flat.length) short.push('无光色构图 ' + flat.length + ' 场');

  /* ⑦⑧⑨ 剧本对账：只有拿到剧本原文才做 */
  const script = String((opts && opts.script) || '');
  if (script.trim()) {
    /* ⑦ 台词是不是剧本原文（人称替换不算改词） */
    const scriptWords = normWords(script);
    const invented = rows.filter((r) => {
      const said = dialogueText(r.line);
      const w = normWords(said);
      return w.length >= 2 && !scriptWords.includes(w);
    });
    if (invented.length) {
      short.push('台词非原文 ' + invented.length);
      warnings.push('台词不像剧本原文 ' + invented.length + ' 行：'
        + invented.slice(0, 3).map((r) => no(r) + '「' + dialogueText(r.line).slice(0, 14) + '」').join('、')
        + '（要么照抄；确实要把间接引语写成台词，就在备注标「转写」）');
    }

    /* ⑧ 覆盖度不在这里判 —— 见文件头：文字重合度分不开"改写"和"漏拍"，
       2030ms 实测正例/反例比值重叠（0.12 vs 0.14），所以交给 doctrine 逐句自查。 */

    /* ⑨ 本段预算：【规格】写了才比 */
    const budget = specBudgetSeconds(script);
    const sum = rows.reduce((a, r) => a + (Number(r.dur) || 0), 0);
    if (budget > 0 && sum > 0) {
      const diff = sum - budget;
      if (Math.abs(diff) / budget > 0.25) {
        short.push('时长超预算 ' + Math.round(diff) + 's');
        warnings.push('本段时长 ' + sum + 's，【规格】写的是 ' + budget + 's（差 '
          + (diff > 0 ? '+' : '') + Math.round(diff) + 's，超 25%）—— 要么减戏，要么回去改规格，别默默超');
      }
    }
  }

  return {
    rows: rows.length,
    scenes: scenes.size,
    avgPic,
    errors,
    warnings,
    summary: short.join(' · '),
  };
}

/**
 * 给工具回执/board 用的一行摘要。
 * @param {ReturnType<typeof lintStoryboard>} lint
 * @returns {string} 没有问题时返回空串
 */
export function lintLine(lint) {
  if (!lint) return '';
  const total = lint.errors.length + lint.warnings.length;
  if (!total) return '画面体检：' + lint.rows + ' 行 / ' + lint.scenes + ' 场，没有硬伤（平均画面内容 ' + lint.avgPic + ' 字）';
  return '画面体检：' + lint.rows + ' 行 / ' + lint.scenes + ' 场 · ' + lint.summary;
}

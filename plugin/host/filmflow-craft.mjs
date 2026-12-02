/**
 * filmflow-craft.mjs —— 分镜判据库的取值函数（2026-11-25）
 *
 * 形态：**片厂插件里的一个只读工具的后端**，不是独立服务、不是 skill。
 * 设计约束（与 agent-experience 一致）：
 *   · 按需取：不调不占上下文；一次只给一篇；长文可用 query 取小节。
 *   · 有界输出：单次 ≤ 6000 字，截断时明确告知并给"怎么取更多"。
 *   · 只读：不写任何文件。
 *
 * 现在处于「写完但未安装」状态：放在 staging/craft/，由调用方传入 docs 目录。
 * 安装后由 index.js 的 `filmflow_craft` 工具调用，DIR 固定为插件内 docs/craft。
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 单次返回上限（字） */
export const CRAFT_LIMIT = 6000;

/** 目录里可取的篇目（按文件名排序 = 阅读顺序） */
export function craftTopics(dir) {
  try {
    return readdirSync(dir)
      .filter((f) => /\.md$/i.test(f))
      .sort()
      .map((f) => ({ file: f, title: titleOf(f) }));
  } catch {
    return [];
  }
}

/** `10-构图.md` → `构图` */
function titleOf(file) {
  return String(file).replace(/^\d+-/, '').replace(/\.md$/i, '');
}

/**
 * 取判据库。
 * @param {string} dir - `docs/craft` 目录的绝对路径
 * @param {string} [topic] - 主题名（构图/光/色/调度/切点与时长/范例对照）；空 = 返回索引
 * @param {string} [query] - 只取包含该词的 `##` 小节
 * @returns {string} 给模型看的文本（≤ CRAFT_LIMIT 字）
 */
export function craftReport(dir, topic = '', query = '') {
  const list = craftTopics(dir);
  if (!list.length) return '判据库还没装上（目录里没有 .md）：' + dir;

  const t = String(topic || '').trim();
  if (!t) {
    const index = list.find((x) => /^00-/.test(x.file)) || list[0];
    let head = '';
    try { head = readFileSync(join(dir, index.file), 'utf8'); } catch { /* 没索引就只列目录 */ }
    const rows = list
      .filter((x) => x.file !== index.file)
      .map((x) => {
        let n = 0;
        try { n = readFileSync(join(dir, x.file), 'utf8').length; } catch { /* 读不到就不报字数 */ }
        return '  · ' + x.title + '（' + n + ' 字）';
      });
    return head.slice(0, 4000)
      + (rows.length ? '\n\n==== 可查的主题 ====\n' + rows.join('\n')
        + '\n\n用法：filmflow_craft({topic:"构图"})；长文用 query 取小节，例如 {topic:"光", query:"夜"}。' : '')
      + '\n\n（craft 版本 2026-11-25）';
  }

  const norm = (s) => String(s).replace(/[\s·\-—_]/g, '').replace(/篇|手册|那一?篇/g, '');
  const want = norm(t);
  const hit = list.find((x) => norm(x.title).includes(want))
    || list.find((x) => norm(x.file).includes(want));
  if (!hit) {
    return '没有「' + t + '」这一篇。可查：' + list.filter((x) => !/^00-/.test(x.file)).map((x) => x.title).join(' / ');
  }

  let text = '';
  try { text = readFileSync(join(dir, hit.file), 'utf8'); } catch (e) {
    return '读不到 ' + hit.file + '：' + String((e && e.message) || e);
  }
  const full = text.length;

  const q = String(query || '').trim();
  if (q) {
    const parts = text.split(/\n(?=##\s)/);
    const intro = parts[0];
    const hits = parts.slice(1).filter((p) => p.includes(q));
    text = hits.length
      ? [intro, ...hits].join('\n')
      : intro + '\n\n（没有含「' + q + '」的小节，下面是全文）\n\n' + text;
  }

  if (text.length > CRAFT_LIMIT) {
    text = text.slice(0, CRAFT_LIMIT)
      + '\n\n…（已截断：全文 ' + full + ' 字。用 query 取具体小节，例如 {topic:"'
      + hit.title + '", query:"夜"}）';
  }
  return '【分镜判据 · ' + hit.title + '】（craft 2026-11-25，来自 docs/craft/' + hit.file + '）\n\n' + text;
}

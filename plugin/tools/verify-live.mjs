/**
 * verify-live.mjs —— 上线验证：确认 v13 真的活了、四个工具真的注册上了。
 *
 * 背景：离线自测用的是假 ctx，`tools/verify-tools.mjs` 验的是"手写的 ToolDefinition
 * 能不能过 DSH 真包的校验器"。但这两样都**证明不了"实时那个进程里它注册成功了"**。
 * 这个脚本补上那一步 —— 纯 HTTP + 读 trace，不 import 插件的 apply（免得污染日志）。
 *
 * 跑法：node plugins/dsh-filmflow/tools/verify-live.mjs
 */

import { readFileSync, existsSync } from 'node:fs';

const BASE = 'http://127.0.0.1:3080';
const TRACE = 'C:\\Users\\PC\\.dsh\\filmflow-trace.log';
const REAL_ROOT = 'E:\\deepseek harness workspace1';

let bad = 0;
let good = 0;
const check = (ok, label, detail) => {
  if (ok) {
    good++;
    console.log('  ✓ ' + label + (detail ? '　' + detail : ''));
  } else {
    bad++;
    console.log('  ✗ ' + label + (detail ? '　→ ' + detail : ''));
  }
};

const getJson = async (p, opt) => {
  const r = await fetch(BASE + p, opt);
  let j = null;
  try {
    j = await r.json();
  } catch {
    /* 可能是纯文本 */
  }
  return { status: r.status, json: j, text: j ? '' : await r.text().catch(() => '') };
};
const post = (p, body) =>
  getJson(p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

// ─────────────────────────────────────────────────────────────
console.log('1) 宿主半是 v13 吗');
let state = null;
try {
  state = (await getJson('/filmflow/state')).json;
} catch (e) {
  console.log('  ✗ 连不上 ' + BASE + ' —— 服务没起来？' + String(e.message));
  process.exitCode = 1;
}
if (state) {
  const p = (state.projects || []).find((x) => /新片/.test(x.title)) || (state.projects || [])[0];
  const st = p && p.stages && p.stages[0];
  check(!!st && 'shape' in st, 'state 里带 shape 字段（v13 的形态体系上线了）');

  const kid = st && st.children && st.children[0];
  if (kid) {
    console.log('     1.1 　shape=' + (kid.shape && kid.shape.kind) + '　doc=' + (kid.doc ? kid.doc.kind : 'null'));
    check(kid.shape && kid.shape.kind === 'list', '1.1 声明的是 list 形态', String(kid.shape && kid.shape.kind));
    check(!!kid.doc && kid.doc.kind === 'list', '宿主半把它解析成了结构化数据');
  }

  console.log('\n2) 模板 11 个节点的形态');
  const want = {
    '1.1': 'list',
    '1.2': 'list',
    '1.3': 'list',
    '1.4': 'matrix',
    '1.5': 'table',
    '2': 'text',
    '3': 'table',
  };
  const flat = {};
  const walk = (n) => {
    if (n.no) flat[n.no] = n;
    for (const c of n.content || []) walk(c);
    for (const c of n.children || []) walk(c);
  };
  for (const s of p.stages || []) walk(s);
  for (const [no, kind] of Object.entries(want)) {
    const n = flat[no];
    check(
      !!n && n.shape && n.shape.kind === kind,
      no + ' 的形态是 ' + kind,
      n && n.shape ? n.shape.kind : '（找不到这个节点）',
    );
  }
  for (const no of ['4', '5']) {
    const n = flat[no];
    check(
      !!n && Array.isArray(n.files) && n.files.length > 0,
      no + ' 用 files 形态（一任务一文件，不是一个大框）',
      n ? JSON.stringify(n.files) : '',
    );
  }

  // ---- 过期状态字段在不在 ----
  console.log('\n3) 依赖与过期');
  check(
    Object.values(flat).every((n) => ['none', 'unknown', 'ok', 'stale'].includes(n.stale)),
    '每个节点的 stale 都是合法值',
  );
  const stale = Object.values(flat).filter((n) => n.stale === 'stale');
  console.log('     当前过期节点：' + (stale.length ? stale.map((n) => n.no).join(', ') : '（无）'));

  /*
   * ⚠️ 探路由**不要真的对齐** —— 这个脚本是"验证"，不该改状态。
   *    原来这里直接 sync，结果把真实的过期标记清掉了（4、5 两个节点的 ⚠ 就这么没的），
   *    等于验证脚本自己销毁了它要观察的证据。
   *    改用不存在的 root 探：路由活着会回 400「root 不在已发现的项目里」，
   *    既证明路由在，又什么都不写。
   */
  const probe = await post('/filmflow/sync', { root: 'E:\\__这个目录不存在__' });
  check(
    probe.status === 400 && probe.json && /不在已发现的项目里/.test(String(probe.json.error)),
    '/filmflow/sync 路由活着（用不存在的 root 探，不写任何状态）',
    'HTTP ' + probe.status,
  );
}

// ─────────────────────────────────────────────────────────────
console.log('\n4) trace 末尾有没有工具注册记录');
if (!existsSync(TRACE)) {
  check(false, 'trace 日志存在', TRACE);
} else {
  /*
   * ⚠️ 这一节**故意只做弱判断**：日志里分不清「实时那次加载」和「自测那次加载」——
   *   自测的临时目录以真实工作区根开头（...\tools\.tmp-edit），测试 5 还会直接
   *   拿真实工作区当 roots 跑一遍，两种都会写出跟实时加载一模一样的行。
   *
   * **权威判据不是这个日志，而是我自己的工具列表**：注册成功的话，
   *   filmflow_board / node / write / sync 会直接出现在我能调的工具里。那不用猜。
   */
  const tail = readFileSync(TRACE, 'utf8').split(/\r?\n/).slice(-80);
  const hit = tail.filter((l) => l.includes('[工具]')).pop();
  check(!!hit, 'trace 末尾有 [工具] 记录（辅助信号）', hit ? hit.split('[工具]')[1].slice(0, 70) : '（没有）');
}
console.log('\n' + (bad === 0 ? '上线验证全部通过 ✓' : bad + ' 项失败 ✗'));
process.exitCode = bad === 0 ? 0 : 1;
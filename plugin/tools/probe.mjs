/**
 * dsh-filmflow 实时探针 —— 打真实服务上的两条路由。
 *
 * 用法：node plugins/dsh-filmflow/tools/probe.mjs [base]
 *   默认 base = http://127.0.0.1:3080
 * 退出码：0 = 两条都通；1 = 不通
 *
 * 为什么用 node 而不是 curl：本机 curl 有 Schannel 问题（AGENTS.md §11）。
 */
const base = process.argv[2] || 'http://127.0.0.1:3080';

let bad = 0;

/** GET 一个路径，返回 { status, text }。 */
async function get(path) {
  const r = await fetch(base + path, { headers: { Accept: 'application/json' } });
  return { status: r.status, text: await r.text() };
}

console.log('探针 base = ' + base + '\n');

// ---- 1) ping ----
try {
  const r = await get('/filmflow/ping');
  console.log('[1] GET /filmflow/ping');
  console.log('    HTTP ' + r.status);
  if (r.status !== 200) {
    bad++;
    console.log('    ✗ 期望 200');
    console.log('    返回：' + r.text.slice(0, 300));
  } else {
    const j = JSON.parse(r.text);
    console.log('    ' + JSON.stringify(j));
    if (j.ok === true) console.log('    ✓ 路由链路通');
    else {
      bad++;
      console.log('    ✗ body.ok 不是 true');
    }
  }
} catch (e) {
  bad++;
  console.log('[1] ✗ 连不上：' + e.message);
}

// ---- 2) state ----
try {
  const r = await get('/filmflow/state');
  console.log('\n[2] GET /filmflow/state');
  console.log('    HTTP ' + r.status);
  if (r.status !== 200) {
    bad++;
    console.log('    ✗ 期望 200');
    console.log('    返回：' + r.text.slice(0, 300));
  } else {
    const s = JSON.parse(r.text);
    console.log('    generatedAt = ' + s.generatedAt);
    console.log('    项目数 = ' + s.projects.length);
    for (const p of s.projects) {
      console.log('\n    ── ' + (p.title || p.root) + '  ok=' + p.ok + ' ──');
      if (p.ok === false) console.log('      错误：' + p.error);
      for (const st of p.stages) {
        const outs = st.outputs
          .map((o) => (o.count > 0 ? '✓' : '✗') + o.glob + '=' + o.count)
          .join('  ');
        const chk = st.checkTotal ? '  校验器=' + st.checkTotal : '';
        console.log('      ' + st.no + ' ' + st.title + '  [' + st.status + ']' + chk);
        if (outs) console.log('          ' + outs);
        for (const c of st.children) console.log('          · ' + c.no + ' ' + c.title);
      }
    }
    console.log('\n    ✓ 状态端点通');
  }
} catch (e) {
  bad++;
  console.log('[2] ✗ 连不上：' + e.message);
}

console.log('\n' + (bad === 0 ? '两条路由都通 ✓' : bad + ' 条不通 ✗'));
if (bad !== 0) {
  console.log('\n排查顺序：');
  console.log('  1. C:\\Users\\PC\\.dsh\\filmflow-trace.log  —— apply() 有没有跑到');
  console.log('  2. C:\\Users\\PC\\.dsh\\dsh-web.log.err      —— 找 "did not activate"');
}
/*
 * 用 process.exitCode 而不是 process.exit()：在 Windows 上，fetch 的句柄还没关完
 * 就硬退出会触发 libuv 断言
 *   Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 76
 * 结果是对的，但退出码变成 1。设 exitCode 让事件循环自然排空即可。
 */
process.exitCode = bad === 0 ? 0 : 1;

/**
 * verify-pages.mjs —— 检查两个独立页面（`/filmflow/app`、`/filmflow/project`）。
 *
 * 为什么需要这个：这两个页面是**拼在大字符串里的 HTML**。
 * `node --check index.js` 只能证明外层 JS 语法对 —— 证明不了**页面里的内联脚本**对不对、
 * 元素 id 全不全、模板里有没有漏转义。**而它们在真浏览器里打开过之前，只有这个能兜底。**
 *
 * 做四件事：
 *   ① 路由能被调起来，返回 200 + text/html
 *   ② 内联 <script> 抠出来，逐个语法检查（这是最有价值的一条）
 *   ③ 页面里引用的每个 getElementById('x') 都有对应的 id="x"（少一个就是运行时 null）
 *   ④ 关键结构在不在（左栏 / 画布 / 卡片 / 三个条）
 *
 * 用法：node plugins/dsh-filmflow/tools/verify-pages.mjs
 */

// 测试不该污染真实日志（害我误判过两次）—— 在加载插件前把它关掉。
process.env.DSH_FILMFLOW_TRACE = '';
const { apply } = await import('../index.js');
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let pass = 0;
let fail = 0;
function check(cond, label, detail) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + label);
  } else {
    fail++;
    console.log('  ✗ ' + label + (detail ? '  → ' + detail : ''));
  }
}

/* ---------- 起插件，抓住路由 ---------- */
const routes = {};
const fakeCtx = {
  effect: (fn) => {
    fn();
    return () => {};
  },
  webServer: {
    register: (r) => {
      routes[r.path] = r;
      return () => {};
    },
  },
  tools: { register: () => () => {} },
};
apply(fakeCtx, { roots: ['E:/deepseek harness workspace1'] });

/* ---------- 调一个页面路由，拿回 HTML ---------- */
function fetchPage(path, url) {
  const r = routes[path];
  if (!r) return { err: '路由没注册：' + path };
  let code = 0;
  let ctype = '';
  const box = { body: '' };
  const res = {
    writeHead(c, h) {
      code = c;
      ctype = (h && h['Content-Type']) || '';
    },
    end(s) {
      box.body = String(s ?? '');
    },
  };
  // 页面 handler 是同步的（project 那个不看 req；app 那个要 req.url 拿 token）
  r.handler({ method: 'GET', url: url || path }, res);
  return { code, ctype, html: box.body };
}

const tmp = mkdtempSync(join(tmpdir(), 'ffpage-'));

/* ---------- 检查一个页面 ---------- */
function checkPage(label, path, url, mustHaveIds) {
  console.log('');
  console.log('=== ' + label + ' ===');
  const g = fetchPage(path, url);
  if (g.err) {
    check(false, label + ' 路由存在', g.err);
    return;
  }
  check(g.code === 200, '返回 200', 'HTTP ' + g.code);
  check(/text\/html/.test(g.ctype), 'Content-Type 是 html', g.ctype);
  check(g.html.length > 1500, '页面有实质内容', g.html.length + ' 字节');
  check(g.html.startsWith('<!doctype html>'), '以 doctype 开头');

  // ① 内联脚本逐个语法检查 —— 最有价值的一条
  const scripts = [...g.html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  check(scripts.length > 0, '至少有一段内联脚本', scripts.length + ' 段');
  let allOk = true;
  const bad = [];
  scripts.forEach((src, i) => {
    const f = join(tmp, 's' + i + '.js');
    writeFileSync(f, src, 'utf8');
    try {
      execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    } catch (e) {
      allOk = false;
      bad.push('第 ' + (i + 1) + ' 段: ' + String(e.stderr || e.message).split('\n').slice(0, 3).join(' '));
    }
  });
  check(allOk, '内联脚本全部语法正确', bad.join(' | '));

  // ② 每个 getElementById('x') 都要有 id="x"
  const wanted = new Set([...g.html.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]));
  const defined = new Set([...g.html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const missing = [...wanted].filter((x) => !defined.has(x));
  check(missing.length === 0, 'getElementById 引用的 id 都存在', missing.length ? '缺：' + missing.join(', ') : '');

  // ③ 关键结构
  const needIds = mustHaveIds || [];
  const lack = needIds.filter((x) => !defined.has(x));
  check(lack.length === 0, '关键元素都在', lack.length ? '缺：' + lack.join(', ') : '');
}

checkPage('第一页 · 项目资产', '/filmflow/app', '/filmflow/app?token=T', ['grid', 'newName', 'mk', 'msg']);
checkPage('第二页 · 大画布', '/filmflow/project', '/filmflow/project?root=x', [
  'left',
  'lfeed',
  'lsay',
  'lsend',
  'stage',
  'world',
  'card',
  'ctext',
  'csave',
  'bars',
]);

/* ---------- 第二页特有的：左栏宽度写死了吗 ---------- */
console.log('');
console.log('=== 用户指定的比例（左栏占小比例）===');
const proj = fetchPage('/filmflow/project', '/filmflow/project?root=x').html;
check(/#left\{[^}]*width:340px/.test(proj), '左栏固定 340px');
check(/#right\{[^}]*flex:1 1 auto/.test(proj), '右侧吃掉剩下的宽度');

/* ---------- 第一页的卡片真的指向第二页 ---------- */
console.log('');
console.log('=== 两页之间的连接 ===');
const appHtml = fetchPage('/filmflow/app', '/filmflow/app?token=T').html;
check(appHtml.includes('/filmflow/project?root='), '资产页卡片指向画布页');
check(proj.includes('href="/filmflow/app"'), '画布页有返回资产页的入口');

rmSync(tmp, { recursive: true, force: true });
console.log('');
console.log(fail === 0 ? '全部通过 ✓  两个页面结构完整、内联脚本语法正确' : fail + ' 项失败 ✗');
process.exitCode = fail === 0 ? 0 : 1;

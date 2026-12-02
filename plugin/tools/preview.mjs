/**
 * preview.mjs —— 给「还没重启的改动」一个可截图的预览口。
 *
 * 为什么需要它：我改的是插件里的页面模板，而**跑着的 3080 是旧版** ✗，
 * 我改完样式看不见效果，只能靠猜 —— 今天已经因为"猜着改"栽了三次 ✗。
 *
 * 做法：
 *   ① 从【源码】里抽出 projectPageHtml() 生成的 HTML（新代码 ✓）
 *   ② 起一个小服务器：
 *        GET /            → 这份新 HTML
 *        /filmflow/*      → 转发给真实的 3080（数据和 API 都是真的 ✓）
 *   ③ 用 headless chrome 截图，我就能看见效果 ✓
 *
 * 用法：node tools/preview.mjs [端口]
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const PORT = Number(process.argv[2] || 3098);
const REAL = 'http://127.0.0.1:3080';

/* 用插件自己的 apply 拿到真实路由，再调它的 project 页 handler —— 拿到的是**新代码**的 HTML */
process.env.DSH_FILMFLOW_TRACE = '';
const { apply } = await import('file:///E:/deepseek%20harness%20workspace1/plugins/dsh-filmflow/index.js');

let pageHtml = null;
/** 把新插件注册的 handler 扣下来 —— 这样页面和数据都走【新代码】，不依赖重启 */
const handlers = new Map();
apply(
  {
    effect: (f) => { f(); return () => {}; },
    webServer: {
      register: (r) => {
        handlers.set(r.path, r.handler);
        return () => {};
      },
    },
    tools: { register: () => () => {} },
    agents: {},
    sessionPersistence: {},
  },
  { roots: ['E:/filmflow'] },
);

const callLocal = (path, url) =>
  new Promise((resolve) => {
    const box = { body: null, code: 0, ctype: '' };
    const res = {
      writeHead(code, headers) { box.code = code; box.ctype = (headers && headers['Content-Type']) || ''; },
      end(b) { box.body = b; resolve(box); },
    };
    handlers.get(path.split('?')[0])({ method: 'GET', url }, res);
  });

{
  const box = await callLocal('/filmflow/project', '/filmflow/project');
  pageHtml = box.body;
}

if (!pageHtml) { console.log('✗ 没拿到页面 HTML'); process.exit(1); }

const server = createServer(async (req, res) => {
  const pathOnly = req.url.split('?')[0];

  /* ① 页面：用新代码的 HTML */
  if (pathOnly === '/' || pathOnly === '/filmflow/project') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(pageHtml);
    return;
  }

  /* ② 只读 API：也直接用新代码（这样"还没重启"的改动也能看到数据效果 ✓） */
  if (req.method === 'GET' && handlers.has(pathOnly) && pathOnly !== '/filmflow/edit') {
    try {
      const box = await callLocal(pathOnly, req.url);
      res.writeHead(box.code || 200, {
        'Content-Type': box.ctype || 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(box.body);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: String(e.message || e) }));
    }
    return;
  }

  /* ③ 其余（写入类）转发给真实的 3080 —— 落盘还是走真宿主 */
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const r = await fetch(REAL + req.url, {
      method: req.method,
      headers: { 'content-type': req.headers['content-type'] || 'application/json' },
      body,
    });
    const buf = Buffer.from(await r.arrayBuffer());
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
    res.end(buf);
  } catch (e) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: String(e.message || e) }));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('预览服务已起： http://127.0.0.1:' + PORT + '/ （页面用新代码，数据走 3080）');
});

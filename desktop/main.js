/**
 * 片场桌面壳（Electron 主进程）
 *
 * 使命：把「普通 DSH Web 进程 + 工序画布插件」装进一个**真正的桌面应用窗口**，
 * 而不是用 Chrome/Edge 的 --app 模式开一个网页。
 *
 * 关键决定（都踩过）：
 *   1. **代码只读、数据可写**：安装包里的 resources\standalone 不能写，
 *      所以用 FILMFLOW_DSH_HOME 把 dsh-home / logs / runtime-url.txt 指到 %LOCALAPPDATA%\FilmFlow。
 *      （第一版试过首次运行把 700MB 拷到用户目录 —— 实测 7 分钟，太慢，弃了。）
 *   2. **自带 node.exe**：用壳里的 runtime\node.exe 起 server.mjs，目标机器不用装 Node。
 *      绝不用 process.execPath（那是 electron.exe，会把 dsh 的子进程也变成 electron，实测起不来）。
 *   3. **单实例**：再点一次快捷方式只是把已有窗口叫到前面。
 */
const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const HERE = __dirname;
const PORT = Number(process.env.FILMFLOW_PORT || 3210);
let child = null;
let win = null;

/** 片场本体（standalone）在哪。 */
function findStandalone() {
  const candidates = [
    process.env.FILMFLOW_STANDALONE,
    path.join(process.resourcesPath || '', 'standalone'),
    path.join(HERE, 'standalone'),
    path.join(HERE, '..', 'standalone'),
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.existsSync(path.join(c, 'server.mjs'))) return c; } catch { /* 忽略 */ }
  }
  return '';
}

/** 数据目录：%LOCALAPPDATA%\FilmFlow（会话、片子、凭据都在这儿）。 */
function dataHome() {
  const base = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '.', 'AppData', 'Local');
  const dir = path.join(base, 'FilmFlow');
  for (const sub of ['', 'dsh-home', 'films', 'logs']) {
    try { fs.mkdirSync(path.join(dir, sub), { recursive: true }); } catch { /* 忽略 */ }
  }
  return dir;
}

/** 找 node.exe：优先用壳里自带的。 */
function findNode() {
  const candidates = [
    path.join(process.resourcesPath || '', 'runtime', 'node.exe'),
    path.join(HERE, 'runtime', 'node.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* 忽略 */ }
  }
  return 'node';
}

/** 读后台写出的访问地址。 */
function readUrl() {
  try {
    const t = fs.readFileSync(path.join(dataHome(), 'runtime-url.txt'), 'utf8').trim();
    const m = /https?:\/\/\S+/.exec(t);
    return m ? m[0] : '';
  } catch {
    return '';
  }
}

/** 等页面可访问再 load（dsh 打印 URL 时服务可能还在初始化）。 */
function loadWhenReady(url) {
  if (!win || win.isDestroyed()) return;
  let tries = 0;
  const tick = () => {
    if (!win || win.isDestroyed()) return;
    win.loadURL(url).catch(() => {
      tries += 1;
      if (tries < 60) setTimeout(tick, 500);
    });
  };
  tick();
}

function killServer() {
  if (!child) return;
  const pid = child.pid;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true });
    else process.kill(pid, 'SIGTERM');
  } catch { /* 忽略 */ }
  child = null;
}

/**
 * 首次运行要**播种** dsh-home（只要 profile，3MB，不是 700MB 运行时）。
 *
 * 坑：dsh 的 profile（filmflow / headless）住在 dsh-home\profiles 里，
 * 空目录起 `--profile filmflow` 会直接报 "profile does not exist"（实测）。
 * 所以第一次启动把包里那份 dsh-home 的**框架**（profiles/storages/logs）拷过去，
 * 但**跳过** sessions / 凭据 / 旧补丁 —— 那些是某个人的数据，不能带进安装包。
 * @param standalone 只读的代码目录
 * @param home 可写数据目录
 */
function seedDshHome(standalone, home) {
  const src = path.join(standalone, 'dsh-home');
  const dst = path.join(home, 'dsh-home');
  if (!fs.existsSync(src)) return;
  const seeded = path.join(dst, '.seeded');
  if (fs.existsSync(seeded)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const sub of ['profiles', 'storages']) {
    const s = path.join(src, sub);
    if (fs.existsSync(s)) fs.cpSync(s, path.join(dst, sub), { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(dst, 'logs'), { recursive: true });
  fs.writeFileSync(seeded, new Date().toISOString(), 'utf8');
}

function startServer(standalone) {
  const server = path.join(standalone, 'server.mjs');
  const home = dataHome();
  seedDshHome(standalone, home);
  const env = {
    ...process.env,
    FILMFLOW_OPEN: '0',
    FILMFLOW_DSH_HOME: home,
    FILMFLOW_ROOTS: process.env.FILMFLOW_ROOTS || path.join(home, 'films'),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(findNode(), [server, '--port', String(PORT), '--no-open'], {
    cwd: standalone,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (b) => {
    const s = String(b);
    process.stdout.write('[server] ' + s);
    const m = /dsh web:\s*(\S+)/.exec(s);
    if (m) loadWhenReady(m[1]);
  });
  child.stderr.on('data', (b) => process.stderr.write('[server:err] ' + String(b)));
  child.on('exit', (code) => {
    child = null;
    if (code && win && !win.isDestroyed()) {
      dialog.showErrorBox('片场已退出', '后台服务异常退出（code ' + code + '）。\n日志：' + path.join(dataHome(), 'logs', 'dsh.log'));
    }
  });
}

function createWindow(url) {
  win = new BrowserWindow({
    width: 1500,
    height: 940,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#111214',
    title: '片场',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  Menu.setApplicationMenu(null);
  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    if (/^https?:/i.test(u)) shell.openExternal(u);
    return { action: 'deny' };
  });
  if (url) loadWhenReady(url);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.whenReady().then(() => {
    const standalone = findStandalone();
    if (!standalone) {
      dialog.showErrorBox('找不到片场本体', '没有找到 standalone/server.mjs。请把 desktop 与 standalone 放在一起。');
      app.quit();
      return;
    }
    createWindow(readUrl());
    startServer(standalone);
    setTimeout(() => {
      const u = readUrl();
      if (u && win && !win.webContents.getURL()) loadWhenReady(u);
    }, 25000);
  });

  app.on('window-all-closed', () => { killServer(); app.quit(); });
  app.on('before-quit', killServer);
}
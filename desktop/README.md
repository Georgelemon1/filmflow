# desktop —— 片场桌面端（Electron 壳）

## 它做什么
1. 用壳里自带的 `runtime\node.exe` 起 `standalone\server.mjs`（目标机器不用装 Node）
2. 数据全部落在 `%LOCALAPPDATA%\FilmFlow`（会话、片子、凭据），**代码目录只读**
3. 用 BrowserWindow 打开 —— 真正的应用窗口，不是 Chrome `--app=` 网页

## 目录约定

```
desktop/
  main.js                 主进程
  electron-builder.yml    打包配置（portable exe）
  runtime/node.exe        必须放这里（打包时会被塞进 resources/runtime）
  package.json
```

`runtime/node.exe` 不进 git（86MB）。要打包时从任意 Node 安装里拷一份：

```powershell
Copy-Item D:\node.exe .\runtime\node.exe
```

## 开发调试

```powershell
npm i
$env:FILMFLOW_STANDALONE = "..\standalone"
npx electron .
```

## 打包

```powershell
npx electron-builder --win portable --x64 --config electron-builder.yml
# 产物：dist\FilmFlow-<version>.exe
```

## 两个已知坑（都踩过）

1. **exe 名不能是中文**：`片场.exe` 会让 electron-builder 在写 asar integrity 时
   报 `UNKNOWN: unknown error`（EPERM）。现在用 `executableName: FilmFlow`。
2. **不能首次运行拷 700MB runtime**：实测 7 分钟。现在只**播种** dsh-home 的
   `profiles/` + `storages/`（3MB），空目录直接跑会报
   `profile "filmflow" does not exist`。
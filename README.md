# 片厂 · FilmFlow

**将一部 AI 影片的工序、提示词、角色、素材与剪辑集中于同一张画布的工作台。**
人在画布上修改，AI 在同一张画布上撰写与生成。

![节点库：每一格是一张工序卡模板](docs/screenshots/node-library.png)

---

## 是什么

- 一部片 = 一个目录 + 一份 `.film/project.json`，其中声明每一步的指令、产物与依赖；画布是该声明的一个视图。
- 上游变更后，下游节点自动标记 ⚠ 过期；正文按表格、列表或纯文本的形态就地编辑并写回源文件。
- 图片、视频、音频由火山方舟生成；剪辑节点负责装配与出片。

片厂不提供模型，亦非图像处理软件。

---

## 环境要求

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 10 / 11 |
| Node.js | 18 及以上 |
| DeepSeek Harness | `npm i -g @deepseek-ai/dsh`，并使 `dsh` 可在命令行调用 |
| 模型 Key | 火山方舟 API Key（`ark-…`），用于图片、视频与音频生成 |

---

## 安装与启动

### 方式一：源码运行

```bash
git clone https://github.com/Georgelemon1/filmflow
cd filmflow
npm i -g @deepseek-ai/dsh                        # 已安装则跳过

set FILMFLOW_DSH_HOME=%LOCALAPPDATA%\FilmFlow     # 数据目录
set FILMFLOW_ROOTS=%LOCALAPPDATA%\FilmFlow\films  # 片库目录

node plugin/standalone/server.mjs
```

服务默认监听 `127.0.0.1:3210`。可选参数：`--port <端口>`、`--no-open`（不自动开窗）。未设置上述两个环境变量时，数据与片库均落在 `plugin/standalone/` 下。

### 方式二：打包为桌面程序

```bash
# 前置：desktop/runtime/ 内提供 DSH 运行时；仓库根提供 standalone/（启动器、plugin 快照与 runtime），结构见 desktop/main.js 注释
cd desktop
npm install
npm start                                                              # 开发运行
npx electron-builder --win portable --x64 --config electron-builder.yml # 生成免安装版
```

桌面版数据目录固定为 `%LOCALAPPDATA%\FilmFlow`。

---

## 配置 Key

首次启动后，编辑 `%LOCALAPPDATA%\FilmFlow\dsh-home\.credentials.yaml`：

```yaml
refs:
  DEEPSEEK_API_KEY: sk-…   # 对话模型
  ARK_API_KEY: ark-…       # 生成（Seedream 出图 / Seedance 出视频 / Seed Audio 1.5 出音频）
```

Key 于每次生成时读取，修改后无需重启。未配置 `ARK_API_KEY` 时仍可编辑与对话，但无法生成。

---

## 使用方法

1. 新建片子并选择预设，画布随即生成工序骨架。
2. 点击任意卡片修改正文；表格与列表按其形态写回文件，改动前自动备份。
3. 通过节点右上角的 ＋ 添加子节点；上游变更后，下游标记 ⚠ 过期，处理完毕后执行对齐。
4. 在分镜表中选择行或组生成单元，填写提示词、挂载参考图，点击 ▶ 生成。生成只能由人发起。
5. 需要成片时，在「分镜脚本」的 ＋ 菜单中新建「剪辑节点」，导入分镜、排列轨道，出片或导出 EDL。

角色卡（身份、外貌、服装、性格、参考图、音色）为全局资源，可跨片复用。

---

## 数据位置

| 内容 | 路径 |
|---|---|
| 片子 | `%LOCALAPPDATA%\FilmFlow\films`（`FILMFLOW_ROOTS`） |
| 会话、密钥、日志 | `%LOCALAPPDATA%\FilmFlow`（`FILMFLOW_DSH_HOME`） |
| 角色库 | `%LOCALAPPDATA%\FilmFlow\library` |

---

## 仓库结构

```
plugin/             插件本体：宿主路由、浏览器端、子模块、文档与工具
plugin/standalone/  启动器与配置样例
desktop/            Electron 壳（打包用）
docs/               教程与截图
```

---

## 许可

MIT。

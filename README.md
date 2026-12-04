# 片厂 · FilmFlow

**把一部 AI 影片的工序、提示词、角色、素材和剪辑，放在同一张画布上。**
你和 AI 助手在同一张图前干活：它写、它生成，你在图上改、在时间轴上剪。

*An AI film-production workbench built as a plugin for the DeepSeek Harness.*

![节点库：每一格是一张「工序卡」模板](docs/screenshots/node-library.png)

---

## 它解决什么

做 AI 短片，难的不是"让模型写一段话"，而是这几件事同时失控：提示词散在聊天里、同一个人物在几十个镜头里描述互相打架、素材和镜头对不上、上游改了剧本下游全是旧的。

片厂把这些收进**一张工序图**：每一步是一张卡，卡上写着这一步的指令、产物、读谁的数据，卡之间的连线就是依赖。改上游，下游自动标 ⚠ 过期；卡上的正文就地编辑——是表格就是表格，不是一坨富文本。

它**不是**模型，也**不是**修图软件，是一张把事情按顺序钉住的工作台。

---

## 安装

**环境**：Windows 10/11；Node 18+；一份 DeepSeek Harness（片厂是它的插件，仓库不带 DSH 运行时）。数据全部落在 `%LOCALAPPDATA%\FilmFlow`，程序目录只读。

### 方式 A：桌面程序（Electron 壳，可打包成免安装 exe）

```bash
git clone https://github.com/Georgelemon1/filmflow && cd filmflow

# 1) 准备 DSH 运行时：把一份能用的 DSH 安装里的 node_modules 拷到 desktop/runtime/
# 2) 构建与运行
cd desktop
npm install
npm start                                                                # 开发运行
npx electron-builder --win portable --x64 --config electron-builder.yml  # 出便携版
```

打出来的 exe 双击即用：便携版首次启动会把 `runtime.7z` 解到 `%LOCALAPPDATA%\FilmFlow\runtime`，然后在 `127.0.0.1:3210` 拉起本地服务并开窗。

### 方式 B：只作为 DSH 插件

> 详细图文步骤见 [docs/TUTORIAL.md](docs/TUTORIAL.md)。

```bash
cd plugin
node tools/build-profile.mjs     # 生成 filmflow.patch.yml（组合叠加层）
# 再叠加到 filmflow profile 上启动（profile 的创建按 DSH 文档；build-profile.mjs 顶部注释有完整做法）：
dsh --profile filmflow --patch <仓库路径>/plugin/filmflow.patch.yml
```

片库根目录由 `FILMFLOW_ROOTS` 指定（多个用 `;` 分隔）；桌面版默认 `%LOCALAPPDATA%\FilmFlow\films`。

### 配置 Key

首次启动后，在 `%LOCALAPPDATA%\FilmFlow\dsh-home\.credentials.yaml` 里写自己的 key：

```yaml
refs:
  DEEPSEEK_API_KEY: sk-…    # 对话（也可以在 DSH 的「设置 → 模型」里填）
  ARK_API_KEY: ark-…        # 出片：Seedream 出图 / Seedance 出视频 / Seed Audio 1.5 出音频
```

key 在每次生成时现读，改完不必重启。**没有 `ARK_API_KEY` 能画图、能调提示词，但点不出片。**

---

## 用起来

1. **新建片子** → 挑一套预设（对白悬疑片 / 广告片 / 空白等），画布上就有了骨架。
2. **点卡片改正文**：表格是表格、列表是列表，改完自动存回文件（改动前留备份）。
3. **＋ 加节点**：菜单只列规则允许的子类型；上游改动后下游标 ⚠ 过期，处理完点对齐。
4. **出片**：分镜表里的「行 / 组」→ 生成单元 → 填提示词、挂参考图 → 点 ▶ 生成（图 / 视频 / 音频）。
5. **剪辑（可选）**：在「分镜脚本」节点的 ＋ 菜单里开「剪辑节点」→ 导入分镜 → 排轨道 → 出片 / 导 EDL。

> 角色卡（身份 / 外貌 / 服装 / 性格 / 参考图 / 音色）是全局的，跨片复用；结构固定，不能改成别的节点。
> 生成只能由人点按钮发起，AI 只写提示词和参数——这条在插件里是硬约束。

---

## 数据在哪

| 内容 | 位置 |
|---|---|
| 片子（每部一个目录，声明在 `.film/project.json`） | `%LOCALAPPDATA%\FilmFlow\films`，或 `FILMFLOW_ROOTS` |
| 会话、密钥、日志、任务 | `%LOCALAPPDATA%\FilmFlow` |
| 参考图、角色库 | 片目录内 + `%LOCALAPPDATA%\FilmFlow\library` |

仓库里**没有**任何片子数据、素材和 API Key。

---

## 仓库结构

```
plugin/            片厂本体（DSH 插件）
  index.js         宿主：/filmflow/* 路由 + 给 AI 的工具
  client-plugin/   浏览器：工序画布、素材库、角色卡、剪辑节点
  host/            子模块：媒体生成、音频、模板、剪辑渲染
  docs/ guides/    文档、判据库、各模型提示词写法
  CONSTITUTION.md  AI 助手在这个工作台里的行为边界
  skills/          随插件分发的 agent skill（如 Seed Audio 1.5 提示词优化）
  tools/           自检与维护脚本
desktop/           Electron 壳（打包 exe 用）
docs/              教程与截图
```

---

## 现状

早期版本，一个人自用中，接口和界面都还会改。

**已跑通**：工序树 / 就地编辑 / 过期追踪 / 生成单元 / 参考素材 / 角色库 / 音频生成 / 剪辑（导入→编辑→出片→EDL）。
**还没做**：字幕轨、音频轨自动对齐、转场与多轨、竖版批量导出——真要逐帧精剪，导 EDL 进 Resolve / Premiere。

---

## 许可

MIT。文档里引用的模型接口与提示词写法只作参考，各家模型的授权与计费以官方为准。



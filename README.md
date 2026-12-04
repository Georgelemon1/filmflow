# 片厂 · FilmFlow

*An AI film-production workbench for the DeepSeek Harness.*

片厂用于制作 AI 影片。一部影片自构思至成片须经十余个环节，各环节的写作要求与产物位置互不相同。片厂将上述环节绘制为一张流程图：每一方框表示一个环节，框内载明该环节的任务与产物，框间连线表示先后次序。任一环节内容变更后，其后受影响的环节将标注为过期，须经处理并执行对齐。图像、视频与音频由火山方舟模型生成；成片所需的时间轴装配与导出于剪辑节点内完成。

---

## 环境要求

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 10 / 11 |
| Node.js | 18 及以上 |
| DeepSeek Harness | `npm i -g @deepseek-ai/dsh`，并使 `dsh` 可在命令行调用 |
| 模型密钥 | 火山方舟 API Key（`ark-…`），用于图像、视频与音频生成 |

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

启动后服务监听 `127.0.0.1:3210`。可选参数：`--port <端口>`、`--no-open`（不自动开窗）。未设置上述环境变量时，数据目录与片库目录均位于 `plugin/standalone/` 下。

### 方式二：打包为桌面程序

```bash
# 前置条件：desktop/runtime/ 内须提供 DSH 运行时；仓库根须提供 standalone/（含启动器、plugin 快照与 runtime），结构见 desktop/main.js 注释
cd desktop
npm install
npm start                                                              # 开发运行
npx electron-builder --win portable --x64 --config electron-builder.yml # 生成免安装版
```

桌面版数据目录固定为 `%LOCALAPPDATA%\FilmFlow`。

---

## 配置访问密钥

首次启动后，于 `%LOCALAPPDATA%\FilmFlow\dsh-home\.credentials.yaml` 内填写：

```yaml
refs:
  DEEPSEEK_API_KEY: sk-…   # 对话模型
  ARK_API_KEY: ark-…       # 生成：Seedream 出图、Seedance 出视频、Seed Audio 1.5 出音频
```

密钥于每次生成时读取，修改后无需重启。未填写 `ARK_API_KEY` 时，仍可编辑内容与对话，但无法执行生成。

---

## 基本使用

1. 启动后进入片库，新建影片并选择预设，画布随即显示该预设的全部环节。
2. 点击任一方框编辑内容。表格按行编辑，列表按条编辑；保存时写回对应文件，并自动备份。
3. 于方框右上角点击 ＋ 添加环节。上游内容变更后，下游环节标注为过期；处理完毕后执行对齐。
4. 于分镜表选中若干行，组成生成单元；填写提示词、挂载参考图后，点击 ▶ 执行生成。生成仅可由用户发起。
5. 需输出成片时，于「分镜脚本」的 ＋ 菜单中新建「剪辑节点」，导入分镜、排列轨道，导出视频或 EDL。

角色卡（身份、外貌、服装、性格、参考图、音色）为全局资源，可跨片复用。

---

## 数据位置

| 内容 | 路径 |
|---|---|
| 影片 | `%LOCALAPPDATA%\FilmFlow\films`（`FILMFLOW_ROOTS`） |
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

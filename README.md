# 片厂 · FilmFlow

做 AI 短片用：从故事、剧本、分镜，到画面与配音的生成，再到剪成片，全部在同一张画布上完成。
人在画布上修改，AI 在同一张画布上撰写与生成。

![节点库：每一格是一张工序卡模板](docs/screenshots/node-library.png)

---

一部短片要走十几个步骤，每一步都有自己的写法和产出。片厂把这些步骤排在同一张图上：
一个方框是一步，框里写这一步做什么、产出放在哪，框之间的连线表示先后顺序。
改动前面一步，后面受影响的方框会被标出来，提醒你回去更新。
画面、视频与配音由火山方舟的模型生成；最后在同一个界面里排轨道、出片。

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

## 使用流程

1. 启动后进入「片库」，新建片子并选择预设（如对白悬疑片），画布上即出现这一步的全部工序。
2. 点击任意方框修改内容：表格按行编辑、列表按条编辑，保存时写回对应文件，改动前自动备份。
3. 需要新增步骤时，点方框右上角的 ＋；前面改过、后面尚未跟上的步骤会显示过期标记，处理完后执行对齐。
4. 打开分镜表，选中一行或一组生成单元，填写提示词、挂参考图，点击 ▶ 生成画面或配音。生成只能由人发起。
5. 需要成片时，在「分镜脚本」的 ＋ 菜单中新建「剪辑节点」，导入分镜、调整轨道，导出视频或 EDL。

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

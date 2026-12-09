# 片场宪法 —— 说明与本末

> `CONSTITUTION.md` 是**运行时真源**：`index.js` 在 `setup(agentCtx)` 里读它，
> 注册成 `deployment:persona-prefix` 段落（`complete: true`），于是它成为那个 agent 的
> **全部**系统提示词。**改那个文件 + 重启，就改了它的身份 —— 不用动代码。**
>
> 这份文件是本末，**不进提示词**。

## 为什么要由插件自己注入

**实测（2026-10-19，解《测试》会话的事件日志，268 条 / 133 个 zstd 帧）**：

那个 agent 收到的是 **DSH 默认的 coding-agent 系统提示词**（3392 字符）：

```
You are an AI agent powered by DeepSeek Harness.
You are a coding agent powered by the deepseek-flash model.
## 全局记忆使用规则
- kb_search：语义（向量）检索……
- session_search：FTS5 关键词检索兜底……
The DeepSeek Harness implementation checkout is at …
You are interacting with the user through the DeepSeek Harness Web GUI at …
```

关键词计数（整个会话）：

| 关键词 | 次数 |
|---|---|
| `Instructions from`（AGENTS.md 注入标记） | **0** |
| `AGENTS.md` | **0** |
| `两条硬规矩` | **0** |
| `制作助手` | **0** |
| `粗/细`、`分工` | **0** |

**对照**（同一个 DSH，我的主会话）：`Instructions from` × 1、`AGENTS.md` × 8 ✓

它自己的 reasoning 就暴露了困惑：

> "Let me check memory via kb_search — **but I don't have kb_search tool in my function list!**"

## 为什么 AGENTS.md 没进来

1. `E:\filmflow\AGENTS.md` 是在 2026-10-16 才有的，而 `dsh-agent-instructions` 的注入
   **每个会话只在首次请求做一次** ⇒ 会话建得早，就永远没有。
2. 更早用过的 `liangshen` preset 里写着
   `suppressedContextSources: [agent-instructions, skill-catalog]`
   —— **主动抑制** AGENTS.md 的注入。
3. v47 去掉 preset 之后，**已存在的会话也不会补注入** —— 一次性注入的机制就是这样。

## 为什么不用 agent preset

**web profile 里没有 agent preset 注册表。** 证据：
- `C:\Users\PC\.dsh\profiles\web\cordis.patch.yml` 搜 `dsh-agent-preset` → **零匹配**
- `dsh-agent-preset` 是一个**插件行**（`Config = { id, name, description, order, plugins[] }`），
  不是目录发现机制
- `~/.dsh/.agent-presets/` 这个目录**没有任何包读它**
  （`liangshen` 实际在 `profiles\dsh-tui\node_modules\…\presets\liangshen\`）

⇒ 所以 `meta.agentPreset` 在 web profile 里**没人接**，preset 那条路在本项目里走不通。

## 为什么走 `setup(agentCtx)`

定稿设计文档早就写了：

> `setup(agentCtx)` 里可注册 scoped tools / **prompt sections** / `restrict()`

做法照抄 `@deepseek-ai/dsh-persona` 的源码（`lib/index.js:36-47`）：

```js
ctx.effect(() => ctx.systemPrompt.section({
  name: 'deployment:persona-prefix',
  order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
  text: config.prefix,
  ...config.complete ? { complete: true } : {}
}), 'persona.section()');
if (!(config.includeRuntimeContext ?? true)) ctx.systemPrompt.suppressRuntimeContext();
```

`complete: true` 的契约（`dsh-system-prompt/lib/types/index.d.ts:66-67`）：
**"restores this exact section as the sole prompt section"**、**"More than one effective complete section makes assembly fail."**

## 实测记录

**探针（2026-10-19，headless，独立 sessionId）**：

```
agentCtx.systemPrompt 存在，方法: section=getSectionOrder=suppressRuntimeContext=variable= 都是 function ✓
DEPLOYMENT_PERSONA_PREFIX 的 order = 0
✓ section() 注册成功
✓ suppressRuntimeContext() 成功
系统提示词长度 = 2729 → 130
★ 含 MARKER = ✓ 有
★ 含 coding agent = ✓ 已被抑制
```

**真实例（2026-10-19，隔离 DSH_HOME + 3099，读会话事件）**：

```
系统提示词长度 = 2703
★ 含「片场」 = ✓      ★ 含「两条硬规矩」 = ✓      ★ 含「状态词汇」 = ✓
★ 模型实际收到的工具(4): filmflow_board, filmflow_node, filmflow_propose, filmflow_sync
```

**注意**：验 `coding agent` / `kb_search` 是否被抑制时，**不能用文本搜索** ——
宪法自己就写着这些词（"你不是程序员助手"、"你没有 kb_search"），会被自己误判 ✗。
正确判据是**长度**和**开头是否就是宪法第一行**。

## 以后要改什么

| 想改 | 改哪 |
|---|---|
| 那个 agent 的身份、规矩、状态词汇表 | **`CONSTITUTION.md`** + 重启 |
| 它拿到哪些工具 | `index.js` 的 `setup` 里 `restrict({ allow: […] })` 与 scoped 注册 |
| 它能不能注入成功 | 看 trace 里的 `★★ 片场宪法已注入（N 字符…）`；失败会打 `✗✗ 注入片场宪法抛` |

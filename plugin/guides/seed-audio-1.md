# 音频模型：Seed Audio 1.5（Doubao-音频生成-1.5）

> **提示词怎么写的权威说明（2026-12-03 起）**：官方 Skill `seed-audio-1-5-pe` 已装进本插件
> `skills/seed-audio-1-5-pe/`（`SKILL.md` + `references/sound-writing-guide.md` 53KB、`api-rules.md`、`troubleshooting.md`）。
> 取法：`filmflow_model_guide({model:"音频", full:true})`；官方提示词指南原文另存在 `docs/seed-audio-1.5-pe-SKILL.md`，
> 官方教程在 `docs/seed-audio-1.5-tutorial.md`。**速查（本文件）只覆盖接口事实 + 最小写法。**
>
> 状态（2026-12-02）：**已接、已实测生成成功**（`host/media/ark.js` 的 `generateAudio` → `generateAudioArk15`）。
> 走**火山方舟**，用 `ARK_API_KEY`（`ark-…`）；产物落 `.film/assets/<节点key>/<时间戳>-1.wav`。
> 画布音频节点上只上架这一个模型（豆包语音 1.0 / TTS 3.0 的实现留着但不显示）。

## 接口事实（E1 实测 + E2 官方）

- `POST https://ark.cn-beijing.volces.com/api/v3/contents/generations`（**同步**，不是 `/tasks`）
- 鉴权：`Authorization: Bearer <ARK_API_KEY>`
- 模型 id：`doubao-seed-audio-1-5-261128`（带上架日期后缀）
- 请求体：
  ```json
  {
    "model": "doubao-seed-audio-1-5-261128",
    "content": [
      { "type": "text", "text": "<台词 + 声音要求>" },
      { "type": "audio_url", "audio_url": { "url": "data:audio/mp3;base64,…" }, "role": "reference_audio" }
    ]
  }
  ```
  - 参考音频最多 3 段，**只收 mp3 / wav**；data URL 的子类型必须写 `audio/mp3`
    （写成 `audio/mpeg` 会被拒：`InvalidParameter.UnsupportedAudioFormat`，实测踩过）。
  - `audio_url` **必须带 `role`**，否则 400：`is required for audio_url; supported values: reference_audio, separate_audio`。
    `reference_audio` = 用这段音频的音色去念 text。
- 响应：`{ id, model, content:{ audios:[{ url }] }, usage:{ duration_ms, final_duration_ms } }`
  - `url` 是 TOS 签名地址，**宿主立刻下载落盘**（签名地址会过时效）。
- 时长：单次最长 360 秒；计费按音频时长。

## 音频提示词怎么写（不是镜头语言）

按**声音设计**写，一条一条给：

```text
音色：<角色>，<年龄 / 性别 / 口音 / 情绪>。
台词："……"（<角色>，<情绪 / 语速>）
环境声：<地点 / 时间 / 天气 / 远近>。
音效：<动作点 + 时机 + 材质>（例：第 3 秒，木质门关上）
音乐：<有 / 无>，<风格 / 乐器 / 情绪>；不需要就写「无音乐」。
时长：约 N 秒（也可以让模型按文本自然决定）
```

- 要精确控制时间段就在文本里写「第 0–3 秒…，第 3–6 秒…」。
- 一句一情绪，别在一句里塞两种语气；多人对话用 `角色：台词` 一行一句分开。
- 画面语言（景别、运镜、比例、分辨率）**跟音频无关**，别写进音频提示词。
- 有参考音频时就别在提示词里复述音色特征（"沙哑低沉"这种）—— 那是参考音频的活，写多了反而打架。

## 什么时候需要参考音频

判据和参考图一样：**跨 2 个以上生成单元还要保持同一把嗓子**才需要。
一个单元内部的台词本来就自然一致；同一角色在不同单元反复出现，才把它的「音色」节点里的音频当参考。

## 片场里的用法

- 音频节点（媒体节点 `mediaType: audio`）＝ 图片节点同一个格式：**上传音频**（成品）/ **生成音频**（模型下拉只有一个 Seed Audio 1.5）/ **参考音频**（生成时当输入）。
- 没有 `ARK_API_KEY` 时明确报"还没配置火山方舟 API Key"；这不是模型问题。
- 视频节点（Seedance 2.0/2.5）本身带音轨：需要「视频里直接有声音」优先用它；独立音频轨才用音频节点。

## 常见坑

| 现象 | 原因 / 处理 |
|---|---|
| `UnsupportedAudioFormat` | 参考音频不是 mp3/wav，或 data URL 写成 `audio/mpeg` |
| `is required for audio_url` | `audio_url` 那条少了 `role` |
| 生成成功但没有声音 / 时长不对 | 检查 `usage.duration_ms`；音频是 wav，别按图片读 |
| 提示词写了景别运镜 | 音频模型不认，删掉 |

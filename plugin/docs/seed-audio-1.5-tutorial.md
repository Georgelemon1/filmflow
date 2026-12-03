# Seed Audio 1.5 · 官方教程（原文）

> 来源：https://docs.volcengine.com/docs/ark/seed-audio-1-5
> markdown 原文：https://docs.volcengine.com/docs/zh/ark/seed-audio-1-5.md （2026-12-03）

---

Seed Audio 1.5 是一款面向内容创作者的专业级多模态音频生成模型。可基于自然语言 Prompt、参考音频、参考视频或图片输入，端到端生成包含角色对白、情绪表达、环境音、音效与配乐的完整音频内容；支持文生音频、参考音频生音频、参考视频生音频、参考音视频生音频能力，并支持独立的分轨生成和视频翻配能力；覆盖广播剧、有声书、播客、品牌音频、影视短剧、漫剧等多类创作场景。本文介绍 Seed Audio 1.5 的模型能力与使用方法，帮助您快速实现 [音频生成 API](https://ark.volcengine.com/region:cn-beijing/docs/generate-audio-api) 调用。

> **说明**

> Seed Audio 1.5 已上线火山方舟，与视频生成、3D 生成等模型统一通过 Content Generation API 调用；Seed Audio 1.0 仍由原产品独立提供，使用 OpenSpeech 接口。

* > 仍在使用 Seed Audio 1.0 的用户：请参考 [Seed Audio 1.0 使用文档](https://docs.volcengine.com/docs/6561/2550782?lang=zh)。

* > 从 1.0 升级到 1.5：请参考 [从 Seed Audio 1.0 迁移到 1.5](https://ark.volcengine.com/region:cn-beijing/docs/migrate-from-seed-audio-1-0)。

**使用 Skill 快速上手**

|Skill |功能 |适用任务 |
|---|---|---|
|`seed-audio-1-5-pe` |根据提示词规范优化提示词，不调用 API。适用于不会写声音提示词、已有台词但缺少表演说明或结构混乱的场景：您只需提供原始文字，Skill 会在保留台词与明确要求的前提下，补充可执行的表演、音乐、环境声、音效和时间组织描述。 |文生音频、多模态参考生音频、音频分轨 |

1. 运行以下命令安装 Skill。

   ```bash
   npx --yes skills@latest add "https://arkdocs.tos-cn-beijing.volces.com/skills/" \
     --skill seed-audio-1-5-pe \
     --yes
   ```

2. 在 Agent 对话框中输入以下内容，开始调试提示词。

   ```text
   请使用 seed-audio-1-5-pe Skill 优化以下提示词，只优化文字，不生成音频：
   <你的提示词内容>
   ```

# 新手入门

帮助您快速完成第一次音频生成任务。

* **控制台**：无需编码，通过体验中心可视化上传参考素材、填写 prompt、调整参数。适合初次评估效果、非工程角色或快速验证创意的用户。

* **API 调用**：适合需要将音频生成能力集成到自有产品、批量生产或自动化工作流的开发者。

**控制台**

[video](https://arkdocs.tos-cn-beijing.volces.com/videos/audio-generation/seed-audio-1-5-tutorial-video.mp4)

**1. 准备工作**

1. **注册账号**：确保您拥有火山引擎账号并已 [登录](https://console.volcengine.com/)。

2. [开通模型](https://ark.volcengine.com/region:cn-beijing/openManagement?LLM=%7B%7D&advancedActiveKey=model&projectName=default&tab=ComputerVision)。

**2. 进入体验中心**

进入 [控制台体验中心](https://ark.volcengine.com/region:cn-beijing/experience/audio-generation?model=doubao-seed-audio-1-5-261128)。跟随控制台指引，体验文生音频 / 多模态参考生音频 / 音频分轨 / 视频翻配任务。

**API 调用**

**1. 准备工作**

在开始之前，请确保您已经完成以下准备：

1. **注册账号**：确保您拥有火山引擎账号并已 [登录](https://console.volcengine.com/)。

2. **获取 API Key**：访问 [API Key 管理页面](https://ark.volcengine.com/region:cn-beijing/apikey)，点击 **创建 API Key**，并复制保存您的 API Key。注意请妥善保管您的 API Key，不要泄露给他人。

3. [开通模型](https://ark.volcengine.com/region:cn-beijing/openManagement?LLM=%7B%7D&advancedActiveKey=model&projectName=default&tab=ComputerVision)。

**2. 发起首次调用**

以「文生音频」为例，替换 `$ARK_API_KEY` 后执行以下命令：

```Bash
curl https://ark.cn-beijing.volces.com/api/v3/contents/generations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $ARK_API_KEY" \
  -d '{
    "model": "doubao-seed-audio-1-5-261128",
    "content": [
      {
        "type": "text",
        "text": "音频以悠长线条合成器开始，电子鼓组进入，合成器铃类乐器点缀，整体营造舒缓优雅的音乐氛围。广告播音员（二十五岁左右年轻女子，声音优雅甜美，普通话，吐字清晰）语速慢、平缓、柔和且富有吸引力地说道：[2.7s:5.7s]“美丽的旅程，值得一个璀璨的开始。”广告播音员继续以专业、舒缓、有说服力的语调介绍产品，音量增大，语速稍有加快：[6.6s:18.9s]“Pocara 面霜，专为年轻肌肤定制的第一瓶高端养护。深海精粹与智能水润科技交融，瞬间渗透，24 小时超强锁水，让肌肤如晨露般透亮饱满。”句首伴随一声水流音效，随后出现两声短暂、轻微的水滴撞击声，紧接着出现一阵气泡声。广告播音员用清晰柔美但坚定的声音念出品牌名称和广告语：[22.1s:24.3s]“Pocara，开启你的高光时刻。”结尾响起一段空灵的风铃质感合成器音效。"
      }
    ],
    "output_format": "wav",
    "audio_config": {
      "sample_rate": 44100,
      "speech_rate": 0,
      "loudness_rate": 0,
      "pitch_rate": 0
    },
    "include": [
      "subtitles.srt",
      "subtitles.jsonl"
    ],
    "watermark": true
  }'
```

**3. 获取生成结果**

请求成功后，可通过 content.audios.**url** 下载生成的音频文件。URL 仅保存 24 小时，注意及时转存。

**4. 下一步**

在 [使用示例](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#basic-usage) 章节获取更多任务的调用示例。

# 模型优势

> 海量效果示例请访问 [控制台模型详情页](https://ark.volcengine.com/region:cn-beijing/model/detail?name=doubao-seed-audio-1-5)

**Card**

[生成时长翻倍](https://docs.volcengine.com/docs/82379/2862262#audio-duration-control)

* 音频生成时长上限由 2 min 延长至 6 min，无需多段拼接，章节级内容一次生成，长时音色一致不漂移。

**Card**

[多语种生成与翻配](https://docs.volcengine.com/docs/82379/2862262#language-support)

* 生成场景支持 21 个语种，视频翻配覆盖 30 个语种；核心语种保留英音 / 美音 / 印度英语等口音控制。

**Card**

[全模态参考素材扩容](https://docs.volcengine.com/docs/82379/2862262#omni-reference-to-audio)

* 参考素材由「1 张图 + 3 段音频」升级至「1 张图片 + 1 段视频 + 6 段音频」(图片不能与音频/视频同时传入)。

* 新增音视频参考（TAV2A）：结合参考视频画面与参考音频音色，按指定音色为视频配音。

**Card**

[全要素时间控制](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5-prompt-guide)

* 人声 + 音效 + BGM 整条时间线可控，通过 prompt 精确编排各元素的出现时机、持续时长与衔接节奏。

**Card**

[音频分轨](https://docs.volcengine.com/docs/82379/2862262#separate-audio)

* 一段音频可拆分为人声、音效、背景音等多条音轨，方便二次剪辑与后期处理。

**Card**

[视频翻配](https://docs.volcengine.com/docs/82379/2862262#dubbing-video)

* 支持 30 语种自动翻译配音，画面不变、音轨替换。

* 同步产出译文与原文字幕（srt / jsonl）。

* 可直接对接 Seedance 生成的视频，一站式完成视频生成和翻配。

# 模型能力

Seed Audio 1.5 模型支持的具体功能参见下表。

> **说明**

> Seed Audio 1.5 是**非流式**模型，**不适合实时对话场景**。实时对话请使用豆包语音合成 2.0，接口文档参见

> [双向流式语音合成 WebSocket](https://docs.volcengine.com/docs/6561/2550782?lang=zh)。

|模型名称 | |Seed Audio 1.5 |
|---|---|---|
|Model ID | |doubao\-seed\-audio\-1\-5\-261128 |
|**任务类型** |[文生音频](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#text-to-audio) |● |
||[多模态参考生音频](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#omni-reference-to-audio) |\* 音频参考（**TA2A**）：文本 + 音频<br><br>\* 图片参考（**TI2A**）：文本 + 图片<br><br>\* 视频参考（**TV2A**）：文本 + 视频<br><br>\* 音视频参考（**TAV2A**）：文本 + 音频 + 视频 |
||[音频分轨](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#separate-audio) |● |
||[视频翻配](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#dubbing-video) |● |
|**语种与音色** |生成场景语种 |21 种（覆盖中 / 英 / 日 / 韩 / 泰 / 阿等主流海外市场） |
||视频翻配语种 |30 种（源语言：中 / 英） |
||方言口音 |支持英音 / 美音 / 印度英语等主流海外口音；不支持纯方言 |
||多角色对白 |支持单 prompt 定义多角色，模型自动完成时序编排 |
||副语言嵌入 |支持在语音中嵌入笑声 / 叹息 / 停顿等副语言表达 |
||[长时音色一致性](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#speaker-preset) |支持音色注册，跨请求 / 长音频不漂移 |
|**时间戳控制** |全要素时间控制 |支持人声、音效、BGM 整条时间线可控。可通过 prompt 精确设定音频总时长、语音开始与结束时间，以及音效 / BGM 的出现时机、持续时长与衔接节奏。 |
|**输出规格** |输出音频时长 |单次 ≤ 6 min<br><br>（音频分轨：单条音轨 ≤ 6 min，多条音轨累计 ≤ 36 min） |
||[输出音频格式](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#output-config) |wav / mp3 / pcm / ogg_opus |
||[字幕产物](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#subtitles) |srt / jsonl |
||[水印](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#watermark) |● |
|**参考素材数量上限** | |图片 ≤ 1 张，视频 ≤ 1 段，音频 ≤ 6 段 |

# 任务类型速查

下表汇总 4 类任务的判定规则与输入输出，帮助您快速定位所属场景；各任务的介绍、效果预览、调用代码与注意事项详见下方 [使用示例](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#basic-usage) 章节。

> **注意**

> Seed Audio 1.5 通过 **`content`****数组中素材的****`role`****字段** 区分任务类型，`role` 必须为每个素材显式指定，不提供默认值；同一次调用只能对应一种任务，混用不同任务的 `role` 会返回参数错误。

|任务类型 |判定规则(`content[].role`) |输入 |输出 |
|---|---|---|---|
|[文生音频](https://docs.volcengine.com/docs/82379/2862262#text-to-audio) |只传提示词（`type=text`），不传参考素材，不涉及 `role` |提示词 |1 段音频<br><br>可选: 字幕（srt 句级 / jsonl 字级） |
|[多模态参考生音频](https://docs.volcengine.com/docs/82379/2862262#omni-reference-to-audio) |参考素材的 `role` 按类型设为 `reference_audio` / `reference_image` / `reference_video` |提示词 + 以下 4 种参考素材组合之一:<br><br>\* 1 张图片<br><br>\* 1 段视频<br><br>\* ≤6 段音频<br><br>\* 1 段视频 + ≤6 段音频 |1 段音频<br><br>可选: 字幕（srt 句级 / jsonl 字级）<br><br>可选: 配音视频（仅 TV2A / TAV2A） |
|[音频分轨](https://docs.volcengine.com/docs/82379/2862262#separate-audio) |音频的 `role` 设为 `separate_audio` |提示词 + 1 段音频 |多条音轨(最多 6 条) |
|[视频翻配](https://docs.volcengine.com/docs/82379/2862262#dubbing-video) |视频的 `role` 设为 `dubbing_video` |1 段视频(+ `dubbing_config` 指定目标语种) |1 段音频<br><br>可选: 源语言与目标语言字幕（srt 与 jsonl 均为句级）<br><br>可选: 配音视频 |

# 使用示例

## 文生音频

> **注意**

* > 暂不支持生成纯音乐，必须在提示词中指定具体台词，否则请求会报错。

* > 模型仅按提示词中指定的台词生成人声，不会自动补写或增加台词。

通过提示词描述目标内容，生成一段包含人声、背景音乐、音效与环境声的完整音频。适合旁白、广告、广播剧等从零创作场景。

* 提示词支持多语种，完整清单详见 [多语种支持](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#language-support)。

* 提示词编写要点详见 [提示词技巧](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#prompt-tips)。

|输入：文本 |输出：音频 |
|---|---|
|音频以悠长线条合成器开始，电子鼓组进入……（完整提示词见下方代码） |[audio](https://arkdocs.tos-cn-beijing.volces.com/audio/audio-generation/seed-audio-1-5-t2a-cn.wav)<br> |

**Curl**

```Bash
curl https://ark.cn-beijing.volces.com/api/v3/contents/generations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $ARK_API_KEY" \
  -d '{
    "model": "doubao-seed-audio-1-5-261128",
    "content": [
      {
        "type": "text",
        "text": "音频以悠长线条合成器开始，电子鼓组进入，合成器铃类乐器点缀，整体营造舒缓优雅的音乐氛围。广告播音员（二十五岁左右年轻女子，声音优雅甜美，普通话，吐字清晰）语速慢、平缓、柔和且富有吸引力地说道：[2.7s:5.7s]“美丽的旅程，值得一个璀璨的开始。”广告播音员继续以专业、舒缓、有说服力的语调介绍产品，音量增大，语速稍有加快：[6.6s:18.9s]“Pocara 面霜，专为年轻肌肤定制的第一瓶高端养护。深海精粹与智能水润科技交融，瞬间渗透，24 小时超强锁水，让肌肤如晨露般透亮饱满。”句首伴随一声水流音效，随后出现两声短暂、轻微的水滴撞击声，紧接着出现一阵气泡声。广告播音员用清晰柔美但坚定的声音念出品牌名称和广告语：[22.1s:24.3s]“Pocara，开启你的高光时刻。”结尾响起一段空灵的风铃质感合成器音效。"
      }
    ],
    "output_format": "wav",
    "audio_config": {
      "sample_rate": 44100,
      "speech_rate": 0,
      "loudness_rate": 0,
      "pitch_rate": 0
    },
    "include": [
      "subtitles.srt",
      "subtitles.jsonl"
    ],
    "watermark": true
  }'
```

## 多模态参考生音频

> **注意**

* > 暂不支持生成纯音乐，必须在提示词中指定具体台词，否则请求会报错。

* > 模型仅按提示词中指定的台词生成人声，不会自动补写或增加台词。

在提示词之外追加图片 / 视频 / 音频作为参考素材，让生成音频继承素材的音色、画面或节奏。适合复用现有素材、保持风格一致的创作场景。按素材组合分为以下 4 种子任务：

|子任务 |输入 |说明 |
|---|---|---|
|**音频参考（TA2A）**  |文本 + 最多 6 段参考音频 |模型克隆参考音频的音色，按提示词生成目标内容，支持多角色对白与情感 / 语速 / 节奏控制。 |
|**视频参考（TV2A）**  |文本 + 1 段视频（有无音轨均可） |模型识别画面内容、人物动作、场景节奏与提示词，生成完整音频（配音 + 音效 + 配乐）。 |
|**音视频参考（TAV2A）**  |文本 + 1 段视频 + 最多 6 段参考音频 |在 TV2A 基础上叠加参考音频，按指定音色为视频生成配音配乐，并克隆参考音频的音色与副语言表现。 |
|**图片参考（TI2A）**  |文本 + 1 张人物图片 |模型从图片中提取人物特征匹配对应音色，按提示词生成音频。 |

* 提示词编写要点详见 [提示词技巧](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#prompt-tips)。

* 提示词支持多语种，完整清单详见 [多语种支持](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#language-support)。

* 各模态输入要求详见 [多模态输入](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#input-material-limits)。

**TV2A / TAV2A 典型用法**

* **用法 1｜基于视频参考配音**：模型根据视频的画面内容、人物动作、场景节奏与提示词生成完整音频。

* **用法 2｜针对 AIGC 视频提升音频效果**：为 AIGC 生成的视频重新生成更贴合画面节奏的配音、音效与配乐，补齐生成视频的最后一环。

* **用法 3｜结合参考音频替换视频音色**：在参考视频基础上叠加参考音频，按指定音色为视频重新配音，支持同语种参考与跨语种参考（如英语 → 墨西哥西语）。

### 音视频参考（视频配音）

以下展示音视频参考（TAV2A）示例：输入提示词、参考视频和参考音频，按参考音频的音色为视频配音。

|输入：文本 |输入：视频、音频 |输出：视频、音频 |
|---|---|---|
|旁白必须绑定参考音频中的人物音色……（完整提示词见下方代码） |**参考视频**<br><br>[video](https://arkdocs.tos-cn-beijing.volces.com/videos/audio-generation/seed-audio-1-5-tav2a-reference-video.mp4)<br><br><br> <br><br>**参考音频**<br><br>[参考旁白音频](https://arkdocs.tos-cn-beijing.volces.com/files/audio-generation/seed-audio-1-5-tav2a-reference-audio.wav)<br> |**生成视频**<br><br>[video](https://arkdocs.tos-cn-beijing.volces.com/videos/audio-generation/seed-audio-1-5-tav2a-output-video.mp4)<br><br><br> <br><br>**生成音频**<br><br>[生成后的怀表旁白音频](https://arkdocs.tos-cn-beijing.volces.com/files/audio-generation/seed-audio-1-5-tav2a-output-audio.wav)<br> |

**Curl**

```Bash
curl https://ark.cn-beijing.volces.com/api/v3/contents/generations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $ARK_API_KEY" \
  -d '{
    "model": "doubao-seed-audio-1-5-261128",
    "content": [
      {
        "type": "text",
        "text": "旁白必须绑定 @音频1，所有旁白台词均使用该参考人物音色。旁白使用 @音频1 的音色，按下文指定的年龄感、语气和节奏演绎。\n\n[0.000s:7.000s]极轻、温暖、克制的钢琴，弦乐与木管纯器乐配乐从开场响起，柔和中低音弦乐持续铺底，单簧管奏出稀疏、带呼吸感的短旋律，音乐微弱可闻。背景是安静柔软的室内底声，指腹擦过旧金属表壳，垂下的表链随手势产生极轻、零散的金属细响。<end_of_timestamp>旁白（@音频1，约40岁的女性，温润自然的女中音，带细微沙哑和松软的气声，咬字清楚，句尾轻轻落下，语气亲近朴实，像在灯下向家人讲旧事）说道：“出发那天，我只带走了一只箱子，和这块表。”双手把怀表轻放在铺着老照片的桌面，发出被纸张缓冲的细小接触声，照片轻擦，表链落下后零星轻响并自然消退。音乐持续铺底，单簧管旋律继续延伸，弦乐和声轻轻收紧。环境自然衔接门外细雨与檐下滴水，年轻男子低头合上怀表，发出清脆的金属碰撞声，将表收进胸前衣襟，传来柔软衣料摩擦和表链滑入衣内的细响，伴随极为轻微的呼吸与衣料声。男子转身走向门外，脚步从室内地面移向门槛，逐渐远去。[7.000s:23.000s]弦乐和声保持轻轻收紧，木管旋律暂时稀疏，音乐连续延伸不中断。脚步与雨声逐渐退到远景，木质店堂的安静底声进入，门外仅有低低的街巷活动声，没有可辨识的交谈。<end_of_timestamp>旁白（低声回望，带一点漂泊后的平静）说道：“过了海，我在陌生的街巷里，带着它过了很多年。”男子把怀表挂到柜台旁的木柱上，表链绷紧，金属挂环与支点轻轻接触，摆动渐止后归于安静。随后手掌移向账本，纸页擦动，拨动算盘，木珠短促、干燥、轻重自然的拨珠声随手指动作清晰出现，背景人物走动与整理物件的声音轻而远。弦乐持续铺底，单簧管短旋律缓缓回归。旁白（温厚，平实中带眷恋）说道：“后来，它陪我开店、成家，也陪我慢慢老去。”年老的男子继续拨动算盘，门外自行车经过时仅有一阵轻微滚轮声掠过并远去。男子停下手、抬头，再伸手取下挂着的怀表；算盘声随动作停止，表链与挂点轻碰，衣袖擦过柜台边缘。取表时周围声音轻轻退后，突出这一下细小接触。镜头移向家人围坐的饭桌，店堂背景自然过渡为温暖的用餐声：筷子轻碰瓷碗、碗底轻触桌面、衣袖移动，以及极轻、无可辨词句的含笑气息。男子拿起怀表，伸手递向孩子，衣料轻擦，表链随动作轻轻滑动。弦乐和木管增加一点暖意，保持小编制和低音量。旁白（温润微哑，声音更轻，在最后半句前自然停顿）说道：“等它落进孩子手里，我才明白——带走的不是时间，是家。”怀表轻放进孩子张开的掌心，接触柔软、细微，没有坚硬撞击；表链滑落，在表壳边缘留下极轻的一两下金属碰触。成年人的手轻覆孩子掌心后移开，保留皮肤与袖口的细微摩擦。最后配乐以轻柔、安定、略带眷恋的和声持续，尾音自然延展、缓慢衰减。"
      },
      {
        "type": "video_url",
        "video_url": {
          "url": "https://arkdocs.tos-cn-beijing.volces.com/videos/audio-generation/seed-audio-1-5-tav2a-reference-video.mp4"
        },
        "role": "reference_video"
      },
      {
        "type": "audio_url",
        "audio_url": {
          "url": "https://arkdocs.tos-cn-beijing.volces.com/files/audio-generation/seed-audio-1-5-tav2a-reference-audio.wav"
        },
        "role": "reference_audio"
      }
    ],
    "output_format": "wav",
    "audio_config": {
      "sample_rate": 44100,
      "speech_rate": 0,
      "loudness_rate": 0,
      "pitch_rate": 0
    },
    "include": [
      "video_url",
      "subtitles.srt",
      "subtitles.jsonl"
    ],
    "watermark": true
  }'
```

## 音频分轨

输入一段音频并用提示词指定拆分策略，输出人声、音效、背景音乐等最多 6 条音轨。适合二次剪辑、重新混音或后期处理场景。

> **说明**

* > 输出音轨按 `type` 分类：`speaker`（人声）、`sfx`（音效）、`bgm`（背景音）、`composite`（复合轨）。每条分轨附 `description` 字段说明内容。

* > 在提示词中明确要求合并多个音频类别时，模型将这些类别合并为一条复合轨`composite`。未指定合并时，模型仍返回单一类别的音轨。例如，提示词为“请把音频拆分成两轨，人声一轨，音乐和音效一轨”时，则第一条音轨的`type` 返回`speaker`，第二条音轨的 `type` 返回 `composite`。

* > 平台按实际输出音频总时长计费，不按复合轨包含的类别数重复计费。

* > 音频分轨仅支持输入一段待分轨音频，不支持输入音色 ID、图片、视频；不支持输出字幕文件；不支持调节语速、音量、音调。

|输入：文本 |输入：音频 |输出：多条音轨 |
|---|---|---|
|请将这段音频分成三轨：所有人声和说话声一轨；所有背景音乐一轨；所有非音乐类音效一轨。 |[待分轨音频](https://arkdocs.tos-cn-beijing.volces.com/audio/audio-generation/seed-audio-1-5-separate-zh-ac47febb38b0-input.wav)<br> |**人声**<br><br>[人声音轨](https://arkdocs.tos-cn-beijing.volces.com/audio/audio-generation/seed-audio-1-5-separate-zh-ac47febb38b0-speaker.wav)<br><br><br> <br><br>**背景音乐**<br><br>[背景音乐音轨](https://arkdocs.tos-cn-beijing.volces.com/audio/audio-generation/seed-audio-1-5-separate-zh-ac47febb38b0-bgm.wav)<br><br><br> <br><br>**非音乐类音效**<br><br>[非音乐类音效音轨](https://arkdocs.tos-cn-beijing.volces.com/audio/audio-generation/seed-audio-1-5-separate-zh-ac47febb38b0-sfx.wav)<br> |

**Curl**

```Bash
curl https://ark.cn-beijing.volces.com/api/v3/contents/generations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $ARK_API_KEY" \
  -d '{
    "model": "doubao-seed-audio-1-5-261128",
    "content": [
      {
        "type": "text",
        "text": "请将这段音频分成三轨：所有人声和说话声一轨；所有背景音乐一轨；所有非音乐类音效一轨。"
      },
      {
        "type": "audio_url",
        "audio_url": {
          "url": "https://arkdocs.tos-cn-beijing.volces.com/audio/audio-generation/seed-audio-1-5-separate-zh-ac47febb38b0-input.wav"
        },
        "role": "separate_audio"
      }
    ],
    "output_format": "wav",
    "audio_config": {
      "sample_rate": 44100
    },
    "watermark": true
  }'
```

## 视频翻配

输入一段带音轨的视频，模型克隆原说话人的音色、情绪与副语言特征，生成目标语言配音。配音时长匹配画面时间戳，翻配过程仅替换音轨、不修改画面，并支持输出源语言与目标语言字幕。适用于视频出海与多语种本地化场景。

* **支持语种**：支持将中文或英文源视频翻配为 30 个目标语种。翻配时，通过 `dubbing_config.target_language` 指定目标语言，完整清单详见 [多语种支持](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5#language-support)。

* **一键翻配 Seedance 视频**：支持直接翻配 [Doubao Seedance 2.5 系列教程](https://ark.volcengine.com/region:cn-beijing/docs/seedance-2-5) 系列模型生成的视频，复用同一个方舟 API Key，快速生成多语种配音版本。

> **说明**

* > 建议传入带音轨的视频，无音轨输入会导致音色参考缺失，影响最终输出效果。

* > 视频翻配任务生成时长为 10 分钟级，请注意设置对应请求超时时间，避免任务异常中断。

* > 翻配字幕不支持合并回原视频。

* > 视频翻配的主体素材仅支持视频，不支持输入提示词、图片、音频；不支持调节语速、音量、音调。

根据是否已有完成翻译的目标语言字幕，选择以下翻配方式：

* **没有目标语言字幕**：使用 [自动翻译配音](https://docs.volcengine.com/docs/82379/2862262#translate-and-dub)。模型先翻译源视频中的语音，再按译文配音。

* **已有目标语言字幕**：使用 [按目标语言字幕配音](https://docs.volcengine.com/docs/82379/2862262#dub-with-custom-subtitle)。模型跳过翻译，直接按字幕文本和时间轴配音。

### 自动翻译配音

模型自动识别源视频中的中文或英文语音，将原文翻译为指定的目标语言，再按译文配音。该方式支持通过 `dubbing_config.glossaries` 传入术语词或热词列表（最多 20 个词对），保障品牌名、人名等专有名词的翻译与识别准确性。

* **术语词**（`source ≠ target`）：指定翻译对应关系，让模型按此翻译。例如 `方舟` → `Ark`，用于提升翻译准确率。

* **热词**（`source = target`）：提高该词的识别权重。例如 `方舟` → `方舟`，用于提升识别准确率。

|输入：源视频 |输出：翻配视频、音频 |
|---|---|
|[video](https://arkdocs.tos-cn-beijing.volces.com/videos/audio-generation/seed-audio-1-5-dubbing-input-en.mp4)<br> |[video](https://arkdocs.tos-cn-beijing.volces.com/videos/audio-generation/seed-audio-1-5-dubbing-output-fr.mp4)<br><br><br> <br><br>[audio](https://arkdocs.tos-cn-beijing.volces.com/audio/audio-generation/seed-audio-1-5-dubbing-output-fr.wav)<br> |

以下 cURL 示例将英语视频自动翻配为法语视频。

**Curl**

```Bash
curl https://ark.cn-beijing.volces.com/api/v3/contents/generations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $ARK_API_KEY" \
  -d '{
    "model": "doubao-seed-audio-1-5-261128",
    "content": [
      {
        "type": "video_url",
        "video_url": {
          "url": "https://arkdocs.tos-cn-beijing.volces.com/videos/audio-generation/seed-audio-1-5-dubbing-input-en.mp4"
        },
        "role": "dubbing_video"
      }
    ],
    "dubbing_config": {
      "target_language": "fr"
    },
    "output_format": "wav",
    "audio_config": {
      "sample_rate": 44100
    },
    "include": [
      "video_url",
      "subtitles.srt",
      "subtitles.jsonl",
      "subtitles_source.srt",
      "subtitles_source.jsonl"
    ],
    "watermark": true
  }'
```

### 按目标语言字幕配音

通过 `dubbing_config.custom_subtitle` 传入一份目标语言字幕。模型跳过翻译，严格按照字幕文本和时间轴配音，不改写文本、不重排时间轴，也不自动压缩或调整语速。

> **说明**

* > **字幕格式**：仅支持 UTF\-8 编码的 SRT 文件，通过 URL 或 TOS URI 传入，不支持 Base64 编码。

* > **字幕内容**：字幕文本的语种必须与 `dubbing_config.target_language` 一致；每条字幕的结束时间与开始时间之差不得超过 15 秒。

* > **时间轴**：字幕时间戳不能为负数、乱序、重叠或超出视频时长，且每个分句的开始时间必须早于结束时间。

* > **互斥配置**：`custom_subtitle` 与 `glossaries` 不能同时传入。使用自定义字幕时，模型不再执行翻译，因此不支持术语词和热词。

```JSON
{
    "dubbing_config": {
        "target_language": "en",
        "custom_subtitle": {
            "format": "srt",
            "url": "https://example.com/target.srt"
        },
        "dialogue_enhancement": "medium"
    }
}
```

### 配置人声增强

以上两种方式均支持通过 `dubbing_config.dialogue_enhancement` 开启人声增强（无额外计费）。人声增强会在保留背景音乐和环境氛围的前提下压低背景音，使配音人声相对背景更清晰、更突出。

```JSON
{
    "dubbing_config": {
        "target_language": "en",
        "dialogue_enhancement": "medium"
    }
}
```

该参数支持以下档位：

|档位 |效果 |适用素材 |
|---|---|---|
|`off` |不做人声增强，为默认值 |口播、棚拍等人声清晰的素材 |
|`low` |轻度压低背景，背景听感基本不变 |背景音乐略大、环境安静的素材 |
|`medium` |有人声时减弱背景，停顿时恢复背景 |人声与背景音乐或环境声明显竞争的素材 |
|`high` |大幅压低背景，使人声最突出，但不完全移除背景 |街头、展会、活动现场等人声被噪声严重掩盖的素材 |

## 引用固定音色

在多模态参考生音频任务中，Seed Audio 1.5 支持通过音色 ID 引用固定音色。

* **避免重复上传原始音频**：一次配置、多次复用，减少每次请求的素材传输开销。

* **保障音色一致性**：同一 ID 对应同一音色特征，跨请求、跨场景保持稳定，避免长音频或多段拼接时的音色漂移。

Seed Audio 1.5 支持两类音色：

* **预置音色**：平台预置的精品音色，以 speaker ID 唯一标识，引用格式为 `speaker://<SPEAKER_ID>`。

* **自有音色**：通过 Files API 注册的音色文件，以 file ID 唯一标识，引用格式为 `file://<FILE_ID>`。

### 使用预置音色

使用平台预置的精品音色，精品音色详情（speaker ID、试听样例等）请参考 [豆包语音合成模型 2.0 音色列表](https://docs.volcengine.com/docs/DoubaoVoice/Tonelist-1?lang=zh)。

**使用方式**：将挑选好的 `speaker_id` 拼进 `speaker://` 前缀，传入音频生成 API 的 `content.audio_url.url` 字段：

```JSON
{
  "type": "audio_url",
  "audio_url": { "url": "speaker://zh_female_vv_uranus_bigtts" },
  "role": "reference_audio"
}
```

### 使用自有音色

通过 Files API 注册自有音色，再在音频生成 API 请求中引用。

**步骤 1：通过 Files API 注册音色**

调用 Files API 上传自有音频文件，传入 `purpose=voice` 标记文件用于音色注册。

**Curl**

```Bash
curl https://ark.cn-beijing.volces.com/api/v3/files \
  -H "Authorization: Bearer $ARK_API_KEY" \
  -F 'purpose=voice' \
  -F 'model=doubao-seed-audio-1-5-261128' \
  -F 'file=@/Users/xxx/demo/voice_sample.wav' \
  -F 'description=中文青年女性，甜美' \
  -F 'expire_at=-1'
```

> **说明**

* > 账号默认最多注册 1000 个音色文件，同时受全局 20 GB 总容量限制。

* > `purpose=voice` 时，文件仅支持存储至方舟平台默认托管存储空间，不支持用户指定火山引擎 TOS 存储桶。

关键字段：

* `purpose=voice`：固定值，标记文件用于音色注册。

* `model`：必传。取值与 Seed Audio 1.5 的 Model ID 保持一致（`doubao-seed-audio-1-5-261128`）。

* `file`：本地音频文件，格式支持 wav / mp3；单文件 ≤ 15 MB，时长 [2, 30] s。

调用成功后返回标准 File Object，`id` 采用 `file-v-` 前缀，作为后续生成请求的音色引用：

```JSON
{
    "object": "file",
    "id": "file-v-20260825114827-6****",
    "purpose": "voice",
    "model": "doubao-seed-audio-1-5-261128",
    "description": "中文青年女性，甜美",
    "filename": "voice_sample.wav",
    "bytes": 695110,
    "mime_type": "audio/wav",
    "created_at": 1787629707,
    "expire_at": -1,
    "status": "active"
}
```

请妥善保存返回的 `id`，后续查询、删除以及生成请求都使用同一个 `id`。Files API 接口详见 [上传文件](https://ark.volcengine.com/region:cn-beijing/docs/upload-files-api)。

**步骤 2：在音频生成 API 中引用**

将上一步得到的 `id` 拼进 `file://` 前缀，传入 `content.audio_url.url` 字段：

```JSON
{
  "type": "audio_url",
  "audio_url": { "url": "file://file-v-20260825114827-6****" },
  "role": "reference_audio"
}
```

> **说明**

* > 音色文件删除或过期后，对应 `id` 立即失效，生成请求中引用会返回错误。

* > 一次请求中，可同时使用预置音色与自有音色。注意音色也会占用参考音频的额度（音频 + 音色 ≤ 6 段）。

## 输出配置

通过 API 参数控制输出音频的格式、采样率、语音效果参数，以及是否输出成品视频、字幕文件和水印。

```JSON
{
    "output_format": "wav",
    "audio_config": {
        "sample_rate": 44100,
        "speech_rate": 0,
        "loudness_rate": 0,
        "pitch_rate": 0
    },
    "include": [
        "video_url",
        "subtitles.srt",
        "subtitles.jsonl",
        "subtitles_source.srt",
        "subtitles_source.jsonl"
    ],
    "watermark": true
}
```

### 音频格式与采样率

通过以下参数控制输出音频的封装格式和采样率。

* **output_format**：输出音频格式，可选 `wav` / `mp3` / `pcm` / `ogg_opus`，默认 `wav`。

* **audio_config.sample_rate**：输出采样率（Hz）。

   * `wav` / `mp3` / `pcm` 支持 8000 / 16000 / 24000 / 32000 / 44100 / 48000，默认 44100。

   * `ogg_opus` 仅支持 48000。

   ```JSON
   {
       "output_format": "wav",
       "audio_config": {
           "sample_rate": 44100
       }
   }
   ```

### 语速、音量、音调

**文生音频**与**多模态参考生音频**任务，支持在 `audio_config` 中传入以下参数，控制生成语音的语速、音量和音调。

* **speech_rate**：语速，取值越大，语速越快。取值范围 [\-50, 100]。`100` 约为 2 倍速，`-50` 约为 0.5 倍速，默认 `0`（不调整）。

* **loudness_rate**：音量，取值越大，音量越大。取值范围 [\-50, 100]。`100` 约为 2 倍音量，`-50` 约为 0.5 倍音量，默认 `0`。

* **pitch_rate**：音调，取值越大，音调越高。取值范围 [\-12, 12]，默认 `0`。

```JSON
{
    "audio_config": {
        "speech_rate": 0,
        "loudness_rate": 0,
        "pitch_rate": 0
    }
}
```

### 输出成品视频

**视频翻配**与含视频参考的**多模态参考生音频（TV2A / TAV2A）**  任务，可通过 `include.video_url` 同步输出配音后的成品视频；不传该字段时仅输出音频。成品视频格式与输入视频保持一致。

> **注意**

> 输出成品视频时，请勿传入 `audio_config.speech_rate` 调整语速：变速只作用于音频轨道，视频画面仍为原速，会造成音画不同步。

```JSON
{
    "include": ["video_url"]
}
```

### 字幕产物

**文生音频**、**多模态参考生音频**与**视频翻配**任务，支持通过 `include` 指定输出字幕文件。

* **subtitles.srt** / **subtitles.jsonl**：生成语言字幕。

   * 生成场景（文生音频、多模态参考生音频）：SRT 为句级时间戳，JSONL 为字级时间戳。

   * 视频翻配场景：SRT 与 JSONL 均为句级时间戳。

* **subtitles_source.srt** / **subtitles_source.jsonl**：源语言字幕（SRT 与 JSONL 均为句级时间戳），仅视频翻配任务支持。

```JSON
{
    "include": [
        "subtitles.srt",
        "subtitles.jsonl",
        "subtitles_source.srt",
        "subtitles_source.jsonl"
    ]
}
```

### 水印

通过 `watermark` 控制是否在生成音频中添加水印.

* true：在音频结尾添加音频节奏标识。

* false（默认）：不添加水印。

```JSON
{
    "watermark": true
}
```

# 提示词技巧

**生成场景**（文生音频、多模态参考生音频）注意在提示词中写清以下信息：

* **台词内容**：将每个角色的台词完整写入提示词，模型据此生成人声。

* **语言与说话人**：指定使用的语种，以及说话人的性别、年龄、音色等特征。

* **情绪与语速**：说明整体或分句的情绪基调与朗读节奏。

* **音乐与音效**：如需背景音乐或音效，补充风格、情绪与出现时机。

* **多说话人**：多参考音频场景需固定音频顺序，并在提示词中通过「@音频1」「@音频2」等方式引用对应的参考音频，明确各角色的音色来源。

* **视频参考**：TV2A / TAV2A 场景中，提示词直接描述要生成的音频内容即可，不支持用「@视频」等方式在提示词中引用视频，模型会自动读取传入的视频画面。

完整的提示词编写指南及案例详见 [Seed Audio 1.5 提示词指南](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5-prompt-guide)。

# 多语种支持

Seed Audio 1.5 覆盖多语种的生成与翻配。**生成场景**（文生音频、多模态参考生音频）与**视频翻配场景**支持的语种存在差异。

## 生成场景

适用于文生音频与多模态参考生音频。

支持以下 **21** 个语种：

中 `zh`、英 `en`、日 `ja`、韩 `ko`、墨西哥西班牙语 `es-MX`、德 `de`、法 `fr`、巴葡 `pt-BR`、泰 `th`、印尼 `id`、越南 `vi`、马来 `ms`、阿语 `ar`、西班牙西语 `es-ES`、葡葡 `pt-PT`、菲律宾语 `fil`、意大利语 `it`、俄罗斯语 `ru`、荷兰语 `nl`、波兰语 `pl`、土耳其语 `tr`

## 视频翻配场景

支持将 **中 ** **`zh`** 或 **英 ** **`en`** 源视频翻配至以下 30 个目标语种：

中 `zh`、英 `en`、日 `ja`、韩 `ko`、德 `de`、法 `fr`、巴葡 `pt-BR`、泰 `th`、印尼 `id`、越南 `vi`、马来 `ms`、菲律宾语 `fil`、意大利语 `it`、俄罗斯语 `ru`、荷兰语 `nl`、波兰语 `pl`、土耳其语 `tr`、瑞典语 `sv`、西班牙西语 `es-ES`、墨西哥西班牙语 `es-MX`、阿语 `ar`、葡葡 `pt-PT`、芬兰 `fi`、丹麦 `da`、挪威 `no`、捷克 `cs`、匈牙利 `hu`、希腊 `el`、罗马尼亚 `ro`、印度 `hi`

# 使用限制

## 多模态输入

**文本提示词**

* 最长支持 10000 字符，每个汉字、字母、数字或符号计为一个字符，超过部分自动截断。

* 每次请求最多传入 1 条。

> **注意**

* > 暂不支持生成纯音乐，必须在提示词中指定具体台词，否则请求会报错。

* > 模型仅按提示词中指定的台词生成人声，不会自动补写或增加台词。

**音频要求**

* 传入方式：

   * **参考音频**：音频 URL、音频 Base64 编码。

   * **参考音色**：speaker ID（引用 `speaker://<SPEAKER_ID>`）、file ID（通过 Files API 注册后引用 `file://<FILE_ID>`）。

* 格式：wav、mp3。

* 参考生成场景：

   * 单个音频不超过 15 MB；Base64 受请求体 128 MB 限制，仅适合小文件，大体积音频推荐使用 URL 传入。

   * 单个音频时长 [2, 30] s，最多传入 6 段参考音频（含音色 ID），所有音频总时长不超过 180 s。

* 音频分轨场景：

   * 单个音频不超过 90 MB；Base64 受请求体 128 MB 限制，仅适合小文件，大体积音频推荐使用 URL 传入。

   * 单个音频时长 [2, 360] s，仅支持传入 1 段音频。

**图片要求**

* 传入方式：图片 URL、图片 Base64 编码。

* 格式：jpeg、png、webp、bmp、tiff、gif、heic、heif。

* 单张图片尺寸：

   * 宽高比（宽/高）：[0.4, 2.5]

   * 宽高长度（px）：[300, 6000]

* 大小：单张图片不超过 10 MB；Base64 受请求体 128 MB 限制，仅适合小文件，大体积图片推荐使用 URL 传入。

* 图片数量：最多 1 张。

* 图片不能与音频/视频同时传入。

**视频要求**

* 传入方式：视频 URL（HTTP/HTTPS 或 TOS URI）。

* 格式：mp4、mov。

* 分辨率：360p / 480p / 720p / 1080p。

* 时长：单个视频时长 [4, 360] s。

* 单个视频尺寸：

   * 宽高比（宽/高）：[0.4, 2.5]

   * 宽高长度（px）：[300, 6000]

   * 总像素数：[480×360=172800, 2206×946=2086876]，即宽和高的乘积符合 [172800, 2086876] 的区间要求。

* 大小：

   * HTTP/HTTPS URL：单个视频不超过 200 MB。

   * TOS URI：单个视频不超过 1 GB。文件需提前存入同账号、同 Project (和模型推理接入点属于同一 project)下完成授权的 TOS Bucket，详见 [TOS 授权说明](https://ark.volcengine.com/region:cn-beijing/docs/file-api#tos-authorization)。

* 帧率：[12, 60] FPS。

* 视频数量：最多 1 段。

## 保存时间

音频 / 视频 / 字幕 URL：保存 24 小时（超时后无法访问），下载次数上限 100 次，请及时下载或转存。

## 限流说明

同一主账号下，使用同一模型（不区分版本）的请求受到以下限制：

* **同步接口**：最大 RPM 120; 最大并发 5

## 常见问题

### 如何控制生成音频的时长？

不同任务类型的控制方式如下：

* **生成场景（文生音频和多模态参考生音频）** ：在提示词中描述音频总时长，并可指定人声说话的具体时间段。

* **音频分轨**：输出音频时长由输入音频时长决定。

* **视频翻配**：输出音频时长由输入视频时长决定。

输出音频时长上限：

* 文生音频 / 多模态参考生音频 / 视频翻配：单次 ≤ 6 min（`usage.duration_ms` ≤ 360000）。

* 音频分轨：单条音轨 ≤ 6 min，多条音轨累计 ≤ 36 min（`usage.duration_ms` ≤ 2160000）。

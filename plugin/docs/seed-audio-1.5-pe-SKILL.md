# Seed Audio 1.5 · 官方提示词指南（原文）

> 来源：火山方舟官方文档 https://docs.volcengine.com/docs/ark/seed-audio-1-5-prompt-guide
> 抓取方式：该页的 markdown 原文 https://docs.volcengine.com/docs/zh/ark/seed-audio-1-5-prompt-guide.md （2026-12-03）
> 官方还提供同名 Skill `seed-audio-1-5-pe`：`npx --yes skills@latest add "https://arkdocs.tos-cn-beijing.volces.com/skills/" --skill seed-audio-1-5-pe --yes`

---

本文介绍 Seed Audio 1.5 音频生成与音频分轨提示词的编写方法。

* 生成音频时，可直接描述想要的声音，也可写成声音脚本，安排声音的先后、互动与变化；有明确时间要求时，再加入时间轴。

* 拆分音频时，需要写清希望输出的音轨数量、每条音轨保留的声音，以及不同目标之间的边界。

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

## 音频生成场景

### 三种描写粒度

不同的描写粒度对应不同的控制精细度，可根据场景选择：

|**描述粒度分类** |**复杂程度** |**什么时候使用** |**适合场景** |
|---|---|---|---|
|1. **简单描述** |低 |需求简单，只描述"想要什么声音、有什么特点" |短配音、简单背景音 / 环境音 |
|2. **声音脚本** |中 \- 高 |控制"声音如何发展、谁先谁后、怎样互动" |独白、有声书、讲师授课等 |
|3. **时间轴声音脚本** |中 |各种声音具体在什么时间出现、持续或重叠 |精细化调整生成效果 |

#### 简单描述

* **公式参考**：`声音主体` ＋ `听感特征` ＋ `必要限制`

* **说明**：声音主体可以是人声、环境声、音效等。

**文生音频（T2A）示例**：

|**类型** |**输入 prompt** |**生成效果** |
|---|---|---|
|单人短配音 |```text```<br>```只需要人声，无背景音。男老师清晰自然地讲课，语速适中，说话流畅，严格按照如下内容播讲："世界。"```<br> |[01-t2a-single-teacher-out.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/1-simple-description/01-t2a-single-teacher-out.wav)<br> |
|单人配音 |```text```<br>```【录音约束】 只出这一个人的干声：近距离人声，不要配乐、音效、环境声、房间混响、第二个说话人，也不要在开头或结尾留空白。句与句之间只有自然换气，不要留长停顿。```<br>```青年女性，声音年轻柔和，气声偏多，语速平缓，用平静自然的语气连续说完："I've told you before, this is not how we handle things around here. Let me finish what I have to say, and then you can decide for yourself. There is really no need to rush any of this."```<br> |[02-t2a-single-mindful-en-out.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/1-simple-description/02-t2a-single-mindful-en-out.wav)<br> |
|旁白：温暖讲述 |```text```<br>```旁白，音色是成熟女性，声线温暖柔和，吐字清晰，语速舒缓，像在近处轻声讲述一段回忆，讲述道："小时候，夏天很长。长到一个午后，就装得下所有的心事。"人声清晰，混响很少，无背景音乐。```<br> |[03-t2a-narration-warm-out.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/1-simple-description/03-t2a-narration-warm-out.wav)<br> |

**文 + 参考音频 → 音频（TA2A）示例**：

|**类型** |**输入（参考音频 + prompt）**  |**生成效果** |
|---|---|---|
|节目主持配音 |**参考音频**<br><br>[07-ta2a-radio-host-ref.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/1-simple-description/07-ta2a-radio-host-ref.wav)<br><br><br> <br><br>**prompt**<br><br>```text```<br>```男子（中青年男性，播音腔，声音低沉，浑厚，有磁性，沉稳，电台播音风格，@音频1）咬字有力，语调平稳，正式地宣布："最佳流行音乐演唱专辑奖入围的有：某歌手的某专辑、另一位歌手的某专辑、第三位歌手的某专辑。"```<br> |[08-ta2a-radio-host-out.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/1-simple-description/08-ta2a-radio-host-out.wav)<br> |
|短视频口播 |**参考音频**<br><br>[09-ta2a-spanish-news-ref.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/1-simple-description/09-ta2a-spanish-news-ref.wav)<br><br><br> <br><br>**prompt**<br><br>```text```<br>```室内办公环境，人声距离近，无明显混响。讲述者（青年男性，嗓音低沉，声音沉稳，卡斯蒂利亚口音西班牙语，内容创作者或播报员，@音频1）面对镜头，语速稳定适中、语气平稳地介绍道："Las leyes contra la sodomía o leyes 'buggery' son de hace quinientos años, pero hoy protagonizan una polémica judicial en Londres."```<br> |[10-ta2a-spanish-news-out.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/1-simple-description/10-ta2a-spanish-news-out.wav)<br> |

#### 声音脚本

* **公式参考**：`开场声音与环境` ＋ `按顺序发生的人声 / 音效 / 音乐` ＋ `声音之间的衔接变化` ＋ `结尾的收束方式`

* **重点**：把声音之间的时序关系和配合写清楚，音乐音效明确是持续的还是短时的。

* **可套用的 prompt 模板参考**：

> 音频使用场景 / 风格。在〈空间场景〉中，先听见〈开场声音〉，随后〈新的声音或人物台词〉；在〈某句话、动作或声音〉出现时，〈另一种声音〉同时进入，并〈增强、减弱、靠近或远离〉；最后〈人声、音乐和环境声如何结束〉。

**文生音频（T2A）示例**：

|**类型** |**输入 prompt** |**生成效果** |
|---|---|---|
|双人对话，音乐在关键台词后进入 |```text```<br>```影视对话场景。安静的室内，窗外持续传来轻微雨声。先响起几下轻轻的敲门声，随后门被缓缓推开。一位年轻女性略带迟疑地问："你怎么来了？"一位声音低沉、略带沙哑的男性停顿片刻，轻声回答："我怕你还在等。"话音落下后，柔和的钢琴音乐慢慢进入。女性轻轻吸了一口气，声音有些发颤："进来吧。"随后响起关门声。对话期间，音乐和雨声始终保持轻微。```<br> |[11-t2a-scene-rainy-return-out.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/2-sound-script/11-t2a-scene-rainy-return-out.wav)<br> |
|动作场景，人声、音效和音乐交错 |```text```<br>```影视剧风格。空旷的石厅里，先响起缓慢的脚步声，伴随轻微的盔甲碰撞和远处的滴水声。脚步突然停下，一位年轻女性压低声音说道："等等，有东西过来了。"话音刚落，远处传来低沉的咆哮，沉重的撞击声紧接着响起，越来越近。低音弦乐此时缓缓进入，逐渐增强。随后响起拔剑的金属摩擦声，一位中年男性急促地喊："退后！"喊声结束的瞬间，一声猛烈撞击爆发，音乐同时转为强烈的管弦乐。撞击的余响中夹杂碎石落地声，随后音乐迅速减弱，只留下人物急促的呼吸和石厅里的回声，最后自然消散。```<br> |[14-t2a-scene-action-collapse-out.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/2-sound-script/14-t2a-scene-action-collapse-out.wav)<br> |

**文 + 参考音色生音频（TA2A）示例**：

|**类型** |**输入（参考音频 + prompt）**  |**生成效果** |
|---|---|---|
|单人广告配音（指定参考音色） |**参考音频**<br><br>[15-ta2a-ad-lunch-promo-ref.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/2-sound-script/15-ta2a-ad-lunch-promo-ref.wav)<br><br><br> <br><br>**prompt**<br><br>```text```<br>```电视广告场景。音乐开头电吉他融合电贝斯先进入随后加入架子鼓，在架子鼓一串鼓花后结束，节奏紧凑鼓点有颗粒感，风格摇滚，营造出充满活力的氛围。电吉他进入的同时，男子（青年男性，音调偏高，轻微鼻音，热情，有活力，广告宣传风格，@音频1）用充满力量的语调，以典型的促销广告风格大声说道："超值硬核午餐，19 元起！最后一波，即将售罄！"充满紧迫感和说服力。随着话音落下，音乐也以最后的一声架子鼓鼓声收尾。```<br> |[16-ta2a-ad-lunch-promo-out.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/2-sound-script/16-ta2a-ad-lunch-promo-out.wav)<br> |
|双人对话（指定参考音色） |**参考音频 1**<br><br>[17-ta2a-audiobook-family-ref-male.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/2-sound-script/17-ta2a-audiobook-family-ref-male.wav)<br><br><br> <br><br>**参考音频 2**<br><br>[18-ta2a-audiobook-family-ref-female.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/2-sound-script/18-ta2a-audiobook-family-ref-female.wav)<br><br><br> <br><br>**prompt**<br><br>```text```<br>```有声书。旁白（中年男性，嗓音低沉，沙哑，有鼻音，气质沉稳，有声书风格，@音频1）语调平稳地讲述道："顾陌直接抢了顾母要投江的台词。"女子（青年女性，音调稍低，轻微沙哑，有鼻音，柔和，@音频2）表面上满不在乎的语气，实则带着威胁和压迫："没关系啊，咱们一家有福同享，有难同当，大不了一起饿死就是了。"```<br> |[19-ta2a-audiobook-family-out.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/2-sound-script/19-ta2a-audiobook-family-out.wav)<br> |

**文 + 参考音频 + 制作视频 → 音视频直出（TAV2A）示例**：

|**类型** |**输入（参考音频 + prompt）**  |**生成效果** |
|---|---|---|
|故事旁白 + 背景音乐与音效 |**参考音频**<br><br>[参考旁白音频](https://arkdocs.tos-cn-beijing.volces.com/files/audio-generation/seed-audio-1-5-tav2a-reference-audio.wav)<br><br><br> <br><br>**prompt**<br><br>```text```<br>```旁白必须绑定 @音频1，所有旁白台词均使用该参考人物音色。旁白使用 @音频1 的音色，按下文指定的年龄感、语气和节奏演绎。```<br>``````<br>```[0.000s:7.000s]极轻、温暖、克制的钢琴，弦乐与木管纯器乐配乐从开场响起，柔和中低音弦乐持续铺底，单簧管奏出稀疏、带呼吸感的短旋律，音乐微弱可闻。背景是安静柔软的室内底声，指腹擦过旧金属表壳，垂下的表链随手势产生极轻、零散的金属细响。<end_of_timestamp>旁白（@音频1，约40岁的女性，温润自然的女中音，带细微沙哑和松软的气声，咬字清楚，句尾轻轻落下，语气亲近朴实，像在灯下向家人讲旧事）说道：“出发那天，我只带走了一只箱子，和这块表。”双手把怀表轻放在铺着老照片的桌面，发出被纸张缓冲的细小接触声，照片轻擦，表链落下后零星轻响并自然消退。音乐持续铺底，单簧管旋律继续延伸，弦乐和声轻轻收紧。环境自然衔接门外细雨与檐下滴水，年轻男子低头合上怀表，发出清脆的金属碰撞声，将表收进胸前衣襟，传来柔软衣料摩擦和表链滑入衣内的细响，伴随极为轻微的呼吸与衣料声。男子转身走向门外，脚步从室内地面移向门槛，逐渐远去。[7.000s:23.000s]弦乐和声保持轻轻收紧，木管旋律暂时稀疏，音乐连续延伸不中断。脚步与雨声逐渐退到远景，木质店堂的安静底声进入，门外仅有低低的街巷活动声，没有可辨识的交谈。<end_of_timestamp>旁白（低声回望，带一点漂泊后的平静）说道：“过了海，我在陌生的街巷里，带着它过了很多年。”男子把怀表挂到柜台旁的木柱上，表链绷紧，金属挂环与支点轻轻接触，摆动渐止后归于安静。随后手掌移向账本，纸页擦动，拨动算盘，木珠短促、干燥、轻重自然的拨珠声随手指动作清晰出现，背景人物走动与整理物件的声音轻而远。弦乐持续铺底，单簧管短旋律缓缓回归。旁白（温厚，平实中带眷恋）说道：“后来，它陪我开店、成家，也陪我慢慢老去。”年老的男子继续拨动算盘，门外自行车经过时仅有一阵轻微滚轮声掠过并远去。男子停下手、抬头，再伸手取下挂着的怀表；算盘声随动作停止，表链与挂点轻碰，衣袖擦过柜台边缘。取表时周围声音轻轻退后，突出这一下细小接触。镜头移向家人围坐的饭桌，店堂背景自然过渡为温暖的用餐声：筷子轻碰瓷碗、碗底轻触桌面、衣袖移动，以及极轻、无可辨词句的含笑气息。男子拿起怀表，伸手递向孩子，衣料轻擦，表链随动作轻轻滑动。弦乐和木管增加一点暖意，保持小编制和低音量。旁白（温润微哑，声音更轻，在最后半句前自然停顿）说道：“等它落进孩子手里，我才明白——带走的不是时间，是家。”怀表轻放进孩子张开的掌心，接触柔软、细微，没有坚硬撞击；表链滑落，在表壳边缘留下极轻的一两下金属碰触。成年人的手轻覆孩子掌心后移开，保留皮肤与袖口的细微摩擦。最后配乐以轻柔、安定、略带眷恋的和声持续，尾音自然延展、缓慢衰减。```<br> |[video](https://arkdocs.tos-cn-beijing.volces.com/videos/audio-generation/seed-audio-1-5-tav2a-output-video.mp4)<br> |
|多人剧情配音 + 背景音乐与音效 |**参考音频 1：文珊**<br><br>[文珊参考音频](https://arkdocs.tos-cn-beijing.volces.com/files/audio-generation/seed-audio-1-5-space-station-reference-audio-wenshan.wav)<br><br><br> <br><br>**参考音频 2：高谦**<br><br>[高谦参考音频](https://arkdocs.tos-cn-beijing.volces.com/files/audio-generation/seed-audio-1-5-space-station-reference-audio-gaoqian.wav)<br><br><br> <br><br>**prompt**<br><br>```text```<br>```文珊使用 @音频1 的音色，高谦使用 @音频2 的音色。各自按下文的语气和发力方式演绎。指挥人员使用独立女声，经对讲机传出。```<br>``````<br>```整体音质动态范围大，部分高强度撞击声伴有轻微过载失真，整体清晰度尚可。```<br>```全程持续覆盖工业密闭空间的环境底噪，以机械运转的低频嗡鸣为基底，夹杂设备受压产生的细微金属震颤声，声场紧凑厚重，全程作为底层背景声持续存在。```<br>```背景配乐从小调自由节拍的缓慢纯音乐悄然淡入，以弦乐和电子合成器的长音持续铺底，无明显主旋律，低频声响烘托紧张压抑的灾难紧迫感，音量随剧情推进逐步抬升。```<br>```开篇先是一声重型金属结构猛烈冲撞的沉重巨大轰鸣，空间感极强，紧接着传出两声近处金属构件碰撞摩擦的短促哐当声。```<br>```文珊（@音频1）台词前伴随一声急促的喘息，语速偏快，语气急切焦灼地报告：“裂口还在扩。”```<br>```近距手持对讲机传出轻微的电流滋滋杂音。```<br>```指挥人员语速平稳规整，语气极度冷静克制，不带多余情绪，通过通讯设备通报：“三区施压，二十六秒到临界。”```<br>```高谦（@音频2）咬字短促有力，语气果断硬核，充满不容置疑的命令感，下达指令：“放弃旁路，先封主裂口。”```<br>```此前的紧张配乐在指挥人员说完台词后短暂隐入音效。```<br>```背景中先传来一阵持续较短的机械部件运转细碎摩擦声，随后接连响起两声近处声场饱满、冲击力强的沉重金属撞击闷响。```<br>```高谦高声呼喊，语气急切有力，重音落在“给我”二字上索要工具：“封度板，给我！”```<br>```多件重型金属物件接连碰撞、摩擦与撬动，发出一连串对应操作重型金属封板锁扣动作的密集哐当、嘎吱声。```<br>```文珊台词前伴随一声发力后的闷哼，语气慌张急促，音量偏高，带着突发故障的慌乱感紧急通报：“左锁扣卡住了！”```<br>```高谦全程高声命令，语气层层递进愈发激昂，连续下达指令：“手动复位！外环阀已关，给你们五秒”，风明显降低一个层级，通过短暂自然衰减完成，仍保留板缝漏气。五秒抢修窗口内，呼吸声、机械复位声、液压加压声和齿轮咬合声更加清晰。BGM同步收紧，只留下微弱但持续可闻的低频与悬而未决的和声，保持屏住呼吸的张力，全程不静音。高谦粗哑地短吸一口气，集中发力、声嘶力竭地说道：“一起...！推！！！”最后“一起”和“推”几个字嘶哑的嘶吼着全力爆发，重音依次落在“一起”“推”俩处，“推”字发音拖长。```<br>```先是近处金属锁扣部件快速复位的利落咔哒咬合声，随后传来一段金属外环阀转动闭合的沉稳机械摩擦声，最后响起一声近处力道十足、对应锁扣彻底锁死动作的金属撞击声。```<br>```文珊语气带着脱险后的释然与激动，音量偏高，声线微微颤抖，高声宣告：“锁上了！”，尾音后释放出一声紧绷后的长闷哼。```<br>```新的背景配乐以缓慢小调自由节拍的弦乐长音铺展，音区偏高音量克制，紧绷感逐步消解，转向带疲惫感的舒缓氛围，在文珊喊出“锁上了”后缓缓淡入，一直延续到音频片尾。```<br>```指挥人员语气恢复平稳冷静，语速适中，正式通报：“气密回升。”```<br>```文珊连续发出数声悠长沉重的事后喘息声，气息从急促逐渐放缓，呼吸声细节清晰。```<br>```全程伴随的舒缓配乐延续到音频片尾自然结束。```<br> |[video](https://arkdocs.tos-cn-beijing.volces.com/videos/seed-audio-prompt-guide/2-sound-script/24-tva2a-space-station-out.mp4)<br> |

#### 时间轴声音脚本

* 复杂时间线控制（音效与 BGM 出现时机、持续时长、与台词衔接的整条时间线编排）为本版本增强能力。

**参考形式**：

* **形式 1**：在 prompt 中用 `[起始秒:结束秒]` 标注整段时长、台词位置、音效与配乐转场时机。

   ```Plain
   [0.0s:49.5s] 整段伴随着动感且富有节奏感的电子配乐。[0.0s:1.2s] 开头有一声清脆的水花溅起声。小男孩（声线稚嫩、干净，气质纯真）语速平稳舒缓，语气轻快、天真烂漫地描述道：[1.9s:4.9s] "BYD is the big ship that I saw at the pier." …… [13.4s:15.4s] 此时音乐转为更为激昂、充满科技感的快节奏旋律，穿插着相机快门的模拟音效。
   ```

* **形式 2**：整段设定时间轴控制。

   ```Plain
   [整体要求]
   〈用途、整体风格、目标时长〉。只朗读台词，不朗读角色名、时间码和说明文字。
   [Speakers]
   角色A：〈年龄感、声音性别、音色、基本说话特点〉。
   角色B：〈年龄感、声音性别、音色、基本说话特点〉。
   [Timeline]
   00:00-〈结束时间〉 [Background] 〈场景、持续环境声、空间感、远近与音量〉。
   00:00-〈时间点〉 [Music] 〈音乐风格、情绪、乐器、节奏，以及进入或退出方式〉。
   〈起止时间〉 [Sound Effect] 〈声音由什么产生、听起来怎样、远近与变化〉。
   〈起止时间〉 角色A（〈本句情绪、语速、停顿或重音〉）："〈台词〉"
   〈起止时间〉 [Pause] 〈谁停止发声，哪些背景声音继续保留〉。
   〈起止时间〉 角色B（〈本句情绪与表演方式〉）："〈台词〉"
   〈起止时间〉 [Sound Effect] 〈与台词同时发生或衔接发生的音效〉。
   〈起止时间〉 [Music] 〈音乐在此处进入、增强、转变、减弱或停止〉。
   〈起止时间〉 [Ending] 〈最后保留什么声音，各层声音如何收尾〉。
   根据内容继续添加时间段。不涉及的角色或声音类型可以直接删除。
   ```

**文生音频（T2A）示例**：

|**类型** |**输入 prompt** |**生成效果** |
|---|---|---|
|含背景配乐的三人对话时间轴 |```text```<br>```Audio Book/Audio Drama```<br>```[Speakers]```<br>```- Mommy Aden: 30s female, warm, patient, soothing storyteller voice```<br>```- Lily: 8 female, curious, sweet, reading carefully```<br>```- Leo: 14 male, thoughtful, steady, slightly deeper voice```<br>```[Timeline]```<br>```00:00-01:17 [Background] Cozy living room, warm acoustics, extremely quiet noise floor, close-miked.```<br>```00:00-01:17 [Music] Soft, slow-tempo piano with gentle ambient strings, calm and reflective.```<br>```00:00-00:03 Mommy Aden (gentle, settling in): <soft throat clearing> Right, so...```<br>```00:03-00:33 Mommy Aden (calm, storytelling rhythm): We've kind of talked about this already. Satan, who was Lucifer in heaven, was one of the angels. And he used to sing very, very beautifully. But he wanted people to worship him. He got so proud, and because of that pride, he wanted to be like God. He even tried to take over. And what happened? God said, "Get out of here," and cast him out of heaven.```<br>```00:34-00:35 Lily (quietly absorbing): Okay.```<br>```00:36-00:44 Leo (thoughtful, steady): And you know what, Mom? The Bible actually says that pride comes before a fall. That's exactly what happened to him.```<br>```00:44-00:46 <soft paper rustling>```<br>```00:46-00:51 Lily (reading, slightly hesitant): So, this next question is for you, Mommy Aden.```<br>```00:52-00:53 Mommy Aden (warm, encouraging): Okay.```<br>```00:54-00:56 Lily (careful pronunciation): It's from... Tefi?```<br>```00:57-01:03 Lily (curious, finding her rhythm): Did God create demons? If so, why?```<br>```01:04-01:13 Mommy Aden (deliberate, tender): Hmm. God did not create demons, sweetie. <soft breath> God created angels.```<br> |[25-t2a-timeline-multi-role-out.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/3-timeline-script/25-t2a-timeline-multi-role-out.wav)<br> |
|单人配音：控制停顿与情绪变化 |```text```<br>```影视剧单人独白。```<br>```[Speakers]```<br>```女声：青年女性，音色偏低，略带沙哑，情绪克制。```<br>```[Timeline]```<br>```00:00-00:08 [环境音/混音要求] 只有近距离人声，带轻微空旷混响，无环境噪声、无音乐。```<br>```00:00-00:01 女声（压抑情绪）：〈轻轻吸气〉```<br>```00:01-00:03 女声（低声，略带哽咽）："梦还没碎……"```<br>```00:03-00:04 [暂停] 人物停顿，前一句的混响自然衰减。```<br>```00:04-00:07 女声（逐渐坚定，最后两字清楚有力）："人，就不能认输。"```<br>```00:07-00:08 [结尾] 人声停止，混响自然消散。```<br> |[26-t2a-timeline-monologue-out.wav](https://arkdocs.tos-cn-beijing.volces.com/audio/seed-audio-prompt-guide/3-timeline-script/26-t2a-timeline-monologue-out.wav)<br> |

### Prompt 要素描写技巧

#### 角色声音设定

* **描写要点**：要表达清楚"谁在说话，这个声音本身有什么特点"、以及"台词以什么样的情绪和节奏表达"。

* **推荐写法**：`年龄感与声音性别` ＋ `音域高低` ＋ `声音质感` ＋ `辨识特点` ＋ `情绪状态` ＋ `语速`

* **可套用的 prompt 模板参考**：

>    * 中文：〈年龄感与声音性别〉，〈音域〉，音色〈声音质感〉，带有〈辨识特点〉。情绪〈状态或变化〉，以〈语速与停顿方式〉说话。台词："〈内容〉"

>    * English: A 〈perceived age and voice gender〉 voice in a 〈vocal register〉, with a 〈vocal texture〉 tone and 〈distinctive vocal traits〉. Convey 〈emotional state or progression〉, speaking at 〈pace and pause pattern〉. Dialogue: "〈content〉"

* **常用表达词汇**：

|描述角度 |常用中文词汇 |对应英文 |
|---|---|---|
|年龄感与声音性别 |儿童声、青年声、中年声、老年声；男声、女声、中性声音 |child's voice; young adult voice; middle\-aged voice; elderly voice; male voice; female voice; androgynous voice |
|音域高低 |低沉、偏低、中低、中音、中高、偏高、尖锐 |deep, low\-pitched; mid\-to\-low pitched; mid\-range voice; mid\-to\-high pitched; high pitched, piercing |
|声音质感 |浑厚、磁性、饱满、轻盈、质朴、顺滑、轻微沙哑、粗粝、有颗粒感 |deep and full\-bodied; resonant; rich; light; smooth; slightly husky; raspy; gritty |
|辨识特点 |带气声、略带鼻音、轻微气泡音、细微颤音、咬字清晰、发音松弛 |breathy; slightly nasal; light vocal fry; a subtle vocal tremor; crisp articulation; relaxed articulation |
|情绪状态 |平静、温柔、好奇、迟疑、欣喜、悲伤、紧张、愤怒、坚定、克制、漫不经心 |calm; gentle; curious; hesitant; delighted; sad; tense; angry; resolute; restrained; offhand |
|语速 |缓慢、舒缓、正常、稍快、急促；自然停顿、逐渐加快、句尾放慢 |slow; unhurried; normal pace; slightly brisk; hurried; natural pauses; gradually speeding up; slowing at sentence endings |
|节奏与停顿 |均匀平稳、自然停顿、断断续续、连贯紧凑 |steady and even; natural pauses; halting; fluid and tightly paced |
|局部速度变化 |逐渐加快、逐渐放慢、关键句放慢、句尾放慢 |gradually speed up; gradually slow down; slow down for key lines; slow down at sentence endings |

* **典型角色 & 音色描述参考**：

   * **沉稳叙事男声（有声书）** ：30s\-40s，grounded baritone，warm textured，calm and immersive，slow measured pace

   * **反派 / 魔修**：low hoarse，slightly gritty，cold and mocking，restrained hostility

   * **治愈旁白（广告 / 晨间）** ：mid\-20s，fresh clean warm tone，reassuring，moderate steady pace

   * **清冷女主**：cold crisp tone，low breathy，restrained emotion

   * **温柔导师 / 冥想引导**：slow grounded pace，soft warm，sincere and peaceful

* **避坑规则**：

   * 不要写抽象词：「好听」「高级」（对模型无效）

   * 必须写：年龄段 + 声线厚度 + 情绪 + 语速

   * 剧情对话一定要加情绪标签：tense / weary / mocking / breathless / steady

#### 台词与非语言人声

* **描写要点**：写明需要说出的内容，以及叹气、轻笑、呼吸等人声动作；同时区分台词和表演说明。

* **推荐写法**：`具体台词` ＋ `人声动作与出现时机` ＋ `朗读范围`

* **常用表达词汇**：

|描述角度 |常用中文 |对应英文 |
|---|---|---|
|台词内容 |说道："……"；问道："……"；旁白："……" |says, "…"; asks, "…"; narration: "…" |
|呼吸 |轻轻吸气、缓缓呼气、深呼吸、急促喘息 |a soft inhale; a slow exhale; a deep breath; rapid panting |
|笑声 |轻笑、忍不住笑、放声大笑 |a soft chuckle; an involuntary laugh; hearty laughter |
|悲伤与叹息 |轻轻叹气、抽泣、压抑的哭声 |a soft sigh; sobbing; muffled crying |
|其他人声动作 |轻轻清嗓、惊讶地倒吸气、发力低吼、痛苦闷哼 |soft throat clearing; a gasp of surprise; a grunt of effort; a muffled groan of pain |
|出现时机 |开口前、说话间、停顿时、话音落下后 |before speaking; during speech; during a pause; after the line |
|朗读范围 |只朗读引号内台词；旁白与台词均需朗读；不朗读角色名和说明文字 |speak only the quoted dialogue; read both narration and dialogue; do not read speaker labels or directions aloud |

> 简单配音可以只写声音特点、说话方式和台词；需要细致表演时，再增加局部重音、情绪转变与人声动作。多人场景中，先分别设定角色声音，再为每句台词补充表演要求。

#### 环境与音效

* **描写要点**：场景描述决定音频「沉浸感」，是 Seed Audio 区别于普通 TTS 的关键。

* **推荐写法**：`场景与空间` ＋ `声源与动作` ＋ `声音质感` ＋ `远近与强弱` ＋ `出现时机与变化`

> 描述持续背景时，重点写环境和持续状态；描述具体音效时，重点写动作和触发时机。不必每次填满所有要素。

* **常用表达词汇**：

|描述角度 |常用中文 |对应英文 |
|---|---|---|
|场景与空间 |狭小室内、开阔户外、空旷大厅、轻微混响、悠长回响 |a small enclosed room; an open outdoor space; a vast hall; subtle reverb; long reverberation |
|声源与动作 |持续雨声、远处车流、人群低语、脚步靠近、衣物摩擦、金属碰撞、纸张翻动 |steady rain; distant traffic; crowd murmur; approaching footsteps; clothing rustle; metallic clinks; paper rustling |
|声音质感 |清脆、沉闷、尖锐、柔和、厚重、细碎、有颗粒感 |crisp; dull; sharp; soft; heavy and resonant; faint and scattered; gritty |
|远近与强弱 |近处清晰、远处模糊、轻微、突出、隔墙低闷、由远及近 |close and clear; distant and indistinct; faint; prominent; muffled through a wall; approaching from a distance |
|出现时机与变化 |贯穿全程、偶尔出现、连续两声、说话期间、话音刚落、逐渐增强、缓缓淡出 |throughout the scene; occasional; two consecutive sounds; during speech; immediately after the line; gradually intensifying; slowly fading out |

* **两种典型写法 / 搭配建议**：

|典型类型 |描述重点 |常用中文表达 |对应英文表达 |
|---|---|---|---|
|环境氛围声（Ambience） |持续或反复存在的背景声音，建立场景、氛围与远近层次。 |安静的房间底噪；轻柔风声；持续雨声；模糊的人群低语；远处街道车流；稀疏的远处鸟鸣；远处低沉雷声；远处海浪声。 |quiet room tone; soft wind ambience; steady rainfall; indistinct crowd murmur; distant street traffic; sparse bird calls in the distance; distant rumbling thunder; distant ocean waves |
|动作与事件音效（Action & Event Sound Effects，含 Foley 拟音） |具体动作或事件产生的声音，交代声音质感、发生时机与变化。 |踩过积雪的轻微脚步声；细碎的衣物摩擦声；水滴落地声；两声轻微金属碰撞；添入木柴时突然响起的噼啪声；轻轻翻动纸张；门锁转动声。 |soft footsteps crunching through snow; subtle clothing rustle; water droplets hitting the floor; two light metallic clinks; a sudden crackle as a log is added to the fire; gentle paper rustling; the sound of a lock turning |

* 按场景需要选择背景声与事件音效，写清出现时机和音量主次；

* 一段场景只写 3～5 个音效（多了杂乱）；必须包含 1 个环境氛围声 + 2 个动作 / 事件音效；打斗 / 剧情场景加 echo / tense air / spiritual hum 氛围。

#### BGM 背景音乐

以下写法用于人声场景中的背景配乐。目前不支持单独生成纯音乐，背景配乐不支持人声歌唱。

* **推荐写法**：`用途与风格` ＋ `情绪氛围` ＋ `乐器与编配` ＋ `速度与节奏` ＋ `进入与发展` ＋ `音量关系与收尾`

* **常用表达词汇**：

|描述角度 |常用中文 |对应英文 |
|---|---|---|
|用途与风格 |对话铺底、片头音乐、电影管弦乐、原声民谣、轻爵士、氛围电子 |dialogue underscore; opening theme; cinematic orchestral; acoustic folk; light jazz; ambient electronic |
|情绪氛围 |温暖舒缓、轻松明快、忧伤怀旧、神秘不安、恢弘激昂 |warm and soothing; light and upbeat; melancholic and nostalgic; mysterious and unsettling; grand and triumphant |
|乐器与编配 |钢琴主奏、弦乐铺底、铜管重音、轻量打击乐、合成器长音、纯器乐 |piano lead; a string bed; brass accents; light percussion; sustained synth pads; instrumental only |
|速度与节奏 |慢速、适中、快速、稳定脉冲、自由节奏、约72 BPM、四四拍 |slow; moderate; fast; a steady pulse; free rhythm; around 72 BPM; 4/4 time |
|进入与发展 |开场进入、台词后进入、逐层加入、逐渐增强、推向高潮 |enter at the opening; enter after the dialogue; build in layers; gradually swell; rise to a climax |
|音量关系与收尾 |低于人声、轻柔铺底、对白时减弱、突然停止、自然收束、缓缓淡出 |below the voice; a soft underscore; soften during dialogue; stop abruptly; resolve naturally; slowly fade out |

* **各赛道参考**：

   * 有声书悬疑：low strings + faint wooden flute, slow and suspenseful

   * 晨间广告 / 治愈：warm acoustic guitar, bright clean and relaxing, soft lo\-fi tone

   * 修仙 / 打斗：deep cinematic strings + sparse drum hits, rising tension, dramatic

   * 游戏酒馆 / 轻松：lively fiddle and light percussion, warm casual tavern vibe

   * 冥想 / 教育：minimal airy pad, slow, calm and spacious, no heavy rhythm

* **强制规范**：所有剧情 / 广告必须写 **low volume under voice / secondary to dialogue**（人声优先、音乐垫底）；纯旁白不用强节奏鼓点；15 秒短广告只写单一乐器，不叠加复杂编曲。

#### 更多技巧

想要让人声台词的表演更细腻、更自然，除了描述角色的性别、年龄、声线、口音和语气，还可以通过标点符号帮助模型理解台词的停顿和表演细节。

## 音频分轨场景

音频分轨任务根据提示词从一段合轨音频中提取目标声音。提示词越明确，越有助于减少声音遗漏、错误归类或不同音轨之间的声音串入。每次任务最多输出 6 条音轨。

### 通用规则

#### 将长音频切成短片段

分轨任务支持最长 6 分钟的参考音频。为获得更好的分轨效果，建议将较长音频切成 45～60 秒的片段，逐段处理。

#### 使用可听见的特征

模型根据输入音频中的声音判断分轨目标，无法依据衣着、颜色、外貌、画面位置或未发声的角色识别声源。描述人声时，应使用性别、年龄段、音高、音色、口音或说过的台词；描述音效时，应使用材质、动作和声音质感。

**示例对比**：

| **✅推荐** | **❌不推荐** |
|---|---|
|把嗓音低沉的中年男性的语音提取为一条音轨。 |提取穿蓝色西装的男人的语音。 |

#### 明确音轨数量与边界

按照「一个目标对应一条音轨」的方式，说明需要几条音轨以及每条音轨保留什么。`所有人声`、`所有音效` 等宽泛目标默认会合并为一条音轨；如需分别输出，应逐条编号并明确边界。

**示例对比**：

|**粗分示例** |**细分示例** |
|---|---|
|请导出 3 条音轨：第 1 条为人声独白，第 2 条为背景音乐，第 3 条为所有音效。 |请把音频分成 6 条音轨：①角色 A 的台词，包含喘息和咳嗽；②角色 B 的台词；③雨声；④刀剑的金属劈砍和撞击声；⑤马叫声和马蹄声；⑥背景音乐。 |

#### 正向定义分轨目标

先说明每条音轨需要保留什么，再按需补充排除项。不要只描述需要去掉的声音，否则无法确定剩余声音应如何组合。

**示例对比**：

| **✅推荐** | **❌不推荐** |
|---|---|
|把年轻男性的全部台词提取为一条音轨，不要包含背景音乐和转场音效。 |给我去掉背景音乐和雨声后的音频。 |

### 人声提取

#### 简单人声场景

当场景中只有一个说话人，或几个说话人的声学特征明显不同（例如一男一女，或成年男性与幼童）时，简单的性别或年龄段提示词即可稳定生效。

**示例**：

* **男声和女声拆分**："把这段吵架的两个人分开：女生一轨、男生一轨；如果有背景音乐，就再单独给一条音轨，没有就不用。"

* **成人和儿童拆分**："把成年男性的声音导出单独的一轨、孩子的声音导出一轨、背景配乐导出一轨。"

* **合并同性别人声**："把所有的男性人声生成一轨，女性声音生成一轨。"

#### 复杂人声场景

当音频中有 3 个及以上说话人、多个声音相近的同性别说话人，或存在动画配音、变声等情况时，不要只依赖年龄段或角色身份区分目标。

同一个说话人在情绪、音量或录音通道变化时，可能被识别为不同说话人；音高或音色相近的不同说话人，也可能被误认为同一个说话人。引用准确的台词有助于定位目标。

应提供目标说话人说过的全部台词，或至少引用 1～2 句有辨识度的原话。如果多人快速交替说话或声音非常相近，可提供目标说话人在片段不同位置说过的 2～3 句台词。

> 从长音频中提取指定说话人时，必须提供目标说话人的全部台词，否则容易混入其他声源。上面的少量台词定位方式不能替代这一要求。

**示例对比**：

| **✅推荐** | **❌不推荐** |
|---|---|
|把说过「Oh, yes. I like that」的角色的全部台词提取为一条人声音轨，另一个角色的台词提取为另一条人声音轨。 |把年轻男性放在第 1 条音轨，中年男性放在第 2 条音轨。 |

> **多句定位示例**：把说过「你给我闭嘴！」「他根本就不是您孙子！」「亲子鉴定报告我都做了！」的说话人的全部台词提取为一条音轨。

#### 逐句指定目标说话人

如果只需要某个说话人的台词，应逐句列出目标原话，并明确只保留列出的台词。「把所有人声和讲话声放在同一条音轨」会合并所有说话人的声音，无法表达提取指定说话人的目标。

**逐句指定示例**：

```text
把说出以下原话的男声提取到一条音轨，只保留列出的台词：
“Al Hafiz”；
“Bye bye”；
“Okay”；
“Salam alaikum”；
“Okay, so we have to put it in the bag, I think”；
“Uh, we'll take out a few and we'll give it away”；
“Okay, look at this bread”；
“Salam alaikum”；
“This is what, naan?”；
“And this one?”；
“What is inside?”；
“Okay, let's take one of these”。
```

### 音乐提取

描述音乐音轨时，应明确是否保留演唱或其他人声。只写「背景音乐一条音轨」通常表示提取纯器乐背景音乐；如果希望保留歌曲中的演唱，需要显式说明。

* **纯背景音乐**：只把紧张悬疑的背景配乐提取为一条音轨，不要包含人声。

* **音乐包含演唱**：男声口白一条音轨，老年女性人声一条音轨，整段背景音乐一条音轨，其中包含男声演唱部分。

* **合并指定声音**：把男性说话人的人声和背景音乐合并为一条音轨，不要包含女性人声。

* **按大类合并**：将音频拆分为两条音轨，人声一条，音乐和音效合并为一条。

### 音效与环境声提取

#### 具体描述目标

只需要某一种声音时，应直接说明具体目标。`环境音`、`动作声` 等宽泛描述可能包含多种声音；仅当你希望将全部非音乐类音效合并时，才使用「所有音效」。

**示例对比**：

| **✅推荐** | **❌不推荐** |
|---|---|
|只把雨声提取为一条音轨，不要包含人声和背景音乐。 |把环境音提取为一条音轨。 |

#### 描述声学动作与质感

不要只写视觉物体或场景名称。将声源或材质与动作、声音质感组合起来，有助于模型定位实际可听见的声音。

**示例对比**：

| **✅推荐：描述声学动作与质感** | **❌不推荐：仅描述物体或场景** |
|---|---|
|刀剑的金属劈砍和撞击声，或拔剑时的金属摩擦声 |刀或剑的声音 |
|液体倒入杯中的咕嘟声，或玻璃杯清脆的碰撞声 |杯子或水的声音 |
|类似唱片刮擦的尖锐转场声 |转场声 |
|巨石滚动产生的低沉轰鸣声 |洞穴或灾难声 |
|球鞋摩擦地板产生的尖锐吱响 |球员在场上移动的声音 |
|木质或塑料玩具叮当碰撞的声音 |玩具的声音 |

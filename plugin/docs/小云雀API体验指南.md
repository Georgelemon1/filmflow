# 小云雀 API 体验指南

小云雀API是一个面向工作流/AGENT的工具包，轻松使用小云雀相关的API生成能力

1. 让你的 工作流/AGENT 从此获取创作能力，自动使用你的小云雀账号在任意环境进行生成任务；

2. 通过API，在任意工作流中嵌入小云雀生成工具

*以下所有API用法都推荐让你的AGENT帮忙处理，当然你也可以让 AGENT 直接阅读这个文档～ *

更新日志（Update）

**更新方式：登录**[小云雀Web官网](https://xyq.jianying.com/home?tab_name=home)，顶部【CLI/API】\- 【API】

【v1\.0\.6｜2026\-09\-21】

- 新增：支持MiniMax\-H3 / MiniMax\-H3\-Max / wan3\.0 / happyhorse\-1\.1模型

【v1\.0\.5｜2026\-09\-07】

- 新增：支持**积分余额查询 API**

【v1\.0\.4｜2026\-07\-31】

- 新增：支持**Seedance\_2\.5模型**

【v1\.0\.3｜2026\-06\-29】

- 新增：支持**沉浸式短片API**

【v1\.0\.2｜2026\-06\-23】

- 新增：响应出参区分**视频结果和图片结果**

【v1\.0\.1｜2026\-06\-22】

- 新增：支持**Seedance 2\.0 mini模型**

【v1\.0\.0｜2026\-06\-15】

- 新增：支持营销视频API的生成和结果轮询

## 一、申请Access Key

1. **登录**[小云雀Web官网](https://xyq.jianying.com/home?tab_name=home)

2. **点击顶部【CLI/API】\- 【API】**

3. **新建秘钥**

4. **复制秘钥**

---

## 二、核心API用法

### 文件上传

说明：文件上传接口使用 multipart/form\-data，单次仅支持上传一个文件。

认证信息通过请求头注入，不放在 multipart body 中。

##### HTTP 请求头

|字段|类型|必填|说明|
|---|---|---|---|
|Authorization|string|是|Bearer \<Access Key\>|
|Content\-Type|string|是|multipart/form\-data; boundary=\.\.\.，由 multipart writer 自动生成。|
|Accept|string|是|application/json。|

##### HTTP 请求体 multipart/form\-data

|字段|类型|必填|说明|
|---|---|---|---|
|file|file|是|文件内容。Content\-Disposition 中 name 固定为 file。|

##### 输入示例

```Bash
curl -X POST 'https://xyq.jianying.com/api/biz/v1/skill/upload_file' \
  -H 'Authorization: Bearer <Access Key>' \
  -H 'Accept: application/json' \
  -F 'file=@./example.png;type=image/png'
```

##### HTTP 响应出参

|字段|类型|说明|
|---|---|---|
|ret|string|服务端返回码。成功时 ret 等于 0，否则按失败处理。|
|errmsg|string|错误信息，ret 非 0 时用于展示失败原因。|
|svr\_time|int64|服务端时间戳。|
|log\_id|string|服务端日志 ID，用于排查问题。|
|data\.pippit\_asset\_id|string|上传后得到小云雀资产 ID，在提交视频任务时传入。|

##### 输出示例

```JSON
{
  "ret": "0",
  "errmsg": "",
  "svr_time": 1718000000,
  "log_id": "202406101200000000000000000000000000",
  "data": {
    "pippit_asset_id": "asset_123"
  }
}
```

### 生成营销视频

说明：生成营销视频接口使用 application/json 提交任务，认证信息通过请求头注入。

请求中的 message 需要传入自然语言创作指令。接口提交成功后返回 run/thread 信息，视频产物通过“结果查询”接口继续轮询获取。

##### HTTP 请求头

|字段|类型|必填|说明|
|---|---|---|---|
|Authorization|string|是|Bearer \<Access Key\>|
|Content\-Type|string|是|application/json|
|Accept|string|是|application/json|

##### HTTP 请求体 application/json

|字段|类型|必填|说明|
|---|---|---|---|
|message|string|是|营销视频生成指令，不能为空。|
|asset\_ids|array\<string\>|否|素材 ID 列表，传入“文件上传”接口返回的 data\.pippit\_asset\_id。|
|general\_agent\_settings<br>|object|是|通用生成设置。未传时不附加设置块，按默认生成策略执行。|
|thread\_id|string|否|复用已有营销视频会话。未传时服务端自动生成 marketing\_\<uuid\>。|

##### general\_agent\_settings 字段

|字段|类型|必填|说明|
|---|---|---|---|
|ratio|int32|否|画幅比例枚举：<br>- 2=16:9<br>- 3=9:16<br>- 4=4:3<br>- 5=3:4<br>- 6=1:1|
|video\_model|string|否|偏好的生视频模型：<br>VIP模型<br>- seedance2\.0\_fast\_vision<br>- seedance2\.0\_vision<br>- Seedance\_2\.0\_mini<br>非VIP模型<br>- Seedance\_2\.0\_mini\_lite|
|duration\_start|int32|否|期望视频时长下限，单位秒。|
|duration\_end|int32|否|期望视频时长上限，单位秒；精确时长可与 duration\_start 传同一数值。|
|show\_subtitle|bool|否|是否展示字幕。|
|video\_resolution|string|否|视频分辨率偏好，例如 480p、720p、1080p。<br>**1080p目前仅支持seedance2\.0\_vision模型**|

##### 输入示例

```Bash
curl -X POST 'https://xyq.jianying.com/api/biz/v1/agent/submit_marketing_run' \
  -H 'Authorization: Bearer <Access Key>' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{
    "message": "基于上传的商品图生成一条适合社媒投放的品牌种草短视频，突出轻薄、防水和通勤场景",
    "asset_ids": ["asset_123"],
    "general_agent_settings": {
      "ratio": 3,
      "duration_start": 15,
      "duration_end": 20,
      "show_subtitle": true,
      "video_model": "seedance2.0_fast_vision",
      "video_resolution": "720p"
    }
  }'
```

##### HTTP 响应出参

|字段|类型|说明|
|---|---|---|
|ret|string|服务端返回码。成功时 ret 等于 0，否则按失败处理。|
|errmsg|string|错误信息，ret 非 0 时用于展示失败原因。|
|svr\_time|int64|服务端时间戳。|
|log\_id|string|服务端日志 ID，用于排查问题。|
|data\.run|object|提交成功后创建的 Run 信息。|
|data\.run\.run\_id|string|任务 ID，后续查询结果时使用。|
|data\.run\.thread\_id|string|会话 ID，后续查询结果或继续同一会话时使用。|
|data\.run\.state|int64|任务状态:<br>- 1=已创建<br>- 2=处理中<br>- 3=成功<br>- 4=失败<br>- 5=已取消|
|data\.web\_thread\_link|string|网页端会话链接。|

##### 输出示例

```JSON
{
  "ret": "0",
  "errmsg": "",
  "svr_time": 1718000000,
  "log_id": "202406101200000000000000000000000000",
  "data": {
    "run": {
      "run_id": "marketing_cc09b0a5-e620-4223-9da4-03b2ed317733",
      "thread_id": "marketing_fdace6d0-639f-4b40-b26e-c3022759aa88",
      "state": 1
    },
    "web_thread_link": "https://www.pippit.com/agent/thread/marketing_fdace6d0-639f-4b40-b26e-c3022759aa88"
  }
}
```

### 生成沉浸式短片视频

说明：生成营销视频接口使用 application/json 提交任务，认证信息通过请求头注入。

请求中的 message 需要传入自然语言创作指令。接口提交成功后返回 run/thread 信息，视频产物通过“结果查询”接口继续轮询获取。

##### HTTP 请求头

|字段|类型|必填|说明|
|---|---|---|---|
|Authorization|string|是|Bearer \<Access Key\>|
|Content\-Type|string|是|application/json|
|Accept|string|是|application/json|

##### HTTP 请求体 application/json

|字段|类型|必填|说明|
|---|---|---|---|
|message|string|是|沉浸式短片视频生成指令，不能为空。|
|asset\_ids|array\<string\>|否|素材 ID 列表，传入“文件上传”接口返回的 data\.pippit\_asset\_id。|
|video\_part\_tool\_param<br>|object|是|沉浸式短片参数|
|thread\_id|string|否|复用已有营销视频会话。未传时服务端自动生成 marketing\_\<uuid\>。|
|agent\_name|string|是|固定传入`pippit_video_part_agent`|

##### video\_part\_tool\_param 字段

|字段|类型|必填|说明|
|---|---|---|---|
|ratio|string|否|画幅比例枚举：<br>- 16:9<br>- 9:16<br>- 4:3<br>- 3:4<br>- 1:1|
|prompt|string|是|沉浸式短片视频生成指令，不能为空，与`message`保持一致。|
|model|string|是|偏好的生视频模型：<br>VIP模型<br>- seedance2\.0\_fast\_vision<br>- seedance2\.0\_vision<br>- Seedance\_2\.0\_mini<br>- Seedance\_2\.5<br>- MiniMax\-H3<br>- MiniMax\-H3\-Max<br>- wan3\.0<br>- happyhorse\-1\.1<br>非VIP模型<br>- Seedance\_2\.0\_mini\_lite|
|generate\_type|int64|否|使用`首尾帧`模式，传入`1`|
|duration\_sec|int32|是|期望的视频时长，单位秒。|
|resolution|string|否|视频分辨率偏好，例如 480p、720p、1080p。<br>**1080p目前仅支持seedance2\.0\_vision模型**|
|images|\[\]object|否|参考图片列表。<br>```Bash<br>[<br>    {<br>        "pippit_asset_id": "图片素材 ID ，传入“文件上传”接口返回的 data.pippit_asset_id"<br>    }<br>]<br>```|
|videos|\[\]object|否|参考视频列表。<br>```Bash<br>[<br>    {<br>        "pippit_asset_id": "图片素材 ID ，传入“文件上传”接口返回的 data.pippit_asset_id"<br>    }<br>]<br>```|
|audios|\[\]object|否|参考音频列表。<br>```Bash<br>[<br>    {<br>        "pippit_asset_id": "图片素材 ID ，传入“文件上传”接口返回的 data.pippit_asset_id"<br>    }<br>]<br>```|

##### 输入示例

```Bash
curl -X POST "https://xyq.jianying.com/api/biz/v1/skill/submit_run" \
  -H 'Authorization: Bearer <Access Key>' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{
    "message": "基于参考图做个视频",
    "agent_name": "pippit_video_part_agent",
    "asset_ids": ["asset_123","asset_456"],
    "video_part_tool_param": {
      "model": "Seedance_2.0_mini",
      "duration_sec": 10,
      "ratio": "16:9",
      "prompt": "基于参考图做个视频",
      "resolution": "480p",
      "generate_type": 1, // 1=使用首尾帧模式；不传=默认模式
      "images": [
          {
            "pippit_asset_id": "asset_123"
          },{
            "pippit_asset_id": "asset_456"
          }
      ]
   }
 }'
```

##### HTTP 响应出参

|字段|类型|说明|
|---|---|---|
|ret|string|服务端返回码。成功时 ret 等于 0，否则按失败处理。|
|errmsg|string|错误信息，ret 非 0 时用于展示失败原因。|
|svr\_time|int64|服务端时间戳。|
|log\_id|string|服务端日志 ID，用于排查问题。|
|data\.run|object|提交成功后创建的 Run 信息。|
|data\.run\.run\_id|string|任务 ID，后续查询结果时使用。|
|data\.run\.thread\_id|string|会话 ID，后续查询结果或继续同一会话时使用。|
|data\.run\.state|int64|任务状态:<br>- 1=已创建<br>- 2=处理中<br>- 3=成功<br>- 4=失败<br>- 5=已取消|
|data\.web\_thread\_link|string|网页端会话链接。|

##### 输出示例

```JSON
{
  "ret": "0",
  "errmsg": "",
  "svr_time": 1718000000,
  "log_id": "202406101200000000000000000000000000",
  "data": {
    "run": {
      "run_id": "marketing_cc09b0a5-e620-4223-9da4-03b2ed317733",
      "thread_id": "marketing_fdace6d0-639f-4b40-b26e-c3022759aa88",
      "state": 1
    },
    "web_thread_link": "https://www.pippit.com/agent/thread/marketing_fdace6d0-639f-4b40-b26e-c3022759aa88"
  }
}
```

### 结果查询

说明：结果查询接口使用 application/json，通过 submit\_marketing\_run / submit\_run 返回的 thread\_id 和 run\_id 查询视频生成进度与结果。

当 run\_state 为完成时，video\_urls 返回可下载的视频链接；任务未完成时 video\_urls 为空，可继续轮询；任务失败或取消时返回 fail\_reason。

##### HTTP 请求头

|字段|类型|必填|说明|
|---|---|---|---|
|Authorization|string|是|Bearer \<Access Key\>|
|Content\-Type|string|是|application/json|
|Accept|string|是|application/json|

##### HTTP 请求体 application/json

|字段|类型|必填|说明|
|---|---|---|---|
|thread\_id|string|是|会话 ID，取自“生成营销视频”接口响应中的 data\.run\.thread\_id。|
|run\_id|string|是|任务 ID，取自“生成营销视频”接口响应中的 data\.run\.run\_id。|

##### run\_state 说明

任务状态:

- 1=已创建

- 2=处理中

- 3=成功

- 4=失败

- 5=已取消

##### 输入示例

```Bash
curl -X POST 'https://xyq.jianying.com/api/biz/v1/agent/query_generate_video_result' \
  -H 'Authorization: Bearer <Access Key>' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{
    "thread_id": "{提交任务时返回的thread_id}",
    "run_id": "{提交任务时返回的run_id}"
  }'
```

##### HTTP 响应出参

|字段|类型|必填|说明|
|---|---|---|---|
|ret|string|是|服务端返回码。成功时 ret 等于 0，否则按失败处理。|
|errmsg|string|否|错误信息，ret 非 0 时用于展示失败原因。|
|svr\_time|int64|否|服务端时间戳。|
|log\_id|string|否|服务端日志 ID，用于排查问题。|
|data\.thread\_id|string|是|本次查询的会话 ID。|
|data\.run\_id|string|是|本次查询的任务 ID。|
|data\.run\_state|string|是|任务状态，见 run\_state 说明。|
|data\.video\_urls|array\<string\>|否|视频下载链接列表。仅任务成功完成且服务端解析到视频产物时返回非空列表。|
|data\.image\_urls|array\<string\>|否|图片下载链接列表。仅任务成功完成且服务端解析到视频产物时返回非空列表。|
|data\.fail\_reason|object|否|失败或取消时的原因信息：<br>```Bash<br>{<br>    "code": {int},<br>    "message": {string},<br>}<br>```|

##### 输出示例

```JSON
{
  "ret": "0",
  "errmsg": "",
  "svr_time": 1718000000,
  "log_id": "202406101200000000000000000000000000",
  "data": {
    "thread_id": "marketing_fdace6d0-639f-4b40-b26e-c3022759aa88",
    "run_id": "marketing_cc09b0a5-e620-4223-9da4-03b2ed317733",
    "run_state": 3,
    "video_urls": [
      "https://example.com/generated-video.mp4"
    ],
    "image_urls": [
      "https://example.com/img.jpg"
    ]
  }
}
```

### 查询积分余额

说明：积分余额查询接口使用 application/json，通过 Authorization 请求头中的 Access Key 识别用户，请求体无业务字段。

接口返回当前用户的有效积分余额，仅执行查询，不会增加或扣减积分。

##### HTTP 请求头

|字段|类型|必填|说明|
|---|---|---|---|
|Authorization|string|是|Bearer \<Access Key\>|
|Content\-Type|string|是|application/json|
|Accept|string|是|application/json|

##### HTTP 请求体 application/json

无业务字段，传入空 JSON 对象。

```JSON
{}
```

##### 输入示例

```Bash
curl -X POST 'https://xyq.jianying.com/api/biz/v1/skill/get_credit_balance' \
  -H 'Authorization: Bearer <Access Key>' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{}'
```

##### HTTP 响应出参

|字段|类型|必填|说明|
|---|---|---|---|
|ret|string|是|服务端返回码。成功时 ret 等于 0，否则按失败处理。|
|errmsg|string|否|错误信息，ret 非 0 时用于展示失败原因。|
|svr\_time|string|否|服务端时间戳，以字符串形式返回。|
|log\_id|string|否|服务端日志 ID，用于排查问题。|
|data\.total\_remain\_amount|string（int64）|否|有效积分余额，数字以字符串形式返回；成功时包含该字段，零余额返回 "0"。|

##### 输出示例

```JSON
{
  "ret": "0",
  "errmsg": "",
  "svr_time": "1788753600",
  "log_id": "202609071200000000000000000000000000",
  "data": {
    "total_remain_amount": "123"
  }
}
```

## 四、常见问题（FAQ）

### 是否有传参说明 / 错误码说明

[小云雀API错误码说明](https://bytedance.larkoffice.com/wiki/NnBSwkIEJiarTikQL6NcbhPpnxh)

> （注：部分内容由豆包工作 AI 生成）

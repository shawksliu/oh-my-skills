---
name: web-image-generator
description: 用于明确指定 Gemini 或 ChatGPT 网页生图的请求，或显式调用 $web-image-generator 时。可上传参考附件、生成图片和按对话 ID 续图。
---

# 网页生图

在本技能的 `scripts/` 目录下用 `bash.exe` 运行 `node generate.mjs`。使用 Node.js 22+ 和已安装的 Chrome 或 Edge。缺少依赖时在该目录运行 `npm ci`。

- `--platform gemini` 或 `--platform chatgpt` 选择平台。省略时使用 [`scripts/image-generator.config.json`](scripts/image-generator.config.json) 的默认值。给出对话网址时，按域名选平台，取 `/app/` 或 `/c/` 后的 ID。
- 位置参数依次为提示词、保存路径、可选对话 ID。每份附件用一个 `--attach`。从用户工作目录解析附件和保存位置为绝对路径。未给保存位置时，用用户工作目录下的 `output/generated-image`。
- 先直接执行生图命令。只有标准错误提示「未检测到 Gemini 登录」或「未检测到 ChatGPT 登录」，才运行对应平台的 `node generate.mjs --platform <平台> --login`。等用户手动登录并关闭窗口后，用原参数重试一次。

```bash
node generate.mjs --platform gemini --attach 'C:/work/参考图.png' -- '参考附件画一只蓝色纸船' 'C:/work/output/纸船'
```

执行后读取 `image_path` 和 `conversation_id`，确认文件存在，再返回图片链接和对话 ID。若失败且已分配 ID，先检查原对话再决定是否重试。网页改版时检查 [`scripts/generate.mjs`](scripts/generate.mjs) 顶部的 `PLATFORMS` 定位规则。

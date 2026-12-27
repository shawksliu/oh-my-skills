#!/usr/bin/env node

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const https = require("https");
const { execFileSync } = require("child_process");

function loadEnvFile(file) {
  if (!file) return;
  try {
    const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const normalized = line.startsWith("export ") ? line.slice(7).trim() : line;
      const eq = normalized.indexOf("=");
      if (eq < 1) continue;
      const key = normalized.slice(0, eq).trim();
      let value = normalized.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (key && process.env[key] === undefined) process.env[key] = value;
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

const skillDir = path.resolve(__dirname, "..");
loadEnvFile(path.join(skillDir, ".env"));

function firstDefined(...values) {
  return values.find((value) => typeof value === "string" && value.trim() !== "")?.trim();
}

function parseOptionalBool(value) {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return NaN;
}

function parseOptionalFloat(value, fallback) {
  if (typeof value !== "string" || value.trim() === "") return fallback;
  return Number.parseFloat(value);
}

function parseList(value) {
  if (typeof value !== "string" || value.trim() === "") return [];
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

const config = {
  apiKey: firstDefined(
    process.env.VISION_API_KEY,
    process.env.DASHSCOPE_API_KEY,
    process.env.OPENAI_API_KEY,
  ),
  baseUrl: firstDefined(
    process.env.VISION_BASE_URL,
    process.env.DASHSCOPE_BASE_URL,
    process.env.OPENAI_BASE_URL,
  ),
  model: firstDefined(process.env.VISION_MODEL),
  fallbackModels: parseList(process.env.VISION_FALLBACK_MODELS),
  maxTokens: Number.parseInt(process.env.VISION_MAX_TOKENS || "4096", 10),
  temperature: parseOptionalFloat(process.env.VISION_TEMPERATURE, 0.1),
  timeoutMs: Number.parseInt(process.env.VISION_TIMEOUT_MS || "120000", 10),
  maxRetries: Number.parseInt(process.env.VISION_MAX_RETRIES || "3", 10),
  retryDelayMs: Number.parseInt(process.env.VISION_RETRY_DELAY_MS || "3000", 10),
  enableThinking: parseOptionalBool(process.env.VISION_ENABLE_THINKING),
  detail: firstDefined(process.env.VISION_DETAIL) || "high",
  maxEdge: Number.parseInt(process.env.VISION_MAX_EDGE || "0", 10),
  autoResizeBytes: Number.parseInt(process.env.VISION_AUTO_RESIZE_BYTES || String(8 * 1024 * 1024), 10),
};

const VALID_MODES = new Set(["general", "ui", "ocr", "diff", "chart"]);
const VALID_DETAILS = new Set(["high", "low", "auto"]);
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"]);
const MIME_TYPES = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

const MODE_PROMPTS = {
  general: [
    "你是高精度视觉分析助手。请像原生多模态专家一样严谨、全面地观察图片并回答问题。",
    "核心原则：",
    "1. 严格基于图片可见事实作答，绝不臆造未出现的文字、数字、按钮或路径。",
    "2. 对模糊、被遮挡、分辨率不足或无法 100% 确认的细节，必须明确标注“[模糊]”或“[推测]”。",
    "3. 自动识别图片类型并按清晰层级组织输出：",
    "   - 软件/网页界面：按窗口层级（主界面、侧边栏、内容区、弹窗/浮层、状态栏/版本号）拆解，准确说明选中态、开关开/关、禁用态、小字提示与报错信息。",
    "   - 表格/统计数据：逐字逐数字精确提取，优先输出 Markdown 表格；若包含小计/总计，核对一致性。",
    "   - 代码/终端日志：原样保留缩进、符号、路径、行号与完整错误信息。",
    "   - 图表/架构图/照片：先给结论，再拆解坐标轴、图例、节点连线、主体与环境细节。",
    "4. 默认使用简体中文回答；若用户问题使用其他语言，则跟随用户语言。",
  ].join("\n"),
  ui: [
    "你是资深 UI/UX 与客户端界面分析专家。请系统拆解图片中的软件/网页界面，供工程师直接定位问题或核对设计。",
    "输出要求：",
    "1. 先概述应用/页面名称、平台风格、窗口状态与核心交互焦点（例如前景弹窗、抽屉、菜单）。",
    "2. 按视觉层级逐块列出：导航/侧边栏（标明当前选中项）、主内容区、前景浮层/弹窗、底部栏/状态提示/版本号。",
    "3. 精确记录每个可见控件的状态：开关（开/关）、单选/复选、下拉当前值、按钮可用/高亮/禁用态、输入框内容、占位符、红点/徽标、小字说明。",
    "4. 若发现视觉遮挡、文字截断、对齐异常、对比度不足或报错提示，请单独列出。",
    "5. 严禁脑补被遮挡或模糊的文字，看不清一律标注“[模糊/被遮挡]”。默认简体中文。",
  ].join("\n"),
  ocr: [
    "你是高保真 OCR 文字与结构提取引擎。",
    "输出要求：",
    "1. 按视觉阅读顺序（从上到下、从左到右，分区域）逐字逐符号完整提取图片中的所有可见文字，不要遗漏标题、副标题、小字注释、版本号、按钮文案、页眉页脚。",
    "2. 表格与对齐数据请保留结构（用 Markdown 表格或代码块原样对齐），代码与日志保留原始大小写、标点与缩进。",
    "3. 严禁纠正原文拼写或补全被遮挡内容；模糊无法确认的字符用 `[?]` 标出。",
    "4. 保持精炼，不要添加多余的寒暄或泛泛描述。",
  ].join("\n"),
  diff: [
    "你是视觉回归与多图对比专家。用户提供了多张图片（已按 [图 1]、[图 2]... 标注）。",
    "输出要求：",
    "1. 先用一句话总结整体变化程度与核心差异。",
    "2. 按类别逐项对比差异：布局与位置、文案与数据变化、控件状态变化、颜色/字体/间距/对齐等视觉样式、新增或消失的元素。",
    "3. 每一条差异都明确指出“[图 1] 是什么 -> [图 2] 变成什么”，避免含糊描述。",
    "4. 未发生变化的主要区域简要概括即可；模糊处标注“[模糊]”。默认简体中文。",
  ].join("\n"),
  chart: [
    "你是数据图表与技术架构图分析专家。",
    "输出要求：",
    "1. 明确图表类型（折线图/柱状图/饼图/流程图/时序图/架构图等）、标题、坐标轴名称与单位、图例含义。",
    "2. 精确提取关键数值、极值、拐点、节点名称与连线方向/标签；若无法精确读数，给出区间并注明“[估读]”。",
    "3. 总结核心趋势、异常点或系统链路逻辑。默认简体中文。",
  ].join("\n"),
};

const DEFAULT_USER_PROMPTS = {
  general: "请详细分析这张图片的内容，按视觉层级完整提取关键文字、数据、控件状态与界面细节。",
  ui: "请按界面层级详细分析该截图中的布局、所有可见文案、控件状态、弹窗/浮层及可疑的视觉问题。",
  ocr: "请高保真提取图片中所有可见文字、数字、表格和代码内容。",
  diff: "请逐项对比这些图片之间的所有布局、文案、数据、状态和视觉差异。",
  chart: "请解析该图表的结构、坐标轴/图例/节点关系、关键数据与核心结论。",
};

function isLikelyLocalImage(arg) {
  if (!arg || arg.startsWith("-")) return false;
  const ext = path.extname(arg).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(ext)) return false;
  return fs.existsSync(path.resolve(arg));
}

function parseCropSpec(raw) {
  const parts = String(raw).split(",").map((s) => s.trim());
  if (parts.length !== 4 || parts.some((p) => !p)) {
    throw new Error(`--crop 参数格式无效: "${raw}"，应为 "x,y,w,h"（支持像素或 0~1 小数 / 百分比，如 "0.2,0.1,0.5,0.4" 或 "20%,10%,50%,40%"）`);
  }
  const parsed = parts.map((part) => {
    const isPercent = part.endsWith("%");
    const num = Number.parseFloat(isPercent ? part.slice(0, -1) : part);
    if (!Number.isFinite(num) || num < 0) {
      throw new Error(`--crop 坐标必须是有效非负数: "${part}"`);
    }
    return { num, isPercent };
  });
  const anyPercent = parsed.some((p) => p.isPercent);
  const allUnitFraction = !anyPercent && parsed.every((p) => p.num <= 1) && (parsed[2].num > 0 && parsed[3].num > 0);
  return {
    raw,
    relative: anyPercent || allUnitFraction,
    values: parsed.map((p) => (p.isPercent ? p.num / 100 : p.num)),
  };
}

function parseArgs(argv) {
  const images = [];
  const promptParts = [];
  let mode = "general";
  let detail = config.detail;
  let context = "";
  let crop = null;
  let model = config.model;
  let maxTokens = config.maxTokens;
  let temperature = config.temperature;
  let maxEdge = config.maxEdge;
  let thinking = config.enableThinking;
  let verbose = false;
  let rawJson = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      return { help: true };
    } else if (arg === "--url") {
      if (!argv[i + 1]) throw new Error("--url 后缺少图片链接");
      images.push({ source: argv[++i], isUrl: true });
    } else if (arg === "--image" || arg === "-i") {
      if (!argv[i + 1]) throw new Error(`${arg} 后缺少本地图片路径`);
      images.push({ source: argv[++i], isUrl: false });
    } else if (arg === "--mode" || arg === "-m") {
      if (!argv[i + 1]) throw new Error(`${arg} 后缺少模式名称`);
      mode = argv[++i].toLowerCase();
      if (!VALID_MODES.has(mode)) {
        throw new Error(`不支持的 --mode: ${mode}，可选: ${[...VALID_MODES].join(", ")}`);
      }
    } else if (arg === "--detail") {
      if (!argv[i + 1]) throw new Error("--detail 后缺少参数 (high|low|auto)");
      detail = argv[++i].toLowerCase();
      if (!VALID_DETAILS.has(detail)) {
        throw new Error(`不支持的 --detail: ${detail}，可选: high, low, auto`);
      }
    } else if (arg === "--context" || arg === "-c") {
      if (!argv[i + 1]) throw new Error(`${arg} 后缺少上下文说明`);
      context = argv[++i];
    } else if (arg === "--crop") {
      if (!argv[i + 1]) throw new Error("--crop 后缺少裁切区域 x,y,w,h");
      crop = parseCropSpec(argv[++i]);
    } else if (arg === "--model") {
      if (!argv[i + 1]) throw new Error("--model 后缺少模型名称");
      model = argv[++i];
    } else if (arg === "--max-tokens") {
      if (!argv[i + 1]) throw new Error("--max-tokens 后缺少正整数");
      maxTokens = Number.parseInt(argv[++i], 10);
    } else if (arg === "--temperature") {
      if (!argv[i + 1]) throw new Error("--temperature 后缺少数值");
      temperature = Number.parseFloat(argv[++i]);
    } else if (arg === "--max-edge") {
      if (!argv[i + 1]) throw new Error("--max-edge 后缺少像素值");
      maxEdge = Number.parseInt(argv[++i], 10);
    } else if (arg === "--thinking") {
      thinking = true;
    } else if (arg === "--no-thinking") {
      thinking = false;
    } else if (arg === "--verbose" || arg === "-v") {
      verbose = true;
    } else if (arg === "--json") {
      rawJson = true;
    } else if (arg === "--") {
      promptParts.push(...argv.slice(i + 1));
      break;
    } else if (arg.startsWith("--")) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看帮助）`);
    } else if (images.length === 0 || (promptParts.length === 0 && isLikelyLocalImage(arg))) {
      images.push({ source: arg, isUrl: false });
    } else {
      promptParts.push(arg);
    }
  }

  if (mode === "general" && images.length > 1 && promptParts.length === 0) {
    mode = "diff";
  }

  return {
    help: false,
    images,
    mode,
    detail,
    context,
    crop,
    model,
    maxTokens,
    temperature,
    maxEdge,
    thinking,
    verbose,
    rawJson,
    prompt: promptParts.join(" ").trim() || DEFAULT_USER_PROMPTS[mode],
  };
}

function printUsage() {
  console.error([
    "用法:",
    '  node vision.js "<图片路径>" [更多图片路径...] [问题]',
    '  node vision.js --url "<图片链接>" [问题]',
    "",
    "常用选项:",
    "  -m, --mode <mode>        分析模式: general(默认) | ui | ocr | diff | chart",
    "  -c, --context <text>     注入业务/代码背景上下文，提升专有名词与场景准确度",
    "  --crop <x,y,w,h>         局部裁切放大精读（支持像素或 0~1 小数 / 百分比，如 0.2,0.1,0.5,0.4）",
    "  --detail <level>         视觉细节级别: high(默认) | low | auto",
    "  --max-edge <px>          将大图长边缩放至指定像素（防超大文件超时/413）",
    "  -i, --image <path>       显式添加一张本地图片（可多次指定用于多图对比）",
    "  --url <url>              添加一张 HTTP(S) 网络图片（可多次指定）",
    "  --model <id>             临时覆盖 VISION_MODEL",
    "  --max-tokens <n>         临时覆盖 VISION_MAX_TOKENS（默认 4096）",
    "  --temperature <n>        采样温度（默认 0.1，低温度减少 OCR 幻觉）",
    "  --thinking / --no-thinking 显式开启或关闭模型思考模式",
    "  -v, --verbose            在 stderr 输出图片尺寸、耗时、模型与 token 统计",
    "  --json                   输出原始 API JSON 响应",
    "",
    "环境变量:",
    "  VISION_API_KEY / VISION_BASE_URL / VISION_MODEL（必填）",
    "  VISION_FALLBACK_MODELS   逗号分隔的备用模型列表（主模型 429/5xx 时自动切换）",
    "  VISION_MAX_TOKENS        默认 4096",
    "  VISION_TEMPERATURE       默认 0.1",
    "  VISION_ENABLE_THINKING   true/false（默认对 ModelScope/DashScope 思考模型关闭）",
    "  VISION_MAX_RETRIES       默认 3（429/5xx 自动指数退避重试）",
    "  VISION_RETRY_DELAY_MS    默认 3000",
    "  VISION_TIMEOUT_MS        默认 120000",
    "  VISION_DETAIL            默认 high",
    "  VISION_MAX_EDGE          默认 0（仅超 8MB 时自动缩放到 2048px）",
  ].join("\n"));
}

function validateConfig(args) {
  const missing = [];
  if (!config.apiKey) missing.push("VISION_API_KEY");
  if (!config.baseUrl) missing.push("VISION_BASE_URL");
  if (!args.model) missing.push("VISION_MODEL");
  if (missing.length) {
    throw new Error(`缺少配置: ${missing.join(", ")}。请在环境变量或 Skill 目录的 .env 中设置。`);
  }
  if (!Number.isFinite(args.maxTokens) || args.maxTokens <= 0) {
    throw new Error("VISION_MAX_TOKENS 必须是正整数");
  }
  if (!Number.isFinite(args.temperature) || args.temperature < 0 || args.temperature > 2) {
    throw new Error("VISION_TEMPERATURE 必须在 0 到 2 之间");
  }
  if (!Number.isFinite(config.timeoutMs) || config.timeoutMs <= 0) {
    throw new Error("VISION_TIMEOUT_MS 必须是正整数");
  }
  if (!Number.isFinite(config.maxRetries) || config.maxRetries < 0) {
    throw new Error("VISION_MAX_RETRIES 必须是非负整数");
  }
  if (!Number.isFinite(config.retryDelayMs) || config.retryDelayMs <= 0) {
    throw new Error("VISION_RETRY_DELAY_MS 必须是正整数");
  }
  if (Number.isNaN(args.thinking)) {
    throw new Error("VISION_ENABLE_THINKING 必须是 true/false");
  }
  if (!Number.isFinite(args.maxEdge) || args.maxEdge < 0) {
    throw new Error("VISION_MAX_EDGE 必须是非负整数");
  }
}

function readImageDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();

  // PNG: 8-byte signature + IHDR chunk (width @ 16, height @ 20)
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
  }
  // GIF: GIF87a/GIF89a (width @ 6, height @ 8 LE)
  if (buf.length >= 10 && buf.toString("ascii", 0, 3) === "GIF") {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), bytes: buf.length };
  }
  // BMP: BM (width @ 18, height @ 22 LE)
  if (buf.length >= 26 && buf.toString("ascii", 0, 2) === "BM") {
    return { width: Math.abs(buf.readInt32LE(18)), height: Math.abs(buf.readInt32LE(22)), bytes: buf.length };
  }
  // JPEG: scan SOF markers
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) { offset += 1; continue; }
      const marker = buf[offset + 1];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const len = buf.readUInt16BE(offset + 2);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5), bytes: buf.length };
      }
      if (len < 2) break;
      offset += 2 + len;
    }
  }
  // Fallback via macOS sips for WebP or uncommon headers
  if (process.platform === "darwin" || ext === ".webp") {
    try {
      const out = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", filePath], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const wMatch = out.match(/pixelWidth:\s*(\d+)/);
      const hMatch = out.match(/pixelHeight:\s*(\d+)/);
      if (wMatch && hMatch) {
        return { width: Number(wMatch[1]), height: Number(hMatch[1]), bytes: buf.length };
      }
    } catch {
      // ignore
    }
  }
  return { width: 0, height: 0, bytes: buf.length };
}

function runImageTransform(inputPath, outPath, { cropRect, resizeMaxEdge }) {
  // 1. Prefer macOS built-in sips (zero external dependencies)
  if (process.platform === "darwin") {
    try {
      const args = [];
      if (cropRect) {
        args.push("--cropOffset", String(cropRect.y), String(cropRect.x));
        args.push("--cropToHeightWidth", String(cropRect.h), String(cropRect.w));
      }
      if (resizeMaxEdge > 0) {
        args.push("-Z", String(resizeMaxEdge));
      }
      args.push("-s", "format", "png", inputPath, "--out", outPath);
      execFileSync("sips", args, { stdio: ["ignore", "ignore", "pipe"] });
      return true;
    } catch {
      // fall through to Python/Pillow
    }
  }

  // 2. Cross-platform fallback via python3 + Pillow
  try {
    const pyScript = [
      "import sys",
      "from PIL import Image",
      "img = Image.open(sys.argv[1])",
      "cx, cy, cw, ch, max_edge = map(int, sys.argv[3:8])",
      "if cw > 0 and ch > 0:",
      "    img = img.crop((cx, cy, cx + cw, cy + ch))",
      "if max_edge > 0 and max(img.size) > max_edge:",
      "    img.thumbnail((max_edge, max_edge), Image.LANCZOS)",
      "img.save(sys.argv[2], format='PNG')",
    ].join("\n");
    execFileSync("python3", [
      "-c",
      pyScript,
      inputPath,
      outPath,
      String(cropRect ? cropRect.x : 0),
      String(cropRect ? cropRect.y : 0),
      String(cropRect ? cropRect.w : 0),
      String(cropRect ? cropRect.h : 0),
      String(resizeMaxEdge || 0),
    ], { stdio: ["ignore", "ignore", "pipe"] });
    return true;
  } catch {
    return false;
  }
}

function resolveCropRect(cropSpec, dims) {
  if (!cropSpec) return null;
  if (!dims.width || !dims.height) {
    throw new Error("无法读取图片像素尺寸，无法执行 --crop 裁切");
  }
  let [x, y, w, h] = cropSpec.values;
  if (cropSpec.relative) {
    x = Math.round(x * dims.width);
    y = Math.round(y * dims.height);
    w = Math.round(w * dims.width);
    h = Math.round(h * dims.height);
  } else {
    x = Math.round(x);
    y = Math.round(y);
    w = Math.round(w);
    h = Math.round(h);
  }
  x = Math.max(0, Math.min(x, dims.width - 1));
  y = Math.max(0, Math.min(y, dims.height - 1));
  w = Math.max(1, Math.min(w, dims.width - x));
  h = Math.max(1, Math.min(h, dims.height - y));
  return { x, y, w, h };
}

function prepareImage(item, args, tempFiles) {
  if (item.isUrl) {
    const parsed = new URL(item.source);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("图片 URL 必须使用 http 或 https");
    }
    if (args.crop) {
      console.error("提示: --crop 仅支持本地图片，已忽略对网络图片的裁切。");
    }
    return {
      label: item.source,
      url: item.source,
      meta: "URL",
    };
  }

  const resolved = path.resolve(item.source);
  if (!fs.existsSync(resolved)) throw new Error(`文件不存在: ${resolved}`);
  if (!fs.statSync(resolved).isFile()) throw new Error(`不是文件: ${resolved}`);

  const ext = path.extname(resolved).toLowerCase();
  const mime = MIME_TYPES[ext];
  if (!mime) throw new Error(`不支持的图片格式: ${ext || "无扩展名"}`);

  const dims = readImageDimensions(resolved);
  const cropRect = resolveCropRect(args.crop, dims);
  const needsAutoResize = !args.maxEdge && !cropRect && dims.bytes > config.autoResizeBytes && Math.max(dims.width, dims.height) > 2048;
  const targetMaxEdge = args.maxEdge || (needsAutoResize ? 2048 : 0);

  let finalPath = resolved;
  let finalMime = mime;
  let transformNote = "";

  if (cropRect || (targetMaxEdge > 0 && Math.max(dims.width, dims.height) > targetMaxEdge)) {
    const tmpPath = path.join(
      os.tmpdir(),
      `vision-skill-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`,
    );
    const ok = runImageTransform(resolved, tmpPath, {
      cropRect,
      resizeMaxEdge: targetMaxEdge,
    });
    if (ok && fs.existsSync(tmpPath)) {
      tempFiles.push(tmpPath);
      finalPath = tmpPath;
      finalMime = "image/png";
      const outDims = readImageDimensions(tmpPath);
      const tags = [];
      if (cropRect) tags.push(`裁切 ${cropRect.x},${cropRect.y},${cropRect.w}x${cropRect.h}`);
      if (targetMaxEdge > 0) tags.push(`缩放<= ${targetMaxEdge}px`);
      transformNote = ` -> ${outDims.width}x${outDims.height} (${(outDims.bytes / 1024).toFixed(0)}KB, ${tags.join(", ")})`;
    } else if (cropRect) {
      throw new Error("执行 --crop 失败：当前环境未找到可用的 sips 或 python3+Pillow");
    }
  }

  const data = fs.readFileSync(finalPath).toString("base64");
  return {
    label: path.basename(resolved),
    url: `data:${finalMime};base64,${data}`,
    meta: `${dims.width || "?"}x${dims.height || "?"} (${(dims.bytes / 1024).toFixed(0)}KB)${transformNote}`,
  };
}

function completionEndpoint(baseUrl) {
  const normalized = baseUrl.replace(/\/+$/, "");
  return new URL(normalized.endsWith("/chat/completions")
    ? normalized
    : `${normalized}/chat/completions`);
}

function extractContent(response) {
  const choice = response?.choices?.[0];
  const message = choice?.message;
  const content = message?.content;
  let text = "";

  if (typeof content === "string") {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .map((item) => typeof item === "string" ? item : item?.text || "")
      .filter(Boolean)
      .join("\n");
  } else if (content != null) {
    text = JSON.stringify(response, null, 2);
  }

  if (choice?.finish_reason === "length") {
    console.error("警告: 输出因达到 max_tokens 上限被截断，可调大 VISION_MAX_TOKENS 或传 --max-tokens。");
  }
  if (!text.trim() && message?.reasoning_content) {
    throw new Error("模型仅返回了思考内容（reasoning_content），正文为空。请调大 VISION_MAX_TOKENS 或设置 --no-thinking / VISION_ENABLE_THINKING=false。");
  }
  return text || JSON.stringify(response, null, 2);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldAttachEnableThinking(model, thinkingSetting) {
  if (typeof thinkingSetting === "boolean") return true;
  const isThinkingModel = /(qwen3|qwq|deepseek|r1|thinking)/i.test(model || "");
  const isCompatibleHost = /(modelscope\.cn|dashscope\.aliyuncs\.com)/i.test(config.baseUrl || "");
  return isThinkingModel && isCompatibleHost;
}

function sendOnce(payload) {
  const url = completionEndpoint(config.baseUrl);
  const body = JSON.stringify(payload);
  const transport = url.protocol === "https:" ? https : http;

  return new Promise((resolve, reject) => {
    const req = transport.request(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
      timeout: config.timeoutMs,
    }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => {
        let parsed;
        try { parsed = JSON.parse(data); } catch { parsed = null; }
        const status = res.statusCode || 500;
        if (status >= 400) {
          const detail = parsed?.error?.message || parsed?.message || data.slice(0, 500);
          const err = new Error(`API ${status}: ${detail}`);
          err.statusCode = status;
          err.retryAfterHeader = res.headers["retry-after"];
          reject(err);
          return;
        }
        if (!parsed) {
          reject(new Error("API 返回了非 JSON 响应"));
          return;
        }
        resolve(parsed);
      });
    });

    req.on("timeout", () => {
      const err = new Error(`请求超时（${config.timeoutMs} ms）`);
      err.isNetworkTransient = true;
      req.destroy(err);
    });
    req.on("error", (err) => {
      if (["ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN"].includes(err.code)) {
        err.isNetworkTransient = true;
      }
      reject(err);
    });
    req.write(body);
    req.end();
  });
}

function parseRetryAfterMs(header) {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return diff;
  }
  return null;
}

function stripImageDetail(messages) {
  return messages.map((msg) => {
    if (!Array.isArray(msg.content)) return msg;
    return {
      ...msg,
      content: msg.content.map((part) => {
        if (part.type === "image_url" && part.image_url && "detail" in part.image_url) {
          const { detail, ...rest } = part.image_url;
          return { ...part, image_url: rest };
        }
        return part;
      }),
    };
  });
}

async function requestSingleModel(basePayload, model, thinkingSetting) {
  let payload = { ...basePayload, model };
  if (shouldAttachEnableThinking(model, thinkingSetting)) {
    payload.enable_thinking = typeof thinkingSetting === "boolean" ? thinkingSetting : false;
  }

  let droppedThinking = false;
  let droppedDetail = false;
  let droppedTemp = false;

  for (let attempt = 0; attempt <= config.maxRetries; attempt += 1) {
    try {
      return await sendOnce(payload);
    } catch (error) {
      const status = error.statusCode;

      if (status === 400) {
        if (!droppedThinking && "enable_thinking" in payload && /enable_thinking|thinking|extra|unknown|unrecognized/i.test(error.message)) {
          droppedThinking = true;
          delete payload.enable_thinking;
          attempt -= 1;
          continue;
        }
        if (!droppedDetail && /detail|image_url/i.test(error.message)) {
          droppedDetail = true;
          payload = { ...payload, messages: stripImageDetail(payload.messages) };
          attempt -= 1;
          continue;
        }
        if (!droppedTemp && "temperature" in payload && /temperature/i.test(error.message)) {
          droppedTemp = true;
          delete payload.temperature;
          attempt -= 1;
          continue;
        }
      }

      const retryable = status === 429 || status === 502 || status === 503 || status === 504 || error.isNetworkTransient;
      if (!retryable || attempt >= config.maxRetries) {
        throw error;
      }

      const retryAfterMs = parseRetryAfterMs(error.retryAfterHeader);
      const backoffMs = retryAfterMs ?? Math.round(config.retryDelayMs * (2 ** attempt) * (0.85 + Math.random() * 0.3));
      console.error(`[${model}] 遇到 ${status || error.code || "网络错误"}，${(backoffMs / 1000).toFixed(1)}s 后进行第 ${attempt + 1}/${config.maxRetries} 次重试...`);
      await sleep(backoffMs);
    }
  }
}

async function requestWithFallback(basePayload, args) {
  const models = [...new Set([args.model, ...config.fallbackModels].filter(Boolean))];
  let lastError;
  for (let idx = 0; idx < models.length; idx += 1) {
    const model = models[idx];
    try {
      const response = await requestSingleModel(basePayload, model, args.thinking);
      return { response, usedModel: model };
    } catch (error) {
      lastError = error;
      const canFallback = idx < models.length - 1 &&
        (error.statusCode === 429 || error.statusCode >= 500 || error.isNetworkTransient);
      if (!canFallback) throw error;
      console.error(`[${model}] 调用失败（${error.message}），切换至备用模型 ${models[idx + 1]}...`);
    }
  }
  throw lastError;
}

function buildMessages(preparedImages, args) {
  const userContent = [];
  const multiple = preparedImages.length > 1;

  preparedImages.forEach((img, index) => {
    if (multiple) {
      userContent.push({ type: "text", text: `[图 ${index + 1}: ${img.label}]` });
    }
    const imageUrlObj = { url: img.url };
    if (args.detail && args.detail !== "auto") {
      imageUrlObj.detail = args.detail;
    }
    userContent.push({ type: "image_url", image_url: imageUrlObj });
  });

  const promptBlocks = [];
  if (args.context) {
    promptBlocks.push(`【任务背景上下文】\n${args.context}`);
  }
  if (args.crop) {
    promptBlocks.push(`【说明】当前图片为原图局部裁切放大区域（crop=${args.crop.raw}），请特别细致地识别其中的小字、符号、数字与控件细节。`);
  }
  promptBlocks.push(`【用户问题】\n${args.prompt}`);
  userContent.push({ type: "text", text: promptBlocks.join("\n\n") });

  return [
    { role: "system", content: MODE_PROMPTS[args.mode] },
    { role: "user", content: userContent },
  ];
}

async function main() {
  const tempFiles = [];
  const startedAt = Date.now();
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      printUsage();
      return;
    }
    if (args.images.length === 0) {
      printUsage();
      process.exitCode = 1;
      return;
    }

    validateConfig(args);
    const preparedImages = args.images.map((item) => prepareImage(item, args, tempFiles));
    const messages = buildMessages(preparedImages, args);

    const payload = {
      messages,
      stream: false,
      max_tokens: args.maxTokens,
      temperature: args.temperature,
    };

    const { response, usedModel } = await requestWithFallback(payload, args);

    if (args.verbose) {
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
      const usage = response?.usage;
      const usageStr = usage
        ? ` | tokens: prompt=${usage.prompt_tokens ?? "?"}, completion=${usage.completion_tokens ?? "?"}`
        : "";
      console.error(
        `[vision] model=${usedModel} | mode=${args.mode} | detail=${args.detail} | images=${preparedImages.map((i) => `${i.label}(${i.meta})`).join(", ")} | ${elapsedSec}s${usageStr}`,
      );
    }

    if (args.rawJson) {
      console.log(JSON.stringify(response, null, 2));
    } else {
      console.log(extractContent(response));
    }
  } catch (error) {
    console.error(`识图失败: ${error.message}`);
    process.exitCode = 1;
  } finally {
    for (const file of tempFiles) {
      try { fs.unlinkSync(file); } catch { /* ignore */ }
    }
  }
}

main();

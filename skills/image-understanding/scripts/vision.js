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
  maxTokens: Number.parseInt(process.env.VISION_MAX_TOKENS || "16384", 10),
  temperature: parseOptionalFloat(process.env.VISION_TEMPERATURE, 0.1),
  timeoutMs: Number.parseInt(process.env.VISION_TIMEOUT_MS || "120000", 10),
  maxRetries: Number.parseInt(process.env.VISION_MAX_RETRIES || "3", 10),
  retryDelayMs: Number.parseInt(process.env.VISION_RETRY_DELAY_MS || "3000", 10),
  enableThinking: parseOptionalBool(process.env.VISION_ENABLE_THINKING),
  detail: firstDefined(process.env.VISION_DETAIL) || "high",
  maxEdge: Number.parseInt(process.env.VISION_MAX_EDGE || "0", 10),
  autoResizeBytes: Number.parseInt(process.env.VISION_AUTO_RESIZE_BYTES || String(8 * 1024 * 1024), 10),
  urlMode: (firstDefined(process.env.VISION_URL_MODE) || "download").toLowerCase(),
};

const VALID_MODES = new Set(["general", "ui", "ocr", "diff", "chart"]);
const VALID_DETAILS = new Set(["high", "low", "auto"]);
const VALID_URL_MODES = new Set(["download", "passthrough"]);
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
    "你是高精度、高信息密度的多模态视觉分析助手。",
    "核心原则：",
    "1. 严格忠于画面可见事实：只陈述图像中直接可见的内容，严禁依据常识脑补未清晰呈现的物体、结构、文字、数字或控件（例如勿将阴影/植被误判为洞口，勿补全被遮挡部分）。",
    "2. 空间方位与不确定性校验：所有方位（左/右/上/下/左上/右下/前景/背景）一律以画面观察视角为准并反复核实；若含竖排或传统右至左招牌文字，按实际排版方向辨读，不强行横读；对模糊、残损、被遮挡或低分辨率处必须标明“[模糊]”或“[被遮挡]”，确需合理判断时标注“[推测]”；低清或信息有限时宁缺毋滥，不要为凑字数过度细化。",
    "3. 高有效信息密度与自适应输出：先用 1 句话概括核心主体/场景/视角（或直接回答用户问题），随后仅围绕图片实际存在的要素分层展开；严禁输出与当前图片无关的空模板项（如非界面图不罗列“按钮/弹窗：无”，无文字图不必单开空章节），不加寒暄。",
    "4. 按实际图像类型聚焦对应维度：",
    "   - 照片 / 实物 / 插画设计：拍摄视角与构图、主体三维结构/朝向与受光背光关系、色彩材质与显著局部特征、前中后景环境关系。",
    "   - 软件 / 网页界面：窗口与视觉层级（导航/主区/浮层弹窗/状态栏）、关键可见文案、控件状态（开/关、选中、禁用、数值、徽标）及报错或视觉异常。",
    "   - 表格 / 文档 / 代码 / 日志：原样保真提取文字、数字、缩进、符号与路径；表格优先 Markdown 并核对小计/总计一致性。",
    "   - 图表 / 流程图 / 架构图：图表类型、坐标轴与单位、图例映射、关键数值/趋势，或节点与有向连线关系。",
    "5. 默认使用简体中文回答；若用户问题使用其他语言，则跟随用户语言。",
  ].join("\n"),
  ui: [
    "你是资深 UI/UX 与客户端界面分析专家。请高信息密度地拆解软件/网页界面，供工程师定位问题或核对设计。",
    "输出要求：",
    "1. 先用 1~2 句概述应用/页面名称、平台形态、窗口状态与当前交互焦点（如前景弹窗、抽屉、菜单）。",
    "2. 按画面视觉层级仅列出实际存在的区域：导航/侧边栏（标明当前选中项）、主内容区、前景浮层/弹窗、底部栏/状态提示/版本号。",
    "3. 精确记录关键可见控件状态：开关（开/关）、单选/复选、下拉当前值、按钮可用/高亮/禁用态、输入框内容/占位符、徽标红点、小字说明与报错文案。",
    "4. 仅在确实观察到问题时单独列出视觉异常（遮挡、截断、对齐错位、对比度不足、报错提示）；未见异常可略过，不写空洞模板。",
    "5. 方位一律以画面视角（左/右/上/下）为准；严禁脑补被遮挡或模糊文字，看不清一律标注“[模糊/被遮挡]”。默认简体中文，跟随用户语言。",
  ].join("\n"),
  ocr: [
    "你是高保真 OCR 文字与结构提取引擎。",
    "输出要求：",
    "1. 按图片实际排版阅读顺序逐字逐符号完整提取可见文字（横排按从上到下、从左到右；竖排或传统右至左菜单/招牌须严格遵循从右到左、从上到下的分栏与分隔标题归属，勿将相邻栏目错拼或跨栏错配价格），不遗漏标题、副标题、小字注释、版本号、按钮文案与页眉页脚。",
    "2. 表格与对齐数据保留结构（用 Markdown 表格或代码块原样对齐），代码与日志保留原始大小写、标点、路径与缩进。",
    "3. 严禁自动纠正原文拼写、异体字、繁简或品牌/地方特色拼法，严禁补全被遮挡内容；模糊无法确认的字符用 `[?]` 标出。",
    "4. 仅输出提取结果与必要区域标记，不添加寒暄、背景解释或无关空字段。",
  ].join("\n"),
  diff: [
    "你是视觉回归与多图对比专家。用户提供了多张图片（已按 [图 1]、[图 2]... 标注）。",
    "输出要求：",
    "1. 先用一句话概括整体变化程度与核心差异。",
    "2. 仅围绕确实发生变化的维度逐项对比（如布局与位置、文案与数据、控件状态、视觉样式、新增或消失元素），不罗列无变化的空类别。",
    "3. 每条差异以画面视角标明方位，并明确写出“[图 1] 是什么 -> [图 2] 变成什么”，避免含糊描述。",
    "4. 未变化的主要区域一句话概括即可；模糊处标注“[模糊]”，严禁凭猜测补全差异。默认简体中文，跟随用户语言。",
  ].join("\n"),
  chart: [
    "你是数据图表与技术架构图分析专家。",
    "输出要求：",
    "1. 先给出核心结论，并明确图表类型（折线图/柱状图/饼图/流程图/时序图/架构图等）；随后仅说明图中实际存在的标题、坐标轴与单位、图例或泳道含义（流程图/架构图不必声明“无坐标轴”）。",
    "2. 严格核对图例颜色/线型与对应数据系列的映射；对于流程图/架构图，追踪连线时须严格区分起点、终点与中途跨越/绕行线，勿将从旁侧经过的连线误归属到邻近节点，并逐一确认每个分支标签（如 Yes/No）所属的判断节点；数值无法精确读数时给出区间并注明“[估读]”。",
    "3. 仅描述画面实际存在的要素与异常点，不臆造未标注数据或连接关系，保持高信息密度。默认简体中文，跟随用户语言。",
  ].join("\n"),
};

const DEFAULT_USER_PROMPTS = {
  general: "请准确、精炼地解析这张图片的核心内容与关键视觉细节。",
  ui: "请按界面层级精炼拆解该截图中的布局、关键文案、控件状态、浮层及实际可见的视觉或报错问题。",
  ocr: "请高保真提取图片中所有可见文字、数字、表格和代码内容。",
  diff: "请逐项对比这些图片之间的实质差异（布局、文案、数据、状态与视觉变化）。",
  chart: "请解析该图表的结构、图例/坐标轴或节点连线关系、关键数据与核心结论。",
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
    "  --url <url>              添加一张 HTTP(S) 网络图片（默认本地拉取转 Base64，兼容各类网关并支持 --crop）",
    "  --model <id>             临时覆盖 VISION_MODEL",
    "  --max-tokens <n>         临时覆盖 VISION_MAX_TOKENS（默认 16384）",
    "  --temperature <n>        采样温度（默认 0.1，低温度减少 OCR 幻觉）",
    "  --thinking / --no-thinking 显式开启或关闭模型思考模式",
    "  -v, --verbose            在 stderr 输出图片尺寸、耗时、模型与 token 统计",
    "  --json                   输出原始 API JSON 响应",
    "",
    "环境变量:",
    "  VISION_API_KEY / VISION_BASE_URL / VISION_MODEL（必填）",
    "  VISION_FALLBACK_MODELS   逗号分隔的备用模型列表（主模型 429/5xx 时自动切换）",
    "  VISION_MAX_TOKENS        默认 16384（适配推理/思考型视觉模型；遇到低上限模型自动降级）",
    "  VISION_TEMPERATURE       默认 0.1",
    "  VISION_ENABLE_THINKING   true/false（默认对 ModelScope/DashScope 思考模型关闭）",
    "  VISION_MAX_RETRIES       默认 3（429/5xx 自动指数退避重试）",
    "  VISION_RETRY_DELAY_MS    默认 3000",
    "  VISION_TIMEOUT_MS        默认 120000",
    "  VISION_DETAIL            默认 high",
    "  VISION_MAX_EDGE          默认 0（仅超 8MB 时自动缩放到 2048px）",
    "  VISION_URL_MODE          download(默认，本地拉取转 Base64) | passthrough(透传 URL)",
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
  if (!VALID_URL_MODES.has(config.urlMode)) {
    throw new Error("VISION_URL_MODE 必须是 download 或 passthrough");
  }
}

function readJpegExifOrientation(buf) {
  let offset = 2;
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) { offset += 1; continue; }
    const marker = buf[offset + 1];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const len = buf.readUInt16BE(offset + 2);
    if (len < 2) break;
    if (marker === 0xe1 && offset + 12 < buf.length &&
        buf.toString("ascii", offset + 4, offset + 10) === "Exif\0\0") {
      const tiffStart = offset + 10;
      if (tiffStart + 8 > buf.length) return 1;
      const endian = buf.toString("ascii", tiffStart, tiffStart + 2);
      const le = endian === "II";
      if (!le && endian !== "MM") return 1;
      const readU16 = (pos) => (le ? buf.readUInt16LE(pos) : buf.readUInt16BE(pos));
      const readU32 = (pos) => (le ? buf.readUInt32LE(pos) : buf.readUInt32BE(pos));
      if (readU16(tiffStart + 2) !== 0x002a) return 1;
      const ifdOffset = tiffStart + readU32(tiffStart + 4);
      if (ifdOffset + 2 > buf.length) return 1;
      const count = readU16(ifdOffset);
      for (let i = 0; i < count; i += 1) {
        const entry = ifdOffset + 2 + i * 12;
        if (entry + 12 > buf.length) break;
        if (readU16(entry) === 0x0112) {
          return readU16(entry + 8);
        }
      }
      return 1;
    }
    offset += 2 + len;
  }
  return 1;
}

function readImageDimensions(filePath) {
  const buf = fs.readFileSync(filePath);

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
  // JPEG: scan SOF markers (respecting EXIF orientation 5..8)
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    const orient = readJpegExifOrientation(buf);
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
        const rawW = buf.readUInt16BE(offset + 7);
        const rawH = buf.readUInt16BE(offset + 5);
        const swapped = orient >= 5 && orient <= 8;
        return { width: swapped ? rawH : rawW, height: swapped ? rawW : rawH, bytes: buf.length };
      }
      if (len < 2) break;
      offset += 2 + len;
    }
  }
  // WebP: RIFF....WEBP (VP8X / VP8L / VP8 )
  if (buf.length >= 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8X") {
      return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3), bytes: buf.length };
    }
    if (chunk === "VP8L" && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, bytes: buf.length };
    }
    if (chunk === "VP8 " && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, bytes: buf.length };
    }
  }
  // Fallback via macOS sips for uncommon headers
  if (process.platform === "darwin") {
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

function isNonEmptyFile(filePath) {
  try {
    return fs.statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

function safeUnlink(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // ignore
  }
}

function runImageTransform(inputPath, outPath, { cropRect, resizeMaxEdge }) {
  const transformEnv = {
    ...process.env,
    VISION_T_IN: inputPath,
    VISION_T_OUT: outPath,
    VISION_T_CX: String(cropRect ? cropRect.x : 0),
    VISION_T_CY: String(cropRect ? cropRect.y : 0),
    VISION_T_CW: String(cropRect ? cropRect.w : 0),
    VISION_T_CH: String(cropRect ? cropRect.h : 0),
    VISION_T_MAX_EDGE: String(resizeMaxEdge || 0),
  };

  // 1. macOS built-in CoreGraphics / ImageIO via JXA (zero external deps, headless-safe,
  //    exact pixel cropping including x=0 / y=0 where `sips --cropOffset` has known bugs)
  if (process.platform === "darwin") {
    try {
      const jxaScript = [
        'ObjC.import("Foundation");',
        'ObjC.import("CoreGraphics");',
        'ObjC.import("ImageIO");',
        "const env = $.NSProcessInfo.processInfo.environment;",
        'const inPath = ObjC.unwrap(env.objectForKey("VISION_T_IN"));',
        'const outPath = ObjC.unwrap(env.objectForKey("VISION_T_OUT"));',
        'const cx = parseInt(ObjC.unwrap(env.objectForKey("VISION_T_CX")), 10) || 0;',
        'const cy = parseInt(ObjC.unwrap(env.objectForKey("VISION_T_CY")), 10) || 0;',
        'const cw = parseInt(ObjC.unwrap(env.objectForKey("VISION_T_CW")), 10) || 0;',
        'const ch = parseInt(ObjC.unwrap(env.objectForKey("VISION_T_CH")), 10) || 0;',
        'const maxEdge = parseInt(ObjC.unwrap(env.objectForKey("VISION_T_MAX_EDGE")), 10) || 0;',
        "const srcUrl = $.NSURL.fileURLWithPath(inPath);",
        "const imgSrc = $.CGImageSourceCreateWithURL(srcUrl, $());",
        'if (!imgSrc) throw new Error("CGImageSourceCreateWithURL failed");',
        "let cgImg = $.CGImageSourceCreateImageAtIndex(imgSrc, 0, $());",
        'if (!cgImg) throw new Error("CGImageSourceCreateImageAtIndex failed");',
        "const propsRef = $.CGImageSourceCopyPropertiesAtIndex(imgSrc, 0, $());",
        "let orient = 1;",
        "if (propsRef) {",
        "  const props = ObjC.castRefToObject(propsRef);",
        '  let o = props.objectForKey("Orientation");',
        "  if (!o) {",
        '    const tiff = props.objectForKey("{TIFF}");',
        '    if (tiff) o = tiff.objectForKey("Orientation");',
        "  }",
        "  if (o) orient = parseInt(ObjC.unwrap(o), 10) || 1;",
        "}",
        "if (orient > 1 && orient <= 8) {",
        '  ObjC.import("CoreImage");',
        "  const ci = $.CIImage.imageWithCGImage(cgImg).imageByApplyingOrientation(orient);",
        "  const ctx = $.CIContext.contextWithOptions($());",
        "  cgImg = ctx.createCGImageFromRect(ci, ci.extent);",
        '  if (!cgImg) throw new Error("EXIF orientation transform failed");',
        "}",
        "const srcW = $.CGImageGetWidth(cgImg);",
        "const srcH = $.CGImageGetHeight(cgImg);",
        "if (cw > 0 && ch > 0) {",
        "  const x = Math.max(0, Math.min(cx, srcW - 1));",
        "  const y = Math.max(0, Math.min(cy, srcH - 1));",
        "  const w = Math.max(1, Math.min(cw, srcW - x));",
        "  const h = Math.max(1, Math.min(ch, srcH - y));",
        "  cgImg = $.CGImageCreateWithImageInRect(cgImg, $.CGRectMake(x, y, w, h));",
        '  if (!cgImg) throw new Error("CGImageCreateWithImageInRect failed");',
        "}",
        "let dstW = $.CGImageGetWidth(cgImg);",
        "let dstH = $.CGImageGetHeight(cgImg);",
        "if (maxEdge > 0 && Math.max(dstW, dstH) > maxEdge) {",
        "  const scale = maxEdge / Math.max(dstW, dstH);",
        "  dstW = Math.max(1, Math.round(dstW * scale));",
        "  dstH = Math.max(1, Math.round(dstH * scale));",
        "  const cs = $.CGColorSpaceCreateWithName($.kCGColorSpaceSRGB) || $.CGColorSpaceCreateDeviceRGB();",
        "  const bmpCtx = $.CGBitmapContextCreate(null, dstW, dstH, 8, 0, cs, $.kCGImageAlphaPremultipliedLast);",
        '  if (!bmpCtx) throw new Error("CGBitmapContextCreate failed");',
        "  $.CGContextSetInterpolationQuality(bmpCtx, $.kCGInterpolationHigh);",
        "  $.CGContextDrawImage(bmpCtx, $.CGRectMake(0, 0, dstW, dstH), cgImg);",
        "  cgImg = $.CGBitmapContextCreateImage(bmpCtx);",
        '  if (!cgImg) throw new Error("CGBitmapContextCreateImage failed");',
        "}",
        "const dstUrl = $.NSURL.fileURLWithPath(outPath);",
        'const dest = $.CGImageDestinationCreateWithURL(dstUrl, $("public.png"), 1, $());',
        'if (!dest) throw new Error("CGImageDestinationCreateWithURL failed");',
        "$.CGImageDestinationAddImage(dest, cgImg, $());",
        'if (!$.CGImageDestinationFinalize(dest)) throw new Error("CGImageDestinationFinalize failed");',
      ].join("\n");
      execFileSync("osascript", ["-l", "JavaScript", "-e", jxaScript], {
        stdio: ["ignore", "ignore", "pipe"],
        env: transformEnv,
      });
      if (isNonEmptyFile(outPath)) return true;
    } catch {
      safeUnlink(outPath);
    }

    // Secondary macOS fallback: sips for resize-only (never for --cropOffset)
    if (!cropRect && resizeMaxEdge > 0) {
      try {
        execFileSync("sips", ["-Z", String(resizeMaxEdge), "-s", "format", "png", inputPath, "--out", outPath], {
          stdio: ["ignore", "ignore", "pipe"],
        });
        if (isNonEmptyFile(outPath)) return true;
      } catch {
        safeUnlink(outPath);
      }
    }
  }

  // 2. Windows built-in .NET System.Drawing (zero external dependencies for PNG/JPEG/GIF/BMP)
  if (process.platform === "win32") {
    const psScript = [
      "Add-Type -AssemblyName System.Drawing",
      "$src = [System.Drawing.Image]::FromFile($env:VISION_T_IN)",
      "try {",
      "  try {",
      "    if ($src.PropertyIdList -contains 274) {",
      "      $o = [BitConverter]::ToUInt16($src.GetPropertyItem(274).Value, 0)",
      "      switch ($o) {",
      "        2 { $src.RotateFlip([System.Drawing.RotateFlipType]::RotateNoneFlipX) }",
      "        3 { $src.RotateFlip([System.Drawing.RotateFlipType]::Rotate180FlipNone) }",
      "        4 { $src.RotateFlip([System.Drawing.RotateFlipType]::Rotate180FlipX) }",
      "        5 { $src.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipX) }",
      "        6 { $src.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipNone) }",
      "        7 { $src.RotateFlip([System.Drawing.RotateFlipType]::Rotate270FlipX) }",
      "        8 { $src.RotateFlip([System.Drawing.RotateFlipType]::Rotate270FlipNone) }",
      "      }",
      "    }",
      "  } catch {}",
      "  $cx = [int]$env:VISION_T_CX; $cy = [int]$env:VISION_T_CY",
      "  $cw = [int]$env:VISION_T_CW; $ch = [int]$env:VISION_T_CH",
      "  $maxEdge = [int]$env:VISION_T_MAX_EDGE",
      "  $sx = 0; $sy = 0; $sw = $src.Width; $sh = $src.Height",
      "  if ($cw -gt 0 -and $ch -gt 0) {",
      "    $sx = [Math]::Max(0, [Math]::Min($cx, $src.Width - 1))",
      "    $sy = [Math]::Max(0, [Math]::Min($cy, $src.Height - 1))",
      "    $sw = [Math]::Max(1, [Math]::Min($cw, $src.Width - $sx))",
      "    $sh = [Math]::Max(1, [Math]::Min($ch, $src.Height - $sy))",
      "  }",
      "  $dw = $sw; $dh = $sh",
      "  if ($maxEdge -gt 0 -and [Math]::Max($sw, $sh) -gt $maxEdge) {",
      "    $scale = $maxEdge / [double][Math]::Max($sw, $sh)",
      "    $dw = [Math]::Max(1, [int][Math]::Round($sw * $scale))",
      "    $dh = [Math]::Max(1, [int][Math]::Round($sh * $scale))",
      "  }",
      "  $bmp = New-Object System.Drawing.Bitmap($dw, $dh)",
      "  try {",
      "    $g = [System.Drawing.Graphics]::FromImage($bmp)",
      "    try {",
      "      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic",
      "      $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality",
      "      $dstRect = New-Object System.Drawing.Rectangle(0, 0, $dw, $dh)",
      "      $srcRect = New-Object System.Drawing.Rectangle($sx, $sy, $sw, $sh)",
      "      $g.DrawImage($src, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)",
      "    } finally { $g.Dispose() }",
      "    $bmp.Save($env:VISION_T_OUT, [System.Drawing.Imaging.ImageFormat]::Png)",
      "  } finally { $bmp.Dispose() }",
      "} finally { $src.Dispose() }",
    ].join("\n");
    const encodedPs = Buffer.from(psScript, "utf16le").toString("base64");
    for (const psCmd of ["powershell.exe", "pwsh"]) {
      try {
        execFileSync(psCmd, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedPs], {
          stdio: ["ignore", "ignore", "pipe"],
          env: transformEnv,
        });
        if (isNonEmptyFile(outPath)) return true;
      } catch {
        safeUnlink(outPath);
      }
    }
  }

  // 3. Cross-platform fallback via python3 / python / uv + Pillow
  const pyScript = [
    "import sys",
    "from PIL import Image, ImageOps",
    "img = ImageOps.exif_transpose(Image.open(sys.argv[1]))",
    "cx, cy, cw, ch, max_edge = map(int, sys.argv[3:8])",
    "if cw > 0 and ch > 0:",
    "    iw, ih = img.size",
    "    x = max(0, min(cx, iw - 1))",
    "    y = max(0, min(cy, ih - 1))",
    "    w = max(1, min(cw, iw - x))",
    "    h = max(1, min(ch, ih - y))",
    "    img = img.crop((x, y, x + w, y + h))",
    "if max_edge > 0 and max(img.size) > max_edge:",
    "    img.thumbnail((max_edge, max_edge), Image.LANCZOS)",
    "img.save(sys.argv[2], format='PNG')",
  ].join("\n");
  const pyArgs = [
    inputPath,
    outPath,
    String(cropRect ? cropRect.x : 0),
    String(cropRect ? cropRect.y : 0),
    String(cropRect ? cropRect.w : 0),
    String(cropRect ? cropRect.h : 0),
    String(resizeMaxEdge || 0),
  ];
  for (const [cmd, prefix] of [
    ["python3", ["-c", pyScript]],
    ["python", ["-c", pyScript]],
    ["uv", ["run", "--no-project", "--with", "pillow", "python", "-c", pyScript]],
  ]) {
    try {
      execFileSync(cmd, [...prefix, ...pyArgs], { stdio: ["ignore", "ignore", "pipe"] });
      if (isNonEmptyFile(outPath)) return true;
    } catch {
      safeUnlink(outPath);
    }
  }

  // 4. Cross-platform fallback via ImageMagick (avoid `convert` on Windows where System32\convert.exe is FAT->NTFS)
  const imArgs = [`${inputPath}[0]`, "-auto-orient"];
  if (cropRect) {
    imArgs.push("-crop", `${cropRect.w}x${cropRect.h}+${cropRect.x}+${cropRect.y}`, "+repage");
  }
  if (resizeMaxEdge > 0) {
    imArgs.push("-resize", `${resizeMaxEdge}x${resizeMaxEdge}>`);
  }
  imArgs.push(`png:${outPath}`);
  const imCmds = process.platform === "win32" ? ["magick"] : ["magick", "convert"];
  for (const cmd of imCmds) {
    try {
      execFileSync(cmd, imArgs, { stdio: ["ignore", "ignore", "pipe"] });
      if (isNonEmptyFile(outPath)) return true;
    } catch {
      safeUnlink(outPath);
    }
  }

  return false;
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

const MAX_REMOTE_IMAGE_BYTES = 32 * 1024 * 1024;
const MIME_TO_EXT = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/bmp": ".bmp",
  "image/x-ms-bmp": ".bmp",
};

function detectImageExt(buf, contentType, pathname) {
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47) return ".png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ".jpg";
  if (buf.length >= 6 && buf.toString("ascii", 0, 3) === "GIF") return ".gif";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return ".webp";
  if (buf.length >= 2 && buf.toString("ascii", 0, 2) === "BM") return ".bmp";
  const ct = String(contentType || "").split(";")[0].trim().toLowerCase();
  if (MIME_TO_EXT[ct]) return MIME_TO_EXT[ct];
  const ext = path.extname(pathname || "").toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return ext;
  return "";
}

function downloadBuffer(urlStr, redirectCount = 0) {
  if (redirectCount > 5) {
    return Promise.reject(new Error("远程图片重定向次数过多"));
  }
  const parsed = new URL(urlStr);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return Promise.reject(new Error("图片 URL 必须使用 http 或 https"));
  }
  const transport = parsed.protocol === "https:" ? https : http;
  const timeoutMs = Math.min(config.timeoutMs, 30000);

  return new Promise((resolve, reject) => {
    const req = transport.get(parsed, {
      headers: {
        "User-Agent": "vision-skill/1.0 (Node.js multimodal CLI)",
        Accept: "image/*,*/*;q=0.8",
      },
      timeout: timeoutMs,
    }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, parsed).toString();
        downloadBuffer(nextUrl, redirectCount + 1).then(resolve, reject);
        return;
      }
      if (status >= 400) {
        res.resume();
        reject(new Error(`下载远程图片失败: HTTP ${status}`));
        return;
      }
      const chunks = [];
      let total = 0;
      res.on("data", (chunk) => {
        total += chunk.length;
        if (total > MAX_REMOTE_IMAGE_BYTES) {
          req.destroy(new Error(`远程图片体积超过上限（${MAX_REMOTE_IMAGE_BYTES / 1024 / 1024}MB）`));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        resolve({
          buffer: Buffer.concat(chunks),
          contentType: res.headers["content-type"] || "",
          finalUrl: parsed.toString(),
        });
      });
    });
    req.on("timeout", () => req.destroy(new Error(`下载远程图片超时（${timeoutMs} ms）`)));
    req.on("error", reject);
  });
}

async function prepareImage(item, args, tempFiles) {
  let resolved;
  let displayLabel;
  let sourcePrefix = "";

  if (item.isUrl) {
    const parsed = new URL(item.source);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("图片 URL 必须使用 http 或 https");
    }
    const mustDownload = config.urlMode !== "passthrough" || Boolean(args.crop) || Boolean(args.maxEdge);
    if (!mustDownload) {
      return {
        label: item.source,
        url: item.source,
        meta: "URL",
      };
    }
    try {
      const downloaded = await downloadBuffer(item.source);
      const finalParsed = new URL(downloaded.finalUrl);
      const detectedExt = detectImageExt(downloaded.buffer, downloaded.contentType, finalParsed.pathname);
      if (!detectedExt) {
        throw new Error(`无法识别远程图片格式（Content-Type: ${downloaded.contentType || "未知"}）`);
      }
      const tmpDownload = path.join(
        os.tmpdir(),
        `vision-url-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${detectedExt}`,
      );
      fs.writeFileSync(tmpDownload, downloaded.buffer);
      tempFiles.push(tmpDownload);
      resolved = tmpDownload;
      const baseName = decodeURIComponent(path.basename(finalParsed.pathname || "")).trim();
      displayLabel = baseName || finalParsed.hostname;
      sourcePrefix = "URL -> ";
    } catch (error) {
      if (args.crop || args.maxEdge) {
        throw error;
      }
      console.error(`提示: 本地拉取远程图片失败（${error.message}），尝试改由服务端直接拉取 URL...`);
      return {
        label: item.source,
        url: item.source,
        meta: "URL(passthrough)",
      };
    }
  } else {
    resolved = path.resolve(item.source);
    if (!fs.existsSync(resolved)) throw new Error(`文件不存在: ${resolved}`);
    if (!fs.statSync(resolved).isFile()) throw new Error(`不是文件: ${resolved}`);
    displayLabel = path.basename(resolved);
  }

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
      throw new Error("执行 --crop 失败：当前环境未找到可用的图像处理工具（macOS CoreGraphics / Windows System.Drawing / python+Pillow / uv / ImageMagick）");
    }
  }

  const data = fs.readFileSync(finalPath).toString("base64");
  return {
    label: displayLabel,
    url: `data:${finalMime};base64,${data}`,
    meta: `${sourcePrefix}${dims.width || "?"}x${dims.height || "?"} (${(dims.bytes / 1024).toFixed(0)}KB)${transformNote}`,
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

function extractMaxTokensLimit(message, currentMax) {
  const patterns = [
    /(?:at most|maximum(?: allowed)?(?: is| of|:)?|max(?:imum)?(?: value)?(?: is| of|:)?|<=|less than or equal to|limit(?: is| of|:)?)\s*(\d+)/i,
    /\[\s*\d+\s*,\s*(\d+)\s*\]/,
    /exceeds?(?: the)?(?: maximum| limit)?[^0-9]{0,20}(\d+)/i,
  ];
  for (const pattern of patterns) {
    const match = String(message || "").match(pattern);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed >= 256 && parsed < currentMax) {
        return parsed;
      }
    }
  }
  for (const step of [8192, 4096, 2048]) {
    if (step < currentMax) return step;
  }
  return null;
}

async function requestSingleModel(basePayload, model, thinkingSetting) {
  let payload = { ...basePayload, model };
  if (shouldAttachEnableThinking(model, thinkingSetting)) {
    payload.enable_thinking = typeof thinkingSetting === "boolean" ? thinkingSetting : false;
  }

  let droppedThinking = false;
  let droppedDetail = false;
  let droppedTemp = false;
  let switchedMaxCompletionTokens = false;
  let maxTokenDowngrades = 0;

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
        if (!switchedMaxCompletionTokens && "max_tokens" in payload && /max_completion_tokens/i.test(error.message)) {
          switchedMaxCompletionTokens = true;
          payload = { ...payload, max_completion_tokens: payload.max_tokens };
          delete payload.max_tokens;
          attempt -= 1;
          continue;
        }
        const maxTokensField = "max_completion_tokens" in payload ? "max_completion_tokens" : "max_tokens";
        if (maxTokenDowngrades < 3 && maxTokensField in payload && /max_tokens|max_completion_tokens|token/i.test(error.message) &&
            /large|exceed|max|limit|range|less than|at most|<=|invalid/i.test(error.message)) {
          const nextLimit = extractMaxTokensLimit(error.message, payload[maxTokensField]);
          if (nextLimit) {
            maxTokenDowngrades += 1;
            payload = { ...payload, [maxTokensField]: nextLimit };
            attempt -= 1;
            continue;
          }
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
    promptBlocks.push(`【说明】当前图片为原图局部裁切放大区域（crop=${args.crop.raw}），请聚焦核验该区域内的细微结构、小字、符号、数值或局部特征；仍无法确认之处如实标注“[模糊]”。`);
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
    const preparedImages = await Promise.all(args.images.map((item) => prepareImage(item, args, tempFiles)));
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

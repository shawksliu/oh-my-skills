import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, link, mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

// 网页定位规则。网站改版时，先检查相应平台 locators 中的 CSS 选择器和控件名称。
// name 找按钮的可访问名称，text 找页面显示的文字，css 直接选 DOM 元素。
const PLATFORMS = {
  gemini: {
    title: 'Gemini',
    home: 'https://gemini.google.com/app',
    chatPath: '/app/',
    idPattern: /^[A-Za-z0-9_-]{1,128}$/,
    imageModeInEditor: false,
    locators: {
      // 登录标记、提示词编辑器、工具菜单和生图选中状态。
      account: { css: 'a[href^="https://accounts.google.com/SignOutOptions"]' },
      composer: 'rich-textarea [role="textbox"][contenteditable="true"]',
      tools: { name: /^(?:上传和工具|上傳和工具|Upload(?: files)? and tools)$/i },
      // 生图模式下，可见的上传项在「菜单选项」里；页面另有一个隐藏的同名控件。
      uploadMenu: { role: 'menu', name: /^(?:菜单选项|選單選項|Menu options)$/i },
      upload: { role: 'menuitem', name: /^(?:上传文件|上傳檔案|上傳文件|Upload files?)(?:[.。\s]|$)/i },
      imageOption: { text: /^(?:制作图片|製作圖片|建立圖片|Create images?|Generate images?)$/i },
      activeImageOption: { name: /^(?:取消选择[“「]?图片[”」]?|取消選取[“「]?圖片[”」]?|(?:deselect|remove) (?:image|images|create images))$/i },
      send: { name: /^(?:发送|傳送|Send(?: message| prompt)?)$/i },
      stop: /^(?:停止回答|停止回覆|停止生成|stop(?: response| generating)?)$/i,

      // 一轮对话同时包含用户提示和模型回复。用轮次编号排除历史图片。
      turn: '.conversation-container[id]:has(user-query)',
      turnKey: 'id',
      reply: 'model-response',
      finished: 'model-response message-actions',
      preview: 'generated-image',
      picture: 'img',
      // 悬停在本轮图片上，点击其容器里的原图下载按钮。
      download: { css: 'download-generated-image-button button' },
    },
  },
  chatgpt: {
    title: 'ChatGPT',
    home: 'https://chatgpt.com/',
    chatPath: '/c/',
    idPattern: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
    imageModeInEditor: true,
    locators: {
      // 生图标签位于编辑器内，输入提示词时保留该标签。
      account: { name: /^(?:打开个人资料菜单|開啟個人資料選單|Open profile menu|Profile menu)$/i, includeHidden: true },
      composer: '.ProseMirror[contenteditable="true"][role="textbox"]:visible',
      tools: { name: /^(?:添加文件等(?:内容)?|新增檔案(?:及更多內容|與更多內容)?|Add files and more|Add files or tools|Add files and tools)$/i },
      // 上传按钮的可访问名称还可能包含「从计算机上传」和快捷键。
      upload: { name: /^(?:(?:添加|上传)(?:(?:照片|图片)[和与]文件|文件)|(?:新增|上傳)(?:(?:相片|照片)[和與]檔案|檔案)|Add (?:photos (?:and|or) )?files|Upload files?)(?!\s+(?:and|or)\s+(?:more|tools)\b)(?:\s+.*)?$/i, alternateRole: 'menuitem' },
      imageOption: { name: /^(?:创建图像|建立圖像|建立圖片|Create (?:an )?images?)(?!\s+or\s+stickers?\b)(?:\s.*)?$/i, alternateRole: 'menuitem' },
      activeImageOption: { text: /^(?:创建图像|建立圖像|建立圖片|Create (?:an )?images?)$/i },
      send: { name: /^(?:发送|傳送|Send(?: message| prompt)?)$/i },
      stop: /^(?:停止(?:回答|回应|回覆|生成)?|stop(?: response| generating| streaming| responding)?)$/i,
      stopCss: 'button[data-testid="stop-button"]',

      // data-turn-key 标记轮次，data-response-body 标记助手回复内容。
      turn: '[data-turn-key]:has([data-conversation-role="user"])',
      turnKey: 'data-turn-key',
      reply: '[data-response-body]',
      // 回复操作按钮可能比图片先出现。ChatGPT 以本轮图片加载完成为准。
      preview: '[data-testid="generated-image-preview"]',
      picture: 'img',
      // 点开本轮图片预览，再点击查看器里的下载按钮。
      viewer: { role: 'dialog' },
      download: { name: /^(?:下载(?:图像|图片)?|下載(?:圖像|圖片)?|Download(?: image)?)$/i },
    },
  },
};

const CONFIG_PATH = fileURLToPath(new URL('./image-generator.config.json', import.meta.url));
const UI_TIMEOUT = 20_000;
const UPLOAD_TIMEOUT = 120_000;
const GENERATION_TIMEOUT = 240_000;
const DOWNLOAD_TIMEOUT = 60_000;
const RESULT_STEP = 'turn / reply / preview';
const SUPPORTED_EXTENSIONS = ['', '.png', '.jpg', '.jpeg', '.webp', '.gif'];
const USAGE = `用法
  node generate.mjs [--platform gemini|chatgpt] --login
  node generate.mjs [--platform gemini|chatgpt] [--attach "附件路径"] "提示词" "图片保存路径" [对话ID]

省略 --platform 时使用配置文件的默认平台。
每份附件使用一个 --attach，可重复传入多个本地文件。
文件名加上 _YYYYMMDDHHmmss。成功时输出 image_path 和 conversation_id。`;

async function loadConfig() {
  let source;
  try {
    source = await readFile(CONFIG_PATH, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }

  let config;
  try {
    config = JSON.parse(source.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('image-generator.config.json 格式有误，请使用有效的 JSON。');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)
      || Object.keys(config).some((key) => !['platform', 'browser', 'headless', 'profiles'].includes(key))) {
    throw new Error('配置文件只支持 platform、browser、headless 和 profiles。');
  }
  if (config.platform !== undefined && (typeof config.platform !== 'string' || !Object.hasOwn(PLATFORMS, config.platform))) {
    throw new Error('配置的 platform 只接受 gemini 或 chatgpt。');
  }
  if (config.browser !== undefined && !['chrome', 'msedge'].includes(config.browser)) {
    throw new Error('配置的 browser 只接受 chrome 或 msedge。');
  }
  if (config.headless !== undefined && typeof config.headless !== 'boolean') {
    if (!config.headless || typeof config.headless !== 'object' || Array.isArray(config.headless)
        || Object.entries(config.headless).some(([platform, value]) => !Object.hasOwn(PLATFORMS, platform) || typeof value !== 'boolean')) {
      throw new Error('headless 可以是 true、false，或分别设置 gemini 和 chatgpt 的对象。');
    }
  }
  if (config.profiles !== undefined && (!config.profiles || typeof config.profiles !== 'object' || Array.isArray(config.profiles)
      || Object.entries(config.profiles).some(([platform, path]) => !Object.hasOwn(PLATFORMS, platform) || typeof path !== 'string' || !path.trim()))) {
    throw new Error('profiles 支持 gemini 和 chatgpt 两个字段，值为浏览器资料目录。');
  }
  return config;
}

async function desktopBrowserPath(channel) {
  const chrome = channel === 'chrome';
  const name = chrome ? 'Google Chrome' : 'Microsoft Edge';
  if (process.platform === 'darwin') return `/Applications/${name}.app/Contents/MacOS/${name}`;
  if (process.platform !== 'win32') return chrome ? 'google-chrome' : 'microsoft-edge';

  const subpath = chrome ? 'Google/Chrome/Application/chrome.exe' : 'Microsoft/Edge/Application/msedge.exe';
  const directories = [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA];
  for (const directory of directories.filter(Boolean)) {
    const path = join(directory, subpath);
    try {
      await access(path);
      return path;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  throw new Error(`找不到已安装的 ${name}。`);
}

async function openLoginWindow(channel, profileDir, site) {
  const executable = await desktopBrowserPath(channel);
  const browser = spawn(executable, [`--user-data-dir=${profileDir}`, site.home], {
    detached: true,
    stdio: 'ignore',
  });
  await new Promise((resolve, reject) => {
    browser.once('spawn', resolve);
    browser.once('error', reject);
  });
  browser.unref();
  console.error(`请在普通浏览器窗口中登录 ${site.title}。登录后关闭该专用窗口，再运行生图命令。`);
}

function conversationId(value, site) {
  const url = new URL(value);
  if (url.origin !== new URL(site.home).origin || !url.pathname.startsWith(site.chatPath)) return undefined;
  const id = url.pathname.slice(site.chatPath.length).replace(/\/$/, '');
  return site.idPattern.test(id) ? id : undefined;
}

function checkPageAccess(response, site, headless) {
  if (response?.status() !== 403) return;
  const tip = headless ? '请将该平台的 headless 设为 false，使用有头模式。' : '请在普通浏览器里打开该网站检查访问状态。';
  throw new Error(`${site.title} 拒绝了${headless ? '无头' : '有头'}浏览器的请求（HTTP 403）。${tip}`);
}

async function originalExtension(path) {
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(12);
    await file.read(header, 0, header.length, 0);
    if (header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return '.png';
    if (header.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return '.jpg';
    if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') return '.webp';
    if (/^GIF8[79]a$/.test(header.toString('ascii', 0, 6))) return '.gif';
    throw new Error('浏览器下载的文件不是支持的原图格式。');
  } finally {
    await file.close();
  }
}

async function publishOriginal(source, requestedPath) {
  const extension = await originalExtension(source);
  const requestedExtension = extname(requestedPath);
  const normalized = requestedExtension.toLowerCase().replace(/^\.jpeg$/, '.jpg');
  if (normalized && normalized !== extension) {
    throw new Error(`原图格式为 ${extension}，与保存路径后缀不一致。可以省略扩展名。`);
  }

  const stem = requestedPath.slice(0, requestedPath.length - requestedExtension.length);
  const temporaryPath = join(dirname(requestedPath), `.image-generator-${randomUUID()}.tmp`);
  try {
    await copyFile(source, temporaryPath, constants.COPYFILE_EXCL);
    const savedAt = new Date();
    const timeParts = [savedAt.getMonth() + 1, savedAt.getDate(), savedAt.getHours(), savedAt.getMinutes(), savedAt.getSeconds()];
    const timestamp = String(savedAt.getFullYear()).padStart(4, '0')
      + timeParts.map((part) => String(part).padStart(2, '0')).join('');

    // 硬链接一次发布完整文件。同秒遇到重名时换一个序号，原文件会保留。
    for (let sequence = 1; ; sequence++) {
      const counter = sequence === 1 ? '' : `_${sequence}`;
      const imagePath = `${stem}${counter}_${timestamp}${requestedExtension || extension}`;
      try {
        await link(temporaryPath, imagePath);
        return imagePath;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

function locate(scope, rule) {
  if (rule.css) return scope.locator(rule.css);
  if (rule.text) return scope.getByText(rule.text);
  const options = { name: rule.name, includeHidden: rule.includeHidden };
  const control = scope.getByRole(rule.role ?? 'button', options);
  return rule.alternateRole ? control.or(scope.getByRole(rule.alternateRole, options)) : control;
}

async function enterImagePrompt(page, composer, site, prompt) {
  const { locators, imageModeInEditor } = site;
  if (imageModeInEditor) await composer.fill('');
  const selected = locate(imageModeInEditor ? composer : page, locators.activeImageOption).first();
  if (!(await selected.isVisible())) {
    await locate(page, locators.tools).click();
    await locate(page, locators.imageOption).click();
    await selected.waitFor({ state: 'visible' });
  }
  if (imageModeInEditor) {
    await composer.press('End');
    await page.keyboard.insertText(prompt);
  } else {
    await composer.fill(prompt);
  }
}

async function uploadAttachments(page, site, requestedId, files) {
  const { locators } = site;
  const menu = locators.uploadMenu ? locate(page, locators.uploadMenu) : page;
  let uploaded = 0;
  while (uploaded < files.length) {
    await locate(page, locators.tools).click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: UI_TIMEOUT }),
      locate(menu, locators.upload).click(),
    ]);
    if (conversationId(page.url(), site) !== requestedId) throw new Error('上传前对话地址发生变化，请重新运行。');
    const batch = chooser.isMultiple() ? files.slice(uploaded) : [files[uploaded]];
    await chooser.setFiles(batch, { timeout: UPLOAD_TIMEOUT });
    uploaded += batch.length;
  }
}

async function waitForResult(page, locators, previousKey, readyPreview) {
  const result = await page.waitForFunction((selectors) => {
    const turn = Array.from(document.querySelectorAll(selectors.turn)).at(-1);
    const key = turn?.getAttribute(selectors.turnKey);
    if (!key || key === selectors.previousKey) return false;

    const stop = new RegExp(selectors.stop, 'i');
    const buttons = document.querySelectorAll(selectors.stopCss ? `button[aria-label], ${selectors.stopCss}` : 'button[aria-label]');
    const streaming = Array.from(buttons).some((button) => button.getClientRects().length > 0
      && ((selectors.stopCss && button.matches(selectors.stopCss)) || stop.test(button.getAttribute('aria-label') ?? '')));
    if (streaming) return false;

    const preview = turn.querySelector(selectors.readyPreview);
    const picture = preview?.querySelector(selectors.picture);
    if (picture?.complete && picture.naturalWidth > 0) return { key, hasImage: true };
    if (selectors.finished && turn.querySelector(selectors.finished) && turn.querySelector(selectors.reply)
        && !turn.querySelector(selectors.preview)) {
      return { key, hasImage: false };
    }
    return false;
  }, {
    turn: locators.turn,
    turnKey: locators.turnKey,
    reply: locators.reply,
    preview: locators.preview,
    picture: locators.picture,
    readyPreview,
    previousKey,
    stop: locators.stop.source,
    stopCss: locators.stopCss,
    finished: locators.finished,
  }, { timeout: GENERATION_TIMEOUT, polling: 150 });
  return result.jsonValue();
}

class ImageDownloadError extends Error {
  constructor(step, cause) {
    super(`图片下载失败（${step}）。`, { cause });
  }
}

async function downloadFromPreview(page, locators, preview) {
  let step = 'preview';
  try {
    let target = preview;
    if (locators.viewer) {
      await preview.click();
      step = 'viewer';
      target = locate(page, locators.viewer);
      await target.first().waitFor({ state: 'visible' });
    } else {
      await preview.locator(locators.picture).first().hover();
    }
    step = 'download button';
    const button = locate(target, locators.download).first();
    await button.waitFor({ state: 'visible' });
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: DOWNLOAD_TIMEOUT }),
      button.click().then(() => { step = 'download event'; }),
    ]);
    step = 'download file';
    return await download.path();
  } catch (error) {
    if (error.name === 'TimeoutError' || (step === 'download file' && !page.isClosed())) {
      throw new ImageDownloadError(step, error);
    }
    throw error;
  }
}

async function downloadOriginal(page, site, headless, preview, id) {
  try {
    return await downloadFromPreview(page, site.locators, preview);
  } catch (error) {
    if (!site.locators.viewer || !(error instanceof ImageDownloadError) || page.isClosed()) throw error;
    if (conversationId(page.url(), site) !== id) throw new Error('下载时对话地址发生变化。');
    console.error(`${error.message} 正在重新载入原对话，再下载本轮图片。`);
    const response = await page.reload({ waitUntil: 'domcontentloaded' });
    checkPageAccess(response, site, headless);
    if (conversationId(page.url(), site) !== id) throw new Error('重新载入时未能打开原对话。');
    return downloadFromPreview(page, site.locators, preview);
  }
}

async function generateOnPage(page, { platform, site, headless, prompt, imagePath, requestedId, attachments }) {
  const { locators } = site;
  let step = 'account';
  try {
    await locate(page, locators.account).first().waitFor({ state: 'attached' });
    step = 'composer / stop';
    const composer = page.locator(locators.composer);
    await composer.waitFor({ state: 'visible' });
    await page.getByRole('button', { name: locators.stop }).waitFor({ state: 'hidden' });

    step = 'turn';
    const turns = page.locator(locators.turn);
    let previousKey = null;
    if (requestedId) {
      if (conversationId(page.url(), site) !== requestedId) throw new Error('网页没有打开指定对话。请检查 ID 和登录账号。');
      await turns.last().waitFor({ state: 'attached' });
      previousKey = await turns.last().getAttribute(locators.turnKey);
    } else if (conversationId(page.url(), site) || await turns.count()) {
      throw new Error('网页没有停在新对话。');
    }

    step = 'tools / imageOption / activeImageOption';
    await enterImagePrompt(page, composer, site, prompt);
    if (attachments.length) {
      step = 'tools / upload';
      await uploadAttachments(page, site, requestedId, attachments);
    }
    step = 'send';
    if (conversationId(page.url(), site) !== requestedId) throw new Error('发送前对话地址发生变化，请重新运行。');
    await locate(page, locators.send).click({ timeout: attachments.length ? UPLOAD_TIMEOUT : UI_TIMEOUT });

    step = RESULT_STEP;
    const readyPreview = locators.viewer ? locators.preview : `${locators.preview}:has(${locators.download.css}:enabled)`;
    const [turn] = await Promise.all([
      waitForResult(page, locators, previousKey, readyPreview),
      page.waitForURL((url) => {
        const id = conversationId(url, site);
        return Boolean(id && (!requestedId || id === requestedId));
      }, { timeout: GENERATION_TIMEOUT, waitUntil: 'commit' }),
    ]);
    if (!turn.hasImage) throw new Error(`${site.title} 已回复，但本轮没有可下载的图片。`);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(turn.key)) throw new Error('网页返回了无法识别的轮次编号。');

    step = 'preview / viewer / download';
    const resultTurn = turns.and(page.locator(`[${locators.turnKey}="${turn.key}"]`));
    const preview = resultTurn.locator(readyPreview).first();
    const id = conversationId(page.url(), site);
    if (!id || (requestedId && requestedId !== id)) throw new Error('下载前对话地址发生变化。');
    const original = await downloadOriginal(page, site, headless, preview, id);
    if (conversationId(page.url(), site) !== id) throw new Error('下载时对话地址发生变化。');
    return { image_path: await publishOriginal(original, imagePath), conversation_id: id };
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    if (step === 'account') throw new Error(`未检测到 ${site.title} 登录。请运行 node generate.mjs --platform ${platform} --login。`);
    if (step === RESULT_STEP) throw new Error(`${site.title} 在等待时间内未发现本轮可下载的图片（${step}）。请在原对话检查生成进度。`);
    throw new Error(`${site.title} 网页等待超时（${step}）。可检查脚本顶部的对应定位规则。`);
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      platform: { type: 'string' },
      attach: { type: 'string', multiple: true },
      login: { type: 'boolean' },
      help: { type: 'boolean' },
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const [prompt, path, requestedId] = positionals;
  const validGeneration = positionals.length >= 2 && positionals.length <= 3 && prompt?.trim() && path?.trim();
  const attachmentArgs = values.attach ?? [];
  if (values.login ? positionals.length !== 0 || attachmentArgs.length > 0 : !validGeneration) throw new Error(USAGE);

  const config = await loadConfig();
  const platform = values.platform ?? config.platform ?? 'gemini';
  if (!Object.hasOwn(PLATFORMS, platform)) throw new Error('--platform 只接受 gemini 或 chatgpt。');
  const site = PLATFORMS[platform];
  const channel = config.browser ?? 'chrome';
  const headless = typeof config.headless === 'boolean' ? config.headless : (config.headless?.[platform] ?? false);
  const selectedProfile = config.profiles?.[platform];
  const profileDir = selectedProfile ? resolve(dirname(CONFIG_PATH), selectedProfile) : join(homedir(), '.image-generator', platform, channel);

  if (values.login) {
    await openLoginWindow(channel, profileDir, site);
    return;
  }
  if (requestedId !== undefined && !site.idPattern.test(requestedId)) {
    throw new Error(`${site.title} 的对话 ID 是网页地址 ${site.chatPath} 后面的编号。`);
  }
  const imagePath = resolve(path);
  if (!SUPPORTED_EXTENSIONS.includes(extname(imagePath).toLowerCase())) {
    throw new Error('保存路径请使用 .png、.jpg、.jpeg、.webp、.gif，或省略扩展名。');
  }
  const attachments = await Promise.all(attachmentArgs.map(async (path) => {
    if (!path.trim()) throw new Error('附件路径不能为空。');
    const file = resolve(path);
    const info = await stat(file).catch((error) => {
      throw new Error(`无法读取附件：${file}`, { cause: error });
    });
    if (!info.isFile()) throw new Error(`附件必须是文件：${file}`);
    await access(file, constants.R_OK).catch((error) => {
      throw new Error(`无法读取附件：${file}`, { cause: error });
    });
    return file;
  }));
  await mkdir(dirname(imagePath), { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    channel,
    headless,
    chromiumSandbox: true,
    acceptDownloads: true,
    timeout: UI_TIMEOUT,
  });
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(UI_TIMEOUT);
  try {
    const url = requestedId ? new URL(site.chatPath + requestedId, site.home).href : site.home;
    const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
    checkPageAccess(response, site, headless);
    console.log(JSON.stringify(await generateOnPage(page, { platform, site, headless, prompt, imagePath, requestedId, attachments })));
  } catch (error) {
    const id = conversationId(page.url(), site);
    if (id) console.error(`网页对话 ID：${id}`);
    throw error;
  } finally {
    await context.close();
  }
}

try {
  await main();
} catch (error) {
  const detail = error.name === 'TimeoutError'
    ? '浏览器启动或打开网页超时。请检查网络和专用浏览器窗口是否已关闭。'
    : error.message.split('\nCall log:')[0];
  console.error(detail);
  process.exitCode = 1;
}

// Headless DOM controller for gemini.google.com via pure CDP (zero popups, zero dialogs, zero focus theft)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { browserManager, DEFAULT_PROFILE_DIR, validateProxyUrl } from "./browser.mjs";
import { KIND_LABELS, MORE_TOOLS_RE, SELECTORS, TOOL_PATTERNS, UPLOAD_ITEM_RE } from "./selectors.mjs";
import { enqueueTask, getBusyTaskId, isBusy, withBrowserLock } from "./tasks.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DOWNLOAD_SAVE_DIR = process.env.PLUGIN_DATA
  ? path.join(process.env.PLUGIN_DATA, "downloads")
  : path.join(os.homedir(), "Downloads", "gemini-web-mcp");
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const CHAT_ID_RE = /\/app\/([a-z0-9]+)/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function validateLocalFilePath(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw new Error("Invalid file path: must be a non-empty string");
  }
  const raw = filePath.trim();
  if (/^(\\\\|\/\/|\\\\\?\\|\\\\\.\\)/.test(raw)) {
    throw new Error(`Rejected non-local or device path: ${raw}`);
  }
  const abs = path.resolve(raw);
  if (!/^[a-zA-Z]:\\/.test(abs)) {
    throw new Error(`Rejected non-local path: ${abs}`);
  }
  if (!fs.existsSync(abs)) {
    throw new Error(`File not found: ${abs}`);
  }
  const stat = fs.statSync(abs);
  if (!stat.isFile()) {
    throw new Error(`Path is not a regular file: ${abs}`);
  }
  return abs;
}

export function validateDestinationDir(dirPath) {
  if (!dirPath) return DEFAULT_DOWNLOAD_SAVE_DIR;
  if (typeof dirPath !== "string" || !dirPath.trim()) {
    throw new Error("Invalid saveImagesDir: must be a non-empty string");
  }
  const raw = dirPath.trim();
  if (/^(\\\\|\/\/|\\\\\?\\|\\\\\.\\)/.test(raw)) {
    throw new Error(`Rejected non-local destination directory: ${raw}`);
  }
  const abs = path.resolve(raw);
  if (!/^[a-zA-Z]:\\/.test(abs)) {
    throw new Error(`Rejected non-local destination directory: ${abs}`);
  }
  if (fs.existsSync(abs) && !fs.statSync(abs).isDirectory()) {
    throw new Error(`Destination path exists and is not a directory: ${abs}`);
  }
  return abs;
}

// Helper injected inside page calls to find the first visible matching element
const FIND_FIRST_JS = `
function __findFirst(sels) {
  for (const s of sels) {
    const els = document.querySelectorAll(s);
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
  }
  return null;
}
`;

// Minimal semantic HTML-to-Markdown serializer (exported helper script for response nodes)
const NODE_TO_MD_JS = `
function __nodeToMd(root) {
  if (!root) return '';
  function walk(node) {
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    const tag = node.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'mat-icon') return '';
    if (tag === 'button') return '';
    if (tag === 'br') return '\\n';
    if (tag === 'pre') {
      const code = node.querySelector('code');
      const cls = code ? (code.className || '') : '';
      const lang = (cls.match(/language-([\\w+-]+)/) || [])[1] || '';
      const txt = (code ? code.innerText : node.innerText || '').replace(/\\n+$/, '');
      return '\\n\`\`\`' + lang + '\\n' + txt + '\\n\`\`\`\\n\\n';
    }
    if (tag === 'code') return '\`' + (node.innerText || '') + '\`';
    const children = [...node.childNodes].map(walk).join('');
    if (/^h[1-6]$/.test(tag)) return '\\n' + '#'.repeat(Number(tag[1])) + ' ' + children.trim() + '\\n\\n';
    if (tag === 'p') return children.trim() ? children.trim() + '\\n\\n' : '';
    if (tag === 'li') return '- ' + children.trim() + '\\n';
    if (tag === 'ul' || tag === 'ol') return '\\n' + children + '\\n';
    if (tag === 'strong' || tag === 'b') return children.trim() ? '**' + children.trim() + '**' : '';
    if (tag === 'a' && node.href && /^https?:/.test(node.href)) return '[' + (children.trim() || node.href) + '](' + node.href + ')';
    if (tag === 'blockquote') return children.trim().split('\\n').map(l => '> ' + l).join('\\n') + '\\n\\n';
    return children;
  }
  const md = walk(root).replace(/\\n{3,}/g, '\\n\\n').trim();
  return md || (root.innerText || '').trim();
}
`;

export function parseExtensionFromMimeOrName(mime, suggestedName) {
  if (suggestedName && IMAGE_EXT_RE.test(suggestedName)) {
    return path.extname(suggestedName).toLowerCase();
  }
  const m = String(mime || "").toLowerCase();
  if (m.includes("png")) return ".png";
  if (m.includes("webp")) return ".webp";
  if (m.includes("gif")) return ".gif";
  return ".jpg";
}

async function readPageState(page) {
  return await page.eval(`(() => {
    ${FIND_FIRST_JS}
    const url = location.href;
    const isAuthPage = /accounts\\.google\\.com/i.test(url);
    const hasSignInBtn = [...document.querySelectorAll('a, button')].some(el => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const href = el.href || '';
      const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
      return /accounts\\.google\\.com\\/ServiceLogin/i.test(href) || /^(登录|Sign in)$/i.test(txt);
    });
    const hasAccount = !!__findFirst(${JSON.stringify(SELECTORS.accountBadge)});
    const promptEl = __findFirst(${JSON.stringify(SELECTORS.promptInput)});
    const modeBtn = __findFirst(${JSON.stringify(SELECTORS.modePickerButton)});
    const stopBtn = __findFirst(${JSON.stringify(SELECTORS.stopButton)});
    const bodyText = (document.body?.innerText || '').slice(0, 1200);
    const isCaptcha = /verify you are human|captcha|unusual traffic/i.test(bodyText);
    const isRateLimited = /rate limit|too many requests|达到上限|稍后再试/i.test(bodyText);
    const responses = document.querySelectorAll('model-response').length;
    const userTurns = document.querySelectorAll('user-query').length;
    const dlCount = [...document.querySelectorAll('model-response button[aria-label="更多选项"], model-response button[aria-label="More options"], ' + ${JSON.stringify(SELECTORS.downloadImageButton.join(","))})]
      .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length;
    const imgCount = [...document.querySelectorAll('model-response img')]
      .filter(img => img.naturalWidth > 200).length;
    const loggedIn = !isAuthPage && (hasAccount || (!!promptEl && !hasSignInBtn && !/登录即可保存/.test(bodyText)));
    return {
      url,
      title: document.title,
      isAuthPage,
      isCaptcha,
      isRateLimited,
      loggedIn,
      hasAccount,
      hasPrompt: !!promptEl,
      hydrated: !!(hasAccount && promptEl && modeBtn),
      currentMode: modeBtn ? (modeBtn.getAttribute('aria-label') || modeBtn.innerText || '').trim() : null,
      generating: !!stopBtn,
      responseCount: responses,
      userTurnCount: userTurns,
      downloadBtnCount: dlCount,
      imageCount: imgCount
    };
  })()`);
}

async function getStatusUnlocked({ proxy } = {}) {
  const alive = await browserManager.isCdpAlive();
  if (!alive) {
    return {
      running: false,
      cdpReady: false,
      loggedIn: false,
      profileDir: DEFAULT_PROFILE_DIR,
      busy: isBusy(),
      busyTaskId: getBusyTaskId()
    };
  }
  const { page } = await browserManager.ensureBrowser({ proxy });
  const state = await readPageState(page);
  return {
    running: true,
    cdpReady: true,
    profileDir: DEFAULT_PROFILE_DIR,
    ...state,
    busy: isBusy(),
    busyTaskId: getBusyTaskId()
  };
}

export async function getStatus(opts = {}) {
  return withBrowserLock(() => getStatusUnlocked(opts));
}

export async function resetBrowser(opts = {}) {
  const safeProxy = validateProxyUrl(opts.proxy);
  return withBrowserLock(() => browserManager.reset({ proxy: safeProxy }));
}

async function ensureReadyUnlocked({ proxy } = {}) {
  const { page } = await browserManager.ensureBrowser({ proxy });
  // Wait up to 15s for Angular SPA to hydrate account badge, prompt composer, and mode picker
  const deadline = Date.now() + 15000;
  let state = await readPageState(page);
  while (!state.hydrated && !state.isAuthPage && !state.isCaptcha && Date.now() < deadline) {
    await sleep(600);
    state = await readPageState(page);
  }
  if (state.isCaptcha) {
    throw new Error("CAPTCHA_REQUIRED: Google presented an anti-bot challenge. Run `npm run login` to complete it manually.");
  }
  if (state.isAuthPage || !state.loggedIn) {
    throw new Error(
      `AUTH_REQUIRED: Gemini web profile is not signed in (${DEFAULT_PROFILE_DIR}). Run \`npm run login\` in gemini-web-mcp once to sign in manually.`
    );
  }
  return { page, state };
}

async function listChatsUnlocked() {
  const { page, state } = await ensureReadyUnlocked();
  const chats = await page.eval(`(() => {
    const links = [...document.querySelectorAll(${JSON.stringify(SELECTORS.sidebarChatLinks)})];
    const seen = new Set();
    const out = [];
    for (const a of links) {
      const href = a.href || '';
      const m = href.match(/\\/app\\/([a-z0-9]+)/i);
      if (!m || seen.has(m[1])) continue;
      const r = a.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      seen.add(m[1]);
      out.push({ id: m[1], title: (a.innerText || a.getAttribute('aria-label') || '').trim(), url: href });
    }
    return out;
  })()`);
  return { currentUrl: state.url, count: chats.length, chats };
}

export async function listChats() {
  return withBrowserLock(() => listChatsUnlocked());
}

async function switchChatUnlocked({ chatId, title, newChat = false, temporary = false }) {
  const { page } = await ensureReadyUnlocked();

  if (temporary) {
    const res = await page.eval(`(() => {
      ${FIND_FIRST_JS}
      const btn = __findFirst(${JSON.stringify(SELECTORS.temporaryChatButton)});
      if (btn) { btn.click(); return { ok: true }; }
      const txt = (document.body?.innerText || '');
      if (/临时对话|Temporary chat/i.test(txt.slice(0, 600))) return { ok: true, alreadyTemporary: true };
      return { ok: false };
    })()`);
    if (!res?.ok) throw new Error("Failed to open temporary chat button in Gemini web UI");
    await sleep(800);
    return { ok: true, mode: "temporary", alreadyTemporary: !!res.alreadyTemporary };
  }

  if (newChat) {
    const clicked = await page.eval(`(() => {
      ${FIND_FIRST_JS}
      const el = __findFirst(${JSON.stringify(SELECTORS.newChatLink)});
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!clicked) {
      await page.send("Page.navigate", { url: "https://gemini.google.com/app" });
      await browserManager.waitForLoad(12000);
    } else {
      await sleep(800);
    }
    const after = await readPageState(page);
    if (!after.hasPrompt) throw new Error("Failed to verify new chat composer after navigation");
    return { ok: true, mode: "new_chat", url: after.url };
  }

  const { chats } = await listChatsUnlocked();
  let target = null;
  if (chatId) {
    const want = String(chatId).trim().toLowerCase();
    target = chats.find((c) => c.id.toLowerCase() === want);
    if (!target) {
      // Allow direct navigation to exact chat ID if not currently visible in sidebar
      if (!/^[a-z0-9]+$/i.test(want)) throw new Error(`Invalid chatId format: ${chatId}`);
      await page.send("Page.navigate", { url: `https://gemini.google.com/app/${want}` });
      await browserManager.waitForLoad(12000);
      const after = await readPageState(page);
      if (!after.url.toLowerCase().includes(want)) {
        throw new Error(`Failed to open chatId ${chatId} (landed on ${after.url})`);
      }
      return { ok: true, switchedTo: { id: want, url: after.url } };
    }
  } else if (title) {
    const want = String(title).trim().toLowerCase();
    target = chats.find((c) => c.title.toLowerCase().includes(want));
    if (!target) throw new Error(`Chat title not found: ${title}`);
  } else {
    throw new Error("switchChat requires chatId, title, newChat, or temporary");
  }

  await page.send("Page.navigate", { url: target.url });
  await browserManager.waitForLoad(12000);
  const after = await readPageState(page);
  if (!after.url.toLowerCase().includes(target.id.toLowerCase())) {
    throw new Error(`Chat switch verification failed: expected ${target.id}, got ${after.url}`);
  }
  return { ok: true, switchedTo: target };
}

export async function switchChat(opts) {
  return withBrowserLock(() => switchChatUnlocked(opts));
}

async function listModesUnlocked() {
  const { page, state } = await ensureReadyUnlocked();
  const opened = await page.eval(`(() => {
    ${FIND_FIRST_JS}
    const btn = __findFirst(${JSON.stringify(SELECTORS.modePickerButton)});
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!opened) return { currentMode: state.currentMode, modes: [] };
  await sleep(400);
  const modes = await page.eval(`(() => {
    const items = [...document.querySelectorAll('[role="menuitemradio"], [role="menuitem"], [role="option"]')];
    return items
      .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
      .map(el => ({
        name: (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim(),
        selected: el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true'
      }))
      .filter(m => m.name && !/上传|云端硬盘|更多工具|Upload|Drive/i.test(m.name));
  })()`);
  await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`).catch(() => {});
  return { currentMode: state.currentMode, modes };
}

export async function listModes() {
  return withBrowserLock(() => listModesUnlocked());
}

async function selectModeUnlocked(page, modeName) {
  const opened = await page.eval(`(() => {
    ${FIND_FIRST_JS}
    const btn = __findFirst(${JSON.stringify(SELECTORS.modePickerButton)});
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!opened) throw new Error("Mode picker button not found on page");
  await sleep(400);
  const q = modeName.trim().toLowerCase();
  const res = await page.eval(`((q) => {
    const items = [...document.querySelectorAll('[role="menuitemradio"], [role="menuitem"], [role="option"], button')];
    const match = items.find(el => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const txt = ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase();
      return txt.includes(q);
    });
    if (!match) return { ok: false };
    match.click();
    return { ok: true, selected: (match.innerText || match.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim() };
  })(${JSON.stringify(q)})`);
  if (!res?.ok) {
    await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`).catch(() => {});
    throw new Error(`Requested mode '${modeName}' not found in mode picker`);
  }
  await sleep(400);
  return res;
}

async function setKindUnlocked(page, kind) {
  const re = KIND_LABELS[kind];
  if (!re) throw new Error(`Unsupported kind: ${kind}`);
  const ok = await page.eval(`((reStr) => {
    const re = new RegExp(reStr, 'i');
    const btns = [...document.querySelectorAll('button')];
    const match = btns.find(b => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && re.test((b.innerText || '').trim());
    });
    if (!match) return false;
    if (match.getAttribute('aria-pressed') !== 'true') match.click();
    return true;
  })(${JSON.stringify(re.source)})`);
  if (!ok) throw new Error(`Kind toggle '${kind}' not found on page`);
  await sleep(300);
}

async function enableToolUnlocked(page, tool) {
  const re = TOOL_PATTERNS[tool];
  if (!re) throw new Error(`Unsupported tool: ${tool}`);
  const opened = await page.eval(`(() => {
    ${FIND_FIRST_JS}
    const btn = __findFirst(${JSON.stringify(SELECTORS.toolsMenuButton)});
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!opened) throw new Error("Tools menu button not found");
  await sleep(400);

  const clickTool = async () =>
    page.eval(`((reStr) => {
      const re = new RegExp(reStr, 'i');
      const items = [...document.querySelectorAll('[role="menuitemcheckbox"], [role="menuitem"], [role="checkbox"]')];
      const match = items.find(el => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const txt = ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '')).trim();
        return re.test(txt);
      });
      if (!match) return { found: false };
      if (match.getAttribute('aria-checked') === 'true' || match.getAttribute('aria-pressed') === 'true') {
        return { found: true, already: true };
      }
      match.click();
      return { found: true, clicked: true };
    })(${JSON.stringify(re.source)})`);

  let r = await clickTool();
  if (!r?.found) {
    // Expand "More tools" submenu if present
    await page.eval(`((reStr) => {
      const re = new RegExp(reStr, 'i');
      const items = [...document.querySelectorAll('[role="menuitem"], button')];
      const more = items.find(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && re.test((el.innerText || el.getAttribute('aria-label') || '').trim());
      });
      if (more) more.click();
    })(${JSON.stringify(MORE_TOOLS_RE.source)})`);
    await sleep(400);
    r = await clickTool();
  }
  if (!r?.found) {
    await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`).catch(() => {});
    throw new Error(`Requested tool '${tool}' not found in tools menu`);
  }
  if (r.already) {
    await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`).catch(() => {});
  }
  await sleep(400);
}

// 100% headless file upload via CDP Page.fileChooserOpened / DOM.setFileInputFiles (zero OS dialog!)
async function uploadFilesUnlocked(page, absPaths) {
  if (!absPaths.length) return [];
  await page.send("Page.setInterceptFileChooserDialog", { enabled: true });
  let off = () => {};
  try {
    const chooserPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for headless file chooser")), 7000);
      off = page.on("Page.fileChooserOpened", (evt) => {
        clearTimeout(timer);
        resolve(evt);
      });
    });

    // Try direct uploader button first, otherwise open Upload & Tools menu -> Upload file
    const directClicked = await page.eval(`(() => {
      const btn = document.querySelector('button[data-test-id="local-images-files-uploader-button"]');
      if (!btn) return false;
      const r = btn.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      btn.click();
      return true;
    })()`);
    if (!directClicked) {
      const opened = await page.eval(`(() => {
        ${FIND_FIRST_JS}
        const btn = __findFirst(${JSON.stringify(SELECTORS.toolsMenuButton)});
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      if (!opened) throw new Error("Upload/tools menu button not found");
      await sleep(350);
      const clickedUpload = await page.eval(`((reStr) => {
        const re = new RegExp(reStr, 'i');
        const items = [...document.querySelectorAll('[role="menuitem"], button')];
        const match = items.find(el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && re.test((el.innerText || el.getAttribute('aria-label') || '').trim());
        });
        if (!match) return false;
        match.click();
        return true;
      })(${JSON.stringify(UPLOAD_ITEM_RE.source)})`);
      if (!clickedUpload) throw new Error("Upload file menu item not found");
    }

    const evt = await chooserPromise;
    await page.send("DOM.setFileInputFiles", {
      files: absPaths,
      backendNodeId: evt.backendNodeId
    });

    // Verify attachments appear in composer
    const names = absPaths.map((p) => path.basename(p).toLowerCase());
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      await sleep(500);
      const ok = await page.eval(`((names) => {
        const txt = (document.body?.innerText || '').toLowerCase();
        const hasRemove = !!document.querySelector('button[aria-label*="移除"], button[aria-label*="Remove"]');
        return hasRemove || names.every(n => txt.includes(n));
      })(${JSON.stringify(names)})`);
      if (ok) return absPaths;
    }
    throw new Error(`Uploaded files not confirmed in composer: ${names.join(", ")}`);
  } finally {
    off();
    await page.send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
  }
}

// 100% headless full-size image download via CDP Browser.setDownloadBehavior (zero Save As dialog!)
// Supports both direct Download button and current Gemini Web's "更多选项 -> 下载" menu inside model-response
async function downloadNewImagesUnlocked(page, browser, prevRespCount, saveDir) {
  const targetDir = validateDestinationDir(saveDir);
  await browserManager.setDownloadDir(targetDir);

  const targets = await page.eval(`((prev) => {
    const resps = [...document.querySelectorAll('model-response')].slice(prev);
    const out = [];
    for (let i = 0; i < resps.length; i++) {
      const r = resps[i];
      const direct = [...r.querySelectorAll(${JSON.stringify(SELECTORS.downloadImageButton.join(","))})]
        .filter(el => el.getBoundingClientRect().width > 0);
      if (direct.length > 0) {
        direct.forEach((_, j) => out.push({ respIdx: prev + i, kind: 'direct', subIdx: j }));
        continue;
      }
      const mores = [...r.querySelectorAll('button[aria-label="更多选项"], button[aria-label="More options"]')]
        .filter(el => el.getBoundingClientRect().width > 0);
      mores.forEach((_, j) => out.push({ respIdx: prev + i, kind: 'menu', subIdx: j }));
    }
    return out;
  })(${prevRespCount})`);

  const saved = [];
  for (const t of targets || []) {
    let offBegin = () => {};
    let offProg = () => {};
    const dlPromise = new Promise((resolve, reject) => {
      let targetGuid = null;
      let suggested = "";
      let mime = "";
      const timer = setTimeout(() => reject(new Error("Timed out waiting for CDP image download")), 25000);
      offBegin = browser.on("Browser.downloadWillBegin", (evt) => {
        if (!targetGuid) {
          targetGuid = evt.guid;
          suggested = evt.suggestedFilename || "";
          mime = evt.url || "";
        }
      });
      offProg = browser.on("Browser.downloadProgress", (evt) => {
        if (targetGuid && evt.guid === targetGuid && evt.state === "completed") {
          clearTimeout(timer);
          resolve({ guid: evt.guid, suggested, mime });
        } else if (targetGuid && evt.guid === targetGuid && evt.state === "canceled") {
          clearTimeout(timer);
          reject(new Error("Headless image download was canceled"));
        }
      });
    });

    try {
      let triggered = false;
      if (t.kind === "direct") {
        triggered = await page.eval(`((respIdx, subIdx) => {
          const r = document.querySelectorAll('model-response')[respIdx];
          const b = r ? [...r.querySelectorAll(${JSON.stringify(SELECTORS.downloadImageButton.join(","))})].filter(el => el.getBoundingClientRect().width > 0)[subIdx] : null;
          if (!b) return false;
          b.click();
          return true;
        })(${t.respIdx}, ${t.subIdx})`);
      } else {
        const opened = await page.eval(`((respIdx, subIdx) => {
          const r = document.querySelectorAll('model-response')[respIdx];
          const b = r ? [...r.querySelectorAll('button[aria-label="更多选项"], button[aria-label="More options"]')].filter(el => el.getBoundingClientRect().width > 0)[subIdx] : null;
          if (!b) return false;
          b.click();
          return true;
        })(${t.respIdx}, ${t.subIdx})`);
        if (opened) {
          await sleep(450);
          triggered = await page.eval(`(() => {
            const items = [...document.querySelectorAll('[role="menuitem"], [role="menu"] button, gem-menu-item, .mat-mdc-menu-item')]
              .filter(el => el.getBoundingClientRect().width > 0);
            const dl = items.find(el => /^(下载|Download|下载完整尺寸)$/i.test((el.innerText || el.getAttribute('aria-label') || '').trim()));
            if (!dl) return false;
            dl.click();
            return true;
          })()`);
        }
      }
      if (!triggered) throw new Error("Image download control not found inside new model-response");

      const dl = await dlPromise;
      const guidPath = path.join(targetDir, dl.guid);
      const safeName = (dl.suggested || `gemini_${Date.now()}`).replace(/[\\/:*?"<>|]/g, "_");
      const ext = parseExtensionFromMimeOrName(dl.mime, safeName);
      const base = IMAGE_EXT_RE.test(safeName) ? safeName : `${safeName}${ext}`;
      let dst = path.join(targetDir, base);
      if (fs.existsSync(dst)) {
        const e = path.extname(base);
        dst = path.join(targetDir, `${path.basename(base, e)}_${Date.now()}${e}`);
      }
      if (fs.existsSync(guidPath)) {
        fs.renameSync(guidPath, dst);
        saved.push(dst);
      } else {
        throw new Error(`Completed download file missing: ${guidPath}`);
      }
    } finally {
      offBegin();
      offProg();
    }
  }
  return saved;
}

export async function askGemini(opts) {
  const {
    prompt,
    newChat = false,
    temporary = false,
    chatId,
    mode,
    kind,
    tool,
    files = [],
    saveImagesDir,
    waitSec = 25,
    maxWaitSec = 600,
    proxy
  } = opts;

  if (typeof prompt !== "string" || !prompt.trim()) {
    throw new Error("prompt must be a non-empty string");
  }
  const validatedFiles = (files || []).map(validateLocalFilePath);
  const validatedSaveDir = saveImagesDir ? validateDestinationDir(saveImagesDir) : undefined;

  const { task, done } = enqueueTask(prompt, async (updateProgress) => {
    const { page, state } = await ensureReadyUnlocked({ proxy });
    if (state.generating) {
      throw new Error("Headless Gemini page is currently generating a response. Wait until it finishes.");
    }

    if (temporary || newChat || chatId) {
      await switchChatUnlocked({ chatId, newChat, temporary });
    }
    if (kind) await setKindUnlocked(page, kind);
    if (mode) await selectModeUnlocked(page, mode);
    if (tool) await enableToolUnlocked(page, tool);
    const uploadedFiles = await uploadFilesUnlocked(page, validatedFiles);

    // Baseline counts before submitting
    const before = await readPageState(page);

    // Focus prompt editor and insert text via CDP Input.insertText (handles multiline + Angular/Quill reactivity cleanly)
    const focused = await page.eval(`(() => {
      ${FIND_FIRST_JS}
      const el = __findFirst(${JSON.stringify(SELECTORS.promptInput)});
      if (!el) return false;
      el.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    })()`);
    if (!focused) throw new Error("Prompt input editor not found in Gemini web page");
    await page.send("Input.insertText", { text: prompt });

    // Wait up to 3s for Send button to mount & enable after Angular/Quill updates
    const sendDeadline = Date.now() + 3000;
    let sent = false;
    while (Date.now() < sendDeadline && !sent) {
      await sleep(250);
      sent = await page.eval(`(() => {
        ${FIND_FIRST_JS}
        const btn = __findFirst(${JSON.stringify(SELECTORS.sendButton)});
        if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
        btn.click();
        return true;
      })()`);
    }
    if (!sent) {
      await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    }

    // Wait for response generation to start and complete
    await sleep(1200);
    const hardDeadline = Date.now() + Math.max(30, maxWaitSec) * 1000;
    let lastText = "";
    let stableCount = 0;
    let completed = false;
    let finalState = before;

    while (Date.now() < hardDeadline) {
      const snap = await page.eval(`((prevRespCount, prevDlCount) => {
        ${FIND_FIRST_JS}
        ${NODE_TO_MD_JS}
        const stopBtn = __findFirst(${JSON.stringify(SELECTORS.stopButton)});
        const resps = document.querySelectorAll('model-response');
        const newRespCount = resps.length;
        let text = '';
        if (newRespCount > prevRespCount) {
          const last = resps[newRespCount - 1];
          const content = last.querySelector('message-content') || last;
          text = __nodeToMd(content);
        }
        const imgCount = [...document.querySelectorAll('model-response img')]
          .filter(img => img.naturalWidth > 200).length;
        const bodyTxt = (document.body?.innerText || '').slice(0, 1200);
        const rateLimited = /rate limit|too many requests|达到上限|配额已用完/i.test(bodyTxt);
        return {
          url: location.href,
          generating: !!stopBtn,
          newRespCount,
          newImageCount: Math.max(0, imgCount - prevDlCount),
          text,
          rateLimited
        };
      })(${before.responseCount}, ${before.imageCount || 0})`);

      if (snap.rateLimited && !snap.text && snap.newImageCount === 0) {
        throw new Error("RATE_LIMITED: Gemini web reported a rate or quota limit.");
      }

      finalState = snap;
      updateProgress({ partialText: snap.text, generating: snap.generating });

      const hasNewTurn = snap.newRespCount > before.responseCount || snap.newImageCount > 0;
      const hasOutput = snap.text.length > 0 || snap.newImageCount > 0;
      if (!snap.generating && hasNewTurn && hasOutput) {
        if (snap.text === lastText) {
          stableCount++;
          if (stableCount >= 2) {
            completed = true;
            break;
          }
        } else {
          stableCount = 0;
          lastText = snap.text;
        }
      } else {
        stableCount = 0;
        if (snap.text) lastText = snap.text;
      }
      await sleep(1200);
    }

    if (!completed) {
      const err = new Error(
        `Timed out after ${maxWaitSec}s waiting for Gemini web response${lastText ? ` (partial length: ${lastText.length})` : ""}`
      );
      err.code = "ETIMEDOUT";
      throw err;
    }

    const savedImages =
      (tool === "image" || validatedSaveDir) && finalState.newImageCount > 0
        ? await downloadNewImagesUnlocked(page, browserManager.browserCdp, before.responseCount, validatedSaveDir)
        : [];

    return {
      text: lastText,
      url: finalState.url,
      chatId: (finalState.url.match(CHAT_ID_RE) || [])[1] || null,
      uploadedFiles,
      savedImages
    };
  });

  const waitMs = Math.max(1, Math.min(waitSec, 120)) * 1000;
  const race = await Promise.race([
    done.then((res) => ({ finished: true, res })).catch((err) => ({ finished: true, err })),
    sleep(waitMs).then(() => ({ finished: false }))
  ]);

  if (race.finished) {
    if (race.err) throw race.err;
    return { status: "done", taskId: task.id, ...race.res };
  }

  return {
    status: task.status,
    taskId: task.id,
    generating: !!task.generating,
    partialText: task.partialText || "",
    note: `Task is still running in headless Gemini. Call gemini_get_task({ taskId: "${task.id}" }) to retrieve the final result.`
  };
}

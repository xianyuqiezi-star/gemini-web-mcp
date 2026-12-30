// Zero-dependency headless Chrome + raw CDP WebSocket client (Node 26 native fetch + WebSocket)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PROFILE_DIR =
  process.env.GEMINI_WEB_PROFILE_DIR ||
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "gemini-web-mcp", "profile");

export const DEFAULT_CDP_PORT = Number(process.env.GEMINI_WEB_CDP_PORT || 9233);
const GEMINI_URL = "https://gemini.google.com/app";
const PROXY_URL_RE = /^(https?|socks5h?|socks4a?):\/\/[a-zA-Z0-9._:-]+(?::\d{1,5})?$/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function validateProxyUrl(proxy) {
  if (proxy === undefined || proxy === null || proxy === "") return null;
  if (typeof proxy !== "string") throw new Error("Invalid proxy: must be a string");
  const trimmed = proxy.trim();
  if (!PROXY_URL_RE.test(trimmed)) {
    throw new Error("Invalid proxy URL: expected scheme://host[:port] without whitespace or credentials");
  }
  const u = new URL(trimmed);
  if (u.username || u.password || (u.pathname !== "" && u.pathname !== "/") || u.search || u.hash) {
    throw new Error("Invalid proxy URL: path, query, fragment, or embedded credentials are not allowed");
  }
  return trimmed;
}

export function resolveChromeExe() {
  if (process.env.GEMINI_CHROME_EXE && fs.existsSync(process.env.GEMINI_CHROME_EXE)) {
    return process.env.GEMINI_CHROME_EXE;
  }
  const candidates = [
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft", "Edge", "Application", "msedge.exe")
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("Chrome/Edge executable not found. Set GEMINI_CHROME_EXE.");
}

async function fetchJson(url, timeoutMs = 2500) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  async connect(timeoutMs = 8000) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error(`CDP WebSocket connect timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      ws.addEventListener("open", () => {
        clearTimeout(timer);
        this.ws = ws;
        this.closed = false;
        resolve();
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error connecting to ${this.wsUrl}`));
      });
      ws.addEventListener("close", () => {
        if (this.ws !== ws && this.ws !== null) return;
        this.closed = true;
        this.ws = null;
        for (const [id, item] of this.pending) {
          clearTimeout(item.timer);
          item.reject(new Error("CDP connection closed"));
          this.pending.delete(id);
        }
      });
      ws.addEventListener("message", (evt) => {
        if (this.ws !== ws) return;
        let msg;
        try {
          msg = JSON.parse(String(evt.data));
        } catch {
          return;
        }
        if (msg.id !== undefined) {
          const item = this.pending.get(msg.id);
          if (!item) return;
          this.pending.delete(msg.id);
          clearTimeout(item.timer);
          if (msg.error) {
            item.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            item.resolve(msg.result);
          }
          return;
        }
        if (msg.method) {
          const fns = this.listeners.get(msg.method);
          if (fns) {
            for (const fn of [...fns]) {
              try { fn(msg.params); } catch {}
            }
          }
        }
      });
    });
  }

  on(method, fn) {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  send(method, params = {}, timeoutMs = 25000) {
    if (!this.ws || this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP session not connected (calling ${method})`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timed out after ${timeoutMs}ms on ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  async eval(expression, { awaitPromise = true, timeoutMs = 25000 } = {}) {
    const res = await this.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise, userGesture: true },
      timeoutMs
    );
    if (res?.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || "JS evaluation failed";
      throw new Error(desc);
    }
    return res?.result?.value;
  }

  close() {
    this.closed = true;
    const ws = this.ws;
    this.ws = null;
    for (const [id, item] of this.pending) {
      clearTimeout(item.timer);
      item.reject(new Error("CDP session closed"));
      this.pending.delete(id);
    }
    this.listeners.clear();
    if (ws) {
      try { ws.close(); } catch {}
    }
  }
}

class HeadlessBrowserManager {
  constructor() {
    this.proc = null;
    this.port = DEFAULT_CDP_PORT;
    this.profileDir = DEFAULT_PROFILE_DIR;
    this.pageCdp = null;
    this.browserCdp = null;
    this.owned = false;
    this.proxy = null;
  }

  get baseUrl() {
    return `http://127.0.0.1:${this.port}`;
  }

  async isCdpAlive() {
    try {
      const ver = await fetchJson(`${this.baseUrl}/json/version`, 1500);
      return !!ver?.webSocketDebuggerUrl;
    } catch {
      return false;
    }
  }

  async ensureBrowser({ proxy } = {}) {
    const safeProxy = validateProxyUrl(proxy);
    if (safeProxy !== null) this.proxy = safeProxy;

    if (!(await this.isCdpAlive())) {
      this.disconnectSessions();
      fs.mkdirSync(this.profileDir, { recursive: true });
      const exe = resolveChromeExe();
      const args = [
        "--headless=new",
        `--user-data-dir=${this.profileDir}`,
        "--remote-debugging-address=127.0.0.1",
        `--remote-debugging-port=${this.port}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-features=LocalNetworkAccessChecks",
        "--window-size=1440,960",
        GEMINI_URL
      ];
      if (this.proxy) args.push(`--proxy-server=${this.proxy}`);

      const proc = spawn(exe, args, {
        stdio: "ignore",
        windowsHide: true,
        detached: false
      });
      proc.on("exit", () => {
        if (this.proc === proc) {
          this.proc = null;
          this.owned = false;
          this.disconnectSessions();
        }
      });
      this.proc = proc;
      this.owned = true;

      const deadline = Date.now() + 15000;
      let alive = false;
      while (Date.now() < deadline) {
        if (await this.isCdpAlive()) {
          alive = true;
          break;
        }
        await sleep(300);
      }
      if (!alive) {
        this.stop();
        throw new Error(
          `Headless Chrome failed to open CDP on 127.0.0.1:${this.port}. Make sure no login Chrome window is still holding profile lock (${this.profileDir}).`
        );
      }
    }

    await this.ensurePageSession();
    return { page: this.pageCdp, browser: this.browserCdp };
  }

  async ensurePageSession() {
    if (this.pageCdp && !this.pageCdp.closed && this.browserCdp && !this.browserCdp.closed) {
      return;
    }
    this.disconnectSessions();

    const ver = await fetchJson(`${this.baseUrl}/json/version`, 3000);
    const browserCdp = new CdpSession(ver.webSocketDebuggerUrl);
    await browserCdp.connect();
    this.browserCdp = browserCdp;

    const list = await fetchJson(`${this.baseUrl}/json/list`, 3000);
    let target =
      (list || []).find((t) => t.type === "page" && /gemini\.google\.com/i.test(t.url || "")) ||
      (list || []).find((t) => t.type === "page" && !/^devtools:|^chrome-extension:/i.test(t.url || ""));

    if (!target) {
      const created = await fetchJson(`${this.baseUrl}/json/new?${encodeURIComponent(GEMINI_URL)}`, 4000);
      target = created;
    }
    if (!target?.webSocketDebuggerUrl) {
      throw new Error("Could not find or create a page target in headless Chrome");
    }

    const pageCdp = new CdpSession(target.webSocketDebuggerUrl);
    await pageCdp.connect();
    await pageCdp.send("Page.enable");
    await pageCdp.send("Runtime.enable");
    await pageCdp.send("DOM.enable");
    this.pageCdp = pageCdp;

    const curHref = await pageCdp.eval("location.href", { timeoutMs: 3000 }).catch(() => "");
    if (!/gemini\.google\.com|accounts\.google\.com/i.test(curHref || "")) {
      await this.waitForLoad(15000, /gemini\.google\.com|accounts\.google\.com/i);
      const afterWait = await pageCdp.eval("location.href", { timeoutMs: 3000 }).catch(() => "");
      if (!/gemini\.google\.com|accounts\.google\.com/i.test(afterWait || "")) {
        await pageCdp.send("Page.navigate", { url: GEMINI_URL });
        await this.waitForLoad(15000, /gemini\.google\.com|accounts\.google\.com/i);
      }
    }
  }

  async waitForLoad(timeoutMs = 15000, expectedUrlRe = null) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const snap = await this.pageCdp.eval("({ ready: document.readyState, href: location.href })", { timeoutMs: 3000 });
        const urlOk = !expectedUrlRe || expectedUrlRe.test(snap?.href || "");
        if (urlOk && (snap?.ready === "complete" || snap?.ready === "interactive")) {
          await sleep(800);
          return;
        }
      } catch {}
      await sleep(300);
    }
  }

  async setDownloadDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
    await this.browserCdp.send("Browser.setDownloadBehavior", {
      behavior: "allowAndName",
      downloadPath: dir,
      eventsEnabled: true
    });
  }

  disconnectSessions() {
    if (this.pageCdp) {
      this.pageCdp.close();
      this.pageCdp = null;
    }
    if (this.browserCdp) {
      this.browserCdp.close();
      this.browserCdp = null;
    }
  }

  stop() {
    this.disconnectSessions();
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      this.owned = false;
      try { p.kill(); } catch {}
    }
  }

  async reset({ proxy } = {}) {
    if (this.browserCdp && !this.browserCdp.closed) {
      await this.browserCdp.send("Browser.close").catch(() => {});
    }
    this.stop();
    await sleep(600);
    await this.ensureBrowser({ proxy });
    return { ok: true, profileDir: this.profileDir, port: this.port };
  }
}

export const browserManager = new HeadlessBrowserManager();

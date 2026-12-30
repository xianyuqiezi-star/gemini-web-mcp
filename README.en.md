# gemini-web-mcp

[中文 README](README.md)

Zero-dependency **headless Chrome + raw CDP** MCP server & Antigravity plugin for driving `gemini.google.com` completely silently in the background.

## Highlights
- **100% Silent**: Runs via `--headless=new` with zero visible windows, zero Save As dialogs, zero Open File dialogs, and zero focus theft.
- **Zero External Dependencies**: Uses Node.js built-in `fetch` + `WebSocket` directly over Chrome DevTools Protocol (no Playwright/Puppeteer downloads).
- **Silent Full-Size Image Downloads**: Uses CDP `Browser.setDownloadBehavior` (`allowAndName`) with download event correlation to save full-size generated images without dialogs.
- **Silent File Uploads**: Uses CDP `Page.setInterceptFileChooserDialog` + `DOM.setFileInputFiles` for local file/image uploads.
- **Clean Manual Sign-In**: `npm run login` opens a clean isolated Chrome window with **no CDP port and no automation flags** so Google Sign-In works normally without touching your everyday browser profile.
- **Safety & Reliability**: No reverse proxy, no fingerprint spoofing. Shared single-flight lock, bounded async task queue, strict argument & local-path validation, proxy URL validation (no shell interpolation), hardened `Content-Length`/NDJSON framing, graceful EOF shutdown, and fail-closed handling for auth expiry, CAPTCHAs, and rate limits.

## Requirements
- Windows 10/11 (tested on Chrome 159 + Node.js 26.13.1)
- Node.js >= 22 (built-in `fetch` and global `WebSocket`)
- Local Google Chrome or Microsoft Edge (override via `GEMINI_CHROME_EXE`)

## Quick Start

### 1. One-Time Manual Sign-In
```bash
npm run login
```
Sign in to `https://gemini.google.com/app` in the opened Chrome window, then **close** that window completely to release the profile lock.

Default isolated profile: `%LOCALAPPDATA%\gemini-web-mcp\profile` (override via `GEMINI_WEB_PROFILE_DIR`).

### 2. Run Tests
```bash
npm run test:unit
npm run test:smoke
```

### 3. Configure in MCP Client / Antigravity
```json
{
  "mcpServers": {
    "gemini-web": {
      "command": "node",
      "args": ["/path/to/gemini-web-mcp/src/index.mjs"]
    }
  }
}
```
This repository also ships `plugin.json`, `mcp_config.json`, `assets/logo.svg`, and `skills/gemini-web/SKILL.md` for direct Antigravity plugin packaging.

## Tools

| Tool | Description |
| :--- | :--- |
| `gemini_status` | Check headless Chrome, CDP, auth state, active mode, and URL |
| `gemini_ask` | Send prompts silently (`newChat`, `temporary`, `chatId`, `mode`, `kind`, `tool`, `files`, `saveImagesDir`, `waitSec`, `maxWaitSec`, `proxy`) |
| `gemini_get_task` | Poll an async `taskId` or list recent tasks |
| `gemini_chats` | List sidebar chats, switch chats, or open a new/temporary chat |
| `gemini_list_modes` | List available models/modes on the signed-in account |
| `gemini_reset` | Restart headless Chrome to recover a stuck tab or apply a proxy |

## Environment Variables (Optional)
- `GEMINI_CHROME_EXE` — Custom Chrome/Edge executable path
- `GEMINI_WEB_PROFILE_DIR` — Custom isolated user-data-dir path
- `GEMINI_WEB_CDP_PORT` — Custom loopback CDP port (default `9233`, bound to `127.0.0.1`)
- `PLUGIN_DATA` — Stores default image downloads under `${PLUGIN_DATA}/downloads` (safe for read-only plugin installs)

## Notes & Disclaimers
- Does **not** run any proxy server, extract/exfiltrate cookies or tokens, or spoof UA/TLS/Canvas fingerprints.
- Passes `--disable-features=LocalNetworkAccessChecks` solely so newer Chrome builds do not block `lh3.googleusercontent.com` images when a transparent router proxy uses Fake-IP ranges (`198.18.x.x` / `fc00::`).
- DOM selectors are centralized in `src/selectors.mjs` and may need updates when Google updates the web UI.
- Primarily verified on Windows; keep request rates reasonable to avoid triggering Google rate limits.

## License
[MIT](LICENSE)

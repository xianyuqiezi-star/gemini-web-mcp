---
name: gemini-web
description: Silently delegate prompts, Deep Research, local file uploads, or full-size image generation to gemini.google.com via the zero-dependency `gemini-web` headless Chrome CDP MCP server (zero popups, zero focus theft). Use whenever the user asks to call Gemini Web silently, save primary coding-agent quota, or generate/download images in the background.
---

# Gemini Web Headless MCP (`gemini-web`)

1. Check readiness with `gemini_status`.
   - If `loggedIn: false`, ask the user to run `npm run login` in the plugin/repository folder once, sign in to `https://gemini.google.com/app`, and close that clean Chrome window to release the profile lock.
   - If `CAPTCHA_REQUIRED` or `RATE_LIMITED` is returned, stop immediately and report it to the user (never loop or attempt to bypass challenges).
2. Send tasks with `gemini_ask`:
   - Pass `prompt`, and set `newChat: true` (or `temporary: true` for one-off queries) unless continuing a specific `chatId` returned by `gemini_chats`.
   - Optional parameters: `mode` (e.g. `"Helium"`, `"Neon"`, `"Carbon"`, `"Pro"`), `kind` (`"chat"` / `"agent"`), `tool` (`"search"`, `"image"`, `"video"`, `"music"`, `"deep_research"`, `"canvas"`), `files` (local regular file paths uploaded via CDP with zero OS dialog), `saveImagesDir` (full-size images downloaded via CDP with zero Save As dialog), `waitSec` (1–120), `maxWaitSec` (30–1200).
   - If `gemini_ask` returns `status: "running"` and a `taskId`, poll `gemini_get_task({ taskId })` until terminal status (`done`, `error`, or `timeout`).
3. Use `gemini_reset` only if the headless tab becomes unresponsive or to apply a new proxy URL.

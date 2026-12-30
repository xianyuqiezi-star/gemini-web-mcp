# gemini-web-mcp

[English README](README.en.md)

零外部依赖的 **Headless Chrome + 原生 CDP** MCP Server 与 Antigravity 插件，用于在后台完全静默地调用 `gemini.google.com`。

## 特点
- **100% 后台静默**：`--headless=new` 运行，零弹窗、零「另存为」保存框、零「打开」文件选择框、零抢焦点。
- **零外部依赖**：基于 Node.js 原生 `fetch` + `WebSocket` 直连 Chrome CDP（无需安装 `playwright-core` 或额外浏览器内核）。
- **无损原图下载**：通过 CDP `Browser.setDownloadBehavior`（`allowAndName`）与下载事件精确关联，无弹窗直落全尺寸生成图片。
- **无弹窗文件上传**：通过 CDP `Page.setInterceptFileChooserDialog` + `DOM.setFileInputFiles` 上传本地文件/图片。
- **纯净手动登录**：`npm run login` 以独立 Profile 启动无调试端口、无自动化标记的普通 Chrome，正常完成 Google 登录，不碰你的日常浏览器数据。
- **安全与健壮性**：无反代、无指纹篡改；全操作共享单任务互斥锁、有界异步队列、严格工具参数与本地路径校验、代理 URL 校验（无 Shell 拼接）、`Content-Length`/NDJSON 分片解析与 EOF 优雅退出；遇到登录失效、验证码或限流立即熔断。

## 环境要求
- Windows 10/11（已在 Chrome 159 + Node.js 26.13.1 上验证）
- Node.js >= 22（需内置 `fetch` 与全局 `WebSocket`）
- 本机已安装 Google Chrome 或 Microsoft Edge（可通过 `GEMINI_CHROME_EXE` 覆盖路径）

## 快速开始

### 1. 首次手动登录（只需一次）
```bash
npm run login
```
在弹出的独立 Chrome 窗口中登录 `https://gemini.google.com/app`，看到已登录界面后**彻底关闭该窗口**（释放 Profile 锁）。

默认隔离目录：`%LOCALAPPDATA%\gemini-web-mcp\profile`（可通过 `GEMINI_WEB_PROFILE_DIR` 自定义）。

### 2. 运行测试
```bash
npm run test:unit
npm run test:smoke
```

### 3. 接入 MCP 客户端 / Antigravity
作为独立 MCP Server 配置：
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
或直接安装本仓库（含 `plugin.json`、`mcp_config.json`、`skills/gemini-web/SKILL.md`）作为 Antigravity 插件。

## 工具清单

| 工具 | 说明 |
| :--- | :--- |
| `gemini_status` | 检查无头 Chrome、CDP、登录态、当前模型与活跃 URL |
| `gemini_ask` | 静默发送提问（支持 `newChat` / `temporary` / `chatId` / `mode` / `kind` / `tool` / `files` / `saveImagesDir` / `waitSec` / `maxWaitSec` / `proxy`） |
| `gemini_get_task` | 查询长任务 `taskId` 状态与结果（省略则列出近期任务） |
| `gemini_chats` | 列出侧边栏历史对话、切换对话或新建/临时对话 |
| `gemini_list_modes` | 查询当前账号可用模型/模式（如 `自动`、`Helium`、`Neon`、`Carbon`） |
| `gemini_reset` | 重启无头 Chrome 实例以恢复异常标签页或切换代理 |

## 环境变量（可选）
- `GEMINI_CHROME_EXE`：自定义 Chrome/Edge 可执行文件路径
- `GEMINI_WEB_PROFILE_DIR`：自定义隔离 Profile 目录
- `GEMINI_WEB_CDP_PORT`：自定义 CDP 调试端口（默认 `9233`，仅绑定 `127.0.0.1`）
- `PLUGIN_DATA`：默认图片下载目录回退至 `${PLUGIN_DATA}/downloads`（兼容只读插件目录）

## 说明与风险提示
- 本项目不搭建反代、不提取或外传 Cookie/Token、不修改 UA/TLS/Canvas 等浏览器指纹。
- 通过无头浏览器附加 `--disable-features=LocalNetworkAccessChecks` 仅用于避免新版 Chrome 将 Fake-IP 透明代理（`198.18.x.x` / `fc00::`）误判为局域网请求而拦截 `lh3.googleusercontent.com` 图片。
- 网页端 DOM 改版可能影响选择器（集中维护在 `src/selectors.mjs`）；请合理控制调用频率，避免触发 Google 限流。
- 已知限制：当前版本主要在 Windows 上实测验证；`files` 本地文件上传与部分 `tool: "image"` 提交边界仍需按你的页面版本持续校准。

## 开源协议
[MIT](LICENSE)

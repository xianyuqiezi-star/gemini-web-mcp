// Centralized DOM selectors & label patterns for gemini.google.com (update here if UI changes)
export const SELECTORS = {
  promptInput: [
    'rich-textarea .ql-editor[contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    'div[contenteditable="true"][aria-label*="Gemini"]',
    'div[contenteditable="true"][role="textbox"]'
  ],
  sendButton: [
    'button.send-button',
    'button[aria-label*="发送"]',
    'button[aria-label*="Send"]'
  ],
  stopButton: [
    'button.stop-button',
    'button[aria-label*="停止"]',
    'button[aria-label*="Stop"]'
  ],
  newChatLink: [
    'a[aria-label*="发起新对话"]',
    'a[aria-label*="New chat"]',
    'button[aria-label*="发起新对话"]',
    'button[aria-label*="New chat"]',
    'a[href="/app"]'
  ],
  temporaryChatButton: [
    'button[aria-label*="临时对话"]',
    'button[aria-label*="Temporary chat"]'
  ],
  modePickerButton: [
    'button[aria-label*="模式选择器"]',
    'button[aria-label*="mode picker"]',
    'button[aria-label*="Select model"]',
    'bard-mode-switcher button',
    '[data-test-id="bard-mode-menu-button"]'
  ],
  toolsMenuButton: [
    'button[aria-label*="上传和工具"]',
    'button[aria-label*="Upload and tools"]',
    'button[aria-label*="Tools"]',
    'button[aria-label*="工具"]'
  ],
  uploadMenuItem: [
    '[role="menuitem"]',
    'button'
  ],
  fileInput: 'input[type="file"]',
  modelResponse: [
    'model-response',
    '[data-test-id="model-response"]',
    'message-content'
  ],
  userQuery: [
    'user-query',
    '[data-test-id="user-query"]'
  ],
  downloadImageButton: [
    'button[aria-label*="下载完整尺寸"]',
    'button[aria-label*="Download full size"]',
    'button[aria-label*="下载图片"]',
    'button[aria-label*="Download image"]'
  ],
  sidebarChatLinks: 'a[href*="/app/"]',
  accountBadge: [
    'a[href*="accounts.google.com/SignOutOptions"]',
    'button[aria-label*="Google 账号"]',
    'button[aria-label*="Google Account"]'
  ],
  signInButton: [
    'a[href*="accounts.google.com/ServiceLogin"]',
    'button[aria-label*="登录"]',
    'a[aria-label*="Sign in"]'
  ]
};

export const TOOL_PATTERNS = {
  search: /在 Google 上搜索|Google Search/i,
  image: /制作图片|生成图片|Create image|Imagen/i,
  video: /制作视频|Create video/i,
  music: /制作音乐|Create music/i,
  deep_research: /Deep Research|深度研究/i,
  canvas: /Canvas/i
};

export const UPLOAD_ITEM_RE = /上传文件|Upload file/i;
export const MORE_TOOLS_RE = /更多工具|More tools/i;
export const TEMP_HEADER_RE = /^(临时对话|Temporary chat)$/i;
export const KIND_LABELS = {
  chat: /^(对话|Chat)$/i,
  agent: /^(任务|Agent|Task)$/i
};

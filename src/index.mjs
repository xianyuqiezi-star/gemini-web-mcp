#!/usr/bin/env node
// gemini-web-mcp: Zero-dependency headless Chrome + CDP MCP server for gemini.google.com
import path from "node:path";
import { pathToFileURL } from "node:url";
import { browserManager } from "./browser.mjs";
import { askGemini, getStatus, listChats, listModes, resetBrowser, switchChat } from "./gemini.mjs";
import { getTask, listTasks } from "./tasks.mjs";

const SERVER_INFO = { name: "gemini-web-mcp", version: "0.1.0" };
const SUPPORTED_PROTOCOLS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);
const FALLBACK_PROTOCOL = "2024-11-05";
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_HEADER_BYTES = 8 * 1024;
const ALLOWED_KINDS = new Set(["chat", "agent"]);
const ALLOWED_TOOLS = new Set(["search", "image", "video", "music", "deep_research", "canvas"]);
const ALLOWED_CHAT_ACTIONS = new Set(["list", "switch", "new", "temporary"]);

const TOOLS = [
  {
    name: "gemini_status",
    description:
      "Check headless Chrome + CDP status, login state, busy state, current model mode, and active gemini.google.com URL.",
    inputSchema: { type: "object", properties: {} }
  },
  {
    name: "gemini_ask",
    description:
      "Send a prompt to gemini.google.com in a 100% hidden headless Chrome instance (zero popups, zero focus theft). Supports model switching, Chat vs Agent mode, Deep Research / image / video / music / canvas tools, silent local file uploads, and silent full-size generated image downloads via CDP.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Prompt text to send to Gemini." },
        newChat: { type: "boolean", description: "Start a new conversation before sending (default false)." },
        temporary: { type: "boolean", description: "Start a temporary chat before sending (default false)." },
        chatId: { type: "string", description: "Optional exact conversation ID from gemini_chats." },
        mode: { type: "string", description: "Optional model/mode substring (e.g. 'Neon', 'Carbon', 'Helium', 'Pro')." },
        kind: { type: "string", enum: ["chat", "agent"], description: "Switch between 'chat' and 'agent' mode." },
        tool: {
          type: "string",
          enum: ["search", "image", "video", "music", "deep_research", "canvas"],
          description: "Optional tool toggle before sending."
        },
        files: {
          type: "array",
          items: { type: "string" },
          description: "Optional local file or image paths to upload headlessly."
        },
        saveImagesDir: {
          type: "string",
          description: "Optional local directory for downloaded full-size generated images."
        },
        waitSec: { type: "integer", description: "Sync wait window before returning async taskId (default 25, max 120)." },
        maxWaitSec: { type: "integer", description: "Max generation timeout in seconds (default 600, max 1200)." },
        proxy: { type: "string", description: "Optional proxy URL (e.g. 'http://127.0.0.1:7890') when starting Chrome." }
      },
      required: ["prompt"]
    }
  },
  {
    name: "gemini_get_task",
    description: "Check status/result of an async gemini_ask taskId, or list recent tasks when omitted.",
    inputSchema: {
      type: "object",
      properties: { taskId: { type: "string" } }
    }
  },
  {
    name: "gemini_chats",
    description: "List sidebar conversations, switch chats, or open a new/temporary chat in headless Gemini.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "switch", "new", "temporary"] },
        chatId: { type: "string" },
        title: { type: "string" }
      }
    }
  },
  {
    name: "gemini_list_modes",
    description: "List available models/modes on the logged-in Gemini web account.",
    inputSchema: { type: "object", properties: {} }
  },
  {
    name: "gemini_reset",
    description: "Restart the headless Chrome instance to recover from a stuck tab or apply a proxy setting.",
    inputSchema: {
      type: "object",
      properties: { proxy: { type: "string" } }
    }
  }
];

function assertPlainObject(val, name = "arguments") {
  if (val === undefined || val === null) return {};
  if (typeof val !== "object" || Array.isArray(val)) throw new Error(`${name} must be an object`);
  return val;
}

function optBool(obj, key, def = false) {
  if (obj[key] === undefined) return def;
  if (typeof obj[key] !== "boolean") throw new Error(`${key} must be a boolean`);
  return obj[key];
}

function optString(obj, key) {
  if (obj[key] === undefined) return undefined;
  if (typeof obj[key] !== "string") throw new Error(`${key} must be a string`);
  return obj[key];
}

export function validateToolArgs(name, rawArgs) {
  const args = assertPlainObject(rawArgs);
  switch (name) {
    case "gemini_status":
    case "gemini_list_modes":
      return {};
    case "gemini_reset":
      return { proxy: optString(args, "proxy") };
    case "gemini_get_task":
      return { taskId: optString(args, "taskId") };
    case "gemini_chats": {
      const action = optString(args, "action") || "list";
      if (!ALLOWED_CHAT_ACTIONS.has(action)) throw new Error(`Invalid action: ${action}`);
      return { action, chatId: optString(args, "chatId"), title: optString(args, "title") };
    }
    case "gemini_ask": {
      const prompt = optString(args, "prompt");
      if (!prompt || !prompt.trim()) throw new Error("prompt must be a non-empty string");
      const kind = optString(args, "kind");
      if (kind !== undefined && !ALLOWED_KINDS.has(kind)) throw new Error(`Invalid kind: ${kind}`);
      const tool = optString(args, "tool");
      if (tool !== undefined && !ALLOWED_TOOLS.has(tool)) throw new Error(`Invalid tool: ${tool}`);
      let files = [];
      if (args.files !== undefined) {
        if (!Array.isArray(args.files) || !args.files.every((f) => typeof f === "string")) {
          throw new Error("files must be an array of strings");
        }
        files = args.files;
      }
      let waitSec = 25;
      if (args.waitSec !== undefined) {
        if (!Number.isInteger(args.waitSec) || args.waitSec < 1 || args.waitSec > 120) {
          throw new Error("waitSec must be an integer between 1 and 120");
        }
        waitSec = args.waitSec;
      }
      let maxWaitSec = 600;
      if (args.maxWaitSec !== undefined) {
        if (!Number.isInteger(args.maxWaitSec) || args.maxWaitSec < 30 || args.maxWaitSec > 1200) {
          throw new Error("maxWaitSec must be an integer between 30 and 1200");
        }
        maxWaitSec = args.maxWaitSec;
      }
      return {
        prompt,
        newChat: optBool(args, "newChat", false),
        temporary: optBool(args, "temporary", false),
        chatId: optString(args, "chatId"),
        mode: optString(args, "mode"),
        kind,
        tool,
        files,
        saveImagesDir: optString(args, "saveImagesDir"),
        waitSec,
        maxWaitSec,
        proxy: optString(args, "proxy")
      };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleToolCall(name, rawArgs) {
  const args = validateToolArgs(name, rawArgs);
  switch (name) {
    case "gemini_status":
      return await getStatus();
    case "gemini_ask":
      return await askGemini(args);
    case "gemini_get_task":
      if (!args.taskId) return { tasks: listTasks(10) };
      const t = getTask(args.taskId);
      if (!t) throw new Error(`Task not found: ${args.taskId}`);
      return t;
    case "gemini_chats":
      if (args.action === "list") return await listChats();
      if (args.action === "new") return await switchChat({ newChat: true });
      if (args.action === "temporary") return await switchChat({ temporary: true });
      return await switchChat({ chatId: args.chatId, title: args.title });
    case "gemini_list_modes":
      return await listModes();
    case "gemini_reset":
      return await resetBrowser(args);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export function createStdioServer({ input = process.stdin, output = process.stdout, onRequest, onShutdown } = {}) {
  let useContentLength = null;
  let chunks = [];
  let bufferedLen = 0;

  const send = (msg) => {
    const json = JSON.stringify(msg);
    if (useContentLength) {
      output.write(`Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`);
    } else {
      output.write(`${json}\n`);
    }
  };

  const getBuffer = () => {
    if (chunks.length === 0) return Buffer.alloc(0);
    if (chunks.length === 1) return chunks[0];
    const joined = Buffer.concat(chunks, bufferedLen);
    chunks = [joined];
    return joined;
  };

  const setBuffer = (buf) => {
    chunks = buf.length > 0 ? [buf] : [];
    bufferedLen = buf.length;
  };

  const dispatchJson = (rawText) => {
    let req;
    try {
      req = JSON.parse(rawText);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    if (!req || typeof req !== "object" || Array.isArray(req) || typeof req.method !== "string") {
      send({ jsonrpc: "2.0", id: req?.id ?? null, error: { code: -32600, message: "Invalid Request" } });
      return;
    }
    void onRequest(req, send);
  };

  const drain = () => {
    while (bufferedLen > 0) {
      let buf = getBuffer();
      if (useContentLength === null) {
        let ws = 0;
        while (ws < buf.length && (buf[ws] === 0x20 || buf[ws] === 0x09 || buf[ws] === 0x0d || buf[ws] === 0x0a)) ws++;
        if (ws > 0) {
          buf = buf.subarray(ws);
          setBuffer(buf);
          if (buf.length === 0) return;
        }
        const prefix = buf.subarray(0, Math.min(buf.length, 16)).toString("utf8").toLowerCase();
        if ("content-length:".startsWith(prefix) && prefix.length < "content-length:".length) return;
        useContentLength = prefix.startsWith("content-length:");
      }

      if (useContentLength) {
        const end = buf.indexOf("\r\n\r\n");
        if (end === -1) {
          if (buf.length > MAX_HEADER_BYTES) {
            setBuffer(Buffer.alloc(0));
            send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Header too large" } });
          }
          return;
        }
        const headerStr = buf.subarray(0, end).toString("utf8");
        const m = headerStr.match(/(?:^|\r\n)content-length:\s*(\d+)\s*(?:\r\n|$)/i);
        if (!m) {
          setBuffer(buf.subarray(end + 4));
          send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Content-Length header" } });
          continue;
        }
        const bodyLen = Number(m[1]);
        if (!Number.isSafeInteger(bodyLen) || bodyLen < 0 || bodyLen > MAX_FRAME_BYTES) {
          setBuffer(Buffer.alloc(0));
          send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Content-Length out of bounds" } });
          return;
        }
        const total = end + 4 + bodyLen;
        if (buf.length < total) return;
        const body = buf.subarray(end + 4, total).toString("utf8");
        setBuffer(buf.subarray(total));
        dispatchJson(body);
      } else {
        const nl = buf.indexOf("\n");
        if (nl === -1) {
          if (buf.length > MAX_FRAME_BYTES) {
            setBuffer(Buffer.alloc(0));
            send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Line frame too large" } });
          }
          return;
        }
        const line = buf.subarray(0, nl).toString("utf8").trim();
        setBuffer(buf.subarray(nl + 1));
        if (!line) continue;
        dispatchJson(line);
      }
    }
  };

  input.on("data", (chunk) => {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    chunks.push(b);
    bufferedLen += b.length;
    drain();
  });

  const shutdown = () => {
    if (onShutdown) onShutdown();
  };
  input.on("end", shutdown);
  input.on("close", shutdown);
}

async function handleRpcRequest(req, send) {
  const { id, method, params } = req;
  if (method === "notifications/initialized" || id === undefined || id === null) return;

  try {
    if (method === "initialize") {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOLS.has(requested) ? requested : FALLBACK_PROTOCOL;
      send({
        jsonrpc: "2.0",
        id,
        result: { protocolVersion, capabilities: { tools: {} }, serverInfo: SERVER_INFO }
      });
      return;
    }
    if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
    if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    if (method === "resources/list") return send({ jsonrpc: "2.0", id, result: { resources: [] } });
    if (method === "prompts/list") return send({ jsonrpc: "2.0", id, result: { prompts: [] } });
    if (method === "tools/call") {
      const result = await handleToolCall(params?.name, params?.arguments);
      send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] }
      });
      return;
    }
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    send({
      jsonrpc: "2.0",
      id,
      result: { isError: true, content: [{ type: "text", text: `Error: ${err?.message || String(err)}` }] }
    });
  }
}

const isDirectRun =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase();

if (isDirectRun) {
  let exited = false;
  const cleanExit = () => {
    if (exited) return;
    exited = true;
    browserManager.stop();
    process.exit(0);
  };
  createStdioServer({ onRequest: handleRpcRequest, onShutdown: cleanExit });
  process.on("SIGINT", cleanExit);
  process.on("SIGTERM", cleanExit);
}

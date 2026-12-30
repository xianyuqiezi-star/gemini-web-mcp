// Unit tests for gemini-web-mcp (zero browser launches)
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { validateProxyUrl } from "../src/browser.mjs";
import { parseExtensionFromMimeOrName, validateDestinationDir, validateLocalFilePath } from "../src/gemini.mjs";
import { createStdioServer, validateToolArgs } from "../src/index.mjs";
import { _resetForTest, enqueueTask, getTask } from "../src/tasks.mjs";

// 1. Proxy URL validation
assert.equal(validateProxyUrl("http://127.0.0.1:7890"), "http://127.0.0.1:7890");
assert.equal(validateProxyUrl("socks5://127.0.0.1:1080"), "socks5://127.0.0.1:1080");
assert.throws(() => validateProxyUrl("http://127.0.0.1:7890 --evil"), /Invalid proxy/);
assert.throws(() => validateProxyUrl("http://a:b@127.0.0.1:7890"), /Invalid proxy/);

// 2. Local path validation
assert.throws(() => validateLocalFilePath("\\\\evil\\share\\x.png"), /non-local/);
assert.throws(() => validateLocalFilePath("\\\\?\\C:\\Windows\\win.ini"), /non-local/);
assert.throws(() => validateLocalFilePath(process.cwd()), /not a regular file/);
assert.throws(() => validateDestinationDir("\\\\srv\\dir"), /non-local/);

// 3. MIME / extension helper
assert.equal(parseExtensionFromMimeOrName("image/png", "foo"), ".png");
assert.equal(parseExtensionFromMimeOrName("", "foo.webp"), ".webp");
assert.equal(parseExtensionFromMimeOrName("", "foo"), ".jpg");

// 4. Arg validation
assert.throws(() => validateToolArgs("gemini_ask", { prompt: "hi", files: "a.png" }), /array of strings/);
assert.throws(() => validateToolArgs("gemini_ask", { prompt: "hi", newChat: "false" }), /boolean/);
assert.throws(() => validateToolArgs("gemini_ask", { prompt: "hi", waitSec: 999 }), /between 1 and 120/);
assert.equal(validateToolArgs("gemini_ask", { prompt: "hi", tool: "image" }).tool, "image");

// 5. Fragmented Content-Length framing + parse error
await new Promise((resolve, reject) => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on("data", (c) => chunks.push(c.toString("utf8")));
  createStdioServer({ input, output, onRequest: (req, send) => send({ jsonrpc: "2.0", id: req.id, result: { ok: true } }) });

  const body = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" });
  const frame = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
  input.write("  " + frame.slice(0, 5));
  input.write(frame.slice(5));
  const bad = "{broken";
  input.write(`Content-Length: ${Buffer.byteLength(bad)}\r\n\r\n${bad}`);

  setTimeout(() => {
    try {
      const out = chunks.join("");
      assert.ok(out.includes('"id":3') && out.includes('"ok":true'), out);
      assert.ok(out.includes('"code":-32700'), out);
      resolve();
    } catch (e) {
      reject(e);
    }
  }, 50);
});

// 6. Queue bounds
_resetForTest();
{
  let rel;
  const gate = new Promise((r) => { rel = r; });
  const first = enqueueTask("t0", async () => { await gate; return "ok"; });
  for (let i = 1; i < 10; i++) enqueueTask(`t${i}`, async () => "ok");
  assert.throws(() => enqueueTask("over", async () => "ok"), /queue is full/);
  assert.ok(getTask(first.task.id));
  rel();
  await first.done;
}

console.log("UNIT TESTS PASSED");

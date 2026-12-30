// Live end-to-end headless smoke test (zero popups, zero focus theft!)
import assert from "node:assert/strict";
import { browserManager } from "../src/browser.mjs";
import { askGemini, getStatus, listChats, listModes } from "../src/gemini.mjs";

async function main() {
  await browserManager.ensureBrowser();
  const status = await getStatus();
  console.log("[1] status:", JSON.stringify(status));
  if (!status.loggedIn) {
    console.log("NOT LOGGED IN YET — run `npm run login` first, sign in once, then close Chrome.");
    process.exitCode = 2;
    return;
  }

  const chats = await listChats();
  console.log("[2] chats count:", chats.count);

  const modes = await listModes();
  console.log("[3] modes:", JSON.stringify(modes));

  const reply = await askGemini({
    prompt: "只回复两个字：收到",
    temporary: true,
    waitSec: 35,
    maxWaitSec: 60
  });
  console.log("[4] reply:", JSON.stringify(reply));
  assert.equal(reply.status, "done");
  assert.ok(reply.text.includes("收到"), `Unexpected reply: ${reply.text}`);
  console.log("HEADLESS SMOKE TEST PASSED");
}

main()
  .catch((err) => {
    console.error("SMOKE TEST FAILED:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    browserManager.stop();
    process.exit(process.exitCode || 0);
  });

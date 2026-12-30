// One-time interactive login helper: opens clean Chrome (NO CDP, NO automation flags!) on the dedicated profile
import { spawn } from "node:child_process";
import fs from "node:fs";
import { DEFAULT_PROFILE_DIR, resolveChromeExe } from "./browser.mjs";

fs.mkdirSync(DEFAULT_PROFILE_DIR, { recursive: true });
const exe = resolveChromeExe();
console.log(`Opening clean Chrome profile for manual Google sign-in:`);
console.log(`  Profile: ${DEFAULT_PROFILE_DIR}`);
console.log(`Please sign in to https://gemini.google.com/app, then CLOSE that Chrome window completely.`);

const proc = spawn(
  exe,
  [
    `--user-data-dir=${DEFAULT_PROFILE_DIR}`,
    "--no-first-run",
    "--no-default-browser-check",
    "https://gemini.google.com/app"
  ],
  { stdio: "ignore", detached: false }
);

proc.on("exit", (code) => {
  console.log(`Chrome closed (code=${code}). You can now run: npm run test:smoke`);
});

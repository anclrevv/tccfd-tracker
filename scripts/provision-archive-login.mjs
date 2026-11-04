#!/usr/bin/env node
/** Operator-only secret provisioning. Never puts credentials in files, args or env. */
import { readFile } from "node:fs/promises";
import { pbkdf2, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

const derive = promisify(pbkdf2);
const configPath = resolve(process.argv[2] ?? "wrangler.production.jsonc");
if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
  console.error("Run this command in a local interactive terminal.");
  process.exit(1);
}
let config;
try { config = JSON.parse(await readFile(configPath, "utf8")); }
catch { console.error("Cannot read the reviewed Wrangler config."); process.exit(1); }
if (config.name !== "tcfd-tracker" || config.vars?.ENVIRONMENT !== "production" || config.vars?.ARCHIVE_LOGIN_ENABLED === "true") {
  console.error("Expected the reviewed production Worker with archive login still OFF.");
  process.exit(1);
}

function hiddenPrompt(label) {
  return new Promise((resolvePrompt, reject) => {
    const input = process.stdin;
    process.stderr.write(`${label}: `);
    let value = "";
    let finished = false;
    const finish = (error) => {
      if (finished) return;
      finished = true;
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      process.stderr.write("\n");
      if (error) reject(error); else resolvePrompt(value);
    };
    const onData = (chunk) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u0003") return finish(new Error("Cancelled"));
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " " && value.length < 256) value += char;
      }
    };
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}

function stageSecrets(verifier, rateKey) {
  return new Promise((resolvePut, reject) => {
    const command = resolve("node_modules/.bin/wrangler");
    const child = spawn(command, ["versions", "secret", "bulk", "--config", configPath], {
      stdio: ["pipe", "inherit", "inherit"], shell: false,
    });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolvePut() : reject(new Error("Wrangler could not stage archive secrets")));
    child.stdin.on("error", reject);
    child.stdin.end(JSON.stringify({ ARCHIVE_LOGIN_PASSWORD_HASH: verifier, ARCHIVE_LOGIN_RATE_KEY: rateKey }) + "\n");
  });
}

try {
  const password = await hiddenPrompt("New archive password (hidden)");
  const repeat = await hiddenPrompt("Repeat archive password (hidden)");
  if (password !== repeat || password.length < 16 || password.length > 256) {
    throw new Error("Passwords must match and contain 16–256 characters.");
  }
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 210_000, 32, "sha256");
  const verifier = `pbkdf2-sha256$210000$${salt.toString("hex")}$${hash.toString("hex")}`;
  const rateKey = randomBytes(32).toString("hex");
  await stageSecrets(verifier, rateKey);
  console.log("Both archive login secrets are staged. Inspect the new Worker version before activation.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Provisioning failed.");
  console.error("Archive login remains OFF; inspect staged secret names before retrying.");
  process.exitCode = 1;
}

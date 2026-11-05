#!/usr/bin/env node
/** Operator-only secret provisioning. Never puts credentials in files, args or env. */
import { readFile } from "node:fs/promises";
import { createHmac, pbkdf2, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

const derive = promisify(pbkdf2);
const configPath = resolve(process.argv[2] ?? "wrangler.production.jsonc");
const rotating = process.argv[3] === "--rotate";
if (process.argv.length > 4 || (process.argv[3] && !rotating)) {
  console.error("Usage: provision-archive-login.mjs [production-config] [--rotate]");
  process.exit(1);
}
if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
  console.error("Run this command in a local interactive terminal.");
  process.exit(1);
}
let config;
try { config = JSON.parse(await readFile(configPath, "utf8")); }
catch { console.error("Cannot read the reviewed Wrangler config."); process.exit(1); }
if (config.name !== "tcfd-tracker" || config.vars?.ENVIRONMENT !== "production"
  || config.vars?.ARCHIVE_LOGIN_ENABLED !== (rotating ? "true" : "false")) {
  console.error(`Expected the reviewed production Worker with archive login ${rotating ? "ON for rotation" : "OFF for initial setup"}.`);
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

function stageSecrets(secrets) {
  return new Promise((resolvePut, reject) => {
    const command = resolve("node_modules/.bin/wrangler");
    const child = spawn(command, ["versions", "secret", "bulk", "--config", configPath], {
      stdio: ["pipe", "inherit", "inherit"], shell: false,
    });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolvePut() : reject(new Error("Wrangler could not stage archive secrets")));
    child.stdin.on("error", reject);
    child.stdin.end(JSON.stringify(secrets) + "\n");
  });
}

try {
  const password = await hiddenPrompt("New archive password (hidden)");
  const repeat = await hiddenPrompt("Repeat archive password (hidden)");
  if (password !== repeat || !/^[0-9]{6}$/u.test(password)) {
    throw new Error("Passwords must match and contain exactly six digits.");
  }
  const salt = randomBytes(16);
  const pepper = randomBytes(32);
  const protectedPassword = createHmac("sha256", pepper).update(`twfet-archive-login\0${password}`).digest();
  const hash = await derive(protectedPassword, salt, 100_000, 32, "sha256");
  const verifier = `pbkdf2-sha256-peppered$100000$${salt.toString("hex")}$${hash.toString("hex")}`;
  const secrets = rotating
    ? { ARCHIVE_LOGIN_PASSWORD_HASH: verifier, ARCHIVE_LOGIN_PEPPER_KEY: pepper.toString("hex") }
    : { ARCHIVE_LOGIN_PASSWORD_HASH: verifier, ARCHIVE_LOGIN_PEPPER_KEY: pepper.toString("hex"), ARCHIVE_LOGIN_RATE_KEY: randomBytes(32).toString("hex") };
  await stageSecrets(secrets);
  console.log(rotating
    ? "New archive password verifier and pepper are staged. Inspect the new Worker version before activation."
    : "Archive login secrets are staged. Inspect the new Worker version before activation.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Provisioning failed.");
  console.error(rotating
    ? "Existing archive login remains active; inspect staged secret names before retrying."
    : "Archive login remains OFF; inspect staged secret names before retrying.");
  process.exitCode = 1;
}

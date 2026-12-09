#!/usr/bin/env node
// Permanent self-healing supervisor for LahmacunTok (port 3500 / 3501):
//   - Keeps Cloudflare HTTPS Tunnel alive independently
//   - Keeps `scripts/online-server.mjs --no-tunnel` alive and restarts within 2s on crash

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dataDir = join(root, "data");
mkdirSync(dataDir, { recursive: true });

const logFile = join(dataDir, "keep-alive.log");
const pidFile = join(dataDir, "keep-alive.pid");
const GATEWAY_PORT = Number(process.env.GATEWAY_PORT ?? 3500);

function log(line) {
  const msg = `[${new Date().toISOString()}] ${line}\n`;
  process.stdout.write(msg);
  try { appendFileSync(logFile, msg); } catch {}
}

if (existsSync(pidFile)) {
  const oldPid = Number(readFileSync(pidFile, "utf8").trim());
  if (oldPid && oldPid !== process.pid) {
    try {
      process.kill(oldPid, 0);
      log(`Keep-alive supervisor already running (PID ${oldPid}). Exiting duplicate.`);
      process.exit(0);
    } catch {}
  }
}
writeFileSync(pidFile, String(process.pid));

function findCloudflared() {
  const check = spawnSync(process.platform === "win32" ? "where.exe" : "which", ["cloudflared"], { encoding: "utf8", windowsHide: true });
  if (check.status === 0 && check.stdout.trim()) return check.stdout.trim().split(/\r?\n/)[0];
  const candidates = [
    "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
    "C:\\Program Files\\cloudflared\\cloudflared.exe",
    join(
      process.env.LOCALAPPDATA ?? "",
      "Microsoft\\WinGet\\Packages\\Cloudflare.cloudflared_Microsoft.Winget.Source_8wekyb3d8bbwe\\cloudflared.exe",
    ),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}

let currentPublicUrl = `http://localhost:${GATEWAY_PORT}`;
let stopping = false;
let tunnelChild = null;
let serverChild = null;

function startTunnelLoop() {
  const cfBin = findCloudflared();
  if (!cfBin) return Promise.resolve(currentPublicUrl);

  return new Promise((resolveFirstUrl) => {
    let resolvedOnce = false;
    const launch = () => {
      if (stopping) return;
      log("Starting Cloudflare HTTPS Tunnel for LahmacunTok...");
      tunnelChild = spawn(cfBin, ["tunnel", "--url", `http://127.0.0.1:${GATEWAY_PORT}`, "--no-autoupdate"], {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      const fallbackTimer = !resolvedOnce
        ? setTimeout(() => { if (!resolvedOnce) { resolvedOnce = true; resolveFirstUrl(currentPublicUrl); } }, 20_000)
        : null;

      const onData = (buf) => {
        const m = buf.toString("utf8").match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (m) {
          currentPublicUrl = m[0];
          writeFileSync(join(root, "LIVE_URL.txt"), currentPublicUrl + "\n");
          log(`PUBLIC ONLINE URL: ${currentPublicUrl}`);
          if (!resolvedOnce) {
            resolvedOnce = true;
            if (fallbackTimer) clearTimeout(fallbackTimer);
            resolveFirstUrl(currentPublicUrl);
          }
        }
      };

      tunnelChild.stdout.on("data", onData);
      tunnelChild.stderr.on("data", onData);
      tunnelChild.on("exit", (code) => {
        if (stopping) return;
        log(`cloudflared exited with code ${code}; reconnecting in 3s...`);
        setTimeout(launch, 3000);
      });
    };
    launch();
  });
}

function startServerLoop() {
  const launch = () => {
    if (stopping) return;
    log("Starting LahmacunTok server (online-server.mjs --no-tunnel)...");
    serverChild = spawn(process.execPath, [join(root, "scripts", "online-server.mjs"), "--no-tunnel"], {
      cwd: root,
      env: { ...process.env, PUBLIC_URL: currentPublicUrl },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    serverChild.stdout.on("data", (b) => process.stdout.write(b));
    serverChild.stderr.on("data", (b) => process.stderr.write(b));
    serverChild.on("exit", (code) => {
      if (stopping) return;
      log(`online-server.mjs exited with code ${code}; restarting in 2s...`);
      setTimeout(launch, 2000);
    });
  };
  launch();
}

const shutdown = () => {
  stopping = true;
  try { serverChild?.kill(); } catch {}
  try { tunnelChild?.kill(); } catch {}
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await startTunnelLoop();
startServerLoop();

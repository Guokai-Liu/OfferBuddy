import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One-command runner for the isolated Minutes preview browser suite.
 *
 * Usage (from frontend/):
 *   PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core \
 *   CHROME_PATH=/path/to/chrome \
 *   node __tests__/run-minutes-preview-e2e.mjs
 *
 * Copies this frontend (without .next/out/node_modules/.env*) to a fresh
 * temporary directory, starts Next dev only there on a free loopback port,
 * runs the pure-function tests and the browser suite, then stops only that
 * child server. Evidence stays in <temporary-workdir>/proof/.
 */

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requestedWorkRoot = process.env.OFFERBUDDY_E2E_WORK_ROOT
  ? path.resolve(process.env.OFFERBUDDY_E2E_WORK_ROOT)
  : os.tmpdir();
await fs.mkdir(requestedWorkRoot, { recursive: true });
const workRoot = await fs.mkdtemp(path.join(requestedWorkRoot, "offerbuddy-minutes-e2e-"));

function shouldCopy(source) {
  const name = path.basename(source);
  return !(
    name === "node_modules" ||
    name === ".next" ||
    name === "out" ||
    name.startsWith(".env") ||
    name.endsWith(".tsbuildinfo")
  );
}

const tempFrontend = path.join(workRoot, "frontend");
const tempHome = path.join(workRoot, "home");
const proofDir = path.join(workRoot, "proof");
await fs.mkdir(tempHome, { recursive: true });
await fs.mkdir(proofDir, { recursive: true });

async function runInherited(command, args, options) {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

async function findFreePort() {
  const choices = process.env.OFFERBUDDY_E2E_PORT
    ? [Number(process.env.OFFERBUDDY_E2E_PORT)]
    : [18731, 18732, 0];
  for (const choice of choices) {
    const server = net.createServer();
    const ok = await new Promise((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(choice, "127.0.0.1", () => resolve(true));
    });
    if (!ok) continue;
    const actual = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    return actual;
  }
  throw new Error("18731/18732 均被占用，且无法分配临时回环端口");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const offlineEnv = {
  ...process.env,
  HOME: tempHome,
  NEXT_TELEMETRY_DISABLED: "1",
  NPM_CONFIG_UPDATE_NOTIFIER: "false",
  NPM_CONFIG_OFFLINE: "true",
  npm_config_update_notifier: "false",
  npm_config_offline: "true",
  NO_UPDATE_NOTIFIER: "1",
};

console.log(`[e2e-runner] 复制隔离副本：${workRoot}`);
await fs.cp(sourceRoot, tempFrontend, {
  recursive: true,
  filter: (source) => shouldCopy(source),
});
await fs.cp(path.join(sourceRoot, "node_modules"), path.join(tempFrontend, "node_modules"), {
  recursive: true,
  dereference: false,
});

const unit = await runInherited(
  process.execPath,
  ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--test", path.join(tempFrontend, "__tests__", "mcp-transcript.test.mjs")],
  { cwd: tempFrontend, env: offlineEnv },
);
assert.equal(unit.code, 0, "纯函数测试失败");

const port = await findFreePort();
const origin = `http://127.0.0.1:${port}`;
const serverLog = path.join(proofDir, "server.log");
const logStream = createWriteStream(serverLog);
const server = spawn(
  process.execPath,
  [
    path.join(tempFrontend, "node_modules", "next", "dist", "bin", "next"),
    "dev",
    "--webpack",
    "--hostname",
    "127.0.0.1",
    "--port",
    String(port),
  ],
  {
    cwd: tempFrontend,
    env: {
      ...offlineEnv,
      NEXT_PUBLIC_DEMO_MODE: "0",
      NEXT_PUBLIC_API_BASE: "",
      BACKEND_PROXY_URL: "http://127.0.0.1:18999",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
server.stdout.pipe(logStream);
server.stderr.pipe(logStream);

let exitCode = 1;
try {
  const deadline = Date.now() + 120_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${origin}/minutes`, { signal: AbortSignal.timeout(3000) });
      await res.arrayBuffer();
      if (res.status === 200) {
        ready = true;
        break;
      }
    } catch {
      // Next dev is still compiling or starting.
    }
    await sleep(500);
  }
  if (!ready) {
    throw new Error(`隔离 Next dev 在 120 秒内未就绪，日志：${serverLog}`);
  }

  const e2e = await runInherited(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", path.join(tempFrontend, "__tests__", "minutes-preview.e2e.mjs")],
    {
      cwd: tempFrontend,
      env: {
        ...offlineEnv,
        OFFERBUDDY_BASE_URL: origin,
        OFFERBUDDY_PROOF_DIR: proofDir,
      },
    },
  );
  exitCode = e2e.code ?? 1;
  assert.equal(exitCode, 0, "浏览器测试失败");
  console.log(`[e2e-runner] 证据目录：${proofDir}`);
} finally {
  if (server.exitCode === null) {
    server.kill("SIGTERM");
    await Promise.race([once(server, "exit"), sleep(5000)]);
    if (server.exitCode === null) server.kill("SIGKILL");
  }
  logStream.end();
}
process.exitCode = exitCode;

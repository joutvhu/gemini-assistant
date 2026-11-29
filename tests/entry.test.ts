import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createCliProgram,
  createGeminiMcpServer,
  GeminiAssistantClient,
  getAccountIndex,
} from "../dist/index.js";

test("src/index.ts exports library, CLI, and MCP entrypoints without side effects", () => {
  assert.equal(typeof GeminiAssistantClient, "function");
  assert.equal(typeof createGeminiMcpServer, "function");

  const program = createCliProgram();
  const commandNames = program.commands.map((c) => c.name());
  assert.ok(commandNames.includes("auth"));
  assert.ok(commandNames.includes("status"));
  assert.ok(commandNames.includes("ask"));
  assert.ok(commandNames.includes("image"));
  assert.ok(commandNames.includes("music"));
  assert.ok(commandNames.includes("video"));
  assert.ok(commandNames.includes("watermark"));
  assert.ok(commandNames.includes("chat"));
  assert.ok(commandNames.includes("mcp"));
});

test("getAccountIndex prefers --account over GEMINI_ACCOUNT_INDEX", () => {
  const prev = process.env.GEMINI_ACCOUNT_INDEX;
  try {
    process.env.GEMINI_ACCOUNT_INDEX = "3";

    const p1 = createCliProgram();
    let captured1 = -1;
    p1.commands.find((c) => c.name() === "mcp")!.action((_opts, cmd) => {
      captured1 = getAccountIndex(cmd);
    });
    p1.parse(["node", "gemini-assistant", "mcp"]);
    assert.equal(captured1, 3);

    const p2 = createCliProgram();
    let captured2 = -1;
    p2.commands.find((c) => c.name() === "mcp")!.action((_opts, cmd) => {
      captured2 = getAccountIndex(cmd);
    });
    p2.parse(["node", "gemini-assistant", "-a", "2", "mcp"]);
    assert.equal(captured2, 2);
  } finally {
    if (prev === undefined) {
      delete process.env.GEMINI_ACCOUNT_INDEX;
    } else {
      process.env.GEMINI_ACCOUNT_INDEX = prev;
    }
  }
});

test("dist/index.js runs as unified CLI entrypoint and reports package version", () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")) as {
    version: string;
  };
  const entryPath = path.resolve("dist/index.js");
  const res = spawnSync(process.execPath, [entryPath, "--help"], {
    encoding: "utf8",
  });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Usage: gemini-assistant/);
  assert.match(res.stdout, /\bmcp\b/);

  const verRes = spawnSync(process.execPath, [entryPath, "--version"], {
    encoding: "utf8",
  });
  assert.equal(verRes.status, 0);
  assert.equal(verRes.stdout.trim(), pkg.version);
});

test("MCP stdio server lists all 7 tools and exits cleanly on stdin close", async () => {
  const entryPath = path.resolve("dist/index.js");
  const child = spawn(process.execPath, [entryPath, "mcp"], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString("utf8");
  });

  const initMsg = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    },
  });
  const listMsg = JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  });

  child.stdin.write(`${initMsg}\n${listMsg}\n`);
  await new Promise((r) => setTimeout(r, 400));
  child.stdin.end();

  const code = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve(null);
    }, 4000);
    child.on("close", (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });

  assert.equal(code, 0);
  const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")) as {
    version: string;
  };
  const lines = stdout
    .trim()
    .split(/\r?\n/)
    .map(
      (l) =>
        JSON.parse(l) as {
          id?: number;
          result?: {
            serverInfo?: {
              name?: string;
              title?: string;
              version?: string;
              description?: string;
            };
            instructions?: string;
            tools?: Array<{ name: string }>;
          };
        },
    );
  const initResp = lines.find((l) => l.id === 1);
  assert.equal(initResp?.result?.serverInfo?.version, pkg.version);
  assert.equal(initResp?.result?.serverInfo?.title, "Gemini Assistant");
  assert.ok(
    initResp?.result?.serverInfo?.description?.includes("Google Gemini Web"),
  );
  assert.ok(
    initResp?.result?.instructions?.includes("gemini_capabilities"),
  );
  const listResp = lines.find((l) => l.id === 2);
  const toolNames = listResp?.result?.tools?.map((t) => t.name) ?? [];
  assert.equal(toolNames.length, 7);
  assert.ok(toolNames.includes("gemini_chat"));
  assert.ok(toolNames.includes("gemini_sessions"));
  assert.ok(!toolNames.includes("gemini_sync_schema"));
  assert.ok(!toolNames.includes("gemini_ask"));
  assert.ok(!toolNames.includes("gemini_list_sessions"));
  assert.ok(!toolNames.includes("gemini_get_session"));
  assert.ok(!toolNames.includes("gemini_search_sessions"));
  assert.ok(!toolNames.includes("gemini_generate_image"));
  assert.ok(!toolNames.includes("gemini_generate_music"));
  assert.ok(!toolNames.includes("gemini_generate_video"));
  assert.ok(!toolNames.includes("gemini_remove_watermark"));
});

test("auth logout clears cookies and browser-profile by default, and supports --keep-profile, --all, and --json", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-logout-test-"));
  const entryPath = path.resolve("dist/index.js");
  const env = { ...process.env, GEMINI_ASSISTANT_HOME: tmpDir };
  try {
    const cookiesFile = path.join(tmpDir, "cookies.enc.json");
    const profileDir = path.join(tmpDir, "browser-profile");
    const sessionsFile = path.join(tmpDir, "sessions.json");

    fs.writeFileSync(cookiesFile, "{}", "utf8");
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, "Preferences"), "{}", "utf8");
    fs.writeFileSync(sessionsFile, "{}", "utf8");

    // --keep-profile only clears cookies, preserving browser-profile and sessions
    const r1 = spawnSync(
      process.execPath,
      [entryPath, "auth", "logout", "--keep-profile", "--json"],
      { encoding: "utf8", env },
    );
    assert.equal(r1.status, 0);
    assert.deepEqual(JSON.parse(r1.stdout), {
      clearedCookies: true,
      clearedBrowserProfile: false,
      clearedSessions: false,
    });
    assert.equal(fs.existsSync(cookiesFile), false);
    assert.equal(fs.existsSync(profileDir), true);
    assert.equal(fs.existsSync(sessionsFile), true);

    // Default logout clears both cookies and browser-profile, preserving sessions
    fs.writeFileSync(cookiesFile, "{}", "utf8");
    const r2 = spawnSync(
      process.execPath,
      [entryPath, "auth", "logout", "--json"],
      { encoding: "utf8", env },
    );
    assert.equal(r2.status, 0);
    assert.deepEqual(JSON.parse(r2.stdout), {
      clearedCookies: true,
      clearedBrowserProfile: true,
      clearedSessions: false,
    });
    assert.equal(fs.existsSync(cookiesFile), false);
    assert.equal(fs.existsSync(profileDir), false);
    assert.equal(fs.existsSync(sessionsFile), true);

    // Logout with --all clears cookies, browser-profile, and sessions
    fs.writeFileSync(cookiesFile, "{}", "utf8");
    fs.mkdirSync(profileDir, { recursive: true });
    const r3 = spawnSync(
      process.execPath,
      [entryPath, "auth", "logout", "--all", "--json"],
      { encoding: "utf8", env },
    );
    assert.equal(r3.status, 0);
    assert.deepEqual(JSON.parse(r3.stdout), {
      clearedCookies: true,
      clearedBrowserProfile: true,
      clearedSessions: true,
    });
    assert.equal(fs.existsSync(cookiesFile), false);
    assert.equal(fs.existsSync(profileDir), false);
    assert.equal(fs.existsSync(sessionsFile), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

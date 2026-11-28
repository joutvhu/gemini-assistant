import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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

test("dist/index.js runs as unified CLI entrypoint", () => {
  const entryPath = path.resolve("dist/index.js");
  const res = spawnSync(process.execPath, [entryPath, "--help"], {
    encoding: "utf8",
  });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Usage: gemini-assistant/);
  assert.match(res.stdout, /\bmcp\b/);
});

#!/usr/bin/env node
import { startMcpStdioServer } from "./server.js";

const accountIndex = Number.parseInt(
  process.env.GEMINI_ACCOUNT_INDEX ?? "0",
  10,
);

startMcpStdioServer(Number.isNaN(accountIndex) ? 0 : accountIndex).catch(
  (err) => {
    console.error("Fatal MCP server error:", err);
    process.exit(1);
  },
);

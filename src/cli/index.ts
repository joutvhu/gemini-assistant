import { Command } from "commander";
import fs from "node:fs";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { GeminiAssistantClient } from "../core/client.js";
import { getPackageVersion } from "../core/config/paths.js";
import { startMcpStdioServer } from "../mcp/server.js";

function printOutput(data: unknown, asJson?: boolean, humanFn?: () => void): void {
  if (asJson || !humanFn) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  humanFn();
}

function parseTimeoutOption(raw?: string): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid --timeout value "${raw}". Expected a positive integer in milliseconds.`,
    );
  }
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(
      `Invalid --timeout value "${raw}". Expected a positive integer in milliseconds.`,
    );
  }
  return n;
}

export function getAccountIndex(cmd: Command): number {
  const opts = cmd.optsWithGlobals<{ account?: string }>();
  const raw = opts.account ?? process.env.GEMINI_ACCOUNT_INDEX ?? "0";
  const idx = Number.parseInt(raw, 10);
  return Number.isNaN(idx) ? 0 : idx;
}

export function createCliProgram(): Command {
  const program = new Command();

  program
    .name("gemini-assistant")
    .description(
      "Browser-free CLI and MCP server for Google Gemini Web: chat, deep research, sessions, and media generation",
    )
    .version(getPackageVersion())
    .option(
      "-a, --account <index>",
      "Google multi-account index (default: 0, or GEMINI_ACCOUNT_INDEX)",
    );

  // --- auth ---
  const authCmd = program
    .command("auth")
    .description("Manage Google session auth");

  authCmd
    .command("login")
    .description(
      "Open Chrome/Edge cleanly to sign in to Gemini, then capture cookies",
    )
    .option("-b, --browser <type>", "auto | chrome | edge", "auto")
    .option("--timeout <ms>", "Login timeout in ms", "300000")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const summary = await client.login({
        browser: opts.browser,
        timeoutMs: Number.parseInt(opts.timeout, 10) || 300_000,
        onStatus: (msg) => {
          if (!opts.json) console.error(msg);
        },
      });
      printOutput(summary, opts.json, () => {
        console.log(`Authenticated! Stored ${summary.totalCookies} cookies.`);
        if (summary.missingRecommended.length > 0) {
          console.log(
            `Warning: missing recommended cookies: ${summary.missingRecommended.join(", ")}`,
          );
        }
      });
    });

  authCmd
    .command("import")
    .description("Import cookies from a JSON file, raw Cookie header, or stdin")
    .option("-f, --file <path>", "Path to cookie JSON or text file")
    .option("-c, --cookie <header>", "Inline Cookie header or JSON string")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      let raw = "";
      if (opts.file) {
        raw = fs.readFileSync(opts.file, "utf8");
      } else if (opts.cookie) {
        raw = opts.cookie;
      } else {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
          chunks.push(Buffer.from(chunk));
        }
        raw = Buffer.concat(chunks).toString("utf8");
      }
      const summary = client.importCookies(raw);
      printOutput(summary, opts.json, () => {
        console.log(
          `Imported cookies. Total stored: ${summary.totalCookies}`,
        );
        console.log(
          `PSID=${summary.hasPsid}, PSIDTS=${summary.hasPsidTs}, SAPISID=${summary.hasSapisid}`,
        );
      });
    });

  authCmd
    .command("rotate")
    .description("Rotate Google session cookies now")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const res = await client.rotateCookies();
      printOutput(res, opts.json, () => {
        console.log(
          `RotateCookies HTTP ${res.status} (rotated=${res.rotated}, updated=${res.updatedCookieNames.join(", ") || "none"})`,
        );
      });
    });

  authCmd
    .command("logout")
    .description(
      "Sign out by clearing stored encrypted cookies and browser-profile",
    )
    .option(
      "--keep-profile",
      "Keep Chrome/Edge browser-profile (clear only encrypted cookies)",
      false,
    )
    .option(
      "--sessions",
      "Also delete local session alias history for this account",
      false,
    )
    .option(
      "--all",
      "Clear cookies, browser-profile, and local session store for this account",
      false,
    )
    .option("--json", "Output JSON")
    .action((opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const res = client.logout({
        keepProfile: Boolean(opts.keepProfile),
        sessions: Boolean(opts.sessions),
        all: Boolean(opts.all),
      });
      printOutput(res, opts.json, () => {
        const cleared: string[] = [];
        if (res.clearedCookies) cleared.push("cookies");
        if (res.clearedBrowserProfile) cleared.push("browser-profile");
        if (res.clearedSessions) cleared.push("sessions");
        console.log(
          cleared.length > 0
            ? `Cleared ${cleared.join(", ")}.`
            : "Nothing stored to clear.",
        );
      });
    });

  // --- status & sync ---
  program
    .command("status")
    .description(
      "Show authentication, desktop profile, and synced schema status",
    )
    .option("--rotate", "Test RotateCookies endpoint", false)
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const status = await client.status({ testRotate: Boolean(opts.rotate) });
      printOutput(status, opts.json, () => {
        console.log(`Data dir:       ${status.dataDir}`);
        console.log(
          `Desktop app:    ${status.desktopProfile ? `v${status.desktopProfile.appVersion} (${status.desktopProfile.installDir})` : "not detected"}`,
        );
        console.log(
          `Cookies:        ${status.cookies.totalCookies} stored (PSID=${status.cookies.hasPsid}, SAPISID=${status.cookies.hasSapisid}, PSIDTS=${status.cookies.hasPsidTs})`,
        );
        console.log(`Authenticated:  ${status.authenticated}`);
        if (status.buildLabel) {
          console.log(`Build label:    ${status.buildLabel}`);
        }
        if (status.schema) {
          console.log(
            `Schema:         ${status.schema.source} (${Object.keys(status.schema.rpcids).length} RPCs)`,
          );
        }
        if (status.error) console.log(`Error:          ${status.error}`);
      });
    });

  program
    .command("sync-schema")
    .description("Force-sync RPC IDs and endpoints from live Gemini Web bundle")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const schema = await client.syncSchema(true);
      printOutput(schema, opts.json, () => {
        console.log(`Synced build: ${schema.buildLabel} (${schema.source})`);
        console.log(`ProcessSession: ${schema.processSessionPath}`);
        for (const [k, v] of Object.entries(schema.rpcids)) {
          console.log(`  ${k.padEnd(26)} -> ${v}`);
        }
      });
    });

  // --- modes & capabilities ---
  program
    .command("modes")
    .description("List available Gemini modes/models for your account")
    .option("--refresh", "Force refresh from server", false)
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const modes = await client.listModes(Boolean(opts.refresh));
      printOutput({ modes }, opts.json, () => {
        for (const m of modes) {
          const lockTag =
            m.unlocked === false ? ` [LOCKED: ${m.lockReason ?? "tier"}]` : "";
          const lvlTag =
            m.thinkingLevels && m.thinkingLevels.length > 0
              ? ` | thinking: ${m.thinkingLevels.map((t) => `${t.title}(${t.id})`).join(", ")}`
              : "";
          console.log(
            `- ${m.name}${lockTag} [${m.id}] (aliases: ${m.aliases.join(", ")}) — ${m.description ?? ""}${lvlTag}`,
          );
        }
      });
    });

  program
    .command("capabilities")
    .description(
      "Inspect unlocked modes, thinking levels, tools, and quotas for your account",
    )
    .option("--refresh", "Force refresh from server", false)
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const caps = await client.capabilities(Boolean(opts.refresh));
      printOutput(caps, opts.json, () => {
        console.log(
          `Policy: ${caps.policyName ?? "unknown"} (parsed=${caps.policyParsed})`,
        );
        console.log("Modes:");
        for (const m of caps.modes) {
          const lockTag =
            m.unlocked === false
              ? `LOCKED (${m.lockReason ?? "tier"})`
              : m.unlocked === true
                ? "UNLOCKED"
                : "UNKNOWN";
          console.log(`  - ${m.name} [${lockTag}]`);
        }
        if (caps.tools.length > 0) {
          console.log("Tool Groups:");
          for (const t of caps.tools) {
            console.log(
              `  - ${t.title} (${t.featureName ?? t.featureModeId}): ${t.options.map((o) => o.title).join(", ") || "enabled"}`,
            );
          }
        }
      });
    });

  // --- sessions ---
  const sessionsCmd = program
    .command("sessions")
    .description("List, inspect, search, rename, or delete Gemini sessions");

  sessionsCmd
    .command("list")
    .description("List remote and/or local sessions")
    .option("--source <type>", "all | remote | local", "all")
    .option("-l, --limit <n>", "Max items", "30")
    .option("--cursor <cursor>", "Pagination cursor")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const res = await client.listSessions({
        source: opts.source,
        limit: Number.parseInt(opts.limit, 10) || 30,
        cursor: opts.cursor ?? null,
      });
      printOutput(res, opts.json, () => {
        if (res.sessions.length === 0) {
          console.log("No sessions found.");
          return;
        }
        for (const s of res.sessions) {
          const aliasTag = s.alias ? ` (@${s.alias})` : "";
          console.log(
            `${s.conversationId}${aliasTag} [${s.source}] — ${s.title}${s.updatedAt ? ` (${s.updatedAt})` : ""}`,
          );
        }
        if (res.nextCursor) {
          console.log(`Next cursor: ${res.nextCursor}`);
        }
      });
    });

  sessionsCmd
    .command("show <session>")
    .description("Show turns of an existing conversation (ID or alias)")
    .option("-l, --limit <n>", "Max turns", "20")
    .option("--cursor <cursor>", "Pagination cursor")
    .option("--json", "Output JSON")
    .action(async (session, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const res = await client.getSession(session, {
        limit: Number.parseInt(opts.limit, 10) || 20,
        cursor: opts.cursor ?? null,
      });
      printOutput(res, opts.json, () => {
        console.log(
          `Session: ${res.conversationId}${res.alias ? ` (@${res.alias})` : ""}`,
        );
        for (const t of res.turns) {
          console.log(`\n[User] (${t.modeId ?? "unknown"}):\n${t.prompt}`);
          console.log(`[Gemini] (${t.responseId}):\n${t.responseText}`);
          if (t.pendingTask) {
            console.log(
              `[Pending: ${t.pendingTask.type} status=${t.pendingTask.statusCode ?? "?"}] ${t.pendingTask.statusText ?? ""}`,
            );
          }
          for (const img of t.images ?? []) {
            console.log(`* [image] ${img.url}`);
          }
          for (const m of t.media ?? []) {
            console.log(
              `* [${m.kind}] ${m.filename ?? ""} (${m.mimeType ?? "?"}) ${m.downloadUrl ?? m.url}`,
            );
          }
          for (const a of t.artifacts ?? []) {
            console.log(
              `* [artifact] ${a.title ?? a.filename ?? a.id} (${a.content.length} chars)`,
            );
          }
        }
      });
    });

  sessionsCmd
    .command("search <query>")
    .description("Search remote Gemini conversations")
    .option("--json", "Output JSON")
    .action(async (query, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const results = await client.searchSessions(query);
      printOutput({ conversations: results }, opts.json, () => {
        for (const c of results) {
          console.log(`${c.conversationId} — ${c.title}`);
        }
      });
    });

  sessionsCmd
    .command("rename <session> <title>")
    .description("Rename a session")
    .option("--json", "Output JSON")
    .action(async (session, title, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const conversationId = await client.renameSession(session, title);
      printOutput({ conversationId, title, renamed: true }, opts.json, () => {
        console.log(`Renamed ${conversationId} to "${title}".`);
      });
    });

  sessionsCmd
    .command("delete <session>")
    .description("Delete a session")
    .option("--json", "Output JSON")
    .action(async (session, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const conversationId = await client.deleteSession(session);
      printOutput({ conversationId, deleted: true }, opts.json, () => {
        console.log(`Deleted session ${conversationId}.`);
      });
    });

  // --- ask ---
  program
    .command("ask <prompt>")
    .description("Send a prompt (new session or continue an existing session)")
    .option("-s, --session <idOrAlias>", "Continue existing conversationId or alias")
    .option("-m, --mode <mode>", "Mode alias (auto, fast, thinking, pro) or ID")
    .option(
      "-t, --thinking <level>",
      "Thinking level (low/standard, medium, high/extended, deep_think)",
    )
    .option(
      "--tool <tool>",
      "Tool/feature mode (search, canvas, image, deep_research, guided_learning, video, music, slides, dashboard, web_page, mind_map, timeline, quiz, flash_cards, infographic, storybook)",
    )
    .option("-f, --file <paths...>", "Local file(s) to upload and attach")
    .option("--notebook <ids...>", "Notebook ID(s) (notebooks/... or UUID) to attach as context")
    .option("--gem <idOrTitle>", "Gem / Bot ID or title to run the prompt with")
    .option("--alias <alias>", "Assign a friendly local alias to this session")
    .option("--system <instruction>", "Optional system instruction prefix")
    .option("--thoughts", "Include reasoning/thoughts when available", false)
    .option("--save-images", "Download generated images locally", false)
    .option("--save-media", "Download generated audio/video media locally", false)
    .option("--include-visualizer", "Also download MP4 visualizer video when saving music", false)
    .option("--no-wait", "Do not poll async video generation tasks until completion")
    .option("--output-dir <dir>", "Output directory for saved images/media")
    .option("--output-path <path>", "Explicit output path for saved image/media")
    .option("--no-upscale", "Skip c8o8Fe 2x image upscale")
    .option("--no-watermark", "Keep Gemini watermark on saved PNGs")
    .option("--timeout <ms>", "Override stream/polling timeout in ms")
    .option("--json", "Output JSON")
    .action(async (prompt, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const res = await client.ask({
        prompt,
        session: opts.session,
        mode: opts.mode,
        thinkingLevel: opts.thinking,
        tool: opts.tool,
        files: opts.file,
        notebooks: opts.notebook,
        gem: opts.gem,
        alias: opts.alias,
        systemInstruction: opts.system,
        includeThoughts: Boolean(opts.thoughts),
        saveImages: Boolean(opts.saveImages),
        saveMedia: Boolean(opts.saveMedia),
        includeVisualizerVideo: Boolean(opts.includeVisualizer),
        wait: opts.wait,
        outputDir: opts.outputDir,
        outputPath: opts.outputPath,
        upscale2x: opts.upscale,
        removeWatermark: opts.watermark,
        timeoutMs: parseTimeoutOption(opts.timeout),
      });
      printOutput(res, opts.json, () => {
        console.log(
          `[session=${res.conversationId}${res.alias ? ` @${res.alias}` : ""} mode=${res.mode.name ?? res.mode.id} turn=${res.turnCount}${res.status === "pending" ? " status=pending" : ""}]`,
        );
        if (res.thoughts) {
          console.log(`\n--- Thoughts ---\n${res.thoughts}`);
        }
        if (res.answer) {
          console.log(`\n${res.answer}`);
        }
        if (res.images && res.images.length > 0) {
          console.log(`\n--- Images (${res.images.length}) ---`);
          for (const img of res.images) {
            const loc = img.localPath ? `${img.localPath} ` : "";
            const dims =
              img.width && img.height ? `[${img.width}x${img.height}] ` : "";
            console.log(`* ${loc}${dims}${img.url}`);
          }
        }
        if (res.media && res.media.length > 0) {
          console.log(`\n--- Media (${res.media.length}) ---`);
          for (const m of res.media) {
            const loc = m.localPath ? `${m.localPath} ` : "";
            const dur = m.durationSec ? `[${m.durationSec}s] ` : "";
            console.log(
              `* [${m.kind}] ${loc}${dur}${m.title ? `"${m.title}" ` : ""}${m.downloadUrl ?? m.url}`,
            );
          }
        }
        if (res.artifacts.length > 0) {
          console.log(`\n--- Artifacts (${res.artifacts.length}) ---`);
          for (const a of res.artifacts) {
            console.log(
              `* ${a.title ?? a.filename ?? a.id} (${a.content.length} chars)`,
            );
          }
        }
      });
    });

  // --- image ---
  program
    .command("image <prompt>")
    .description(
      "Generate or edit images, upscale 2x via c8o8Fe, download PNG, and remove watermark",
    )
    .option("-s, --session <idOrAlias>", "Continue existing conversationId or alias")
    .option("-m, --mode <mode>", "Mode alias or ID (defaults to fast for new sessions)")
    .option("-f, --file <paths...>", "Reference image file(s) for editing")
    .option("--alias <alias>", "Assign a friendly local alias to this session")
    .option("-o, --output-path <path>", "Explicit output PNG file path")
    .option("--output-dir <dir>", "Directory to save generated PNGs")
    .option("--no-upscale", "Skip c8o8Fe 2x upscale")
    .option("--no-watermark", "Keep Gemini watermark on saved PNGs")
    .option("--timeout <ms>", "Override stream timeout in ms")
    .option("--json", "Output JSON")
    .action(async (prompt, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const res = await client.generateImage({
        prompt,
        session: opts.session,
        mode: opts.mode,
        files: opts.file,
        alias: opts.alias,
        outputPath: opts.outputPath,
        outputDir: opts.outputDir,
        upscale2x: opts.upscale,
        removeWatermark: opts.watermark,
        timeoutMs: parseTimeoutOption(opts.timeout),
      });
      printOutput(res, opts.json, () => {
        console.log(
          `[session=${res.conversationId}${res.alias ? ` @${res.alias}` : ""} mode=${res.mode.name ?? res.mode.id} turn=${res.turnCount}]`,
        );
        if (res.answer) console.log(`\n${res.answer}`);
        for (const img of res.images ?? []) {
          console.log(
            `* ${img.localPath ?? img.url} (${img.width ?? "?"}x${img.height ?? "?"}, 2x=${Boolean(img.upscaled2x)}, wmRemoved=${Boolean(img.watermarkRemoved)})`,
          );
        }
      });
    });

  // --- music ---
  program
    .command("music <prompt>")
    .description("Generate music with Gemini (Lyria) and download the audio file")
    .option("-s, --session <idOrAlias>", "Continue existing conversationId or alias")
    .option("-m, --mode <mode>", "Mode alias or ID")
    .option("-f, --file <paths...>", "Reference file(s)")
    .option("--alias <alias>", "Assign a friendly local alias to this session")
    .option("-o, --output-path <path>", "Explicit output audio file path")
    .option("--output-dir <dir>", "Directory to save generated audio")
    .option("--include-visualizer", "Also download the MP4 visualizer video", false)
    .option("--timeout <ms>", "Override stream/download timeout in ms")
    .option("--json", "Output JSON")
    .action(async (prompt, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const res = await client.generateMusic({
        prompt,
        session: opts.session,
        mode: opts.mode,
        files: opts.file,
        alias: opts.alias,
        outputPath: opts.outputPath,
        outputDir: opts.outputDir,
        includeVisualizerVideo: Boolean(opts.includeVisualizer),
        timeoutMs: parseTimeoutOption(opts.timeout),
      });
      printOutput(res, opts.json, () => {
        console.log(
          `[session=${res.conversationId}${res.alias ? ` @${res.alias}` : ""} mode=${res.mode.name ?? res.mode.id} turn=${res.turnCount}]`,
        );
        if (res.answer) console.log(`\n${res.answer}`);
        for (const m of res.media ?? []) {
          console.log(
            `* [${m.kind}] ${m.localPath ?? m.downloadUrl ?? m.url}${m.durationSec ? ` (${m.durationSec}s)` : ""}${m.title ? ` — ${m.title}` : ""}`,
          );
        }
      });
    });

  // --- video ---
  program
    .command("video <prompt>")
    .description("Generate a video with Gemini (Veo), poll until ready, and download the MP4")
    .option("-s, --session <idOrAlias>", "Continue existing conversationId or alias")
    .option("-m, --mode <mode>", "Mode alias or ID")
    .option("-f, --file <paths...>", "Reference image/video file(s)")
    .option("--alias <alias>", "Assign a friendly local alias to this session")
    .option("-o, --output-path <path>", "Explicit output MP4 file path")
    .option("--output-dir <dir>", "Directory to save generated MP4")
    .option("--no-wait", "Return immediately with pending session ID without polling")
    .option("--timeout <ms>", "Override polling/download timeout in ms")
    .option("--json", "Output JSON")
    .action(async (prompt, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const res = await client.generateVideo({
        prompt,
        session: opts.session,
        mode: opts.mode,
        files: opts.file,
        alias: opts.alias,
        outputPath: opts.outputPath,
        outputDir: opts.outputDir,
        wait: opts.wait,
        timeoutMs: parseTimeoutOption(opts.timeout),
      });
      printOutput(res, opts.json, () => {
        console.log(
          `[session=${res.conversationId}${res.alias ? ` @${res.alias}` : ""} mode=${res.mode.name ?? res.mode.id} turn=${res.turnCount}${res.status === "pending" ? " status=pending" : ""}]`,
        );
        if (res.answer) console.log(`\n${res.answer}`);
        for (const m of res.media ?? []) {
          console.log(
            `* [${m.kind}] ${m.localPath ?? m.downloadUrl ?? m.url} (${m.width ?? "?"}x${m.height ?? "?"}, ${m.durationSec ?? "?"}s)`,
          );
        }
      });
    });

  // --- watermark ---
  program
    .command("watermark <inputPath>")
    .description("Detect or remove the Gemini sparkle watermark from a local PNG")
    .option("-o, --output <path>", "Destination PNG path (defaults to overwriting inputPath)")
    .option("--detect-only", "Detect watermark presence without modifying the file", false)
    .option("--json", "Output JSON")
    .action(async (inputPath, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const res = opts.detectOnly
        ? await client.detectWatermark(inputPath)
        : await client.removeWatermark(inputPath, opts.output);
      printOutput(res, opts.json);
    });

  // --- notebooks ---
  const notebooksCmd = program
    .command("notebooks")
    .description("List Gemini Notebooks");

  notebooksCmd
    .command("list")
    .description("List notebooks on your account")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const notebooks = await client.listNotebooks();
      printOutput({ notebooks }, opts.json, () => {
        if (notebooks.length === 0) {
          console.log("No notebooks found.");
          return;
        }
        for (const n of notebooks) {
          console.log(
            `${n.id} — ${n.title}${n.updatedAt ? ` (${n.updatedAt})` : ""}`,
          );
        }
      });
    });

  // --- gems ---
  const gemsCmd = program
    .command("gems")
    .description("List Gemini Gems (Bots)");

  gemsCmd
    .command("list")
    .description("List custom and premade Gems")
    .option("--filter <type>", "all | user | premade", "all")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const filter =
        opts.filter === "user" || opts.filter === "premade"
          ? opts.filter
          : "all";
      const gems = await client.listGems(filter);
      printOutput({ gems }, opts.json, () => {
        if (gems.length === 0) {
          console.log("No gems found.");
          return;
        }
        for (const g of gems) {
          const pin = g.isPinned ? " [pinned]" : "";
          console.log(
            `${g.id} [${g.source}]${pin} — ${g.title}${g.description ? ` — ${g.description}` : ""}`,
          );
        }
      });
    });

  // --- tasks (Scheduled actions) ---
  const tasksCmd = program
    .command("tasks")
    .description("Manage Gemini Scheduled Tasks");

  tasksCmd
    .command("list")
    .description("List all scheduled tasks")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const tasks = await client.listTasks();
      printOutput({ tasks }, opts.json, () => {
        if (tasks.length === 0) {
          console.log("No scheduled tasks found.");
          return;
        }
        for (const t of tasks) {
          console.log(
            `${t.taskId} [${t.status}] — ${t.title ?? t.query ?? "(Untitled task)"}`,
          );
        }
      });
    });

  tasksCmd
    .command("show <taskId>")
    .description("Show details of a scheduled task")
    .option("--json", "Output JSON")
    .action(async (taskId, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const task = await client.getTask(taskId);
      printOutput({ task }, opts.json, () => {
        if (!task) {
          console.log(`Task ${taskId} not found.`);
          return;
        }
        console.log(`${task.taskId} [${task.status}]`);
        if (task.title) console.log(`Title:   ${task.title}`);
        if (task.query) console.log(`Prompt:  ${task.query}`);
        if (task.schedule) {
          console.log(`Schedule: ${JSON.stringify(task.schedule)}`);
        }
      });
    });

  tasksCmd
    .command("create <prompt>")
    .description("Create a scheduled task")
    .option("--title <title>", "Optional task title")
    .option("-s, --session <idOrAlias>", "Optional conversationId or local alias")
    .option("--hour <n>", "Hour of day (0-23)", "9")
    .option("--minute <n>", "Minute of hour (0-59)", "0")
    .option("--days <list>", "Comma-separated ISO days of week (1=Mon..7=Sun)")
    .option("--every <n>", "Repeat interval", "1")
    .option("--unit <n>", "Frequency unit enum (default 5)", "5")
    .option("--timezone <tz>", "IANA timezone")
    .option("--json", "Output JSON")
    .action(async (prompt, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const sessionId = opts.session
        ? client.localSessions.resolveConversationId(opts.session)
        : undefined;
      const daysOfWeek = opts.days
        ? String(opts.days)
            .split(",")
            .map((x) => Number.parseInt(x.trim(), 10))
            .filter((n) => Number.isFinite(n) && n >= 1 && n <= 7)
        : undefined;
      const task = await client.createTask({
        prompt,
        title: opts.title,
        conversationId: sessionId,
        hours: Number.parseInt(opts.hour, 10),
        minutes: Number.parseInt(opts.minute, 10),
        daysOfWeek,
        every: Number.parseInt(opts.every, 10) || 1,
        frequencyUnit: Number.parseInt(opts.unit, 10) || 5,
        timezone: opts.timezone,
      });
      printOutput({ task }, opts.json, () => {
        console.log(
          task
            ? `Created task ${task.taskId} [${task.status}]: ${task.title ?? task.query ?? prompt}`
            : "Task created.",
        );
      });
    });

  tasksCmd
    .command("pause <taskId>")
    .description("Pause a scheduled task")
    .option("--json", "Output JSON")
    .action(async (taskId, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const task = await client.pauseTask(taskId);
      printOutput({ taskId, task, paused: true }, opts.json, () => {
        console.log(`Paused task ${taskId}.`);
      });
    });

  tasksCmd
    .command("resume <taskId>")
    .description("Resume a paused scheduled task")
    .option("--json", "Output JSON")
    .action(async (taskId, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const task = await client.resumeTask(taskId);
      printOutput({ taskId, task, resumed: true }, opts.json, () => {
        console.log(`Resumed task ${taskId}.`);
      });
    });

  tasksCmd
    .command("delete <taskId>")
    .description("Delete a scheduled task")
    .option("--json", "Output JSON")
    .action(async (taskId, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      await client.deleteTask(taskId);
      printOutput({ taskId, deleted: true }, opts.json, () => {
        console.log(`Deleted task ${taskId}.`);
      });
    });

  // --- memories ---
  const memoriesCmd = program
    .command("memories")
    .description("List or delete Gemini saved memories");

  memoriesCmd
    .command("list")
    .description("List saved Gemini memories")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      const memories = await client.listMemories();
      printOutput({ memories }, opts.json, () => {
        if (memories.length === 0) {
          console.log("No memories found.");
          return;
        }
        for (const m of memories) {
          console.log(`${m.id} — ${m.text}`);
        }
      });
    });

  memoriesCmd
    .command("delete <memoryId>")
    .description("Delete a saved memory by ID")
    .option("--json", "Output JSON")
    .action(async (memoryId, opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      await client.deleteMemory(memoryId);
      printOutput({ memoryId, deleted: true }, opts.json, () => {
        console.log(`Deleted memory ${memoryId}.`);
      });
    });

  // --- interactive chat ---
  program
    .command("chat")
    .description(
      "Interactive multi-turn chat REPL supporting mode & session switching",
    )
    .option("-s, --session <idOrAlias>", "Start attached to an existing session")
    .option("-m, --mode <mode>", "Initial mode (auto, fast, thinking, pro)")
    .option("--alias <alias>", "Local alias for this chat")
    .action(async (opts, cmd) => {
      const client = new GeminiAssistantClient(getAccountIndex(cmd));
      let currentSession: string | undefined = opts.session;
      let currentMode: string | undefined = opts.mode;
      let pendingAlias: string | undefined = opts.alias;

      const rl = readline.createInterface({ input, output });
      console.log(
        "Gemini Assistant REPL. Commands: /new, /session <id>, /mode <name>, /modes, /list, /exit",
      );
      try {
        while (true) {
          const line = (
            await rl.question(
              `\n[${currentSession ?? "new"} | ${currentMode ?? "auto"}]> `,
            )
          ).trim();
          if (!line) continue;
          if (line === "/exit" || line === "/quit") break;
          if (line === "/new") {
            currentSession = undefined;
            console.log("Switched to a new session.");
            continue;
          }
          if (line.startsWith("/session ")) {
            currentSession = line.slice(9).trim();
            console.log(`Attached to session: ${currentSession}`);
            continue;
          }
          if (line.startsWith("/mode ")) {
            currentMode = line.slice(6).trim();
            console.log(`Switched mode to: ${currentMode}`);
            continue;
          }
          if (line === "/modes") {
            const modes = await client.listModes();
            for (const m of modes) {
              console.log(`  - ${m.name} (${m.aliases.join(", ")}) [${m.id}]`);
            }
            continue;
          }
          if (line === "/list") {
            const { sessions } = await client.listSessions({ limit: 15 });
            for (const s of sessions) {
              console.log(
                `  - ${s.conversationId}${s.alias ? ` (@${s.alias})` : ""}: ${s.title}`,
              );
            }
            continue;
          }

          const res = await client.ask({
            prompt: line,
            session: currentSession,
            mode: currentMode,
            alias: pendingAlias,
          });
          currentSession = res.conversationId;
          pendingAlias = undefined;
          console.log(`\n${res.answer}`);
        }
      } finally {
        rl.close();
      }
    });

  // --- mcp ---
  program
    .command("mcp")
    .description("Run MCP server over stdio")
    .action(async (_opts, cmd) => {
      await startMcpStdioServer(getAccountIndex(cmd));
    });

  return program;
}

export async function runCli(argv: string[] = process.argv): Promise<void> {
  const program = createCliProgram();
  await program.parseAsync(argv);
}

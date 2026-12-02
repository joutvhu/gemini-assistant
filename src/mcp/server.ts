import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { GeminiAssistantClient } from "../core/client.js";
import { getPackageVersion } from "../core/config/paths.js";
import {
  formatMcpAskResponse,
  formatMcpCapabilities,
  formatMcpModes,
  formatMcpSearchSessions,
  formatMcpSessionHistory,
  formatMcpSessionsList,
  formatMcpStatus,
} from "./format.js";

function toToolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: message }),
      },
    ],
  };
}

function toJsonResult(data: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

export function createGeminiMcpServer(accountIndex = 0): McpServer {
  const client = new GeminiAssistantClient(accountIndex);

  const server = new McpServer(
    {
      name: "gemini-assistant",
      title: "Gemini Assistant",
      version: getPackageVersion(),
      description:
        "MCP server integrating Google Gemini Web for AI agents: delegates multi-turn chat, frontier reasoning, deep web research, YouTube/URL/file analysis, Canvas/structured artifacts, Notebooks/Gems context, and image/music/video generation with automatic local download and PNG watermark cleanup.",
    },
    {
      instructions:
        "Use Gemini Assistant when you need capabilities beyond local code editing: (1) generate/edit images, music, or videos locally (`tool`: image/music/video), (2) run deep web synthesis or grounded search (`tool`: deep_research/search), (3) analyze YouTube links, URLs, or attached `files` (PDFs, docs, images), (4) get a second opinion via `pro`/`thinking` modes or `deep_think`, (5) draft standalone HTML/slides/dashboards/diagrams (`tool`: canvas/web_page/dashboard/slides/mind_map/infographic), or (6) query the user's Gemini `notebooks`, `gem`s, or past `gemini_sessions`. Operational rules: call `gemini_capabilities` before passing an explicit `mode` or `thinkingLevel` (locked tiers throw an error); pass `session` (conversationId or alias) to `gemini_chat` to continue threads or refine previously generated images/artifacts instead of re-uploading them via `files`; generated media saves locally with PNG watermarks removed automatically unless `saveMedia: false` (for pre-existing local PNGs, use CLI `gemini-assistant watermark <inputPath>`).",
    },
  );

  server.registerTool(
    "gemini_status",
    {
      title: "Check Gemini Assistant Status",
      description:
        "Check authentication status, active build label, schema sync summary, and optional cookie rotation health.",
      inputSchema: {
        testRotate: z
          .boolean()
          .optional()
          .describe("Also call RotateCookies to verify cookie refresh works"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ testRotate }) => {
      try {
        const status = await client.status({ testRotate });
        return toJsonResult(formatMcpStatus(status));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "gemini_list_modes",
    {
      title: "List Available Gemini Modes",
      description:
        "Fetch available Gemini Web modes/models for the authenticated account (e.g. auto, fast, thinking, pro) with lock status (`unlocked`), supported `thinkingLevels`, IDs, and aliases.",
      inputSchema: {
        refresh: z
          .boolean()
          .optional()
          .describe("Force refresh modes from Gemini server"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ refresh }) => {
      try {
        const modes = await client.listModes(Boolean(refresh));
        return toJsonResult(formatMcpModes(modes));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "gemini_capabilities",
    {
      title: "Inspect Account Capabilities & Quotas",
      description:
        "Inspect what the currently authenticated Gemini account supports: unlocked vs locked modes, supported thinking levels per mode, and available tools/options with quotas (Deep Research, Image/Video/Music generation, etc.).",
      inputSchema: {
        refresh: z
          .boolean()
          .optional()
          .describe("Force refresh capabilities from Gemini server"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ refresh }) => {
      try {
        const caps = await client.capabilities(Boolean(refresh));
        return toJsonResult(formatMcpCapabilities(caps));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "gemini_sessions",
    {
      title: "List, Search, or Inspect Gemini Sessions",
      description:
        "Read-only Gemini session inspector. Pass `session` (c_... or local alias) to retrieve turns, generated images/audio/video media, and pending async task status; pass `query` to search remote conversations; or omit both to list remote and local sessions.",
      inputSchema: {
        session: z
          .string()
          .min(1)
          .optional()
          .describe("Conversation ID (c_...) or local alias to inspect turns/history"),
        query: z
          .string()
          .min(1)
          .optional()
          .describe("Search keyword or phrase across remote Gemini conversations"),
        source: z
          .enum(["all", "remote", "local"])
          .optional()
          .describe("Where to list sessions from when listing (default: all)"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Maximum number of sessions (default: 30) or turns (default: 20) to return"),
        cursor: z
          .string()
          .optional()
          .describe("Pagination cursor returned by a previous list or inspect call"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ session, query, source, limit, cursor }) => {
      try {
        if (session && query) {
          throw new Error(
            "Pass either 'session' (inspect history), 'query' (search), or neither (list) — not both.",
          );
        }
        if (session) {
          const res = await client.getSession(session, {
            limit,
            cursor: cursor ?? null,
          });
          const modes =
            client.getCachedModes() ??
            (await client.listModes().catch(() => null));
          return toJsonResult(formatMcpSessionHistory(res, modes));
        }
        if (query) {
          const conversations = await client.searchSessions(query, {
            limit: limit ?? 30,
          });
          return toJsonResult(formatMcpSearchSessions(conversations));
        }
        const res = await client.listSessions({
          source,
          limit,
          cursor: cursor ?? null,
        });
        const modes =
          client.getCachedModes() ??
          (source !== "local"
            ? await client.listModes().catch(() => null)
            : null);
        return toJsonResult(formatMcpSessionsList(res, modes));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "gemini_chat",
    {
      title: "Chat or Generate with Gemini",
      description:
        "Unified Gemini Web conversation, research, analysis, and media/artifact generation tool. Use it to delegate web research, analyze YouTube links/URLs/local `files`, get a second opinion from Gemini reasoning modes (`pro`, `thinking`, `deep_think`), query `notebooks` or `gem`s, generate structured artifacts (`canvas`, `slides`, `dashboard`, `web_page`, `mind_map`, `timeline`, `quiz`, `flash_cards`, `infographic`, `storybook`), or create local assets via `tool`: `image` (defaults to fast mode, upgrades 2x, auto-downloads PNG and removes watermark), `music` (~50-90s sync, auto-downloads MP3), `video` (defaults to pro mode, polls async job and auto-downloads MP4), `deep_research` (defaults to pro mode), `search`, or `guided_learning`. Omit `session` for a new thread, or pass `session` (c_... or local alias) to continue/refine.",
      inputSchema: {
        prompt: z
          .string()
          .min(1)
          .describe(
            "Prompt, question, or generation instruction; include URLs/YouTube links or aspect ratios (e.g. '16:9', '9:16') directly here",
          ),
        session: z
          .string()
          .optional()
          .describe(
            "Existing conversationId (c_...) or local alias to continue/refine; omit for a new session",
          ),
        mode: z
          .string()
          .optional()
          .describe(
            "Mode/model alias (auto, fast, thinking, pro) or exact modeId",
          ),
        thinkingLevel: z
          .union([z.string(), z.number().int()])
          .optional()
          .describe(
            "Thinking depth when supported by the mode: low/standard, medium, high/extended, deep_think, or numeric ID",
          ),
        tool: z
          .string()
          .optional()
          .describe(
            "Optional Gemini tool/feature mode: search, canvas, image, deep_research, guided_learning, video, music, slides, dashboard, web_page, mind_map, timeline, quiz, flash_cards, infographic, storybook",
          ),
        files: z
          .array(z.string().min(1))
          .optional()
          .describe("Optional local file paths to upload and attach (e.g. documents, reference images for editing/img2video)"),
        notebooks: z
          .array(z.string().min(1))
          .optional()
          .describe("Optional Gemini Notebook IDs (notebooks/... or UUID) to attach as context"),
        gem: z
          .string()
          .optional()
          .describe("Optional Gem / Bot ID or title to invoke"),
        alias: z
          .string()
          .optional()
          .describe(
            "Optional human-friendly local alias to assign to this session",
          ),
        systemInstruction: z
          .string()
          .optional()
          .describe("Optional system-style role/instruction prepended to prompt"),
        includeThoughts: z
          .boolean()
          .optional()
          .describe("Include reasoning/thoughts field when available"),
        saveMedia: z
          .boolean()
          .optional()
          .describe("Download generated images/audio/video locally (default true when media/images are generated; set false to return URLs only)"),
        includeVisualizerVideo: z
          .boolean()
          .optional()
          .describe("When saving music, also download the MP4 visualizer video alongside the MP3 (default false)"),
        wait: z
          .boolean()
          .optional()
          .describe("Poll async generation tasks (such as video) until finished (default true; if false, returns status='pending' with conversationId)"),
        outputDir: z
          .string()
          .optional()
          .describe("Override output directory for downloaded files (defaults: ~/Pictures/gemini, ~/Music/gemini, ~/Videos/gemini)"),
        outputPath: z
          .string()
          .optional()
          .describe("Explicit output file path for a downloaded image/audio/video"),
        upscale2x: z
          .boolean()
          .optional()
          .describe("Attempt c8o8Fe 2x upscale when saving generated images (default true)"),
        removeWatermark: z
          .boolean()
          .optional()
          .describe("Remove the Gemini sparkle watermark on saved PNGs (default true)"),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Override stream/polling timeout in milliseconds (default 180000, or 420000 for heavy tools/deep_think)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (
      {
        prompt,
        session,
        mode,
        thinkingLevel,
        tool,
        files,
        notebooks,
        gem,
        alias,
        systemInstruction,
        includeThoughts,
        saveMedia,
        includeVisualizerVideo,
        wait,
        outputDir,
        outputPath,
        upscale2x,
        removeWatermark,
        timeoutMs,
      },
      extra,
    ) => {
      const progressToken = extra?._meta?.progressToken;
      let progressStep = 0;
      let lastStageMessage = tool
        ? `Running Gemini with tool "${tool}"...`
        : "Running Gemini...";
      const sendProgress = (message: string) => {
        if (progressToken === undefined) return;
        progressStep += 1;
        void extra
          .sendNotification({
            method: "notifications/progress",
            params: {
              progressToken,
              progress: progressStep,
              message,
            },
          })
          .catch(() => {});
      };

      let heartbeat: NodeJS.Timeout | undefined;
      if (progressToken !== undefined) {
        const startedAt = Date.now();
        heartbeat = setInterval(() => {
          const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
          sendProgress(`${lastStageMessage} (${elapsedSec}s elapsed)`);
        }, 10_000);
        if (typeof heartbeat.unref === "function") heartbeat.unref();
      }

      try {
        const shouldSave = saveMedia ?? true;
        const result = await client.ask({
          prompt,
          session,
          mode,
          thinkingLevel,
          tool,
          files,
          notebooks,
          gem,
          alias,
          systemInstruction,
          includeThoughts,
          saveImages: shouldSave,
          saveMedia: shouldSave,
          includeVisualizerVideo,
          wait,
          outputDir,
          outputPath,
          upscale2x,
          removeWatermark,
          timeoutMs,
          signal: extra?.signal,
          onProgress: (ev) => {
            lastStageMessage = ev.message;
            sendProgress(ev.message);
          },
        });
        return toJsonResult(formatMcpAskResponse(result));
      } catch (err) {
        return toToolError(err);
      } finally {
        if (heartbeat) clearInterval(heartbeat);
      }
    },
  );

  server.registerTool(
    "gemini_rename_session",
    {
      title: "Rename Gemini Session",
      description: "Rename a Gemini conversation on the server and locally.",
      inputSchema: {
        session: z
          .string()
          .min(1)
          .describe("Conversation ID (c_...) or local alias"),
        title: z.string().min(1).describe("New conversation title"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ session, title }) => {
      try {
        const conversationId = await client.renameSession(session, title);
        return toJsonResult({ conversationId, title, renamed: true });
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "gemini_delete_session",
    {
      title: "Delete Gemini Session",
      description:
        "Permanently delete a Gemini conversation from the account and local session store.",
      inputSchema: {
        session: z
          .string()
          .min(1)
          .describe("Conversation ID (c_...) or local alias to delete"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ session }) => {
      try {
        const conversationId = await client.deleteSession(session);
        return toJsonResult({ conversationId, deleted: true });
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  return server;
}

export async function startMcpStdioServer(accountIndex = 0): Promise<void> {
  const server = createGeminiMcpServer(accountIndex);

  const shutdown = () => process.exit(0);
  const ignoreEpipe = (err: NodeJS.ErrnoException) => {
    if (err?.code === "EPIPE" || /EPIPE/i.test(err?.message || "")) {
      process.exit(0);
    }
  };

  process.stdin.on("end", shutdown);
  process.stdin.on("close", shutdown);
  process.stdout.on("error", ignoreEpipe);
  process.stderr.on("error", ignoreEpipe);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

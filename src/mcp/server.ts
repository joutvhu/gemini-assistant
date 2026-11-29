import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { GeminiAssistantClient } from "../core/client.js";
import {
  formatMcpAskResponse,
  formatMcpCapabilities,
  formatMcpModes,
  formatMcpSearchSessions,
  formatMcpSessionHistory,
  formatMcpSessionsList,
  formatMcpStatus,
  formatMcpSyncSchema,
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

  const server = new McpServer({
    name: "gemini-assistant",
    version: "0.1.0",
  });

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
    "gemini_list_sessions",
    {
      title: "List Gemini Conversation Sessions",
      description:
        "List conversation sessions from Gemini Web account and/or local session alias store, with pagination support.",
      inputSchema: {
        source: z
          .enum(["all", "remote", "local"])
          .optional()
          .describe("Where to list sessions from (default: all)"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Maximum number of sessions to return (default: 30)"),
        cursor: z
          .string()
          .optional()
          .describe("Pagination cursor returned by a previous call"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ source, limit, cursor }) => {
      try {
        const res = await client.listSessions({
          source,
          limit,
          cursor: cursor ?? null,
        });
        return toJsonResult(
          formatMcpSessionsList(res, client.getCachedModes()),
        );
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "gemini_get_session",
    {
      title: "Get Gemini Session History",
      description:
        "Retrieve recent turns (prompts, answers, modes, generated images/audio/video media, and pending async task status) of an existing conversation by conversationId (c_...) or local alias.",
      inputSchema: {
        session: z
          .string()
          .min(1)
          .describe("Conversation ID (c_...) or local alias"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Maximum number of turns to fetch (default: 20)"),
        cursor: z
          .string()
          .optional()
          .describe("Pagination cursor for older turns"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ session, limit, cursor }) => {
      try {
        const res = await client.getSession(session, {
          limit,
          cursor: cursor ?? null,
        });
        return toJsonResult(
          formatMcpSessionHistory(res, client.getCachedModes()),
        );
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "gemini_search_sessions",
    {
      title: "Search Gemini Sessions",
      description: "Search remote Gemini conversation history by keyword.",
      inputSchema: {
        query: z.string().min(1).describe("Search keyword or phrase"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ query }) => {
      try {
        const conversations = await client.searchSessions(query);
        return toJsonResult(formatMcpSearchSessions(conversations));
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
        "Unified Gemini Web conversation and generation tool. Omit `session` to start a new conversation, or pass `session` (conversationId c_... or local alias) to continue or refine an existing thread. Supports switching unlocked modes (auto, fast, thinking, pro, or raw modeId), selecting `thinkingLevel`, attaching local `files`, and invoking `tool`: search, canvas, image (defaults to fast mode on new sessions, upgrades 2x, auto-downloads PNG and removes watermark), music (auto-downloads MP3), video (polls async job and auto-downloads MP4), deep_research, or guided_learning.",
      inputSchema: {
        prompt: z.string().min(1).describe("Prompt, question, or generation instruction for Gemini"),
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
            "Optional Gemini tool/feature mode: search, canvas, image, deep_research, guided_learning, video, music",
          ),
        files: z
          .array(z.string().min(1))
          .optional()
          .describe("Optional local file paths to upload and attach (e.g. documents, reference images for editing/img2video)"),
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
    async ({
      prompt,
      session,
      mode,
      thinkingLevel,
      tool,
      files,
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
    }) => {
      try {
        const shouldSave = saveMedia ?? true;
        const result = await client.ask({
          prompt,
          session,
          mode,
          thinkingLevel,
          tool,
          files,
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
        });
        return toJsonResult(formatMcpAskResponse(result));
      } catch (err) {
        return toToolError(err);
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

  server.registerTool(
    "gemini_sync_schema",
    {
      title: "Sync Gemini Web Schema",
      description:
        "Force re-sync RPC IDs and protocol endpoints from the live Gemini Web bundle.",
      inputSchema: {},
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async () => {
      try {
        const schema = await client.syncSchema(true);
        return toJsonResult(formatMcpSyncSchema(schema));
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

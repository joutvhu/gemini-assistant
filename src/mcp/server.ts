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
        "Retrieve recent turns (prompts, answers, modes) of an existing conversation by conversationId (c_...) or local alias.",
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
    "gemini_ask",
    {
      title: "Ask Gemini Assistant",
      description:
        "Send a prompt to Gemini Web. Omit `session` to start a new conversation, or pass a `session` (conversationId c_... or local alias) to continue an existing conversation. Supports switching unlocked modes (auto, fast, thinking, pro, or raw modeId), selecting `thinkingLevel`, invoking a `tool` (search, canvas, image, deep_research, guided_learning, video, music), and attaching local `files`.",
      inputSchema: {
        prompt: z.string().min(1).describe("Prompt or question for Gemini"),
        session: z
          .string()
          .optional()
          .describe(
            "Existing conversationId (c_...) or local alias to continue; omit for a new session",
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
          .describe("Optional local file paths to upload and attach to the prompt"),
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
        saveImages: z
          .boolean()
          .optional()
          .describe("Download generated images locally (with 2x upscale and watermark removal by default)"),
        saveMedia: z
          .boolean()
          .optional()
          .describe("Download generated audio/video files locally (for tool=music or tool=video)"),
        includeVisualizerVideo: z
          .boolean()
          .optional()
          .describe("When saving music, also download the MP4 visualizer video alongside the MP3 audio"),
        wait: z
          .boolean()
          .optional()
          .describe("Poll async generation tasks (such as video) until finished (default true)"),
        outputDir: z
          .string()
          .optional()
          .describe("Directory to save downloaded images/media when saveImages or saveMedia is true"),
        outputPath: z
          .string()
          .optional()
          .describe("Explicit file path for a downloaded image/media when saveImages or saveMedia is true"),
        upscale2x: z
          .boolean()
          .optional()
          .describe("Attempt c8o8Fe 2x upscale when saving images (default true)"),
        removeWatermark: z
          .boolean()
          .optional()
          .describe("Remove the Gemini sparkle watermark on saved PNGs (default true)"),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Override stream/polling timeout in milliseconds"),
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
      saveImages,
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
          saveImages,
          saveMedia,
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
    "gemini_generate_image",
    {
      title: "Generate or Edit Image with Gemini",
      description:
        "Generate or edit images using Gemini Web, automatically upgrade to 2x resolution via c8o8Fe when available, download full-resolution PNGs to disk, and remove the Gemini sparkle watermark by default. To refine a previously generated image, pass its `session` (conversationId or alias) rather than re-uploading the output PNG.",
      inputSchema: {
        prompt: z
          .string()
          .min(1)
          .describe("Natural-language image prompt or editing instruction"),
        files: z
          .array(z.string().min(1))
          .optional()
          .describe("Optional local reference image paths for editing/img2img"),
        session: z
          .string()
          .optional()
          .describe("Existing conversationId (c_...) or local alias to continue refining"),
        mode: z
          .string()
          .optional()
          .describe("Optional mode alias or ID (defaults to fast for new image sessions)"),
        alias: z
          .string()
          .optional()
          .describe("Optional local alias for this session"),
        outputPath: z
          .string()
          .optional()
          .describe("Optional explicit output file path for the saved PNG"),
        outputDir: z
          .string()
          .optional()
          .describe("Optional output directory (defaults to ~/Pictures/gemini or GEMINI_IMAGES_DIR)"),
        upscale2x: z
          .boolean()
          .optional()
          .describe("Attempt c8o8Fe 2x full-resolution upscale (default true)"),
        removeWatermark: z
          .boolean()
          .optional()
          .describe("Remove the Gemini sparkle watermark via reverse alpha-blending (default true)"),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Override stream timeout in milliseconds (default 420000 for image tool)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const result = await client.generateImage(args);
        return toJsonResult(formatMcpAskResponse(result));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "gemini_generate_music",
    {
      title: "Generate Music with Gemini",
      description:
        "Generate a music track with Gemini Web (Lyria) and download the audio MP3 locally (plus optional MP4 visualizer video).",
      inputSchema: {
        prompt: z
          .string()
          .min(1)
          .describe("Natural-language music prompt (genre, mood, instruments, lyrics/instrumental, duration)"),
        files: z
          .array(z.string().min(1))
          .optional()
          .describe("Optional local reference file paths"),
        session: z
          .string()
          .optional()
          .describe("Existing conversationId (c_...) or local alias to continue"),
        mode: z
          .string()
          .optional()
          .describe("Optional mode alias or ID"),
        alias: z
          .string()
          .optional()
          .describe("Optional local alias for this session"),
        outputPath: z
          .string()
          .optional()
          .describe("Optional explicit output file path for the saved audio file"),
        outputDir: z
          .string()
          .optional()
          .describe("Optional output directory (defaults to ~/Music/gemini or GEMINI_MUSIC_DIR)"),
        includeVisualizerVideo: z
          .boolean()
          .optional()
          .describe("Also download the generated MP4 visualizer video alongside the MP3 (default false)"),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Override stream/download timeout in milliseconds"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const result = await client.generateMusic(args);
        return toJsonResult(formatMcpAskResponse(result));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "gemini_generate_video",
    {
      title: "Generate Video with Gemini",
      description:
        "Generate a video with Gemini Web (Veo), poll until rendering completes (unless wait=false), and download the resulting MP4 locally.",
      inputSchema: {
        prompt: z
          .string()
          .min(1)
          .describe("Natural-language video prompt (scene, motion, lighting, aspect ratio)"),
        files: z
          .array(z.string().min(1))
          .optional()
          .describe("Optional local reference image/video paths for image-to-video"),
        session: z
          .string()
          .optional()
          .describe("Existing conversationId (c_...) or local alias to continue"),
        mode: z
          .string()
          .optional()
          .describe("Optional mode alias or ID"),
        alias: z
          .string()
          .optional()
          .describe("Optional local alias for this session"),
        outputPath: z
          .string()
          .optional()
          .describe("Optional explicit output file path for the saved MP4"),
        outputDir: z
          .string()
          .optional()
          .describe("Optional output directory (defaults to ~/Videos/gemini or GEMINI_VIDEOS_DIR)"),
        wait: z
          .boolean()
          .optional()
          .describe("Wait and poll until video generation completes (default true; if false, returns pending session ID)"),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Override polling/download timeout in milliseconds (default 420000)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const result = await client.generateVideo(args);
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

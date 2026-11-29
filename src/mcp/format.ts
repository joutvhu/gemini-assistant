import type {
  AccountCapabilitiesReport,
  AskResponse,
  AssistantStatus,
  MergedSessionItem,
} from "../core/client.js";
import type {
  ConversationTurn,
  GeminiMode,
  RemoteConversation,
} from "../core/protocol/batchexecute.js";
import type {
  GeneratedImage,
  GeneratedMedia,
} from "../core/protocol/process-session.js";
import type { GeminiSchema } from "../core/protocol/schema-sync.js";

const KNOWN_MODE_NAMES: Record<string, string> = {
  "8c46e95b1a07cecc": "Auto",
  "56fdd199312815e2": "4 Hydrogen",
  e6fa609c3fa255c0: "Neon",
  "95a4c0abcba24364": "Carbon",
};

const PRIMARY_TOOL_BY_FEATURE_ID: Record<number, string> = {
  1: "deep_research",
  2: "canvas",
  11: "video",
  13: "search",
  14: "image",
  21: "music",
  24: "guided_learning",
};

const PRIMARY_TOOL_BY_ENUM_NAME: Record<string, string> = {
  FEATURE_MODE_DEEP_RESEARCH: "deep_research",
  FEATURE_MODE_IMMERSIVE_COMPOSER: "canvas",
  FEATURE_MODE_VIDEO_GENERATION: "video",
  FEATURE_MODE_GOOGLE_SEARCH: "search",
  FEATURE_MODE_IMAGE_GENERATION: "image",
  FEATURE_MODE_MUSIC_GENERATION: "music",
  FEATURE_MODE_LEARNING: "guided_learning",
};

// Capability IDs checked by Gemini Web's toolbox drawer (from GetUserStatus arr[17] / modes[].capabilities)
const CAPABILITY_TOOL_RULES: {
  capabilityId: number;
  requiredCapabilityId?: number;
  featureModeId: number;
  tool: string;
}[] = [
  { capabilityId: 50, featureModeId: 1, tool: "deep_research" },
  { capabilityId: 51, featureModeId: 2, tool: "canvas" },
  { capabilityId: 71, requiredCapabilityId: 140, featureModeId: 11, tool: "video" },
  { capabilityId: 82, featureModeId: 14, tool: "image" },
  { capabilityId: 117, featureModeId: 24, tool: "guided_learning" },
  { capabilityId: 139, featureModeId: 21, tool: "music" },
];

function thinkingAliasFromCode(code: string, id: number): string {
  if (code === "THINKING_LEVEL_STANDARD" || id === 1) return "low";
  if (code === "THINKING_LEVEL_MEDIUM" || id === 4) return "medium";
  if (code === "THINKING_LEVEL_EXTENDED" || id === 2) return "high";
  if (code === "THINKING_LEVEL_DEEP_THINK" || id === 3) return "deep_think";
  return String(id);
}

function resolveToolAlias(featureModeId: number, featureName?: string): string {
  if (featureName && PRIMARY_TOOL_BY_ENUM_NAME[featureName]) {
    return PRIMARY_TOOL_BY_ENUM_NAME[featureName];
  }
  if (PRIMARY_TOOL_BY_FEATURE_ID[featureModeId]) {
    return PRIMARY_TOOL_BY_FEATURE_ID[featureModeId];
  }
  if (featureName) {
    return featureName.replace(/^FEATURE_MODE_/, "").toLowerCase();
  }
  return `feature_${featureModeId}`;
}

function resolveModeName(
  modeId: string | undefined,
  cachedModes?: GeminiMode[] | null,
): string | undefined {
  if (!modeId) return undefined;
  const cached = cachedModes?.find(
    (m) => m.id === modeId || m.modeVariantId === modeId,
  );
  if (cached) return cached.name;
  return KNOWN_MODE_NAMES[modeId] ?? modeId;
}

export function formatMcpStatus(status: AssistantStatus): Record<string, unknown> {
  return {
    authenticated: status.authenticated,
    accountIndex: status.accountIndex,
    ...(status.locale ? { locale: status.locale } : {}),
    ...(status.buildLabel ? { buildLabel: status.buildLabel } : {}),
    cookies: {
      total: status.cookies.totalCookies,
      ready: status.cookies.hasPsid && status.cookies.hasSapisid,
      ...(status.cookies.missingRecommended.length > 0
        ? { missing: status.cookies.missingRecommended }
        : {}),
    },
    ...(status.schema
      ? {
          schema: {
            source: status.schema.source,
            syncedAt: status.schema.syncedAt,
            rpcCount: Object.keys(status.schema.rpcids).length,
          },
        }
      : {}),
    ...(status.rotation
      ? {
          rotation: {
            status: status.rotation.status,
            rotated: status.rotation.rotated,
          },
        }
      : {}),
    ...(status.error ? { error: status.error } : {}),
  };
}

export function formatMcpMode(mode: GeminiMode): Record<string, unknown> {
  return {
    id: mode.id,
    name: mode.name,
    ...(mode.description && mode.description !== mode.name
      ? { description: mode.description }
      : {}),
    aliases: mode.aliases,
    ...(mode.unlocked !== undefined ? { unlocked: mode.unlocked } : {}),
    ...(mode.unlocked === false && mode.lockReason
      ? { lockReason: mode.lockReason }
      : {}),
    ...(mode.thinkingLevels && mode.thinkingLevels.length > 0
      ? {
          thinkingLevels: mode.thinkingLevels.map((t) => ({
            id: t.id,
            alias: thinkingAliasFromCode(t.code, t.id),
            title: t.title,
            ...(t.description ? { description: t.description } : {}),
            ...(t.isDefault ? { isDefault: true } : {}),
          })),
        }
      : {}),
  };
}

export function formatMcpModes(modes: GeminiMode[]): Record<string, unknown> {
  return {
    modes: modes.map(formatMcpMode),
  };
}

export function formatMcpCapabilities(
  caps: AccountCapabilitiesReport,
): Record<string, unknown> {
  const budgetByFeatureId = new Map<
    number,
    { allowed: boolean; remaining: number }
  >();
  for (const b of caps.gxuBudgets ?? []) {
    budgetByFeatureId.set(b.featureId, {
      allowed: b.allowed,
      remaining: b.remaining,
    });
  }

  interface GroupedTool {
    tool: string;
    featureModeId: number;
    allowed?: boolean;
    remaining?: number;
    parameters: { title: string; options: string[] }[];
  }

  const grouped = new Map<string, GroupedTool>();

  for (const t of caps.tools) {
    const toolName = resolveToolAlias(t.featureModeId, t.featureName);
    let entry = grouped.get(toolName);
    if (!entry) {
      const budget = budgetByFeatureId.get(t.featureModeId);
      entry = {
        tool: toolName,
        featureModeId: t.featureModeId,
        ...(budget
          ? { allowed: budget.allowed, remaining: budget.remaining }
          : {}),
        parameters: [],
      };
      grouped.set(toolName, entry);
    }
    if (t.options.length > 0) {
      entry.parameters.push({
        title: t.title,
        options: t.options.map((o) =>
          o.enabledByDefault ? `${o.title} (default)` : o.title,
        ),
      });
    }
  }

  for (const rule of CAPABILITY_TOOL_RULES) {
    if (
      !caps.accountCapabilities.includes(rule.capabilityId) ||
      (rule.requiredCapabilityId !== undefined &&
        !caps.accountCapabilities.includes(rule.requiredCapabilityId))
    ) {
      continue;
    }
    if (grouped.has(rule.tool)) continue;
    const budget = budgetByFeatureId.get(rule.featureModeId);
    grouped.set(rule.tool, {
      tool: rule.tool,
      featureModeId: rule.featureModeId,
      allowed: budget ? budget.allowed : true,
      ...(budget ? { remaining: budget.remaining } : {}),
      parameters: [],
    });
  }

  const dynamicToolByFeatureId: Record<number, string> = {
    ...PRIMARY_TOOL_BY_FEATURE_ID,
  };
  for (const [enumName, fid] of Object.entries(caps.enums.featureModes)) {
    if (PRIMARY_TOOL_BY_ENUM_NAME[enumName]) {
      dynamicToolByFeatureId[fid] = PRIMARY_TOOL_BY_ENUM_NAME[enumName];
    }
  }

  for (const [fidStr, toolName] of Object.entries(dynamicToolByFeatureId)) {
    const fid = Number(fidStr);
    const budget = budgetByFeatureId.get(fid);
    if (!budget || grouped.has(toolName)) continue;
    grouped.set(toolName, {
      tool: toolName,
      featureModeId: fid,
      allowed: budget.allowed,
      remaining: budget.remaining,
      parameters: [],
    });
  }

  const tools = [...grouped.values()].map((g) => ({
    tool: g.tool,
    ...(g.allowed !== undefined ? { allowed: g.allowed } : {}),
    ...(g.remaining !== undefined ? { remaining: g.remaining } : {}),
    ...(g.parameters.length > 0 ? { parameters: g.parameters } : {}),
  }));

  return {
    authenticated: caps.authenticated,
    accountIndex: caps.accountIndex,
    locale: caps.locale,
    modes: caps.modes.map(formatMcpMode),
    tools,
  };
}

export function formatMcpSessionsList(
  res: { sessions: MergedSessionItem[]; nextCursor: string | null },
  cachedModes?: GeminiMode[] | null,
): Record<string, unknown> {
  return {
    sessions: res.sessions.map((s) => {
      const lastMode = resolveModeName(s.lastModeId, cachedModes);
      return {
        conversationId: s.conversationId,
        title: s.title,
        ...(s.alias ? { alias: s.alias } : {}),
        ...(s.updatedAt ? { updatedAt: s.updatedAt } : {}),
        ...(lastMode ? { lastMode } : {}),
        ...(s.turnCount !== undefined ? { turnCount: s.turnCount } : {}),
      };
    }),
    ...(res.nextCursor ? { nextCursor: res.nextCursor } : {}),
  };
}

function formatMcpImageItem(img: GeneratedImage): Record<string, unknown> {
  return {
    url: img.url,
    ...(img.localPath ? { localPath: img.localPath } : {}),
    ...(img.filename ? { filename: img.filename } : {}),
    ...(img.mimeType ? { mimeType: img.mimeType } : {}),
    ...(img.width !== undefined ? { width: img.width } : {}),
    ...(img.height !== undefined ? { height: img.height } : {}),
    ...(img.byteSize !== undefined ? { byteSize: img.byteSize } : {}),
    ...(img.upscaled2x !== undefined ? { upscaled2x: img.upscaled2x } : {}),
    ...(img.watermarkRemoved !== undefined
      ? { watermarkRemoved: img.watermarkRemoved }
      : {}),
    ...(img.watermarkError ? { watermarkError: img.watermarkError } : {}),
  };
}

function formatMcpMediaItem(m: GeneratedMedia): Record<string, unknown> {
  return {
    kind: m.kind,
    url: m.downloadUrl ?? m.url,
    ...(m.localPath ? { localPath: m.localPath } : {}),
    ...(m.filename ? { filename: m.filename } : {}),
    ...(m.mimeType ? { mimeType: m.mimeType } : {}),
    ...(m.width !== undefined ? { width: m.width } : {}),
    ...(m.height !== undefined ? { height: m.height } : {}),
    ...(m.durationSec !== undefined ? { durationSec: m.durationSec } : {}),
    ...(m.byteSize !== undefined ? { byteSize: m.byteSize } : {}),
    ...(m.title ? { title: m.title } : {}),
    ...(m.subtitle ? { subtitle: m.subtitle } : {}),
    ...(m.genre ? { genre: m.genre } : {}),
    ...(m.moods && m.moods.length > 0 ? { moods: m.moods } : {}),
  };
}

export function formatMcpSessionHistory(
  res: {
    conversationId: string;
    alias?: string;
    turns: ConversationTurn[];
    nextCursor: string | null;
  },
  cachedModes?: GeminiMode[] | null,
): Record<string, unknown> {
  return {
    conversationId: res.conversationId,
    ...(res.alias ? { alias: res.alias } : {}),
    turns: res.turns.map((t) => {
      const mode = resolveModeName(t.modeId, cachedModes);
      return {
        prompt: t.prompt,
        answer: t.responseText,
        ...(mode ? { mode } : {}),
        ...(t.pendingTask ? { pendingTask: t.pendingTask } : {}),
        ...(t.artifacts && t.artifacts.length > 0
          ? { artifacts: t.artifacts }
          : {}),
        ...(t.images && t.images.length > 0
          ? { images: t.images.map(formatMcpImageItem) }
          : {}),
        ...(t.media && t.media.length > 0
          ? { media: t.media.map(formatMcpMediaItem) }
          : {}),
      };
    }),
    ...(res.nextCursor ? { nextCursor: res.nextCursor } : {}),
  };
}

const MAX_SEARCH_SNIPPET_CHARS = 300;

function truncateSearchSnippet(snippet: string): string {
  if (snippet.length <= MAX_SEARCH_SNIPPET_CHARS) return snippet;
  return `${snippet.slice(0, MAX_SEARCH_SNIPPET_CHARS - 3).trimEnd()}...`;
}

export function formatMcpSearchSessions(
  conversations: RemoteConversation[],
): Record<string, unknown> {
  return {
    sessions: conversations.map((c) => ({
      conversationId: c.conversationId,
      title: c.title,
      ...(c.updatedAt ? { updatedAt: c.updatedAt } : {}),
      ...(c.snippet ? { snippet: truncateSearchSnippet(c.snippet) } : {}),
    })),
  };
}

export function formatMcpAskResponse(res: AskResponse): Record<string, unknown> {
  return {
    conversationId: res.conversationId,
    ...(res.alias ? { alias: res.alias } : {}),
    mode: res.mode.name ?? res.mode.id,
    ...(res.thinkingLevel !== undefined
      ? {
          thinkingLevel: thinkingAliasFromCode("", res.thinkingLevel),
        }
      : {}),
    ...(res.tool ? { tool: res.tool.name } : {}),
    ...(res.attachments && res.attachments.length > 0
      ? { attachments: res.attachments }
      : {}),
    turnCount: res.turnCount,
    ...(res.status === "pending" ? { status: res.status } : {}),
    ...(res.pendingTask ? { pendingTask: res.pendingTask } : {}),
    answer: res.answer,
    ...(res.thoughts ? { thoughts: res.thoughts } : {}),
    ...(res.artifacts.length > 0 ? { artifacts: res.artifacts } : {}),
    ...(res.images && res.images.length > 0
      ? { images: res.images.map(formatMcpImageItem) }
      : {}),
    ...(res.media && res.media.length > 0
      ? { media: res.media.map(formatMcpMediaItem) }
      : {}),
  };
}

export function formatMcpSyncSchema(
  schema: GeminiSchema,
): Record<string, unknown> {
  return {
    synced: true,
    buildLabel: schema.buildLabel,
    source: schema.source,
    syncedAt: schema.syncedAt,
    rpcCount: Object.keys(schema.rpcids).length,
  };
}

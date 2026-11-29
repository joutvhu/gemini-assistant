import { BrowserHttpClient } from "../transport/http-client.js";
import {
  extractArtifactsFromCandidate,
  extractImagesFromCand12,
  extractMediaFromCand12,
  extractPendingTaskFromStatusContainer,
  stripMediaAndImagePlaceholders,
} from "./media-parse.js";
import type {
  GeneratedArtifact,
  GeneratedImage,
  GeneratedMedia,
  PendingGenerationTask,
} from "./process-session.js";
import {
  BASELINE_ENUMS,
  BASELINE_PROTOCOL,
  GeminiEnums,
  SchemaRegistry,
  UserStatusFieldMap,
} from "./schema-sync.js";
import { AuthRequiredError, WizBootstrapData } from "./wiz-bootstrap.js";

export class ProtocolDriftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolDriftError";
  }
}

export class GeminiRpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "GeminiRpcError";
  }
}

export function extractBardErrorCode(errArr: unknown): number | undefined {
  if (!Array.isArray(errArr)) return undefined;
  const details = errArr[2];
  if (Array.isArray(details)) {
    for (const item of details) {
      if (
        Array.isArray(item) &&
        typeof item[0] === "string" &&
        item[0].includes("BardErrorInfo") &&
        Array.isArray(item[1]) &&
        typeof item[1][0] === "number"
      ) {
        return item[1][0];
      }
    }
  }
  if (typeof errArr[0] === "number") return errArr[0];
  if (typeof errArr[0] === "string" && /^\d+$/.test(errArr[0])) {
    return Number(errArr[0]);
  }
  return undefined;
}

export function formatGeminiRpcErrorMessage(
  code: number,
  operation = "Gemini RPC",
): string {
  switch (code) {
    case 1037:
      return `${operation} rate limit or quota exceeded (RPC error 1037). Wait a moment before retrying.`;
    case 9:
      return `${operation} rejected: account lacks access to the requested Gemini feature or mode (RPC error 9).`;
    case 13:
      return `${operation} failed with a transient backend generation error (RPC error 13). Retry or rephrase prompt.`;
    case 1052:
      return `${operation} failed: model or routing configuration may have rotated (RPC error 1052). Try syncing schema (\`gemini-assistant sync-schema\`).`;
    case 1003:
      return `${operation} rejected: invalid or expired token/placeholder (RPC error 1003).`;
    case 1176:
      return `${operation}: conversation not found or inaccessible (RPC error 1176).`;
    default:
      return `${operation} failed with RPC error ${code}`;
  }
}

export interface ThinkingLevelOption {
  id: number;
  code: string;
  title: string;
  description?: string;
  isDefault?: boolean;
}

export interface AccountToolOption {
  id: number;
  title: string;
  enabledByDefault?: boolean;
}

export interface AccountToolGroup {
  featureModeId: number;
  featureName?: string;
  kind?: number;
  title: string;
  description?: string;
  options: AccountToolOption[];
}

export interface GxuBudgetEntry {
  featureId: number;
  allowed: boolean;
  remaining: number;
  used: number;
}

export interface GeminiMode {
  id: string;
  modeVariantId?: string;
  name: string;
  subtitle?: string;
  description?: string;
  aliases: string[];
  modeCategory?: number;
  modeCategoryName?: string;
  unlocked?: boolean;
  lockReason?: string;
  thinkingLevels?: ThinkingLevelOption[];
  capabilities?: number[];
}

export interface AccountCapabilitiesData {
  modes: GeminiMode[];
  policyName?: string;
  policyParsed: boolean;
  accountCapabilities: number[];
  tools: AccountToolGroup[];
}

export interface RemoteConversation {
  conversationId: string;
  title: string;
  updatedAt?: string;
  snippet?: string;
}

export interface ConversationTurn {
  conversationId: string;
  responseId: string;
  choiceId?: string;
  prompt: string;
  responseText: string;
  modeId?: string;
  artifacts?: GeneratedArtifact[];
  images?: GeneratedImage[];
  media?: GeneratedMedia[];
  pendingTask?: PendingGenerationTask;
}

export interface BatchExecuteResult<T = unknown> {
  rpcid: string;
  data: T;
  errorCode?: number;
}

function inferAliases(
  id: string,
  name: string,
  modeCategoryName?: string,
): string[] {
  const aliases = new Set<string>();

  const normalizedName = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase();

  // Prioritize explicit "auto" name matches before MODE_CATEGORY_FLASH_LITE so
  // Auto/Tự động keeps "auto" as its primary alias.
  if (/\bauto\b|\btu dong\b/.test(normalizedName)) {
    aliases.add("auto");
    aliases.add("default");
  }

  // 1. Primary: derive semantic aliases from server-provided modeCategory enum
  switch (modeCategoryName) {
    case "MODE_CATEGORY_AUTO":
      aliases.add("auto");
      aliases.add("default");
      break;
    case "MODE_CATEGORY_FAST":
      aliases.add("fast");
      aliases.add("flash");
      break;
    case "MODE_CATEGORY_FAST_DYNAMIC_THINKING":
      aliases.add("fast");
      break;
    case "MODE_CATEGORY_FLASH_LITE":
      aliases.add("flash-lite");
      break;
    case "MODE_CATEGORY_FLASH_PLUS":
      aliases.add("flash");
      aliases.add("fast");
      break;
    case "MODE_CATEGORY_THINKING":
      aliases.add("thinking");
      aliases.add("think");
      break;
    case "MODE_CATEGORY_PRO":
      aliases.add("pro");
      break;
    case "MODE_CATEGORY_ULTRA":
      aliases.add("ultra");
      break;
  }

  // 2. Match whole words on `name` ONLY (never `description`, so words like
  // "problem" or "automatically" in descriptions never cause false matches).
  if (/\b(fast|flash|hydrogen)\b|\bnhanh\b/.test(normalizedName)) {
    aliases.add("fast");
    aliases.add("flash");
  }
  if (/\b(thinking|think|neon)\b|\btu duy\b/.test(normalizedName)) {
    aliases.add("thinking");
    aliases.add("think");
  }
  if (/\bpro\b/.test(normalizedName)) {
    aliases.add("pro");
  }
  if (/\b(ultra|carbon)\b/.test(normalizedName)) {
    aliases.add("ultra");
  }

  const slug = normalizedName
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (slug) aliases.add(slug);
  if (aliases.size === 0) aliases.add(id);
  return [...aliases];
}

export function parseBatchExecuteResponse(
  rawText: string,
  targetRpcid: string,
): BatchExecuteResult {
  const cleaned = rawText.replace(/^\)\]\}'\s*/, "");
  const lines = cleaned.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("[")) continue;
    let outer: unknown;
    try {
      outer = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!Array.isArray(outer)) continue;

    for (const entry of outer) {
      if (!Array.isArray(entry)) continue;
      if (entry[0] === "wrb.fr" && entry[1] === targetRpcid) {
        const payloadStr = entry[2];
        const errArr = entry[5];
        if (typeof payloadStr === "string") {
          return {
            rpcid: targetRpcid,
            data: JSON.parse(payloadStr),
          };
        }
        return {
          rpcid: targetRpcid,
          data: null,
          errorCode: extractBardErrorCode(errArr),
        };
      }
    }
  }

  throw new ProtocolDriftError(
    `No wrb.fr frame found for rpcid "${targetRpcid}"`,
  );
}

export async function callBatchExecute<T = unknown>(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  rpcid: string,
  payload: unknown,
  sourcePath = "/app",
): Promise<BatchExecuteResult<T>> {
  const prefix = wiz.accountIndex > 0 ? `/u/${wiz.accountIndex}` : "";
  const url = new URL(`https://gemini.google.com${prefix}/_/BardChatUi/data/batchexecute`);
  url.searchParams.set("rpcids", rpcid);
  url.searchParams.set("source-path", sourcePath);
  url.searchParams.set("bl", wiz.buildLabel);
  if (wiz.fSid) url.searchParams.set("f.sid", wiz.fSid);
  url.searchParams.set("hl", wiz.locale || "en");
  url.searchParams.set("_reqid", String(Math.floor(100_000 + Math.random() * 899_999)));
  url.searchParams.set("rt", "c");

  const fReq = JSON.stringify([[[rpcid, JSON.stringify(payload), null, "generic"]]]);
  const form = new URLSearchParams();
  form.set("f.req", fReq);
  form.set("at", wiz.at);

  const res = await http.request(url.toString(), {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
      "x-same-domain": "1",
      origin: "https://gemini.google.com",
      referer: `https://gemini.google.com${sourcePath}`,
    },
    body: form.toString(),
    timeoutMs: 30_000,
  });

  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel().catch(() => {});
    res.dispose();
    throw new AuthRequiredError(
      `BatchExecute "${rpcid}" rejected with HTTP ${res.status}. Re-authenticate with \`gemini-assistant auth login\`.`,
    );
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    res.dispose();
    throw new Error(`BatchExecute "${rpcid}" failed with HTTP ${res.status}`);
  }

  const text = await res.text();
  return parseBatchExecuteResponse(text, rpcid) as BatchExecuteResult<T>;
}

function invertEnum(map: Record<string, number>): Map<number, string> {
  const inv = new Map<number, string>();
  for (const [k, v] of Object.entries(map)) {
    if (!inv.has(v)) inv.set(v, k);
  }
  return inv;
}

function parseThinkingLevelEntries(
  rawLevels: unknown,
  defaultLvl: unknown,
  thinkingNames: Map<number, string>,
): ThinkingLevelOption[] {
  if (!Array.isArray(rawLevels)) return [];
  const defNum = typeof defaultLvl === "number" ? defaultLvl : undefined;
  const out: ThinkingLevelOption[] = [];
  for (const l of rawLevels) {
    if (!Array.isArray(l) || typeof l[0] !== "number") continue;
    const id = l[0];
    const title = typeof l[1] === "string" ? l[1] : String(id);
    const description = typeof l[2] === "string" ? l[2] : undefined;
    out.push({
      id,
      code: thinkingNames.get(id) ?? `THINKING_LEVEL_${id}`,
      title,
      description,
      ...(defNum === id ? { isDefault: true } : {}),
    });
  }
  return out;
}

export function parseUserStatusResponse(
  data: unknown,
  enums?: GeminiEnums,
  userStatusFields?: Partial<UserStatusFieldMap>,
): AccountCapabilitiesData {
  const fields = { ...BASELINE_PROTOCOL.userStatus, ...userStatusFields };
  const arr = Array.isArray(data) ? data : [];
  const rawList = Array.isArray(arr[fields.modesList - 1])
    ? (arr[fields.modesList - 1] as unknown[])
    : [];
  const rawCapsArr = arr[fields.accountCapabilities - 1];
  const accountCapabilities = Array.isArray(rawCapsArr)
    ? rawCapsArr.filter((x): x is number => typeof x === "number")
    : [];

  const thinkingNames = invertEnum(
    enums?.thinkingLevels ?? BASELINE_ENUMS.thinkingLevels,
  );
  const featureNames = invertEnum(
    enums?.featureModes ?? BASELINE_ENUMS.featureModes,
  );
  const modeCategoryNames = invertEnum(
    enums?.modeCategories ?? BASELINE_ENUMS.modeCategories,
  );

  // Parse policy root (data[24], 1-based field 25) matching Gemini Web's `_.Aqd` / `_.xqd`.
  // Inside entry[0] (`_.sqd`):
  //   hdr[0] = id (field 1)
  //   hdr[1] = modeCategory (field 2)
  //   hdr[3] = modeVariantId (field 4)
  //   hdr[4] = short title / e4 (field 5)
  //   hdr[12] = full title (field 13)
  //   hdr[13] = capabilities (field 14)
  //   hdr[14] = lockTuple [1, reason] (field 15)
  interface PolicyInfo {
    id?: string;
    modeVariantId?: string;
    modeCat?: number;
    unlocked: boolean;
    lockReason?: string;
    thinkingLevels: ThinkingLevelOption[];
    capabilities?: number[];
  }
  const policyById = new Map<string, PolicyInfo>();
  const policyByCat = new Map<number, PolicyInfo>();
  const policyByName = new Map<string, PolicyInfo>();
  let policyName: string | undefined;
  let policyParsed = false;

  const rawPolicy = arr[fields.policyRoot - 1];
  if (Array.isArray(rawPolicy) && Array.isArray(rawPolicy[1])) {
    if (typeof rawPolicy[0] === "string" && rawPolicy[0]) {
      policyName = rawPolicy[0];
    }
    const entries = rawPolicy[1];
    for (const entry of entries) {
      if (!Array.isArray(entry) || !Array.isArray(entry[0])) continue;
      const hdr = entry[0];
      const policyId = typeof hdr[0] === "string" && hdr[0] ? hdr[0] : undefined;
      const modeCat = typeof hdr[1] === "number" ? hdr[1] : undefined;
      const modeVariantId =
        typeof hdr[3] === "string" && hdr[3] ? hdr[3] : undefined;
      const shortTitle =
        typeof hdr[4] === "string" && hdr[4] ? hdr[4] : undefined;
      const fullTitle =
        typeof hdr[12] === "string" && hdr[12] ? hdr[12] : undefined;
      if (
        !policyId &&
        !modeVariantId &&
        modeCat === undefined &&
        !shortTitle &&
        !fullTitle
      ) {
        continue;
      }
      policyParsed = true;

      const lockTuple = Array.isArray(hdr[14]) ? hdr[14] : null;
      const isLocked = Boolean(lockTuple && lockTuple[0] === 1);
      const lockReason =
        isLocked && typeof lockTuple?.[1] === "string" ? lockTuple[1] : undefined;
      const levels = parseThinkingLevelEntries(
        entry[1],
        entry[2],
        thinkingNames,
      );
      const caps = Array.isArray(hdr[13])
        ? hdr[13].filter((x): x is number => typeof x === "number")
        : undefined;

      const mergeEntry = (existing: PolicyInfo | undefined): PolicyInfo => {
        if (!existing) {
          return {
            id: policyId,
            modeVariantId,
            modeCat,
            unlocked: !isLocked,
            lockReason,
            thinkingLevels: levels,
            capabilities: caps,
          };
        }
        const bestLevels =
          levels.length > existing.thinkingLevels.length
            ? levels
            : existing.thinkingLevels;
        return {
          id: existing.id ?? policyId,
          modeVariantId: existing.modeVariantId ?? modeVariantId,
          modeCat: existing.modeCat ?? modeCat,
          unlocked: existing.unlocked || !isLocked,
          lockReason: existing.unlocked
            ? undefined
            : (existing.lockReason ?? lockReason),
          thinkingLevels: bestLevels,
          capabilities: existing.capabilities ?? caps,
        };
      };

      if (policyId) {
        policyById.set(policyId, mergeEntry(policyById.get(policyId)));
      }
      if (modeVariantId) {
        policyById.set(modeVariantId, mergeEntry(policyById.get(modeVariantId)));
      }
      if (modeCat !== undefined) {
        policyByCat.set(modeCat, mergeEntry(policyByCat.get(modeCat)));
      }
      if (shortTitle) {
        const key = shortTitle.toLowerCase();
        policyByName.set(key, mergeEntry(policyByName.get(key)));
      }
      if (fullTitle) {
        const key = fullTitle.toLowerCase();
        policyByName.set(key, mergeEntry(policyByName.get(key)));
      }
    }
  }

  const modes: GeminiMode[] = [];
  for (const item of rawList) {
    if (!Array.isArray(item) || typeof item[0] !== "string") continue;
    const rawId = item[0];
    const name = typeof item[1] === "string" ? item[1] : rawId;
    const subtitle = typeof item[2] === "string" ? item[2] : undefined;
    const description =
      typeof item[11] === "string"
        ? item[11]
        : typeof item[12] === "string"
          ? item[12]
          : subtitle;
    const modeCategory = typeof item[17] === "number" ? item[17] : undefined;
    const modeCategoryName =
      modeCategory !== undefined
        ? modeCategoryNames.get(modeCategory)
        : undefined;
    const rawCaps = Array.isArray(item[3])
      ? item[3].filter((x): x is number => typeof x === "number")
      : undefined;

    const pol =
      policyById.get(rawId) ??
      (modeCategory !== undefined ? policyByCat.get(modeCategory) : undefined) ??
      policyByName.get(name.toLowerCase());

    const effectiveId = pol?.modeVariantId ?? rawId;

    let unlocked: boolean | undefined;
    let lockReason: string | undefined;
    if (policyParsed) {
      if (pol) {
        unlocked = pol.unlocked;
        lockReason = pol.lockReason;
      } else {
        unlocked = false;
        lockReason = "not_in_account_policy";
      }
    }

    modes.push({
      id: effectiveId,
      ...(pol?.modeVariantId ? { modeVariantId: pol.modeVariantId } : {}),
      name,
      subtitle,
      description,
      aliases: inferAliases(effectiveId, name, modeCategoryName),
      modeCategory,
      modeCategoryName,
      unlocked,
      lockReason,
      thinkingLevels: pol?.thinkingLevels,
      capabilities: pol?.capabilities ?? rawCaps,
    });
  }

  // Parse tools root (data[19], 1-based field 20)
  const tools: AccountToolGroup[] = [];
  const rawTools = arr[fields.tools - 1];
  if (Array.isArray(rawTools)) {
    for (const g of rawTools) {
      if (!Array.isArray(g) || typeof g[0] !== "number") continue;
      const featureModeId = g[0];
      const kind = typeof g[1] === "number" ? g[1] : undefined;
      const title =
        typeof g[3] === "string"
          ? g[3]
          : typeof g[4] === "string"
            ? g[4]
            : `Tool ${featureModeId}`;
      const description = typeof g[6] === "string" ? g[6] : undefined;
      const rawOpts = Array.isArray(g[7]) ? g[7] : [];
      const options: AccountToolOption[] = [];
      for (const opt of rawOpts) {
        if (!Array.isArray(opt) || typeof opt[0] !== "number") continue;
        options.push({
          id: opt[0],
          title: typeof opt[3] === "string" ? opt[3] : String(opt[0]),
          ...(opt[2] === true ? { enabledByDefault: true } : {}),
        });
      }
      tools.push({
        featureModeId,
        featureName: featureNames.get(featureModeId),
        kind,
        title,
        description,
        options,
      });
    }
  }

  return {
    modes,
    policyName,
    policyParsed,
    accountCapabilities,
    tools,
  };
}

export async function fetchUserStatusCapabilities(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
): Promise<AccountCapabilitiesData> {
  const rpcid = schema.getRpcId("GetUserStatus");
  const res = await callBatchExecute<unknown[]>(http, wiz, rpcid, [1]);
  if (res.errorCode !== undefined) {
    throw new ProtocolDriftError(
      `GetUserStatus (${rpcid}) failed with RPC error ${res.errorCode}`,
    );
  }
  const parsed = parseUserStatusResponse(
    res.data,
    schema.getEnums(),
    schema.getProtocol().userStatus,
  );
  if (parsed.modes.length === 0) {
    throw new ProtocolDriftError(
      `GetUserStatus (${rpcid}) returned 0 modes — response structure may have changed.`,
    );
  }
  return parsed;
}

export async function fetchAvailableModes(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
): Promise<GeminiMode[]> {
  const status = await fetchUserStatusCapabilities(http, wiz, schema);
  return status.modes;
}

export async function fetchGxuBudget(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
): Promise<GxuBudgetEntry[] | null> {
  try {
    const rpcid = schema.getRpcId("CheckGxuBudget");
    const res = await callBatchExecute<unknown[]>(http, wiz, rpcid, []);
    if (res.errorCode !== undefined) return null;
    const arr = Array.isArray(res.data) ? res.data : null;
    const rows = arr && Array.isArray(arr[1]) ? arr[1] : null;
    if (!rows) return null;
    const out: GxuBudgetEntry[] = [];
    for (const row of rows) {
      if (!Array.isArray(row) || typeof row[0] !== "number") continue;
      out.push({
        featureId: row[0],
        allowed: Boolean(row[1]),
        remaining: typeof row[2] === "number" ? row[2] : 0,
        used: typeof row[3] === "number" ? row[3] : 0,
      });
    }
    return out;
  } catch {
    return null;
  }
}

export async function fetchModeFeatureQuota(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
): Promise<unknown[] | null> {
  try {
    const rpcid = schema.getRpcId("CheckModeFeatureQuota");
    const res = await callBatchExecute<unknown[]>(http, wiz, rpcid, []);
    if (res.errorCode !== undefined) return null;
    return Array.isArray(res.data) ? res.data : null;
  } catch {
    return null;
  }
}

function parseTimestampTuple(tuple: unknown): string | undefined {
  if (!Array.isArray(tuple) || typeof tuple[0] !== "number") return undefined;
  const sec = tuple[0];
  if (!Number.isFinite(sec) || sec <= 0) return undefined;
  return new Date(sec * 1000).toISOString();
}

export async function listRemoteConversations(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  options: { limit?: number; cursor?: string | null } = {},
): Promise<{ conversations: RemoteConversation[]; nextCursor: string | null }> {
  const rpcid = schema.getRpcId("ListConversations");
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const payload = [
    limit,
    options.cursor ?? null,
    [null, null, 1, null, null, null, null, null, null, 1],
  ];
  const res = await callBatchExecute<unknown[]>(http, wiz, rpcid, payload);
  if (res.errorCode !== undefined) {
    throw new ProtocolDriftError(
      `ListConversations (${rpcid}) failed with RPC error ${res.errorCode}`,
    );
  }
  const data = Array.isArray(res.data) ? res.data : [];
  const nextCursor = typeof data[1] === "string" ? data[1] : null;
  const items = Array.isArray(data[2]) ? data[2] : [];

  const conversations: RemoteConversation[] = [];
  for (const item of items) {
    if (!Array.isArray(item) || typeof item[0] !== "string") continue;
    const conversationId = item[0];
    const title =
      typeof item[1] === "string" && item[1].trim() ? item[1].trim() : "(Untitled)";
    const updatedAt = parseTimestampTuple(item[5]);
    conversations.push({ conversationId, title, updatedAt });
  }

  return { conversations, nextCursor };
}

export function parseListConversationTurnsResponse(
  rawData: unknown,
  conversationId: string,
): { turns: ConversationTurn[]; nextCursor: string | null; rawTurnCount: number } {
  const data = Array.isArray(rawData) ? rawData : [];
  const rawTurns = Array.isArray(data[0]) ? data[0] : [];
  const nextCursor = typeof data[1] === "string" ? data[1] : null;

  const turns: ConversationTurn[] = [];
  for (const raw of rawTurns) {
    if (!Array.isArray(raw)) continue;
    const ids = Array.isArray(raw[0]) ? raw[0] : [];
    const cid = typeof ids[0] === "string" ? ids[0] : conversationId;
    const rid = typeof ids[1] === "string" ? ids[1] : "";

    const promptBlock = Array.isArray(raw[2]) ? raw[2] : [];
    const promptArr = Array.isArray(promptBlock[0]) ? promptBlock[0] : [];
    const prompt = typeof promptArr[0] === "string" ? promptArr[0] : "";
    const modeId = typeof promptBlock[4] === "string" ? promptBlock[4] : undefined;

    const respBlock = Array.isArray(raw[3]) ? raw[3] : [];
    const choices = Array.isArray(respBlock[0]) ? respBlock[0] : [];
    const selectedChoice =
      choices.find(
        (c): c is unknown[] =>
          Array.isArray(c) &&
          ((Array.isArray(c[1]) &&
            typeof c[1][0] === "string" &&
            c[1][0].length > 0) ||
            (Array.isArray(c[30]) && c[30].length > 0)),
      ) ?? (Array.isArray(choices[0]) ? choices[0] : []);
    const choiceId =
      typeof selectedChoice[0] === "string" ? selectedChoice[0] : undefined;
    const textParts = Array.isArray(selectedChoice[1]) ? selectedChoice[1] : [];
    const rawResponseText =
      typeof textParts[0] === "string" ? textParts[0] : "";

    const artifacts = extractArtifactsFromCandidate(selectedChoice);
    const images = extractImagesFromCand12(selectedChoice[12]);
    const media = extractMediaFromCand12(selectedChoice[12]);
    const responseText = stripMediaAndImagePlaceholders(
      rawResponseText,
      images,
      media,
      artifacts,
    );

    let pendingTask: PendingGenerationTask | undefined;
    if (
      !responseText &&
      artifacts.length === 0 &&
      images.length === 0 &&
      media.length === 0
    ) {
      const task = extractPendingTaskFromStatusContainer(respBlock[4]);
      if (task) pendingTask = task;
    }

    turns.push({
      conversationId: cid,
      responseId: rid,
      choiceId,
      prompt,
      responseText,
      modeId,
      ...(artifacts.length > 0 ? { artifacts } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(media.length > 0 ? { media } : {}),
      ...(pendingTask ? { pendingTask } : {}),
    });
  }

  // Server returns newest-first; reverse so callers receive chronological order.
  turns.reverse();
  return { turns, nextCursor, rawTurnCount: rawTurns.length };
}

export async function listConversationTurns(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  conversationId: string,
  options: { limit?: number; cursor?: string | null } = {},
): Promise<{ turns: ConversationTurn[]; nextCursor: string | null }> {
  const rpcid = schema.getRpcId("ListConversationTurns");
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
  const payload = [
    conversationId,
    limit,
    options.cursor ?? null,
    1,
    [1],
    [4, 12],
    null,
    1,
  ];
  const res = await callBatchExecute<unknown[]>(
    http,
    wiz,
    rpcid,
    payload,
    `/app/${conversationId.replace(/^c_/, "")}`,
  );
  if (res.errorCode !== undefined) {
    if (res.errorCode === 1176) {
      throw new GeminiRpcError(
        1176,
        formatGeminiRpcErrorMessage(
          1176,
          `ListConversationTurns (${conversationId})`,
        ),
      );
    }
    throw new ProtocolDriftError(
      `ListConversationTurns (${rpcid}) failed with RPC error ${res.errorCode}`,
    );
  }

  const parsed = parseListConversationTurnsResponse(res.data, conversationId);

  if (
    parsed.rawTurnCount > 0 &&
    parsed.turns.every(
      (t) =>
        !t.prompt &&
        !t.responseText &&
        !t.artifacts?.length &&
        !t.images?.length &&
        !t.media?.length &&
        !t.pendingTask,
    )
  ) {
    throw new ProtocolDriftError(
      `ListConversationTurns (${rpcid}) returned ${parsed.rawTurnCount} turns but none parsed text/prompt — format may have changed.`,
    );
  }

  return { turns: parsed.turns, nextCursor: parsed.nextCursor };
}

export function parseSearchConversationsResponse(
  data: unknown,
): RemoteConversation[] {
  const arr = Array.isArray(data) ? data : [];
  const list = Array.isArray(arr[0]) ? arr[0] : [];
  const out: RemoteConversation[] = [];

  for (const item of list) {
    if (!Array.isArray(item)) continue;
    // SearchConversations returns nested hit tuples: [conversationTuple, titleMatches, snippets, ...]
    const conv = Array.isArray(item[0]) ? item[0] : item;
    if (typeof conv[0] !== "string") continue;

    const conversationId = conv[0];
    const title =
      typeof conv[1] === "string" && conv[1].trim()
        ? conv[1].trim()
        : "(Untitled)";

    let updatedAt = parseTimestampTuple(conv[5]);
    let snippet: string | undefined;
    const snippets = Array.isArray(item[2]) ? item[2] : [];
    for (const s of snippets) {
      if (!Array.isArray(s)) continue;
      if (!snippet && typeof s[1] === "string" && s[1].trim()) {
        snippet = s[1].trim();
      }
      if (!updatedAt) {
        updatedAt = parseTimestampTuple(s[2]);
      }
    }

    out.push({
      conversationId,
      title,
      ...(updatedAt ? { updatedAt } : {}),
      ...(snippet ? { snippet } : {}),
    });
  }

  return out;
}

export async function searchRemoteConversations(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  query: string,
): Promise<RemoteConversation[]> {
  const rpcid = schema.getRpcId("SearchConversations");
  const res = await callBatchExecute<unknown[]>(http, wiz, rpcid, [query]);
  if (res.errorCode !== undefined) {
    throw new ProtocolDriftError(
      `SearchConversations (${rpcid}) failed with RPC error ${res.errorCode}`,
    );
  }
  return parseSearchConversationsResponse(res.data);
}

export function buildUpdateConversationTitlePayload(
  conversationId: string,
  newTitle: string,
): unknown[] {
  return [null, [["title"]], [conversationId, newTitle]];
}

export async function renameRemoteConversation(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  conversationId: string,
  newTitle: string,
): Promise<void> {
  const rpcid = schema.getRpcId("UpdateConversation");
  const res = await callBatchExecute(
    http,
    wiz,
    rpcid,
    buildUpdateConversationTitlePayload(conversationId, newTitle),
    `/app/${conversationId.replace(/^c_/, "")}`,
  );
  if (res.errorCode !== undefined) {
    throw new Error(`UpdateConversation failed with RPC error ${res.errorCode}`);
  }
}

export async function deleteRemoteConversation(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  conversationId: string,
): Promise<void> {
  const rpcid = schema.getRpcId("DeleteConversation");
  const res = await callBatchExecute(http, wiz, rpcid, [conversationId]);
  if (res.errorCode !== undefined) {
    const batchRpcid = schema.getRpcId("BatchDeleteConversations");
    const batchRes = await callBatchExecute(http, wiz, batchRpcid, [[conversationId]]);
    if (batchRes.errorCode !== undefined) {
      throw new Error(
        `DeleteConversation (${res.errorCode}) and BatchDeleteConversations (${batchRes.errorCode}) both failed.`,
      );
    }
  }
}

function makeDownloadGenId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let base = "";
  for (let i = 0; i < 6; i += 1) {
    base += chars[Math.floor(Math.random() * chars.length)];
  }
  return (base + base + base).slice(0, 16);
}

export function buildDownloadGeneratedImagePayload(params: {
  token: string;
  prompt: string;
  conversationId: string;
  responseId: string;
  choiceId: string;
  placeholder?: string;
  imageIndex?: number;
}): unknown[] {
  const idx = params.imageIndex ?? 0;
  const genId = makeDownloadGenId();
  const placeholder =
    params.placeholder ||
    `http://googleusercontent.com/image_generation_content/${idx}`;
  return [
    [
      [null, null, null, [null, null, null, null, null, params.token]],
      [placeholder, idx],
      null,
      [19, params.prompt],
      null,
      null,
      null,
      null,
      null,
      genId,
    ],
    [params.responseId, params.choiceId, params.conversationId, null, genId],
    1,
    0,
    1,
  ];
}

export async function fetch2xImageDownloadUrl(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  params: {
    token: string;
    prompt: string;
    conversationId: string;
    responseId: string;
    choiceId: string;
    placeholder?: string;
    imageIndex?: number;
  },
): Promise<string | null> {
  if (
    !params.token ||
    !params.conversationId ||
    !params.responseId ||
    !params.choiceId
  ) {
    return null;
  }
  const rpcid = schema.getRpcId("DownloadGeneratedImage");
  const payload = buildDownloadGeneratedImagePayload(params);
  const sourcePath = `/app/${params.conversationId.replace(/^c_/, "")}`;
  const res = await callBatchExecute<unknown[]>(
    http,
    wiz,
    rpcid,
    payload,
    sourcePath,
  );
  if (res.errorCode !== undefined) {
    return null;
  }
  return Array.isArray(res.data) && typeof res.data[0] === "string"
    ? res.data[0]
    : null;
}

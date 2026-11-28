import { BrowserHttpClient } from "../transport/http-client.js";
import { GeminiEnums, SchemaRegistry } from "./schema-sync.js";
import { AuthRequiredError, WizBootstrapData } from "./wiz-bootstrap.js";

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
  name: string;
  subtitle?: string;
  description?: string;
  aliases: string[];
  modeCategory?: number;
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
}

export interface BatchExecuteResult<T = unknown> {
  rpcid: string;
  data: T;
  errorCode?: number;
}

const DEFAULT_MODE_ALIASES: Record<string, string[]> = {
  "8c46e95b1a07cecc": ["auto", "default"],
  "56fdd199312815e2": ["fast", "flash", "hydrogen"],
  e6fa609c3fa255c0: ["thinking", "think", "neon"],
  "95a4c0abcba24364": ["pro", "carbon", "coding"],
};

function inferAliases(id: string, name: string, description?: string): string[] {
  const aliases = new Set<string>(DEFAULT_MODE_ALIASES[id] ?? []);
  const hay = `${name} ${description ?? ""}`.toLowerCase();
  if (hay.includes("tự động") || hay.includes("auto")) aliases.add("auto");
  if (
    hay.includes("hydrogen") ||
    hay.includes("fast") ||
    hay.includes("flash") ||
    hay.includes("hằng ngày")
  ) {
    aliases.add("fast");
    aliases.add("flash");
  }
  if (
    hay.includes("neon") ||
    hay.includes("thinking") ||
    hay.includes("phân tích sâu")
  ) {
    aliases.add("thinking");
  }
  if (
    hay.includes("carbon") ||
    hay.includes("pro") ||
    hay.includes("lập trình") ||
    hay.includes("coding")
  ) {
    aliases.add("pro");
  }
  const slug = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (slug) aliases.add(slug);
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
          errorCode: Array.isArray(errArr) ? Number(errArr[0]) : undefined,
        };
      }
    }
  }

  throw new Error(`No wrb.fr frame found for rpcid "${targetRpcid}"`);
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
  url.searchParams.set("hl", wiz.locale || "vi");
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
    throw new AuthRequiredError(
      `BatchExecute "${rpcid}" rejected with HTTP ${res.status}. Re-authenticate with \`gemini-assistant auth login\`.`,
    );
  }
  if (!res.ok) {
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
): AccountCapabilitiesData {
  const arr = Array.isArray(data) ? data : [];
  const rawList = Array.isArray(arr[15]) ? arr[15] : [];
  const accountCapabilities = Array.isArray(arr[17])
    ? arr[17].filter((x): x is number => typeof x === "number")
    : [];

  const thinkingNames = invertEnum(enums?.thinkingLevels ?? {
    THINKING_LEVEL_STANDARD: 1,
    THINKING_LEVEL_EXTENDED: 2,
    THINKING_LEVEL_DEEP_THINK: 3,
    THINKING_LEVEL_MEDIUM: 4,
  });
  const featureNames = invertEnum(enums?.featureModes ?? {});

  // Fail-safe parse of data[24] (policyName + mode policy entries)
  interface PolicyInfo {
    unlocked: boolean;
    lockReason?: string;
    thinkingLevels: ThinkingLevelOption[];
    capabilities?: number[];
  }
  const policyByCat = new Map<number, PolicyInfo>();
  const policyByName = new Map<string, PolicyInfo>();
  let policyName: string | undefined;
  let policyParsed = false;

  const rawPolicy = arr[24];
  if (Array.isArray(rawPolicy) && Array.isArray(rawPolicy[1])) {
    if (typeof rawPolicy[0] === "string" && rawPolicy[0]) {
      policyName = rawPolicy[0];
    }
    const entries = rawPolicy[1];
    for (const entry of entries) {
      if (!Array.isArray(entry) || !Array.isArray(entry[0])) continue;
      const hdr = entry[0];
      const modeCat = typeof hdr[1] === "number" ? hdr[1] : undefined;
      const name = typeof hdr[4] === "string" ? hdr[4] : undefined;
      if (modeCat === undefined && !name) continue;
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
            unlocked: !isLocked,
            lockReason,
            thinkingLevels: levels,
            capabilities: caps,
          };
        }
        // Prefer richer thinking level list if multiple variants exist for a category.
        const bestLevels =
          levels.length > existing.thinkingLevels.length
            ? levels
            : existing.thinkingLevels;
        return {
          unlocked: existing.unlocked || !isLocked,
          lockReason: existing.unlocked ? undefined : existing.lockReason ?? lockReason,
          thinkingLevels: bestLevels,
          capabilities: existing.capabilities ?? caps,
        };
      };

      if (modeCat !== undefined) {
        policyByCat.set(modeCat, mergeEntry(policyByCat.get(modeCat)));
      }
      if (name) {
        policyByName.set(
          name.toLowerCase(),
          mergeEntry(policyByName.get(name.toLowerCase())),
        );
      }
    }
  }

  const modes: GeminiMode[] = [];
  for (const item of rawList) {
    if (!Array.isArray(item) || typeof item[0] !== "string") continue;
    const id = item[0];
    const name = typeof item[1] === "string" ? item[1] : id;
    const subtitle = typeof item[2] === "string" ? item[2] : undefined;
    const description =
      typeof item[11] === "string"
        ? item[11]
        : typeof item[12] === "string"
          ? item[12]
          : subtitle;
    const modeCategory = typeof item[17] === "number" ? item[17] : undefined;
    const rawCaps = Array.isArray(item[3])
      ? item[3].filter((x): x is number => typeof x === "number")
      : undefined;

    const pol =
      (modeCategory !== undefined ? policyByCat.get(modeCategory) : undefined) ??
      policyByName.get(name.toLowerCase());

    let unlocked: boolean | undefined;
    let lockReason: string | undefined;
    if (policyParsed) {
      if (pol) {
        unlocked = pol.unlocked;
        lockReason = pol.lockReason;
      } else {
        // When policy section parsed cleanly and omitted this mode, it is locked on this account.
        unlocked = false;
        lockReason = "not_in_account_policy";
      }
    }

    modes.push({
      id,
      name,
      subtitle,
      description,
      aliases: inferAliases(id, name, description),
      modeCategory,
      unlocked,
      lockReason,
      thinkingLevels: pol?.thinkingLevels,
      capabilities: pol?.capabilities ?? rawCaps,
    });
  }

  // Fail-safe parse of data[19] (CQg tool groups)
  const tools: AccountToolGroup[] = [];
  if (Array.isArray(arr[19])) {
    for (const g of arr[19]) {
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
  return parseUserStatusResponse(res.data, schema.getEnums());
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

  const data = Array.isArray(res.data) ? res.data : [];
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
    const firstChoice = Array.isArray(choices[0]) ? choices[0] : [];
    const choiceId = typeof firstChoice[0] === "string" ? firstChoice[0] : undefined;
    const textParts = Array.isArray(firstChoice[1]) ? firstChoice[1] : [];
    const responseText =
      typeof textParts[0] === "string" ? textParts[0] : "";

    turns.push({
      conversationId: cid,
      responseId: rid,
      choiceId,
      prompt,
      responseText,
      modeId,
    });
  }

  // Server returns newest-first; reverse so callers receive chronological order.
  turns.reverse();
  return { turns, nextCursor };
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
    await callBatchExecute(http, wiz, batchRpcid, [[conversationId]]);
  }
}

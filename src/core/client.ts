import fs from "node:fs";
import path from "node:path";
import {
  loginWithBrowser,
  BrowserLoginOptions,
  refreshCookiesWithBrowserProfile,
} from "./auth/cdp-browser.js";
import {
  CookieStore,
  parseCookieImport,
  StoredCookie,
} from "./auth/cookie-store.js";
import {
  rotateGoogleCookies,
  RotateResult,
  shouldProactivelyRotate,
} from "./auth/rotate.js";
import {
  DesktopProfileInfo,
  getBrowserProfileDir,
  getCookiesPath,
  getDataDir,
  getImagesDir,
  getMusicDir,
  getSessionsStorePath,
  getVideosDir,
  readInstalledDesktopProfile,
} from "./config/paths.js";
import { downloadGeminiImage } from "./media/image-download.js";
import { downloadGeminiMedia } from "./media/media-download.js";
import {
  detectWatermark,
  removeWatermark,
  WatermarkDetectResult,
  WatermarkRemoveResult,
} from "./media/watermark.js";
import {
  AccountToolGroup,
  ConversationTurn,
  createTask,
  CreateTaskParams,
  deleteMemory,
  deleteRemoteConversation,
  deleteTask,
  fetch2xImageDownloadUrl,
  fetchAvailableModes,
  fetchGxuBudget,
  fetchModeFeatureQuota,
  fetchUserStatusCapabilities,
  GeminiGem,
  GeminiMemory,
  GeminiMode,
  GeminiNotebook,
  GeminiRpcError,
  GeminiTask,
  getTask,
  GxuBudgetEntry,
  listBots,
  listConversationTurns,
  listMemories,
  listNotebooks,
  listRemoteConversations,
  listTasks,
  pauseTask,
  ProtocolDriftError,
  RemoteConversation,
  renameRemoteConversation,
  resumeTask,
  searchRemoteConversations,
} from "./protocol/batchexecute.js";
import {
  GeneratedArtifact,
  GeneratedImage,
  GeneratedMedia,
  PendingGenerationTask,
  ProcessSessionResult,
} from "./protocol/process-session.js";
import { runStreamGenerateTurn } from "./protocol/stream-generate.js";
import { GeminiEnums, GeminiSchema, SchemaRegistry } from "./protocol/schema-sync.js";
import { UploadedAttachment, uploadLocalFile } from "./protocol/upload.js";
import {
  AuthRequiredError,
  fetchWizBootstrap,
  WizBootstrapData,
} from "./protocol/wiz-bootstrap.js";
import {
  LocalSessionRecord,
  LocalSessionStore,
} from "./sessions/local-store.js";
import { BrowserHttpClient } from "./transport/http-client.js";

const CACHE_TTL_MS = 15 * 60 * 1000;

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((r) => setTimeout(r, ms));
  }
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error("Aborted"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function getPreferredDefaultModeAliasesForTool(tool?: string): string[] {
  if (tool === "image") return ["fast"];
  if (tool === "video" || tool === "deep_research") return ["pro", "thinking"];
  return [];
}

function inferMediaExtension(item: GeneratedMedia): string {
  if (item.filename) {
    const ext = path.extname(item.filename).toLowerCase();
    if (ext) return ext;
  }
  const mime = (item.mimeType ?? "").toLowerCase();
  if (mime.includes("audio/mpeg")) return ".mp3";
  if (mime.includes("audio/mp4")) return ".m4a";
  if (mime.includes("audio/wav")) return ".wav";
  if (mime.includes("video/webm")) return ".webm";
  if (mime.includes("video/mp4")) return ".mp4";
  if (mime.includes("image/gif")) return ".gif";
  return item.kind === "audio" ? ".mp3" : ".mp4";
}

export interface MergedSessionItem {
  conversationId: string;
  title: string;
  updatedAt?: string;
  alias?: string;
  lastModeId?: string;
  turnCount?: number;
  source: "remote" | "local" | "both";
}

export interface AskProgressEvent {
  stage: "bootstrap" | "upload" | "generating" | "polling" | "downloading";
  message: string;
  elapsedMs: number;
}

export interface AskOptions {
  prompt: string;
  session?: string; // conversationId or local alias; omit for a new session
  mode?: string; // modeId or alias (auto, fast, thinking, pro)
  thinkingLevel?: string | number; // low/standard, medium, high/extended, deep_think, or numeric ID
  tool?: string; // search, canvas, image, deep_research, guided_learning, video, music, slides, dashboard, etc.
  files?: string[]; // local file paths to upload & attach
  notebooks?: string[]; // notebook IDs (notebooks/... or UUID) to attach as context
  gem?: string; // Gem / Bot ID or title
  systemInstruction?: string;
  alias?: string;
  includeThoughts?: boolean;
  saveImages?: boolean;
  saveMedia?: boolean;
  includeVisualizerVideo?: boolean;
  wait?: boolean;
  outputDir?: string;
  outputPath?: string;
  upscale2x?: boolean;
  removeWatermark?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (event: AskProgressEvent) => void;
}

export interface GenerateImageOptions {
  prompt: string;
  files?: string[];
  session?: string;
  mode?: string;
  alias?: string;
  outputDir?: string;
  outputPath?: string;
  upscale2x?: boolean;
  removeWatermark?: boolean;
  timeoutMs?: number;
}

export interface GenerateMusicOptions {
  prompt: string;
  files?: string[];
  session?: string;
  mode?: string;
  alias?: string;
  outputDir?: string;
  outputPath?: string;
  includeVisualizerVideo?: boolean;
  timeoutMs?: number;
}

export interface GenerateVideoOptions {
  prompt: string;
  files?: string[];
  session?: string;
  mode?: string;
  alias?: string;
  outputDir?: string;
  outputPath?: string;
  wait?: boolean;
  timeoutMs?: number;
}

export interface AskResponse {
  conversationId: string;
  responseId: string;
  choiceId?: string;
  mode: { id: string; name?: string };
  thinkingLevel?: number;
  tool?: { name: string; featureModeId: number };
  attachments?: { filename: string; mimeType: string; size: number }[];
  alias?: string;
  turnCount: number;
  status?: "completed" | "pending";
  pendingTask?: PendingGenerationTask;
  answer: string;
  thoughts?: string;
  artifacts: GeneratedArtifact[];
  images?: GeneratedImage[];
  media?: GeneratedMedia[];
  isNewSession: boolean;
}

export interface AccountCapabilitiesReport {
  accountIndex: number;
  authenticated: boolean;
  buildLabel: string;
  locale: string;
  policyName?: string;
  policyParsed: boolean;
  modes: GeminiMode[];
  tools: AccountToolGroup[];
  accountCapabilities: number[];
  gxuBudgets: GxuBudgetEntry[] | null;
  modeFeatureQuota: unknown[] | null;
  enums: GeminiEnums;
}

export interface AssistantStatus {
  dataDir: string;
  desktopProfile: DesktopProfileInfo | null;
  cookies: ReturnType<CookieStore["summarize"]>;
  authenticated: boolean;
  accountIndex: number;
  buildLabel?: string;
  locale?: string;
  schema?: GeminiSchema;
  rotation?: RotateResult;
  error?: string;
}

export class GeminiAssistantClient {
  readonly cookieStore: CookieStore;
  readonly http: BrowserHttpClient;
  readonly schemaRegistry: SchemaRegistry;
  readonly localSessions: LocalSessionStore;

  private wizCache: WizBootstrapData | null = null;
  private wizCachedAt = 0;
  private modesCache: GeminiMode[] | null = null;
  private modesCachedAt = 0;
  private proactiveRotatePromise: Promise<void> | null = null;
  private browserRefreshPromise: Promise<boolean> | null = null;

  constructor(private readonly accountIndex = 0) {
    this.cookieStore = new CookieStore();
    this.http = new BrowserHttpClient(this.cookieStore);
    this.schemaRegistry = new SchemaRegistry();
    this.localSessions = new LocalSessionStore(
      getSessionsStorePath(accountIndex),
      accountIndex > 0 ? `sessions-store-u${accountIndex}` : "sessions-store",
    );
  }

  private invalidateCaches(): void {
    this.wizCache = null;
    this.wizCachedAt = 0;
    this.modesCache = null;
    this.modesCachedAt = 0;
  }

  private async proactiveRotateOnce(): Promise<void> {
    if (this.proactiveRotatePromise) {
      return this.proactiveRotatePromise;
    }
    this.proactiveRotatePromise = rotateGoogleCookies(
      this.cookieStore,
      this.http,
      { ifDueOnly: true },
    )
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        this.proactiveRotatePromise = null;
      });
    return this.proactiveRotatePromise;
  }

  private async tryBrowserProfileRefresh(
    mtimeBefore: number,
  ): Promise<boolean> {
    if (this.browserRefreshPromise) {
      return this.browserRefreshPromise;
    }
    this.browserRefreshPromise = (async () => {
      // If a concurrent process already refreshed cookies.enc.json while we waited,
      // reuse those cookies instead of launching a second headless browser.
      this.cookieStore.reload();
      if (this.cookieStore.getFileMtimeMs() > mtimeBefore) {
        return true;
      }
      const cookies = await refreshCookiesWithBrowserProfile({
        accountIndex: this.accountIndex,
      });
      if (!cookies || cookies.length === 0) {
        return false;
      }
      await this.cookieStore.upsertManyLocked(cookies);
      this.invalidateCaches();
      return true;
    })().finally(() => {
      this.browserRefreshPromise = null;
    });
    return this.browserRefreshPromise;
  }

  private async ensureBootstrap(force = false): Promise<WizBootstrapData> {
    if (!force && shouldProactivelyRotate(this.cookieStore)) {
      await this.proactiveRotateOnce();
    }
    if (
      this.wizCache &&
      !force &&
      Date.now() - this.wizCachedAt < CACHE_TTL_MS
    ) {
      return this.wizCache;
    }
    const summary = this.cookieStore.summarize();
    if (!summary.hasPsid || !summary.hasSapisid) {
      throw new AuthRequiredError(
        `Missing Google session cookies (${summary.missingRecommended.join(", ")}). Run \`gemini-assistant auth login\` or \`auth import\`.`,
      );
    }
    const wiz = await fetchWizBootstrap(this.http, this.accountIndex, {
      wizKeys: this.schemaRegistry.getWizKeys(),
      syncedBuildLabel: this.schemaRegistry.getSchema().buildLabel,
    });
    this.wizCache = wiz;
    this.wizCachedAt = Date.now();
    await this.schemaRegistry.syncForBootstrap(this.http, wiz);
    return wiz;
  }

  private async withAutoRecovery<T>(
    fn: (wiz: WizBootstrapData) => Promise<T>,
    options: { idempotent?: boolean } = {},
  ): Promise<T> {
    const idempotent = options.idempotent ?? true;
    try {
      const wiz = await this.ensureBootstrap();
      return await fn(wiz);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        const summary = this.cookieStore.summarize();
        if (!summary.hasPsid || !summary.hasSapisid) {
          throw err;
        }

        // Tier 1: pure-HTTP RotateCookies
        let wizAfterRotate: WizBootstrapData | null = null;
        try {
          await rotateGoogleCookies(this.cookieStore, this.http);
          wizAfterRotate = await this.ensureBootstrap(true);
        } catch (rotateErr) {
          if (!(rotateErr instanceof AuthRequiredError)) {
            const origMsg = err.message;
            const retryMsg =
              rotateErr instanceof Error
                ? rotateErr.message
                : String(rotateErr);
            throw new AuthRequiredError(
              `${origMsg} (auto-recovery failed: ${retryMsg})`,
            );
          }
        }

        if (wizAfterRotate) {
          try {
            return await fn(wizAfterRotate);
          } catch (fnErr) {
            if (!(fnErr instanceof AuthRequiredError)) {
              throw fnErr;
            }
          }
        }

        // Tier 2: silent headless browser-profile refresh (uses long-lived LSID/__Host-1PLSID)
        const mtimeAfterRotate = this.cookieStore.getFileMtimeMs();
        try {
          const refreshed = await this.tryBrowserProfileRefresh(mtimeAfterRotate);
          if (refreshed) {
            const wiz = await this.ensureBootstrap(true);
            return await fn(wiz);
          }
        } catch (browserErr) {
          if (browserErr instanceof AuthRequiredError) throw browserErr;
          const origMsg = err.message;
          const retryMsg =
            browserErr instanceof Error
              ? browserErr.message
              : String(browserErr);
          throw new AuthRequiredError(
            `${origMsg} (browser-profile refresh failed: ${retryMsg})`,
          );
        }

        throw err;
      }
      if (err instanceof GeminiRpcError && err.code === 1052) {
        this.invalidateCaches();
        const wiz = await this.ensureBootstrap(true);
        await this.schemaRegistry.syncForBootstrap(this.http, wiz, { force: true });
        return await fn(wiz);
      }
      if (err instanceof ProtocolDriftError) {
        this.invalidateCaches();
        const wiz = await this.ensureBootstrap(true);
        await this.schemaRegistry.syncForBootstrap(this.http, wiz, { force: true });
        if (idempotent) {
          return await fn(wiz);
        }
      }
      throw err;
    }
  }

  async login(options: BrowserLoginOptions = {}): Promise<ReturnType<CookieStore["summarize"]>> {
    const cookies = await loginWithBrowser({
      accountIndex: options.accountIndex ?? this.accountIndex,
      browser: options.browser,
      timeoutMs: options.timeoutMs,
      onStatus: options.onStatus,
    });
    this.cookieStore.replaceAll(cookies);
    this.invalidateCaches();
    return this.cookieStore.summarize();
  }

  importCookies(rawInput: string): ReturnType<CookieStore["summarize"]> {
    const parsed: StoredCookie[] = parseCookieImport(rawInput);
    if (parsed.length === 0) {
      throw new Error("No valid cookies found in input.");
    }
    this.cookieStore.upsertMany(parsed);
    this.cookieStore.save();
    this.invalidateCaches();
    return this.cookieStore.summarize();
  }

  logout(options: {
    keepProfile?: boolean;
    sessions?: boolean;
    all?: boolean;
  } = {}): {
    clearedCookies: boolean;
    clearedBrowserProfile: boolean;
    clearedSessions: boolean;
  } {
    const clearedCookies = fs.existsSync(getCookiesPath());
    this.cookieStore.clear();
    this.invalidateCaches();

    let clearedBrowserProfile = false;
    if (options.all || !options.keepProfile) {
      const profileDir = getBrowserProfileDir();
      if (fs.existsSync(profileDir)) {
        fs.rmSync(profileDir, { recursive: true, force: true });
        clearedBrowserProfile = true;
      }
    }

    let clearedSessions = false;
    if (options.all || options.sessions) {
      const sessionsPath = getSessionsStorePath(this.accountIndex);
      if (fs.existsSync(sessionsPath)) {
        fs.unlinkSync(sessionsPath);
        clearedSessions = true;
      }
    }

    return {
      clearedCookies,
      clearedBrowserProfile,
      clearedSessions,
    };
  }

  async rotateCookies(): Promise<RotateResult> {
    const res = await rotateGoogleCookies(this.cookieStore, this.http);
    this.wizCache = null;
    this.wizCachedAt = 0;
    return res;
  }

  async syncSchema(force = true): Promise<GeminiSchema> {
    const wiz = await this.ensureBootstrap(true);
    this.modesCache = null;
    this.modesCachedAt = 0;
    return this.schemaRegistry.syncForBootstrap(this.http, wiz, { force });
  }

  async status(options: { testRotate?: boolean } = {}): Promise<AssistantStatus> {
    const desktopProfile = readInstalledDesktopProfile();
    const cookies = this.cookieStore.summarize();
    const base: AssistantStatus = {
      dataDir: getDataDir(),
      desktopProfile,
      cookies,
      authenticated: false,
      accountIndex: this.accountIndex,
    };

    if (!cookies.hasPsid || !cookies.hasSapisid) {
      base.error = `Missing required cookies: ${cookies.missingRecommended.join(", ")}`;
      return base;
    }

    try {
      const rotation = options.testRotate
        ? await this.rotateCookies()
        : undefined;
      const wiz = await this.ensureBootstrap(true);
      return {
        ...base,
        authenticated: true,
        buildLabel: wiz.buildLabel,
        locale: wiz.locale,
        schema: this.schemaRegistry.getSchema(),
        rotation,
      };
    } catch (err) {
      base.error = err instanceof Error ? err.message : String(err);
      return base;
    }
  }

  async capabilities(forceRefresh = false): Promise<AccountCapabilitiesReport> {
    const { wiz, status, gxuBudgets, modeFeatureQuota } =
      await this.withAutoRecovery(async (w) => {
        const [st, budgets, quota] = await Promise.all([
          fetchUserStatusCapabilities(this.http, w, this.schemaRegistry),
          fetchGxuBudget(this.http, w, this.schemaRegistry),
          fetchModeFeatureQuota(this.http, w, this.schemaRegistry),
        ]);
        return { wiz: w, status: st, gxuBudgets: budgets, modeFeatureQuota: quota };
      });
    if (
      forceRefresh ||
      !this.modesCache ||
      Date.now() - this.modesCachedAt >= CACHE_TTL_MS
    ) {
      this.modesCache = status.modes;
      this.modesCachedAt = Date.now();
    }
    return {
      accountIndex: this.accountIndex,
      authenticated: true,
      buildLabel: wiz.buildLabel,
      locale: wiz.locale,
      policyName: status.policyName,
      policyParsed: status.policyParsed,
      modes: status.modes,
      tools: status.tools,
      accountCapabilities: status.accountCapabilities,
      gxuBudgets,
      modeFeatureQuota,
      enums: this.schemaRegistry.getEnums(),
    };
  }

  async listModes(forceRefresh = false): Promise<GeminiMode[]> {
    if (
      this.modesCache &&
      !forceRefresh &&
      Date.now() - this.modesCachedAt < CACHE_TTL_MS
    ) {
      return this.modesCache;
    }
    const modes = await this.withAutoRecovery((wiz) =>
      fetchAvailableModes(this.http, wiz, this.schemaRegistry),
    );
    this.modesCache = modes;
    this.modesCachedAt = Date.now();
    return modes;
  }

  getCachedModes(): GeminiMode[] | null {
    return this.modesCache;
  }

  async resolveMode(
    modeInput?: string,
  ): Promise<{ id: string; name?: string; detail?: GeminiMode }> {
    const modes = await this.listModes();
    if (!modeInput) {
      const auto =
        modes.find((m) => m.unlocked !== false && m.aliases.includes("auto")) ??
        modes.find((m) => m.unlocked !== false) ??
        modes[0];
      if (!auto) {
        throw new ProtocolDriftError(
          "No Gemini modes returned by GetUserStatus.",
        );
      }
      return { id: auto.id, name: auto.name, detail: auto };
    }

    const q = modeInput.trim().toLowerCase();
    const exactId = modes.find(
      (m) =>
        m.id.toLowerCase() === q ||
        m.modeVariantId?.toLowerCase() === q,
    );
    if (exactId) return { id: exactId.id, name: exactId.name, detail: exactId };

    const exactNameOrAlias = modes.find(
      (m) => m.name.toLowerCase() === q || m.aliases.includes(q),
    );
    if (exactNameOrAlias) {
      return {
        id: exactNameOrAlias.id,
        name: exactNameOrAlias.name,
        detail: exactNameOrAlias,
      };
    }

    // Partial match on mode `name` only (never `description`).
    const partialName = modes.find((m) => m.name.toLowerCase().includes(q));
    if (partialName) {
      return {
        id: partialName.id,
        name: partialName.name,
        detail: partialName,
      };
    }

    // Allow passing an explicit/new hex modeId directly even if not in cached list.
    if (/^[0-9a-f]{12,}$/i.test(modeInput.trim())) {
      return { id: modeInput.trim() };
    }

    const available = modes
      .map(
        (m) =>
          `${m.name}${m.unlocked === false ? " [LOCKED]" : ""} (${m.aliases.join("/")} | ${m.id})`,
      )
      .join(", ");
    throw new Error(
      `Unknown mode "${modeInput}". Available modes: ${available}`,
    );
  }

  async listSessions(options: {
    source?: "remote" | "local" | "all";
    limit?: number;
    cursor?: string | null;
  } = {}): Promise<{ sessions: MergedSessionItem[]; nextCursor: string | null }> {
    const source = options.source ?? "all";
    const localList = this.localSessions.list();
    const localById = new Map<string, LocalSessionRecord>(
      localList.map((s) => [s.conversationId, s]),
    );

    if (source === "local") {
      const limit = options.limit ?? 50;
      return {
        sessions: localList.slice(0, limit).map((s) => ({
          conversationId: s.conversationId,
          title: s.title ?? s.alias ?? "(Local session)",
          updatedAt: s.updatedAt,
          alias: s.alias,
          lastModeId: s.lastModeId,
          turnCount: s.turnCount,
          source: "local",
        })),
        nextCursor: null,
      };
    }

    const remote = await this.withAutoRecovery((wiz) =>
      listRemoteConversations(this.http, wiz, this.schemaRegistry, {
        limit: options.limit,
        cursor: options.cursor,
      }),
    );

    const seen = new Set<string>();
    const merged: MergedSessionItem[] = [];

    for (const r of remote.conversations) {
      seen.add(r.conversationId);
      const local = localById.get(r.conversationId);
      merged.push({
        conversationId: r.conversationId,
        title: r.title,
        updatedAt: r.updatedAt ?? local?.updatedAt,
        alias: local?.alias,
        lastModeId: local?.lastModeId,
        turnCount: local?.turnCount,
        source: local ? "both" : "remote",
      });
    }

    const maxItems = Math.min(Math.max(options.limit ?? 30, 1), 100);
    if (source === "all" && !options.cursor && merged.length < maxItems) {
      for (const local of localList) {
        if (seen.has(local.conversationId)) continue;
        merged.push({
          conversationId: local.conversationId,
          title: local.title ?? local.alias ?? "(Local session)",
          updatedAt: local.updatedAt,
          alias: local.alias,
          lastModeId: local.lastModeId,
          turnCount: local.turnCount,
          source: "local",
        });
        if (merged.length >= maxItems) break;
      }
    }

    return { sessions: merged.slice(0, maxItems), nextCursor: remote.nextCursor };
  }

  async getSession(
    idOrAlias: string,
    options: { limit?: number; cursor?: string | null } = {},
  ): Promise<{
    conversationId: string;
    alias?: string;
    turns: ConversationTurn[];
    nextCursor: string | null;
  }> {
    const conversationId = this.localSessions.resolveConversationId(idOrAlias);
    const local = this.localSessions.get(conversationId);
    const res = await this.withAutoRecovery((wiz) =>
      listConversationTurns(this.http, wiz, this.schemaRegistry, conversationId, options),
    );
    return {
      conversationId,
      alias: local?.alias,
      turns: res.turns,
      nextCursor: res.nextCursor,
    };
  }

  async searchSessions(
    query: string,
    options: { limit?: number } = {},
  ): Promise<RemoteConversation[]> {
    const results = await this.withAutoRecovery((wiz) =>
      searchRemoteConversations(this.http, wiz, this.schemaRegistry, query),
    );
    if (options.limit !== undefined) {
      const limit = Math.min(Math.max(options.limit, 1), 100);
      return results.slice(0, limit);
    }
    return results;
  }

  async renameSession(idOrAlias: string, title: string): Promise<string> {
    const conversationId = this.localSessions.resolveConversationId(idOrAlias);
    await this.withAutoRecovery((wiz) =>
      renameRemoteConversation(
        this.http,
        wiz,
        this.schemaRegistry,
        conversationId,
        title,
      ),
    );
    await this.localSessions.updateMetadata(conversationId, { title });
    return conversationId;
  }

  async deleteSession(idOrAlias: string): Promise<string> {
    const conversationId = this.localSessions.resolveConversationId(idOrAlias);
    await this.withAutoRecovery((wiz) =>
      deleteRemoteConversation(this.http, wiz, this.schemaRegistry, conversationId),
    );
    await this.localSessions.remove(conversationId);
    return conversationId;
  }

  async ask(options: AskOptions): Promise<AskResponse> {
    const startedAt = Date.now();
    const emitProgress = (
      stage: AskProgressEvent["stage"],
      message: string,
    ) => {
      options.onProgress?.({
        stage,
        message,
        elapsedMs: Date.now() - startedAt,
      });
    };

    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error("Request aborted.");
    }

    emitProgress("bootstrap", "Resolving Gemini session and mode...");

    const existingLocal = options.session
      ? this.localSessions.get(options.session)
      : undefined;
    const targetConversationId = options.session
      ? (existingLocal?.conversationId ??
        this.localSessions.resolveConversationId(options.session))
      : undefined;
    const isNewSession = !targetConversationId;

    let parentResponseId = existingLocal?.lastResponseId;
    let parentChoiceId = existingLocal?.lastChoiceId;
    let inheritedModeId = existingLocal?.lastModeId;

    // Sync latest turn cursor from the server when continuing a conversation so
    // turns added via Gemini Web/Mobile/Desktop don't cause silent branching.
    if (targetConversationId) {
      try {
        const history = await this.getSession(targetConversationId, { limit: 1 });
        const lastTurn = history.turns.at(-1);
        if (lastTurn) {
          parentResponseId = lastTurn.responseId || parentResponseId;
          parentChoiceId = lastTurn.choiceId || parentChoiceId;
          inheritedModeId = inheritedModeId ?? lastTurn.modeId;
        }
      } catch (err) {
        if (!parentResponseId || !parentChoiceId) throw err;
      }
    }

    let effectiveModeInput = options.mode ?? inheritedModeId;
    if (!effectiveModeInput && isNewSession && options.tool) {
      for (const candidateAlias of getPreferredDefaultModeAliasesForTool(
        options.tool,
      )) {
        try {
          const candidate = await this.resolveMode(candidateAlias);
          if (candidate.detail?.unlocked !== false) {
            effectiveModeInput = candidate.id;
            break;
          }
        } catch {
          // Try next fallback alias or default mode resolution
        }
      }
    }

    const resolvedMode = await this.resolveMode(effectiveModeInput);

    if (options.mode && resolvedMode.detail?.unlocked === false) {
      const unlockedNames = (await this.listModes())
        .filter((m) => m.unlocked !== false)
        .map((m) => `${m.name} (${m.aliases[0] ?? m.id})`)
        .join(", ");
      throw new Error(
        `Mode "${resolvedMode.detail.name}" is locked on this account (${resolvedMode.detail.lockReason ?? "requires higher tier"}). Unlocked modes: ${unlockedNames || "auto"}.`,
      );
    }

    let resolvedThinkingLevel: number | undefined;
    if (options.thinkingLevel !== undefined) {
      const id = this.schemaRegistry.getThinkingLevelId(options.thinkingLevel);
      if (id === undefined) {
        throw new Error(
          `Unknown thinkingLevel "${options.thinkingLevel}". Valid values: low/standard, medium, high/extended, deep_think.`,
        );
      }
      const supported = resolvedMode.detail?.thinkingLevels;
      if (supported && supported.length === 0) {
        const modesWithThinking = (await this.listModes())
          .filter(
            (m) =>
              m.unlocked !== false &&
              m.thinkingLevels &&
              m.thinkingLevels.length > 0,
          )
          .map((m) => `${m.name} (${m.aliases[0] ?? m.id})`)
          .join(", ");
        throw new Error(
          `Mode "${resolvedMode.name ?? resolvedMode.id}" does not support thinkingLevel.${modesWithThinking ? ` Modes with thinkingLevel support: ${modesWithThinking}.` : ""}`,
        );
      }
      if (supported && supported.length > 0 && !supported.some((t) => t.id === id)) {
        const list = supported.map((t) => `${t.title} (${t.id})`).join(", ");
        throw new Error(
          `Thinking level ${id} is not supported for mode "${resolvedMode.name}". Supported: ${list}.`,
        );
      }
      resolvedThinkingLevel = id;
    }

    let resolvedTool: { name: string; featureModeId: number } | undefined;
    if (options.tool) {
      const fid = this.schemaRegistry.getFeatureModeId(options.tool);
      if (fid === undefined) {
        const availableTools = Object.keys(
          this.schemaRegistry.getEnums().featureModes,
        ).join(", ");
        throw new Error(
          `Unknown tool "${options.tool}". Known feature modes: ${availableTools}`,
        );
      }
      resolvedTool = { name: options.tool, featureModeId: fid };
    }

    let resolvedProjectId: string | undefined;
    if (options.gem) {
      resolvedProjectId = await this.resolveGemId(options.gem);
    }

    const effectivePrompt = options.systemInstruction
      ? `[System Instruction]\n${options.systemInstruction.trim()}\n\n[User Request]\n${options.prompt}`
      : options.prompt;

    const uploadedAttachments: UploadedAttachment[] = [];
    if (options.files && options.files.length > 0) {
      emitProgress(
        "upload",
        `Uploading ${options.files.length} attachment(s)...`,
      );
      await this.withAutoRecovery(
        async (wiz) => {
          uploadedAttachments.length = 0;
          for (const f of options.files!) {
            uploadedAttachments.push(await uploadLocalFile(this.http, wiz, f));
          }
        },
        { idempotent: false },
      );
    }

    emitProgress(
      "generating",
      resolvedTool
        ? `Running Gemini (${resolvedMode.name ?? resolvedMode.id}) with tool "${resolvedTool.name}"...`
        : `Running Gemini (${resolvedMode.name ?? resolvedMode.id})...`,
    );

    let usedWiz: WizBootstrapData | null = null;
    const result: ProcessSessionResult = await this.withAutoRecovery(
      (wiz) => {
        usedWiz = wiz;
        const protocol = this.schemaRegistry.getProtocol();
        return runStreamGenerateTurn(
          this.http,
          this.cookieStore,
          wiz,
          {
            prompt: effectivePrompt,
            modeId: resolvedMode.id,
            modeVariantId: resolvedMode.detail?.modeVariantId,
            modeCategory: resolvedMode.detail?.modeCategory,
            thinkingLevel: resolvedThinkingLevel,
            featureModeIds: resolvedTool ? [resolvedTool.featureModeId] : undefined,
            attachments:
              uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
            notebookIds:
              options.notebooks && options.notebooks.length > 0
                ? options.notebooks
                : undefined,
            projectId: resolvedProjectId,
            conversationId: targetConversationId,
            responseId: parentResponseId,
            choiceId: parentChoiceId,
            locale: wiz.locale,
            timeoutMs: options.timeoutMs,
            signal: options.signal,
          },
          protocol,
        );
      },
      { idempotent: false },
    );

    const finalConversationId =
      result.conversationId || targetConversationId || "";
    if (!finalConversationId) {
      throw new Error("Server did not return a conversationId.");
    }

    // Handle asynchronous tool jobs (e.g. video_generation) by polling ListConversationTurns
    let finalPendingTask = result.pendingTask;
    if (finalPendingTask && options.wait !== false) {
      const deadline = Date.now() + (options.timeoutMs ?? 420_000);
      let delayMs = 3_000;
      let consecutiveErrors = 0;
      let pollCount = 0;

      while (Date.now() < deadline) {
        if (options.signal?.aborted) {
          throw options.signal.reason ?? new Error("Request aborted.");
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        pollCount += 1;
        emitProgress(
          "polling",
          `Waiting for async ${finalPendingTask?.type ?? "generation"} job (poll #${pollCount})...`,
        );
        await sleepWithAbort(Math.min(delayMs, remaining), options.signal);
        delayMs = Math.min(Math.round(delayMs * 1.4), 10_000);

        try {
          const polled = await this.getSession(finalConversationId, { limit: 5 });
          consecutiveErrors = 0;
          const matchingTurn =
            (result.responseId
              ? polled.turns.find((t) => t.responseId === result.responseId)
              : undefined) ?? polled.turns.at(-1);
          if (matchingTurn) {
            const hasResult =
              (matchingTurn.media && matchingTurn.media.length > 0) ||
              (matchingTurn.images && matchingTurn.images.length > 0) ||
              (matchingTurn.artifacts && matchingTurn.artifacts.length > 0) ||
              Boolean(matchingTurn.responseText);
            if (hasResult) {
              result.text = matchingTurn.responseText;
              result.choiceId = matchingTurn.choiceId ?? result.choiceId;
              if (matchingTurn.artifacts?.length) {
                result.artifacts = matchingTurn.artifacts;
              }
              if (matchingTurn.images?.length) result.images = matchingTurn.images;
              if (matchingTurn.media?.length) result.media = matchingTurn.media;
              finalPendingTask = undefined;
              break;
            }
            if (matchingTurn.pendingTask) {
              finalPendingTask = matchingTurn.pendingTask;
              if (matchingTurn.pendingTask.statusCode === 4) {
                finalPendingTask = undefined;
                break;
              }
            }
          }
        } catch (pollErr) {
          consecutiveErrors += 1;
          if (pollErr instanceof AuthRequiredError || consecutiveErrors >= 3) {
            throw pollErr;
          }
        }
      }
    }

    const finalStatus: "completed" | "pending" = finalPendingTask
      ? "pending"
      : "completed";

    let finalImages = result.images;
    if (options.saveImages && finalImages && finalImages.length > 0) {
      const stamp = new Date()
        .toISOString()
        .replace(/[-:T.Z]/g, "")
        .slice(0, 14);
      const savedImages: GeneratedImage[] = [];
      const shouldUpscale = options.upscale2x !== false;
      const shouldRemoveWm = options.removeWatermark !== false;
      const outDir = path.resolve(options.outputDir ?? getImagesDir());

      for (let i = 0; i < finalImages.length; i += 1) {
        const img = finalImages[i]!;
        let downloadUrl = img.url;
        let upscaled2x = false;

        if (
          shouldUpscale &&
          usedWiz &&
          img.token &&
          result.responseId &&
          result.choiceId
        ) {
          const url2x = await fetch2xImageDownloadUrl(
            this.http,
            usedWiz,
            this.schemaRegistry,
            {
              token: img.token,
              prompt: options.prompt,
              conversationId: finalConversationId,
              responseId: result.responseId,
              choiceId: result.choiceId,
              placeholder: img.placeholder,
              imageIndex: i,
            },
          ).catch(() => null);
          if (url2x) {
            downloadUrl = url2x;
            upscaled2x = true;
          }
        }

        let destPath: string;
        if (options.outputPath && finalImages.length === 1) {
          destPath = path.resolve(options.outputPath);
        } else if (options.outputPath) {
          const parsedOut = path.parse(path.resolve(options.outputPath));
          destPath = path.join(
            parsedOut.dir,
            `${parsedOut.name}_${i + 1}${parsedOut.ext}`,
          );
        } else {
          destPath = path.join(outDir, `gemini_${stamp}_${i + 1}.png`);
        }

        const dl = await downloadGeminiImage(this.http, downloadUrl, destPath, {
          fullResolution: true,
          removeWatermark: shouldRemoveWm,
          upscaled2x: upscaled2x ? true : undefined,
        });

        savedImages.push({
          ...img,
          url: downloadUrl,
          localPath: dl.localPath,
          byteSize: dl.byteSize,
          mimeType: dl.mimeType,
          ...(dl.width !== undefined ? { width: dl.width } : {}),
          ...(dl.height !== undefined ? { height: dl.height } : {}),
          upscaled2x,
          watermarkRemoved: dl.watermarkRemoved,
          ...(dl.watermarkError ? { watermarkError: dl.watermarkError } : {}),
        });
      }
      finalImages = savedImages;
    }

    let finalMedia = result.media;
    if (options.saveMedia && finalMedia && finalMedia.length > 0) {
      emitProgress("downloading", "Downloading generated media...");
      if (finalMedia.some((m) => !m.downloadUrl)) {
        const enriched = await this.getSession(finalConversationId, { limit: 2 })
          .then((h) =>
            (result.responseId
              ? h.turns.find((t) => t.responseId === result.responseId)
              : undefined) ?? h.turns.at(-1),
          )
          .catch(() => null);
        if (enriched?.media?.length) {
          finalMedia = enriched.media;
        }
      }

      const hasAudio = finalMedia.some((m) => m.kind === "audio");
      const downloadTargets = finalMedia.filter(
        (m) => !(hasAudio && m.kind === "video" && !options.includeVisualizerVideo),
      );
      const stamp = new Date()
        .toISOString()
        .replace(/[-:T.Z]/g, "")
        .slice(0, 14);
      let dlIdx = 0;
      const savedMedia: GeneratedMedia[] = [];

      for (const item of finalMedia) {
        if (!downloadTargets.includes(item)) {
          savedMedia.push(item);
          continue;
        }
        dlIdx += 1;
        const ext = inferMediaExtension(item);
        let destPath: string;
        if (options.outputPath && downloadTargets.length === 1) {
          destPath = path.resolve(options.outputPath);
        } else if (options.outputPath) {
          const parsedOut = path.parse(path.resolve(options.outputPath));
          destPath = path.join(
            parsedOut.dir,
            `${parsedOut.name}_${dlIdx}${parsedOut.ext || ext}`,
          );
        } else {
          const defaultDir =
            item.kind === "audio" ? getMusicDir() : getVideosDir();
          const outDir = path.resolve(options.outputDir ?? defaultDir);
          destPath = path.join(outDir, `gemini_${stamp}_${dlIdx}${ext}`);
        }

        const candidateUrls = [item.downloadUrl, item.url].filter(
          (u): u is string => typeof u === "string" && u.length > 0,
        );
        const dl = await downloadGeminiMedia(this.http, candidateUrls, destPath, {
          mimeTypeHint: item.mimeType,
          timeoutMs: options.timeoutMs,
          signal: options.signal,
        });
        savedMedia.push({
          ...item,
          localPath: dl.localPath,
          byteSize: dl.byteSize,
          mimeType: dl.mimeType,
        });
      }
      finalMedia = savedMedia;
    }

    const saved = await this.localSessions.recordTurn({
      conversationId: finalConversationId,
      responseId: result.responseId,
      choiceId: result.choiceId,
      modeId: resolvedMode.id,
      alias: options.alias,
      title: existingLocal?.title ?? options.prompt.slice(0, 60),
    });

    const effectiveAnswer =
      result.text ||
      (finalPendingTask
        ? finalPendingTask.statusText ||
          "Generation started asynchronously. Check this session later with gemini_sessions."
        : "");

    return {
      conversationId: finalConversationId,
      responseId: result.responseId,
      choiceId: result.choiceId,
      mode: { id: resolvedMode.id, name: resolvedMode.name },
      ...(resolvedThinkingLevel !== undefined
        ? { thinkingLevel: resolvedThinkingLevel }
        : {}),
      ...(resolvedTool ? { tool: resolvedTool } : {}),
      ...(uploadedAttachments.length > 0
        ? {
            attachments: uploadedAttachments.map((a) => ({
              filename: a.filename,
              mimeType: a.mimeType,
              size: a.size,
            })),
          }
        : {}),
      alias: saved.alias,
      turnCount: saved.turnCount,
      ...(finalStatus === "pending" ? { status: finalStatus } : {}),
      ...(finalPendingTask ? { pendingTask: finalPendingTask } : {}),
      answer: effectiveAnswer,
      thoughts: options.includeThoughts ? result.thoughts : undefined,
      artifacts: result.artifacts,
      ...(finalImages ? { images: finalImages } : {}),
      ...(finalMedia && finalMedia.length > 0 ? { media: finalMedia } : {}),
      isNewSession,
    };
  }

  async generateImage(options: GenerateImageOptions): Promise<AskResponse> {
    return this.ask({
      prompt: options.prompt,
      files: options.files,
      session: options.session,
      mode: options.mode,
      tool: "image",
      alias: options.alias,
      saveImages: true,
      outputDir: options.outputDir,
      outputPath: options.outputPath,
      upscale2x: options.upscale2x ?? true,
      removeWatermark: options.removeWatermark ?? true,
      timeoutMs: options.timeoutMs,
    });
  }

  async generateMusic(options: GenerateMusicOptions): Promise<AskResponse> {
    return this.ask({
      prompt: options.prompt,
      files: options.files,
      session: options.session,
      mode: options.mode,
      tool: "music",
      alias: options.alias,
      saveMedia: true,
      includeVisualizerVideo: options.includeVisualizerVideo,
      outputDir: options.outputDir,
      outputPath: options.outputPath,
      timeoutMs: options.timeoutMs,
    });
  }

  async generateVideo(options: GenerateVideoOptions): Promise<AskResponse> {
    return this.ask({
      prompt: options.prompt,
      files: options.files,
      session: options.session,
      mode: options.mode,
      tool: "video",
      alias: options.alias,
      wait: options.wait ?? true,
      saveMedia: true,
      outputDir: options.outputDir,
      outputPath: options.outputPath,
      timeoutMs: options.timeoutMs,
    });
  }

  async detectWatermark(inputPath: string): Promise<WatermarkDetectResult> {
    return detectWatermark(inputPath);
  }

  async removeWatermark(
    inputPath: string,
    outputPath?: string,
  ): Promise<WatermarkRemoveResult> {
    return removeWatermark(inputPath, outputPath ?? inputPath);
  }

  async listNotebooks(): Promise<GeminiNotebook[]> {
    return this.withAutoRecovery((wiz) =>
      listNotebooks(this.http, wiz, this.schemaRegistry),
    );
  }

  async listGems(
    filter: "user" | "premade" | "all" = "all",
  ): Promise<GeminiGem[]> {
    return this.withAutoRecovery((wiz) =>
      listBots(this.http, wiz, this.schemaRegistry, { filter }),
    );
  }

  private async resolveGemId(idOrTitle: string): Promise<string> {
    const trimmed = idOrTitle.trim();
    if (!trimmed) {
      throw new Error("Gem identifier cannot be empty.");
    }
    const gems = await this.listGems("all").catch(() => [] as GeminiGem[]);
    const q = trimmed.toLowerCase();
    const byId = gems.find((g) => g.id.toLowerCase() === q);
    if (byId) return byId.id;
    const byTitle = gems.find((g) => g.title.toLowerCase() === q);
    if (byTitle) return byTitle.id;
    const partialTitle = gems.find((g) => g.title.toLowerCase().includes(q));
    if (partialTitle) return partialTitle.id;
    if (/^[0-9a-zA-Z_-]{8,}$/.test(trimmed)) {
      return trimmed;
    }
    const available = gems.map((g) => `${g.title} (${g.id})`).join(", ");
    throw new Error(
      `Unknown gem "${idOrTitle}".${available ? ` Available gems: ${available}` : ""}`,
    );
  }

  async listTasks(): Promise<GeminiTask[]> {
    return this.withAutoRecovery((wiz) =>
      listTasks(this.http, wiz, this.schemaRegistry),
    );
  }

  async getTask(taskId: string): Promise<GeminiTask | null> {
    return this.withAutoRecovery((wiz) =>
      getTask(this.http, wiz, this.schemaRegistry, taskId),
    );
  }

  async createTask(params: CreateTaskParams): Promise<GeminiTask | null> {
    return this.withAutoRecovery(
      (wiz) => createTask(this.http, wiz, this.schemaRegistry, params),
      { idempotent: false },
    );
  }

  async pauseTask(taskId: string): Promise<GeminiTask | null> {
    return this.withAutoRecovery((wiz) =>
      pauseTask(this.http, wiz, this.schemaRegistry, taskId),
    );
  }

  async resumeTask(taskId: string): Promise<GeminiTask | null> {
    return this.withAutoRecovery((wiz) =>
      resumeTask(this.http, wiz, this.schemaRegistry, taskId),
    );
  }

  async deleteTask(taskId: string): Promise<void> {
    return this.withAutoRecovery((wiz) =>
      deleteTask(this.http, wiz, this.schemaRegistry, taskId),
    );
  }

  async listMemories(): Promise<GeminiMemory[]> {
    return this.withAutoRecovery((wiz) =>
      listMemories(this.http, wiz, this.schemaRegistry),
    );
  }

  async deleteMemory(memoryId: string): Promise<void> {
    return this.withAutoRecovery((wiz) =>
      deleteMemory(this.http, wiz, this.schemaRegistry, memoryId),
    );
  }
}

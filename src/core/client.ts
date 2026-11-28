import {
  loginWithBrowser,
  BrowserLoginOptions,
} from "./auth/cdp-browser.js";
import {
  CookieStore,
  parseCookieImport,
  StoredCookie,
} from "./auth/cookie-store.js";
import { rotateGoogleCookies, RotateResult } from "./auth/rotate.js";
import {
  DesktopProfileInfo,
  getDataDir,
  readInstalledDesktopProfile,
} from "./config/paths.js";
import {
  AccountCapabilitiesData,
  AccountToolGroup,
  ConversationTurn,
  deleteRemoteConversation,
  fetchAvailableModes,
  fetchGxuBudget,
  fetchModeFeatureQuota,
  fetchUserStatusCapabilities,
  GeminiMode,
  GxuBudgetEntry,
  listConversationTurns,
  listRemoteConversations,
  RemoteConversation,
  renameRemoteConversation,
  searchRemoteConversations,
} from "./protocol/batchexecute.js";
import {
  GeneratedArtifact,
  GeneratedImage,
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

export interface MergedSessionItem {
  conversationId: string;
  title: string;
  updatedAt?: string;
  alias?: string;
  lastModeId?: string;
  turnCount?: number;
  source: "remote" | "local" | "both";
}

export interface AskOptions {
  prompt: string;
  session?: string; // conversationId or local alias; omit for a new session
  mode?: string; // modeId or alias (auto, fast, thinking, pro)
  thinkingLevel?: string | number; // low/standard, medium, high/extended, deep_think, or numeric ID
  tool?: string; // search, canvas, image, deep_research, guided_learning, video, music
  files?: string[]; // local file paths to upload & attach
  systemInstruction?: string;
  alias?: string;
  includeThoughts?: boolean;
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
  answer: string;
  thoughts?: string;
  artifacts: GeneratedArtifact[];
  images?: GeneratedImage[];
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
  private modesCache: GeminiMode[] | null = null;

  constructor(private readonly accountIndex = 0) {
    this.cookieStore = new CookieStore();
    this.http = new BrowserHttpClient(this.cookieStore);
    this.schemaRegistry = new SchemaRegistry();
    this.localSessions = new LocalSessionStore();
  }

  private async ensureBootstrap(force = false): Promise<WizBootstrapData> {
    if (this.wizCache && !force) return this.wizCache;
    const summary = this.cookieStore.summarize();
    if (!summary.hasPsid || !summary.hasSapisid) {
      throw new AuthRequiredError(
        `Missing Google session cookies (${summary.missingRecommended.join(", ")}). Run \`gemini-assistant auth login\` or \`auth import\`.`,
      );
    }
    const wiz = await fetchWizBootstrap(this.http, this.accountIndex);
    this.wizCache = wiz;
    await this.schemaRegistry.syncForBootstrap(this.http, wiz);
    return wiz;
  }

  private async withAutoRecovery<T>(fn: (wiz: WizBootstrapData) => Promise<T>): Promise<T> {
    let wiz = await this.ensureBootstrap();
    try {
      return await fn(wiz);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        // Attempt cookie rotation + re-bootstrap once before failing.
        try {
          await rotateGoogleCookies(this.cookieStore, this.http);
          wiz = await this.ensureBootstrap(true);
          return await fn(wiz);
        } catch {
          throw err;
        }
      }
      // If an RPC ID changed mid-deploy, force-sync schema from bundle once.
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("No wrb.fr frame") || msg.includes("HTTP 400")) {
        wiz = await this.ensureBootstrap(true);
        await this.schemaRegistry.syncForBootstrap(this.http, wiz, { force: true });
        return await fn(wiz);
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
    this.wizCache = null;
    this.modesCache = null;
    return this.cookieStore.summarize();
  }

  importCookies(rawInput: string): ReturnType<CookieStore["summarize"]> {
    const parsed: StoredCookie[] = parseCookieImport(rawInput);
    if (parsed.length === 0) {
      throw new Error("No valid cookies found in input.");
    }
    this.cookieStore.upsertMany(parsed);
    this.cookieStore.save();
    this.wizCache = null;
    this.modesCache = null;
    return this.cookieStore.summarize();
  }

  logout(): void {
    this.cookieStore.clear();
    this.wizCache = null;
    this.modesCache = null;
  }

  async rotateCookies(): Promise<RotateResult> {
    const res = await rotateGoogleCookies(this.cookieStore, this.http);
    this.wizCache = null;
    return res;
  }

  async syncSchema(force = true): Promise<GeminiSchema> {
    const wiz = await this.ensureBootstrap(true);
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
    if (forceRefresh || !this.modesCache) {
      this.modesCache = status.modes;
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
    if (this.modesCache && !forceRefresh) return this.modesCache;
    const modes = await this.withAutoRecovery((wiz) =>
      fetchAvailableModes(this.http, wiz, this.schemaRegistry),
    );
    this.modesCache = modes;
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
      return auto
        ? { id: auto.id, name: auto.name, detail: auto }
        : { id: "8c46e95b1a07cecc", name: "Auto" };
    }

    const q = modeInput.trim().toLowerCase();
    const exact = modes.find(
      (m) =>
        m.id.toLowerCase() === q ||
        m.name.toLowerCase() === q ||
        m.aliases.includes(q),
    );
    if (exact) return { id: exact.id, name: exact.name, detail: exact };

    const partial = modes.find(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.description?.toLowerCase().includes(q) ?? false),
    );
    if (partial) return { id: partial.id, name: partial.name, detail: partial };

    // Allow passing an explicit/new modeId directly even if not in cached list.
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

    if (source === "all" && !options.cursor) {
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
      }
    }

    return { sessions: merged, nextCursor: remote.nextCursor };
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

  async searchSessions(query: string): Promise<RemoteConversation[]> {
    return this.withAutoRecovery((wiz) =>
      searchRemoteConversations(this.http, wiz, this.schemaRegistry, query),
    );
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

    // If continuing a conversation created on Web/Mobile/Desktop app that is
    // not yet in our local store, look up its latest turn cursor from the server.
    if (targetConversationId && (!parentResponseId || !parentChoiceId)) {
      const history = await this.getSession(targetConversationId, { limit: 5 });
      const lastTurn = history.turns.at(-1);
      if (lastTurn) {
        parentResponseId = lastTurn.responseId;
        parentChoiceId = lastTurn.choiceId;
        inheritedModeId = inheritedModeId ?? lastTurn.modeId;
      }
    }

    const resolvedMode = await this.resolveMode(
      options.mode ?? inheritedModeId,
    );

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
      if (supported && supported.length > 0 && !supported.some((t) => t.id === id)) {
        const list = supported.map((t) => `${t.title} (${t.id})`).join(", ");
        throw new Error(
          `Thinking level ${id} is not supported for mode "${resolvedMode.name}". Supported: ${list}.`,
        );
      } else if (supported && supported.length === 0) {
        throw new Error(
          `Mode "${resolvedMode.name}" does not support selecting a thinkingLevel.`,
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

    const effectivePrompt = options.systemInstruction
      ? `[System Instruction]\n${options.systemInstruction.trim()}\n\n[User Request]\n${options.prompt}`
      : options.prompt;

    const uploadedAttachments: UploadedAttachment[] = [];
    if (options.files && options.files.length > 0) {
      await this.withAutoRecovery(async (wiz) => {
        uploadedAttachments.length = 0;
        for (const f of options.files!) {
          uploadedAttachments.push(await uploadLocalFile(this.http, wiz, f));
        }
      });
    }

    const result: ProcessSessionResult = await this.withAutoRecovery((wiz) =>
      runStreamGenerateTurn(this.http, this.cookieStore, wiz, {
        prompt: effectivePrompt,
        modeId: resolvedMode.id,
        modeCategory: resolvedMode.detail?.modeCategory,
        thinkingLevel: resolvedThinkingLevel,
        featureModeIds: resolvedTool ? [resolvedTool.featureModeId] : undefined,
        attachments:
          uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
        conversationId: targetConversationId,
        responseId: parentResponseId,
        choiceId: parentChoiceId,
        locale: wiz.locale,
      }),
    );

    const finalConversationId =
      result.conversationId || targetConversationId || "";
    if (!finalConversationId) {
      throw new Error("Server did not return a conversationId.");
    }

    const saved = await this.localSessions.recordTurn({
      conversationId: finalConversationId,
      responseId: result.responseId,
      choiceId: result.choiceId,
      modeId: resolvedMode.id,
      alias: options.alias,
      title: existingLocal?.title ?? options.prompt.slice(0, 60),
    });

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
      answer: result.text,
      thoughts: options.includeThoughts ? result.thoughts : undefined,
      artifacts: result.artifacts,
      ...(result.images ? { images: result.images } : {}),
      isNewSession,
    };
  }
}

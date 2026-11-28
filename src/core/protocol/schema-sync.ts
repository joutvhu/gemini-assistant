import fs from "node:fs";
import path from "node:path";
import { getSchemaCachePath } from "../config/paths.js";
import { BrowserHttpClient } from "../transport/http-client.js";
import { WizBootstrapData } from "./wiz-bootstrap.js";

export interface GeminiEnums {
  featureModes: Record<string, number>;
  thinkingLevels: Record<string, number>;
  modeCategories: Record<string, number>;
}

export interface GeminiSchema {
  buildLabel: string;
  syncedAt: string;
  source: "baseline" | "bundle-sync";
  rpcids: Record<string, string>;
  processSessionPath: string;
  waaApiKey?: string;
  enums?: GeminiEnums;
}

/**
 * Verified baseline RPC IDs extracted from live BardChatUi JS bundle.
 * SchemaSync overrides/extends these automatically whenever `cfb2h` changes.
 */
export const BASELINE_RPCIDS: Record<string, string> = {
  GetUserStatus: "otAQ7b",
  ListConversations: "MaZiqc",
  ListConversationTurns: "hNvQHb",
  GetConversationTurn: "EqPOKe",
  UpdateConversation: "MUAZcd",
  DeleteConversation: "GzXR5e",
  BatchDeleteConversations: "BU8M4c",
  BatchPinConversations: "YRqng",
  SearchConversations: "qNCTkf",
  AbortGeneration: "NkpXw",
  StreamGenerate: "RxAFq",
  ListBots: "CNgdBe",
  CheckQuota: "aPya6c",
  CheckGxuBudget: "MyzX6c",
  CheckModeFeatureQuota: "VxUbXb",
  ProcessFile: "LbusCb",
  DownloadGeneratedImage: "c8o8Fe",
  ListNotebooks: "NXpLKc",
  GetMentionableTools: "cYRIkd",
  CreateSharedConversation: "fuVx7",
};

export const BASELINE_ENUMS: GeminiEnums = {
  featureModes: {
    FEATURE_MODE_UNSPECIFIED: 0,
    FEATURE_MODE_DEEP_RESEARCH: 1,
    FEATURE_MODE_IMMERSIVE_COMPOSER: 2,
    FEATURE_MODE_VIDEO_GENERATION: 11,
    FEATURE_MODE_GOOGLE_SEARCH: 13,
    FEATURE_MODE_IMAGE_GENERATION: 14,
    FEATURE_MODE_MUSIC_GENERATION: 21,
    FEATURE_MODE_LEARNING: 24,
  },
  thinkingLevels: {
    THINKING_LEVEL_UNSPECIFIED: 0,
    THINKING_LEVEL_STANDARD: 1,
    THINKING_LEVEL_EXTENDED: 2,
    THINKING_LEVEL_DEEP_THINK: 3,
    THINKING_LEVEL_MEDIUM: 4,
  },
  modeCategories: {
    MODE_CATEGORY_UNSPECIFIED: 0,
    MODE_CATEGORY_FAST: 1,
    MODE_CATEGORY_THINKING: 2,
    MODE_CATEGORY_PRO: 3,
    MODE_CATEGORY_AUTO: 4,
    MODE_CATEGORY_FAST_DYNAMIC_THINKING: 5,
    MODE_CATEGORY_FLASH_LITE: 6,
    MODE_CATEGORY_FLASH_PLUS: 7,
    MODE_CATEGORY_ULTRA: 8,
  },
};

export function extractEnumsFromBundle(jsText: string): Partial<GeminiEnums> {
  const out: Partial<GeminiEnums> = {};

  // 1. assistant.lamda.FeatureMode descriptor JSON: '[null,[["FEATURE_MODE_...",1],...]]'
  const fmIdx = jsText.indexOf('"assistant.lamda.FeatureMode"');
  if (fmIdx !== -1) {
    const slice = jsText.slice(fmIdx, fmIdx + 2500);
    const fmMap: Record<string, number> = {};
    for (const m of slice.matchAll(/\["(FEATURE_MODE_[A-Z0-9_]+)",(\d+)/g)) {
      fmMap[m[1]] = Number(m[2]);
    }
    if (Object.keys(fmMap).length > 0) out.featureModes = fmMap;
  }

  // 2. THINKING_LEVEL_* map
  const tlMatch = jsText.match(/\{THINKING_LEVEL_UNSPECIFIED:0[^}]+\}/);
  if (tlMatch) {
    const tlMap: Record<string, number> = {};
    for (const m of tlMatch[0].matchAll(/(THINKING_LEVEL_[A-Z0-9_]+):(\d+)/g)) {
      tlMap[m[1]] = Number(m[2]);
    }
    if (Object.keys(tlMap).length > 0) out.thinkingLevels = tlMap;
  }

  // 3. MODE_CATEGORY_* map
  const mcMatch = jsText.match(/\{MODE_CATEGORY_[A-Z0-9_]+:\d+[^}]+\}/);
  if (mcMatch) {
    const mcMap: Record<string, number> = {};
    for (const m of mcMatch[0].matchAll(/(MODE_CATEGORY_[A-Z0-9_]+):(\d+)/g)) {
      mcMap[m[1]] = Number(m[2]);
    }
    if (Object.keys(mcMap).length > 0) out.modeCategories = mcMap;
  }

  return out;
}

export function extractRpcIdsFromBundle(jsText: string): Record<string, string> {
  const out: Record<string, string> = {};
  const regex =
    /\{kc:"([A-Za-z0-9_]+)",rc:[^}]*?\/BardFrontendService\.([A-Za-z0-9_]+)[^}]*\}/g;
  for (const match of jsText.matchAll(regex)) {
    const rpcid = match[1];
    const method = match[2];
    if (rpcid && method) {
      out[method] = rpcid;
    }
  }
  return out;
}

export function extractProcessSessionPathFromBundle(jsText: string): string | null {
  const m = jsText.match(/`\$\{[a-zA-Z0-9_.]+\}(\/v\d+\/processSession)`/);
  return m ? m[1] : null;
}

export function extractWaaApiKeyFromBundle(jsText: string): string | null {
  const idx = jsText.indexOf("https://waa-pa.clients6.google.com");
  if (idx === -1) return null;
  const slice = jsText.slice(Math.max(0, idx - 250), idx + 250);
  const keys = slice.match(/AIza[0-9A-Za-z_-]{20,}/g);
  return keys?.[keys.length - 1] ?? null;
}

function readCachedSchema(cachePath = getSchemaCachePath()): GeminiSchema | null {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8")) as GeminiSchema;
    if (parsed && parsed.buildLabel && parsed.rpcids) return parsed;
    return null;
  } catch {
    return null;
  }
}

function writeCachedSchema(
  schema: GeminiSchema,
  cachePath = getSchemaCachePath(),
): void {
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  const tmp = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(schema, null, 2), "utf8");
  fs.renameSync(tmp, cachePath);
}

const FEATURE_TOOL_ALIASES: Record<string, string> = {
  deep_research: "FEATURE_MODE_DEEP_RESEARCH",
  deepresearch: "FEATURE_MODE_DEEP_RESEARCH",
  research: "FEATURE_MODE_DEEP_RESEARCH",
  canvas: "FEATURE_MODE_IMMERSIVE_COMPOSER",
  immersive: "FEATURE_MODE_IMMERSIVE_COMPOSER",
  video: "FEATURE_MODE_VIDEO_GENERATION",
  veo: "FEATURE_MODE_VIDEO_GENERATION",
  search: "FEATURE_MODE_GOOGLE_SEARCH",
  google_search: "FEATURE_MODE_GOOGLE_SEARCH",
  image: "FEATURE_MODE_IMAGE_GENERATION",
  imagen: "FEATURE_MODE_IMAGE_GENERATION",
  music: "FEATURE_MODE_MUSIC_GENERATION",
  guided_learning: "FEATURE_MODE_LEARNING",
  learning: "FEATURE_MODE_LEARNING",
};

const THINKING_LEVEL_ALIASES: Record<string, string> = {
  low: "THINKING_LEVEL_STANDARD",
  standard: "THINKING_LEVEL_STANDARD",
  thap: "THINKING_LEVEL_STANDARD",
  medium: "THINKING_LEVEL_MEDIUM",
  med: "THINKING_LEVEL_MEDIUM",
  trung_binh: "THINKING_LEVEL_MEDIUM",
  high: "THINKING_LEVEL_EXTENDED",
  extended: "THINKING_LEVEL_EXTENDED",
  cao: "THINKING_LEVEL_EXTENDED",
  deep: "THINKING_LEVEL_DEEP_THINK",
  deep_think: "THINKING_LEVEL_DEEP_THINK",
};

export class SchemaRegistry {
  private current: GeminiSchema;

  constructor(private readonly cachePath = getSchemaCachePath()) {
    this.current = readCachedSchema(cachePath) ?? {
      buildLabel: "",
      syncedAt: new Date(0).toISOString(),
      source: "baseline",
      rpcids: { ...BASELINE_RPCIDS },
      processSessionPath: "/v1/processSession",
      enums: {
        featureModes: { ...BASELINE_ENUMS.featureModes },
        thinkingLevels: { ...BASELINE_ENUMS.thinkingLevels },
        modeCategories: { ...BASELINE_ENUMS.modeCategories },
      },
    };
  }

  getSchema(): GeminiSchema {
    return this.current;
  }

  getEnums(): GeminiEnums {
    return {
      featureModes: {
        ...BASELINE_ENUMS.featureModes,
        ...this.current.enums?.featureModes,
      },
      thinkingLevels: {
        ...BASELINE_ENUMS.thinkingLevels,
        ...this.current.enums?.thinkingLevels,
      },
      modeCategories: {
        ...BASELINE_ENUMS.modeCategories,
        ...this.current.enums?.modeCategories,
      },
    };
  }

  getFeatureModeId(input: string): number | undefined {
    const norm = input.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const enums = this.getEnums().featureModes;
    const enumKey =
      FEATURE_TOOL_ALIASES[norm] ??
      (norm.startsWith("feature_mode_")
        ? norm.toUpperCase()
        : `FEATURE_MODE_${norm.toUpperCase()}`);
    return enums[enumKey];
  }

  getThinkingLevelId(input: string | number): number | undefined {
    if (typeof input === "number") return input;
    const raw = input.trim();
    if (/^\d+$/.test(raw)) return Number.parseInt(raw, 10);
    const norm = raw
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    const enums = this.getEnums().thinkingLevels;
    const enumKey =
      THINKING_LEVEL_ALIASES[norm] ??
      (norm.startsWith("thinking_level_")
        ? norm.toUpperCase()
        : `THINKING_LEVEL_${norm.toUpperCase()}`);
    return enums[enumKey];
  }

  getRpcId(methodName: keyof typeof BASELINE_RPCIDS | string): string {
    return this.current.rpcids[methodName] ?? BASELINE_RPCIDS[methodName] ?? methodName;
  }

  async syncForBootstrap(
    http: BrowserHttpClient,
    wiz: WizBootstrapData,
    options: { force?: boolean } = {},
  ): Promise<GeminiSchema> {
    if (
      !options.force &&
      this.current.buildLabel === wiz.buildLabel &&
      Object.keys(this.current.rpcids).length >= Object.keys(BASELINE_RPCIDS).length &&
      this.current.enums?.featureModes
    ) {
      return this.current;
    }

    // Prioritize the main application bundle (`m=vLefie` or similar large module).
    const orderedUrls = [...wiz.bundleUrls].sort((a, b) => {
      const aScore = a.includes("m=vLefie") ? 0 : a.includes("m=_b") ? 2 : 1;
      const bScore = b.includes("m=vLefie") ? 0 : b.includes("m=_b") ? 2 : 1;
      return aScore - bScore;
    });

    const discoveredRpcids: Record<string, string> = {};
    const discoveredEnums: Partial<GeminiEnums> = {};
    let processSessionPath = "/v1/processSession";
    let waaApiKey = this.current.waaApiKey;

    for (const url of orderedUrls.slice(0, 3)) {
      try {
        const res = await http.request(url, {
          method: "GET",
          headers: { accept: "*/*" },
          timeoutMs: 30_000,
        });
        if (!res.ok) continue;
        const js = await res.text();
        Object.assign(discoveredRpcids, extractRpcIdsFromBundle(js));
        const enums = extractEnumsFromBundle(js);
        if (enums.featureModes) discoveredEnums.featureModes = enums.featureModes;
        if (enums.thinkingLevels) discoveredEnums.thinkingLevels = enums.thinkingLevels;
        if (enums.modeCategories) discoveredEnums.modeCategories = enums.modeCategories;
        const psPath = extractProcessSessionPathFromBundle(js);
        if (psPath) processSessionPath = psPath;
        const waa = extractWaaApiKeyFromBundle(js);
        if (waa) waaApiKey = waa;
        if (
          Object.keys(discoveredRpcids).length >= 10 &&
          discoveredEnums.featureModes
        ) {
          break;
        }
      } catch {
        // continue to next bundle url
      }
    }

    const synced: GeminiSchema = {
      buildLabel: wiz.buildLabel,
      syncedAt: new Date().toISOString(),
      source: Object.keys(discoveredRpcids).length > 0 ? "bundle-sync" : "baseline",
      rpcids: {
        ...BASELINE_RPCIDS,
        ...discoveredRpcids,
      },
      processSessionPath,
      waaApiKey,
      enums: {
        featureModes: {
          ...BASELINE_ENUMS.featureModes,
          ...discoveredEnums.featureModes,
        },
        thinkingLevels: {
          ...BASELINE_ENUMS.thinkingLevels,
          ...discoveredEnums.thinkingLevels,
        },
        modeCategories: {
          ...BASELINE_ENUMS.modeCategories,
          ...discoveredEnums.modeCategories,
        },
      },
    };

    this.current = synced;
    writeCachedSchema(synced, this.cachePath);
    return synced;
  }
}

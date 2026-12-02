import fs from "node:fs";
import path from "node:path";
import { getSchemaCachePath, getSchemaOverridesPath } from "../config/paths.js";
import { BrowserHttpClient } from "../transport/http-client.js";
import type { WizBootstrapData } from "./wiz-bootstrap.js";

export interface GeminiEnums {
  featureModes: Record<string, number>;
  thinkingLevels: Record<string, number>;
  modeCategories: Record<string, number>;
}

export interface Ext525001261FieldMap {
  requestSource: number;
  modeId: number;
  locale: number;
  isTemporaryChat: number;
  clientCapabilities: number;
  modeCategory: number;
  thinkingLevel: number;
  hub: number;
  buildLabelContainer: number;
  modeVariantId: number;
  routingVariantId: number;
  timezone: number;
}

export interface StreamGenerateReqFieldMap {
  projectId: number;
  featureMode: number;
  featureModes: number;
  requestedModeCategory: number;
  thinkingLevel: number;
}

export interface UserStatusFieldMap {
  /** 1-based proto field numbers (0-based array index = field - 1) */
  modesList: number;
  accountCapabilities: number;
  tools: number;
  policyRoot: number;
}

export interface ProtocolSchemaMap {
  ext525001261: Ext525001261FieldMap;
  streamGenerateReq: StreamGenerateReqFieldMap;
  userStatus: UserStatusFieldMap;
}

export interface WizKeyMap {
  at: string;
  buildLabel: string;
  fSid: string;
  apiKey: string;
  serverToken: string;
  paBaseUrl: string;
  uploadUrl: string;
  pushId: string;
  clientPctx: string;
  locale: string;
  gaiaId: string;
}

export interface SchemaOverrides {
  rpcids?: Record<string, string>;
  wizKeys?: Partial<WizKeyMap>;
  processSessionPath?: string;
  waaApiKey?: string;
  enums?: Partial<GeminiEnums>;
  protocol?: {
    ext525001261?: Partial<Ext525001261FieldMap>;
    streamGenerateReq?: Partial<StreamGenerateReqFieldMap>;
    userStatus?: Partial<UserStatusFieldMap>;
  };
}

export interface GeminiSchema {
  buildLabel: string;
  syncedAt: string;
  source: "baseline" | "bundle-sync";
  rpcids: Record<string, string>;
  wizKeys?: WizKeyMap;
  processSessionPath: string;
  waaApiKey?: string;
  enums?: GeminiEnums;
  protocol?: ProtocolSchemaMap;
}

export const BASELINE_WIZ_KEYS: WizKeyMap = {
  at: "SNlM0e",
  buildLabel: "cfb2h",
  fSid: "FdrFJe",
  apiKey: "d2zJAe",
  serverToken: "PI9WOb",
  paBaseUrl: "GK6dn",
  uploadUrl: "h1eoVe",
  pushId: "qKIAYe",
  clientPctx: "Ylro7b",
  locale: "TuX5cc",
  gaiaId: "S06Grb",
};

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
  GetBot: "HcT8bb",
  CheckQuota: "aPya6c",
  CheckGxuBudget: "MyzX6c",
  CheckModeFeatureQuota: "VxUbXb",
  ProcessFile: "LbusCb",
  DownloadGeneratedImage: "c8o8Fe",
  ListNotebooks: "NXpLKc",
  CreateGbhNotebook: "jNXHJc",
  RefreshGbhNotebook: "k6NWcb",
  CreateNotebookSource: "ko3zcd",
  DeleteNotebookSource: "AptDmf",
  RefreshNotebookSource: "jTSm7c",
  GetMentionableTools: "cYRIkd",
  CreateSharedConversation: "fuVx7",
  ConfirmTask: "ttdQDb",
  CreateTask: "Jba3ib",
  DeleteTask: "Q4Gw3c",
  GetAllTasks: "XPSWpd",
  GetTask: "kwDCne",
  GetTasksInConversation: "qWymEb",
  MarkTasksAsRead: "k81mDb",
  PauseTask: "DH63Df",
  ResumeTask: "uFEB7",
  UpdateTask: "HRoTod",
  ListMemories: "ZKcapf",
  DeleteMemory: "Ok9j9b",
  ListArtifactVersions: "VNbbrc",
  GetArtifactVersion: "vCj0tc",
  ListImports: "jbw8Gc",
};

export const BASELINE_ENUMS: GeminiEnums = {
  featureModes: {
    FEATURE_MODE_UNSPECIFIED: 0,
    FEATURE_MODE_DEEP_RESEARCH: 1,
    FEATURE_MODE_IMMERSIVE_COMPOSER: 2,
    FEATURE_MODE_CREATE_EMPTY_DOCUMENT: 3,
    FEATURE_MODE_CREATE_EMPTY_CODE: 4,
    FEATURE_MODE_CREATE_TIMELINE: 5,
    FEATURE_MODE_CREATE_MIND_MAP: 6,
    FEATURE_MODE_CREATE_DATA_DASHBOARD: 7,
    FEATURE_MODE_CREATE_PRESENTATION: 8,
    FEATURE_MODE_CREATE_FLASH_CARDS: 9,
    FEATURE_MODE_CREATE_QUIZ: 10,
    FEATURE_MODE_VIDEO_GENERATION: 11,
    FEATURE_MODE_GOOGLE_SEARCH: 13,
    FEATURE_MODE_IMAGE_GENERATION: 14,
    FEATURE_MODE_CREATE_STORYBOOK: 15,
    FEATURE_MODE_CREATE_INFOGRAPHIC: 18,
    FEATURE_MODE_CREATE_WEB_PAGE: 19,
    FEATURE_MODE_MUSIC_GENERATION: 21,
    FEATURE_MODE_LEARNING: 24,
    FEATURE_MODE_JANUS_TASKS: 37,
    FEATURE_MODE_SLIDES_GEN: 53,
    FEATURE_MODE_IMMERSIVE_CODE_GEN: 55,
    FEATURE_MODE_IMMERSIVE_DOCUMENT_GEN: 56,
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

export const BASELINE_PROTOCOL: ProtocolSchemaMap = {
  ext525001261: {
    requestSource: 1,
    modeId: 5,
    locale: 7,
    isTemporaryChat: 8,
    clientCapabilities: 9,
    modeCategory: 15,
    thinkingLevel: 16,
    hub: 17,
    buildLabelContainer: 18,
    modeVariantId: 25,
    routingVariantId: 26,
    timezone: 28,
  },
  streamGenerateReq: {
    projectId: 20,
    featureMode: 50,
    featureModes: 56,
    requestedModeCategory: 80,
    thinkingLevel: 81,
  },
  userStatus: {
    modesList: 16,
    accountCapabilities: 18,
    tools: 20,
    policyRoot: 25,
  },
};

function extractBalancedBracket(source: string, startIdx: number): string | null {
  let depth = 0;
  let inString = false;
  let quote = "";
  let escaped = false;
  for (let i = startIdx; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) inString = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
    } else if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) return source.slice(startIdx, i + 1);
    }
  }
  return null;
}

export function extractEnumsFromBundle(jsText: string): Partial<GeminiEnums> {
  const out: Partial<GeminiEnums> = {};

  // 1. assistant.lamda.FeatureMode descriptor JSON: '[null,[["FEATURE_MODE_...",1],...]]'
  const fmIdx = jsText.indexOf('"assistant.lamda.FeatureMode"');
  if (fmIdx !== -1) {
    const arrStart = jsText.indexOf("[", fmIdx);
    const balanced =
      arrStart !== -1 ? extractBalancedBracket(jsText, arrStart) : null;
    const slice = balanced ?? jsText.slice(fmIdx, fmIdx + 12_000);
    const fmMap: Record<string, number> = {};
    for (const m of slice.matchAll(/\["(FEATURE_MODE_[A-Z0-9_]+)",(\d+)/g)) {
      fmMap[m[1]] = Number(m[2]);
    }
    if (Object.keys(fmMap).length > 0) out.featureModes = fmMap;
  }

  // 2. THINKING_LEVEL_* map (object literal or switch)
  const tlMatch = jsText.match(/\{THINKING_LEVEL_UNSPECIFIED:0[^}]+\}/);
  if (tlMatch) {
    const tlMap: Record<string, number> = {};
    for (const m of tlMatch[0].matchAll(/(THINKING_LEVEL_[A-Z0-9_]+):(\d+)/g)) {
      tlMap[m[1]] = Number(m[2]);
    }
    if (Object.keys(tlMap).length > 0) out.thinkingLevels = tlMap;
  }

  // 3. MODE_CATEGORY_* map (prefer Object.entries({MODE_CATEGORY_UNSPECIFIED:0,...}))
  const mcMatch =
    jsText.match(/\{MODE_CATEGORY_UNSPECIFIED:0[^}]+\}/) ??
    jsText.match(/\{MODE_CATEGORY_[A-Z0-9_]+:\d+[^}]+\}/);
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
  // Anchor on literal "/BardFrontendService.<MethodName>" inside RPC descriptor objects
  // regardless of minified property names (historically kc / rc).
  const anchorRegex = /\/BardFrontendService\.([A-Za-z0-9_]+)/g;
  for (const match of jsText.matchAll(anchorRegex)) {
    const method = match[1];
    if (!method) continue;
    const idx = match.index ?? -1;
    if (idx === -1) continue;
    const windowStart = Math.max(0, idx - 180);
    const before = jsText.slice(windowStart, idx);
    const objStart = before.lastIndexOf("{");
    if (objStart === -1) continue;
    const snippet = jsText.slice(windowStart + objStart, Math.min(jsText.length, idx + 80));
    const rpcMatch =
      snippet.match(/\bkc:"([A-Za-z0-9_]{4,10})"/) ??
      snippet.match(/[a-zA-Z0-9_$]+:"([A-Za-z0-9_]{5,8})",[a-zA-Z0-9_$]+:/);
    if (rpcMatch?.[1]) {
      out[method] = rpcMatch[1];
    }
  }
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveSetterFieldNumber(jsText: string, fnName: string): number | undefined {
  const m = jsText.match(
    new RegExp(
      `${escapeRegExp(fnName)}=function\\([a-z],[a-z]\\)\\{return _\\.[a-zA-Z0-9_$]+\\([a-z],(\\d+),[a-z]\\)\\}`,
    ),
  );
  return m ? Number(m[1]) : undefined;
}

function isLikelyWizKey(k: string | undefined): k is string {
  return Boolean(k && /^[A-Za-z0-9_]{4,16}$/.test(k));
}

export function extractWizKeysFromBundle(jsText: string): Partial<WizKeyMap> {
  const out: Partial<WizKeyMap> = {};

  // 1. at (SNlM0e) & gaiaId (S06Grb) via XSRF configurator call: .configure(_.Ti(_.ve("SNlM0e")),_.Ti(_.ve("S06Grb")))
  const cfgMatch = jsText.match(
    /\.configure\(_\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\)\),_\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\)\)\)/,
  );
  if (
    cfgMatch &&
    isLikelyWizKey(cfgMatch[1]) &&
    isLikelyWizKey(cfgMatch[2]) &&
    cfgMatch[1] !== cfgMatch[2]
  ) {
    out.at = cfgMatch[1];
    out.gaiaId = cfgMatch[2];
  }

  // 2. buildLabel (cfb2h) via class setting URL param "bl" or ext525001261 c("<key>")
  const blClassMatch = jsText.match(
    /([a-zA-Z0-9_$]+)=class extends _\.[a-zA-Z0-9_$]+\{constructor\(a\)\{super\(\);this\.buildLabel=a\}[a-zA-Z0-9_$]+\(a\)\{this\.buildLabel&&a\.setParam\("bl",this\.buildLabel\)\}\}/,
  );
  if (blClassMatch) {
    const cls = escapeRegExp(blClassMatch[1]);
    const blInitMatch = jsText.match(
      new RegExp(
        `([a-zA-Z0-9_$]+)=_\\.[a-zA-Z0-9_$]+\\(_\\.[a-zA-Z0-9_$]+\\("([A-Za-z0-9_]+)"\\)\\);\\1&&[a-zA-Z0-9_$]+\\.[a-zA-Z0-9_$]+\\(new ${cls}\\(\\1\\)\\)`,
      ),
    );
    if (blInitMatch) out.buildLabel = blInitMatch[2];
  }
  if (!out.buildLabel) {
    const kicIdx = jsText.indexOf("b.modeVariantId)");
    if (kicIdx !== -1) {
      const slice = jsText.slice(
        Math.max(0, kicIdx - 200),
        Math.min(jsText.length, kicIdx + 800),
      );
      const blHeaderMatch = slice.match(
        /b\.hub\)[\s\S]{0,200}?([a-zA-Z0-9_$]+)=_\.[a-zA-Z0-9_$]+\(\1\("([A-Za-z0-9_]+)"\),""\)/,
      );
      if (blHeaderMatch) out.buildLabel = blHeaderMatch[2];
    }
  }

  // 3. fSid (FdrFJe) via class setting URL param "f.sid"
  const fSidMatch = jsText.match(
    /constructor\(\)\{var a=_\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\)\);super\(\);this\.[a-zA-Z0-9_$]+=a\}[a-zA-Z0-9_$]+\(a\)\{this\.[a-zA-Z0-9_$]+&&a\.setParam\("f\.sid",/,
  );
  if (fSidMatch) out.fSid = fSidMatch[1];

  // 4. paBaseUrl (GK6dn) & apiKey (d2zJAe) via RPC config class
  const paApiMatch = jsText.match(
    /class\{constructor\(\)\{_\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\);this\.[a-zA-Z0-9_$]+=_\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\),""\);this\.[a-zA-Z0-9_$]+=_\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\),""\)\}\}/,
  );
  if (paApiMatch) {
    out.paBaseUrl = paApiMatch[1];
    out.apiKey = paApiMatch[2];
  }

  // 5. serverToken (PI9WOb) via X-Server-Token header
  const serverTokMatch = jsText.match(
    /\([a-z]=_\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\),""\)\)&&\([a-z]\["X-Server-Token"\]=[a-z]\)/,
  );
  if (serverTokMatch) out.serverToken = serverTokMatch[1];

  // 6. uploadUrl (h1eoVe) via Scotty fallback URL literal
  const uploadMatch = jsText.match(
    /_\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\),"https:\/\/push\.clients6\.google\.com\/upload\/"\)/,
  );
  if (uploadMatch) out.uploadUrl = uploadMatch[1];

  // 7. pushId (qKIAYe) & clientPctx (Ylro7b) via Scotty upload headers
  const uploadHdrMatch = jsText.match(
    /([a-zA-Z0-9_$]+)=_\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\)\),([a-zA-Z0-9_$]+)=_\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\)\);[a-zA-Z0-9_$]+=\{"Push-ID":\1,"X-Tenant-Id":"bard-storage","X-Client-Pctx":\3\}/,
  );
  if (uploadHdrMatch) {
    out.pushId = uploadHdrMatch[2];
    out.clientPctx = uploadHdrMatch[4];
  }

  // 8. locale (TuX5cc) via get languageCode()
  const localeMatch = jsText.match(
    /get languageCode\(\)\{return _\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\),"en"\)\}/,
  );
  if (localeMatch) out.locale = localeMatch[1];

  return out;
}

export function extractProtocolFromBundle(jsText: string): Partial<ProtocolSchemaMap> {
  const out: Partial<ProtocolSchemaMap> = {};
  const wizKeys = extractWizKeysFromBundle(jsText);
  const blKey = wizKeys.buildLabel ?? BASELINE_WIZ_KEYS.buildLabel;

  // 1. x-goog-ext-525001261-bin builder (anchored on unobfuscated keys modeId/modeVariantId/thinkingLevel/buildLabel)
  const kicIdx = jsText.indexOf("b.modeVariantId)");
  if (kicIdx !== -1) {
    const slice = jsText.slice(Math.max(0, kicIdx - 1200), Math.min(jsText.length, kicIdx + 800));
    const ext: Partial<Ext525001261FieldMap> = {};

    const modeIdFn = slice.match(/b\.modeId\)\s*&&\s*([a-zA-Z0-9_$.]+)\(a,b\.modeId\)/)?.[1];
    if (modeIdFn) {
      const f = resolveSetterFieldNumber(jsText, modeIdFn);
      if (f) ext.modeId = f;
    }

    const tmpFn = slice.match(/b\.isTemporaryChat\)!==void 0\s*&&\s*([a-zA-Z0-9_$.]+)\(a,b\.isTemporaryChat\)/)?.[1];
    if (tmpFn) {
      const f = resolveSetterFieldNumber(jsText, tmpFn);
      if (f) ext.isTemporaryChat = f;
    }

    const modeCatFn = slice.match(/b==null\?void 0:b\.modeCategory\)[\s\S]{0,140}?([a-zA-Z0-9_$.]+)\(a,q\)/)?.[1];
    if (modeCatFn) {
      const f = resolveSetterFieldNumber(jsText, modeCatFn);
      if (f) ext.modeCategory = f;
    }

    const tlMatch = slice.match(/b==null\?void 0:b\.thinkingLevel\),q!==void 0&&_\.[a-zA-Z0-9_$]+\(a,(\d+),q\)/);
    if (tlMatch) ext.thinkingLevel = Number(tlMatch[1]);

    const mvMatch = slice.match(/b\.modeVariantId\)\s*&&\s*_\.[a-zA-Z0-9_$]+\(a,(\d+),b\.modeVariantId\)/);
    if (mvMatch) ext.modeVariantId = Number(mvMatch[1]);

    const rvMatch = slice.match(/b\.routingVariantId\)\s*&&\s*_\.[a-zA-Z0-9_$]+\(a,(\d+),b\.routingVariantId\)/);
    if (rvMatch) ext.routingVariantId = Number(rvMatch[1]);

    const hubMatch = slice.match(/b==null\?void 0:b\.hub\)[\s\S]{0,80}?_\.[a-zA-Z0-9_$]+\(a,(\d+),q\)/);
    if (hubMatch) ext.hub = Number(hubMatch[1]);

    const blMatch = slice.match(
      new RegExp(`c\\("${escapeRegExp(blKey)}"\\)[\\s\\S]{0,120}?_\\.[a-zA-Z0-9_$]+\\(a,[a-zA-Z0-9_$.]+,(\\d+)\\)`),
    );
    if (blMatch) ext.buildLabelContainer = Number(blMatch[1]);

    const tzMatch = slice.match(/resolvedOptions\(\)\.timeZone[\s\S]{0,120}?_\.[a-zA-Z0-9_$]+\(a,(\d+),g\)/);
    if (tzMatch) ext.timezone = Number(tzMatch[1]);

    const rsMatch = slice.match(/b\.requestSource\)[\s\S]{0,120}?_\.[a-zA-Z0-9_$]+\(a,(\d+),g\)/);
    if (rsMatch) ext.requestSource = Number(rsMatch[1]);

    const xvClassMatch = jsText.match(
      /class extends _\.[a-zA-Z0-9_$]+\{constructor\(a\)\{super\(a\)\}getRequestSource\(\)\{return _\.[a-zA-Z0-9_$]+\(this,(\d+)\)\}setLocale\([a-z]\)\{return _\.[a-zA-Z0-9_$]+\(this,(\d+),[\s\S]{0,140}?getClientCapabilities\([a-z]\)\{return _\.[a-zA-Z0-9_$]+\(this,(\d+),/,
    );
    if (xvClassMatch) {
      if (!ext.requestSource) ext.requestSource = Number(xvClassMatch[1]);
      ext.clientCapabilities = Number(xvClassMatch[3]);
    }

    const localeMatch = slice.match(/b\.locale\)[\s\S]{0,60}?_\.[a-zA-Z0-9_$]+\(a,(\d+)\)/);
    if (localeMatch) {
      ext.locale = Number(localeMatch[1]);
    } else if (xvClassMatch) {
      ext.locale = Number(xvClassMatch[2]);
    }

    if (Object.keys(ext).length > 0) {
      out.ext525001261 = { ...BASELINE_PROTOCOL.ext525001261, ...ext };
    }
  }

  // 2. StreamGenerateRequest builder (anchored on unobfuscated .thinkingLevel & .requestedModeCategory)
  const sgMatch = jsText.match(
    /a\.thinkingLevel&&_\.[a-zA-Z0-9_$]+\([a-zA-Z0-9_$]+,(\d+),[a-zA-Z0-9_$]+\(a\.thinkingLevel\)\);a\.requestedModeCategory&&_\.[a-zA-Z0-9_$]+\([a-zA-Z0-9_$]+,(\d+),/,
  );
  const sgProjectMatch = jsText.match(
    /\.projectId\);_\.[a-zA-Z0-9_$]+\([a-zA-Z0-9_$]+,(\d+),[a-zA-Z0-9_$]+\.projectId\)/,
  );
  let sgFeatureMode: number | undefined;
  if (sgMatch?.index !== undefined) {
    const sgWindow = jsText.slice(
      Math.max(0, sgMatch.index - 1600),
      sgMatch.index,
    );
    const fmSetterMatch = sgWindow.match(
      /typeof [a-zA-Z0-9_$.]+==="number"&&([a-zA-Z0-9_$.]+)\([a-zA-Z0-9_$]+,[a-zA-Z0-9_$.]+\)/,
    );
    if (fmSetterMatch?.[1]) {
      sgFeatureMode = resolveSetterFieldNumber(jsText, fmSetterMatch[1]);
    }
    if (!sgFeatureMode) {
      const fmInlineMatch = sgWindow.match(
        /typeof [a-zA-Z0-9_$.]+==="number"&&_\.[a-zA-Z0-9_$]+\([a-zA-Z0-9_$]+,(\d+),[a-zA-Z0-9_$.]+\)/,
      );
      if (fmInlineMatch?.[1]) {
        sgFeatureMode = Number(fmInlineMatch[1]);
      }
    }
  }
  if (sgMatch || sgProjectMatch || sgFeatureMode) {
    out.streamGenerateReq = {
      ...BASELINE_PROTOCOL.streamGenerateReq,
      ...(sgProjectMatch ? { projectId: Number(sgProjectMatch[1]) } : {}),
      ...(sgFeatureMode ? { featureMode: sgFeatureMode } : {}),
      ...(sgMatch
        ? {
            thinkingLevel: Number(sgMatch[1]),
            requestedModeCategory: Number(sgMatch[2]),
          }
        : {}),
    };
  }

  // 3. GetUserStatus parser (anchored on GetUserStatus observable pipeline, helper-name agnostic)
  const gusMatch = jsText.match(/\.pipe\(_\.[a-zA-Z0-9_$]+\("GetUserStatus"\)/);
  if (gusMatch?.index !== undefined) {
    const fnName = jsText
      .slice(gusMatch.index, gusMatch.index + 120)
      .match(/([a-zA-Z0-9_$]+)\(this,b\)/)?.[1];
    if (fnName) {
      const defMatch = jsText.match(
        new RegExp(`${escapeRegExp(fnName)}=function\\(a,b\\)\\{([\\s\\S]{0,900})\\n`),
      );
      const body = defMatch?.[1] ?? "";
      const modesMatch = body.match(
        /([a-zA-Z_$][a-zA-Z0-9_$]*)=_\.[a-zA-Z0-9_$]+\(b,[^,]+,(\d+),void 0\)\.map/,
      );
      const modesVar = modesMatch?.[1];
      const capsMatch =
        body.match(
          /_\.[a-zA-Z0-9_$]+\(b,(\d+)\)\)==null\|\|![a-zA-Z_$][a-zA-Z0-9_$]*\.includes\(/,
        ) ??
        body.match(/\[\.\.\._\.[a-zA-Z0-9_$]+\(b,(\d+)\)\]/) ??
        body.match(/_\.eg\(b,(\d+)\)/);
      const toolsMatch = body.match(
        /_\.[a-zA-Z0-9_$]+\(b,[^,]+,(\d+),void 0\)\)==null\?void 0:[a-zA-Z0-9_$]+\.map/,
      );
      let policyField: number | undefined;
      for (const m of body.matchAll(
        /([a-zA-Z_$][a-zA-Z0-9_$]*)=_\.[a-zA-Z0-9_$]+\(b,[^,]+,(\d+)\)/g,
      )) {
        const varName = m[1];
        const fieldNum = Number(m[2]);
        if (modesVar && body.includes(`(${varName},${modesVar},`)) {
          policyField = fieldNum;
          break;
        }
      }
      if (policyField !== undefined || modesMatch || capsMatch || toolsMatch) {
        out.userStatus = {
          modesList: modesMatch
            ? Number(modesMatch[2])
            : BASELINE_PROTOCOL.userStatus.modesList,
          accountCapabilities: capsMatch
            ? Number(capsMatch[1])
            : BASELINE_PROTOCOL.userStatus.accountCapabilities,
          tools: toolsMatch
            ? Number(toolsMatch[1])
            : BASELINE_PROTOCOL.userStatus.tools,
          policyRoot:
            policyField ?? BASELINE_PROTOCOL.userStatus.policyRoot,
        };
      }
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

export function orderBundleUrls(bundleUrls: string[]): string[] {
  // Prioritize the main application bundle (`m=vLefie` or similar large module).
  return [...bundleUrls].sort((a, b) => {
    const aScore = a.includes("m=vLefie") ? 0 : a.includes("m=_b") ? 2 : 1;
    const bScore = b.includes("m=vLefie") ? 0 : b.includes("m=_b") ? 2 : 1;
    return aScore - bScore;
  });
}

export function readSchemaOverrides(
  overridesPath = getSchemaOverridesPath(),
): SchemaOverrides | null {
  try {
    if (!fs.existsSync(overridesPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(overridesPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as SchemaOverrides;
  } catch {
    return null;
  }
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
  document: "FEATURE_MODE_CREATE_EMPTY_DOCUMENT",
  code: "FEATURE_MODE_CREATE_EMPTY_CODE",
  timeline: "FEATURE_MODE_CREATE_TIMELINE",
  mind_map: "FEATURE_MODE_CREATE_MIND_MAP",
  mindmap: "FEATURE_MODE_CREATE_MIND_MAP",
  dashboard: "FEATURE_MODE_CREATE_DATA_DASHBOARD",
  data_dashboard: "FEATURE_MODE_CREATE_DATA_DASHBOARD",
  presentation: "FEATURE_MODE_CREATE_PRESENTATION",
  slides: "FEATURE_MODE_CREATE_PRESENTATION",
  flash_cards: "FEATURE_MODE_CREATE_FLASH_CARDS",
  flashcards: "FEATURE_MODE_CREATE_FLASH_CARDS",
  quiz: "FEATURE_MODE_CREATE_QUIZ",
  storybook: "FEATURE_MODE_CREATE_STORYBOOK",
  infographic: "FEATURE_MODE_CREATE_INFOGRAPHIC",
  web_page: "FEATURE_MODE_CREATE_WEB_PAGE",
  webpage: "FEATURE_MODE_CREATE_WEB_PAGE",
  task: "FEATURE_MODE_JANUS_TASKS",
  tasks: "FEATURE_MODE_JANUS_TASKS",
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

  constructor(
    private readonly cachePath = getSchemaCachePath(),
    private readonly overridesPath = getSchemaOverridesPath(),
  ) {
    this.current = readCachedSchema(cachePath) ?? {
      buildLabel: "",
      syncedAt: new Date(0).toISOString(),
      source: "baseline",
      rpcids: { ...BASELINE_RPCIDS },
      wizKeys: { ...BASELINE_WIZ_KEYS },
      processSessionPath: "/v1/processSession",
      enums: {
        featureModes: { ...BASELINE_ENUMS.featureModes },
        thinkingLevels: { ...BASELINE_ENUMS.thinkingLevels },
        modeCategories: { ...BASELINE_ENUMS.modeCategories },
      },
      protocol: {
        ext525001261: { ...BASELINE_PROTOCOL.ext525001261 },
        streamGenerateReq: { ...BASELINE_PROTOCOL.streamGenerateReq },
        userStatus: { ...BASELINE_PROTOCOL.userStatus },
      },
    };
  }

  private getOverrides(): SchemaOverrides | null {
    return readSchemaOverrides(this.overridesPath);
  }

  getSchema(): GeminiSchema {
    return this.current;
  }

  getWizKeys(): WizKeyMap {
    const ov = this.getOverrides()?.wizKeys;
    return {
      ...BASELINE_WIZ_KEYS,
      ...this.current.wizKeys,
      ...ov,
    };
  }

  getProtocol(): ProtocolSchemaMap {
    const ov = this.getOverrides()?.protocol;
    return {
      ext525001261: {
        ...BASELINE_PROTOCOL.ext525001261,
        ...this.current.protocol?.ext525001261,
        ...ov?.ext525001261,
      },
      streamGenerateReq: {
        ...BASELINE_PROTOCOL.streamGenerateReq,
        ...this.current.protocol?.streamGenerateReq,
        ...ov?.streamGenerateReq,
      },
      userStatus: {
        ...BASELINE_PROTOCOL.userStatus,
        ...this.current.protocol?.userStatus,
        ...ov?.userStatus,
      },
    };
  }

  getEnums(): GeminiEnums {
    const ov = this.getOverrides()?.enums;
    return {
      featureModes: {
        ...BASELINE_ENUMS.featureModes,
        ...this.current.enums?.featureModes,
        ...ov?.featureModes,
      },
      thinkingLevels: {
        ...BASELINE_ENUMS.thinkingLevels,
        ...this.current.enums?.thinkingLevels,
        ...ov?.thinkingLevels,
      },
      modeCategories: {
        ...BASELINE_ENUMS.modeCategories,
        ...this.current.enums?.modeCategories,
        ...ov?.modeCategories,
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
    const ov = this.getOverrides()?.rpcids;
    const id =
      ov?.[methodName] ??
      this.current.rpcids[methodName] ??
      BASELINE_RPCIDS[methodName];
    if (!id) {
      throw new Error(
        `Unknown RPC method "${methodName}". Run \`gemini-assistant sync-schema\` to update RPC IDs.`,
      );
    }
    return id;
  }

  async syncForBootstrap(
    http: BrowserHttpClient,
    wiz: WizBootstrapData,
    options: { force?: boolean } = {},
  ): Promise<GeminiSchema> {
    if (
      !options.force &&
      this.current.source === "bundle-sync" &&
      this.current.buildLabel === wiz.buildLabel &&
      Object.keys(this.current.rpcids).length >= Object.keys(BASELINE_RPCIDS).length &&
      this.current.wizKeys?.at &&
      this.current.enums?.featureModes &&
      this.current.protocol?.ext525001261 &&
      this.current.protocol?.streamGenerateReq?.featureMode !== undefined
    ) {
      return this.current;
    }

    const orderedUrls = orderBundleUrls(wiz.bundleUrls);

    const discoveredRpcids: Record<string, string> = {};
    const discoveredWizKeys: Partial<WizKeyMap> = {};
    const discoveredEnums: Partial<GeminiEnums> = {};
    const discoveredProtocol: Partial<ProtocolSchemaMap> = {};
    let processSessionPath = "/v1/processSession";
    let waaApiKey = this.current.waaApiKey;

    for (const url of orderedUrls.slice(0, 4)) {
      try {
        const res = await http.request(url, {
          method: "GET",
          headers: { accept: "*/*" },
          timeoutMs: 30_000,
        });
        if (!res.ok) continue;
        const js = await res.text();
        Object.assign(discoveredRpcids, extractRpcIdsFromBundle(js));
        Object.assign(discoveredWizKeys, extractWizKeysFromBundle(js));
        const enums = extractEnumsFromBundle(js);
        if (enums.featureModes) discoveredEnums.featureModes = enums.featureModes;
        if (enums.thinkingLevels) discoveredEnums.thinkingLevels = enums.thinkingLevels;
        if (enums.modeCategories) discoveredEnums.modeCategories = enums.modeCategories;
        const proto = extractProtocolFromBundle(js);
        if (proto.ext525001261) discoveredProtocol.ext525001261 = proto.ext525001261;
        if (proto.streamGenerateReq) discoveredProtocol.streamGenerateReq = proto.streamGenerateReq;
        if (proto.userStatus) discoveredProtocol.userStatus = proto.userStatus;
        const psPath = extractProcessSessionPathFromBundle(js);
        if (psPath) processSessionPath = psPath;
        const waa = extractWaaApiKeyFromBundle(js);
        if (waa) waaApiKey = waa;
        if (
          Object.keys(discoveredRpcids).length >= 10 &&
          discoveredWizKeys.at &&
          discoveredEnums.featureModes &&
          discoveredProtocol.ext525001261
        ) {
          break;
        }
      } catch {
        // continue to next bundle url
      }
    }

    const bundleSynced = Object.keys(discoveredRpcids).length > 0;
    const ov = this.getOverrides();
    const synced: GeminiSchema = {
      buildLabel: bundleSynced ? wiz.buildLabel : "",
      syncedAt: new Date().toISOString(),
      source: bundleSynced ? "bundle-sync" : "baseline",
      rpcids: {
        ...BASELINE_RPCIDS,
        ...discoveredRpcids,
        ...ov?.rpcids,
      },
      wizKeys: {
        ...BASELINE_WIZ_KEYS,
        ...discoveredWizKeys,
        ...ov?.wizKeys,
      },
      processSessionPath: ov?.processSessionPath ?? processSessionPath,
      waaApiKey: ov?.waaApiKey ?? waaApiKey,
      enums: {
        featureModes: {
          ...BASELINE_ENUMS.featureModes,
          ...discoveredEnums.featureModes,
          ...ov?.enums?.featureModes,
        },
        thinkingLevels: {
          ...BASELINE_ENUMS.thinkingLevels,
          ...discoveredEnums.thinkingLevels,
          ...ov?.enums?.thinkingLevels,
        },
        modeCategories: {
          ...BASELINE_ENUMS.modeCategories,
          ...discoveredEnums.modeCategories,
          ...ov?.enums?.modeCategories,
        },
      },
      protocol: {
        ext525001261: {
          ...BASELINE_PROTOCOL.ext525001261,
          ...discoveredProtocol.ext525001261,
          ...ov?.protocol?.ext525001261,
        },
        streamGenerateReq: {
          ...BASELINE_PROTOCOL.streamGenerateReq,
          ...discoveredProtocol.streamGenerateReq,
          ...ov?.protocol?.streamGenerateReq,
        },
        userStatus: {
          ...BASELINE_PROTOCOL.userStatus,
          ...discoveredProtocol.userStatus,
          ...ov?.protocol?.userStatus,
        },
      },
    };

    this.current = synced;
    writeCachedSchema(synced, this.cachePath);
    return synced;
  }
}

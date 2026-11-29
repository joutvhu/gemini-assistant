import { BrowserHttpClient } from "../transport/http-client.js";
import {
  BASELINE_WIZ_KEYS,
  extractWizKeysFromBundle,
  orderBundleUrls,
  type WizKeyMap,
} from "./schema-sync.js";

export interface WizBootstrapData {
  at: string; // SNlM0e
  buildLabel: string; // cfb2h
  fSid: string; // FdrFJe
  apiKey: string; // d2zJAe
  serverToken: string; // PI9WOb
  paBaseUrl: string; // GK6dn / ZT1yof
  uploadUrl: string; // h1eoVe
  pushId?: string; // qKIAYe
  clientPctx?: string; // Ylro7b
  locale: string; // TuX5cc
  gaiaId?: string; // S06Grb
  accountIndex: number;
  bundleUrls: string[];
  raw: Record<string, unknown>;
}

export class AuthRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthRequiredError";
  }
}

function extractBalancedJsonObject(
  source: string,
  startBraceIdx: number,
): string | null {
  let depth = 0;
  let inString = false;
  let quote = "";
  let escaped = false;

  for (let i = startBraceIdx; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        inString = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return source.slice(startBraceIdx, i + 1);
      }
    }
  }
  return null;
}

export function parseWizGlobalDataFromHtml(html: string): Record<string, unknown> | null {
  const marker = /WIZ_global_data\s*=\s*\{/;
  const match = marker.exec(html);
  if (!match) return null;
  const braceIdx = html.indexOf("{", match.index);
  if (braceIdx === -1) return null;
  const jsonText = extractBalancedJsonObject(html, braceIdx);
  if (!jsonText) return null;
  return JSON.parse(jsonText) as Record<string, unknown>;
}

export function extractBundleUrlsFromHtml(html: string): string[] {
  const matches = [
    ...(html.match(
      /https:\/\/[a-z0-9.-]*gstatic\.com\/[^"'<>\\\s]*\/_\/js\/[^\s"'<>\\]+/g,
    ) ?? []),
    ...(html.match(
      /https:\/\/[^\s"'<>\\]+\bBardChatUi[^\s"'<>\\]*\bm=[^\s"'<>\\]+/g,
    ) ?? []),
  ];
  return [...new Set(matches)];
}

function getWizString(wiz: Record<string, unknown>, key: string): string {
  const val = wiz[key];
  return typeof val === "string" ? val : "";
}

function findWizValueByPattern(
  wiz: Record<string, unknown>,
  pattern: RegExp,
): string {
  for (const val of Object.values(wiz)) {
    if (typeof val === "string" && pattern.test(val)) {
      return val;
    }
  }
  return "";
}

export function resolveWizBootstrapFields(
  wiz: Record<string, unknown>,
  bundleUrls: string[],
  accountIndex = 0,
  wizKeys?: Partial<WizKeyMap>,
): WizBootstrapData {
  const keys: WizKeyMap = { ...BASELINE_WIZ_KEYS, ...wizKeys };
  const at = getWizString(wiz, keys.at);
  const buildLabel =
    getWizString(wiz, keys.buildLabel) ||
    findWizValueByPattern(wiz, /^boq_gemini-web-uiserver_/);
  const fSid = getWizString(wiz, keys.fSid);
  const apiKey =
    getWizString(wiz, keys.apiKey) ||
    findWizValueByPattern(wiz, /^AIza[0-9A-Za-z_-]{20,}$/);
  const serverToken = getWizString(wiz, keys.serverToken);
  const paBaseUrl =
    getWizString(wiz, keys.paBaseUrl) ||
    findWizValueByPattern(wiz, /^https:\/\/geminiweb-pa\.clients6\.google\.com$/i) ||
    "https://geminiweb-pa.clients6.google.com";
  const uploadUrl =
    getWizString(wiz, keys.uploadUrl) ||
    findWizValueByPattern(wiz, /^https:\/\/push\.clients6\.google\.com\/upload\//i) ||
    "https://push.clients6.google.com/upload/";
  const pushId = getWizString(wiz, keys.pushId) || undefined;
  const clientPctx = getWizString(wiz, keys.clientPctx) || undefined;
  const locale = getWizString(wiz, keys.locale) || "en";
  const gaiaId = getWizString(wiz, keys.gaiaId) || undefined;

  return {
    at,
    buildLabel,
    fSid,
    apiKey,
    serverToken,
    paBaseUrl,
    uploadUrl,
    pushId,
    clientPctx,
    locale,
    gaiaId,
    accountIndex,
    bundleUrls,
    raw: wiz,
  };
}

async function discoverWizKeysFromBundleUrls(
  http: BrowserHttpClient,
  bundleUrls: string[],
): Promise<Partial<WizKeyMap>> {
  const discovered: Partial<WizKeyMap> = {};
  for (const url of orderBundleUrls(bundleUrls).slice(0, 2)) {
    try {
      const res = await http.request(url, {
        method: "GET",
        headers: { accept: "*/*" },
        timeoutMs: 30_000,
      });
      if (!res.ok) continue;
      const js = await res.text();
      Object.assign(discovered, extractWizKeysFromBundle(js));
      if (discovered.at && discovered.buildLabel) break;
    } catch {
      // continue to next bundle url
    }
  }
  return discovered;
}

const checkedMissingAtBuilds = new Set<string>();

export async function fetchWizBootstrap(
  http: BrowserHttpClient,
  accountIndex = 0,
  options: { wizKeys?: Partial<WizKeyMap>; syncedBuildLabel?: string } = {},
): Promise<WizBootstrapData> {
  let keys: WizKeyMap = { ...BASELINE_WIZ_KEYS, ...options.wizKeys };
  const prefix = accountIndex > 0 ? `/u/${accountIndex}` : "";
  const appUrl = `https://gemini.google.com${prefix}/app`;
  const faqUrl = `https://gemini.google.com${prefix}/faq`;

  const res = await http.request(appUrl, {
    method: "GET",
    headers: {
      accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    },
    timeoutMs: 30_000,
  });

  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    res.dispose();
    throw new Error(`Failed to load Gemini app page: HTTP ${res.status}`);
  }

  const appHtml = await res.text();
  let wiz = parseWizGlobalDataFromHtml(appHtml);
  let bundleUrls = extractBundleUrlsFromHtml(appHtml);

  const readBuildLabel = (w: Record<string, unknown> | null): string =>
    w
      ? getWizString(w, keys.buildLabel) ||
        findWizValueByPattern(w, /^boq_gemini-web-uiserver_/)
      : "";

  const hasCoreTokens = (w: Record<string, unknown> | null): boolean =>
    Boolean(w && getWizString(w, keys.at)) && Boolean(readBuildLabel(w));

  const isLoginWall =
    !wiz &&
    (appHtml.includes("accounts.google.com/ServiceLogin") ||
      appHtml.includes("accounts.google.com/v3/signin"));

  if (!hasCoreTokens(wiz) && !isLoginWall) {
    const faqRes = await http
      .request(faqUrl, {
        method: "GET",
        headers: {
          accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
          referer: appUrl,
        },
        timeoutMs: 30_000,
      })
      .catch(() => null);

    if (faqRes?.ok) {
      const faqHtml = await faqRes.text();
      const faqWiz = parseWizGlobalDataFromHtml(faqHtml);
      if (faqWiz) {
        wiz = { ...(wiz ?? {}), ...faqWiz };
      }
      if (bundleUrls.length === 0) {
        bundleUrls = extractBundleUrlsFromHtml(faqHtml);
      }
    }
  }

  if (!wiz) {
    if (
      appHtml.includes("accounts.google.com/ServiceLogin") ||
      appHtml.includes("accounts.google.com/v3/signin")
    ) {
      throw new AuthRequiredError(
        "Google session is not authenticated. Run `gemini-assistant auth login` or `auth import`.",
      );
    }
    throw new AuthRequiredError(
      "Could not extract WIZ_global_data from gemini.google.com/app (session may have expired).",
    );
  }

  // Only fetch JS bundles during bootstrap when buildLabel itself is unrecognized OR
  // `at` is missing on an unseen buildLabel (avoids downloading ~5 MB JS on expired sessions).
  const currentBuildLabel = readBuildLabel(wiz);
  const shouldProbeBundleForKeys =
    bundleUrls.length > 0 &&
    (!currentBuildLabel ||
      (!getWizString(wiz, keys.at) &&
        currentBuildLabel !== options.syncedBuildLabel &&
        !checkedMissingAtBuilds.has(currentBuildLabel)));

  if (shouldProbeBundleForKeys) {
    const discovered = await discoverWizKeysFromBundleUrls(http, bundleUrls);
    if (Object.keys(discovered).length > 0) {
      keys = { ...keys, ...discovered };
    }
    if (currentBuildLabel && !getWizString(wiz, keys.at)) {
      if (checkedMissingAtBuilds.size >= 16) checkedMissingAtBuilds.clear();
      checkedMissingAtBuilds.add(currentBuildLabel);
    }
  }

  const resolved = resolveWizBootstrapFields(wiz, bundleUrls, accountIndex, keys);
  if (!resolved.at) {
    throw new AuthRequiredError(
      `Missing ${keys.at} token in WIZ_global_data (session is logged out or expired).`,
    );
  }
  if (!resolved.buildLabel) {
    throw new Error(
      `Missing ${keys.buildLabel} buildLabel in WIZ_global_data (Gemini page bootstrap format may have changed).`,
    );
  }

  return resolved;
}

import { BrowserHttpClient } from "../transport/http-client.js";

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

export async function fetchWizBootstrap(
  http: BrowserHttpClient,
  accountIndex = 0,
): Promise<WizBootstrapData> {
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

  const hasCoreTokens =
    Boolean(wiz && typeof wiz.SNlM0e === "string" && wiz.SNlM0e) &&
    Boolean(wiz && typeof wiz.cfb2h === "string" && wiz.cfb2h);

  const isLoginWall =
    !wiz &&
    (appHtml.includes("accounts.google.com/ServiceLogin") ||
      appHtml.includes("accounts.google.com/v3/signin"));

  if (!hasCoreTokens && !isLoginWall) {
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

  const at = typeof wiz.SNlM0e === "string" ? wiz.SNlM0e : "";
  if (!at) {
    throw new AuthRequiredError(
      "Missing SNlM0e token in WIZ_global_data (session is logged out or expired).",
    );
  }

  const buildLabel = typeof wiz.cfb2h === "string" ? wiz.cfb2h : "";
  if (!buildLabel) {
    throw new Error(
      "Missing cfb2h buildLabel in WIZ_global_data (Gemini page bootstrap format may have changed).",
    );
  }
  const fSid = typeof wiz.FdrFJe === "string" ? wiz.FdrFJe : "";
  const apiKey = typeof wiz.d2zJAe === "string" ? wiz.d2zJAe : "";
  const serverToken = typeof wiz.PI9WOb === "string" ? wiz.PI9WOb : "";
  const paBaseUrl =
    typeof wiz.GK6dn === "string" && wiz.GK6dn
      ? wiz.GK6dn
      : "https://geminiweb-pa.clients6.google.com";
  const uploadUrl =
    typeof wiz.h1eoVe === "string" && wiz.h1eoVe
      ? wiz.h1eoVe
      : "https://push.clients6.google.com/upload/";
  const pushId = typeof wiz.qKIAYe === "string" ? wiz.qKIAYe : undefined;
  const clientPctx = typeof wiz.Ylro7b === "string" ? wiz.Ylro7b : undefined;
  const locale = typeof wiz.TuX5cc === "string" && wiz.TuX5cc ? wiz.TuX5cc : "en";
  const gaiaId = typeof wiz.S06Grb === "string" ? wiz.S06Grb : undefined;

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

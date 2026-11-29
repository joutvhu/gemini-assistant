import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { BrowserHttpClient } from "../transport/http-client.js";

export interface MediaDownloadResult {
  localPath: string;
  byteSize: number;
  mimeType: string;
}

export function prepareGeminiMediaDownloadUrl(rawUrl: string): string {
  const u = new URL(rawUrl);
  const isGoogleMediaCdn =
    u.hostname.endsWith("googleusercontent.com") ||
    u.hostname.endsWith("usercontent.google.com") ||
    u.hostname.endsWith("lh3.google.com");

  if (
    isGoogleMediaCdn &&
    /\/(gg-dl|rd-gg-dl|gg)\//i.test(u.pathname) &&
    !u.searchParams.has("alr")
  ) {
    u.searchParams.set("alr", "yes");
  }

  return u.toString();
}

function inferFallbackMime(url: string, outputPath: string): string {
  const lowerPath = outputPath.toLowerCase();
  if (lowerPath.endsWith(".mp3")) return "audio/mpeg";
  if (lowerPath.endsWith(".m4a")) return "audio/mp4";
  if (lowerPath.endsWith(".wav")) return "audio/wav";
  if (lowerPath.endsWith(".mp4")) return "video/mp4";
  if (lowerPath.endsWith(".webm")) return "video/webm";
  if (url.includes("=m140")) return "audio/mp4";
  return "application/octet-stream";
}

async function fetchMediaBytesWithRedirects(
  http: BrowserHttpClient,
  rawUrl: string,
  options: { timeoutMs: number; maxHops: number; signal?: AbortSignal },
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  let currentUrl = prepareGeminiMediaDownloadUrl(rawUrl);

  for (let hop = 0; hop < options.maxHops; hop += 1) {
    const res = await http.request(currentUrl, {
      method: "GET",
      headers: {
        accept: "*/*",
        referer: "https://gemini.google.com/",
        origin: "https://gemini.google.com",
      },
      redirect: "manual",
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      res.dispose();
      const location = res.headers.get("location");
      if (!location) {
        throw new Error(
          `Media download redirect (${res.status}) missing Location header at ${currentUrl}`,
        );
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    if (!res.ok) {
      const preview = await res.text().catch(() => "");
      throw new Error(
        `Media download failed (HTTP ${res.status}) at ${currentUrl}: ${preview.slice(0, 200)}`,
      );
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    const bytes = await res.bytes();

    if (contentType.startsWith("text/plain") && bytes.length < 4096) {
      const nextText = Buffer.from(bytes).toString("utf8").trim();
      if (/^https?:\/\//i.test(nextText)) {
        currentUrl = nextText;
        continue;
      }
    }

    if (contentType.startsWith("text/html")) {
      const preview = Buffer.from(bytes.subarray(0, 200)).toString("utf8");
      throw new Error(
        `Media download returned HTML instead of media bytes at ${currentUrl}: ${preview}`,
      );
    }

    const mimeType =
      contentType.split(";")[0]?.trim() || inferFallbackMime(rawUrl, "");
    return { bytes, mimeType };
  }

  throw new Error(
    `Media download exceeded ${options.maxHops} redirect hops starting from ${rawUrl}`,
  );
}

export async function downloadGeminiMedia(
  http: BrowserHttpClient,
  urls: string | string[],
  outputPath: string,
  options: {
    timeoutMs?: number;
    maxHops?: number;
    mimeTypeHint?: string;
    signal?: AbortSignal;
  } = {},
): Promise<MediaDownloadResult> {
  const resolvedOut = path.resolve(outputPath);
  const timeoutMs = options.timeoutMs ?? 180_000;
  const maxHops = options.maxHops ?? 6;

  const rawList = Array.isArray(urls) ? urls : [urls];
  const candidates = [...new Set(rawList.filter((u) => typeof u === "string" && u.length > 0))];
  if (candidates.length === 0) {
    throw new Error("No media download URL provided.");
  }

  // Prefer direct contribution.usercontent.google.com/download URLs first.
  candidates.sort((a, b) => {
    const aDirect = a.includes("contribution.usercontent.google.com/download") ? 0 : 1;
    const bDirect = b.includes("contribution.usercontent.google.com/download") ? 0 : 1;
    return aDirect - bDirect;
  });

  let lastErr: unknown;
  for (const candidate of candidates) {
    try {
      const { bytes, mimeType } = await fetchMediaBytesWithRedirects(
        http,
        candidate,
        { timeoutMs, maxHops, signal: options.signal },
      );
      await mkdir(path.dirname(resolvedOut), { recursive: true });
      await writeFile(resolvedOut, bytes);
      const resolvedMime =
        mimeType && mimeType !== "application/octet-stream"
          ? mimeType
          : (options.mimeTypeHint ?? inferFallbackMime(candidate, resolvedOut));
      return {
        localPath: resolvedOut,
        byteSize: bytes.byteLength,
        mimeType: resolvedMime,
      };
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error(`Media download failed: ${String(lastErr)}`);
}

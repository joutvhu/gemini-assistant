import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { BrowserHttpClient } from "../transport/http-client.js";
import { removeWatermark } from "./watermark.js";

export interface ImageDownloadResult {
  localPath: string;
  byteSize: number;
  mimeType: string;
  width?: number;
  height?: number;
  watermarkRemoved: boolean;
  watermarkError?: string;
}

export function prepareGeminiImageDownloadUrl(
  rawUrl: string,
  options: { fullResolution?: boolean; useAlr?: boolean } = {},
): string {
  const fullResolution = options.fullResolution ?? true;
  const useAlr = options.useAlr ?? true;

  const u = new URL(rawUrl);
  const isGoogleImageCdn =
    u.hostname.endsWith("googleusercontent.com") ||
    u.hostname.endsWith("usercontent.google.com") ||
    u.hostname.endsWith("lh3.google.com");

  if (fullResolution && isGoogleImageCdn) {
    if (/=[^/]*$/.test(u.pathname)) {
      u.pathname = u.pathname.replace(/=[^/]*$/, "=s0");
    } else {
      u.pathname = `${u.pathname}=s0`;
    }
  }

  if (
    useAlr &&
    isGoogleImageCdn &&
    /\/(gg-dl|rd-gg-dl|gg)\//i.test(u.pathname) &&
    !u.searchParams.has("alr")
  ) {
    u.searchParams.set("alr", "yes");
  }

  return u.toString();
}

function isPngBytes(buf: Uint8Array): boolean {
  return (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  );
}

function readPngDimensions(
  buf: Uint8Array,
): { width: number; height: number } | null {
  if (!isPngBytes(buf)) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width > 0 && height > 0) {
    return { width, height };
  }
  return null;
}

export async function downloadGeminiImage(
  http: BrowserHttpClient,
  imageUrl: string,
  outputPath: string,
  options: {
    fullResolution?: boolean;
    removeWatermark?: boolean;
    upscaled2x?: boolean;
    timeoutMs?: number;
    maxHops?: number;
  } = {},
): Promise<ImageDownloadResult> {
  const resolvedOut = path.resolve(outputPath);
  const timeoutMs = options.timeoutMs ?? 90_000;
  const maxHops = options.maxHops ?? 6;
  let currentUrl = prepareGeminiImageDownloadUrl(imageUrl, {
    fullResolution: options.fullResolution ?? true,
    useAlr: true,
  });

  let finalBytes: Uint8Array | null = null;
  let finalMime = "image/png";

  for (let hop = 0; hop < maxHops; hop += 1) {
    const res = await http.request(currentUrl, {
      method: "GET",
      headers: {
        accept:
          "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        referer: "https://gemini.google.com/",
        origin: "https://gemini.google.com",
      },
      redirect: "manual",
      timeoutMs,
    });

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      res.dispose();
      const location = res.headers.get("location");
      if (!location) {
        throw new Error(
          `Image download redirect (${res.status}) missing Location header at ${currentUrl}`,
        );
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    if (!res.ok) {
      const preview = await res.text().catch(() => "");
      throw new Error(
        `Image download failed (HTTP ${res.status}) at ${currentUrl}: ${preview.slice(0, 200)}`,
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
        `Image download returned HTML instead of image bytes at ${currentUrl}: ${preview}`,
      );
    }

    finalBytes = bytes;
    finalMime = contentType.split(";")[0]?.trim() || "image/png";
    break;
  }

  if (!finalBytes) {
    throw new Error(
      `Image download exceeded ${maxHops} redirect hops starting from ${imageUrl}`,
    );
  }

  await mkdir(path.dirname(resolvedOut), { recursive: true });
  await writeFile(resolvedOut, finalBytes);

  const dims = readPngDimensions(finalBytes);
  let byteSize = finalBytes.byteLength;
  let watermarkRemoved = false;
  let watermarkError: string | undefined;

  if (options.removeWatermark !== false && isPngBytes(finalBytes)) {
    try {
      const wm = await removeWatermark(resolvedOut, resolvedOut, {
        upscaled: options.upscaled2x,
      });
      watermarkRemoved = wm.removed;
      if (wm.removed) {
        byteSize = (await stat(resolvedOut)).size;
      }
    } catch (err) {
      watermarkError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    localPath: resolvedOut,
    byteSize,
    mimeType: finalMime,
    ...(dims ? { width: dims.width, height: dims.height } : {}),
    watermarkRemoved,
    watermarkError,
  };
}

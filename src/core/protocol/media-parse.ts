import type {
  GeneratedArtifact,
  GeneratedImage,
  GeneratedMedia,
  PendingGenerationTask,
} from "./process-session.js";

function isImageCdnUrl(val: unknown): val is string {
  if (typeof val !== "string") return false;
  const isGoogleCdn =
    val.startsWith("https://lh3.googleusercontent.com/gg") ||
    val.startsWith("https://lh3.googleusercontent.com/rd-gg") ||
    val.startsWith("https://lh3.google.com/rd-gg") ||
    val.startsWith("https://work.fife.usercontent.google.com/rd-gg");
  if (!isGoogleCdn) return false;
  // Audio/video streams use =m140 or =mm,... suffixes; never classify them as images.
  if (/=m\d+/i.test(val) || /=mm(?:,|$)/i.test(val)) return false;
  return true;
}

function findPlaceholderNearNode(node: unknown, depth = 0): string | undefined {
  if (depth > 4 || node == null) return undefined;
  if (
    typeof node === "string" &&
    /^https?:\/\/googleusercontent\.com\/image_generation_content\/[^\s)\]"'<>]+$/i.test(
      node,
    )
  ) {
    return node;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findPlaceholderNearNode(item, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

function parseMetaTuple(
  metaTuple: unknown[],
  containerNode: unknown,
): GeneratedImage | null {
  const url = metaTuple[3];
  if (!isImageCdnUrl(url)) return null;
  const filename =
    typeof metaTuple[2] === "string" && metaTuple[2] ? metaTuple[2] : undefined;
  const tokenCandidate5 =
    typeof metaTuple[5] === "string" && metaTuple[5] ? metaTuple[5] : undefined;
  const tokenCandidate4 =
    typeof metaTuple[4] === "string" && metaTuple[4] ? metaTuple[4] : undefined;
  const token = tokenCandidate5 ?? tokenCandidate4;

  const dims = Array.isArray(metaTuple[9]) ? metaTuple[9] : null;
  const rawW = dims && typeof dims[0] === "number" ? dims[0] : undefined;
  const rawH = dims && typeof dims[1] === "number" ? dims[1] : undefined;
  // In ListConversationTurns, metaTuple[9] can be a [seconds, nanos] timestamp tuple.
  const isPlausibleImageDims =
    rawW !== undefined &&
    rawH !== undefined &&
    rawW > 0 &&
    rawH > 0 &&
    rawW <= 100_000 &&
    rawH <= 100_000;
  const width = isPlausibleImageDims ? rawW : undefined;
  const height = isPlausibleImageDims ? rawH : undefined;
  const mimeType =
    typeof metaTuple[11] === "string" && metaTuple[11].startsWith("image/")
      ? metaTuple[11]
      : undefined;
  const sizeBlock = Array.isArray(metaTuple[15]) ? metaTuple[15] : null;
  const byteSize =
    sizeBlock && typeof sizeBlock[2] === "number" && sizeBlock[2] > 0
      ? sizeBlock[2]
      : undefined;
  const placeholder = findPlaceholderNearNode(containerNode);

  return {
    url,
    ...(filename ? { filename, title: filename } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(byteSize !== undefined ? { byteSize } : {}),
    ...(token ? { token } : {}),
    ...(placeholder ? { placeholder } : {}),
  };
}

export function extractImagesFromCand12(f12: unknown): GeneratedImage[] {
  const byUrl = new Map<string, GeneratedImage>();

  const upsert = (img: GeneratedImage) => {
    const prev = byUrl.get(img.url);
    if (!prev) {
      byUrl.set(img.url, img);
      return;
    }
    byUrl.set(img.url, {
      ...prev,
      ...img,
      token: img.token ?? prev.token,
      placeholder: img.placeholder ?? prev.placeholder,
      filename: img.filename ?? prev.filename,
      mimeType: img.mimeType ?? prev.mimeType,
      width: img.width ?? prev.width,
      height: img.height ?? prev.height,
      byteSize: img.byteSize ?? prev.byteSize,
    });
  };

  if (Array.isArray(f12)) {
    // 1. Old / intermediate list format: cand[12][7][0]
    const f12_7 = Array.isArray(f12[7]) ? f12[7] : null;
    const oldImgs = f12_7 && Array.isArray(f12_7[0]) ? f12_7[0] : null;
    if (oldImgs) {
      for (const entry of oldImgs) {
        if (!Array.isArray(entry)) continue;
        const inner0 = Array.isArray(entry[0]) ? entry[0] : null;
        const metaTuple = inner0 && Array.isArray(inner0[3]) ? inner0[3] : null;
        if (metaTuple) {
          const parsed = parseMetaTuple(metaTuple, entry);
          if (parsed) upsert(parsed);
        }
      }
    }

    // 2. New dict format: cand[12][0]["8"]
    const first = f12[0];
    if (
      first &&
      typeof first === "object" &&
      !Array.isArray(first) &&
      Array.isArray((first as Record<string, unknown>)["8"])
    ) {
      const newImgs = (first as Record<string, unknown>)["8"] as unknown[];
      for (const entry of newImgs) {
        if (!Array.isArray(entry)) continue;
        const inner0 = Array.isArray(entry[0]) ? entry[0] : null;
        const inner00 = inner0 && Array.isArray(inner0[0]) ? inner0[0] : null;
        const metaTuple =
          inner00 && Array.isArray(inner00[3]) ? inner00[3] : null;
        if (metaTuple) {
          const parsed = parseMetaTuple(metaTuple, entry);
          if (parsed) upsert(parsed);
        }
      }
    }
  }

  // 3. Fallback deep scan supporting both arrays and plain objects,
  // skipping music ("87") and video ("60") containers.
  const hasMediaContainers =
    Array.isArray(f12) &&
    f12[0] &&
    typeof f12[0] === "object" &&
    !Array.isArray(f12[0]) &&
    ("87" in (f12[0] as Record<string, unknown>) ||
      "60" in (f12[0] as Record<string, unknown>));

  if (byUrl.size === 0 && !hasMediaContainers) {
    const scan = (node: unknown, depth = 0) => {
      if (depth > 10 || node == null) return;
      if (isImageCdnUrl(node)) {
        upsert({ url: node });
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) scan(item, depth + 1);
      } else if (typeof node === "object") {
        for (const [k, val] of Object.entries(node as Record<string, unknown>)) {
          if (k === "87" || k === "60" || k === "57") continue;
          scan(val, depth + 1);
        }
      }
    };
    scan(f12);
  }

  return [...byUrl.values()];
}

function isMediaFileTuple(node: unknown): node is unknown[] {
  if (!Array.isArray(node) || !Array.isArray(node[7])) return false;
  const urls = node[7].filter(
    (u): u is string => typeof u === "string" && /^https?:\/\//i.test(u),
  );
  if (urls.length === 0) return false;
  const mime = typeof node[11] === "string" ? node[11].toLowerCase() : "";
  const filename = typeof node[2] === "string" ? node[2].toLowerCase() : "";
  return (
    mime.startsWith("audio/") ||
    mime.startsWith("video/") ||
    /\.(mp3|m4a|wav|ogg|aac|mp4|webm|mov|gif)$/i.test(filename) ||
    urls.some((u) => /=m\d+/i.test(u) || /=mm(?:,|$)/i.test(u))
  );
}

function parseDurationTuple(raw: unknown): number | undefined {
  if (!Array.isArray(raw)) return undefined;
  const sec = typeof raw[0] === "number" ? raw[0] : undefined;
  const nanos = typeof raw[1] === "number" ? raw[1] : 0;
  if (sec === undefined || sec < 0) return undefined;
  return Math.round((sec + nanos / 1e9) * 1000) / 1000;
}

function parseMediaTuple(
  tuple: unknown[],
  extra?: Partial<GeneratedMedia>,
): GeneratedMedia | null {
  const rawUrls = Array.isArray(tuple[7])
    ? tuple[7].filter(
        (u): u is string => typeof u === "string" && /^https?:\/\//i.test(u),
      )
    : [];
  if (rawUrls.length === 0) return null;

  const downloadUrl = rawUrls.find((u) =>
    u.includes("contribution.usercontent.google.com/download"),
  );
  const primaryUrl =
    rawUrls.find(
      (u) => !u.includes("contribution.usercontent.google.com/download"),
    ) ?? rawUrls[0]!;

  const filename =
    typeof tuple[2] === "string" && tuple[2] ? tuple[2] : undefined;
  const token =
    typeof tuple[5] === "string" && tuple[5]
      ? tuple[5]
      : typeof tuple[4] === "string" && tuple[4]
        ? tuple[4]
        : undefined;
  const mimeType =
    typeof tuple[11] === "string" && tuple[11] ? tuple[11] : undefined;

  let durationSec: number | undefined;
  let width: number | undefined;
  let height: number | undefined;

  if (Array.isArray(tuple[16]) && Array.isArray(tuple[16][0])) {
    durationSec = parseDurationTuple(tuple[16][0]);
  }
  if (Array.isArray(tuple[17])) {
    if (Array.isArray(tuple[17][0])) {
      durationSec = durationSec ?? parseDurationTuple(tuple[17][0]);
    }
    if (typeof tuple[17][1] === "number" && tuple[17][1] > 0) {
      width = tuple[17][1];
    }
    if (typeof tuple[17][2] === "number" && tuple[17][2] > 0) {
      height = tuple[17][2];
    }
  }

  const byteSize =
    typeof tuple[24] === "number" && tuple[24] > 0 ? tuple[24] : undefined;

  const lowerMime = (mimeType ?? "").toLowerCase();
  const lowerName = (filename ?? "").toLowerCase();
  const isAudio =
    lowerMime.startsWith("audio/") ||
    /\.(mp3|m4a|wav|ogg|aac)$/i.test(lowerName) ||
    rawUrls.some((u) => /=m\d+/i.test(u));

  return {
    kind: isAudio ? "audio" : "video",
    url: primaryUrl,
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(filename ? { filename } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(byteSize !== undefined ? { byteSize } : {}),
    ...(token ? { token } : {}),
    ...extra,
  };
}

export function extractMediaFromCand12(f12: unknown): GeneratedMedia[] {
  if (!Array.isArray(f12)) return [];
  const first = f12[0];
  if (!first || typeof first !== "object" || Array.isArray(first)) return [];
  const dict = first as Record<string, unknown>;

  const byKey = new Map<string, GeneratedMedia>();
  const upsert = (m: GeneratedMedia) => {
    const key = `${m.kind}:${m.downloadUrl ?? m.url}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, m);
      return;
    }
    byKey.set(key, {
      ...prev,
      ...m,
      downloadUrl: m.downloadUrl ?? prev.downloadUrl,
      filename: m.filename ?? prev.filename,
      mimeType: m.mimeType ?? prev.mimeType,
      width: m.width ?? prev.width,
      height: m.height ?? prev.height,
      durationSec: m.durationSec ?? prev.durationSec,
      byteSize: m.byteSize ?? prev.byteSize,
      token: m.token ?? prev.token,
      placeholder: m.placeholder ?? prev.placeholder,
      title: m.title ?? prev.title,
      subtitle: m.subtitle ?? prev.subtitle,
      genre: m.genre ?? prev.genre,
      moods: m.moods ?? prev.moods,
      model: m.model ?? prev.model,
    });
  };

  // 1. Music generation block: cand[12][0]["87"]
  const musicBlock = dict["87"];
  if (Array.isArray(musicBlock)) {
    const meta = Array.isArray(musicBlock[2]) ? musicBlock[2] : null;
    const modelArr = Array.isArray(musicBlock[3]) ? musicBlock[3] : null;
    const phArr = Array.isArray(musicBlock[6]) ? musicBlock[6] : null;

    const title =
      meta && typeof meta[0] === "string" && meta[0] ? meta[0] : undefined;
    const subtitle =
      meta && typeof meta[2] === "string" && meta[2] ? meta[2] : undefined;
    const genre =
      meta && typeof meta[4] === "string" && meta[4] ? meta[4] : undefined;
    const moods =
      meta && Array.isArray(meta[5])
        ? meta[5].filter(
            (x): x is string => typeof x === "string" && x.length > 0,
          )
        : undefined;
    const model =
      modelArr && typeof modelArr[0] === "string" && modelArr[0]
        ? modelArr[0]
        : undefined;
    const placeholder =
      phArr && typeof phArr[0] === "string" && phArr[0] ? phArr[0] : undefined;

    for (const entry of musicBlock) {
      if (!Array.isArray(entry)) continue;
      const tuple = isMediaFileTuple(entry[1])
        ? entry[1]
        : isMediaFileTuple(entry)
          ? entry
          : null;
      if (tuple) {
        const parsed = parseMediaTuple(tuple, {
          ...(title ? { title } : {}),
          ...(subtitle ? { subtitle } : {}),
          ...(genre ? { genre } : {}),
          ...(moods && moods.length > 0 ? { moods } : {}),
          ...(model ? { model } : {}),
          ...(placeholder ? { placeholder } : {}),
        });
        if (parsed) upsert(parsed);
      }
    }
  }

  // 2. Video generation block: cand[12][0]["60"]
  const videoBlock = dict["60"];
  if (Array.isArray(videoBlock)) {
    const scanVideo = (node: unknown, depth = 0) => {
      if (depth > 8 || node == null) return;
      if (isMediaFileTuple(node)) {
        const parsed = parseMediaTuple(node);
        if (parsed) upsert(parsed);
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) scanVideo(item, depth + 1);
      }
    };
    scanVideo(videoBlock);
  }

  return [...byKey.values()];
}

export function extractPendingTaskFromStatusContainer(
  node: unknown,
): PendingGenerationTask | undefined {
  if (!node) return undefined;
  const checkEntry = (entry: unknown): PendingGenerationTask | undefined => {
    if (!Array.isArray(entry)) return undefined;
    const statusText =
      typeof entry[0] === "string" && entry[0].trim()
        ? entry[0].trim()
        : undefined;
    const meta = Array.isArray(entry[1]) ? entry[1] : null;
    if (!meta || typeof meta[0] !== "string" || !meta[0]) return undefined;
    const type = meta[0];
    const statusCode = typeof meta[2] === "number" ? meta[2] : undefined;
    return {
      type,
      ...(statusText ? { statusText } : {}),
      ...(statusCode !== undefined ? { statusCode } : {}),
    };
  };

  if (Array.isArray(node)) {
    // History array in ListConversationTurns raw[3][4]: pick last matching entry
    let last: PendingGenerationTask | undefined;
    for (const item of node) {
      const found = checkEntry(item);
      if (found) last = found;
    }
    return last;
  }

  if (typeof node === "object") {
    for (const val of Object.values(node as Record<string, unknown>)) {
      const found = checkEntry(val);
      if (found) return found;
    }
  }
  return undefined;
}

export function unwrapArtifactCodeFence(
  rawContent: string,
  artifactKind?: number,
): string {
  const trimmed = rawContent.trim();
  const match = trimmed.match(/^```[^\r\n]*\r?\n([\s\S]*?)\r?\n```$/);
  if (!match) return rawContent;
  const inner = match[1]!;
  // Code artifacts (kind === 2) are wrapped in a single outer ```lang ... ``` fence.
  // For non-code documents, only unwrap if there are no inner fence markers.
  if (artifactKind === 2 || !/\r?\n```/.test(inner)) {
    return inner;
  }
  return rawContent;
}

export function extractArtifactsFromCandidate(
  cand: unknown[],
): GeneratedArtifact[] {
  const out: GeneratedArtifact[] = [];
  const block = cand[30];
  if (Array.isArray(block)) {
    for (const item of block) {
      if (!Array.isArray(item)) continue;
      const id = typeof item[0] === "string" ? item[0] : "";
      const title =
        typeof item[2] === "string" && item[2] ? item[2] : undefined;
      const altContent =
        Array.isArray(item[14]) && typeof item[14][0] === "string"
          ? item[14][0]
          : "";
      const rawContent =
        typeof item[4] === "string" && item[4].length > 0
          ? item[4]
          : altContent;
      const filename =
        typeof item[9] === "string" && item[9] ? item[9] : undefined;
      const kind = typeof item[10] === "number" ? item[10] : undefined;
      const content = unwrapArtifactCodeFence(rawContent, kind);
      if (id || content) {
        out.push({ id, title, filename, content });
      }
    }
  }
  return out;
}

export function stripMediaAndImagePlaceholders(
  text: string,
  images: GeneratedImage[],
  media: GeneratedMedia[],
  artifacts: GeneratedArtifact[] = [],
): string {
  let out = text;
  if (images.length > 0) {
    out = out
      .replace(
        /!?\[[^\]]*\]\(https?:\/\/googleusercontent\.com\/image_generation_content\/[^\s)\]"'<>]+\)/gi,
        "",
      )
      .replace(
        /https?:\/\/googleusercontent\.com\/image_generation_content\/[^\s)\]"'<>]+/gi,
        "",
      );
  }
  if (media.length > 0) {
    out = out
      .replace(
        /!?\[[^\]]*\]\(https?:\/\/googleusercontent\.com\/generated_(?:music|video)_content\/[^\s)\]"'<>]+\)/gi,
        "",
      )
      .replace(
        /https?:\/\/googleusercontent\.com\/generated_(?:music|video)_content\/[^\s)\]"'<>]+/gi,
        "",
      );
  }
  if (artifacts.length > 0) {
    out = out
      .replace(
        /!?\[[^\]]*\]\(https?:\/\/googleusercontent\.com\/immersive_entry_chip\/[^\s)\]"'<>]+\)/gi,
        "",
      )
      .replace(
        /https?:\/\/googleusercontent\.com\/immersive_entry_chip\/[^\s)\]"'<>]+/gi,
        "",
      );
  }
  out = out
    .replace(
      /!?\[[^\]]*\]\(https?:\/\/googleusercontent\.com\/lmdx_content\/[^\s)\]"'<>]+\)/gi,
      "",
    )
    .replace(
      /https?:\/\/googleusercontent\.com\/lmdx_content\/[^\s)\]"'<>]+/gi,
      "",
    );
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

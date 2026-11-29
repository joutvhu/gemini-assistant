import { CookieStore } from "../auth/cookie-store.js";
import { BrowserHttpClient } from "../transport/http-client.js";
import {
  extractBardErrorCode,
  formatGeminiRpcErrorMessage,
  GeminiRpcError,
  ProtocolDriftError,
} from "./batchexecute.js";
import {
  encodeExt525001261,
  GeneratedArtifact,
  GeneratedImage,
  ProcessSessionResult,
} from "./process-session.js";
import {
  BASELINE_PROTOCOL,
  ProtocolSchemaMap,
  StreamGenerateReqFieldMap,
} from "./schema-sync.js";
import { UploadedAttachment } from "./upload.js";
import { AuthRequiredError, WizBootstrapData } from "./wiz-bootstrap.js";

export interface StreamGenerateRequest {
  prompt: string;
  modeId: string;
  modeVariantId?: string;
  modeCategory?: number;
  thinkingLevel?: number;
  featureModeIds?: number[];
  attachments?: UploadedAttachment[];
  conversationId?: string;
  responseId?: string;
  choiceId?: string;
  locale?: string;
  timezone?: string;
  deviceUuid?: string;
  timeoutMs?: number;
}

export function buildStreamGenerateInnerReq(
  req: Pick<
    StreamGenerateRequest,
    | "prompt"
    | "conversationId"
    | "responseId"
    | "choiceId"
    | "attachments"
    | "featureModeIds"
    | "modeCategory"
    | "thinkingLevel"
  >,
  locale: string,
  fieldMap?: Partial<StreamGenerateReqFieldMap>,
): unknown[] {
  const fields = { ...BASELINE_PROTOCOL.streamGenerateReq, ...fieldMap };
  const attachmentItems =
    req.attachments && req.attachments.length > 0
      ? req.attachments.map((a) => [
          [a.uploadRef, null, null, a.mimeType],
          a.filename,
        ])
      : null;

  const innerReq: unknown[] = [
    [req.prompt, 0, null, attachmentItems, null, null, 0],
    [locale],
    [req.conversationId ?? "", req.responseId ?? "", req.choiceId ?? ""],
  ];

  const ensureIndex = (idx: number, val: unknown) => {
    while (innerReq.length <= idx) {
      innerReq.push(null);
    }
    innerReq[idx] = val;
  };

  if (req.featureModeIds && req.featureModeIds.length > 0) {
    ensureIndex(fields.featureModes - 1, [req.featureModeIds]);
  }
  if (req.modeCategory !== undefined) {
    ensureIndex(fields.requestedModeCategory - 1, req.modeCategory);
  }
  if (req.thinkingLevel !== undefined) {
    ensureIndex(fields.thinkingLevel - 1, req.thinkingLevel);
  }

  return innerReq;
}

function asArray(val: unknown): unknown[] | null {
  return Array.isArray(val) ? val : null;
}

function extractThoughts(cand: unknown[]): string | undefined {
  const f37 = cand[37];
  if (Array.isArray(f37) && typeof f37[0] === "string" && f37[0].trim()) {
    return f37[0];
  }
  if (typeof f37 === "string" && f37.trim()) return f37;
  return undefined;
}

function extractArtifacts(cand: unknown[]): GeneratedArtifact[] {
  const out: GeneratedArtifact[] = [];
  const block = cand[30];
  if (Array.isArray(block)) {
    for (const item of block) {
      if (!Array.isArray(item)) continue;
      const id = typeof item[0] === "string" ? item[0] : "";
      const title = typeof item[2] === "string" ? item[2] : undefined;
      const content = typeof item[4] === "string" ? item[4] : "";
      const filename = typeof item[9] === "string" ? item[9] : undefined;
      if (id || content) {
        out.push({ id, title, filename, content });
      }
    }
  }
  return out;
}

function isImageCdnUrl(val: unknown): val is string {
  return (
    typeof val === "string" &&
    (val.startsWith("https://lh3.googleusercontent.com/gg") ||
      val.startsWith("https://lh3.googleusercontent.com/rd-gg") ||
      val.startsWith("https://lh3.google.com/rd-gg") ||
      val.startsWith("https://work.fife.usercontent.google.com/rd-gg"))
  );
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
  const width =
    dims && typeof dims[0] === "number" && dims[0] > 0 ? dims[0] : undefined;
  const height =
    dims && typeof dims[1] === "number" && dims[1] > 0 ? dims[1] : undefined;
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

function extractImages(cand: unknown[]): GeneratedImage[] {
  const byUrl = new Map<string, GeneratedImage>();
  const f12 = cand[12];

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

  // 3. Fallback deep scan supporting both arrays and plain objects
  if (byUrl.size === 0) {
    const scan = (node: unknown, depth = 0) => {
      if (depth > 10 || node == null) return;
      if (isImageCdnUrl(node)) {
        upsert({ url: node });
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) scan(item, depth + 1);
      } else if (typeof node === "object") {
        for (const val of Object.values(node as Record<string, unknown>)) {
          scan(val, depth + 1);
        }
      }
    };
    scan(f12);
  }

  return [...byUrl.values()];
}

export function parseStreamGenerateResponse(
  rawText: string,
  modeId: string,
): ProcessSessionResult {
  const cleaned = rawText.replace(/^\)\]\}'\s*/, "");
  const lines = cleaned.split(/\r?\n/);

  let conversationId = "";
  let responseId = "";
  let choiceId: string | undefined;
  let latestText = "";
  let latestThoughts: string | undefined;
  let rpcErrorCode: number | undefined;
  let sawWrbFrame = false;
  const artifacts: GeneratedArtifact[] = [];
  const imagesByUrl = new Map<string, GeneratedImage>();
  const textPlaceholders: string[] = [];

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
      if (!Array.isArray(entry) || entry[0] !== "wrb.fr") continue;
      sawWrbFrame = true;
      const payloadStr = entry[2];
      if (typeof payloadStr !== "string") {
        const code = extractBardErrorCode(entry[5]);
        if (code !== undefined) rpcErrorCode = code;
        continue;
      }

      let inner: unknown;
      try {
        inner = JSON.parse(payloadStr);
      } catch {
        continue;
      }
      const root = asArray(inner);
      if (!root) continue;

      const innerErrCode = extractBardErrorCode(root[5]);
      if (innerErrCode !== undefined) {
        rpcErrorCode = innerErrCode;
      }

      const meta = asArray(root[1]);
      if (meta) {
        if (typeof meta[0] === "string" && meta[0]) conversationId = meta[0];
        if (typeof meta[1] === "string" && meta[1]) responseId = meta[1];
      }

      const candidates = asArray(root[4]);
      if (candidates && candidates.length > 0) {
        const first = asArray(candidates[0]);
        if (first) {
          if (typeof first[0] === "string" && first[0]) choiceId = first[0];
          const textArr = asArray(first[1]);
          if (textArr && typeof textArr[0] === "string" && textArr[0].length > 0) {
            // StreamGenerate delivers cumulative text snapshots; accept later
            // final formatted snapshots unless they look truncated.
            if (
              textArr[0].length >= latestText.length ||
              textArr[0].length >= latestText.length * 0.85
            ) {
              latestText = textArr[0];
            }
            const phMatches = textArr[0].match(
              /https?:\/\/googleusercontent\.com\/image_generation_content\/[^\s)\]"'<>]+/gi,
            );
            if (phMatches) {
              for (const ph of phMatches) {
                if (!textPlaceholders.includes(ph)) textPlaceholders.push(ph);
              }
            }
          }
          const thoughts = extractThoughts(first);
          if (thoughts) latestThoughts = thoughts;
          const arts = extractArtifacts(first);
          if (arts.length > 0) {
            artifacts.length = 0;
            artifacts.push(...arts);
          }
          const imgs = extractImages(first);
          for (const img of imgs) {
            const prev = imagesByUrl.get(img.url);
            imagesByUrl.set(img.url, {
              ...(prev ?? {}),
              ...img,
              token: img.token ?? prev?.token,
              placeholder: img.placeholder ?? prev?.placeholder,
              filename: img.filename ?? prev?.filename,
              mimeType: img.mimeType ?? prev?.mimeType,
              width: img.width ?? prev?.width,
              height: img.height ?? prev?.height,
              byteSize: img.byteSize ?? prev?.byteSize,
            });
          }
        }
      }
    }
  }

  const images = [...imagesByUrl.values()];
  if (images.length > 0) {
    images.forEach((img, i) => {
      if (!img.placeholder && textPlaceholders[i]) {
        img.placeholder = textPlaceholders[i];
      }
    });
    latestText = latestText
      .replace(
        /!?\[[^\]]*\]\(https?:\/\/googleusercontent\.com\/image_generation_content\/[^\s)\]"'<>]+\)/gi,
        "",
      )
      .replace(
        /https?:\/\/googleusercontent\.com\/image_generation_content\/[^\s)\]"'<>]+/gi,
        "",
      )
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  if (
    !latestText &&
    !artifacts.length &&
    !images.length &&
    rpcErrorCode !== undefined
  ) {
    throw new GeminiRpcError(
      rpcErrorCode,
      formatGeminiRpcErrorMessage(rpcErrorCode, "StreamGenerate"),
    );
  }
  if (!sawWrbFrame && rawText.trim().length > 0) {
    throw new ProtocolDriftError(
      `StreamGenerate returned no wrb.fr frames. Preview: ${rawText.slice(0, 250)}`,
    );
  }

  return {
    conversationId,
    responseId,
    choiceId,
    text: latestText,
    thoughts: latestThoughts,
    artifacts,
    ...(images.length > 0 ? { images } : {}),
    modeId,
  };
}

function resolveAdaptiveTimeoutMs(req: StreamGenerateRequest): number {
  if (req.timeoutMs && req.timeoutMs > 0) return req.timeoutMs;
  const envTimeout = Number.parseInt(
    process.env.GEMINI_STREAM_TIMEOUT_MS ?? "",
    10,
  );
  if (Number.isFinite(envTimeout) && envTimeout > 0) return envTimeout;
  const hasHeavyTool = req.featureModeIds?.some((id) =>
    [1, 11, 14, 21].includes(id),
  );
  const isDeepThink = req.thinkingLevel === 3;
  if (hasHeavyTool || isDeepThink) {
    return 420_000;
  }
  return 180_000;
}

async function readStreamGenerateBody(
  res: Awaited<ReturnType<BrowserHttpClient["request"]>>,
): Promise<string> {
  if (!res.body) {
    return res.text();
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let accumulated = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        accumulated += decoder.decode(value, { stream: true });
      }
    }
    accumulated += decoder.decode();
    return accumulated;
  } finally {
    res.dispose();
  }
}

/**
 * Pure HTTP generation via `BardFrontendService.StreamGenerate`.
 * Selects model/mode using the `x-goog-ext-525001261-bin` protobuf header
 * with field mappings synced from the live bundle.
 */
export async function runStreamGenerateTurn(
  http: BrowserHttpClient,
  _cookies: CookieStore,
  wiz: WizBootstrapData,
  req: StreamGenerateRequest,
  protocol?: ProtocolSchemaMap,
): Promise<ProcessSessionResult> {
  const prefix = wiz.accountIndex > 0 ? `/u/${wiz.accountIndex}` : "";
  const url = new URL(
    `https://gemini.google.com${prefix}/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate`,
  );
  url.searchParams.set("bl", wiz.buildLabel);
  if (wiz.fSid) url.searchParams.set("f.sid", wiz.fSid);
  const locale = req.locale ?? (wiz.locale || "en");
  url.searchParams.set("hl", locale);
  url.searchParams.set(
    "_reqid",
    String(Math.floor(100_000 + Math.random() * 899_999)),
  );
  url.searchParams.set("rt", "c");

  const timezone =
    req.timezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const deviceUuid =
    req.deviceUuid ?? globalThis.crypto.randomUUID().toUpperCase();

  const innerReq = buildStreamGenerateInnerReq(
    req,
    locale,
    protocol?.streamGenerateReq,
  );
  const fReq = JSON.stringify([null, JSON.stringify(innerReq)]);
  const form = new URLSearchParams();
  form.set("f.req", fReq);
  form.set("at", wiz.at);

  const sourcePath = req.conversationId
    ? `/app/${req.conversationId.replace(/^c_/, "")}`
    : "/app";

  const timeoutMs = resolveAdaptiveTimeoutMs(req);

  const res = await http.request(url.toString(), {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
      "x-same-domain": "1",
      "x-goog-ext-525001261-bin": encodeExt525001261({
        modeId: req.modeId,
        modeVariantId: req.modeVariantId,
        modeCategory: req.modeCategory,
        thinkingLevel: req.thinkingLevel,
        locale,
        buildLabel: wiz.buildLabel,
        timezone,
        deviceUuid,
        fields: protocol?.ext525001261,
      }),
      origin: "https://gemini.google.com",
      referer: `https://gemini.google.com${sourcePath}`,
    },
    body: form.toString(),
    timeoutMs,
  });

  if (res.status === 401 || res.status === 403) {
    res.dispose();
    throw new AuthRequiredError(
      `StreamGenerate rejected with HTTP ${res.status}. Re-authenticate with \`gemini-assistant auth login\`.`,
    );
  }
  const bodyText = await readStreamGenerateBody(res);
  if (!res.ok) {
    throw new Error(
      `StreamGenerate failed (HTTP ${res.status}): ${bodyText.slice(0, 300)}`,
    );
  }

  const parsed = parseStreamGenerateResponse(bodyText, req.modeId);
  if (!parsed.text && !parsed.artifacts.length && !parsed.images?.length) {
    throw new ProtocolDriftError(
      `StreamGenerate returned no text/artifacts/images. Response preview: ${bodyText.slice(0, 350)}`,
    );
  }
  return parsed;
}

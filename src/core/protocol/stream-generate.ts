import { CookieStore } from "../auth/cookie-store.js";
import { BrowserHttpClient } from "../transport/http-client.js";
import {
  extractBardErrorCode,
  formatGeminiRpcErrorMessage,
  GeminiRpcError,
  ProtocolDriftError,
} from "./batchexecute.js";
import {
  extractArtifactsFromCandidate,
  extractImagesFromCand12,
  extractMediaFromCand12,
  extractPendingTaskFromStatusContainer,
  stripMediaAndImagePlaceholders,
} from "./media-parse.js";
import {
  encodeExt525001261,
  GeneratedArtifact,
  GeneratedImage,
  GeneratedMedia,
  PendingGenerationTask,
  ProcessSessionResult,
} from "./process-session.js";
import {
  BASELINE_PROTOCOL,
  ProtocolSchemaMap,
  StreamGenerateReqFieldMap,
} from "./schema-sync.js";
import { UploadedAttachment } from "./upload.js";
import { AuthRequiredError, WizBootstrapData } from "./wiz-bootstrap.js";

export function normalizeNotebookId(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return trimmed;
  return trimmed.startsWith("notebooks/") ? trimmed : `notebooks/${trimmed}`;
}

export interface StreamGenerateRequest {
  prompt: string;
  modeId: string;
  modeVariantId?: string;
  modeCategory?: number;
  thinkingLevel?: number;
  featureMode?: number;
  /** @deprecated Legacy single-element array alias for `featureMode`. */
  featureModeIds?: number[];
  attachments?: UploadedAttachment[];
  notebookIds?: string[];
  projectId?: string;
  conversationId?: string;
  responseId?: string;
  choiceId?: string;
  locale?: string;
  timezone?: string;
  deviceUuid?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export function buildStreamGenerateInnerReq(
  req: Pick<
    StreamGenerateRequest,
    | "prompt"
    | "conversationId"
    | "responseId"
    | "choiceId"
    | "attachments"
    | "notebookIds"
    | "projectId"
    | "featureMode"
    | "featureModeIds"
    | "modeCategory"
    | "thinkingLevel"
  >,
  locale: string,
  fieldMap?: Partial<StreamGenerateReqFieldMap>,
): unknown[] {
  const fields = { ...BASELINE_PROTOCOL.streamGenerateReq, ...fieldMap };
  const items: unknown[] = [];

  if (req.attachments && req.attachments.length > 0) {
    for (const a of req.attachments) {
      items.push([[a.uploadRef, null, null, a.mimeType], a.filename]);
    }
  }
  if (req.notebookIds && req.notebookIds.length > 0) {
    for (const rawId of req.notebookIds) {
      const nbId = normalizeNotebookId(rawId);
      if (!nbId) continue;
      // _.Iu oneof field 12 (0-based index 11): fze { 1: dXc { 1: notebookId } }
      items.push([
        null,
        "",
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        [[nbId]],
      ]);
    }
  }

  const attachmentItems = items.length > 0 ? items : null;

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

  if (req.projectId) {
    ensureIndex(fields.projectId - 1, req.projectId);
  }
  const effectiveFeatureMode = req.featureMode ?? req.featureModeIds?.[0];
  if (effectiveFeatureMode !== undefined && effectiveFeatureMode > 0) {
    ensureIndex(fields.featureMode - 1, effectiveFeatureMode);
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

function extractImages(cand: unknown[]): GeneratedImage[] {
  return extractImagesFromCand12(cand[12]);
}

function selectPrimaryCandidate(candidates: unknown[]): unknown[] | null {
  for (const c of candidates) {
    if (!Array.isArray(c)) continue;
    const textArr = asArray(c[1]);
    const hasText =
      textArr && typeof textArr[0] === "string" && textArr[0].length > 0;
    const hasArts = Array.isArray(c[30]) && c[30].length > 0;
    const hasCand12 = c[12] != null;
    if (hasText || hasArts || hasCand12) return c;
  }
  return asArray(candidates[0]);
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
  let pendingTask: PendingGenerationTask | undefined;
  let rpcErrorCode: number | undefined;
  let sawWrbFrame = false;
  const artifactMap = new Map<string, GeneratedArtifact>();
  const imagesByUrl = new Map<string, GeneratedImage>();
  const mediaByKey = new Map<string, GeneratedMedia>();
  const textPlaceholders: string[] = [];
  const mediaPlaceholders: string[] = [];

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

      if (root[2] && typeof root[2] === "object") {
        const task = extractPendingTaskFromStatusContainer(root[2]);
        if (task) pendingTask = task;
      }

      const candidates = asArray(root[4]);
      if (candidates && candidates.length > 0) {
        const first = selectPrimaryCandidate(candidates);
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
            const mediaPhMatches = textArr[0].match(
              /https?:\/\/googleusercontent\.com\/generated_(?:music|video)_content\/[^\s)\]"'<>]+/gi,
            );
            if (mediaPhMatches) {
              for (const ph of mediaPhMatches) {
                if (!mediaPlaceholders.includes(ph)) mediaPlaceholders.push(ph);
              }
            }
          }
          const thoughts = extractThoughts(first);
          if (thoughts) latestThoughts = thoughts;
          const arts = extractArtifactsFromCandidate(first);
          arts.forEach((a, idx) => {
            const key = a.id || a.filename || String(idx);
            const prev = artifactMap.get(key);
            artifactMap.set(key, {
              ...(prev ?? {}),
              ...a,
              title: a.title ?? prev?.title,
              filename: a.filename ?? prev?.filename,
              content: a.content || prev?.content || "",
            });
          });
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
          const mediaItems = extractMediaFromCand12(first[12]);
          for (const m of mediaItems) {
            const key = `${m.kind}:${m.downloadUrl ?? m.url}`;
            const prev = mediaByKey.get(key);
            mediaByKey.set(key, {
              ...(prev ?? {}),
              ...m,
              downloadUrl: m.downloadUrl ?? prev?.downloadUrl,
              filename: m.filename ?? prev?.filename,
              mimeType: m.mimeType ?? prev?.mimeType,
              width: m.width ?? prev?.width,
              height: m.height ?? prev?.height,
              durationSec: m.durationSec ?? prev?.durationSec,
              byteSize: m.byteSize ?? prev?.byteSize,
              token: m.token ?? prev?.token,
              placeholder: m.placeholder ?? prev?.placeholder,
              title: m.title ?? prev?.title,
              subtitle: m.subtitle ?? prev?.subtitle,
              genre: m.genre ?? prev?.genre,
              moods: m.moods ?? prev?.moods,
              model: m.model ?? prev?.model,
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
  }

  const media = [...mediaByKey.values()];
  if (media.length > 0 && mediaPlaceholders.length > 0) {
    media.forEach((m) => {
      if (!m.placeholder) {
        m.placeholder = mediaPlaceholders[0];
      }
    });
  }

  const artifacts = [...artifactMap.values()];

  latestText = stripMediaAndImagePlaceholders(
    latestText,
    images,
    media,
    artifacts,
  );

  if (latestText || artifacts.length > 0 || images.length > 0 || media.length > 0) {
    pendingTask = undefined;
  }

  if (
    !latestText &&
    !artifacts.length &&
    !images.length &&
    !media.length &&
    !pendingTask &&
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
    ...(media.length > 0 ? { media } : {}),
    ...(pendingTask ? { pendingTask } : {}),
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
  const effectiveFeatureMode = req.featureMode ?? req.featureModeIds?.[0];
  const hasHeavyTool =
    effectiveFeatureMode !== undefined &&
    [1, 2, 11, 14, 21].includes(effectiveFeatureMode);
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
    signal: req.signal,
    preferNativeFetch: true,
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
  if (
    !parsed.text &&
    !parsed.artifacts.length &&
    !parsed.images?.length &&
    !parsed.media?.length &&
    !parsed.pendingTask
  ) {
    if (parsed.conversationId) {
      const thoughtHint = parsed.thoughts
        ? ` Thoughts were received (${parsed.thoughts.length} chars), so Gemini likely aborted generation mid-turn.`
        : "";
      throw new Error(
        `Gemini returned an empty response for session ${parsed.conversationId} (no text, artifacts, images, or media).${thoughtHint} Please retry.`,
      );
    }
    throw new ProtocolDriftError(
      `StreamGenerate returned no text/artifacts/images/media. Response preview: ${bodyText.slice(0, 350)}`,
    );
  }
  return parsed;
}

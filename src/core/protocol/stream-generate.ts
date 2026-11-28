import { CookieStore } from "../auth/cookie-store.js";
import { BrowserHttpClient } from "../transport/http-client.js";
import { ProtocolDriftError } from "./batchexecute.js";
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

function extractImages(cand: unknown[]): GeneratedImage[] {
  const out: GeneratedImage[] = [];
  const seen = new Set<string>();
  const scan = (node: unknown, depth = 0) => {
    if (depth > 8 || node == null) return;
    if (typeof node === "string") {
      if (
        (node.startsWith("https://lh3.googleusercontent.com/gg") ||
          node.startsWith("https://lh3.googleusercontent.com/rd-gg") ||
          node.startsWith("https://lh3.google.com/rd-gg")) &&
        !seen.has(node)
      ) {
        seen.add(node);
        out.push({ url: node });
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) scan(item, depth + 1);
    }
  };
  scan(cand[12]);
  return out;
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
  const images: GeneratedImage[] = [];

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
        if (Array.isArray(entry[5]) && entry[5].length > 0) {
          rpcErrorCode = Number(entry[5][0]);
        }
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
          }
          const thoughts = extractThoughts(first);
          if (thoughts) latestThoughts = thoughts;
          const arts = extractArtifacts(first);
          if (arts.length > 0) {
            artifacts.length = 0;
            artifacts.push(...arts);
          }
          const imgs = extractImages(first);
          if (imgs.length > 0) {
            images.length = 0;
            images.push(...imgs);
          }
        }
      }
    }
  }

  if (
    !latestText &&
    !artifacts.length &&
    !images.length &&
    rpcErrorCode !== undefined
  ) {
    throw new Error(`StreamGenerate failed with RPC error ${rpcErrorCode}`);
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
    timeoutMs: 180_000,
  });

  if (res.status === 401 || res.status === 403) {
    throw new AuthRequiredError(
      `StreamGenerate rejected with HTTP ${res.status}. Re-authenticate with \`gemini-assistant auth login\`.`,
    );
  }
  const bodyText = await res.text();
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

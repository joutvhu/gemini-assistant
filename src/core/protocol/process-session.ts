import crypto from "node:crypto";
import { CookieStore } from "../auth/cookie-store.js";
import { buildGoogleAuthorizationHeader } from "../auth/sapisid.js";
import { BrowserHttpClient } from "../transport/http-client.js";
import {
  decodeProtoFields,
  fieldAsString,
  fieldAsSubMessage,
  findAllFields,
  findField,
  ProtoWriter,
} from "./protobuf.js";
import { BASELINE_PROTOCOL, Ext525001261FieldMap, SchemaRegistry } from "./schema-sync.js";
import { AuthRequiredError, WizBootstrapData } from "./wiz-bootstrap.js";

export interface GeneratedArtifact {
  id: string;
  title?: string;
  filename?: string;
  content: string;
}

export interface GeneratedImage {
  url: string;
  alt?: string;
  title?: string;
  filename?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  byteSize?: number;
  token?: string;
  placeholder?: string;
  localPath?: string;
  upscaled2x?: boolean;
  watermarkRemoved?: boolean;
  watermarkError?: string;
}

export interface GeneratedMedia {
  kind: "audio" | "video";
  url: string;
  downloadUrl?: string;
  filename?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  byteSize?: number;
  token?: string;
  placeholder?: string;
  localPath?: string;
  title?: string;
  subtitle?: string;
  genre?: string;
  moods?: string[];
  model?: string;
}

export interface PendingGenerationTask {
  type: string;
  statusText?: string;
  statusCode?: number;
}

export interface ProcessSessionResult {
  conversationId: string;
  responseId: string;
  choiceId?: string;
  text: string;
  thoughts?: string;
  artifacts: GeneratedArtifact[];
  images?: GeneratedImage[];
  media?: GeneratedMedia[];
  pendingTask?: PendingGenerationTask;
  modeId: string;
}

export interface ProcessSessionRequest {
  prompt: string;
  modeId: string;
  conversationId?: string;
  locale?: string;
  timezone?: string;
  waaToken?: string;
  deviceUuid?: string;
  turnSeq?: number;
}

function toBase64Url(buf: Uint8Array): string {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(b64: string): Uint8Array {
  const norm = b64.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(norm, "base64");
}

function randomZx(): string {
  return Math.random().toString(36).slice(2, 14);
}

export function encodeExt525001261(params: {
  modeId: string;
  locale: string;
  buildLabel: string;
  timezone: string;
  deviceUuid: string;
  modeCategory?: number;
  thinkingLevel?: number;
  modeVariantId?: string;
  fields?: Partial<Ext525001261FieldMap>;
}): string {
  const f = { ...BASELINE_PROTOCOL.ext525001261, ...params.fields };
  const nowSec = Math.floor(Date.now() / 1000);
  const w = new ProtoWriter()
    .varint(f.requestSource, 1)
    .string(f.modeId, params.modeId)
    .string(f.locale, params.locale)
    .varint(f.isTemporaryChat, 0)
    .varint(12, 2);
  if (params.modeCategory !== undefined && params.modeCategory > 0) {
    w.varint(f.modeCategory, params.modeCategory);
  }
  if (params.thinkingLevel !== undefined && params.thinkingLevel > 0) {
    w.varint(f.thinkingLevel, params.thinkingLevel);
  }
  w.string(f.hub, params.deviceUuid)
    .message(f.buildLabelContainer, (m) => m.string(1, params.buildLabel))
    .message(20, (m) => {
      m.message(2, (ts) => ts.varint(1, nowSec).varint(2, 0));
      m.string(3, params.timezone);
    });
  if (params.modeVariantId) {
    w.string(f.modeVariantId, params.modeVariantId);
  }
  w.string(f.timezone, params.timezone);
  return Buffer.from(w.finish()).toString("base64");
}

export function encodeExt525005358(clientTurnId: string): string {
  const w = new ProtoWriter().string(1, clientTurnId).varint(2, 1);
  return Buffer.from(w.finish()).toString("base64");
}

export function encodeProcessSessionInitPayload(params: {
  modeId: string;
  locale: string;
  clientTurnId: string;
  conversationId?: string;
  waaToken?: string;
  turnSeq?: number;
}): string {
  const randomNonce = crypto.randomBytes(16).toString("hex");
  const w = new ProtoWriter().message(1, (f1) => {
    f1.message(1, (hdr) => {
      hdr
        .varint(1, 1)
        .string(2, params.modeId)
        .string(3, params.locale)
        .string(4, params.clientTurnId);
    });
    f1.varint(2, 0);
    f1.message(8, (f8) => {
      f8.message(5, (f5) => {
        f5.message(1, (inner) => {
          inner
            .message(1, (a) => a.string(1, "").varint(2, 0).varint(7, 0))
            .message(2, (b) => b.string(1, params.locale));
          if (params.waaToken) {
            inner.string(4, params.waaToken);
          }
          inner
            .string(5, randomNonce)
            .message(7, (m) => m.varint(1, 1))
            .varint(8, 1)
            .varint(11, 1)
            .varint(12, 0)
            .message(18, (m) =>
              m.message(1, (n) => n.varint(1, params.turnSeq ?? 0)),
            )
            .varint(19, 0)
            .varint(28, 1)
            .message(42, (m) => m.varint(1, 1))
            .varint(50, 0)
            .varint(54, 0)
            .string(60, params.clientTurnId)
            .string(62, "")
            .varint(68, 0)
            .varint(69, 2);

          if (params.conversationId) {
            inner.message(72, (conv) => {
              conv.string(1, params.conversationId!);
              conv.string(8, "");
            });
          }

          inner
            .varint(80, 1)
            .varint(81, 1)
            .varint(92, 1)
            .varint(97, 0)
            .varint(99, 1);
        });
        f5.varint(4, 1);
      });
    });
  });
  return toBase64Url(w.finish());
}

export function encodeProcessSessionPromptPayload(prompt: string): string {
  const w = new ProtoWriter().message(2, (m) => {
    m.varint(1, 1);
    m.message(9, (p) => p.string(1, prompt));
  });
  return toBase64Url(w.finish());
}

export function encodeProcessSessionEndPayload(): string {
  const w = new ProtoWriter().message(4, (m) => m.varint(1, 1));
  return toBase64Url(w.finish());
}

/**
 * Parses Google WebChannel length-prefixed JSON chunks:
 * `<byteLength>\n<jsonArray>`
 */
export function parseWebChannelChunks(raw: string): unknown[] {
  const results: unknown[] = [];
  let pos = 0;
  while (pos < raw.length) {
    while (pos < raw.length && (raw[pos] === "\n" || raw[pos] === "\r")) {
      pos++;
    }
    if (pos >= raw.length) break;
    const nl = raw.indexOf("\n", pos);
    if (nl === -1) break;
    const lenStr = raw.slice(pos, nl).trim();
    const len = Number.parseInt(lenStr, 10);
    if (Number.isNaN(len) || len <= 0) break;
    const body = raw.slice(nl + 1, nl + 1 + len);
    pos = nl + 1 + len;
    try {
      results.push(JSON.parse(body));
    } catch {
      // ignore truncated tail frame
    }
  }
  return results;
}

export function extractUpdateFromProto(
  buf: Uint8Array,
): Partial<ProcessSessionResult> {
  const root = decodeProtoFields(buf);
  const f2 = fieldAsSubMessage(findField(root, 2));
  const f7 = fieldAsSubMessage(findField(f2, 7));
  const f1 = fieldAsSubMessage(findField(f7, 1));
  const outer4 = fieldAsSubMessage(findField(f1, 4));
  const inner4 = fieldAsSubMessage(findField(outer4, 4));
  if (!inner4) return {};

  const convPair = fieldAsSubMessage(findField(inner4, 2));
  const conversationId = fieldAsString(findField(convPair, 1));
  const responseId = fieldAsString(findField(convPair, 2));

  const choiceMsg = fieldAsSubMessage(findField(inner4, 5));
  const choiceId = fieldAsString(findField(choiceMsg, 1));
  const textWrap = fieldAsSubMessage(findField(choiceMsg, 2));
  const text = fieldAsString(findField(textWrap, 1));

  // Thinking / reasoning text (when present in Thinking mode) often sits in field 37 or 38.
  let thoughts: string | undefined;
  const f37 = fieldAsSubMessage(findField(choiceMsg, 37));
  const thoughtCandidate = fieldAsString(findField(f37, 1));
  if (thoughtCandidate) {
    thoughts = thoughtCandidate;
  }

  const artifacts: GeneratedArtifact[] = [];
  for (const artField of findAllFields(choiceMsg, 31)) {
    const art = fieldAsSubMessage(artField);
    if (!art) continue;
    const id = fieldAsString(findField(art, 1)) ?? "";
    const title = fieldAsString(findField(art, 3));
    const content = fieldAsString(findField(art, 5)) ?? "";
    const filename = fieldAsString(findField(art, 10));
    if (id || content) {
      artifacts.push({ id, title, filename, content });
    }
  }

  return {
    ...(conversationId ? { conversationId } : {}),
    ...(responseId ? { responseId } : {}),
    ...(choiceId ? { choiceId } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(thoughts ? { thoughts } : {}),
    ...(artifacts.length > 0 ? { artifacts } : {}),
  };
}

export function parseProcessSessionStream(
  rawDownchannel: string,
  modeId: string,
): ProcessSessionResult {
  const frames = parseWebChannelChunks(rawDownchannel);
  let conversationId = "";
  let responseId = "";
  let choiceId: string | undefined;
  let latestText = "";
  let latestThoughts: string | undefined;
  const artifactMap = new Map<string, GeneratedArtifact>();

  for (const frame of frames) {
    if (!Array.isArray(frame)) continue;
    for (const item of frame) {
      if (!Array.isArray(item) || !Array.isArray(item[1])) continue;
      const b64 = item[1][0];
      if (typeof b64 !== "string" || b64 === "noop" || b64.length < 12) {
        continue;
      }
      let decoded: Partial<ProcessSessionResult>;
      try {
        decoded = extractUpdateFromProto(fromBase64Url(b64));
      } catch {
        continue;
      }
      if (decoded.conversationId) conversationId = decoded.conversationId;
      if (decoded.responseId) responseId = decoded.responseId;
      if (decoded.choiceId) choiceId = decoded.choiceId;
      if (decoded.text && decoded.text.length >= latestText.length) {
        latestText = decoded.text;
      }
      if (decoded.thoughts) {
        latestThoughts = decoded.thoughts;
      }
      if (decoded.artifacts) {
        for (const a of decoded.artifacts) {
          artifactMap.set(a.id || a.filename || String(artifactMap.size), a);
        }
      }
    }
  }

  return {
    conversationId,
    responseId,
    choiceId,
    text: latestText,
    thoughts: latestThoughts,
    artifacts: [...artifactMap.values()],
    modeId,
  };
}

export class BotGuardRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BotGuardRequiredError";
  }
}

export async function runProcessSessionTurn(
  http: BrowserHttpClient,
  cookies: CookieStore,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  req: ProcessSessionRequest,
): Promise<ProcessSessionResult> {
  const baseUrl = `${wiz.paBaseUrl.replace(/\/$/, "")}${schema.getSchema().processSessionPath}`;
  const rid = Math.floor(10_000 + Math.random() * 89_999);
  const clientTurnId = crypto.randomUUID().toUpperCase();
  const deviceUuid = req.deviceUuid ?? crypto.randomUUID().toUpperCase();
  const locale = req.locale ?? (wiz.locale || "vi");
  const timezone =
    req.timezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");

  const authHeader = buildGoogleAuthorizationHeader(
    cookies,
    "https://gemini.google.com",
  );
  if (!authHeader) {
    throw new AuthRequiredError(
      "Missing SAPISID / __Secure-3PAPISID cookie for SAPISIDHASH.",
    );
  }

  const headerLines = [
    `Authorization:${authHeader}`,
    `X-Goog-AuthUser:${wiz.accountIndex}`,
    ...(wiz.apiKey ? [`X-Goog-Api-Key:${wiz.apiKey}`] : []),
    ...(wiz.serverToken ? [`X-Server-Token:${wiz.serverToken}`] : []),
    `x-goog-ext-525001261-bin:${encodeExt525001261({
      modeId: req.modeId,
      locale,
      buildLabel: wiz.buildLabel,
      timezone,
      deviceUuid,
    })}`,
    `x-goog-ext-73010989-bin:CAA=`,
    `x-goog-ext-525005358-bin:${encodeExt525005358(clientTurnId)}`,
    `x-goog-ext-73010990-bin:CAAQABgA`,
    `X-WebChannel-Content-Type:application/x-protobuf`,
  ].join("\r\n");

  // Step 1: Handshake POST (count=0) -> obtains SID & gsessionid
  const initUrl = new URL(baseUrl);
  initUrl.searchParams.set("VER", "8");
  initUrl.searchParams.set("RID", String(rid));
  initUrl.searchParams.set("CVER", "22");
  initUrl.searchParams.set("X-HTTP-Session-Id", "gsessionid");
  initUrl.searchParams.set("$httpHeaders", headerLines);
  initUrl.searchParams.set("zx", randomZx());
  initUrl.searchParams.set("t", "1");

  const initRes = await http.request(initUrl.toString(), {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "count=0",
    timeoutMs: 30_000,
  });

  if (initRes.status === 401 || initRes.status === 403) {
    throw new AuthRequiredError(
      `processSession handshake rejected with HTTP ${initRes.status}`,
    );
  }
  const initBody = await initRes.text();
  if (!initRes.ok) {
    throw new Error(
      `processSession handshake failed (HTTP ${initRes.status}): ${initBody.slice(0, 300)}`,
    );
  }

  const gsessionid = initRes.headers.get("x-http-session-id") ?? "";
  const initChunks = parseWebChannelChunks(initBody);
  let sid = "";
  for (const chunk of initChunks) {
    if (
      Array.isArray(chunk) &&
      Array.isArray(chunk[0]) &&
      Array.isArray(chunk[0][1]) &&
      chunk[0][1][0] === "c" &&
      typeof chunk[0][1][1] === "string"
    ) {
      sid = chunk[0][1][1];
      break;
    }
  }
  if (!sid) {
    throw new Error(
      `Could not extract WebChannel SID from handshake: ${initBody.slice(0, 200)}`,
    );
  }

  // Step 2: Open GET downchannel concurrently with sending ofs=0, ofs=1, ofs=2
  const downUrl = new URL(baseUrl);
  if (gsessionid) downUrl.searchParams.set("gsessionid", gsessionid);
  downUrl.searchParams.set("VER", "8");
  downUrl.searchParams.set("RID", "rpc");
  downUrl.searchParams.set("SID", sid);
  downUrl.searchParams.set("CI", "0");
  downUrl.searchParams.set("AID", "0");
  downUrl.searchParams.set("TYPE", "xmlhttp");
  downUrl.searchParams.set("zx", randomZx());
  downUrl.searchParams.set("t", "1");

  const downPromise = http.request(downUrl.toString(), {
    method: "GET",
    timeoutMs: 120_000,
  });

  const postUp = async (ofs: number, dataB64: string, reqRid: number) => {
    const upUrl = new URL(baseUrl);
    upUrl.searchParams.set("VER", "8");
    if (gsessionid) upUrl.searchParams.set("gsessionid", gsessionid);
    upUrl.searchParams.set("SID", sid);
    upUrl.searchParams.set("RID", String(reqRid));
    upUrl.searchParams.set("AID", "0");
    upUrl.searchParams.set("zx", randomZx());
    upUrl.searchParams.set("t", "1");

    const form = new URLSearchParams();
    form.set("count", "1");
    form.set("ofs", String(ofs));
    form.set("req0___data__", dataB64);

    const r = await http.request(upUrl.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      timeoutMs: 30_000,
    });
    if (!r.ok) {
      const msg = await r.text();
      throw new Error(
        `processSession upload ofs=${ofs} failed (HTTP ${r.status}): ${msg.slice(0, 200)}`,
      );
    }
  };

  await postUp(
    0,
    encodeProcessSessionInitPayload({
      modeId: req.modeId,
      locale,
      clientTurnId,
      conversationId: req.conversationId,
      waaToken: req.waaToken,
      turnSeq: req.turnSeq,
    }),
    rid + 1,
  );
  await postUp(1, encodeProcessSessionPromptPayload(req.prompt), rid + 2);
  await postUp(2, encodeProcessSessionEndPayload(), rid + 3);

  const downRes = await downPromise;
  const downText = await downRes.text();
  if (!downRes.ok) {
    throw new Error(
      `processSession downchannel failed (HTTP ${downRes.status}): ${downText.slice(0, 300)}`,
    );
  }

  const parsed = parseProcessSessionStream(downText, req.modeId);
  if (!parsed.text && !parsed.artifacts.length) {
    if (!req.waaToken) {
      throw new BotGuardRequiredError(
        "processSession returned empty response (BotGuard/WAA token may be required).",
      );
    }
    throw new Error(
      `processSession returned no text. Raw frames preview: ${downText.slice(0, 300)}`,
    );
  }

  return parsed;
}

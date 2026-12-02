import fs from "node:fs";
import path from "node:path";
import {
  BASELINE_PROTOCOL,
  BASELINE_RPCIDS,
  buildStreamGenerateInnerReq,
  decodeProtoFields,
  encodeExt525001261,
  extractArtifactsFromCandidate,
  extractBundleUrlsFromHtml,
  extractImagesFromCand12,
  extractMediaFromCand12,
  extractPendingTaskFromStatusContainer,
  fieldAsString,
  fieldAsSubMessage,
  findField,
  parseBatchExecuteResponse,
  parseListConversationTurnsResponse,
  parseProcessSessionStream,
  parseSearchConversationsResponse,
  parseStreamGenerateResponse,
  parseUserStatusResponse,
  parseWebChannelChunks,
  parseWizGlobalDataFromHtml,
  resolveWizBootstrapFields,
} from "../../dist/index.js";
import { analyzeBundles } from "./bundle-analyzer.mjs";
import {
  makeTimestampSlug,
  REPORTS_DIR,
  resolveProbeOutputPath,
  writeJsonUtf8,
} from "./paths.mjs";
import {
  collectSecretsFromWiz,
  redactHeaders,
  redactObject,
  redactUrl,
} from "./redact.mjs";

function decodeHarContentText(content) {
  if (!content || typeof content.text !== "string") return "";
  if (content.encoding === "base64") {
    return Buffer.from(content.text, "base64").toString("utf8");
  }
  return content.text;
}

function normalizeHeaderList(headers) {
  if (!headers) return [];
  if (Array.isArray(headers)) {
    return headers.map((h) => ({
      name: String(h?.name ?? ""),
      value: String(h?.value ?? ""),
    }));
  }
  if (typeof headers === "object") {
    return Object.entries(headers).map(([name, value]) => ({
      name,
      value: String(value ?? ""),
    }));
  }
  return [];
}

function getHeaderValue(headers, targetName) {
  const lower = targetName.toLowerCase();
  for (const h of normalizeHeaderList(headers)) {
    if (h.name.toLowerCase() === lower) return h.value;
  }
  return undefined;
}

function extractPostBodyText(request) {
  if (!request) return "";
  if (typeof request.postData === "string") return request.postData;
  if (typeof request.postData?.text === "string") return request.postData.text;
  if (Array.isArray(request.postData?.params) && request.postData.params.length > 0) {
    const usp = new URLSearchParams();
    for (const p of request.postData.params) {
      if (p?.name) usp.append(p.name, p.value ?? "");
    }
    return usp.toString();
  }
  return "";
}

export function classifyEntryUrl(rawUrl) {
  if (typeof rawUrl !== "string") return "other";
  if (/^https:\/\/gemini\.google\.com(\/u\/\d+)?\/app(\?|$|#)/i.test(rawUrl)) {
    return "appHtml";
  }
  if (rawUrl.includes("/_/js/")) return "jsBundle";
  if (rawUrl.includes("/_/BardChatUi/data/batchexecute")) return "batchexecute";
  if (rawUrl.includes("StreamGenerate")) return "streamGenerate";
  if (rawUrl.includes("processSession")) return "processSession";
  if (rawUrl.includes("push.clients6.google.com/upload")) return "upload";
  if (
    rawUrl.includes("/gg-dl/") ||
    rawUrl.includes("/rd-gg-dl/") ||
    rawUrl.includes("/rd-gg/") ||
    rawUrl.includes("contribution.usercontent.google.com/download")
  ) {
    return "ggdl";
  }
  return "other";
}

export function loadNormalizedCapture(inputPath) {
  const resolved = path.resolve(inputPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Input path does not exist: ${resolved}`);
  }
  const stat = fs.statSync(resolved);

  if (stat.isDirectory()) {
    const captureJson = path.join(resolved, "capture.json");
    if (!fs.existsSync(captureJson)) {
      throw new Error(`Capture directory does not contain capture.json: ${resolved}`);
    }
    const raw = JSON.parse(fs.readFileSync(captureJson, "utf8"));
    const list = Array.isArray(raw.entries) ? raw.entries : [];
    const entries = list.map((e, index) => ({
      index,
      method: e.method ?? "GET",
      url: e.url ?? "",
      category: classifyEntryUrl(e.url ?? ""),
      status: Number(e.status ?? 0),
      mimeType: e.mimeType ?? "",
      requestHeaders: normalizeHeaderList(e.requestHeaders),
      responseHeaders: normalizeHeaderList(e.responseHeaders),
      requestBody: typeof e.requestBody === "string" ? e.requestBody : "",
      responseBody: typeof e.responseBody === "string" ? e.responseBody : "",
    }));
    return {
      sourceType: "capture-dir",
      sourcePath: resolved,
      entries,
    };
  }

  const har = JSON.parse(fs.readFileSync(resolved, "utf8"));
  const rawEntries = Array.isArray(har?.log?.entries) ? har.log.entries : [];
  const entries = rawEntries.map((e, index) => {
    const url = e?.request?.url ?? "";
    const status = Number(e?.response?.status ?? 0);
    const mimeType = e?.response?.content?.mimeType ?? "";
    const isTextLike =
      !mimeType ||
      mimeType.includes("text") ||
      mimeType.includes("json") ||
      mimeType.includes("javascript") ||
      mimeType.includes("html") ||
      mimeType.includes("xml") ||
      mimeType.includes("x-www-form-urlencoded");
    const responseBody = isTextLike ? decodeHarContentText(e?.response?.content) : "";
    return {
      index,
      method: e?.request?.method ?? "GET",
      url,
      category: classifyEntryUrl(url),
      status,
      mimeType,
      requestHeaders: normalizeHeaderList(e?.request?.headers),
      responseHeaders: normalizeHeaderList(e?.response?.headers),
      requestBody: extractPostBodyText(e?.request),
      responseBody,
    };
  });

  return {
    sourceType: "har",
    sourcePath: resolved,
    entries,
  };
}

function invertFieldMap(map) {
  const out = new Map();
  for (const [name, num] of Object.entries(map)) {
    if (typeof num === "number") out.set(num, name);
  }
  return out;
}

export function decodeExt525001261Header(rawValue, extFieldMap = BASELINE_PROTOCOL.ext525001261) {
  const trimmed = String(rawValue ?? "").trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      return {
        format: "json",
        length: Array.isArray(parsed) ? parsed.length : 0,
        locale: typeof parsed?.[6] === "string" ? parsed[6] : undefined,
        deviceUuid: typeof parsed?.[16] === "string" ? parsed[16] : undefined,
        buildLabel:
          Array.isArray(parsed?.[17]) && typeof parsed[17][0] === "string"
            ? parsed[17][0]
            : undefined,
        timezone: typeof parsed?.[27] === "string" ? parsed[27] : undefined,
      };
    } catch {
      return { format: "invalid-json" };
    }
  }

  let buf;
  try {
    buf = Buffer.from(trimmed, "base64");
  } catch {
    return { format: "invalid-base64" };
  }
  const fields = decodeProtoFields(buf);
  if (!fields) {
    return { format: "invalid-protobuf", byteLength: buf.length };
  }

  const knownFieldNames = invertFieldMap(extFieldMap);
  const decodedFields = [];
  const extractedParams = {
    modeId: "",
    locale: "en",
    buildLabel: "",
    timezone: "UTC",
    deviceUuid: "",
    modeCategory: undefined,
    thinkingLevel: undefined,
    modeVariantId: undefined,
  };

  for (const fld of fields) {
    const knownName = knownFieldNames.get(fld.f) ?? (fld.f === 12 ? "unknown12" : fld.f === 20 ? "timestampBlock" : null);
    let preview;
    if (fld.wt === "varint") {
      preview = Number(fld.v);
    } else if (fld.wt === "bytes" && fld.b) {
      const sub = decodeProtoFields(fld.b);
      if (sub && sub.length > 0 && fld.f === extFieldMap.buildLabelContainer) {
        const bl = fieldAsString(findField(sub, 1));
        preview = { subFields: sub.map((s) => ({ f: s.f, wt: s.wt })), buildLabel: bl };
        if (bl) extractedParams.buildLabel = bl;
      } else if (sub && sub.length > 0 && fld.f === 20) {
        const tz = fieldAsString(findField(sub, 3));
        preview = { subFields: sub.map((s) => ({ f: s.f, wt: s.wt })), timezone: tz };
        if (tz) extractedParams.timezone = tz;
      } else {
        const str = Buffer.from(fld.b).toString("utf8");
        const printable = /^[\x20-\x7E\u00A0-\uFFFF]*$/.test(str);
        preview = printable ? str : `<bytes len=${fld.b.length}>`;
      }
    } else {
      preview = `<${fld.wt}>`;
    }

    if (fld.f === extFieldMap.modeId && typeof preview === "string") extractedParams.modeId = preview;
    if (fld.f === extFieldMap.locale && typeof preview === "string") extractedParams.locale = preview;
    if (fld.f === extFieldMap.hub && typeof preview === "string") extractedParams.deviceUuid = preview;
    if (fld.f === extFieldMap.modeCategory && typeof preview === "number") extractedParams.modeCategory = preview;
    if (fld.f === extFieldMap.thinkingLevel && typeof preview === "number") extractedParams.thinkingLevel = preview;
    if (fld.f === extFieldMap.modeVariantId && typeof preview === "string") extractedParams.modeVariantId = preview;
    if (fld.f === extFieldMap.timezone && typeof preview === "string") extractedParams.timezone = preview;

    decodedFields.push({
      field: fld.f,
      wireType: fld.wt,
      knownName,
      value: preview,
    });
  }

  // Diff against encodeExt525001261
  const oursB64 = encodeExt525001261({
    modeId: extractedParams.modeId || "default",
    locale: extractedParams.locale || "en",
    buildLabel: extractedParams.buildLabel || "boq_gemini-web-uiserver_unknown",
    timezone: extractedParams.timezone || "UTC",
    deviceUuid: extractedParams.deviceUuid || "00000000-0000-0000-0000-000000000000",
    modeCategory: extractedParams.modeCategory,
    thinkingLevel: extractedParams.thinkingLevel,
    modeVariantId: extractedParams.modeVariantId,
    fields: extFieldMap,
  });
  const ourFields = decodeProtoFields(Buffer.from(oursB64, "base64")) ?? [];

  const browserMap = new Map(fields.map((x) => [x.f, x]));
  const ourMap = new Map(ourFields.map((x) => [x.f, x]));

  const missingInOurs = [];
  const wireTypeMismatches = [];
  for (const [fNum, bFld] of browserMap) {
    const oFld = ourMap.get(fNum);
    if (!oFld) {
      missingInOurs.push({
        field: fNum,
        wireType: bFld.wt,
        knownName: knownFieldNames.get(fNum) ?? null,
      });
    } else if (oFld.wt !== bFld.wt) {
      wireTypeMismatches.push({
        field: fNum,
        browserWireType: bFld.wt,
        ourWireType: oFld.wt,
      });
    }
  }
  const extraInOurs = [];
  for (const [fNum, oFld] of ourMap) {
    if (!browserMap.has(fNum)) {
      extraInOurs.push({
        field: fNum,
        wireType: oFld.wt,
        knownName: knownFieldNames.get(fNum) ?? null,
      });
    }
  }

  const unknownFields = decodedFields
    .filter((d) => d.knownName === null)
    .map((d) => ({ field: d.field, wireType: d.wireType, value: d.value }));

  return {
    format: "protobuf",
    decodedFields,
    unknownFields,
    diffVsOurs: {
      inSync:
        missingInOurs.length === 0 &&
        wireTypeMismatches.length === 0,
      missingInOurs,
      extraInOurs,
      wireTypeMismatches,
    },
  };
}

export function analyzeStreamGenerateInnerReq(
  requestBody,
  streamFieldMap = BASELINE_PROTOCOL.streamGenerateReq,
) {
  let fReqStr = "";
  try {
    const params = new URLSearchParams(requestBody);
    fReqStr = params.get("f.req") ?? "";
  } catch {
    return null;
  }
  if (!fReqStr) return null;

  let outer;
  try {
    outer = JSON.parse(fReqStr);
  } catch {
    return { parseError: "Invalid f.req JSON" };
  }
  if (!Array.isArray(outer) || typeof outer[1] !== "string") {
    return { parseError: "Unexpected StreamGenerate f.req outer envelope" };
  }
  let innerReq;
  try {
    innerReq = JSON.parse(outer[1]);
  } catch {
    return { parseError: "Invalid innerReq JSON" };
  }
  if (!Array.isArray(innerReq)) {
    return { parseError: "innerReq is not an array" };
  }

  const promptBlock = Array.isArray(innerReq[0]) ? innerReq[0] : [];
  const localeArr = Array.isArray(innerReq[1]) ? innerReq[1] : [];
  const convArr = Array.isArray(innerReq[2]) ? innerReq[2] : [];

  const featureModeRaw =
    innerReq[(streamFieldMap.featureMode ?? BASELINE_PROTOCOL.streamGenerateReq.featureMode) - 1];
  const featureMode =
    typeof featureModeRaw === "number" ? featureModeRaw : undefined;
  const featureSlot = innerReq[streamFieldMap.featureModes - 1];
  const featureModeIds =
    Array.isArray(featureSlot) && Array.isArray(featureSlot[0])
      ? featureSlot[0].filter((x) => typeof x === "number")
      : undefined;
  const modeCategory =
    typeof innerReq[streamFieldMap.requestedModeCategory - 1] === "number"
      ? innerReq[streamFieldMap.requestedModeCategory - 1]
      : undefined;
  const thinkingLevel =
    typeof innerReq[streamFieldMap.thinkingLevel - 1] === "number"
      ? innerReq[streamFieldMap.thinkingLevel - 1]
      : undefined;

  const expectedInner = buildStreamGenerateInnerReq(
    {
      prompt: typeof promptBlock[0] === "string" ? promptBlock[0] : "",
      conversationId: typeof convArr[0] === "string" ? convArr[0] : undefined,
      responseId: typeof convArr[1] === "string" ? convArr[1] : undefined,
      choiceId: typeof convArr[2] === "string" ? convArr[2] : undefined,
      featureMode,
      modeCategory,
      thinkingLevel,
    },
    typeof localeArr[0] === "string" ? localeArr[0] : "en",
    streamFieldMap,
  );

  const browserPopulatedIndices = [];
  for (let i = 0; i < innerReq.length; i++) {
    if (innerReq[i] !== null && innerReq[i] !== undefined) {
      browserPopulatedIndices.push(i);
    }
  }
  const expectedPopulatedIndices = [];
  for (let i = 0; i < expectedInner.length; i++) {
    if (expectedInner[i] !== null && expectedInner[i] !== undefined) {
      expectedPopulatedIndices.push(i);
    }
  }

  const extraPopulatedInBrowser = browserPopulatedIndices
    .filter((idx) => !expectedPopulatedIndices.includes(idx))
    .map((idx) => ({
      index: idx,
      protoField: idx + 1,
      type: Array.isArray(innerReq[idx]) ? "array" : typeof innerReq[idx],
      sample: innerReq[idx],
    }));

  const missingInBrowser = expectedPopulatedIndices.filter(
    (idx) => !browserPopulatedIndices.includes(idx),
  );

  return {
    innerReqLength: innerReq.length,
    promptLength: typeof promptBlock[0] === "string" ? promptBlock[0].length : 0,
    hasAttachments: Array.isArray(promptBlock[3]) && promptBlock[3].length > 0,
    locale: typeof localeArr[0] === "string" ? localeArr[0] : undefined,
    hasConversationId: Boolean(convArr[0]),
    featureMode,
    featureModeIds,
    modeCategory,
    thinkingLevel,
    browserPopulatedIndices,
    expectedPopulatedIndices,
    extraPopulatedInBrowser,
    missingInBrowser,
  };
}

function hasNonEmptyNestedValue(node, depth = 0) {
  if (node === null || node === undefined || depth > 8) return false;
  if (Array.isArray(node)) {
    return node.some((item) => hasNonEmptyNestedValue(item, depth + 1));
  }
  if (typeof node === "object") {
    return Object.values(node).some((val) => hasNonEmptyNestedValue(val, depth + 1));
  }
  return true;
}

export function detectCandStructuralAnomalies(cand, root = null) {
  const anomalies = [];
  if (!Array.isArray(cand)) return anomalies;

  const f12 = cand[12];
  if (f12 !== null && f12 !== undefined) {
    const imgs = extractImagesFromCand12(f12);
    const media = extractMediaFromCand12(f12);
    const dictKeys =
      Array.isArray(f12) &&
      f12[0] &&
      typeof f12[0] === "object" &&
      !Array.isArray(f12[0])
        ? Object.keys(f12[0])
        : [];
    const unknownDictKeys = dictKeys.filter(
      (k) => !["8", "60", "87", "57"].includes(k),
    );
    const hasLegacyImgArray =
      Array.isArray(f12) && Array.isArray(f12[7]) && Array.isArray(f12[7][0]);

    if (unknownDictKeys.length > 0) {
      anomalies.push({
        code: "UNKNOWN_CAND_SHAPE",
        location: "cand[12][0]",
        detail: `Unrecognized cand[12][0] dictionary keys: ${unknownDictKeys.join(", ")}`,
      });
    } else if (
      imgs.length === 0 &&
      media.length === 0 &&
      !hasLegacyImgArray &&
      hasNonEmptyNestedValue(f12)
    ) {
      anomalies.push({
        code: "UNKNOWN_CAND_SHAPE",
        location: "cand[12]",
        detail: "Non-empty cand[12] produced 0 images and 0 media items",
      });
    }
  }

  const f30 = cand[30];
  if (Array.isArray(f30) && f30.length > 0) {
    const arts = extractArtifactsFromCandidate(cand);
    if (arts.length === 0) {
      anomalies.push({
        code: "UNKNOWN_CAND_SHAPE",
        location: "cand[30]",
        detail: `Non-empty cand[30] (${f30.length} items) produced 0 artifacts`,
      });
    }
  }

  if (root && Array.isArray(root) && root[2] !== null && root[2] !== undefined) {
    const hasNonEmptyRoot2 =
      typeof root[2] === "object"
        ? Array.isArray(root[2])
          ? root[2].length > 0
          : Object.keys(root[2]).length > 0
        : true;
    const task = extractPendingTaskFromStatusContainer(root[2]);
    if (hasNonEmptyRoot2 && !task) {
      anomalies.push({
        code: "UNKNOWN_CAND_SHAPE",
        location: "root[2]",
        detail: "Non-empty root[2] status container did not match pendingTask shape",
      });
    }
  }

  return anomalies;
}

function inspectStreamGenerateResponseFrames(rawText) {
  const anomalies = [];
  const cleaned = rawText.replace(/^\)\]\}'\s*/, "");
  const lines = cleaned.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("[")) continue;
    let outer;
    try {
      outer = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!Array.isArray(outer)) continue;

    for (const entry of outer) {
      if (!Array.isArray(entry) || entry[0] !== "wrb.fr" || typeof entry[2] !== "string") {
        continue;
      }
      let root;
      try {
        root = JSON.parse(entry[2]);
      } catch {
        continue;
      }
      if (!Array.isArray(root)) continue;
      if (root[2] !== null && root[2] !== undefined && !Array.isArray(root[4])) {
        anomalies.push(...detectCandStructuralAnomalies([], root));
      }
      if (Array.isArray(root[4])) {
        for (const cand of root[4]) {
          anomalies.push(...detectCandStructuralAnomalies(cand, root));
        }
      }
    }
  }
  return anomalies;
}

function inspectTurnsRawAnomalies(rawData) {
  const anomalies = [];
  const data = Array.isArray(rawData) ? rawData : [];
  const rawTurns = Array.isArray(data[0]) ? data[0] : [];
  for (const raw of rawTurns) {
    if (!Array.isArray(raw)) continue;
    const respBlock = Array.isArray(raw[3]) ? raw[3] : [];
    const choices = Array.isArray(respBlock[0]) ? respBlock[0] : [];
    for (const cand of choices) {
      anomalies.push(...detectCandStructuralAnomalies(cand, null));
    }
  }
  return anomalies;
}

function extractRpcidFromUrlOrBody(url, body) {
  try {
    const u = new URL(url);
    const q = u.searchParams.get("rpcids");
    if (q) return q;
  } catch {
    // ignore
  }
  try {
    const params = new URLSearchParams(body);
    const fReq = params.get("f.req");
    if (fReq) {
      const parsed = JSON.parse(fReq);
      const id = parsed?.[0]?.[0]?.[0];
      if (typeof id === "string") return id;
    }
  } catch {
    // ignore
  }
  return "unknown";
}

function invertRpcMap(map) {
  const out = {};
  for (const [name, id] of Object.entries(map)) {
    out[id] = name;
  }
  return out;
}

export function analyzeCaptureData(capture, options = {}) {
  const entries = capture.entries ?? [];
  const secrets = new Set();

  // 1. Collect concrete secrets from requests & /app HTML first
  for (const e of entries) {
    if (e.requestBody) {
      try {
        const at = new URLSearchParams(e.requestBody).get("at");
        if (at && at.length >= 6) secrets.add(at);
      } catch {
        // ignore
      }
    }
    const srvTok = getHeaderValue(e.requestHeaders, "x-server-token");
    if (srvTok && srvTok.length >= 6) secrets.add(srvTok);
  }

  // Categorize entries
  const appEntries = entries.filter((e) => e.category === "appHtml");
  const jsEntries = entries.filter((e) => e.category === "jsBundle");
  const batchEntries = entries.filter((e) => e.category === "batchexecute");
  const streamEntries = entries.filter((e) => e.category === "streamGenerate");
  const psEntries = entries.filter((e) => e.category === "processSession");
  const uploadEntries = entries.filter((e) => e.category === "upload");
  const ggdlEntries = entries.filter((e) => e.category === "ggdl");

  // 2. Analyze /app bootstrap HTML
  const appReports = [];
  for (const e of appEntries) {
    if (!e.responseBody) continue;
    let wizRaw = null;
    try {
      wizRaw = parseWizGlobalDataFromHtml(e.responseBody);
    } catch {
      wizRaw = null;
    }
    const bundleUrls = extractBundleUrlsFromHtml(e.responseBody);
    const resolved = wizRaw ? resolveWizBootstrapFields(wizRaw, bundleUrls) : null;
    for (const s of collectSecretsFromWiz(wizRaw, resolved)) {
      secrets.add(s);
    }
    appReports.push({
      url: redactUrl(e.url),
      status: e.status,
      hasWizGlobalData: Boolean(wizRaw),
      bundleUrlCount: bundleUrls.length,
      buildLabel: resolved?.buildLabel || null,
      locale: resolved?.locale || null,
      hasAt: Boolean(resolved?.at),
      hasFSid: Boolean(resolved?.fSid),
      hasApiKey: Boolean(resolved?.apiKey),
      hasServerToken: Boolean(resolved?.serverToken),
      hasUploadUrl: Boolean(resolved?.uploadUrl),
      hasPushId: Boolean(resolved?.pushId),
      hasClientPctx: Boolean(resolved?.clientPctx),
      hasGaiaId: Boolean(resolved?.gaiaId),
    });
  }

  // 3. Analyze JS bundles
  const bundles = jsEntries
    .filter((e) => e.responseBody && e.responseBody.length > 0)
    .map((e) => ({ url: e.url, text: e.responseBody }));
  const bundleReport =
    bundles.length > 0
      ? analyzeBundles(bundles, {
          alwaysDumpSnippets: options.alwaysDumpSnippets,
          writeSnippets: options.writeSnippets,
          snippetsDir: options.snippetsDir,
          timestampSlug: options.timestampSlug,
        })
      : null;

  const activeExtMap =
    bundleReport?.coverage?.protocol?.ext525001261?.items
      ? Object.fromEntries(
          Object.entries(BASELINE_PROTOCOL.ext525001261).map(([k, baseVal]) => {
            const item = bundleReport.coverage.protocol.ext525001261.items[k];
            return [k, item?.status === "CHANGED" ? item.extracted : baseVal];
          }),
        )
      : BASELINE_PROTOCOL.ext525001261;

  const activeSgMap =
    bundleReport?.coverage?.protocol?.streamGenerateReq?.items
      ? Object.fromEntries(
          Object.entries(BASELINE_PROTOCOL.streamGenerateReq).map(([k, baseVal]) => {
            const item = bundleReport.coverage.protocol.streamGenerateReq.items[k];
            return [k, item?.status === "CHANGED" ? item.extracted : baseVal];
          }),
        )
      : BASELINE_PROTOCOL.streamGenerateReq;

  const activeUserStatusMap =
    bundleReport?.coverage?.protocol?.userStatus?.items
      ? Object.fromEntries(
          Object.entries(BASELINE_PROTOCOL.userStatus).map(([k, baseVal]) => {
            const item = bundleReport.coverage.protocol.userStatus.items[k];
            return [k, item?.status === "CHANGED" ? item.extracted : baseVal];
          }),
        )
      : BASELINE_PROTOCOL.userStatus;

  const rpcIdToName = invertRpcMap(BASELINE_RPCIDS);
  if (bundleReport?.coverage?.rpcids?.items) {
    for (const [method, info] of Object.entries(bundleReport.coverage.rpcids.items)) {
      const id = info.extracted ?? info.value;
      if (typeof id === "string") rpcIdToName[id] = method;
    }
  }
  if (bundleReport?.newlyDiscovered?.rpcids) {
    for (const [method, id] of Object.entries(bundleReport.newlyDiscovered.rpcids)) {
      rpcIdToName[id] = method;
    }
  }

  // 4. Analyze batchexecute entries
  const anomalies = [];
  const batchexecuteReports = [];
  const rpcSummary = {};

  for (const e of batchEntries) {
    const rpcid = extractRpcidFromUrlOrBody(e.url, e.requestBody);
    const methodName = rpcIdToName[rpcid] ?? null;
    rpcSummary[rpcid] = (rpcSummary[rpcid] ?? 0) + 1;

    const extHeader = getHeaderValue(e.requestHeaders, "x-goog-ext-525001261-bin");
    const extDecoded = extHeader ? decodeExt525001261Header(extHeader, activeExtMap) : null;

    if (!e.responseBody) {
      batchexecuteReports.push({
        entryIndex: e.index,
        rpcid,
        methodName,
        status: e.status,
        parseStatus: "EMPTY_RESPONSE_BODY",
        ext525001261Format: extDecoded?.format ?? null,
      });
      continue;
    }

    const targets = rpcid.includes(",") ? rpcid.split(",") : [rpcid];
    for (const targetRpc of targets) {
      try {
        const parsed = parseBatchExecuteResponse(e.responseBody, targetRpc);
        let domainCheck = null;
        if (targetRpc === BASELINE_RPCIDS.GetUserStatus || methodName === "GetUserStatus") {
          const cap = parseUserStatusResponse(parsed.data, undefined, activeUserStatusMap);
          domainCheck = {
            modesCount: cap.modes.length,
            policyParsed: cap.policyParsed,
            toolsCount: cap.tools.length,
            accountCapabilitiesCount: cap.accountCapabilities.length,
          };
          if (cap.modes.length === 0 && parsed.data != null) {
            anomalies.push({
              code: "EMPTY_PARSE_RESULT",
              entryIndex: e.index,
              rpcid: targetRpc,
              detail: "GetUserStatus returned non-null payload but parsed 0 modes",
            });
          }
        } else if (
          targetRpc === BASELINE_RPCIDS.ListConversationTurns ||
          methodName === "ListConversationTurns"
        ) {
          const turnsRes = parseListConversationTurnsResponse(parsed.data, "");
          const turnAnomalies = inspectTurnsRawAnomalies(parsed.data);
          for (const a of turnAnomalies) {
            anomalies.push({ ...a, entryIndex: e.index, rpcid: targetRpc });
          }
          domainCheck = {
            rawTurnCount: turnsRes.rawTurnCount,
            parsedTurnCount: turnsRes.turns.length,
            emptyTurnCount: turnsRes.turns.filter(
              (t) =>
                !t.prompt &&
                !t.responseText &&
                !t.images?.length &&
                !t.media?.length &&
                !t.artifacts?.length &&
                !t.pendingTask,
            ).length,
          };
          if (
            turnsRes.rawTurnCount > 0 &&
            domainCheck.emptyTurnCount === turnsRes.turns.length
          ) {
            anomalies.push({
              code: "EMPTY_PARSE_RESULT",
              entryIndex: e.index,
              rpcid: targetRpc,
              detail: `ListConversationTurns returned ${turnsRes.rawTurnCount} turns but all parsed empty`,
            });
          }
        } else if (
          targetRpc === BASELINE_RPCIDS.SearchConversations ||
          methodName === "SearchConversations"
        ) {
          const hits = parseSearchConversationsResponse(parsed.data);
          domainCheck = { hitCount: hits.length };
        }

        batchexecuteReports.push({
          entryIndex: e.index,
          rpcid: targetRpc,
          methodName: rpcIdToName[targetRpc] ?? methodName,
          status: e.status,
          parseStatus: parsed.errorCode !== undefined ? `RPC_ERROR_${parsed.errorCode}` : "OK",
          errorCode: parsed.errorCode ?? null,
          ext525001261Format: extDecoded?.format ?? null,
          domainCheck,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        anomalies.push({
          code: "BATCHEXECUTE_PARSE_ERROR",
          entryIndex: e.index,
          rpcid: targetRpc,
          detail: msg,
        });
        batchexecuteReports.push({
          entryIndex: e.index,
          rpcid: targetRpc,
          methodName: rpcIdToName[targetRpc] ?? methodName,
          status: e.status,
          parseStatus: "PARSE_ERROR",
          error: msg,
        });
      }
    }
  }

  // 5. Analyze StreamGenerate entries
  const streamReports = [];
  for (const e of streamEntries) {
    const extHeader = getHeaderValue(e.requestHeaders, "x-goog-ext-525001261-bin");
    const extAnalysis = extHeader ? decodeExt525001261Header(extHeader, activeExtMap) : null;
    const innerReqAnalysis = e.requestBody
      ? analyzeStreamGenerateInnerReq(e.requestBody, activeSgMap)
      : null;

    if (extAnalysis?.diffVsOurs && !extAnalysis.diffVsOurs.inSync) {
      anomalies.push({
        code: "EXT525001261_DIFF",
        entryIndex: e.index,
        detail: `x-goog-ext-525001261-bin header has ${extAnalysis.diffVsOurs.missingInOurs.length} field(s) missing in encodeExt525001261`,
        missingInOurs: extAnalysis.diffVsOurs.missingInOurs,
      });
    }
    if (innerReqAnalysis?.extraPopulatedInBrowser?.length > 0) {
      anomalies.push({
        code: "INNER_REQ_EXTRA_FIELDS",
        entryIndex: e.index,
        detail: `StreamGenerate innerReq has populated proto fields not emitted by buildStreamGenerateInnerReq: ${innerReqAnalysis.extraPopulatedInBrowser.map((x) => x.protoField).join(", ")}`,
      });
    }

    let parseResult = null;
    let parseError = null;
    if (e.responseBody && e.responseBody.trim().length > 0) {
      const frameAnomalies = inspectStreamGenerateResponseFrames(e.responseBody);
      for (const a of frameAnomalies) {
        anomalies.push({ ...a, entryIndex: e.index, endpoint: "StreamGenerate" });
      }
      try {
        const res = parseStreamGenerateResponse(e.responseBody, "probe");
        parseResult = {
          conversationId: res.conversationId || null,
          responseId: res.responseId || null,
          choiceId: res.choiceId || null,
          textLength: res.text.length,
          thoughtsLength: res.thoughts?.length ?? 0,
          artifactCount: res.artifacts.length,
          imageCount: res.images?.length ?? 0,
          mediaCount: res.media?.length ?? 0,
          pendingTask: res.pendingTask ?? null,
        };
        if (
          !res.text &&
          res.artifacts.length === 0 &&
          !res.images?.length &&
          !res.media?.length &&
          !res.pendingTask
        ) {
          anomalies.push({
            code: "EMPTY_PARSE_RESULT",
            entryIndex: e.index,
            endpoint: "StreamGenerate",
            detail: "Non-empty StreamGenerate payload parsed 0 text/artifacts/images/media/pendingTask",
          });
        }
      } catch (err) {
        parseError = err instanceof Error ? err.message : String(err);
        anomalies.push({
          code: "STREAM_GENERATE_PARSE_ERROR",
          entryIndex: e.index,
          detail: parseError,
        });
      }
    }

    streamReports.push({
      entryIndex: e.index,
      status: e.status,
      ext525001261: extAnalysis,
      innerReq: innerReqAnalysis,
      responseLength: e.responseBody.length,
      parseResult,
      parseError,
    });
  }

  // 6. Analyze processSession entries (including $httpHeaders ext-525001261 & downchannel chunks)
  const psExtHeaders = [];
  const psDownchannels = [];
  for (const e of psEntries) {
    try {
      const u = new URL(e.url);
      const hh = u.searchParams.get("$httpHeaders");
      if (hh) {
        const m = hh.match(/x-goog-ext-525001261-bin\s*:\s*([^\r\n]+)/i);
        if (m?.[1]) {
          const decoded = decodeExt525001261Header(m[1], activeExtMap);
          psExtHeaders.push({ entryIndex: e.index, decoded });
          if (decoded?.diffVsOurs && !decoded.diffVsOurs.inSync) {
            anomalies.push({
              code: "EXT525001261_DIFF",
              entryIndex: e.index,
              endpoint: "processSession",
              detail: `processSession x-goog-ext-525001261-bin has ${decoded.diffVsOurs.missingInOurs.length} field(s) missing in encodeExt525001261`,
              missingInOurs: decoded.diffVsOurs.missingInOurs,
            });
          }
        }
      }
    } catch {
      // ignore
    }

    if (e.method === "GET" && e.responseBody && e.responseBody.trim().length > 0) {
      const chunks = parseWebChannelChunks(e.responseBody);
      const parsed = parseProcessSessionStream(e.responseBody, "probe");
      psDownchannels.push({
        entryIndex: e.index,
        status: e.status,
        chunkCount: chunks.length,
        conversationId: parsed.conversationId || null,
        responseId: parsed.responseId || null,
        textLength: parsed.text.length,
        thoughtsLength: parsed.thoughts?.length ?? 0,
        artifactCount: parsed.artifacts.length,
      });
    }
  }

  // 7. Summarize upload & gg-dl entries
  const uploadReports = uploadEntries.map((e) => ({
    entryIndex: e.index,
    method: e.method,
    url: redactUrl(e.url),
    status: e.status,
    requestHeaders: redactHeaders(e.requestHeaders),
  }));

  const ggdlReports = ggdlEntries.map((e) => ({
    entryIndex: e.index,
    method: e.method,
    url: redactUrl(e.url),
    status: e.status,
    mimeType: e.mimeType,
  }));

  const rawReport = {
    generatedAt: new Date().toISOString(),
    sourceType: capture.sourceType,
    sourcePath: capture.sourcePath,
    summary: {
      totalEntries: entries.length,
      counts: {
        appHtml: appEntries.length,
        jsBundles: jsEntries.length,
        batchexecute: batchEntries.length,
        streamGenerate: streamEntries.length,
        processSession: psEntries.length,
        upload: uploadEntries.length,
        ggdl: ggdlEntries.length,
      },
      anomalyCount: anomalies.length,
    },
    anomalies,
    appBootstrap: appReports,
    bundleAnalysis: bundleReport,
    batchexecute: {
      rpcCounts: rpcSummary,
      entries: batchexecuteReports,
    },
    streamGenerate: streamReports,
    processSession: {
      totalRequests: psEntries.length,
      ext525001261Samples: psExtHeaders.slice(0, 5),
      downchannels: psDownchannels,
    },
    uploads: uploadReports,
    mediaDownloads: ggdlReports,
  };

  return redactObject(rawReport, [...secrets]);
}

export function analyzeCaptureAndWriteReport(inputPath, options = {}) {
  const ts = options.timestampSlug ?? makeTimestampSlug();
  const capture = loadNormalizedCapture(inputPath);
  const report = analyzeCaptureData(capture, {
    ...options,
    timestampSlug: ts,
  });

  const baseName = path
    .basename(capture.sourcePath)
    .replace(/[^A-Za-z0-9._-]+/g, "_");
  const reportPath = resolveProbeOutputPath(
    options.outPath,
    REPORTS_DIR,
    `${baseName}-${ts}.json`,
  );
  writeJsonUtf8(reportPath, report);

  return {
    report,
    reportPath,
    snippetFiles: report.bundleAnalysis?.snippetFiles ?? [],
  };
}

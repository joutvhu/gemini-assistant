import fs from "node:fs";
import path from "node:path";
import {
  BASELINE_ENUMS,
  BASELINE_PROTOCOL,
  BASELINE_RPCIDS,
  BASELINE_WIZ_KEYS,
  extractBundleUrlsFromHtml,
  extractEnumsFromBundle,
  extractProcessSessionPathFromBundle,
  extractProtocolFromBundle,
  extractRpcIdsFromBundle,
  extractWaaApiKeyFromBundle,
  extractWizKeysFromBundle,
  getDefaultBrowserProfile,
  orderBundleUrls,
} from "../../dist/index.js";
import {
  makeTimestampSlug,
  SNIPPETS_DIR,
  writeTextUtf8,
} from "./paths.mjs";
import { redactString } from "./redact.mjs";

export const STABLE_BUNDLE_ANCHORS = {
  rpcids: ["/BardFrontendService."],
  wizKeys: [
    ".configure(",
    'setParam("bl"',
    'setParam("f.sid"',
    '"X-Server-Token"',
    "bard-storage",
    "get languageCode()",
  ],
  ext525001261: ["b.modeVariantId)", "525001261"],
  streamGenerateReq: [".thinkingLevel", ".requestedModeCategory"],
  userStatus: ['"GetUserStatus"'],
  enums: [
    '"assistant.lamda.FeatureMode"',
    "THINKING_LEVEL_UNSPECIFIED",
    "MODE_CATEGORY_UNSPECIFIED",
  ],
  processSessionPath: ["processSession"],
  waaApiKey: ["https://waa-pa.clients6.google.com"],
};

export function maskLongBlobsForRegex(jsText) {
  return jsText.replace(/[A-Za-z0-9_$+/]{512,}/g, "__BLOB__");
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Checks whether each individual sub-field inside `extractProtocolFromBundle`
 * actually matched in the JS text (since `extractProtocolFromBundle` merges
 * partial results with `BASELINE_PROTOCOL`).
 */
export function inspectProtocolSubfieldHits(safeJs, blKey = BASELINE_WIZ_KEYS.buildLabel) {
  const extHits = {
    requestSource: false,
    modeId: false,
    locale: false,
    isTemporaryChat: false,
    clientCapabilities: false,
    modeCategory: false,
    thinkingLevel: false,
    hub: false,
    buildLabelContainer: false,
    modeVariantId: false,
    routingVariantId: false,
    timezone: false,
  };

  const kicIdx = safeJs.indexOf("b.modeVariantId)");
  if (kicIdx !== -1) {
    const slice = safeJs.slice(
      Math.max(0, kicIdx - 1200),
      Math.min(safeJs.length, kicIdx + 800),
    );
    extHits.modeId = /b\.modeId\)\s*&&\s*([a-zA-Z0-9_$.]+)\(a,b\.modeId\)/.test(slice);
    extHits.isTemporaryChat =
      /b\.isTemporaryChat\)!==void 0\s*&&\s*([a-zA-Z0-9_$.]+)\(a,b\.isTemporaryChat\)/.test(
        slice,
      );
    extHits.modeCategory =
      /b==null\?void 0:b\.modeCategory\)[\s\S]{0,140}?([a-zA-Z0-9_$.]+)\(a,q\)/.test(
        slice,
      );
    extHits.thinkingLevel =
      /b==null\?void 0:b\.thinkingLevel\),q!==void 0&&_\.[a-zA-Z0-9_$]+\(a,(\d+),q\)/.test(
        slice,
      );
    extHits.modeVariantId =
      /b\.modeVariantId\)\s*&&\s*_\.[a-zA-Z0-9_$]+\(a,(\d+),b\.modeVariantId\)/.test(
        slice,
      );
    extHits.routingVariantId =
      /b\.routingVariantId\)\s*&&\s*_\.[a-zA-Z0-9_$]+\(a,(\d+),b\.routingVariantId\)/.test(
        slice,
      );
    extHits.hub =
      /b==null\?void 0:b\.hub\)[\s\S]{0,80}?_\.[a-zA-Z0-9_$]+\(a,(\d+),q\)/.test(
        slice,
      );
    extHits.buildLabelContainer = new RegExp(
      `c\\("${escapeRegExp(blKey)}"\\)[\\s\\S]{0,120}?_\\.[a-zA-Z0-9_$]+\\(a,[a-zA-Z0-9_$.]+,(\\d+)\\)`,
    ).test(slice);
    extHits.timezone =
      /resolvedOptions\(\)\.timeZone[\s\S]{0,120}?_\.[a-zA-Z0-9_$]+\(a,(\d+),g\)/.test(
        slice,
      );
    extHits.requestSource =
      /b\.requestSource\)[\s\S]{0,120}?_\.[a-zA-Z0-9_$]+\(a,(\d+),g\)/.test(slice);
    const xvClassRegex =
      /class extends _\.[a-zA-Z0-9_$]+\{constructor\(a\)\{super\(a\)\}getRequestSource\(\)\{return _\.[a-zA-Z0-9_$]+\(this,(\d+)\)\}setLocale\([a-z]\)\{return _\.[a-zA-Z0-9_$]+\(this,(\d+),[\s\S]{0,140}?getClientCapabilities\([a-z]\)\{return _\.[a-zA-Z0-9_$]+\(this,(\d+),/;
    const xvMatch = safeJs.match(xvClassRegex);
    extHits.locale =
      /b\.locale\)[\s\S]{0,60}?_\.[a-zA-Z0-9_$]+\(a,(\d+)\)/.test(slice) ||
      Boolean(xvMatch);
    if (!extHits.requestSource && xvMatch) {
      extHits.requestSource = true;
    }
    extHits.clientCapabilities = Boolean(xvMatch);
  }

  const sgMatch = safeJs.match(
    /a\.thinkingLevel&&_\.[a-zA-Z0-9_$]+\([a-zA-Z0-9_$]+,(\d+),[a-zA-Z0-9_$]+\(a\.thinkingLevel\)\);a\.requestedModeCategory&&_\.[a-zA-Z0-9_$]+\([a-zA-Z0-9_$]+,(\d+),/,
  );
  const sgProjectMatch = safeJs.match(
    /\.projectId\);_\.[a-zA-Z0-9_$]+\([a-zA-Z0-9_$]+,(\d+),[a-zA-Z0-9_$]+\.projectId\)/,
  );
  let sgFeatureModeHit = false;
  if (sgMatch?.index !== undefined) {
    const sgWindow = safeJs.slice(
      Math.max(0, sgMatch.index - 1600),
      sgMatch.index,
    );
    const fmSetterMatch = sgWindow.match(
      /typeof [a-zA-Z0-9_$.]+==="number"&&([a-zA-Z0-9_$.]+)\([a-zA-Z0-9_$]+,[a-zA-Z0-9_$.]+\)/,
    );
    if (fmSetterMatch?.[1]) {
      sgFeatureModeHit = new RegExp(
        `${escapeRegExp(fmSetterMatch[1])}=function\\([a-z],[a-z]\\)\\{return _\\.[a-zA-Z0-9_$]+\\([a-z],(\\d+),[a-z]\\)\\}`,
      ).test(safeJs);
    }
    if (!sgFeatureModeHit) {
      sgFeatureModeHit =
        /typeof [a-zA-Z0-9_$.]+==="number"&&_\.[a-zA-Z0-9_$]+\([a-zA-Z0-9_$]+,(\d+),[a-zA-Z0-9_$.]+\)/.test(
          sgWindow,
        );
    }
  }
  const sgHits = {
    projectId: Boolean(sgProjectMatch),
    featureMode: sgFeatureModeHit,
    thinkingLevel: Boolean(sgMatch),
    requestedModeCategory: Boolean(sgMatch),
    // featureModes (field 56, gBe IOb.VJa tool options) is baseline-only
    featureModes: false,
  };

  const userStatusHits = {
    modesList: false,
    accountCapabilities: false,
    tools: false,
    policyRoot: false,
  };
  const gusMatch = safeJs.match(/\.pipe\(_\.[a-zA-Z0-9_$]+\("GetUserStatus"\)/);
  if (gusMatch?.index !== undefined) {
    const fnName = safeJs
      .slice(gusMatch.index, gusMatch.index + 120)
      .match(/([a-zA-Z0-9_$]+)\(this,b\)/)?.[1];
    if (fnName) {
      const defMatch = safeJs.match(
        new RegExp(`${escapeRegExp(fnName)}=function\\(a,b\\)\\{([\\s\\S]{0,900})\\n`),
      );
      const body = defMatch?.[1] ?? "";
      const modesMatch = body.match(
        /([a-zA-Z_$][a-zA-Z0-9_$]*)=_\.[a-zA-Z0-9_$]+\(b,[^,]+,(\d+),void 0\)\.map/,
      );
      const modesVar = modesMatch?.[1];
      const capsMatch =
        body.match(
          /_\.[a-zA-Z0-9_$]+\(b,(\d+)\)\)==null\|\|![a-zA-Z_$][a-zA-Z0-9_$]*\.includes\(/,
        ) ??
        body.match(/\[\.\.\._\.[a-zA-Z0-9_$]+\(b,(\d+)\)\]/) ??
        body.match(/_\.eg\(b,(\d+)\)/);
      const toolsMatch = body.match(
        /_\.[a-zA-Z0-9_$]+\(b,[^,]+,(\d+),void 0\)\)==null\?void 0:[a-zA-Z0-9_$]+\.map/,
      );
      let policyFound = false;
      for (const m of body.matchAll(
        /([a-zA-Z_$][a-zA-Z0-9_$]*)=_\.[a-zA-Z0-9_$]+\(b,[^,]+,(\d+)\)/g,
      )) {
        if (modesVar && body.includes(`(${m[1]},${modesVar},`)) {
          policyFound = true;
          break;
        }
      }
      userStatusHits.modesList = Boolean(modesMatch);
      userStatusHits.accountCapabilities = Boolean(capsMatch);
      userStatusHits.tools = Boolean(toolsMatch);
      userStatusHits.policyRoot = policyFound;
    }
  }

  return { ext525001261: extHits, streamGenerateReq: sgHits, userStatus: userStatusHits };
}

function compareMapAgainstBaseline(baseline, extracted, hitFlags = null) {
  const items = {};
  const counts = { matched: 0, changed: 0, missed: 0 };
  for (const [key, baseVal] of Object.entries(baseline)) {
    const extVal = extracted?.[key];
    const isHit = hitFlags ? Boolean(hitFlags[key]) : extVal !== undefined;
    if (!isHit || extVal === undefined) {
      items[key] = { status: "MISSED", baseline: baseVal };
      counts.missed += 1;
    } else if (extVal === baseVal) {
      items[key] = { status: "MATCHED", value: extVal };
      counts.matched += 1;
    } else {
      items[key] = { status: "CHANGED", baseline: baseVal, extracted: extVal };
      counts.changed += 1;
    }
  }
  const newlyDiscovered = {};
  if (extracted && typeof extracted === "object") {
    for (const [k, v] of Object.entries(extracted)) {
      if (!(k in baseline)) {
        newlyDiscovered[k] = v;
      }
    }
  }
  return { items, counts, newlyDiscovered };
}

export function extractBundleSnippets(
  bundles,
  anchors,
  { beforeChars = 420, afterChars = 580, maxMatchesPerAnchor = 2 } = {},
) {
  const snippets = [];
  for (const anchor of anchors) {
    let foundCount = 0;
    for (const bundle of bundles) {
      let searchFrom = 0;
      while (foundCount < maxMatchesPerAnchor) {
        const idx = bundle.text.indexOf(anchor, searchFrom);
        if (idx === -1) break;
        const start = Math.max(0, idx - beforeChars);
        const end = Math.min(bundle.text.length, idx + anchor.length + afterChars);
        const rawSlice = bundle.text.slice(start, end);
        snippets.push({
          anchor,
          bundleUrl: bundle.url,
          offset: idx,
          length: rawSlice.length,
          text: redactString(rawSlice),
        });
        foundCount += 1;
        searchFrom = idx + anchor.length;
      }
      if (foundCount >= maxMatchesPerAnchor) break;
    }
  }
  return snippets;
}

export function formatSnippetDocument(category, snippets) {
  const lines = [
    `=== Dev-Probe Anchor Snippets: ${category} ===`,
    `Generated: ${new Date().toISOString()}`,
    `Snippet count: ${snippets.length}`,
    "",
  ];
  snippets.forEach((s, i) => {
    lines.push(
      `--- [${i + 1}] anchor=${JSON.stringify(s.anchor)} offset=${s.offset} length=${s.length} ---`,
    );
    lines.push(`Bundle: ${s.bundleUrl}`);
    lines.push("");
    lines.push(s.text);
    lines.push("");
  });
  return `${lines.join("\n")}\n`;
}

export function analyzeBundles(bundles, options = {}) {
  const orderedBundles = [...bundles].sort((a, b) => {
    const order = orderBundleUrls([a.url, b.url]);
    return order[0] === a.url ? -1 : 1;
  });

  const discoveredRpcids = {};
  const discoveredWizKeys = {};
  const discoveredEnums = {
    featureModes: {},
    thinkingLevels: {},
    modeCategories: {},
  };
  const discoveredProtocol = {};
  const protocolHits = {
    ext525001261: {},
    streamGenerateReq: {},
    userStatus: {},
  };
  let processSessionPath = null;
  let waaApiKey = null;

  const bundleSummaries = [];

  for (const b of orderedBundles) {
    if (!b.text || b.text.length === 0) continue;
    const rpcs = extractRpcIdsFromBundle(b.text);
    Object.assign(discoveredRpcids, rpcs);

    const enums = extractEnumsFromBundle(b.text);
    if (enums.featureModes) Object.assign(discoveredEnums.featureModes, enums.featureModes);
    if (enums.thinkingLevels) Object.assign(discoveredEnums.thinkingLevels, enums.thinkingLevels);
    if (enums.modeCategories) Object.assign(discoveredEnums.modeCategories, enums.modeCategories);

    if (!processSessionPath) {
      processSessionPath = extractProcessSessionPathFromBundle(b.text);
    }
    if (!waaApiKey) {
      waaApiKey = extractWaaApiKeyFromBundle(b.text);
    }

    const safeJs = maskLongBlobsForRegex(b.text);
    const wiz = extractWizKeysFromBundle(safeJs);
    Object.assign(discoveredWizKeys, wiz);

    const proto = extractProtocolFromBundle(safeJs);
    const hits = inspectProtocolSubfieldHits(
      safeJs,
      wiz.buildLabel ?? discoveredWizKeys.buildLabel ?? BASELINE_WIZ_KEYS.buildLabel,
    );

    if (proto.ext525001261) {
      discoveredProtocol.ext525001261 = {
        ...discoveredProtocol.ext525001261,
        ...proto.ext525001261,
      };
    }
    for (const [k, v] of Object.entries(hits.ext525001261)) {
      if (v) protocolHits.ext525001261[k] = true;
    }

    if (proto.streamGenerateReq) {
      discoveredProtocol.streamGenerateReq = {
        ...discoveredProtocol.streamGenerateReq,
        ...proto.streamGenerateReq,
      };
    }
    for (const [k, v] of Object.entries(hits.streamGenerateReq)) {
      if (v) protocolHits.streamGenerateReq[k] = true;
    }

    if (proto.userStatus) {
      discoveredProtocol.userStatus = {
        ...discoveredProtocol.userStatus,
        ...proto.userStatus,
      };
    }
    for (const [k, v] of Object.entries(hits.userStatus)) {
      if (v) protocolHits.userStatus[k] = true;
    }

    bundleSummaries.push({
      url: b.url,
      sizeBytes: Buffer.byteLength(b.text, "utf8"),
      rpcCount: Object.keys(rpcs).length,
      wizKeyCount: Object.keys(wiz).length,
      hasProtocolAnchors:
        Object.values(hits.ext525001261).some(Boolean) ||
        Object.values(hits.streamGenerateReq).some(Boolean) ||
        Object.values(hits.userStatus).some(Boolean),
    });
  }

  const rpcidsCmp = compareMapAgainstBaseline(BASELINE_RPCIDS, discoveredRpcids);
  const wizKeysCmp = compareMapAgainstBaseline(BASELINE_WIZ_KEYS, discoveredWizKeys);
  const featureModesCmp = compareMapAgainstBaseline(
    BASELINE_ENUMS.featureModes,
    discoveredEnums.featureModes,
  );
  const thinkingLevelsCmp = compareMapAgainstBaseline(
    BASELINE_ENUMS.thinkingLevels,
    discoveredEnums.thinkingLevels,
  );
  const modeCategoriesCmp = compareMapAgainstBaseline(
    BASELINE_ENUMS.modeCategories,
    discoveredEnums.modeCategories,
  );
  const ext525001261Cmp = compareMapAgainstBaseline(
    BASELINE_PROTOCOL.ext525001261,
    discoveredProtocol.ext525001261,
    protocolHits.ext525001261,
  );
  const streamGenerateReqCmp = compareMapAgainstBaseline(
    BASELINE_PROTOCOL.streamGenerateReq,
    discoveredProtocol.streamGenerateReq,
    protocolHits.streamGenerateReq,
  );
  const userStatusCmp = compareMapAgainstBaseline(
    BASELINE_PROTOCOL.userStatus,
    discoveredProtocol.userStatus,
    protocolHits.userStatus,
  );

  const processSessionStatus =
    processSessionPath === null
      ? { status: "MISSED", baseline: "/v1/processSession" }
      : processSessionPath === "/v1/processSession"
        ? { status: "MATCHED", value: processSessionPath }
        : {
            status: "CHANGED",
            baseline: "/v1/processSession",
            extracted: processSessionPath,
          };

  const waaApiKeyStatus = waaApiKey
    ? { status: "MATCHED", valuePrefix: `${waaApiKey.slice(0, 10)}...` }
    : { status: "MISSED" };

  // Collect MISSED categories and extract surrounding snippets
  const missedCategories = [];
  if (rpcidsCmp.counts.missed > 0) missedCategories.push("rpcids");
  if (wizKeysCmp.counts.missed > 0) missedCategories.push("wizKeys");
  if (
    featureModesCmp.counts.missed > 0 ||
    thinkingLevelsCmp.counts.missed > 0 ||
    modeCategoriesCmp.counts.missed > 0
  ) {
    missedCategories.push("enums");
  }
  if (ext525001261Cmp.counts.missed > 0) missedCategories.push("ext525001261");
  // streamGenerateReq.featureModes (field 56 tool options) is intentionally baseline-only
  if (
    streamGenerateReqCmp.items.featureMode?.status === "MISSED" ||
    streamGenerateReqCmp.items.thinkingLevel?.status === "MISSED" ||
    streamGenerateReqCmp.items.requestedModeCategory?.status === "MISSED"
  ) {
    missedCategories.push("streamGenerateReq");
  }
  if (userStatusCmp.counts.missed > 0) missedCategories.push("userStatus");
  if (processSessionStatus.status === "MISSED") missedCategories.push("processSessionPath");
  if (waaApiKeyStatus.status === "MISSED") missedCategories.push("waaApiKey");

  const snippetCategories = options.alwaysDumpSnippets
    ? Object.keys(STABLE_BUNDLE_ANCHORS)
    : missedCategories;

  const snippetFiles = [];
  const snippetsDir = options.snippetsDir ?? SNIPPETS_DIR;
  const ts = options.timestampSlug ?? makeTimestampSlug();

  if (options.writeSnippets !== false && snippetCategories.length > 0) {
    for (const cat of snippetCategories) {
      const anchors = STABLE_BUNDLE_ANCHORS[cat] ?? [];
      const snippets = extractBundleSnippets(orderedBundles, anchors);
      if (snippets.length === 0) continue;
      const outPath = path.join(snippetsDir, `${ts}-${cat}.txt`);
      writeTextUtf8(outPath, formatSnippetDocument(cat, snippets));
      snippetFiles.push({
        category: cat,
        path: outPath,
        snippetCount: snippets.length,
      });
    }
  }

  return {
    bundleCount: orderedBundles.length,
    bundles: bundleSummaries,
    coverage: {
      rpcids: rpcidsCmp,
      wizKeys: wizKeysCmp,
      enums: {
        featureModes: featureModesCmp,
        thinkingLevels: thinkingLevelsCmp,
        modeCategories: modeCategoriesCmp,
      },
      protocol: {
        ext525001261: ext525001261Cmp,
        streamGenerateReq: streamGenerateReqCmp,
        userStatus: userStatusCmp,
      },
      processSessionPath: processSessionStatus,
      waaApiKey: waaApiKeyStatus,
    },
    newlyDiscovered: {
      rpcids: rpcidsCmp.newlyDiscovered,
      featureModes: featureModesCmp.newlyDiscovered,
      thinkingLevels: thinkingLevelsCmp.newlyDiscovered,
      modeCategories: modeCategoriesCmp.newlyDiscovered,
    },
    missedCategories,
    snippetFiles,
  };
}

function decodeHarContentText(content) {
  if (!content || typeof content.text !== "string") return "";
  if (content.encoding === "base64") {
    return Buffer.from(content.text, "base64").toString("utf8");
  }
  return content.text;
}

export async function loadBundlesFromTarget(target) {
  if (!target || target === "live") {
    const profile = getDefaultBrowserProfile();
    const appRes = await fetch("https://gemini.google.com/app", {
      headers: {
        "user-agent": profile.userAgent,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });
    if (!appRes.ok) {
      throw new Error(`Failed to fetch https://gemini.google.com/app: HTTP ${appRes.status}`);
    }
    const html = await appRes.text();
    const bundleUrls = orderBundleUrls(extractBundleUrlsFromHtml(html));
    if (bundleUrls.length === 0) {
      throw new Error("No JS bundle URLs found in https://gemini.google.com/app HTML.");
    }
    const bundles = [];
    for (const url of bundleUrls.slice(0, 4)) {
      const res = await fetch(url, {
        headers: { "user-agent": profile.userAgent, accept: "*/*" },
      });
      if (!res.ok) continue;
      bundles.push({ url, text: await res.text() });
    }
    return { sourceType: "live", source: "https://gemini.google.com/app", bundles };
  }

  const resolved = path.resolve(target);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Target path does not exist: ${resolved}`);
  }

  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    const captureJson = path.join(resolved, "capture.json");
    if (fs.existsSync(captureJson)) {
      const data = JSON.parse(fs.readFileSync(captureJson, "utf8"));
      const entries = Array.isArray(data.entries) ? data.entries : [];
      const bundles = entries
        .filter((e) => e.url?.includes("/_/js/") && typeof e.responseBody === "string" && e.responseBody.length > 0)
        .map((e) => ({ url: e.url, text: e.responseBody }));
      return { sourceType: "capture-dir", source: resolved, bundles };
    }
    throw new Error(`Capture directory missing capture.json: ${resolved}`);
  }

  if (resolved.toLowerCase().endsWith(".har")) {
    const har = JSON.parse(fs.readFileSync(resolved, "utf8"));
    const entries = har?.log?.entries ?? [];
    const bundles = [];
    for (const e of entries) {
      const url = e?.request?.url ?? "";
      if (!url.includes("/_/js/")) continue;
      const text = decodeHarContentText(e?.response?.content);
      if (text.length > 0) {
        bundles.push({ url, text });
      }
    }
    return { sourceType: "har", source: resolved, bundles };
  }

  return {
    sourceType: "js-file",
    source: resolved,
    bundles: [{ url: resolved, text: fs.readFileSync(resolved, "utf8") }],
  };
}

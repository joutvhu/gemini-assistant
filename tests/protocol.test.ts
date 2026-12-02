import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildCreateTaskPayload,
  buildDownloadGeneratedImagePayload,
  buildGoogleAuthorizationHeader,
  buildStreamGenerateInnerReq,
  CookieStore,
  decodeProtoFields,
  encodeExt525001261,
  encodeProcessSessionInitPayload,
  encodeProcessSessionPromptPayload,
  extractBundleUrlsFromHtml,
  extractEnumsFromBundle,
  extractProcessSessionPathFromBundle,
  extractProtocolFromBundle,
  extractRpcIdsFromBundle,
  extractWizKeysFromBundle,
  fetchWizBootstrap,
  fieldAsString,
  fieldAsSubMessage,
  findField,
  GeminiAssistantClient,
  GeminiRpcError,
  getPreferredDefaultModeAliasesForTool,
  getSchemaOverridesPath,
  getSessionsStorePath,
  LocalSessionStore,
  normalizeNotebookId,
  parseBatchExecuteResponse,
  parseCookieImport,
  parseListBotsResponse,
  parseListConversationTurnsResponse,
  parseListMemoriesResponse,
  parseListNotebooksResponse,
  parseListTasksResponse,
  parseProcessSessionStream,
  parseStreamGenerateResponse,
  parseUserStatusResponse,
  parseWizGlobalDataFromHtml,
  prepareGeminiImageDownloadUrl,
  prepareGeminiMediaDownloadUrl,
  readInstalledDesktopProfile,
  refreshCookiesWithBrowserProfile,
  resolveWizBootstrapFields,
  runStreamGenerateTurn,
  SchemaRegistry,
  shouldProactivelyRotate,
  stripMediaAndImagePlaceholders,
} from "../dist/index.js";

test("protobuf roundtrip for ProcessSession payloads and headers", () => {
  const extB64 = encodeExt525001261({
    modeId: "56fdd199312815e2",
    locale: "vi",
    buildLabel: "boq_gemini-web-uiserver_20261125.05_p0",
    timezone: "Asia/Bangkok",
    deviceUuid: "DC144DCB-E38F-44A0-962C-DE5AF05DD0E7",
  });
  const extFields = decodeProtoFields(Buffer.from(extB64, "base64"));
  assert.equal(fieldAsString(findField(extFields, 5)), "56fdd199312815e2");
  assert.equal(fieldAsString(findField(extFields, 7)), "vi");
  assert.equal(fieldAsString(findField(extFields, 28)), "Asia/Bangkok");

  const initB64 = encodeProcessSessionInitPayload({
    modeId: "e6fa609c3fa255c0",
    locale: "vi",
    clientTurnId: "TEST-TURN-ID",
    conversationId: "c_1d019c6821bb6ff5",
  });
  const normInit = Buffer.from(
    initB64.replace(/-/g, "+").replace(/_/g, "/"),
    "base64",
  );
  const initFields = decodeProtoFields(normInit);
  const f1 = fieldAsSubMessage(findField(initFields, 1));
  const hdr = fieldAsSubMessage(findField(f1, 1));
  assert.equal(fieldAsString(findField(hdr, 2)), "e6fa609c3fa255c0");

  const f8 = fieldAsSubMessage(findField(f1, 8));
  const f5 = fieldAsSubMessage(findField(f8, 5));
  const inner = fieldAsSubMessage(findField(f5, 1));
  const conv = fieldAsSubMessage(findField(inner, 72));
  assert.equal(fieldAsString(findField(conv, 1)), "c_1d019c6821bb6ff5");

  const promptB64 = encodeProcessSessionPromptPayload("ping fast");
  const promptFields = decodeProtoFields(
    Buffer.from(promptB64.replace(/-/g, "+").replace(/_/g, "/"), "base64"),
  );
  const p2 = fieldAsSubMessage(findField(promptFields, 2));
  const p9 = fieldAsSubMessage(findField(p2, 9));
  assert.equal(fieldAsString(findField(p9, 1)), "ping fast");
});

test("parseWebChannel downchannel stream extracts conversationId, responseId, choiceId, text", () => {
  // Captured frame prefix shape from HAR ([250] Frame[3])
  const f3 =
    "EpMBCAI6jgEKiwEIABIUChJyXzIxZDNiOTZhMzc5N2M1ZWMicSJvEigKEmNfNjhkZWI0ZWMxMTE1N2VhNxIScl8yMWQzYjk2YTM3OTdjNWVjkgEScl8yMWQzYjk2YTM3OTdjNWVjqgEtCiszVGZXbHh5bFY0eVhaSlhyVFl1SVlaSGk5djAzaGV0Y2FibHRzNXRuNmdj";
  const frameLine = JSON.stringify([[4, [f3]]]);
  const raw = `14\n[[1,["noop"]]]${frameLine.length}\n${frameLine}`;
  const parsed = parseProcessSessionStream(raw, "56fdd199312815e2");
  assert.equal(parsed.conversationId, "c_68deb4ec11157ea7");
  assert.equal(parsed.responseId, "r_21d3b96a3797c5ec");
});

test("parseBatchExecuteResponse extracts wrb.fr payload", () => {
  const sample = `)]}'\n\n109\n[["wrb.fr","MaZiqc","[[],null,[]]",null,null,null,"generic"]]\n25\n[["e",4,null,null,144]]`;
  const res = parseBatchExecuteResponse(sample, "MaZiqc");
  assert.equal(res.rpcid, "MaZiqc");
  assert.deepEqual(res.data, [[], null, []]);
});

test("SchemaSync bundle regex extracts BardFrontendService RPC IDs", () => {
  const js = `
    var a={kc:"MaZiqc",rc:_.Fu?"/BardFrontendService.ListConversations":void 0,wc:!0};
    var b={kc:"otAQ7b",rc:_.Fu?"/BardFrontendService.GetUserStatus":void 0,wc:!0};
    var u=\`\${a.Aa}/v1/processSession\`;
  `;
  const map = extractRpcIdsFromBundle(js);
  assert.equal(map.ListConversations, "MaZiqc");
  assert.equal(map.GetUserStatus, "otAQ7b");
  assert.equal(extractProcessSessionPathFromBundle(js), "/v1/processSession");
});

test("WIZ_global_data & bundle URL parser handles nested JSON strings", () => {
  const html = `
    <script>window.WIZ_global_data = {"SNlM0e":"tok123","cfb2h":"boq_test","obj":{"a":"}"}};</script>
    <link href="https://gemini.gstatic.com/_/mss/boq-gemini-web-uiserver/_/js/k=test/m=vLefie" as="script">
  `;
  const wiz = parseWizGlobalDataFromHtml(html);
  assert.equal(wiz?.SNlM0e, "tok123");
  assert.equal(wiz?.cfb2h, "boq_test");
  const urls = extractBundleUrlsFromHtml(html);
  assert.equal(urls.length, 1);
});

test("CookieStore encrypts/decrypts, imports cookies, and computes SAPISIDHASH", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-cookie-test-"));
  const origHome = process.env.GEMINI_ASSISTANT_HOME;
  process.env.GEMINI_ASSISTANT_HOME = tmpDir;
  try {
    const store = new CookieStore(
      path.join(tmpDir, "cookies.enc.json"),
      path.join(tmpDir, "master.key"),
    );
    const imported = parseCookieImport(
      "Cookie: __Secure-1PSID=psid_val; SAPISID=sapi_val",
    );
    store.replaceAll(imported);

    const store2 = new CookieStore(
      path.join(tmpDir, "cookies.enc.json"),
      path.join(tmpDir, "master.key"),
    );
    const hdr = store2.getCookieHeader("https://gemini.google.com/app");
    assert.ok(hdr.includes("__Secure-1PSID=psid_val"));
    assert.ok(hdr.includes("SAPISID=sapi_val"));

    const auth = buildGoogleAuthorizationHeader(
      store2,
      "https://gemini.google.com",
      1_700_000_000,
    );
    assert.ok(auth?.startsWith("SAPISIDHASH 1700000000_"));
  } finally {
    if (origHome === undefined) delete process.env.GEMINI_ASSISTANT_HOME;
    else process.env.GEMINI_ASSISTANT_HOME = origHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LocalSessionStore resolves aliases and conversation IDs", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-sess-test-"));
  const origHome = process.env.GEMINI_ASSISTANT_HOME;
  process.env.GEMINI_ASSISTANT_HOME = tmpDir;
  try {
    const sessions = new LocalSessionStore(path.join(tmpDir, "sessions.json"));
    await sessions.recordTurn({
      conversationId: "c_abc123def456",
      responseId: "r_111",
      choiceId: "rc_222",
      modeId: "56fdd199312815e2",
      alias: "my-research",
      title: "Research",
    });
    assert.equal(
      sessions.resolveConversationId("my-research"),
      "c_abc123def456",
    );
    assert.equal(
      sessions.resolveConversationId("abc123def456"),
      "c_abc123def456",
    );
  } finally {
    if (origHome === undefined) delete process.env.GEMINI_ASSISTANT_HOME;
    else process.env.GEMINI_ASSISTANT_HOME = origHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseStreamGenerateResponse extracts text, cursor, and thoughts", () => {
  const inner = [
    null,
    ["c_conv123", "r_resp456"],
    null,
    null,
    [
      [
        "rc_choice789",
        ["Hello from Gemini"],
        ...new Array(35).fill(null),
        ["Step-by-step reasoning"],
      ],
    ],
  ];
  const frame = JSON.stringify([["wrb.fr", null, JSON.stringify(inner)]]);
  const raw = `)]}'\n\n${frame.length}\n${frame}`;
  const res = parseStreamGenerateResponse(raw, "e6fa609c3fa255c0");
  assert.equal(res.conversationId, "c_conv123");
  assert.equal(res.responseId, "r_resp456");
  assert.equal(res.choiceId, "rc_choice789");
  assert.equal(res.text, "Hello from Gemini");
  assert.equal(res.thoughts, "Step-by-step reasoning");
});

test("readInstalledDesktopProfile reads local Gemini Electron app if present", () => {
  const profile = readInstalledDesktopProfile();
  if (profile) {
    assert.ok(profile.userAgent.includes("GeminiWindowsApp/"));
  }
});

test("extractEnumsFromBundle extracts FeatureMode, ThinkingLevel, and ModeCategory enums", () => {
  const js = `
    _.Qjc=_.Hv("assistant.lamda.FeatureMode",'[null,[["FEATURE_MODE_UNSPECIFIED",0],["FEATURE_MODE_DEEP_RESEARCH",1],["FEATURE_MODE_IMMERSIVE_COMPOSER",2],["FEATURE_MODE_IMAGE_GENERATION",14]]]');
    var x={MODE_CATEGORY_FAST:1,MODE_CATEGORY_THINKING:2,MODE_CATEGORY_PRO:3,MODE_CATEGORY_ULTRA:8};
    var y={THINKING_LEVEL_UNSPECIFIED:0,THINKING_LEVEL_STANDARD:1,THINKING_LEVEL_EXTENDED:2,THINKING_LEVEL_MEDIUM:4};
  `;
  const enums = extractEnumsFromBundle(js);
  assert.equal(enums.featureModes?.FEATURE_MODE_DEEP_RESEARCH, 1);
  assert.equal(enums.featureModes?.FEATURE_MODE_IMAGE_GENERATION, 14);
  assert.equal(enums.thinkingLevels?.THINKING_LEVEL_MEDIUM, 4);
  assert.equal(enums.modeCategories?.MODE_CATEGORY_ULTRA, 8);
});

test("parseUserStatusResponse parses mode lock status, thinking levels, tools, and falls back safely", () => {
  const data = new Array(25).fill(null);
  data[15] = [
    ["id_auto", "Tự động", "Auto", [1, 2], null, null, null, false, "", null, null, null, null, null, null, false, "", 6],
    ["id_fast", "4 Hydrogen", "Fast", [1, 2], null, null, null, false, "", null, null, null, null, null, null, false, "", 1],
    ["id_pro", "Carbon", "4 Carbon", [1], null, null, null, false, "", null, null, null, null, null, null, false, "", 8],
  ];
  data[17] = [2, 140];
  data[19] = [
    [14, 248, 1, "Tỷ lệ khung hình", null, null, null, [[61, 248, null, "1:1"]]],
  ];
  data[24] = [
    "neon_pro_policy",
    [
      [["", 6, false, null, "Tự động", null, null, false, null, null, false, null, null, [2]], [], 1],
      [["", 1, false, null, "4 Hydrogen", null, null, false, null, null, false, null, null, [2]], [[1, "Thấp", "Nhanh"], [4, "Trung bình", "Cân bằng"], [2, "Cao", "Kỹ"]], 1],
      [["", 8, false, null, "Carbon", null, null, false, null, null, false, null, null, [2], [1, "gemini-4-carbon"]], [[1, "Tiêu chuẩn", ""]], 1],
    ],
  ];

  const parsed = parseUserStatusResponse(data);
  assert.equal(parsed.policyParsed, true);
  assert.equal(parsed.policyName, "neon_pro_policy");
  assert.equal(parsed.modes[0].unlocked, true);
  assert.equal(parsed.modes[1].unlocked, true);
  assert.equal(parsed.modes[1].thinkingLevels?.length, 3);
  assert.equal(parsed.modes[2].unlocked, false);
  assert.equal(parsed.modes[2].lockReason, "gemini-4-carbon");
  assert.equal(parsed.tools[0].featureModeId, 14);
  assert.equal(parsed.tools[0].options[0].title, "1:1");

  // Fail-safe fallback when data[24] is missing
  const dataNoPolicy = data.slice();
  dataNoPolicy[24] = null;
  const fallback = parseUserStatusResponse(dataNoPolicy);
  assert.equal(fallback.policyParsed, false);
  assert.equal(fallback.modes.length, 3);
  assert.equal(fallback.modes[2].unlocked, undefined);
});

test("buildStreamGenerateInnerReq and encodeExt525001261 encode thinkingLevel, tool, and attachments", () => {
  const extB64 = encodeExt525001261({
    modeId: "56fdd199312815e2",
    modeCategory: 1,
    thinkingLevel: 4,
    locale: "vi",
    buildLabel: "boq_test",
    timezone: "Asia/Bangkok",
    deviceUuid: "UUID-1",
  });
  const extFields = decodeProtoFields(Buffer.from(extB64, "base64"));
  assert.equal(findField(extFields, 15)?.v, 1n);
  assert.equal(findField(extFields, 16)?.v, 4n);

  const inner = buildStreamGenerateInnerReq(
    {
      prompt: "Analyze this",
      modeCategory: 1,
      thinkingLevel: 4,
      featureMode: 2,
      attachments: [
        {
          uploadRef: "/upload/ref123",
          filename: "test.png",
          mimeType: "image/png",
          size: 42,
        },
      ],
    },
    "vi",
  );
  assert.deepEqual((inner[0] as unknown[])[3], [
    [["/upload/ref123", null, null, "image/png"], "test.png"],
  ]);
  assert.equal(inner[49], 2);
  assert.equal(inner[55], null);
  assert.equal(inner[79], 1);
  assert.equal(inner[80], 4);
});

test("parseStreamGenerateResponse extracts generated image URLs", () => {
  const cand = new Array(13).fill(null);
  cand[0] = "rc_img1";
  cand[1] = ["Here is your image"];
  cand[12] = [null, [null, "https://lh3.googleusercontent.com/gg-dl/abc123"]];
  const inner = [null, ["c_img", "r_img"], null, null, [cand]];
  const frame = JSON.stringify([["wrb.fr", null, JSON.stringify(inner)]]);
  const res = parseStreamGenerateResponse(`)]}'\n\n${frame.length}\n${frame}`, "8c46e95b1a07cecc");
  assert.equal(res.images?.length, 1);
  assert.equal(res.images?.[0].url, "https://lh3.googleusercontent.com/gg-dl/abc123");
});

test("inferAliases relies on modeCategory and ignores description false positives", () => {
  const data = new Array(25).fill(null);
  data[15] = [
    [
      "fast_id",
      "Nhanh",
      "Nhanh",
      [1],
      null,
      null,
      null,
      false,
      "",
      null,
      null,
      "Solves problems automatically",
      null,
      null,
      null,
      false,
      "",
      1, // MODE_CATEGORY_FAST
    ],
    [
      "pro_id",
      "Chuyên sâu",
      "Chuyên sâu",
      [1],
      null,
      null,
      null,
      false,
      "",
      null,
      null,
      "Deep coding",
      null,
      null,
      null,
      false,
      "",
      3, // MODE_CATEGORY_PRO
    ],
  ];
  const parsed = parseUserStatusResponse(data);
  assert.ok(parsed.modes[0].aliases.includes("fast"));
  assert.equal(parsed.modes[0].aliases.includes("pro"), false);
  assert.equal(parsed.modes[0].aliases.includes("auto"), false);
  assert.ok(parsed.modes[1].aliases.includes("pro"));
});

test("parseUserStatusResponse uses modeVariantId (hdr[3]), marks omitted modes locked, and assigns Auto vs Fast aliases cleanly", () => {
  const data = new Array(25).fill(null);
  data[15] = [
    ["auto_id", "Tự động", "Auto", [1], null, null, null, false, "", null, null, "Auto", null, null, null, false, "", 6],
    ["base_fast", "4 Hydrogen", "Fast", [1], null, null, null, false, "", null, null, "Fast", null, null, null, false, "", 1],
    ["ultra_mode", "Carbon", "Carbon", [1], null, null, null, false, "", null, null, "Coding", null, null, null, false, "", 8],
  ];
  data[24] = [
    "policy",
    [
      [["", 6, false, null, "Tự động"], [], 1],
      [["base_fast", 1, false, "variant_fast_v2", "4 Hydrogen"], [[1, "Low"]], 1],
    ],
  ];
  const parsed = parseUserStatusResponse(data);
  assert.ok(parsed.modes[0].aliases.includes("auto"));
  assert.equal(parsed.modes[0].aliases.includes("fast"), false);
  assert.equal(parsed.modes[1].id, "variant_fast_v2");
  assert.equal(parsed.modes[1].modeVariantId, "variant_fast_v2");
  assert.ok(parsed.modes[1].aliases.includes("fast"));
  assert.equal(parsed.modes[1].unlocked, true);
  assert.equal(parsed.modes[2].unlocked, false);
  assert.equal(parsed.modes[2].lockReason, "not_in_account_policy");
});

test("encodeExt525001261 omits modeCategory/thinkingLevel when undefined and supports custom field map", () => {
  const omitB64 = encodeExt525001261({
    modeId: "m1",
    locale: "en",
    buildLabel: "boq_1",
    timezone: "UTC",
    deviceUuid: "DEV-1",
  });
  const omitFields = decodeProtoFields(Buffer.from(omitB64, "base64"));
  assert.equal(findField(omitFields, 15), undefined);
  assert.equal(findField(omitFields, 16), undefined);

  const customB64 = encodeExt525001261({
    modeId: "m2",
    locale: "en",
    buildLabel: "boq_1",
    timezone: "UTC",
    deviceUuid: "DEV-1",
    modeCategory: 3,
    thinkingLevel: 2,
    fields: { modeId: 55, modeCategory: 65, thinkingLevel: 66 },
  });
  const customFields = decodeProtoFields(Buffer.from(customB64, "base64"));
  assert.equal(fieldAsString(findField(customFields, 55)), "m2");
  assert.equal(findField(customFields, 65)?.v, 3n);
  assert.equal(findField(customFields, 66)?.v, 2n);
});

test("extractRpcIdsFromBundle handles renamed minified keys and extractProtocolFromBundle extracts dynamic field maps", () => {
  const js = `
    var r1={zz:"AbCd12",yy:_.Fu?"/BardFrontendService.CustomMethod":void 0,wc:!0};
    _.SET5=function(a,b){return _.yg(a,6,b)};
    _.SET8=function(a,b){return _.og(a,9,b)};
    _.SETCAT=function(a,b){return _.Bg(a,19,b)};
    _.kic=function(a,b,c){
      (b==null?0:b.locale)!=null?f:_.Ng(a,11)?_.m(a,11):"en-US";
      (b==null?0:b.modeId)&&_.SET5(a,b.modeId);
      (b==null?0:b.isTemporaryChat)!==void 0&&_.SET8(a,b.isTemporaryChat);
      var q=_.bic(b==null?void 0:b.modeCategory);_.SETCAT(a,q);
      q=_.dic(b==null?void 0:b.thinkingLevel),q!==void 0&&_.Bg(a,21,q);
      (b==null?0:b.modeVariantId)&&_.yg(a,29,b.modeVariantId);
      (b==null?0:b.routingVariantId)&&_.yg(a,30,b.routingVariantId);
    };
    _.SETFM=function(a,b){return _.Hg(a,54,b)};
    typeof a.Je==="number"&&_.SETFM(kb,a.Je);
    a.thinkingLevel&&_.Bg(kb,91,dDe(a.thinkingLevel));a.requestedModeCategory&&_.Bg(kb,90,bDe(a.requestedModeCategory));
  `;
  const rpcs = extractRpcIdsFromBundle(js);
  assert.equal(rpcs.CustomMethod, "AbCd12");
  const proto = extractProtocolFromBundle(js);
  assert.equal(proto.ext525001261?.modeId, 6);
  assert.equal(proto.ext525001261?.locale, 11);
  assert.equal(proto.ext525001261?.isTemporaryChat, 9);
  assert.equal(proto.ext525001261?.modeCategory, 19);
  assert.equal(proto.ext525001261?.thinkingLevel, 21);
  assert.equal(proto.ext525001261?.modeVariantId, 29);
  assert.equal(proto.streamGenerateReq?.featureMode, 54);
  assert.equal(proto.streamGenerateReq?.thinkingLevel, 91);
  assert.equal(proto.streamGenerateReq?.requestedModeCategory, 90);
});

test("CookieStore.applySetCookies merges cookies across separate instances safely", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-cookie-lock-"));
  const origHome = process.env.GEMINI_ASSISTANT_HOME;
  process.env.GEMINI_ASSISTANT_HOME = tmpDir;
  try {
    const cookiePath = path.join(tmpDir, "cookies.enc.json");
    const keyPath = path.join(tmpDir, "master.key");
    const s1 = new CookieStore(cookiePath, keyPath);
    const s2 = new CookieStore(cookiePath, keyPath);
    s1.replaceAll(parseCookieImport("Cookie: __Secure-1PSID=psid1; SAPISID=sapi1"));
    await s2.applySetCookies("https://accounts.google.com/RotateCookies", [
      "__Secure-1PSIDTS=ts_fresh; Domain=.google.com; Path=/; Secure; HttpOnly",
    ]);
    const s3 = new CookieStore(cookiePath, keyPath);
    assert.equal(s3.getCookieValue("__Secure-1PSID"), "psid1");
    assert.equal(s3.getCookieValue("__Secure-1PSIDTS"), "ts_fresh");
  } finally {
    if (origHome === undefined) delete process.env.GEMINI_ASSISTANT_HOME;
    else process.env.GEMINI_ASSISTANT_HOME = origHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseStreamGenerateResponse parses cand[12][0]['8'] dict format, extracts token/placeholder, and strips placeholder from text", () => {
  const cand = new Array(13).fill(null);
  cand[0] = "rc_dict1";
  cand[1] = ["Here is your image\n\nhttp://googleusercontent.com/image_generation_content/0_1052\n\n"];
  const metaTuple = [
    null,
    1,
    "watermarked_img_123.png",
    "https://lh3.googleusercontent.com/gg-dl/test_img_url",
    null,
    "$AfW07TokenXYZ",
    null,
    null,
    null,
    [1376, 768],
    null,
    "image/png",
    null,
    null,
    null,
    [1700000000, 0, 1534656],
  ];
  cand[12] = [
    {
      "8": [
        [[[null, null, null, metaTuple]], ["http://googleusercontent.com/image_generation_content/0_1052", 0]],
      ],
    },
  ];
  const inner = [null, ["c_img", "r_img"], null, null, [cand]];
  const frame = JSON.stringify([["wrb.fr", null, JSON.stringify(inner)]]);
  const res = parseStreamGenerateResponse(`)]}'\n\n${frame.length}\n${frame}`, "56fdd199312815e2");
  assert.equal(res.text, "Here is your image");
  assert.equal(res.images?.length, 1);
  assert.equal(res.images?.[0].url, "https://lh3.googleusercontent.com/gg-dl/test_img_url");
  assert.equal(res.images?.[0].token, "$AfW07TokenXYZ");
  assert.equal(res.images?.[0].placeholder, "http://googleusercontent.com/image_generation_content/0_1052");
  assert.equal(res.images?.[0].filename, "watermarked_img_123.png");
  assert.equal(res.images?.[0].width, 1376);
  assert.equal(res.images?.[0].height, 768);
  assert.equal(res.images?.[0].byteSize, 1534656);
});

test("parseStreamGenerateResponse and parseBatchExecuteResponse extract nested BardErrorInfo codes", () => {
  const innerErr = [null, null, null, null, null, [3, null, [["type.googleapis.com/assistant.boq.bard.application.BardErrorInfo", [1052]]]]];
  const streamFrame = JSON.stringify([["wrb.fr", null, JSON.stringify(innerErr)]]);
  assert.throws(
    () => parseStreamGenerateResponse(`)]}'\n\n${streamFrame.length}\n${streamFrame}`, "56fdd199312815e2"),
    (err: unknown) => err instanceof GeminiRpcError && err.code === 1052 && err.message.includes("1052"),
  );

  const batchFrame = JSON.stringify([
    ["wrb.fr", "c8o8Fe", null, null, null, [3, null, [["type.googleapis.com/assistant.boq.bard.application.BardErrorInfo", [1003]]]], "generic"],
  ]);
  const batchRes = parseBatchExecuteResponse(`)]}'\n\n${batchFrame.length}\n${batchFrame}`, "c8o8Fe");
  assert.equal(batchRes.errorCode, 1003);
});

test("prepareGeminiImageDownloadUrl and buildDownloadGeneratedImagePayload format =s0, ?alr=yes, and c8o8Fe payload", () => {
  assert.equal(
    prepareGeminiImageDownloadUrl("https://lh3.googleusercontent.com/gg-dl/abc123"),
    "https://lh3.googleusercontent.com/gg-dl/abc123=s0?alr=yes",
  );
  assert.equal(
    prepareGeminiImageDownloadUrl("https://lh3.googleusercontent.com/gg-dl/abc123=s1024-rj"),
    "https://lh3.googleusercontent.com/gg-dl/abc123=s0?alr=yes",
  );

  const payload = buildDownloadGeneratedImagePayload({
    token: "$AfW07Tok",
    prompt: "draw a cat",
    conversationId: "c_1",
    responseId: "r_1",
    choiceId: "rc_1",
    placeholder: "http://googleusercontent.com/image_generation_content/0_1052",
  }) as unknown[];
  assert.equal((payload[0] as unknown[])[0] !== null, true);
  assert.deepEqual((payload[0] as unknown[])[1], [
    "http://googleusercontent.com/image_generation_content/0_1052",
    0,
  ]);
});

test("parseCookieImport supports Netscape cookies.txt format", () => {
  const txt = [
    "# Netscape HTTP Cookie File",
    "#HttpOnly_.google.com\tTRUE\t/\tTRUE\t1800000000\t__Secure-1PSID\tpsid_netscape",
    ".google.com\tTRUE\t/\tTRUE\t1800000000\tSAPISID\tsapi_netscape",
    ".example.com\tTRUE\t/\tTRUE\t1800000000\tIGNORED\tfoo",
  ].join("\n");
  const parsed = parseCookieImport(txt);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, "__Secure-1PSID");
  assert.equal(parsed[0].value, "psid_netscape");
  assert.equal(parsed[0].httpOnly, true);
  assert.equal(parsed[1].name, "SAPISID");
  assert.equal(parsed[1].value, "sapi_netscape");
});

test("parseCookieImport Netscape filter rejects spoofed domains like evilgoogle.com", () => {
  const txt = [
    ".google.com\tTRUE\t/\tTRUE\t1800000000\tSAPISID\tok_sapi",
    ".evilgoogle.com\tTRUE\t/\tTRUE\t1800000000\tSAPISID\tbad_sapi",
  ].join("\n");
  const parsed = parseCookieImport(txt);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].value, "ok_sapi");
});

test("parseStreamGenerateResponse strips markdown image placeholder without capturing trailing parens", () => {
  const cand = new Array(13).fill(null);
  cand[0] = "rc_md1";
  cand[1] = ["Look:\n\n![generated](http://googleusercontent.com/image_generation_content/0_1052)\n\nDone."];
  cand[12] = [
    {
      "8": [
        [[[null, null, null, [null, 1, "img.png", "https://lh3.googleusercontent.com/gg-dl/md_url", null, "$TokMD"]]]],
      ],
    },
  ];
  const inner = [null, ["c_md", "r_md"], null, null, [cand]];
  const frame = JSON.stringify([["wrb.fr", null, JSON.stringify(inner)]]);
  const res = parseStreamGenerateResponse(`)]}'\n\n${frame.length}\n${frame}`, "56fdd199312815e2");
  assert.equal(res.text, "Look:\n\nDone.");
  assert.equal(res.images?.[0].placeholder, "http://googleusercontent.com/image_generation_content/0_1052");
});

test("shouldProactivelyRotate triggers near __Secure-1PSIDRTS expiry or after >9m idle", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-rot-test-"));
  const origHome = process.env.GEMINI_ASSISTANT_HOME;
  process.env.GEMINI_ASSISTANT_HOME = tmpDir;
  try {
    const store = new CookieStore(
      path.join(tmpDir, "cookies.json"),
      path.join(tmpDir, "master.key"),
    );
    assert.equal(shouldProactivelyRotate(store), false);

    const nowSec = Math.floor(Date.now() / 1000);
    store.upsertMany([
      { name: "__Secure-1PSID", value: "psid_val", domain: "google.com", path: "/", secure: true },
      { name: "SAPISID", value: "sapi_val", domain: "google.com", path: "/", secure: true },
      {
        name: "__Secure-1PSIDRTS",
        value: "rts_val",
        domain: "google.com",
        path: "/",
        secure: true,
        expires: nowSec + 600,
      },
    ]);
    store.save();

    assert.equal(shouldProactivelyRotate(store, nowSec * 1000), false);
    assert.equal(shouldProactivelyRotate(store, (nowSec + 550) * 1000), true);
  } finally {
    if (origHome === undefined) delete process.env.GEMINI_ASSISTANT_HOME;
    else process.env.GEMINI_ASSISTANT_HOME = origHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("refreshCookiesWithBrowserProfile returns null cleanly when no profile exists or disabled", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-prof-test-"));
  const origHome = process.env.GEMINI_ASSISTANT_HOME;
  const origNoRefresh = process.env.GEMINI_NO_BROWSER_REFRESH;
  process.env.GEMINI_ASSISTANT_HOME = tmpDir;
  try {
    assert.equal(await refreshCookiesWithBrowserProfile(), null);
    process.env.GEMINI_NO_BROWSER_REFRESH = "1";
    assert.equal(await refreshCookiesWithBrowserProfile(), null);
  } finally {
    if (origHome === undefined) delete process.env.GEMINI_ASSISTANT_HOME;
    else process.env.GEMINI_ASSISTANT_HOME = origHome;
    if (origNoRefresh === undefined) delete process.env.GEMINI_NO_BROWSER_REFRESH;
    else process.env.GEMINI_NO_BROWSER_REFRESH = origNoRefresh;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseStreamGenerateResponse parses music cand[12][0]['87'] into media[] without polluting images[]", () => {
  const cand = new Array(13).fill(null);
  cand[0] = "rc_mus1";
  cand[1] = [
    "Here is your track!\n\nhttp://googleusercontent.com/generated_music_content/0",
  ];
  const mp3Tuple = new Array(17).fill(null);
  mp3Tuple[2] = "raindrops_on_the_keys.mp3";
  mp3Tuple[5] = "$TokMp3";
  mp3Tuple[7] = [
    "https://lh3.googleusercontent.com/gg-dl/music_audio=m140",
    "https://contribution.usercontent.google.com/download?c=abc&filename=raindrops_on_the_keys.mp3",
  ];
  mp3Tuple[11] = "audio/mpeg";
  mp3Tuple[16] = [[73, 500000000]];

  const mp4Tuple = new Array(18).fill(null);
  mp4Tuple[2] = "raindrops_on_the_keys.mp4";
  mp4Tuple[5] = "$TokMp4";
  mp4Tuple[7] = [
    "https://lh3.googleusercontent.com/gg-dl/music_vis",
    "https://contribution.usercontent.google.com/download?c=abc&filename=raindrops_on_the_keys.mp4",
    "https://lh3.googleusercontent.com/gg-dl/music_vis=mm,22,18",
  ];
  mp4Tuple[11] = "video/mp4";
  mp4Tuple[17] = [[73, 833000000], 1024, 1024];

  cand[12] = [
    {
      "8": [],
      "87": [
        [null, mp3Tuple],
        [null, mp4Tuple],
        ["Raindrops on the Keys", null, "Solitude in Grey", null, "Lo-fi Hip-Hop", ["Nostalgic", "Serene"]],
        ["bard/llm/lyria_3_5_fullsong/0.0.1"],
        null,
        [1],
        ["http://googleusercontent.com/generated_music_content/0"],
        null,
        4,
      ],
    },
  ];
  const inner = [null, ["c_mus", "r_mus"], null, null, [cand]];
  const frame = JSON.stringify([["wrb.fr", null, JSON.stringify(inner)]]);
  const res = parseStreamGenerateResponse(`)]}'\n\n${frame.length}\n${frame}`, "8c46e95b1a07cecc");

  assert.equal(res.text, "Here is your track!");
  assert.equal(res.images, undefined);
  assert.equal(res.media?.length, 2);
  assert.equal(res.media?.[0].kind, "audio");
  assert.equal(res.media?.[0].filename, "raindrops_on_the_keys.mp3");
  assert.equal(
    res.media?.[0].downloadUrl,
    "https://contribution.usercontent.google.com/download?c=abc&filename=raindrops_on_the_keys.mp3",
  );
  assert.equal(res.media?.[0].durationSec, 73.5);
  assert.equal(res.media?.[0].title, "Raindrops on the Keys");
  assert.equal(res.media?.[0].genre, "Lo-fi Hip-Hop");
  assert.deepEqual(res.media?.[0].moods, ["Nostalgic", "Serene"]);
  assert.equal(res.media?.[1].kind, "video");
  assert.equal(res.media?.[1].width, 1024);
  assert.equal(res.media?.[1].height, 1024);
});

test("parseStreamGenerateResponse handles async video_generation root[2] job start frame", () => {
  const inner = [
    null,
    ["c_vid1", "r_vid1"],
    {
      "7": [
        "I'm generating your video. This could take a few minutes, so check back to see when your video is ready.",
        ["video_generation", [null, null, "Video Generation"], 1],
      ],
    },
  ];
  const frame = JSON.stringify([["wrb.fr", null, JSON.stringify(inner)]]);
  const res = parseStreamGenerateResponse(`)]}'\n\n${frame.length}\n${frame}`, "8c46e95b1a07cecc");

  assert.equal(res.conversationId, "c_vid1");
  assert.equal(res.responseId, "r_vid1");
  assert.equal(res.pendingTask?.type, "video_generation");
  assert.equal(res.pendingTask?.statusCode, 1);
  assert.ok(res.pendingTask?.statusText?.includes("generating your video"));
});

test("parseListConversationTurnsResponse parses completed video cand[12][0]['60'] and pending video turns", () => {
  const vidTuple = new Array(25).fill(null);
  vidTuple[2] = "video.mp4";
  vidTuple[5] = "$TokVid";
  vidTuple[7] = [
    "https://lh3.googleusercontent.com/gg/vid_raw",
    "https://contribution.usercontent.google.com/download?c=vid&filename=video.mp4",
    "https://lh3.googleusercontent.com/gg/vid_raw=mm,22,18",
  ];
  vidTuple[11] = "video/mp4";
  vidTuple[17] = [[10, 27000000], 1280, 720];
  vidTuple[24] = 6144063;

  const doneChoice = new Array(13).fill(null);
  doneChoice[0] = "rc_vid_done";
  doneChoice[1] = ["Your video is ready!\n\nhttp://googleusercontent.com/generated_video_content/872971"];
  doneChoice[12] = [{ "8": [], "60": [[[[vidTuple]]]] }];

  const rawDone = [
    ["c_vid1", "r_vid_done"],
    null,
    [["Make a rain video"], 2, null, 1, "8c46e95b1a07cecc"],
    [[doneChoice]],
  ];
  const rawPending = [
    ["c_vid1", "r_vid_pend"],
    null,
    [["Pending video"], 2, null, 1, "8c46e95b1a07cecc"],
    [
      [["rc_pend", [""]]],
      null,
      null,
      null,
      [["Generating video...", ["video_generation", [], 1]]],
    ],
  ];

  const parsed = parseListConversationTurnsResponse([[rawDone, rawPending]], "c_vid1");
  assert.equal(parsed.turns.length, 2);
  // Chronological order (reversed from newest-first)
  assert.equal(parsed.turns[0].pendingTask?.type, "video_generation");
  assert.equal(parsed.turns[0].pendingTask?.statusCode, 1);
  assert.equal(parsed.turns[1].responseText, "Your video is ready!");
  assert.equal(parsed.turns[1].images, undefined);
  assert.equal(parsed.turns[1].media?.length, 1);
  assert.equal(parsed.turns[1].media?.[0].kind, "video");
  assert.equal(parsed.turns[1].media?.[0].width, 1280);
  assert.equal(parsed.turns[1].media?.[0].height, 720);
  assert.equal(parsed.turns[1].media?.[0].durationSec, 10.027);
  assert.equal(parsed.turns[1].media?.[0].byteSize, 6144063);
});

test("prepareGeminiMediaDownloadUrl preserves =m140 and leaves contribution download URLs intact", () => {
  assert.equal(
    prepareGeminiMediaDownloadUrl("https://lh3.googleusercontent.com/gg-dl/audio123=m140"),
    "https://lh3.googleusercontent.com/gg-dl/audio123=m140?alr=yes",
  );
  const direct =
    "https://contribution.usercontent.google.com/download?c=CgxiYXJk&filename=video.mp4&opi=103135050";
  assert.equal(prepareGeminiMediaDownloadUrl(direct), direct);
});

test("parseUserStatusResponse assigns auto first on Tự động and keeps Carbon free of pro alias", () => {
  const data = new Array(25).fill(null);
  data[15] = [
    ["auto_id", "Tự động", "Auto", [1], null, null, null, false, "", null, null, "Auto", null, null, null, false, "", 6],
    ["neon_id", "Neon", "Neon", [1], null, null, null, false, "", null, null, "Pro", null, null, null, false, "", 3],
    ["carbon_id", "Carbon", "Carbon", [1], null, null, null, false, "", null, null, "Ultra", null, null, null, false, "", 8],
  ];
  const parsed = parseUserStatusResponse(data);
  assert.equal(parsed.modes[0].aliases[0], "auto");
  assert.ok(parsed.modes[0].aliases.includes("flash-lite"));
  assert.ok(parsed.modes[1].aliases.includes("pro"));
  assert.ok(parsed.modes[2].aliases.includes("ultra"));
  assert.ok(parsed.modes[2].aliases.includes("carbon"));
  assert.equal(parsed.modes[2].aliases.includes("pro"), false);
});

test("getSessionsStorePath isolates secondary accounts and listSessions enforces limit on merged results", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-list-limit-"));
  const origHome = process.env.GEMINI_ASSISTANT_HOME;
  process.env.GEMINI_ASSISTANT_HOME = tmpDir;
  try {
    assert.equal(path.basename(getSessionsStorePath(0)), "sessions.json");
    assert.equal(path.basename(getSessionsStorePath(2)), "sessions.u2.json");

    const client = new GeminiAssistantClient(0);
    client.cookieStore.replaceAll(
      parseCookieImport("Cookie: __Secure-1PSID=psid_val; SAPISID=sapi_val"),
    );
    await client.localSessions.recordTurn({ conversationId: "c_local_1", title: "Local 1" });
    await client.localSessions.recordTurn({ conversationId: "c_local_2", title: "Local 2" });

    (client.http as unknown as { request: (url: string) => Promise<unknown> }).request = async (
      url: string,
    ) => {
      if (url.includes("/app")) {
        const html = `<script>window.WIZ_global_data = {"SNlM0e":"tok","cfb2h":"boq_test","TuX5cc":"vi"};</script>`;
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => html,
          bytes: async () => Buffer.from(html),
          dispose: () => {},
        };
      }
      if (url.includes("m=vLefie")) {
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => "",
          bytes: async () => new Uint8Array(),
          dispose: () => {},
        };
      }
      const remotePayload = [
        null,
        "next_cur",
        [
          ["c_remote_1", "Remote 1", null, null, null, [1700000300, 0]],
          ["c_remote_2", "Remote 2", null, null, null, [1700000200, 0]],
          ["c_remote_3", "Remote 3", null, null, null, [1700000100, 0]],
        ],
      ];
      const frame = JSON.stringify([["wrb.fr", "MaZiqc", JSON.stringify(remotePayload)]]);
      const body = `)]}'\n\n${frame.length}\n${frame}`;
      return {
        status: 200,
        ok: true,
        headers: new Headers(),
        body: null,
        text: async () => body,
        bytes: async () => Buffer.from(body),
        dispose: () => {},
      };
    };

    const res = await client.listSessions({ source: "all", limit: 3 });
    assert.equal(res.sessions.length, 3);
    assert.equal(res.nextCursor, "next_cur");
  } finally {
    if (origHome === undefined) delete process.env.GEMINI_ASSISTANT_HOME;
    else process.env.GEMINI_ASSISTANT_HOME = origHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("extractWizKeysFromBundle and helper-agnostic extractProtocolFromBundle handle renamed keys and Closure helpers", () => {
  const js = `
    var zXy=class extends _.Xx{constructor(a){super();this.buildLabel=a}pQa(a){this.buildLabel&&a.setParam("bl",this.buildLabel)}};
    var fSd=class extends _.Xx{constructor(){var a=_.Aa(_.Bb("NEW_FSID"));super();this.Zz=a}pQa(a){this.Zz&&a.setParam("f.sid",this.Zz)}};
    var e=_.Aa(_.Bb("NEW_BL"));e&&c.oa(new zXy(e));
    JAb(a).configure(_.Aa(_.Bb("NEW_AT")),_.Aa(_.Bb("NEW_GAIA")));
    _.Xse=class{constructor(){_.u(_.iA);this.Aa=_.Cc(_.Bb("NEW_PA"),"");this.oa=_.Cc(_.Bb("NEW_APIKEY"),"")}};
    (b=_.Cc(_.Bb("NEW_STOK"),""))&&(e["X-Server-Token"]=b);
    e=_.Cc(_.Bb("NEW_UP"),"https://push.clients6.google.com/upload/");
    var g=_.Dd(_.Bb("NEW_PUSH")),h=_.Dd(_.Bb("NEW_PCTX"));g={"Push-ID":g,"X-Tenant-Id":"bard-storage","X-Client-Pctx":h};
    class Q{get languageCode(){return _.Cc(_.Bb("NEW_LOC"),"en")}}
    _.kic=function(a,b,c){
      (b==null?0:b.locale)!=null?f:_.Zz(a,11)?_.m(a,11):"en-US";
      (b==null?0:b.modeVariantId)&&_.Yy(a,29,b.modeVariantId);
      var t;q=(t=b==null?void 0:b.hub)!=null?t:_.Shc();_.Yy(a,17,q);
      if(c=_.Cc(c("NEW_BL"),"")){let v;t=(v=_.Qw(a,hic,19))!=null?v:new hic;_.Yy(t,1,c)}
    };
    Pqd=function(a,b){var c=_.Qw(b,Mqd,22),d=_.Qw(b,_.Lqd,27),h=_.Rr(b,_.Jqd,19,void 0).map(H=>_.pqd(H,a.lja)),q,t=!((q=_.Zz(b,21))==null||!q.includes(107));d=_.Aqd(d,h,t);var x,D;return Object.assign({},{BQg:(D=(x=_.Rr(b,_.Hqd,23,void 0))==null?void 0:x.map(kqd))!=null?D:[]})}\n
    return this.Aa.fetch(b).pipe(_.Zz("GetUserStatus"),_.r(b=>Pqd(this,b)));
  `;

  const wizKeys = extractWizKeysFromBundle(js);
  assert.equal(wizKeys.at, "NEW_AT");
  assert.equal(wizKeys.gaiaId, "NEW_GAIA");
  assert.equal(wizKeys.buildLabel, "NEW_BL");
  assert.equal(wizKeys.fSid, "NEW_FSID");
  assert.equal(wizKeys.paBaseUrl, "NEW_PA");
  assert.equal(wizKeys.apiKey, "NEW_APIKEY");
  assert.equal(wizKeys.serverToken, "NEW_STOK");
  assert.equal(wizKeys.uploadUrl, "NEW_UP");
  assert.equal(wizKeys.pushId, "NEW_PUSH");
  assert.equal(wizKeys.clientPctx, "NEW_PCTX");
  assert.equal(wizKeys.locale, "NEW_LOC");

  const proto = extractProtocolFromBundle(js);
  assert.equal(proto.ext525001261?.locale, 11);
  assert.equal(proto.ext525001261?.modeVariantId, 29);
  assert.equal(proto.ext525001261?.buildLabelContainer, 19);
  assert.equal(proto.userStatus?.modesList, 19);
  assert.equal(proto.userStatus?.accountCapabilities, 21);
  assert.equal(proto.userStatus?.tools, 23);
  assert.equal(proto.userStatus?.policyRoot, 27);
});

test("resolveWizBootstrapFields uses custom wizKeys, value-pattern fallbacks, and SchemaRegistry respects schema-overrides.json", () => {
  const resolved = resolveWizBootstrapFields(
    {
      RENAMED_AT: "at_val",
      RENAMED_BL: "boq_gemini-web-uiserver_20261201.01_p0",
      RENAMED_API: "AIzaSyTestKey123456789012345",
      RENAMED_UP: "https://push.clients6.google.com/upload/",
      RENAMED_PA: "https://geminiweb-pa.clients6.google.com",
    },
    [],
    0,
    { at: "RENAMED_AT" },
  );
  assert.equal(resolved.at, "at_val");
  assert.equal(resolved.buildLabel, "boq_gemini-web-uiserver_20261201.01_p0");
  assert.equal(resolved.apiKey, "AIzaSyTestKey123456789012345");
  assert.equal(resolved.uploadUrl, "https://push.clients6.google.com/upload/");
  assert.equal(resolved.paBaseUrl, "https://geminiweb-pa.clients6.google.com");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-ov-test-"));
  const origHome = process.env.GEMINI_ASSISTANT_HOME;
  process.env.GEMINI_ASSISTANT_HOME = tmpDir;
  try {
    const ovPath = getSchemaOverridesPath();
    fs.writeFileSync(
      ovPath,
      JSON.stringify({
        rpcids: { ListConversations: "NewRpc1" },
        wizKeys: { at: "OvAtKey" },
        protocol: { userStatus: { policyRoot: 29 } },
      }),
      "utf8",
    );
    const reg = new SchemaRegistry(path.join(tmpDir, "schema-cache.json"), ovPath);
    assert.equal(reg.getRpcId("ListConversations"), "NewRpc1");
    assert.equal(reg.getWizKeys().at, "OvAtKey");
    assert.equal(reg.getProtocol().userStatus.policyRoot, 29);
  } finally {
    if (origHome === undefined) delete process.env.GEMINI_ASSISTANT_HOME;
    else process.env.GEMINI_ASSISTANT_HOME = origHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("fetchWizBootstrap skips bundle download on expired session when syncedBuildLabel already matches", async () => {
  const requestedUrls: string[] = [];
  const fakeHttp = {
    request: async (url: string) => {
      requestedUrls.push(url);
      const html = `
        <script>window.WIZ_global_data = {"cfb2h":"boq_gemini-web-uiserver_20261125.05_p0"};</script>
        <script src="https://gemini.gstatic.com/_/mss/boq-gemini-web-uiserver/_/js/k=test/m=vLefie"></script>
      `;
      return {
        status: 200,
        ok: true,
        headers: new Headers(),
        body: null,
        text: async () => html,
        bytes: async () => Buffer.from(html),
        dispose: () => {},
      };
    },
  } as unknown as Parameters<typeof fetchWizBootstrap>[0];

  await assert.rejects(
    () =>
      fetchWizBootstrap(fakeHttp, 0, {
        syncedBuildLabel: "boq_gemini-web-uiserver_20261125.05_p0",
      }),
    /Missing SNlM0e token/,
  );
  assert.equal(
    requestedUrls.some((u) => u.includes("m=vLefie")),
    false,
  );
});

test("parseStreamGenerateResponse and parseListConversationTurnsResponse extract Canvas cand[30] artifacts, unwrap code fences, and strip immersive_entry_chip", () => {
  const htmlBody = "<!DOCTYPE html>\n<html><body><h1>SÓNG</h1></body></html>";
  const fencedHtml = `\`\`\`html\n${htmlBody}\n\`\`\``;
  const cand = new Array(31).fill(null);
  cand[0] = "rc_canvas_1";
  cand[1] = [
    "Here is your webpage.\n\nhttp://googleusercontent.com/immersive_entry_chip/0\n\nEnjoy!",
  ];
  cand[12] = [
    {
      "8": [],
      "57": [
        [
          ["http://googleusercontent.com/immersive_entry_chip/0"],
          "c_canv1_index.html",
          null,
          "SÓNG Roastery",
          null,
          [1795943656, 0],
          null,
          2,
        ],
      ],
    },
  ];
  cand[30] = [
    [
      "c_canv1_index.html",
      null,
      "SÓNG Roastery",
      null,
      fencedHtml,
      null,
      null,
      null,
      null,
      "index.html",
      2,
    ],
  ];

  const inner = [null, ["c_canv1", "r_canv1"], null, null, [cand]];
  const frame = JSON.stringify([["wrb.fr", null, JSON.stringify(inner)]]);
  const res = parseStreamGenerateResponse(
    `)]}'\n\n${frame.length}\n${frame}`,
    "56fdd199312815e2",
  );
  assert.equal(res.text, "Here is your webpage.\n\nEnjoy!");
  assert.equal(res.images, undefined);
  assert.equal(res.artifacts.length, 1);
  assert.equal(res.artifacts[0].id, "c_canv1_index.html");
  assert.equal(res.artifacts[0].title, "SÓNG Roastery");
  assert.equal(res.artifacts[0].filename, "index.html");
  assert.equal(res.artifacts[0].content, htmlBody);

  const rawTurn = [
    ["c_canv1", "r_canv1"],
    null,
    [["Design a cafe site"], 2, null, 1, "56fdd199312815e2"],
    [[cand]],
  ];
  const parsedTurns = parseListConversationTurnsResponse([[rawTurn]], "c_canv1");
  assert.equal(parsedTurns.turns.length, 1);
  assert.equal(parsedTurns.turns[0].responseText, "Here is your webpage.\n\nEnjoy!");
  assert.equal(parsedTurns.turns[0].artifacts?.length, 1);
  assert.equal(parsedTurns.turns[0].artifacts?.[0].content, htmlBody);
});

test("stripMediaAndImagePlaceholders removes lmdx_content URLs and markdown links", () => {
  const bare =
    "Summary text.\n\nhttp://googleusercontent.com/lmdx_content/sCtGXanRgCiYEJqZyfFZJT";
  assert.equal(stripMediaAndImagePlaceholders(bare, [], [], []), "Summary text.");

  const md =
    "Guide:\n\n[view](http://googleusercontent.com/lmdx_content/abc123)\n\nEnd.";
  assert.equal(stripMediaAndImagePlaceholders(md, [], [], []), "Guide:\n\nEnd.");
});

test("getPreferredDefaultModeAliasesForTool and ask AbortSignal behave as expected", async () => {
  assert.deepEqual(getPreferredDefaultModeAliasesForTool("image"), ["fast"]);
  assert.deepEqual(getPreferredDefaultModeAliasesForTool("video"), ["pro", "thinking"]);
  assert.deepEqual(getPreferredDefaultModeAliasesForTool("deep_research"), ["pro", "thinking"]);
  assert.deepEqual(getPreferredDefaultModeAliasesForTool("music"), []);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-abort-test-"));
  const origHome = process.env.GEMINI_ASSISTANT_HOME;
  process.env.GEMINI_ASSISTANT_HOME = tmpDir;
  try {
    const client = new GeminiAssistantClient(0);
    const ac = new AbortController();
    ac.abort(new Error("User cancelled"));
    await assert.rejects(
      () => client.ask({ prompt: "hello", signal: ac.signal }),
      /User cancelled/,
    );
  } finally {
    if (origHome === undefined) delete process.env.GEMINI_ASSISTANT_HOME;
    else process.env.GEMINI_ASSISTANT_HOME = origHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("searchSessions enforces limit, ask rejects thinkingLevel on Auto, and getSession handles RPC 1176 without schema drift retry", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-fixes-test-"));
  const origHome = process.env.GEMINI_ASSISTANT_HOME;
  process.env.GEMINI_ASSISTANT_HOME = tmpDir;
  try {
    const client = new GeminiAssistantClient(0);
    client.cookieStore.replaceAll(
      parseCookieImport("Cookie: __Secure-1PSID=psid_val; SAPISID=sapi_val"),
    );

    let bundleSyncCalls = 0;
    (client.http as unknown as { request: (url: string, opts?: { body?: string }) => Promise<unknown> }).request = async (
      url: string,
      opts?: { body?: string },
    ) => {
      if (url.includes("/app")) {
        const html = `<script>window.WIZ_global_data = {"SNlM0e":"tok","cfb2h":"boq_test","TuX5cc":"en"};</script>`;
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => html,
          bytes: async () => Buffer.from(html),
          dispose: () => {},
        };
      }
      if (url.includes("m=vLefie")) {
        bundleSyncCalls += 1;
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => "",
          bytes: async () => new Uint8Array(),
          dispose: () => {},
        };
      }
      if (url.includes("rpcids=otAQ7b")) {
        const data = new Array(25).fill(null);
        data[15] = [
          ["8c46e95b1a07cecc", "Auto", "Auto", [1], null, null, null, false, "", null, null, "Auto", null, null, null, false, "", 6],
          ["56fdd199312815e2", "4 Hydrogen", "Fast", [1], null, null, null, false, "", null, null, "Fast", null, null, null, false, "", 1],
        ];
        data[24] = [
          "policy",
          [
            [["", 6, false, null, "Auto"], [], 1],
            [["", 1, false, null, "4 Hydrogen"], [[1, "Low"], [2, "High"]], 1],
          ],
        ];
        const frame = JSON.stringify([["wrb.fr", "otAQ7b", JSON.stringify(data)]]);
        const body = `)]}'\n\n${frame.length}\n${frame}`;
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => body,
          bytes: async () => Buffer.from(body),
          dispose: () => {},
        };
      }
      if (url.includes("rpcids=hNvQHb")) {
        const frame = JSON.stringify([
          ["wrb.fr", "hNvQHb", null, null, null, [3, null, [["type.googleapis.com/assistant.boq.bard.application.BardErrorInfo", [1176]]]], "generic"],
        ]);
        const body = `)]}'\n\n${frame.length}\n${frame}`;
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => body,
          bytes: async () => Buffer.from(body),
          dispose: () => {},
        };
      }
      if (url.includes("rpcids=qNCTkf") || opts?.body?.includes("qNCTkf")) {
        const searchPayload = [
          [
            [["c_1", "One"], null, [[1, "hit 1", [1700000001, 0]]]],
            [["c_2", "Two"], null, [[1, "hit 2", [1700000002, 0]]]],
            [["c_3", "Three"], null, [[1, "hit 3", [1700000003, 0]]]],
          ],
        ];
        const frame = JSON.stringify([["wrb.fr", "qNCTkf", JSON.stringify(searchPayload)]]);
        const body = `)]}'\n\n${frame.length}\n${frame}`;
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => body,
          bytes: async () => Buffer.from(body),
          dispose: () => {},
        };
      }
      throw new Error(`Unexpected URL in test: ${url}`);
    };

    const searchLimited = await client.searchSessions("hit", { limit: 2 });
    assert.equal(searchLimited.length, 2);
    assert.equal(searchLimited[0].conversationId, "c_1");
    assert.equal(searchLimited[1].conversationId, "c_2");

    await assert.rejects(
      () => client.ask({ prompt: "hi", mode: "auto", thinkingLevel: "high" }),
      /does not support thinkingLevel/,
    );

    const syncsBefore1176 = bundleSyncCalls;
    await assert.rejects(
      () => client.getSession("nonexistent_session_xyz"),
      (err: unknown) =>
        err instanceof GeminiRpcError &&
        err.code === 1176 &&
        /not found or inaccessible/i.test(err.message),
    );
    assert.equal(bundleSyncCalls, syncsBefore1176);
  } finally {
    if (origHome === undefined) delete process.env.GEMINI_ASSISTANT_HOME;
    else process.env.GEMINI_ASSISTANT_HOME = origHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runStreamGenerateTurn sets preferNativeFetch: true to avoid HTTP/2 streaming stalls", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-stream-fetch-"));
  const origHome = process.env.GEMINI_ASSISTANT_HOME;
  process.env.GEMINI_ASSISTANT_HOME = tmpDir;
  try {
    const store = new CookieStore(
      path.join(tmpDir, "cookies.enc.json"),
      path.join(tmpDir, "master.key"),
    );
    let capturedPreferNativeFetch: boolean | undefined;
    const inner = [
      null,
      ["c_stream1", "r_stream1"],
      null,
      null,
      [["rc_stream1", ["OK"]]],
    ];
    const frame = JSON.stringify([["wrb.fr", null, JSON.stringify(inner)]]);
    const body = `)]}'\n\n${frame.length}\n${frame}`;
    const fakeHttp = {
      request: async (_url: string, opts?: { preferNativeFetch?: boolean }) => {
        capturedPreferNativeFetch = opts?.preferNativeFetch;
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => body,
          bytes: async () => Buffer.from(body),
          dispose: () => {},
        };
      },
    } as unknown as Parameters<typeof runStreamGenerateTurn>[0];

    const res = await runStreamGenerateTurn(
      fakeHttp,
      store,
      {
        at: "at_tok",
        fSid: "fsid",
        apiKey: "",
        serverToken: "",
        buildLabel: "boq_test",
        locale: "en",
        accountIndex: 0,
        paBaseUrl: "https://geminiweb-pa.clients6.google.com",
        uploadUrl: "https://push.clients6.google.com/upload/",
        bundleUrls: [],
        raw: {},
      },
      {
        prompt: "hello",
        modeId: "8c46e95b1a07cecc",
      },
    );
    assert.equal(capturedPreferNativeFetch, true);
    assert.equal(res.text, "OK");
  } finally {
    if (origHome === undefined) delete process.env.GEMINI_ASSISTANT_HOME;
    else process.env.GEMINI_ASSISTANT_HOME = origHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseListConversationTurnsResponse ignores timestamp tuples in image metaTuple[9]", () => {
  const cand = new Array(13).fill(null);
  cand[0] = "rc_img_hist";
  cand[1] = ["http://googleusercontent.com/image_generation_content/0"];
  const metaTuple = [
    null,
    1,
    "watermarked_img.png",
    "https://lh3.googleusercontent.com/gg/img_hist",
    null,
    "$Tok",
    null,
    null,
    null,
    [1795982571, 687902948],
    null,
    "image/png",
    null,
    null,
    null,
    [null, null, 2078673],
  ];
  cand[12] = [{ "8": [[[[null, null, null, metaTuple]]]] }];
  const rawTurn = [
    ["c_hist1", "r_hist1"],
    null,
    [["Draw"], 2, null, 1, "e6fa609c3fa255c0"],
    [[cand]],
  ];
  const parsed = parseListConversationTurnsResponse([[rawTurn]], "c_hist1");
  assert.equal(parsed.turns[0].images?.length, 1);
  assert.equal(parsed.turns[0].images?.[0].width, undefined);
  assert.equal(parsed.turns[0].images?.[0].height, undefined);
  assert.equal(parsed.turns[0].images?.[0].byteSize, 2078673);
});

test("extractProtocolFromBundle handles newline before modeId setter, clientCapabilities, and new feature tool aliases", () => {
  const js = `
    _.R4b=function(a,b){return _.yg(a,5,b)};
    _.xv=class extends _.k{constructor(a){super(a)}getRequestSource(){return _.bg(this,1)}setLocale(a){return _.yg(this,7,a)}getClientCapabilities(a){return _.dn(this,9,a)}};
    _.fic=function(a,b,c){
      (b==null?0:b.modeId)&&\n_.R4b(a,b.modeId);
      (b==null?0:b.modeVariantId)&&_.yg(a,25,b.modeVariantId);
    };
  `;
  const proto = extractProtocolFromBundle(js);
  assert.equal(proto.ext525001261?.modeId, 5);
  assert.equal(proto.ext525001261?.clientCapabilities, 9);

  const reg = new SchemaRegistry(
    path.join(os.tmpdir(), `nonexistent-schema-${Date.now()}.json`),
    path.join(os.tmpdir(), `nonexistent-ov-${Date.now()}.json`),
  );
  assert.equal(reg.getFeatureModeId("slides"), 8);
  assert.equal(reg.getFeatureModeId("dashboard"), 7);
  assert.equal(reg.getFeatureModeId("web_page"), 19);
  assert.equal(reg.getFeatureModeId("tasks"), 37);
});

test("buildStreamGenerateInnerReq attaches notebooks at field 12 and projectId/gem at index 19", () => {
  assert.equal(normalizeNotebookId("abc-123"), "notebooks/abc-123");
  assert.equal(normalizeNotebookId("notebooks/abc-123"), "notebooks/abc-123");

  const inner = buildStreamGenerateInnerReq(
    {
      prompt: "Summarize my notebook",
      notebookIds: ["dc594c3e-fad3-407f-94e2-48ed464d0564"],
      projectId: "gem_abc123",
      featureModeIds: [13],
    },
    "en",
  ) as unknown[];

  const promptBlock = inner[0] as unknown[];
  const attachments = promptBlock[3] as unknown[][];
  assert.equal(attachments.length, 1);
  assert.deepEqual(attachments[0][11], [
    ["notebooks/dc594c3e-fad3-407f-94e2-48ed464d0564"],
  ]);
  assert.equal(inner[19], "gem_abc123");
  assert.equal(inner[49], 13);
  assert.equal(inner[55], undefined);
});

test("parsers handle Notebooks, Gems, Scheduled Tasks, and Memories payloads", () => {
  const notebooks = parseListNotebooksResponse([
    [["notebooks/nb-1", "", [1796225195, 0], 0], ["notebooks/nb-2", "Study Notes", [1796226000, 0], 1]],
  ]);
  assert.equal(notebooks.length, 2);
  assert.equal(notebooks[0].title, "Untitled notebook");
  assert.equal(notebooks[1].title, "Study Notes");

  const gems = parseListBotsResponse(
    [
      null,
      null,
      [["bot-1", ["Code Reviewer", "Reviews PRs"], ["Be strict."], true]],
    ],
    "user",
  );
  assert.equal(gems.length, 1);
  assert.equal(gems[0].id, "bot-1");
  assert.equal(gems[0].title, "Code Reviewer");
  assert.equal(gems[0].instruction, "Be strict.");
  assert.equal(gems[0].isPinned, true);

  const taskPayload = buildCreateTaskPayload({
    prompt: "Check AI news",
    title: "Daily AI Brief",
    hours: 8,
    minutes: 30,
    daysOfWeek: [1, 3, 5],
    timezone: "Asia/Ho_Chi_Minh",
  }) as unknown[][];
  assert.equal((taskPayload[0][0] as unknown[])[0], "Check AI news");
  assert.equal((taskPayload[0][0] as unknown[])[2], "Daily AI Brief");
  assert.deepEqual(((taskPayload[0][2] as unknown[][])[0] as unknown[])[0], [[8, 30, 0]]);
  assert.deepEqual(((taskPayload[0][2] as unknown[][])[0] as unknown[])[1], [1, 3, 5]);

  const tasks = parseListTasksResponse([
    [
      [
        "task_1",
        [
          ["Check AI news", null, "Daily AI Brief", 1],
          null,
          [[[[8, 30, 0]], [1, 3, 5], null, null, [1, 5], null, null, ["Asia/Ho_Chi_Minh"]]],
          ["c_task1"],
        ],
        [1, null, null, null, null, [1796225000, 0], [1796224000, 0]],
      ],
    ],
  ]);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].taskId, "task_1");
  assert.equal(tasks[0].status, "active");
  assert.equal(tasks[0].title, "Daily AI Brief");
  assert.equal(tasks[0].schedule?.timezone, "Asia/Ho_Chi_Minh");

  const memories = parseListMemoriesResponse([
    [["mem_1", "Prefers TypeScript", [1796225000, 0]]],
  ]);
  assert.equal(memories.length, 1);
  assert.equal(memories[0].id, "mem_1");
  assert.equal(memories[0].text, "Prefers TypeScript");
});


import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CookieStore,
  parseCookieImport,
} from "../dist/core/auth/cookie-store.js";
import { buildGoogleAuthorizationHeader } from "../dist/core/auth/sapisid.js";
import { readInstalledDesktopProfile } from "../dist/core/config/paths.js";
import {
  parseBatchExecuteResponse,
  parseUserStatusResponse,
} from "../dist/core/protocol/batchexecute.js";
import {
  buildStreamGenerateInnerReq,
  parseStreamGenerateResponse,
} from "../dist/core/protocol/stream-generate.js";
import {
  encodeExt525001261,
  encodeProcessSessionInitPayload,
  encodeProcessSessionPromptPayload,
  parseProcessSessionStream,
} from "../dist/core/protocol/process-session.js";
import {
  decodeProtoFields,
  fieldAsString,
  fieldAsSubMessage,
  findField,
} from "../dist/core/protocol/protobuf.js";
import {
  extractEnumsFromBundle,
  extractProcessSessionPathFromBundle,
  extractRpcIdsFromBundle,
} from "../dist/core/protocol/schema-sync.js";
import {
  extractBundleUrlsFromHtml,
  parseWizGlobalDataFromHtml,
} from "../dist/core/protocol/wiz-bootstrap.js";
import { LocalSessionStore } from "../dist/core/sessions/local-store.js";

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
      featureModeIds: [13],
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
  assert.deepEqual(inner[55], [[13]]);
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

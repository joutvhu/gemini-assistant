import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { encodeExt525001261, getDataDir } from "../dist/index.js";
import { analyzeBundles } from "../scripts/dev-probe/bundle-analyzer.mjs";
import {
  cloneBrowserProfile,
  diffUiTrees,
} from "../scripts/dev-probe/cdp-helpers.mjs";
import {
  analyzeCaptureData,
  analyzeStreamGenerateInnerReq,
  decodeExt525001261Header,
  detectCandStructuralAnomalies,
} from "../scripts/dev-probe/har-analyzer.mjs";
import {
  collectSecretsFromWiz,
  redactHarEntry,
  redactString,
  redactUrl,
} from "../scripts/dev-probe/redact.mjs";

test("redact utilities scrub Cookie, Set-Cookie, Authorization, X-Server-Token, SNlM0e/at, SAPISID hashes, and gaiaId", () => {
  const wiz = {
    SNlM0e: "AJuLMu2secretAtToken:1795861235",
    S06Grb: "109876543210987654321",
    PI9WOb: "serverTokenSecretXYZ",
  };
  const secrets = collectSecretsFromWiz(wiz);
  assert.ok(secrets.includes(wiz.SNlM0e));
  assert.ok(secrets.includes(wiz.S06Grb));

  const psUrl =
    "https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8&$httpHeaders=" +
    encodeURIComponent(
      "Authorization:SAPISIDHASH 1795861235_abcdef0123456789\r\nX-Server-Token:serverTokenSecretXYZ\r\nCookie:__Secure-1PSID=secretCookie\r\nx-goog-ext-525001261-bin:CAA=",
    );
  const redUrl = redactUrl(psUrl, secrets);
  assert.ok(!redUrl.includes("1795861235_abcdef0123456789"));
  assert.ok(!redUrl.includes("serverTokenSecretXYZ"));
  assert.ok(!redUrl.includes("secretCookie"));
  assert.ok(redUrl.includes("x-goog-ext-525001261-bin"));

  const encodedAt = encodeURIComponent(wiz.SNlM0e);
  const body = `f.req=%5B%5D&at=${encodedAt}`;
  const redBody = redactString(body, secrets);
  assert.ok(!redBody.includes(encodedAt));
  assert.ok(!redBody.includes("AJuLMu2secretAtToken"));

  const entry = redactHarEntry(
    {
      request: {
        url: psUrl,
        headers: [
          { name: "Cookie", value: "__Secure-1PSID=verysecret; SAPISID=alsosecret" },
          { name: "Authorization", value: "SAPISIDHASH 123_deadbeef" },
          { name: "X-Server-Token", value: "serverTokenSecretXYZ" },
        ],
        requestHeaders: {
          Cookie: "__Secure-1PSID=verysecret; NID=nidsecret",
          "Proxy-Authorization": "Basic supersecret",
        },
        cookies: [{ name: "__Secure-1PSID", value: "verysecret" }],
        postData: { text: body },
      },
      response: {
        headers: [{ name: "Set-Cookie", value: "__Secure-1PSIDTS=newsecret; Path=/; HttpOnly" }],
        content: {
          text: JSON.stringify(wiz),
        },
      },
    },
    secrets,
  );

  const serialized = JSON.stringify(entry);
  assert.ok(!serialized.includes("verysecret"));
  assert.ok(!serialized.includes("alsosecret"));
  assert.ok(!serialized.includes("nidsecret"));
  assert.ok(!serialized.includes("supersecret"));
  assert.ok(!serialized.includes("newsecret"));
  assert.ok(!serialized.includes("123_deadbeef"));
  assert.ok(!serialized.includes("serverTokenSecretXYZ"));
  assert.ok(!serialized.includes("AJuLMu2secretAtToken"));
  assert.ok(!serialized.includes("109876543210987654321"));

  // Preserve field/cookie names and Set-Cookie attributes while redacting values
  assert.equal(
    entry.request.headers[0].value,
    "__Secure-1PSID=[REDACTED_COOKIE]; SAPISID=[REDACTED_COOKIE]",
  );
  assert.equal(
    entry.request.requestHeaders.Cookie,
    "__Secure-1PSID=[REDACTED_COOKIE]; NID=[REDACTED_COOKIE]",
  );
  assert.equal(
    entry.request.requestHeaders["Proxy-Authorization"],
    "[REDACTED_AUTHORIZATION]",
  );
  assert.equal(
    entry.response.headers[0].value,
    "__Secure-1PSIDTS=[REDACTED_COOKIE]; Path=/; HttpOnly",
  );

  // Shared non-circular references should both be preserved (not marked [Circular])
  const shared = { MODE_CATEGORY_NEW: 99 };
  const redactedShared = redactHarEntry({ a: shared, b: shared }, secrets);
  assert.deepEqual(redactedShared.a, { MODE_CATEGORY_NEW: 99 });
  assert.deepEqual(redactedShared.b, { MODE_CATEGORY_NEW: 99 });
});

test("cloneBrowserProfile skips lockfiles and caches, handles missing source, and blocks production data dir", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gem-probe-clone-"));
  const srcDir = path.join(tmpRoot, "src-profile");
  const destDir = path.join(tmpRoot, "dest-profile");
  const missingSrc = path.join(tmpRoot, "missing-profile");
  const emptyDest = path.join(tmpRoot, "empty-dest");

  try {
    fs.mkdirSync(path.join(srcDir, "Default", "Cache"), { recursive: true });
    fs.mkdirSync(path.join(srcDir, "Crashpad"), { recursive: true });
    fs.writeFileSync(path.join(srcDir, "SingletonLock"), "1234", "utf8");
    fs.writeFileSync(path.join(srcDir, "Default", "Cookies.lock"), "lock", "utf8");
    fs.writeFileSync(path.join(srcDir, "Default", "Preferences"), '{"ok":true}', "utf8");
    fs.writeFileSync(path.join(srcDir, "Default", "Cache", "data_0"), "junk", "utf8");
    fs.writeFileSync(path.join(srcDir, "Crashpad", "dump.dmp"), "junk", "utf8");

    const res = cloneBrowserProfile(srcDir, destDir);
    assert.equal(res.cloned, true);
    assert.equal(res.createdEmpty, false);
    assert.equal(fs.existsSync(path.join(destDir, "Default", "Preferences")), true);
    assert.equal(fs.existsSync(path.join(destDir, "SingletonLock")), false);
    assert.equal(fs.existsSync(path.join(destDir, "Default", "Cookies.lock")), false);
    assert.equal(fs.existsSync(path.join(destDir, "Default", "Cache")), false);
    assert.equal(fs.existsSync(path.join(destDir, "Crashpad")), false);

    const emptyRes = cloneBrowserProfile(missingSrc, emptyDest);
    assert.equal(emptyRes.cloned, false);
    assert.equal(emptyRes.createdEmpty, true);
    assert.equal(fs.existsSync(emptyDest), true);

    assert.throws(() => {
      cloneBrowserProfile(srcDir, path.join(getDataDir(), "browser-profile"));
    }, /Refusing to clone profile into production data dir/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("diffUiTrees detects added, removed, and changed UI controls", () => {
  const prevTree = {
    modeSelectors: [
      { tag: "button", testId: "mode-fast", text: "Fast", selected: true },
      { tag: "button", testId: "mode-old", text: "Old Mode", selected: false },
    ],
    thinkingControls: [
      { tag: "button", ariaLabel: "Thinking level", text: "Standard", disabled: false },
    ],
    toolItems: [
      { tag: "button", role: "menuitem", testId: "tool-canvas", text: "Canvas" },
    ],
    inputControls: [
      { tag: "rich-textarea", ariaLabel: "Enter a prompt here" },
    ],
  };

  const nextTree = {
    modeSelectors: [
      { tag: "button", testId: "mode-fast", text: "Fast", selected: false },
      { tag: "button", testId: "mode-ultra", text: "Ultra", selected: true },
    ],
    thinkingControls: [
      { tag: "button", ariaLabel: "Thinking level", text: "Extended", disabled: false },
    ],
    toolItems: [
      { tag: "button", role: "menuitem", testId: "tool-canvas", text: "Canvas" },
      { tag: "button", role: "menuitem", testId: "tool-new", text: "New Tool" },
    ],
    inputControls: [
      { tag: "rich-textarea", ariaLabel: "Enter a prompt here" },
    ],
  };

  const diff = diffUiTrees(prevTree, nextTree);
  assert.equal(diff.summary.hasChanges, true);
  assert.equal(diff.summary.totalAdded, 2);
  assert.equal(diff.summary.totalRemoved, 1);
  assert.equal(diff.summary.totalChanged, 2);
  assert.equal(diff.categories.modeSelectors.added[0]?.testId, "mode-ultra");
  assert.equal(diff.categories.modeSelectors.removed[0]?.testId, "mode-old");
  assert.equal(diff.categories.modeSelectors.changed[0]?.key, "tid:mode-fast");
  assert.equal(diff.categories.toolItems.added[0]?.testId, "tool-new");
});

test("analyzeBundles classifies MATCHED, CHANGED, MISSED, newly discovered items, and dumps snippets", () => {
  const tmpSnippets = fs.mkdtempSync(path.join(os.tmpdir(), "gem-probe-snip-"));
  try {
    const syntheticJs = `
      var r1={kc:"otAQ7b",rc:"/BardFrontendService.GetUserStatus"};
      var r2={kc:"MaZiqNEW",rc:"/BardFrontendService.ListConversations"};
      var r3={kc:"xNew99",rc:"/BardFrontendService.BrandNewEndpoint"};
      var fm=["assistant.lamda.FeatureMode",[null,[["FEATURE_MODE_DEEP_RESEARCH",1],["FEATURE_MODE_BRAND_NEW",99]]]];
      var tl={THINKING_LEVEL_UNSPECIFIED:0,THINKING_LEVEL_STANDARD:1,THINKING_LEVEL_ULTRA_THINK:9};
      var mc={MODE_CATEGORY_UNSPECIFIED:0,MODE_CATEGORY_FAST:1};
      var ps=\`\${a.base}/v2/processSession\`;
      // anchor without full ext525001261 pattern so MISSED triggers snippet dump:
      function brokenExt(b){return b.modeVariantId)?b.modeVariantId:null;}
    `;

    const report = analyzeBundles(
      [{ url: "https://gemini.gstatic.com/_/js/m=vLefie", text: syntheticJs }],
      { snippetsDir: tmpSnippets, timestampSlug: "test" },
    );

    const cov = report.coverage as {
      rpcids: { items: Record<string, { status: string }> };
      processSessionPath: { status: string; extracted?: string };
    };
    assert.equal(cov.rpcids.items.GetUserStatus.status, "MATCHED");
    assert.equal(cov.rpcids.items.ListConversations.status, "CHANGED");
    assert.equal(cov.rpcids.items.StreamGenerate.status, "MISSED");
    assert.equal(cov.processSessionPath.status, "CHANGED");
    assert.equal(cov.processSessionPath.extracted, "/v2/processSession");

    assert.equal(report.newlyDiscovered.rpcids.BrandNewEndpoint, "xNew99");
    assert.equal(report.newlyDiscovered.featureModes.FEATURE_MODE_BRAND_NEW, 99);
    assert.equal(report.newlyDiscovered.thinkingLevels.THINKING_LEVEL_ULTRA_THINK, 9);

    assert.ok(report.missedCategories.includes("ext525001261"));
    assert.ok(report.snippetFiles.length > 0);
    assert.equal(fs.existsSync(report.snippetFiles[0].path), true);
  } finally {
    fs.rmSync(tmpSnippets, { recursive: true, force: true });
  }
});

test("har-analyzer decodes ext525001261, diffs innerReq, and flags UNKNOWN_CAND_SHAPE anomalies", () => {
  const b64 = encodeExt525001261({
    modeId: "56fdd199312815e2",
    locale: "en",
    buildLabel: "boq_gemini-web-uiserver_20261125.05_p0",
    timezone: "Asia/Bangkok",
    deviceUuid: "DC144DCB-E38F-44A0-962C-DE5AF05DD0E7",
    modeCategory: 1,
    thinkingLevel: 2,
  });
  const decodedProto = decodeExt525001261Header(b64) as {
    format: string;
    diffVsOurs: { inSync: boolean };
  };
  assert.equal(decodedProto.format, "protobuf");
  assert.equal(decodedProto.diffVsOurs.inSync, true);

  const decodedJson = decodeExt525001261Header(
    '[1,null,null,null,null,null,"vi",null,[4],null,null,null,null,null,null,null,"UUID",["boq_test"]]',
  ) as { format: string; locale: string };
  assert.equal(decodedJson.format, "json");
  assert.equal(decodedJson.locale, "vi");

  const fakeInner = new Array(85).fill(null);
  fakeInner[0] = ["hello", 0, null, null, null, null, 0];
  fakeInner[1] = ["en"];
  fakeInner[2] = ["", "", ""];
  fakeInner[80] = 2;
  fakeInner[84] = ["unexpected_new_field"];
  const reqBody = new URLSearchParams({
    "f.req": JSON.stringify([null, JSON.stringify(fakeInner)]),
    at: "secret_at_token",
  }).toString();

  const innerAnalysis = analyzeStreamGenerateInnerReq(reqBody) as {
    extraPopulatedInBrowser: Array<{ protoField: number }>;
  };
  assert.equal(innerAnalysis.extraPopulatedInBrowser.length, 1);
  assert.equal(innerAnalysis.extraPopulatedInBrowser[0].protoField, 85);

  const anomalies = detectCandStructuralAnomalies(
    [
      "rc_1",
      ["ok"],
      ...new Array(10).fill(null),
      [{ "999": ["mystery_media_shape"] }],
      ...new Array(17).fill(null),
      [[12345, { unknown: true }]],
    ],
    [null, ["c_1", "r_1"], { unknownStatus: ["new_task_shape"] }],
  );
  assert.equal(anomalies.filter((a) => a.code === "UNKNOWN_CAND_SHAPE").length, 3);

  const emptyCand12Anomalies = detectCandStructuralAnomalies(
    ["rc_empty12", ["ok"], ...new Array(10).fill(null), [null, null, null, null, null, null, null, []]],
    null,
  );
  assert.equal(emptyCand12Anomalies.length, 0);

  const report = analyzeCaptureData({
    sourceType: "capture-dir",
    sourcePath: "tmp/dev-probe/captures/test",
    entries: [
      {
        index: 0,
        method: "POST",
        url: "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate",
        category: "streamGenerate",
        status: 200,
        mimeType: "text/plain",
        requestHeaders: [
          { name: "x-goog-ext-525001261-bin", value: b64 },
          { name: "Cookie", value: "__Secure-1PSID=should_be_redacted" },
        ],
        responseHeaders: [],
        requestBody: reqBody,
        responseBody: `)]}'\n\n[["wrb.fr","RxAFq","${JSON.stringify([
          null,
          ["c_1", "r_1"],
          null,
          null,
          [["rc_1", ["hi"], null, null, null, null, null, null, null, null, null, null, [{ "999": ["x"] }]]],
        ]).replace(/"/g, '\\"')}",null,null,null,"generic"]]`,
      },
    ],
  }) as { anomalies: Array<{ code: string }> };

  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes("should_be_redacted"));
  assert.ok(!serialized.includes("secret_at_token"));
  assert.ok(report.anomalies.some((a) => a.code === "UNKNOWN_CAND_SHAPE"));
  assert.ok(report.anomalies.some((a) => a.code === "INNER_REQ_EXTRA_FIELDS"));
});

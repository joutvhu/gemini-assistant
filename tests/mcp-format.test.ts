import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUpdateConversationTitlePayload,
  formatMcpAskResponse,
  formatMcpCapabilities,
  formatMcpModes,
  formatMcpSearchSessions,
  formatMcpSessionHistory,
  formatMcpSessionsList,
  formatMcpStatus,
  formatMcpSyncSchema,
  parseSearchConversationsResponse,
  parseUserStatusResponse,
} from "../dist/index.js";

test("inferAliases normalizes Vietnamese diacritics instead of producing broken slugs", () => {
  const data = new Array(25).fill(null);
  data[15] = [
    ["8c46e95b1a07cecc", "Tự động", "Tự động", [1, 2], null, null, null, false, "", null, null, "Tự động"],
  ];
  const parsed = parseUserStatusResponse(data);
  assert.ok(parsed.modes[0].aliases.includes("auto"));
  assert.ok(parsed.modes[0].aliases.includes("tu-dong"));
  assert.ok(!parsed.modes[0].aliases.includes("t-ng"));
});

test("formatMcpStatus strips raw rpcids, cookieNames, desktopProfile, and dataDir", () => {
  const out = formatMcpStatus({
    dataDir: "C:\\secret\\dir",
    desktopProfile: {
      appVersion: "1.16.0",
      chromiumMajor: "146",
      installDir: "C:\\Gemini",
      userAgent: "UA",
      secChUa: "sec",
      secChUaFullVersion: "146.0",
    },
    cookies: {
      totalCookies: 42,
      cookieNames: ["SID", "HSID", "__Secure-1PSID"],
      hasPsid: true,
      hasPsidTs: true,
      hasSapisid: true,
      hasStore: true,
      missingRecommended: [],
    },
    authenticated: true,
    accountIndex: 0,
    buildLabel: "boq_test",
    locale: "vi",
    schema: {
      buildLabel: "boq_test",
      syncedAt: "2026-11-28T11:25:11.373Z",
      source: "bundle-sync",
      rpcids: { GetUserStatus: "otAQ7b", ListConversations: "MaZiqc" },
      processSessionPath: "/v1/processSession",
      waaApiKey: "AIzaSecret",
    },
  });

  assert.equal("dataDir" in out, false);
  assert.equal("desktopProfile" in out, false);
  assert.deepEqual(out.cookies, { total: 42, ready: true });
  assert.deepEqual(out.schema, {
    source: "bundle-sync",
    syncedAt: "2026-11-28T11:25:11.373Z",
    rpcCount: 2,
  });
});

test("formatMcpModes and formatMcpCapabilities strip raw capability arrays and map tools/thinking aliases", () => {
  const modesOut = formatMcpModes([
    {
      id: "8c46e95b1a07cecc",
      name: "Tự động",
      subtitle: "Tự động",
      description: "Tự động",
      aliases: ["auto", "default", "tu-dong"],
      modeCategory: 6,
      unlocked: true,
      thinkingLevels: [],
      capabilities: [2, 140, 3],
    },
    {
      id: "56fdd199312815e2",
      name: "4 Hydrogen",
      subtitle: "4 Hydrogen",
      description: "Trợ giúp hằng ngày",
      aliases: ["fast", "flash"],
      modeCategory: 1,
      unlocked: true,
      thinkingLevels: [
        { id: 1, code: "THINKING_LEVEL_STANDARD", title: "Thấp", description: "Nhanh" },
        { id: 4, code: "THINKING_LEVEL_MEDIUM", title: "Trung bình" },
      ],
      capabilities: [2, 140, 3],
    },
  ]);

  const modes = modesOut.modes as Record<string, unknown>[];
  assert.equal("capabilities" in modes[0], false);
  assert.equal("modeCategory" in modes[0], false);
  assert.equal("description" in modes[0], false);
  assert.equal("thinkingLevels" in modes[0], false);
  assert.deepEqual(modes[1].thinkingLevels, [
    { id: 1, alias: "low", title: "Thấp", description: "Nhanh" },
    { id: 4, alias: "medium", title: "Trung bình" },
  ]);

  const capsOut = formatMcpCapabilities({
    accountIndex: 0,
    authenticated: true,
    buildLabel: "boq_test",
    locale: "vi",
    policyName: "neon_pro_policy",
    policyParsed: true,
    modes: [],
    accountCapabilities: [2, 51, 140, 3],
    modeFeatureQuota: [null, null, 0],
    gxuBudgets: [
      { featureId: 14, allowed: true, remaining: 1, used: 0 },
      { featureId: 13, allowed: true, remaining: 1, used: 0 },
      { featureId: 45, allowed: true, remaining: 0, used: 0 },
    ],
    tools: [
      {
        featureModeId: 14,
        featureName: "FEATURE_MODE_IMAGE_GENERATION",
        kind: 248,
        title: "Tỷ lệ khung hình",
        options: [{ id: 61, title: "1:1", enabledByDefault: true }],
      },
      {
        featureModeId: 14,
        featureName: "FEATURE_MODE_IMAGE_GENERATION",
        kind: 247,
        title: "Định dạng",
        options: [{ id: 65, title: "Hình ảnh" }],
      },
    ],
    enums: {
      featureModes: { FEATURE_MODE_IMAGE_GENERATION: 14 },
      thinkingLevels: { THINKING_LEVEL_STANDARD: 1 },
      modeCategories: { MODE_CATEGORY_FAST: 1 },
    },
  });

  assert.equal("accountCapabilities" in capsOut, false);
  assert.equal("enums" in capsOut, false);
  assert.equal("modeFeatureQuota" in capsOut, false);
  assert.deepEqual(capsOut.tools, [
    {
      tool: "image",
      allowed: true,
      remaining: 1,
      parameters: [
        { title: "Tỷ lệ khung hình", options: ["1:1 (default)"] },
        { title: "Định dạng", options: ["Hình ảnh"] },
      ],
    },
    {
      tool: "canvas",
      allowed: true,
    },
    {
      tool: "search",
      allowed: true,
      remaining: 1,
    },
  ]);
});

test("formatMcpAskResponse, formatMcpSessionHistory, formatMcpSessionsList, formatMcpSearchSessions, formatMcpSyncSchema", () => {
  const askOut = formatMcpAskResponse({
    conversationId: "c_123",
    responseId: "r_456",
    choiceId: "rc_789",
    mode: { id: "56fdd199312815e2", name: "4 Hydrogen" },
    thinkingLevel: 4,
    tool: { name: "search", featureModeId: 13 },
    alias: "my-chat",
    turnCount: 1,
    answer: "Hello",
    artifacts: [],
    images: [
      {
        url: "https://lh3.googleusercontent.com/gg-dl/img1",
        token: "$secret_tok",
        placeholder: "http://googleusercontent.com/image_generation_content/0_1",
        localPath: "C:\\tmp\\img1.png",
        width: 2048,
        height: 2048,
        upscaled2x: true,
        watermarkRemoved: true,
      },
    ],
    isNewSession: true,
  });
  assert.deepEqual(askOut, {
    conversationId: "c_123",
    alias: "my-chat",
    mode: "4 Hydrogen",
    thinkingLevel: "medium",
    tool: "search",
    turnCount: 1,
    answer: "Hello",
    images: [
      {
        url: "https://lh3.googleusercontent.com/gg-dl/img1",
        localPath: "C:\\tmp\\img1.png",
        width: 2048,
        height: 2048,
        upscaled2x: true,
        watermarkRemoved: true,
      },
    ],
  });

  const histOut = formatMcpSessionHistory({
    conversationId: "c_123",
    alias: "my-chat",
    nextCursor: null,
    turns: [
      {
        conversationId: "c_123",
        responseId: "r_1",
        choiceId: "rc_1",
        modeId: "56fdd199312815e2",
        prompt: "Hi",
        responseText: "Hey",
      },
    ],
  });
  assert.deepEqual(histOut, {
    conversationId: "c_123",
    alias: "my-chat",
    turns: [{ prompt: "Hi", answer: "Hey", mode: "4 Hydrogen" }],
  });

  const listOut = formatMcpSessionsList({
    nextCursor: null,
    sessions: [
      {
        conversationId: "c_123",
        title: "Test",
        alias: "my-chat",
        lastModeId: "e6fa609c3fa255c0",
        turnCount: 2,
        source: "both",
      },
    ],
  });
  assert.deepEqual(listOut, {
    sessions: [
      {
        conversationId: "c_123",
        title: "Test",
        alias: "my-chat",
        lastMode: "Neon",
        turnCount: 2,
      },
    ],
  });

  const searchOut = formatMcpSearchSessions([
    { conversationId: "c_999", title: "Found", snippet: "hello world" },
    {
      conversationId: "c_long",
      title: "Long Snippet",
      snippet: "x".repeat(450),
    },
  ]);
  const searchSessions = searchOut.sessions as Record<string, unknown>[];
  assert.deepEqual(searchSessions[0], {
    conversationId: "c_999",
    title: "Found",
    snippet: "hello world",
  });
  assert.equal(typeof searchSessions[1].snippet, "string");
  assert.equal((searchSessions[1].snippet as string).length, 300);
  assert.ok((searchSessions[1].snippet as string).endsWith("..."));

  const syncOut = formatMcpSyncSchema({
    buildLabel: "boq_test",
    source: "bundle-sync",
    syncedAt: "2026-11-28T00:00:00.000Z",
    rpcids: { A: "1", B: "2" },
    processSessionPath: "/v1/processSession",
    waaApiKey: "AIzaSecret",
  });
  assert.deepEqual(syncOut, {
    synced: true,
    buildLabel: "boq_test",
    source: "bundle-sync",
    syncedAt: "2026-11-28T00:00:00.000Z",
    rpcCount: 2,
  });
});

test("parseSearchConversationsResponse and buildUpdateConversationTitlePayload match live Gemini protocol", () => {
  const payload = buildUpdateConversationTitlePayload("c_abc", "New Title");
  assert.deepEqual(payload, [null, [["title"]], ["c_abc", "New Title"]]);

  const rawSearchData = [
    [
      [
        ["c_68deb4ec11157ea7", "Friendly Greeting"],
        null,
        [[1, "hello", [1700000000, 0], [[0, 5]], "r_123"]],
      ],
      [
        ["c_1d019c6821bb6ff5", "Quick Check", null, null, null, [1700000100, 0]],
        [[0, 5]],
        [[0, null, [1700000100, 0]]],
      ],
    ],
    "cursor_next",
  ];

  const parsed = parseSearchConversationsResponse(rawSearchData);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].conversationId, "c_68deb4ec11157ea7");
  assert.equal(parsed[0].title, "Friendly Greeting");
  assert.equal(parsed[0].snippet, "hello");
  assert.equal(parsed[0].updatedAt, new Date(1700000000 * 1000).toISOString());
  assert.equal(parsed[1].conversationId, "c_1d019c6821bb6ff5");
  assert.equal(parsed[1].title, "Quick Check");
  assert.equal(parsed[1].snippet, undefined);
});

test("formatMcpAskResponse and formatMcpSessionHistory format media[] and pending status cleanly", () => {
  const pendingOut = formatMcpAskResponse({
    conversationId: "c_vid1",
    responseId: "r_vid1",
    mode: { id: "8c46e95b1a07cecc", name: "Tự động" },
    tool: { name: "video", featureModeId: 11 },
    turnCount: 1,
    status: "pending",
    pendingTask: {
      type: "video_generation",
      statusText: "I'm generating your video.",
      statusCode: 1,
    },
    answer: "I'm generating your video.",
    artifacts: [],
    isNewSession: true,
  });
  assert.equal(pendingOut.status, "pending");
  assert.deepEqual(pendingOut.pendingTask, {
    type: "video_generation",
    statusText: "I'm generating your video.",
    statusCode: 1,
  });

  const musicOut = formatMcpAskResponse({
    conversationId: "c_mus1",
    responseId: "r_mus1",
    mode: { id: "8c46e95b1a07cecc", name: "Tự động" },
    tool: { name: "music", featureModeId: 21 },
    turnCount: 1,
    status: "completed",
    answer: "Here is your track!",
    artifacts: [],
    media: [
      {
        kind: "audio",
        url: "https://lh3.googleusercontent.com/gg/audio=m140",
        downloadUrl: "https://contribution.usercontent.google.com/download?c=1",
        filename: "track.mp3",
        mimeType: "audio/mpeg",
        durationSec: 75.4,
        byteSize: 1779446,
        localPath: "C:\\Music\\gemini\\track.mp3",
        token: "$SecretToken",
        placeholder: "http://googleusercontent.com/generated_music_content/0",
        title: "Raindrops",
        genre: "Lo-fi",
        moods: ["Calm"],
      },
    ],
    isNewSession: true,
  });
  assert.equal("status" in musicOut, false);
  const formattedMedia = musicOut.media as Record<string, unknown>[];
  assert.equal(formattedMedia.length, 1);
  assert.equal(formattedMedia[0].url, "https://contribution.usercontent.google.com/download?c=1");
  assert.equal("token" in formattedMedia[0], false);
  assert.equal("placeholder" in formattedMedia[0], false);
  assert.equal(formattedMedia[0].title, "Raindrops");

  const histOut = formatMcpSessionHistory({
    conversationId: "c_vid1",
    nextCursor: null,
    turns: [
      {
        conversationId: "c_vid1",
        responseId: "r_vid1",
        prompt: "Rain pond",
        responseText: "Your video is ready!",
        media: [
          {
            kind: "video",
            url: "https://lh3.googleusercontent.com/gg/vid",
            downloadUrl: "https://contribution.usercontent.google.com/download?c=2",
            filename: "video.mp4",
            mimeType: "video/mp4",
            width: 1280,
            height: 720,
            durationSec: 10.027,
            byteSize: 6144063,
          },
        ],
      },
    ],
  });
  const histTurns = histOut.turns as Record<string, unknown>[];
  assert.equal((histTurns[0].media as Record<string, unknown>[])[0].width, 1280);

  const canvasHistOut = formatMcpSessionHistory({
    conversationId: "c_canv1",
    nextCursor: null,
    turns: [
      {
        conversationId: "c_canv1",
        responseId: "r_canv1",
        prompt: "Make webpage",
        responseText: "Created.",
        artifacts: [
          {
            id: "c_canv1_index.html",
            title: "My Page",
            filename: "index.html",
            content: "<!DOCTYPE html><html></html>",
          },
        ],
      },
    ],
  });
  const canvasTurns = canvasHistOut.turns as Record<string, unknown>[];
  assert.deepEqual(canvasTurns[0].artifacts, [
    {
      id: "c_canv1_index.html",
      title: "My Page",
      filename: "index.html",
      content: "<!DOCTYPE html><html></html>",
    },
  ]);
});

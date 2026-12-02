# Gemini Assistant — Architecture & Protocol Maintenance Guide

This guide documents how `gemini-assistant` communicates with Gemini Web without a browser, which protocol invariants must be preserved, and how to diagnose and update the codebase whenever Google updates Gemini Web (`gemini.google.com`) or the Windows Gemini Desktop app.

---

## 1. Current Architecture & Entrypoints

```text
Unified Entrypoint: src/index.ts -> dist/index.js (bin: `gemini-assistant`)
  ├── Library exports (`import ... from "gemini-assistant"`)
  ├── CLI (`src/cli/index.ts`)
  └── MCP stdio subcommand (`gemini-assistant mcp` -> `src/mcp/server.ts`, `src/mcp/format.ts`)
  │
  ▼
GeminiAssistantClient (`src/core/client.ts`)
  ├── Auth & Session Security (`src/core/auth/`):
  │     ├── cookie-store.ts  — AES-256-GCM encrypted cookies; master key DPAPI-wrapped on Windows
  │     ├── cdp-browser.ts   — Clean 2-phase Edge/Chrome login -> headless CDP cookie extraction
  │     ├── sapisid.ts       — SAPISIDHASH / SAPISID1PHASH / SAPISID3PHASH header builder
  │     └── rotate.ts        — `accounts.google.com/RotateCookies` under advisory file lock
  ├── Transport (`src/core/transport/`):
  │     ├── http-client.ts   — `Impit` (`browser: "chrome"`) with native `fetch` fallback + desktop UA
  │     └── lock.ts          — Cross-process advisory locks (`rotate-cookies.lock`, `browser-refresh.lock`, `cookies-file.lock`, `sessions-store.lock`)
  ├── Desktop Alignment (`src/core/config/paths.ts`):
  │     └── Reads latest `%LOCALAPPDATA%\Google\Gemini\app-*\resources\app.asar` (`package.json`)
  ├── Media & Watermark Cleanup (`src/core/media/`):
  │     ├── image-download.ts — `=s0` & `?alr=yes` manual-redirect CDN downloader
  │     ├── media-download.ts — Audio/video downloader (prefers `contribution.usercontent.google.com/download`)
  │     └── watermark.ts     — Pure-TS `pngjs` self-calibrating reverse alpha-blending (auto-invoked on download)
  └── Protocol Layer (`src/core/protocol/`):
        ├── wiz-bootstrap.ts — `GET /app` -> `window.WIZ_global_data` + JS bundle URLs (with value-pattern & bundle key discovery)
        ├── schema-sync.ts   — Auto-syncs RPC IDs, WIZ keys, proto enums, and field maps keyed by `cfb2h` (+ optional `schema-overrides.json`)
        ├── batchexecute.ts  — `GetUserStatus`, `ListConversations`, `ListConversationTurns`,
        │                      `SearchConversations`, `UpdateConversation`, `DeleteConversation`,
        │                      `CheckGxuBudget`, `CheckModeFeatureQuota`, `DownloadGeneratedImage` (`c8o8Fe`)
        ├── media-parse.ts   — Parses `cand[12]` images (`"8"`/`[7][0]`), music (`"87"`), video (`"60"`), and pending tasks
        ├── upload.ts        — Scotty resumable attachment upload (`push.clients6.google.com/upload/`)
        ├── stream-generate.ts — Active Pure-HTTP chat/tool/thinking/image/music/video turn execution
        └── process-session.ts — WebChannel + Protobuf codec (requires BotGuard `f4`; reference/fallback)
```

### Build & Test Layout
- **Single unified entrypoint**: `package.json` defines `"main": "dist/index.js"` and `"bin": { "gemini-assistant": "dist/index.js" }` (both CLI and `gemini-assistant mcp` run through this single file).
- **Build pipeline (`scripts/build.mjs`)**: compiles TypeScript (`tsc`) and minifies `dist/` with `esbuild`.
- **External tests (`tests/*.test.ts`)**: import from the single built entrypoint (`../dist/index.js`), are type-checked with `tsconfig.test.json` (`noEmit: true`), and run via `npm test` (`node --test tests/*.test.ts`). Do not place test files under `src/`.
- **Local global packaging (`scripts/local-pkg.mjs`)**: `npm run local:pack`, `npm run local:publish`, `npm run local:uninstall`.
- **Dev-only protocol debugging (`scripts/dev-probe/`)**: `doctor.mjs` (`npm run dev:doctor`) and `cdp-recorder.mjs` (`npm run dev:cdp`) stay outside `src/` and `dist/` (excluded by `"files": ["dist"]` in `package.json`) so diagnostic/capture tooling and raw payloads are never shipped in the production CLI/MCP binary. All reports, snippets, captures, and cloned profiles are written under `tmp/dev-probe/` (gitignored) with secrets redacted.

### Local Persistent Data (`%LOCALAPPDATA%\gemini-assistant\` on Windows, `$XDG_DATA_HOME/gemini-assistant` or `~/.local/share/gemini-assistant` elsewhere)
Override location with `GEMINI_ASSISTANT_HOME`.

| File / Folder | Purpose |
|---|---|
| `master.key` | 32-byte AES key protected via Windows DPAPI `CurrentUser` (`raw` fallback with `0600` on non-Windows). |
| `cookies.enc.json` | AES-256-GCM encrypted cookie jar (`__Secure-1PSID`, `__Secure-1PSIDTS`, `SAPISID`, etc.). |
| `schema-cache.json` | Cached `GeminiSchema` (`buildLabel`, `rpcids`, `wizKeys`, `enums`, `protocol` field maps, `waaApiKey`). |
| `schema-overrides.json` | Optional manual JSON overrides for `rpcids`, `wizKeys`, `enums`, `protocol` (or `GEMINI_SCHEMA_OVERRIDES`). |
| `sessions.json` (`sessions.u<index>.json`) | Per-account local alias -> `conversationId` (`c_...`), `lastResponseId`, `lastChoiceId`, `lastModeId`, `turnCount`. |
| `browser-profile/` | Isolated Chromium user-data-dir for two-phase `auth login`. |
| `locks/` | Advisory lock files for concurrent agent invocations. |

---

## 2. Critical Protocol & Implementation Invariants

### A. Bootstrap & Auth Detection (`src/core/protocol/wiz-bootstrap.ts`)
- Authenticated `https://gemini.google.com/app` HTML **still contains** `accounts.google.com/ServiceLogin` links inside the account-switcher menu.
- **Invariant**: Always parse `window.WIZ_global_data` and check `at` (`SNlM0e`) **first**. Only treat `ServiceLogin` / `v3/signin` as unauthenticated when `WIZ_global_data` or `at` is missing.
- **Dynamic WIZ key resolution**: Keys are resolved via `SchemaRegistry.getWizKeys()` (`BASELINE_WIZ_KEYS` + synced `wizKeys` + `schema-overrides.json`), with value-pattern fallbacks for `buildLabel` (`^boq_gemini-web-uiserver_`), `apiKey` (`^AIza...`), `uploadUrl`, and `paBaseUrl`. If `buildLabel` is unrecognizable or `at` is missing on an unseen `buildLabel`, `fetchWizBootstrap` probes the live JS bundle via `extractWizKeysFromBundle()`; on an already-synced `buildLabel`, expired sessions skip downloading the bundle and fail fast with `AuthRequiredError`.
- Important `WIZ_global_data` keys extracted (baseline names):
  - `SNlM0e` -> `at` (CSRF / `batchexecute` & `StreamGenerate` token)
  - `cfb2h` -> `buildLabel` (`bl`, e.g. `boq_gemini-web-uiserver_...`) — also the cache key for `SchemaRegistry`
  - `FdrFJe` -> `f.sid`
  - `d2zJAe` -> `X-Goog-Api-Key`, `PI9WOb` -> `X-Server-Token`, `GK6dn` -> `paBaseUrl`
  - `h1eoVe` -> Scotty `uploadUrl`, `qKIAYe` -> `Push-ID`, `Ylro7b` -> `X-Client-Pctx`
  - `TuX5cc` -> `locale`, `S06Grb` -> `gaiaId`

### B. Clean Two-Phase Browser Login (`src/core/auth/cdp-browser.ts`)
- **Invariant**: Never pass `--remote-debugging-port` or automation flags while the user is signing in to Google, or Google blocks sign-in with *"This browser or app may not be secure"*.
- Phase 1 launches clean Chrome/Edge on `browser-profile/` -> user signs in and closes the window -> Phase 2 starts headless `--remote-debugging-port=0` on the same profile to extract `HttpOnly` cookies via CDP `Network.getAllCookies`.

### C. HTTP Transport & Cookie Persistence (`src/core/transport/http-client.ts`, `src/core/auth/cookie-store.ts`)
- `BrowserHttpClient` uses `Impit` (`browser: "chrome"`) for Chrome TLS/HTTP2 impersonation, with native `fetch` fallback, and persists every `Set-Cookie` header back to `CookieStore` via `applySetCookies` (serialized under `cookies-file.lock`, reloading when `cookies.enc.json` `mtimeMs` changes so concurrent processes never overwrite newer cookies).
- **Gotcha to watch**: If `impit` is upgraded or its cookie handling changes on Node/Windows, verify `status --rotate --json` (`RotateCookies` HTTP 200) and `GET /app` response size/presence of `SNlM0e`. If `Cookie` headers are ever dropped by `impit`, switching directly to native `fetch` immediately restores authenticated requests.

### D. `GetUserStatus` (`otAQ7b`) & Mode / Policy Layout (`src/core/protocol/batchexecute.ts`)
- `data[15]` (`userStatus.modesList`, 1-based field `16`): base mode list (`item[0]=id`, `item[1]=name`, `item[2]=subtitle`, `item[3]=capabilities`, `item[11|12]=description`, `item[17]=modeCategory`).
- `data[17]` (`userStatus.accountCapabilities`, field `18`): numeric capability IDs for toolbox rules (`CAPABILITY_TOOL_RULES` in `src/mcp/format.ts`).
- `data[19]` (`userStatus.tools`, field `20`): tool groups & default options.
- `data[24][1]` (`userStatus.policyRoot`, field `25`): authoritative active-mode policy entries (`entry[0]` = `hdr`, `entry[1]` = `thinkingLevels`, `entry[2]` = default thinking level):
  - `hdr[0]`=`id`, `hdr[1]`=`modeCategory`, `hdr[3]`=`modeVariantId` (overrides base `id` when present), `hdr[4]`=`shortTitle`, `hdr[12]`=`fullTitle`, `hdr[13]`=`capabilities`, `hdr[14]`=`lockTuple` (`[1, reason]` = locked).
  - **Quirk 1**: Higher-tier modes (e.g. `Carbon` / `MODE_CATEGORY_ULTRA`) may be omitted from `data[24][1]` rather than having a `lockTuple`. When `policyParsed` is `true`, modes omitted from `data[24][1]` are marked `unlocked: false, lockReason: "not_in_account_policy"`.
  - **Quirk 2**: Server sometimes reports `Auto` (`Tự động`) with `modeCategory = 6` (`MODE_CATEGORY_FLASH_LITE`), so `MODE_CATEGORY_FLASH_LITE` maps to `"flash-lite"`, never `"fast"` (avoiding stealing `"fast"` from `4 Hydrogen`).
  - **Quirk 3**: Mode alias inference (`inferAliases`) matches `modeCategoryName` and whole words in `name` only — never `description`.

### E. Generation (`StreamGenerate` vs `v1/processSession`)
- `v1/processSession` requires a per-turn BotGuard/WAA token (`f4` via `waa-pa.clients6.google.com/$rpc/google.internal.waa.v1.Waa/Create`).
- `BardFrontendService.StreamGenerate` (`src/core/protocol/stream-generate.ts`) works **100% Pure HTTP** without BotGuard:
  - Mode selection uses header `x-goog-ext-525001261-bin` (Base64 protobuf whose field numbers are auto-synced from the live bundle into `schema.protocol.ext525001261`).
  - `innerReq` carries `[prompt, 0, null, attachmentItems, null, null, 0]`, `[locale]`, `[conversationId, responseId, choiceId]`, plus sparse proto-indexed fields (`featureMode` scalar at field `50` / index `49`, `requestedModeCategory` at field `80`, `thinkingLevel` at field `81`) from `schema.protocol.streamGenerateReq` (note: field `56` / index `55` is `gBe` `IOb.VJa` selected tool sub-options, not `featureMode`).
  - Continuing **any** conversation (`ask({ session })`) calls `ListConversationTurns` (`hNvQHb`, `limit: 1`) first to sync the latest `responseId` and `choiceId` from the server so turns added via Web/Mobile/Desktop never cause silent branching (falling back to `sessions.json` cursors only if the fetch fails and local cursors already exist).

### F. Caching, Proactive Cookie Rotation & Auto-Recovery (`src/core/client.ts`)
- `wizCache` and `modesCache` use a 15-minute TTL (`CACHE_TTL_MS`) and are invalidated on `login`, `importCookies`, `logout`, `syncSchema`, and `rotateCookies` (which clears `wizCache`).
- **Proactive rotation (`shouldProactivelyRotate`)**: `ensureBootstrap` proactively calls `rotateGoogleCookies(..., { ifDueOnly: true })` whenever `__Secure-1PSIDRTS` (Google's 600s rotation token) is within 60s of expiry or >9 minutes have passed since the last cookie store update.
- **Two-tier `withAutoRecovery` on `AuthRequiredError`**:
  1. Tier 1: calls `rotateGoogleCookies` + `ensureBootstrap(true)`.
  2. Tier 2: if Tier 1 still throws `AuthRequiredError` (e.g., `__Secure-1PSIDTS` went stale), silently launches headless Chromium on `browser-profile/` (`refreshCookiesWithBrowserProfile` under `browser-refresh.lock`) so `accounts.google.com` refreshes cookies via long-lived `LSID`/`__Host-1PLSID` without user interaction (set `GEMINI_NO_BROWSER_REFRESH=1` to disable).
- When `idempotent` is `true` (the default), `withAutoRecovery` also catches `ProtocolDriftError`, forces `SchemaRegistry.syncForBootstrap(..., { force: true })`, and retries once.
- Non-idempotent steps in `ask()` (`uploadLocalFile` and `runStreamGenerateTurn`) pass `{ idempotent: false }`, so they recover from `AuthRequiredError` but never auto-retry `ProtocolDriftError` (preventing duplicate prompt submissions).

### G. Image Generation, `c8o8Fe` 2x Upscale, `gg-dl` Download & Watermark Removal (`src/core/protocol/stream-generate.ts`, `batchexecute.ts`, `src/core/media/`)
- **Image payload shapes (`cand[12]`)**: Intermediate `StreamGenerate` frames emit `cand[12][7][0]` (array), while final frames switch to dict/object `cand[12][0]["8"]`. In `metaTuple` (`inner[3]`), the `c8o8Fe` download token (`"$..."`) sits at index `5` (`metaTuple[5]`), not index `4` (`null`).
- **`c8o8Fe` (`DownloadGeneratedImage`) 2x upscale**: Requires passing the exact placeholder URL from the response (`http://googleusercontent.com/image_generation_content/...`), `token`, `conversationId`, `responseId`, and `choiceId`; hardcoding `/0` triggers `BardErrorInfo` `1003`.
- **In-band `BardErrorInfo`**: In `wrb.fr` error frames (`entry[5]` or `root[5]`), `errArr[0]` is the gRPC code (e.g. `3`), while the actual Bard error code (`1003`, `1037`, `9`, `13`, `1052`) is nested at `errArr[2][0][1][0]`.
- **`gg-dl` download (`src/core/media/image-download.ts`)**: `impit` with `redirect: "follow"` fails with HTTP 403 across `lh3.googleusercontent.com/gg-dl` -> `work.fife.usercontent.google.com/rd-gg-dl` -> `lh3.googleusercontent.com/rd-gg-dl`; `downloadGeminiImage` uses `redirect: "manual"`, forces `=s0` for native full resolution (avoiding 512px thumbnails), appends `?alr=yes`, and handles `text/plain` redirect URLs.
- **Watermark removal (`src/core/media/watermark.ts`)**: Pure-TS `pngjs` self-calibrating reverse alpha-blending automatically runs on downloaded PNGs (`48px` at margins `[96, 32]` for 1x, `96px` at margins `[192, 64]` for `c8o8Fe` 2x, or auto-checks both when `upscaled2x` is unknown, with ghost-reversion self-check).

### H. Music & Video Generation, Async Polling & Media Downloads (`src/core/protocol/media-parse.ts`, `src/core/media/media-download.ts`)
- **Music (`cand[12][0]["87"]`)**: Returns both an `.mp3` audio tuple and a `.mp4` visualizer tuple inside `media[]` (never in `images[]`). `media-parse.ts` keeps audio/video CDN URLs (`=m140`, `=mm,...`) out of `extractImagesFromCand12`. By default `client.ask()` downloads only the `.mp3` unless `includeVisualizerVideo: true`.
- **Video (`cand[12][0]["60"]` & `root[2]`)**: `StreamGenerate` returns immediately with an async `pendingTask` (`root[2]` / `respBlock[4]`, e.g. `video_generation`, `statusCode: 1`). When `wait !== false`, `client.ask()` polls `ListConversationTurns` (`hNvQHb`) with exponential backoff until `media[]` arrives or `statusCode === 4`.
- **Media downloads (`downloadGeminiMedia`)**: Prefers direct `contribution.usercontent.google.com/download` URLs first, leaves `=m140` intact, appends `?alr=yes` on `/gg-dl/` / `/rd-gg-dl/` / `/gg/` CDN paths, and follows redirects manually while rejecting HTML error pages.

---

## 3. Troubleshooting Symptom Matrix

| Symptom | Likely Cause | Files to Check |
|---|---|---|
| `Missing SNlM0e` / `AuthRequiredError` after valid login | Cookies expired, `RotateCookies` + `browser-profile/` refresh failed, or `Cookie` header stripped by HTTP client | `wiz-bootstrap.ts`, `rotate.ts`, `cdp-browser.ts`, `http-client.ts` |
| `ProtocolDriftError: No wrb.fr frame` or RPC `errorCode` (`1003`/`1037`/`1052`) | Google changed an `rpcid`, quota exceeded (`1037`), invalid placeholder/token (`1003`), or bundle keys outside `SchemaSync` | `schema-sync.ts`, `batchexecute.ts`, `stream-generate.ts` |
| Image saved as 512px thumbnail or download returns HTTP 403 / HTML | Missing `=s0` / `?alr=yes`, `redirect: "manual"` broken, or `c8o8Fe` payload/placeholder shifted | `image-download.ts`, `batchexecute.ts`, `stream-generate.ts` |
| Music/video missing `media[]`, polling hangs, or MP3/MP4 download fails | `cand[12][0]["87"]`/`"60"` or `root[2]`/`respBlock[4]` shape changed, or `contribution.usercontent.google.com` redirect failed | `media-parse.ts`, `media-download.ts`, `client.ts` |
| Watermark not removed or ghost artifact on PNG | Anchor margin/size shifted or `upscaled2x` hint mismatch | `watermark.ts`, `image-download.ts` |
| `modes` / `capabilities` missing modes, wrong lock status, or wrong `thinkingLevels` | `GetUserStatus` field indices or `policyRoot` tuple shifted | `schema-sync.ts`, `batchexecute.ts` |
| `ask` fails with `ProtocolDriftError` / HTTP 400 or missing `thoughts`/`images` | `StreamGenerate` `innerReq` / response indices shifted, or `ext-525001261` field map drifted | `schema-sync.ts`, `stream-generate.ts`, `process-session.ts` |
| `uploadLocalFile` fails (`X-Goog-Upload-URL` missing or 401/403) | Scotty headers (`X-Tenant-Id`, `Push-ID` `qKIAYe`, `X-Client-Pctx` `Ylro7b`) changed | `upload.ts`, `wiz-bootstrap.ts` |
| `rename` or `delete` fails | `MUAZcd` (`UpdateConversation`) or `GzXR5e`/`BU8M4c` payload changed | `batchexecute.ts` |
| Desktop UA outdated | Gemini Windows Desktop updated Electron/Chromium or `package.json` version | `src/core/config/paths.ts` |

---

## 4. How to Re-Investigate & Update When Gemini Web Changes

### Step 1: Run Built-In Diagnostics (No Code Edits Needed First)

```powershell
# Check auth, cookie rotation, desktop app detection, and active buildLabel
node dist/index.js status --rotate --json

# Force download the live JS bundle and re-extract RPC IDs, enums, and proto field maps
node dist/index.js sync-schema --json

# Inspect parsed modes, lock states, thinking levels, tools, and budgets
node dist/index.js capabilities --refresh --json
```

Inspect `%LOCALAPPDATA%\gemini-assistant\schema-cache.json` to compare newly discovered values against `BASELINE_RPCIDS`, `BASELINE_ENUMS`, and `BASELINE_PROTOCOL` in `src/core/protocol/schema-sync.ts`.

---

### Step 2: Fetch Live HTML + JS Bundle Directly (Even Without Browser)
`GET https://gemini.google.com/app` returns `WIZ_global_data` and the `boq-gemini-web-uiserver` script URLs (`m=_b`, `m=vLefie`) even without auth cookies. You can fetch and inspect the latest minified JS bundle directly with Node/PowerShell or inspect it via REA.

#### Proven Unobfuscated Anchors in the Live `BardChatUi` JS Bundle
Because Google's Closure Compiler minifies variable/property names but preserves literal strings and public option keys, search the `m=vLefie` bundle for these stable anchors:

| What You Need | Stable Search Anchor in JS Bundle | What to Verify / Update |
|---|---|---|
| **All RPC IDs** | `"/BardFrontendService.` | Look around each match (`{kc:"<rpcid>",rc:... "/BardFrontendService.<Method>"}`). Update `extractRpcIdsFromBundle` if property keys (`kc`) change. |
| **Header `525001261` fields** | `b.modeVariantId)` and `525001261` | Literal keys `modeId`, `locale`, `isTemporaryChat`, `modeCategory`, `thinkingLevel`, `hub`, `modeVariantId`, `routingVariantId`, `requestSource` sit next to their jspb field setters. Note: scope `locale` strictly to `b.locale` (`field 7`); unrelated classes define `setLocale` at `field 4`. |
| **`StreamGenerateRequest` fields** | `.thinkingLevel` and `.requestedModeCategory` | Verify proto field numbers (`81` -> index `80`, `80` -> index `79`, `50` -> index `49` scalar `featureMode`, `56` -> index `55` `gBe` tool options) in `BASELINE_PROTOCOL.streamGenerateReq`. |
| **Enums (`FeatureMode`, `ThinkingLevel`, `ModeCategory`)** | `"assistant.lamda.FeatureMode"`, `THINKING_LEVEL_UNSPECIFIED`, `MODE_CATEGORY_UNSPECIFIED` | Parse balanced `[...]` from `"assistant.lamda.FeatureMode"` (there are 70+ entries; never fixed-slice). |
| **`GetUserStatus` response layout** | `"GetUserStatus"` (e.g. `.pipe(_.<fn>("GetUserStatus")`) | Inside its handler, verify `modesList` (`field 16`), `accountCapabilities` (`field 18`), `tools` (`field 20`), and `policyRoot` (`field 25` — the variable passed alongside `modesVar`, not earlier `field 22`). `extractProtocolFromBundle` matches Closure helpers generically (`_\.[a-zA-Z0-9_$]+`), so check structural patterns if Google changes the handler expression shape. |
| **`WIZ_global_data` key names** | `.configure(`, `setParam("bl",`, `setParam("f.sid",`, `"X-Server-Token"`, `"X-Tenant-Id":"bard-storage"`, `get languageCode()` | Check `extractWizKeysFromBundle()` in `schema-sync.ts` and `BASELINE_WIZ_KEYS` if any key is missing in `schema-cache.json`. |
| **Scotty upload headers** | `bard-storage` and `X-Goog-Upload-Protocol` | Check `upload.ts` headers and `WIZ_global_data` keys (`h1eoVe`, `qKIAYe`, `Ylro7b`). |
| **Conversation list / turns / rename / delete** | `BardFrontendService.ListConversations`, `ListConversationTurns`, `UpdateConversation`, `BatchDeleteConversations` | Verify array payload & response tuple indices in `batchexecute.ts` (note: minified helper names like `_.mue=function` vary per build, so anchor on the `/BardFrontendService.<Method>` strings first). |

---

### Step 3: Run Dev-Only Protocol Doctor & Capture Tools (`scripts/dev-probe/`)
Before manually grepping large bundles or reading raw HARs, use the dev-only toolkit under `scripts/dev-probe/` (requires `npm run build` first; runs outside `src/`/`dist/` and redacts `Cookie`, `Set-Cookie`, `Authorization`, `X-Server-Token`, `SNlM0e`/`at`, `SAPISIDHASH`, and `gaiaId` before writing to `tmp/dev-probe/`).

#### A. Bundle Coverage & Anchor Snippet Dumper (`doctor.mjs bundle`)
Check whether `extractRpcIdsFromBundle`, `extractWizKeysFromBundle`, `extractEnumsFromBundle`, `extractProtocolFromBundle`, `extractProcessSessionPathFromBundle`, and `extractWaaApiKeyFromBundle` still match, surface silent `BASELINE_*` fallbacks (`MISSED`), list newly added RPCs/enums (`FEATURE_MODE_*`, `MODE_CATEGORY_*`, `THINKING_LEVEL_*`), and dump formatted ~1000-char snippets around stable anchors to `tmp/dev-probe/snippets/`:

```powershell
# Against the live public gemini.google.com JS bundle (no auth required)
npm run dev:doctor -- bundle live

# Or against an exported .har, local .js bundle, or cdp-recorder capture directory
npm run dev:doctor -- bundle gemini.google.com.har --snippets
```

#### B. HAR / Capture Protocol Audit & Diff (`doctor.mjs har`)
Parses `/app`, JS bundles, `batchexecute`, `StreamGenerate`, `processSession`, `upload`, and `gg-dl` entries; runs current `dist/index.js` parsers; decodes browser `x-goog-ext-525001261-bin` and `f.req` (`innerReq`) payloads to diff against `encodeExt525001261` / `buildStreamGenerateInnerReq`; and flags anomalies (`UNKNOWN_CAND_SHAPE`, `EXT525001261_DIFF`, `INNER_REQ_EXTRA_FIELDS`) into `tmp/dev-probe/reports/`:

```powershell
npm run dev:doctor -- har gemini.google.com.har
# Also accepts a cdp-recorder capture folder:
npm run dev:doctor -- har tmp/dev-probe/captures/<timestamp>
```

#### C. Isolated Read-Only Live Smoke Check (`doctor.mjs live`)
Copies auth/schema state and `browser-profile/` into `tmp/dev-probe/live-home/` (`GEMINI_ASSISTANT_HOME` override) and runs a 5-layer read-only check (`cookies -> bootstrap -> bundleSync -> GetUserStatus -> ListConversations(limit:1)`) without generating media or mutating sessions. When Tier 1 `RotateCookies` returns HTTP 200 without restoring `SNlM0e`, `live` automatically exercises Tier 2 headless `browser-profile` refresh inside the isolated directory (pass `--no-recover` to disable Tier 2):

```powershell
npm run dev:doctor -- live --rotate
```

#### D. CDP Browser Recorder & UI Inspector (`cdp-recorder.mjs`)
Safely clones `browser-profile/` (or `--profile <dir>`) to `tmp/dev-probe/browser-profile/` before launching headed Chrome/Edge with `--remote-debugging-port=0` (never use `--remote-debugging-port` to sign in). Use this to inspect new UI buttons/menus and capture sanitized network traffic for new Gemini Web features:

```powershell
# 1. Open headed Chrome/Edge, interact manually, and save sanitized capture (+ optional analysis)
npm run dev:cdp -- open --analyze

# 2. Snapshot visible mode/thinking/tools UI controls and diff against an earlier snapshot
npm run dev:cdp -- inspect-ui --open-tools --screenshot
npm run dev:cdp -- diff-ui <old-ui-tree.json> <new-ui-tree.json>

# 3. Explicitly click a UI target, submit a test prompt, and auto-run doctor analysis
npm run dev:cdp -- probe --click "Canvas" --prompt "Reply only: OK"
```

---

### Step 4: Manual HAR Capture & Inspection with REA
When deeper manual inspection is needed (e.g. comparing raw WebChannel frames or non-standard flows):

1. Open `https://gemini.google.com/app` in Chrome/Edge -> DevTools (`F12`) -> **Network** -> enable **Preserve log** -> clear log.
2. Reproduce the failing action (reload `/app`, switch modes/thinking level, attach a file, send a prompt, list/open/rename/delete a chat).
3. **Export HAR (sanitized)** (never commit `.har` files; `*.har` is in `.gitignore`).
4. Run `npm run dev:doctor -- har <path.har>` first; if needed, inspect further with REA (`rea inspect-web-network-capture <path> har --max-input-bytes 250000000 --max-reply-bytes 500000000 --detail summary --evidence_output <out.json> --json`).

---

### Step 5: Inspect Updated Windows Gemini Desktop App (with REA)
When `%LOCALAPPDATA%\Google\Gemini\app-<version>` updates:

```powershell
$appDir = Get-ChildItem "$env:LOCALAPPDATA\Google\Gemini" -Directory -Filter "app-*" | Sort-Object Name | Select-Object -Last 1
rea extract-artifact (Join-Path $appDir.FullName "resources\app.asar") --output-root "$env:TEMP\gemini-asar" --integrity-policy record-and-continue --json
```

Check:
- `package.json` -> `version` and `devDependencies.electron` (update `DEFAULT_CHROME_MAJOR` / `DEFAULT_CHROME_FULL` in `src/core/config/paths.ts` if Chromium major bumped).
- `src/main.js` -> `GeminiWindowsApp` User-Agent template (`function Ac(`) and `window.WIZ_global_data` key usage.

---

## 5. Post-Fix Verification Checklist

```powershell
# 1. Build + compile & run all external tests in tests/
npm test

# 2. Verify live protocol & capabilities
node dist/index.js status --rotate --json
node dist/index.js sync-schema --json
node dist/index.js capabilities --refresh --json

# 3. Verify E2E chat, mode switching, session continuation, and cleanup
node dist/index.js ask "Reply only: OK" --mode fast --alias maint-test --json
node dist/index.js ask "2+2=?" --session maint-test --mode thinking --thoughts --json
node dist/index.js sessions show maint-test --json
node dist/index.js sessions rename maint-test "Maint Test" --json
node dist/index.js sessions delete maint-test --json
```

Also verify the MCP stdio server handshake (`gemini-assistant mcp` / `node dist/index.js mcp`) exposes all expected tools cleanly before finishing.

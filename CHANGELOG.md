# Changelog

All notable changes to **gemini-assistant** are documented in this file.

## 0.2.12 - 2026-12-03

### Features
- Add Gemini Notebooks (`notebooks list`, `--notebook`), Gems (`gems list`, `--gem`), Scheduled Tasks (`tasks list|show|create|pause|resume|delete`), and Saved Memories (`memories list|delete`) support across the core client, CLI, and `gemini_chat` MCP tool.
- Expand supported `--tool` / `gemini_chat` feature modes to include `slides`, `dashboard`, `web_page`, `mind_map`, `timeline`, `quiz`, `flash_cards`, `infographic`, and `storybook`, with dynamic `clientCapabilities` detection.
- Add dev-only protocol diagnostics (`npm run dev:doctor`, `npm run dev:cdp`) in `scripts/dev-probe/` for bundle coverage checking, HAR analysis, UI tree diffing, CDP browser probing, `WIZ_global_data` secret redaction, and isolated Tier 1/Tier 2 `live` recovery.

### Fixes
- Use the scalar `featureMode` field (field 50) instead of `featureModes` tool sub-options (field 56) in `StreamGenerateRequest`, and update `SchemaSync`, `bundle-analyzer`, and `har-analyzer` accordingly.

### Documentation
- Streamline `README.md` quick start, CLI examples, and MCP server tool guidance (`src/mcp/server.ts`).
- Document `scripts/dev-probe/` diagnostics and `src/`/`dist/` isolation rules in `AGENTS.md` and `docs/MAINTENANCE.md`.

## 0.2.9 - 2026-11-30

Initial public release of **gemini-assistant**.

### Features
- Provide a unified single entrypoint (`dist/index.js`) for the TypeScript library, CLI (`gemini-assistant`), interactive REPL (`chat`), and 7-tool stdio MCP server (`gemini-assistant mcp`: `gemini_status`, `gemini_list_modes`, `gemini_capabilities`, `gemini_sessions`, `gemini_chat`, `gemini_rename_session`, `gemini_delete_session`).
- Implement browser-free Gemini Web transport with `impit` (Chrome TLS impersonation), desktop client alignment, `AES-256-GCM` + Windows DPAPI encrypted cookie storage, multi-account isolation (`--account` / `GEMINI_ACCOUNT_INDEX`), cross-process file locking, proactive `RotateCookies` refresh, and silent headless `browser-profile/` fallback recovery.
- Add full authentication lifecycle commands: `auth login` (Chrome/Edge CDP), `auth import` (JSON, Netscape `cookies.txt`, Cookie header, stdin), `auth rotate`, and `auth logout` (`--keep-profile`, `--sessions`, `--all`).
- Add `SchemaSync` self-healing protocol discovery with dynamic `WIZ_global_data` key extraction, live JS bundle parsing keyed by `cfb2h`, and optional `schema-overrides.json` overrides.
- Support reasoning modes (`auto`, `fast`, `thinking`, `pro`, raw mode IDs), thinking levels (`low`/`standard`, `medium`, `high`/`extended`, `deep_think`), tool mode defaults, `AbortSignal`, progress events, local file uploads (`--file`), and Canvas artifact (`cand[30]`) extraction and formatting.
- Add image, music, and video generation with automatic 2× image upscaling (`c8o8Fe`), pure-TypeScript reverse alpha-blending PNG sparkle watermark removal (`watermark`), Lyria audio download (with optional visualizer MP4), and async Veo video polling.
- Add session management (`sessions list|show|search|rename|delete`) with per-account local alias mapping.
- Add GitHub Actions CI (`ci.yml`) and npm publish (`publish.yml`) workflows, version bump scripts, and local packaging helpers (`scripts/local-pkg.mjs`).

### Fixes
- Prefer native `fetch` for streaming responses to avoid HTTP/2 streaming stalls, validate image dimensions during download and watermark removal, handle RPC `1176` cleanly without spurious schema drift retries, and harden Netscape cookie domain filtering, multi-account session isolation, and Windows file-lock handling in `scripts/local-pkg.mjs`.

### Documentation
- Add `README.md`, `AGENTS.md`, and `docs/MAINTENANCE.md` architecture and protocol maintenance guide.

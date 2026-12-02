# Repository Guidelines for AI Agents

## Architecture Invariants

- **Single unified entrypoint:** Keep `src/index.ts` -> `dist/index.js` as the sole entrypoint for library exports, the CLI (`gemini-assistant`), and the MCP stdio server (`gemini-assistant mcp`). Do not split CLI and MCP into separate binaries.
- **Version source of truth:** Never hardcode version strings in `src/cli/index.ts` or `src/mcp/server.ts`; always use `getPackageVersion()` from `src/core/config/paths.ts`.
- **External tests only:** Put all tests in `tests/*.test.ts` (never under `src/`), import from `../dist/index.js`, and keep tests self-contained without hard dependencies on external sibling repositories.

## MCP Design Rules

- **Minimal 7-tool surface:** Expose only `gemini_status`, `gemini_list_modes`, `gemini_capabilities`, `gemini_sessions`, `gemini_chat`, `gemini_rename_session`, and `gemini_delete_session`.
- **Unified `gemini_chat`:** Keep all chat/generation modes (`image`, `music`, `video`, `search`, `canvas`, `deep_research`, `guided_learning`), auto-download, async video polling, and PNG watermark removal inside `gemini_chat` rather than adding separate `gemini_generate_*` or `gemini_remove_watermark` MCP tools.
- **Read-only `gemini_sessions`:** Keep session listing, searching, and turn inspection unified in `gemini_sessions` (`readOnlyHint: true`) while keeping mutating/destructive operations separate.
- **Automatic schema sync:** Keep schema recovery automatic inside `GeminiAssistantClient`; do not expose a `gemini_sync_schema` MCP tool (keep `sync-schema`, `watermark`, `image`, `music`, `video`, and `sessions` on CLI/library).

## Build, Verification & Packaging

- **Verify changes:** Run `npm test` (builds `dist/`, typechecks `tsconfig.test.json`, runs `node --test tests/*.test.ts`) and `npx tsc --noEmit`.
- **Local global install:** Run `npm run local:publish` (`scripts/local-pkg.mjs`). On Windows, if running `gemini-assistant` MCP processes lock `impit-node.*.node` (`EBUSY`/`EPERM`), close the MCP client/IDE before re-running.
- **Protocol maintenance:** Read `docs/MAINTENANCE.md` before modifying `WIZ_global_data`, `SchemaSync`, `GetUserStatus`, `StreamGenerate`, `media-parse`, or media/watermark download code.
- **Dev-only protocol diagnostics (`scripts/dev-probe/`):** Never add debug/trace commands or flags to `src/` or `dist/`. Use `npm run dev:doctor` (`scripts/dev-probe/doctor.mjs`) and `npm run dev:cdp` (`scripts/dev-probe/cdp-recorder.mjs`) for bundle coverage checks, sanitized HAR/capture audits, UI diffing, and CDP request probing (outputs stay under `tmp/dev-probe/`).

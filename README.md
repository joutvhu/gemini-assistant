# gemini-assistant

TypeScript CLI and MCP (Model Context Protocol) server that exposes Gemini Web as an assistant for AI coding agents without requiring a browser during normal operation.

## Architecture

- **Desktop Profile Alignment (`src/core/config/paths.ts`)**: Reads the locally installed official Gemini Windows desktop client (`%LOCALAPPDATA%\Google\Gemini\app-*\resources\app.asar`) to keep `User-Agent` and client version aligned across Omaha updates.
- **Encrypted Cookie Store (`src/core/auth/cookie-store.ts`)**: Stores Google session cookies locally in `%LOCALAPPDATA%\gemini-assistant\cookies.enc.json` using AES-256-GCM with a master key protected by Windows DPAPI.
- **Browser-Free HTTP + TLS Impersonation (`src/core/transport/http-client.ts`)**: Uses `impit` (`browser: "chrome"`) with cross-process file locking (`lock.ts`) and `accounts.google.com/RotateCookies` refresh (`rotate.ts`).
- **Auto-Syncing Protocol Schema (`src/core/protocol/wiz-bootstrap.ts`, `schema-sync.ts`)**: Extracts `WIZ_global_data` (`SNlM0e`, `cfb2h`, `FdrFJe`, `d2zJAe`, `PI9WOb`) from `https://gemini.google.com/app` and caches `BardFrontendService` RPC IDs keyed by `cfb2h` build label, automatically re-syncing from the live `boq-gemini-web-uiserver` JS bundle when Google deploys updates.
- **Multi-Mode & Session Continuity**:
  - `otAQ7b` (`GetUserStatus`) dynamically fetches available modes (`auto`, `fast`, `thinking`, `pro`, or raw `modeId`), lock states, thinking levels, and tool groups.
  - `BardFrontendService.StreamGenerate` (`RxAFq`) handles Pure-HTTP chats, mode/thinking switching, tool triggers (`search`, `canvas`, `image`, `deep_research`, etc.), attachments (`upload.ts`), and continuing existing conversations (`conversationId`).
  - `MaZiqc` / `hNvQHb` / `qNCTkf` / `MUAZcd` / `GzXR5e` (`BU8M4c`) handle listing, reading, searching, renaming, and deleting sessions, combined with a local alias store (`sessions.json`).

## Documentation

- [Maintenance, Protocol & Troubleshooting Guide](docs/MAINTENANCE.md) — covers internal invariants, `WIZ_global_data` / `SchemaSync` mechanics, REA inspection commands, and JS bundle search anchors when Gemini Web changes.

## Setup & Usage

```bash
npm install
npm run build
```

### Local Global Publish & Testing

To build and install globally into your `npm install -g` prefix without publishing to the npm registry:

```bash
# Clean build, pack, and install globally (registers `gemini-assistant` for both CLI and `gemini-assistant mcp`)
npm run local:publish

# Clean build and generate a local .tgz tarball for inspection or manual install
npm run local:pack

# Remove the globally installed package
npm run local:uninstall
```

### 1. Authenticate (one-time)

```bash
# Opens Edge/Chrome via CDP to sign in and capture Google session cookies
node dist/index.js auth login

# Or import cookies from a JSON file or Cookie header
node dist/index.js auth import --file cookies.json
```

### 2. Verify & Sync

```bash
node dist/index.js status --rotate --json
node dist/index.js modes --json
node dist/index.js sync-schema --json
```

### 3. CLI Usage

```bash
# Start a new session with a specific mode and local alias
node dist/index.js ask "Summarize tradeoffs between WebChannel and SSE" --mode thinking --alias webchannel-notes --json

# Continue an existing session (by alias or c_... conversationId) and switch mode
node dist/index.js ask "Turn that into a checklist" --session webchannel-notes --mode fast --json

# List sessions (remote + local) and inspect turns
node dist/index.js sessions list --json
node dist/index.js sessions show webchannel-notes --json

# Interactive multi-turn REPL
node dist/index.js chat

# Generate an image (2x upscale via c8o8Fe, full-res download, auto watermark cleanup)
node dist/index.js image "A tiny paper origami crane on a blue desk" --json

# Detect or clean a Gemini sparkle watermark on a local PNG
node dist/index.js watermark ./image.png --detect-only --json
```

### 4. MCP Server Configuration

Run via stdio using the unified `gemini-assistant` command (`gemini-assistant mcp`, or `node dist/index.js mcp`):

```json
{
  "mcpServers": {
    "gemini-assistant": {
      "command": "gemini-assistant",
      "args": ["mcp"]
    }
  }
}
```

Or without global install:

```json
{
  "mcpServers": {
    "gemini-assistant": {
      "command": "node",
      "args": ["f:\\Documents\\Library\\AI\\gemini-web\\gemini-assistant\\dist\\index.js", "mcp"]
    }
  }
}
```

Exposed MCP tools:
- `gemini_status`
- `gemini_list_modes`
- `gemini_capabilities`
- `gemini_list_sessions`
- `gemini_get_session`
- `gemini_search_sessions`
- `gemini_ask`
- `gemini_generate_image`
- `gemini_rename_session`
- `gemini_delete_session`
- `gemini_sync_schema`

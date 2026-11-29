# Gemini Assistant

Browser-free CLI and MCP (Model Context Protocol) server for Google Gemini Web—providing multi-turn chat, reasoning modes, deep research, session management, and image/music/video generation with automatic watermark cleanup for AI coding agents.

## Architecture

- **Desktop Profile Alignment (`src/core/config/paths.ts`)**: Reads the locally installed official Gemini Windows desktop client (`%LOCALAPPDATA%\Google\Gemini\app-*\resources\app.asar`) to keep `User-Agent` and client version aligned across Omaha updates.
- **Encrypted Cookie Store (`src/core/auth/cookie-store.ts`)**: Stores Google session cookies locally in `%LOCALAPPDATA%\gemini-assistant\cookies.enc.json` using AES-256-GCM with a master key protected by Windows DPAPI.
- **Browser-Free HTTP + TLS Impersonation (`src/core/transport/http-client.ts`)**: Uses `impit` (`browser: "chrome"`) with cross-process file locking (`lock.ts`), proactive `accounts.google.com/RotateCookies` refresh (`rotate.ts`), and silent headless `browser-profile/` fallback recovery (`cdp-browser.ts`).
- **Auto-Syncing Protocol Schema (`src/core/protocol/wiz-bootstrap.ts`, `schema-sync.ts`)**: Extracts `WIZ_global_data` (`SNlM0e`, `cfb2h`, `FdrFJe`, `d2zJAe`, `PI9WOb`, etc.) from `https://gemini.google.com/app` (with `/faq` and value-pattern fallbacks) and caches `BardFrontendService` RPC IDs, enums, protobuf field maps, and `WIZ_global_data` key mappings keyed by `cfb2h` build label—automatically re-syncing from the live `boq-gemini-web-uiserver` JS bundle when Google deploys updates (and supporting optional `schema-overrides.json`).
- **Image, Music & Video Generation + Watermark Cleanup (`src/core/media/`, `src/core/protocol/media-parse.ts`)**: Parses generated images (`cand[12][0]["8"]`), upgrades 2x via `DownloadGeneratedImage` (`c8o8Fe`), downloads full-resolution `=s0?alr=yes` PNGs with manual redirect handling, and removes the Gemini sparkle watermark via pure-TypeScript `pngjs` reverse alpha-blending. Also parses Lyria music (`"87"`) and Veo async video (`"60"` / `root[2]`), polling `ListConversationTurns` until completion and downloading MP3/MP4 files.
- **Multi-Mode & Session Continuity**:
  - `otAQ7b` (`GetUserStatus`) dynamically fetches available modes (`auto`, `fast`, `thinking`, `pro`, or raw `modeId`), lock states, thinking levels, and tool groups.
  - `BardFrontendService.StreamGenerate` (`RxAFq`) handles Pure-HTTP chats, mode/thinking switching, tool triggers (`search`, `canvas`, `image`, `music`, `video`, `deep_research`, `guided_learning`), attachments (`upload.ts`), and continuing existing conversations (`conversationId`).
  - `MaZiqc` / `hNvQHb` / `qNCTkf` / `MUAZcd` / `GzXR5e` (`BU8M4c`) handle listing, reading, searching, renaming, and deleting sessions, combined with a per-account local alias store (`sessions.json` for account `0`, `sessions.u<index>.json` for secondary accounts).

## Documentation

- [Maintenance, Protocol & Troubleshooting Guide](docs/MAINTENANCE.md) — covers internal invariants, `WIZ_global_data` / `SchemaSync` mechanics, REA inspection commands, and JS bundle search anchors when Gemini Web changes.

## Setup & Usage

### Installation

Install globally from npm (requires Node.js 22+):

```bash
npm install -g gemini-assistant
```

Verify the installation:

```bash
gemini-assistant --version
```

### 1. Authenticate (one-time)

```bash
# Opens Edge/Chrome via CDP to sign in and capture Google session cookies
gemini-assistant auth login

# Or import cookies from a JSON array, Netscape cookies.txt, or Cookie header
gemini-assistant auth import --file cookies.json
gemini-assistant auth import --file cookies.txt

# Full sign-out: clears stored cookies and browser-profile (next login requires account/password)
gemini-assistant auth logout

# Clear only stored cookies (keeps browser-profile for fast re-login)
gemini-assistant auth logout --keep-profile

# Clear everything for this account (cookies, browser-profile, local session store)
gemini-assistant auth logout --all --json
```

### 2. Verify & Sync

```bash
gemini-assistant status --rotate --json
gemini-assistant modes --json
gemini-assistant sync-schema --json
```

### 3. CLI Usage

```bash
# Start a new session with a specific mode and local alias
gemini-assistant ask "Summarize tradeoffs between WebChannel and SSE" --mode thinking --alias webchannel-notes --json

# Continue an existing session (by alias or c_... conversationId) and switch mode
gemini-assistant ask "Turn that into a checklist" --session webchannel-notes --mode fast --json

# List sessions (remote + local) and inspect turns
gemini-assistant sessions list --json
gemini-assistant sessions show webchannel-notes --json

# Interactive multi-turn REPL
gemini-assistant chat

# Generate an image (2x upscale via c8o8Fe, full-res download, auto watermark cleanup)
gemini-assistant image "A tiny paper origami crane on a blue desk" --json

# Generate music or video and download locally
gemini-assistant music "Calm lo-fi piano beat with soft rain" --json
gemini-assistant video "Slow motion ocean waves at golden sunset" --json

# Detect or clean a Gemini sparkle watermark on a local PNG
gemini-assistant watermark ./image.png --detect-only --json
```

### 4. MCP Server Configuration

Run via stdio using the unified `gemini-assistant` command (`gemini-assistant mcp`):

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

Exposed MCP tools:
- `gemini_status`
- `gemini_list_modes`
- `gemini_capabilities`
- `gemini_sessions` (list, search, or inspect turns/media for a session)
- `gemini_chat` (unified conversation, search, deep research, canvas, image, music, and video generation)
- `gemini_rename_session`
- `gemini_delete_session`

### 5. Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `GEMINI_ASSISTANT_HOME` | `%LOCALAPPDATA%\gemini-assistant` (Win) / `~/.local/share/gemini-assistant` | Override local state/cookie/schema directory |
| `GEMINI_ACCOUNT_INDEX` | `0` | Default Google multi-account index (`-a, --account` overrides) |
| `GEMINI_IMAGES_DIR` | `~/Pictures/gemini` | Default output directory for saved images (`image` / `gemini_chat`) |
| `GEMINI_MUSIC_DIR` | `~/Music/gemini` | Default output directory for saved music (`music` / `gemini_chat`) |
| `GEMINI_VIDEOS_DIR` | `~/Videos/gemini` | Default output directory for saved videos (`video` / `gemini_chat`) |
| `GEMINI_STREAM_TIMEOUT_MS` | `180000` (`420000` for heavy tools / `deep_think`) | Override `StreamGenerate` timeout in milliseconds |
| `GEMINI_NO_BROWSER_REFRESH` | unset | Set to `1` to disable silent headless `browser-profile/` cookie recovery |
| `GEMINI_SCHEMA_OVERRIDES` | `<dataDir>/schema-overrides.json` | Override path to optional JSON schema overrides (`rpcids`, `wizKeys`, `enums`, `protocol`) |

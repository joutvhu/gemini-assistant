# Gemini Assistant

Use **Google Gemini Web from your terminal or AI coding agent**. Gemini Assistant is an unofficial CLI and MCP server that connects to your existing Google account. No Gemini API key is required, and you don't need to keep a browser window open after signing in.

- **Chat and research:** Ask a quick question, continue an earlier conversation, run a web search, or request a Deep Research report.
- **Work with your own context:** Attach local files, include web or YouTube links in a prompt, or use an existing Gemini Notebook or Gem.
- **Create assets:** Generate images, music, and videos and save them as PNG, MP3, or MP4. Use Canvas to generate artifacts such as web pages, slides, or diagrams.

Available models, tools, and quotas depend on your Gemini account. Run `gemini-assistant capabilities` to see what yours supports.

## Quick start

Requires **Node.js 22 or newer**, a Google account that can use [Gemini Web](https://gemini.google.com/), and Chrome or Edge for browser sign-in.

```powershell
npm install -g gemini-assistant
gemini-assistant auth login
```

Sign in to Google in the window that opens. **Once Gemini loads, close that window** to finish signing in. Then check your connection and send your first prompt:

```powershell
gemini-assistant status
gemini-assistant ask "Explain how solar panels work in three bullet points."
```

If you can't use browser sign-in, you can import your own session cookies with `gemini-assistant auth import --file cookies.json`. Treat that file like a password and don't share it.

## Use the CLI

### Chat and continue a conversation

Use `chat` for an interactive conversation. With `ask`, give a conversation an alias so you can return to it from a later command:

```powershell
gemini-assistant ask "Help me plan a weekend in Da Nang" --alias da-nang
gemini-assistant ask "Add a rainy-day itinerary" --session da-nang
gemini-assistant sessions show da-nang
```

Run `gemini-assistant sessions list` to find past conversations. You can pass a conversation ID in place of an alias.

### Search the web, analyze a file, or create a Canvas artifact

```powershell
gemini-assistant ask "Find current train options from Da Nang to Hue" --tool search
gemini-assistant ask "Summarize the key findings in this report" --file .\report.pdf
gemini-assistant ask "Create a one-page HTML travel checklist" --tool canvas --json
```

Replace `.\report.pdf` with your file path, or put a web or YouTube URL directly in the prompt. Use `--tool deep_research` for a more in-depth report. Use `--json` for scripts or to access the generated Canvas content in `artifacts`.

### Generate and save media

```powershell
gemini-assistant image "A paper crane on a blue desk" --output-dir .\assets
gemini-assistant music "A calm lo-fi piano loop with soft rain"
gemini-assistant video "Slow-motion ocean waves at sunset, 16:9"
```

By default, these commands save files under `Pictures\gemini`, `Music\gemini`, or `Videos\gemini` in your home folder. Use `--output-dir` to choose another folder. For images, the CLI attempts 2× upscaling and removes the visible Gemini sparkle watermark by default; use `--no-upscale` or `--no-watermark` to skip those steps.

## Connect an MCP client

Complete [Quick start](#quick-start) first. Add this entry to the MCP configuration for your client (for example, Kiro, Claude Code, or Cursor):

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

The server uses stdio and reuses your CLI sign-in when the client runs under the same OS user and uses the same data directory. Reload the MCP configuration, then ask your agent something like:

> Use Gemini Assistant to generate a 16:9 illustration of a hillside observatory. Save the image locally and give me the file path.

| Tool | Use it to |
| --- | --- |
| `gemini_chat` | Chat, run research, analyze links or attached files, or generate media and Canvas artifacts. Pass `session` to continue or refine a previous result. Generated media is saved locally by default; set `saveMedia: false` for URLs only. |
| `gemini_capabilities` | Check enabled tools, available quotas, and supported models and thinking levels. Call before selecting an explicit `mode` or `thinkingLevel`. |
| `gemini_list_modes` | List the Gemini models and their availability. |
| `gemini_sessions` | List or search conversations, or inspect a conversation without changing it. |
| `gemini_rename_session` | Rename a conversation. |
| `gemini_delete_session` | Delete a conversation from your Gemini account and the local session store. |
| `gemini_status` | Check that the server can connect using your saved sign-in. |

Prompts and attached files are sent to Gemini. Only submit content you're allowed to share with Google.

## Environment variables

These settings are optional. They apply to both the CLI and the MCP server started with `gemini-assistant mcp`.

| Variable | Default | Use it to |
| --- | --- | --- |
| `GEMINI_ASSISTANT_HOME` | `%LOCALAPPDATA%\gemini-assistant` on Windows; `$XDG_DATA_HOME/gemini-assistant` or `~/.local/share/gemini-assistant` elsewhere | Choose where sign-in data, local session aliases, and cache files are stored. Use the same directory for sign-in and MCP. |
| `GEMINI_ACCOUNT_INDEX` | `0` | Select a Google account by its index. `--account` overrides this setting. |
| `GEMINI_IMAGES_DIR` | `Pictures\gemini` under your home folder | Change where generated images are saved. |
| `GEMINI_MUSIC_DIR` | `Music\gemini` under your home folder | Change where generated music is saved. |
| `GEMINI_VIDEOS_DIR` | `Videos\gemini` under your home folder | Change where generated videos are saved. |
| `GEMINI_STREAM_TIMEOUT_MS` | `180000` (3 minutes); `420000` (7 minutes) for heavier requests | Set the response stream timeout in milliseconds. This does not change the video polling timeout. |
| `GEMINI_NO_BROWSER_REFRESH` | Unset | Set to `1` to disable background browser-based sign-in recovery. |
| `GEMINI_SCHEMA_OVERRIDES` | `schema-overrides.json` in the data directory | Use a custom protocol override file. See the [maintenance guide](docs/MAINTENANCE.md) before changing this. |

For the CLI, set a variable in your PowerShell session before running the command:

```powershell
$env:GEMINI_IMAGES_DIR = "$HOME\Pictures\gemini-assets"
gemini-assistant image "A paper crane on a blue desk"
```

For MCP clients that support `env`, set the variable on the server entry and reload the configuration. Replace `YourName` with your Windows user name:

```json
{
  "mcpServers": {
    "gemini-assistant": {
      "command": "gemini-assistant",
      "args": ["mcp"],
      "env": {
        "GEMINI_IMAGES_DIR": "C:\\Users\\YourName\\Pictures\\gemini-assets"
      }
    }
  }
}
```

## Troubleshooting and help

- **Not signed in?** Run `gemini-assistant status`. If authentication has expired, run `gemini-assistant auth login` again. Use `gemini-assistant auth logout` to clear the saved sign-in.
- **MCP client can't launch the command?** Run `gemini-assistant --version` locally and make sure the npm global binaries directory is on the client's `PATH`.
- **A model or tool isn't available?** Check `gemini-assistant capabilities` or ask your agent to call `gemini_capabilities`.
- **Looking for more options?** Run `gemini-assistant --help` or `gemini-assistant ask --help`.

For contributor setup, architecture, and Gemini Web protocol troubleshooting, see the [maintenance guide](docs/MAINTENANCE.md).

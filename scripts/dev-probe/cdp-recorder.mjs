import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  findLocalBrowserExecutable,
  getBrowserProfileDir,
  parseWizGlobalDataFromHtml,
} from "../../dist/index.js";
import {
  buildDomInspectExpression,
  cloneBrowserProfile,
  diffUiTrees,
  shouldCaptureResponseBody,
} from "./cdp-helpers.mjs";
import { analyzeCaptureAndWriteReport } from "./har-analyzer.mjs";
import {
  CAPTURES_DIR,
  CLONED_PROFILE_DIR,
  ensureDir,
  isSubPath,
  makeTimestampSlug,
  resolveProbeOutputPath,
  TMP_PROBE_ROOT,
  writeJsonUtf8,
} from "./paths.mjs";
import {
  collectSecretsFromWiz,
  redactObject,
  redactString,
  redactUrl,
} from "./redact.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function printHelp() {
  console.log(`gemini-assistant dev-probe cdp-recorder (development-only CDP toolkit)

Usage:
  node scripts/dev-probe/cdp-recorder.mjs <subcommand> [options]

Subcommands:
  open                 Clone profile -> launch headed Chrome/Edge -> attach CDP
                       Network listeners -> record sanitized requests/responses
                       to tmp/dev-probe/captures/<timestamp>/ (never passes
                       --remote-debugging-port for login).
  inspect-ui           Inspect visible Gemini Web DOM (mode/model selectors,
                       thinking-level controls, tools/+ menu items, inputs)
                       into ui-tree.json (+ optional screenshot & --diff).
  diff-ui <a.json> <b.json>
                       Compare two saved ui-tree.json snapshots offline.
  probe                Explicitly interact with Gemini Web (--prompt "..." and
                       optional --click "..."), capture sanitized network
                       traffic, and run doctor analysis on the capture.

Options:
  --url <url>          Target URL (default: https://gemini.google.com/app)
  --account <n>        Account index when using default URL (default: 0)
  --browser <name>     auto | chrome | edge (default: auto)
  --profile <dir>      Source browser profile directory to clone
                       (default: %LOCALAPPDATA%\\gemini-assistant\\browser-profile)
  --duration <sec>     For "open": auto-stop after <sec> seconds (default: wait for Ctrl+C or window close)
  --analyze            Run doctor analysis after capture (default: true for probe, optional for open)
  --no-analyze         Skip doctor analysis after capture
  --wait-ms <ms>       Extra wait after page ready before inspecting/probing (default: 1500)
  --open-tools         For "inspect-ui": click the Tools/+ button before snapshotting DOM
  --screenshot         For "inspect-ui": also save screenshot.png in capture dir
  --diff <prev.json>   For "inspect-ui": diff against previous ui-tree.json
  --prompt <text>      For "probe": prompt text to type and submit
  --click <target>     For "probe": CSS selector or accessible label/text to click before typing
  --timeout-ms <ms>    For "probe": timeout waiting for generation traffic (default: 60000)
  --out <path>         Custom output file or directory under tmp/dev-probe/
  --json               Print machine-readable JSON output
  -h, --help           Show this help
`);
}

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--analyze") {
      flags.analyze = true;
    } else if (arg === "--no-analyze") {
      flags.analyze = false;
    } else if (arg === "--open-tools") {
      flags.openTools = true;
    } else if (arg === "--screenshot") {
      flags.screenshot = true;
    } else if (arg === "--url" && argv[i + 1]) {
      flags.url = argv[++i];
    } else if (arg === "--account" && argv[i + 1]) {
      flags.account = Number.parseInt(argv[++i], 10) || 0;
    } else if (arg === "--browser" && argv[i + 1]) {
      flags.browser = argv[++i];
    } else if (arg === "--profile" && argv[i + 1]) {
      flags.profile = argv[++i];
    } else if (arg === "--duration" && argv[i + 1]) {
      flags.durationSec = Number.parseFloat(argv[++i]);
    } else if (arg === "--wait-ms" && argv[i + 1]) {
      flags.waitMs = Number.parseInt(argv[++i], 10);
    } else if (arg === "--diff" && argv[i + 1]) {
      flags.diff = argv[++i];
    } else if (arg === "--prompt" && argv[i + 1]) {
      flags.prompt = argv[++i];
    } else if (arg === "--click" && argv[i + 1]) {
      flags.click = argv[++i];
    } else if (arg === "--timeout-ms" && argv[i + 1]) {
      flags.timeoutMs = Number.parseInt(argv[++i], 10);
    } else if (arg === "--out" && argv[i + 1]) {
      flags.out = argv[++i];
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

class CdpSessionClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();

    this.ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || "CDP error"));
          } else {
            entry.resolve(msg.result);
          }
        }
        return;
      }
      if (msg.method) {
        const set = this.listeners.get(msg.method);
        if (set) {
          for (const fn of set) {
            try {
              fn(msg.params ?? {});
            } catch {
              // ignore listener errors
            }
          }
        }
      }
    });

    this.ws.addEventListener("close", () => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error("CDP WebSocket closed"));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        ws.removeEventListener("error", onError);
        resolve();
      };
      const onError = () => {
        ws.removeEventListener("open", onOpen);
        reject(new Error(`Failed to connect CDP WebSocket: ${wsUrl}`));
      };
      ws.addEventListener("open", onOpen, { once: true });
      ws.addEventListener("error", onError, { once: true });
    });
    return new CdpSessionClient(ws);
  }

  on(method, fn) {
    if (!this.listeners.has(method)) {
      this.listeners.set(method, new Set());
    }
    this.listeners.get(method).add(fn);
  }

  call(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForDebuggerPort(proc, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for browser DevTools port"));
    }, timeoutMs);

    const onData = (chunk) => {
      buffer += chunk.toString("utf8");
      const m = buffer.match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        proc.stderr?.off("data", onData);
        resolve(Number.parseInt(m[1], 10));
      }
    };

    proc.stderr?.on("data", onData);
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited prematurely with code ${code ?? -1}`));
    });
  });
}

async function getPageTarget(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  const list = await res.json();
  const page =
    list.find((t) => t.type === "page" && t.url.includes("gemini.google.com")) ??
    list.find((t) => t.type === "page");
  if (!page?.webSocketDebuggerUrl) {
    throw new Error("No debuggable page target exposed by browser");
  }
  return page;
}

function resolveTargetUrl(flags) {
  if (flags.url) return flags.url;
  const acct = flags.account ?? 0;
  return acct > 0
    ? `https://gemini.google.com/u/${acct}/app`
    : "https://gemini.google.com/app";
}

function launchHeadedWithClonedProfile(flags) {
  const exe = findLocalBrowserExecutable(flags.browser ?? "auto");
  if (!exe) {
    throw new Error("Could not find Google Chrome or Microsoft Edge locally.");
  }

  const sourceProfile = flags.profile
    ? path.resolve(flags.profile)
    : getBrowserProfileDir();
  const cloneInfo = cloneBrowserProfile(sourceProfile, CLONED_PROFILE_DIR);

  const startUrl = resolveTargetUrl(flags);
  const proc = spawn(
    exe,
    [
      "--remote-debugging-port=0",
      `--user-data-dir=${CLONED_PROFILE_DIR}`,
      "--no-first-run",
      "--no-default-browser-check",
      startUrl,
    ],
    { stdio: ["ignore", "ignore", "pipe"], windowsHide: false },
  );

  return { exe, cloneInfo, startUrl, proc };
}

function attachNetworkRecorder(client) {
  const active = new Map();
  const finished = [];
  const pendingBodyFetches = new Set();

  client.on("Network.requestWillBeSent", (params) => {
    const req = params.request ?? {};
    const entry = {
      requestId: params.requestId,
      startedAt: new Date().toISOString(),
      method: req.method ?? "GET",
      url: req.url ?? "",
      requestHeaders: req.headers ?? {},
      requestBody: typeof req.postData === "string" ? req.postData : "",
      status: 0,
      mimeType: "",
      responseHeaders: {},
      responseBody: "",
      completed: false,
      failedError: null,
    };
    active.set(params.requestId, entry);

    if (req.hasPostData && !entry.requestBody) {
      client
        .call("Network.getRequestPostData", { requestId: params.requestId })
        .then((res) => {
          if (typeof res?.postData === "string") {
            entry.requestBody = res.postData;
          }
        })
        .catch(() => {});
    }
  });

  client.on("Network.responseReceived", (params) => {
    const entry = active.get(params.requestId);
    if (!entry) return;
    const resp = params.response ?? {};
    entry.status = Number(resp.status ?? 0);
    entry.mimeType = resp.mimeType ?? "";
    entry.responseHeaders = resp.headers ?? {};
  });

  client.on("Network.loadingFinished", (params) => {
    const entry = active.get(params.requestId);
    if (!entry) return;
    entry.completed = true;
    finished.push(entry);

    if (shouldCaptureResponseBody(entry.url, entry.mimeType)) {
      const p = client
        .call("Network.getResponseBody", { requestId: params.requestId })
        .then((res) => {
          if (typeof res?.body === "string") {
            entry.responseBody = res.base64Encoded
              ? Buffer.from(res.body, "base64").toString("utf8")
              : res.body;
          }
        })
        .catch(() => {})
        .finally(() => {
          pendingBodyFetches.delete(p);
        });
      pendingBodyFetches.add(p);
    }
  });

  client.on("Network.loadingFailed", (params) => {
    const entry = active.get(params.requestId);
    if (!entry) return;
    entry.completed = true;
    entry.failedError = params.errorText ?? "loadingFailed";
    finished.push(entry);
  });

  return {
    async flushSanitizedEntries() {
      if (pendingBodyFetches.size > 0) {
        await Promise.race([
          Promise.allSettled([...pendingBodyFetches]),
          sleep(2500),
        ]);
      }
      const all = [...active.values()];
      const extraSecretSet = new Set();
      for (const e of all) {
        if (
          typeof e.responseBody === "string" &&
          e.responseBody.includes("WIZ_global_data")
        ) {
          try {
            const wiz = parseWizGlobalDataFromHtml(e.responseBody);
            for (const s of collectSecretsFromWiz(wiz)) {
              extraSecretSet.add(s);
            }
          } catch {
            // ignore non-HTML / partial WIZ payloads
          }
        }
      }
      const extraSecrets = [...extraSecretSet];
      return all.map((e) =>
        redactObject(
          {
            requestId: e.requestId,
            startedAt: e.startedAt,
            method: e.method,
            url: redactUrl(e.url, extraSecrets),
            status: e.status,
            mimeType: e.mimeType,
            completed: e.completed,
            failedError: e.failedError,
            requestHeaders: e.requestHeaders,
            responseHeaders: e.responseHeaders,
            requestBody: redactString(e.requestBody, extraSecrets),
            responseBody: redactString(e.responseBody, extraSecrets),
          },
          extraSecrets,
        ),
      );
    },
    hasCompletedMatching(predicate) {
      return finished.some(predicate);
    },
  };
}

async function waitForGeminiReady(client, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const evalRes = await client
      .call("Runtime.evaluate", {
        expression: `(() => ({
          ready: document.readyState,
          host: location.hostname,
          hasInput: Boolean(document.querySelector('rich-textarea, [contenteditable="true"], textarea'))
        }))()`,
        returnByValue: true,
      })
      .catch(() => null);
    const val = evalRes?.result?.value;
    if (val?.ready === "complete" && val?.hasInput) {
      return true;
    }
    await sleep(300);
  }
  return false;
}

function resolveCaptureDir(flags, ts) {
  if (flags.out) {
    const resolved = path.isAbsolute(flags.out)
      ? path.resolve(flags.out)
      : path.resolve(process.cwd(), flags.out);
    if (!isSubPath(TMP_PROBE_ROOT, resolved)) {
      throw new Error(`Refusing to write outside tmp/dev-probe/: ${resolved}`);
    }
    return resolved.endsWith(".json") ? path.dirname(resolved) : resolved;
  }
  return path.join(CAPTURES_DIR, ts);
}

async function cmdOpen(flags) {
  const ts = makeTimestampSlug();
  const captureDir = resolveCaptureDir(flags, ts);
  ensureDir(captureDir);

  const { exe, cloneInfo, startUrl, proc } = launchHeadedWithClonedProfile(flags);
  let client = null;
  let browserExited = false;
  proc.once("exit", () => {
    browserExited = true;
  });

  try {
    const port = await waitForDebuggerPort(proc);
    await sleep(600);
    const target = await getPageTarget(port);
    client = await CdpSessionClient.connect(target.webSocketDebuggerUrl);
    await client.call("Network.enable");
    await client.call("Page.enable");
    await client.call("Runtime.enable");

    const recorder = attachNetworkRecorder(client);

    if (!flags.json) {
      console.log(`Browser: ${path.basename(exe)}`);
      console.log(
        `Cloned profile: ${cloneInfo.cloned ? `${cloneInfo.copiedFiles} files from ${cloneInfo.sourceDir}` : "empty profile"} -> ${cloneInfo.destDir}`,
      );
      console.log(`Recording CDP Network traffic for ${startUrl}`);
      if (flags.durationSec) {
        console.log(`Auto-stopping after ${flags.durationSec}s...`);
      } else {
        console.log("Interact in the browser, then press Ctrl+C or close the browser window to save.");
      }
    }

    await new Promise((resolve) => {
      let timer = null;
      const done = () => {
        if (timer) clearTimeout(timer);
        process.off("SIGINT", onSigint);
        proc.off("exit", onExit);
        resolve();
      };
      const onSigint = () => done();
      const onExit = () => done();
      process.on("SIGINT", onSigint);
      proc.on("exit", onExit);
      if (flags.durationSec && flags.durationSec > 0) {
        timer = setTimeout(done, flags.durationSec * 1000);
      }
    });

    const entries = await recorder.flushSanitizedEntries();
    const capturePath = path.join(captureDir, "capture.json");
    writeJsonUtf8(capturePath, {
      capturedAt: new Date().toISOString(),
      startUrl,
      cloneInfo,
      entryCount: entries.length,
      entries,
    });

    let analysisResult = null;
    if (flags.analyze) {
      analysisResult = analyzeCaptureAndWriteReport(captureDir, { timestampSlug: ts });
    }

    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            captureDir,
            capturePath,
            entryCount: entries.length,
            reportPath: analysisResult?.reportPath ?? null,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`Saved ${entries.length} sanitized network entries to: ${capturePath}`);
      if (analysisResult) {
        console.log(`Doctor report saved: ${analysisResult.reportPath}`);
      }
    }
  } finally {
    client?.close();
    if (!browserExited) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
  }
}

async function cmdInspectUi(flags) {
  const ts = makeTimestampSlug();
  const captureDir = resolveCaptureDir(flags, ts);
  ensureDir(captureDir);

  const { cloneInfo, startUrl, proc } = launchHeadedWithClonedProfile(flags);
  let client = null;

  try {
    const port = await waitForDebuggerPort(proc);
    await sleep(600);
    const target = await getPageTarget(port);
    client = await CdpSessionClient.connect(target.webSocketDebuggerUrl);
    await client.call("Page.enable");
    await client.call("Runtime.enable");

    await waitForGeminiReady(client, 30_000);
    await sleep(flags.waitMs ?? 1500);

    if (flags.openTools) {
      await client.call("Runtime.evaluate", {
        expression: `(() => {
          const btn = document.querySelector('button[aria-label*="Tools" i], button[aria-label*="công cụ" i], button[data-test-id*="tool" i], button[aria-label*="Add" i], button[aria-label*="Thêm" i]');
          if (btn) { btn.click(); return true; }
          return false;
        })()`,
        returnByValue: true,
      });
      await sleep(700);
    }

    const evalRes = await client.call("Runtime.evaluate", {
      expression: buildDomInspectExpression(),
      returnByValue: true,
    });
    const uiTree = evalRes?.result?.value ?? {
      modeSelectors: [],
      thinkingControls: [],
      toolItems: [],
      inputControls: [],
    };

    const uiTreePath =
      flags.out && flags.out.endsWith(".json")
        ? resolveProbeOutputPath(flags.out, captureDir, "ui-tree.json")
        : path.join(captureDir, "ui-tree.json");
    writeJsonUtf8(uiTreePath, uiTree);

    let screenshotPath = null;
    if (flags.screenshot) {
      const shot = await client.call("Page.captureScreenshot", { format: "png" });
      if (shot?.data) {
        screenshotPath = path.join(path.dirname(uiTreePath), "screenshot.png");
        fs.writeFileSync(screenshotPath, Buffer.from(shot.data, "base64"));
      }
    }

    let diffResult = null;
    let diffPath = null;
    if (flags.diff) {
      const prevTree = JSON.parse(fs.readFileSync(path.resolve(flags.diff), "utf8"));
      diffResult = diffUiTrees(prevTree, uiTree);
      diffPath = path.join(path.dirname(uiTreePath), "ui-diff.json");
      writeJsonUtf8(diffPath, diffResult);
    }

    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            startUrl,
            cloneInfo,
            uiTreePath,
            screenshotPath,
            diffPath,
            uiTree,
            diff: diffResult,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`Inspected UI at ${uiTree.url || startUrl}`);
      console.log(`  modeSelectors:    ${uiTree.modeSelectors?.length ?? 0}`);
      console.log(`  thinkingControls: ${uiTree.thinkingControls?.length ?? 0}`);
      console.log(`  toolItems:        ${uiTree.toolItems?.length ?? 0}`);
      console.log(`  inputControls:    ${uiTree.inputControls?.length ?? 0}`);
      console.log(`Saved ui-tree.json: ${uiTreePath}`);
      if (screenshotPath) console.log(`Saved screenshot:   ${screenshotPath}`);
      if (diffResult) {
        console.log(
          `UI Diff vs ${flags.diff}: added=${diffResult.summary.totalAdded}, removed=${diffResult.summary.totalRemoved}, changed=${diffResult.summary.totalChanged}`,
        );
        console.log(`Saved ui-diff.json: ${diffPath}`);
      }
    }
  } finally {
    client?.close();
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }
}

async function cmdDiffUi(prevPath, nextPath, flags) {
  if (!prevPath || !nextPath) {
    throw new Error("Usage: cdp-recorder.mjs diff-ui <prev-ui-tree.json> <next-ui-tree.json>");
  }
  const prevTree = JSON.parse(fs.readFileSync(path.resolve(prevPath), "utf8"));
  const nextTree = JSON.parse(fs.readFileSync(path.resolve(nextPath), "utf8"));
  const diff = diffUiTrees(prevTree, nextTree);

  if (flags.json) {
    console.log(JSON.stringify(diff, null, 2));
    return;
  }
  console.log(
    `UI Diff summary: added=${diff.summary.totalAdded}, removed=${diff.summary.totalRemoved}, changed=${diff.summary.totalChanged}`,
  );
  for (const [cat, info] of Object.entries(diff.categories)) {
    if (info.added.length || info.removed.length || info.changed.length) {
      console.log(`  [${cat}] +${info.added.length} / -${info.removed.length} / ~${info.changed.length}`);
      for (const a of info.added) {
        console.log(`    + ${a.testId || a.ariaLabel || a.text || a.tag}`);
      }
      for (const r of info.removed) {
        console.log(`    - ${r.testId || r.ariaLabel || r.text || r.tag}`);
      }
      for (const c of info.changed) {
        console.log(`    ~ ${c.key}`);
      }
    }
  }
}

async function cmdProbe(flags) {
  if (!flags.prompt) {
    throw new Error('Missing --prompt "..." for `probe` subcommand.');
  }
  const ts = makeTimestampSlug();
  const captureDir = resolveCaptureDir(flags, ts);
  ensureDir(captureDir);

  const { cloneInfo, startUrl, proc } = launchHeadedWithClonedProfile(flags);
  let client = null;

  try {
    const port = await waitForDebuggerPort(proc);
    await sleep(600);
    const target = await getPageTarget(port);
    client = await CdpSessionClient.connect(target.webSocketDebuggerUrl);
    await client.call("Network.enable");
    await client.call("Page.enable");
    await client.call("Runtime.enable");

    const recorder = attachNetworkRecorder(client);
    const ready = await waitForGeminiReady(client, 30_000);
    if (!ready) {
      throw new Error("Gemini composer did not become ready within 30s (are you signed in on the cloned profile?)");
    }
    await sleep(flags.waitMs ?? 1200);

    let clickResult = null;
    if (flags.click) {
      const targetStr = JSON.stringify(flags.click);
      const res = await client.call("Runtime.evaluate", {
        expression: `(() => {
          const q = ${targetStr};
          let el = null;
          try { el = document.querySelector(q); } catch {}
          if (!el) {
            const ql = q.toLowerCase();
            const candidates = Array.from(document.querySelectorAll('button, [role="button"], [role="menuitem"], [role="option"], [role="tab"], a'));
            el = candidates.find((c) => {
              const label = (c.getAttribute('aria-label') || '').toLowerCase();
              const tid = (c.getAttribute('data-test-id') || '').toLowerCase();
              const txt = (c.innerText || c.textContent || '').trim().toLowerCase();
              return label.includes(ql) || tid === ql || txt.includes(ql);
            });
          }
          if (!el) return { clicked: false };
          el.scrollIntoView({ block: 'center' });
          el.click();
          return { clicked: true, tag: el.tagName.toLowerCase(), label: el.getAttribute('aria-label') || (el.innerText || '').trim().slice(0, 80) };
        })()`,
        returnByValue: true,
      });
      clickResult = res?.result?.value;
      if (!clickResult?.clicked) {
        throw new Error(`Could not find clickable element matching: ${flags.click}`);
      }
      await sleep(800);
    }

    // Focus composer and insert prompt
    const focused = await client.call("Runtime.evaluate", {
      expression: `(() => {
        const el = document.querySelector('rich-textarea [contenteditable="true"], [contenteditable="true"][role="textbox"], textarea');
        if (!el) return false;
        el.focus();
        el.click();
        return true;
      })()`,
      returnByValue: true,
    });
    if (!focused?.result?.value) {
      throw new Error("Could not find Gemini prompt input element.");
    }

    await client.call("Input.insertText", { text: flags.prompt });
    await sleep(400);

    // Click Send button or press Enter
    const sent = await client.call("Runtime.evaluate", {
      expression: `(() => {
        const btn = document.querySelector('button[aria-label*="Send" i], button[aria-label*="Gửi" i], button.send-button, button[data-test-id*="send" i]');
        if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
          btn.click();
          return true;
        }
        return false;
      })()`,
      returnByValue: true,
    });
    if (!sent?.result?.value) {
      await client.call("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
      });
      await client.call("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
      });
    }

    const waitDeadline = Date.now() + (flags.timeoutMs ?? 60_000);
    while (Date.now() < waitDeadline) {
      const done = recorder.hasCompletedMatching(
        (e) =>
          e.url.includes("StreamGenerate") ||
          (e.url.includes("processSession") && e.method === "GET"),
      );
      if (done) {
        await sleep(1000);
        break;
      }
      await sleep(400);
    }

    const entries = await recorder.flushSanitizedEntries();
    const capturePath = path.join(captureDir, "capture.json");
    writeJsonUtf8(capturePath, {
      capturedAt: new Date().toISOString(),
      startUrl,
      cloneInfo,
      probe: {
        click: flags.click ?? null,
        clickResult,
        promptLength: flags.prompt.length,
      },
      entryCount: entries.length,
      entries,
    });

    const shouldAnalyze = flags.analyze !== false;
    const analysis = shouldAnalyze
      ? analyzeCaptureAndWriteReport(captureDir, { timestampSlug: ts })
      : null;

    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            captureDir,
            capturePath,
            entryCount: entries.length,
            clickResult,
            reportPath: analysis?.reportPath ?? null,
            anomalies: analysis?.report?.anomalies ?? [],
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`Probe completed (${entries.length} sanitized entries saved to ${capturePath})`);
      if (analysis) {
        console.log(`Doctor report saved: ${analysis.reportPath}`);
        console.log(`Anomalies detected: ${analysis.report.anomalies.length}`);
      }
    }
  } finally {
    client?.close();
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }
}

async function main() {
  const { positionals, flags } = parseCliArgs(process.argv.slice(2));
  const cmd = positionals[0];

  if (flags.help || !cmd) {
    printHelp();
    return;
  }

  switch (cmd) {
    case "open":
      await cmdOpen(flags);
      break;
    case "inspect-ui":
      await cmdInspectUi(flags);
      break;
    case "diff-ui":
      await cmdDiffUi(positionals[1], positionals[2], flags);
      break;
    case "probe":
      await cmdProbe(flags);
      break;
    default:
      throw new Error(`Unknown subcommand "${cmd}". Run with --help for usage.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

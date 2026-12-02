import fs from "node:fs";
import path from "node:path";
import {
  AuthRequiredError,
  CookieStore,
  BrowserHttpClient,
  SchemaRegistry,
  fetchUserStatusCapabilities,
  fetchWizBootstrap,
  getBrowserProfileDir,
  getDataDir,
  listRemoteConversations,
  refreshCookiesWithBrowserProfile,
  rotateGoogleCookies,
} from "../../dist/index.js";
import { analyzeBundles, loadBundlesFromTarget } from "./bundle-analyzer.mjs";
import { cloneBrowserProfile } from "./cdp-helpers.mjs";
import { analyzeCaptureAndWriteReport } from "./har-analyzer.mjs";
import {
  ensureDir,
  LIVE_HOME_DIR,
  makeTimestampSlug,
  REPORTS_DIR,
  resolveProbeOutputPath,
  SNIPPETS_DIR,
  writeJsonUtf8,
} from "./paths.mjs";
import { redactObject } from "./redact.mjs";

function printHelp() {
  console.log(`gemini-assistant dev-probe doctor (development-only diagnostic tool)

Usage:
  node scripts/dev-probe/doctor.mjs <subcommand> [options]

Subcommands:
  bundle [target]     Inspect bundle extractor coverage against BASELINE_*.
                      [target] can be "live" (default), a .js file, a .har file,
                      or a cdp-recorder capture directory.
  har <path>          Analyze a .har file or cdp-recorder capture directory.
                      Parses /app, bundles, batchexecute, StreamGenerate,
                      processSession, diffs x-goog-ext-525001261-bin & innerReq,
                      and flags structural anomalies.
  live                Run a 5-layer read-only smoke check using isolated cookies
                      copied into tmp/dev-probe/live-home/:
                      cookies -> bootstrap -> bundleSync -> GetUserStatus -> ListConversations(limit:1)

Options:
  --account <n>       Account index for live check (default: 0)
  --rotate            Force RotateCookies check during live smoke test
  --no-recover        Disable Tier 2 headless browser-profile refresh in live check
  --snippets          Always dump anchor snippets to tmp/dev-probe/snippets/
  --snippets-dir <d>  Custom snippet output directory (must be under tmp/dev-probe/)
  --out <file>        Custom JSON report path (must be under tmp/dev-probe/)
  --json              Print full JSON report to stdout
  -h, --help          Show this help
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
    } else if (arg === "--snippets") {
      flags.snippets = true;
    } else if (arg === "--rotate") {
      flags.rotate = true;
    } else if (arg === "--no-recover") {
      flags.noRecover = true;
    } else if (arg === "--out" && argv[i + 1]) {
      flags.out = argv[++i];
    } else if (arg === "--snippets-dir" && argv[i + 1]) {
      flags.snippetsDir = argv[++i];
    } else if (arg === "--account" && argv[i + 1]) {
      flags.account = Number.parseInt(argv[++i], 10) || 0;
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function printBundleSummary(report) {
  const c = report.coverage;
  const fmt = (name, cmp) =>
    `  ${name.padEnd(20)} MATCHED=${cmp.counts.matched}  CHANGED=${cmp.counts.changed}  MISSED=${cmp.counts.missed}`;

  console.log(`Bundles analyzed: ${report.bundleCount}`);
  const displayBundles = report.bundles.slice(0, 10);
  for (const b of displayBundles) {
    const shortUrl = b.url.length > 120 ? `${b.url.slice(0, 60)}...${b.url.slice(-55)}` : b.url;
    console.log(
      `  - ${shortUrl} (${(b.sizeBytes / 1024).toFixed(1)} KB, rpcs=${b.rpcCount}, wizKeys=${b.wizKeyCount})`,
    );
  }
  if (report.bundles.length > displayBundles.length) {
    console.log(`  ... and ${report.bundles.length - displayBundles.length} more bundle(s) in report.`);
  }
  console.log("");
  console.log("Extractor Coverage:");
  console.log(fmt("rpcids", c.rpcids));
  console.log(fmt("wizKeys", c.wizKeys));
  console.log(fmt("featureModes", c.enums.featureModes));
  console.log(fmt("thinkingLevels", c.enums.thinkingLevels));
  console.log(fmt("modeCategories", c.enums.modeCategories));
  console.log(fmt("ext525001261", c.protocol.ext525001261));
  console.log(fmt("streamGenerateReq", c.protocol.streamGenerateReq));
  console.log(fmt("userStatus", c.protocol.userStatus));
  console.log(
    `  processSessionPath   status=${c.processSessionPath.status} (${c.processSessionPath.extracted ?? c.processSessionPath.value ?? c.processSessionPath.baseline})`,
  );
  console.log(`  waaApiKey            status=${c.waaApiKey.status}`);

  const nd = report.newlyDiscovered;
  const newRpcKeys = Object.keys(nd.rpcids);
  const newFmKeys = Object.keys(nd.featureModes);
  const newTlKeys = Object.keys(nd.thinkingLevels);
  const newMcKeys = Object.keys(nd.modeCategories);

  if (newRpcKeys.length || newFmKeys.length || newTlKeys.length || newMcKeys.length) {
    console.log("");
    console.log("Newly Discovered (not in BASELINE_*):");
    if (newRpcKeys.length) {
      console.log(`  RPCs (${newRpcKeys.length}): ${newRpcKeys.slice(0, 25).join(", ")}${newRpcKeys.length > 25 ? " ..." : ""}`);
    }
    if (newFmKeys.length) {
      console.log(`  FeatureModes (${newFmKeys.length}): ${newFmKeys.map((k) => `${k}=${nd.featureModes[k]}`).join(", ")}`);
    }
    if (newTlKeys.length) {
      console.log(`  ThinkingLevels (${newTlKeys.length}): ${newTlKeys.map((k) => `${k}=${nd.thinkingLevels[k]}`).join(", ")}`);
    }
    if (newMcKeys.length) {
      console.log(`  ModeCategories (${newMcKeys.length}): ${newMcKeys.map((k) => `${k}=${nd.modeCategories[k]}`).join(", ")}`);
    }
  }

  if (report.missedCategories.length > 0) {
    console.log("");
    console.log(`MISSED categories (fell back to BASELINE_*): ${report.missedCategories.join(", ")}`);
  }
  if (report.snippetFiles.length > 0) {
    console.log("");
    console.log("Anchor Snippets Written:");
    for (const s of report.snippetFiles) {
      console.log(`  - [${s.category}] (${s.snippetCount} snippets) -> ${s.path}`);
    }
  }
}

async function cmdBundle(target, flags) {
  const ts = makeTimestampSlug();
  const loaded = await loadBundlesFromTarget(target);
  const snippetsDir = flags.snippetsDir
    ? resolveProbeOutputPath(flags.snippetsDir, SNIPPETS_DIR, "")
    : SNIPPETS_DIR;

  const analysis = analyzeBundles(loaded.bundles, {
    alwaysDumpSnippets: Boolean(flags.snippets),
    snippetsDir,
    timestampSlug: ts,
  });

  const report = redactObject({
    generatedAt: new Date().toISOString(),
    sourceType: loaded.sourceType,
    source: loaded.source,
    ...analysis,
  });

  const reportPath = resolveProbeOutputPath(
    flags.out,
    REPORTS_DIR,
    `bundle-${ts}.json`,
  );
  writeJsonUtf8(reportPath, report);

  if (flags.json) {
    console.log(JSON.stringify({ reportPath, ...report }, null, 2));
  } else {
    console.log(`Source: ${loaded.source} (${loaded.sourceType})`);
    printBundleSummary(report);
    console.log(`\nReport saved: ${reportPath}`);
  }
}

async function cmdHar(targetPath, flags) {
  if (!targetPath) {
    throw new Error("Missing <path> for `har` subcommand. Example: doctor.mjs har gemini.google.com.har");
  }
  const ts = makeTimestampSlug();
  const snippetsDir = flags.snippetsDir
    ? resolveProbeOutputPath(flags.snippetsDir, SNIPPETS_DIR, "")
    : SNIPPETS_DIR;

  const { report, reportPath } = analyzeCaptureAndWriteReport(targetPath, {
    outPath: flags.out,
    alwaysDumpSnippets: Boolean(flags.snippets),
    snippetsDir,
    timestampSlug: ts,
  });

  if (flags.json) {
    console.log(JSON.stringify({ reportPath, ...report }, null, 2));
    return;
  }

  const counts = report.summary.counts;
  console.log(`Analyzed ${report.sourceType}: ${report.sourcePath}`);
  console.log(
    `Entries=${report.summary.totalEntries} (app=${counts.appHtml}, js=${counts.jsBundles}, batchexecute=${counts.batchexecute}, StreamGenerate=${counts.streamGenerate}, processSession=${counts.processSession}, upload=${counts.upload}, gg-dl=${counts.ggdl})`,
  );

  if (report.appBootstrap?.length > 0) {
    console.log("");
    console.log("Bootstrap (/app):");
    for (const a of report.appBootstrap) {
      console.log(
        `  status=${a.status} WIZ=${a.hasWizGlobalData} buildLabel=${a.buildLabel} locale=${a.locale} at=${a.hasAt} fSid=${a.hasFSid} apiKey=${a.hasApiKey} serverToken=${a.hasServerToken} bundles=${a.bundleUrlCount}`,
      );
    }
  }

  if (report.bundleAnalysis) {
    console.log("");
    printBundleSummary(report.bundleAnalysis);
  }

  const rpcEntries = Object.entries(report.batchexecute?.rpcCounts ?? {});
  if (rpcEntries.length > 0) {
    console.log("");
    console.log(
      `BatchExecute RPCs (${report.batchexecute.entries.length} calls): ${rpcEntries.map(([k, v]) => `${k}(${v})`).join(", ")}`,
    );
  }

  if (report.streamGenerate?.length > 0) {
    console.log("");
    console.log(`StreamGenerate calls (${report.streamGenerate.length}):`);
    for (const sg of report.streamGenerate) {
      const extSync = sg.ext525001261?.diffVsOurs?.inSync;
      const extraIdx = sg.innerReq?.extraPopulatedInBrowser?.length ?? 0;
      console.log(
        `  - entry #${sg.entryIndex} HTTP ${sg.status} ext525001261InSync=${extSync} innerReqExtraFields=${extraIdx} textLen=${sg.parseResult?.textLength ?? 0} imgs=${sg.parseResult?.imageCount ?? 0} media=${sg.parseResult?.mediaCount ?? 0}`,
      );
    }
  }

  if (report.processSession?.totalRequests > 0) {
    console.log("");
    console.log(
      `processSession: ${report.processSession.totalRequests} requests, ${report.processSession.downchannels.length} non-empty downchannels, ${report.processSession.ext525001261Samples.length} ext-525001261 samples`,
    );
    for (const sample of report.processSession.ext525001261Samples.slice(0, 2)) {
      console.log(
        `  - entry #${sample.entryIndex} ext525001261 inSync=${sample.decoded?.diffVsOurs?.inSync} unknownFields=${sample.decoded?.unknownFields?.length ?? 0}`,
      );
    }
  }

  console.log("");
  console.log(`Anomalies detected: ${report.anomalies.length}`);
  for (const a of report.anomalies.slice(0, 20)) {
    console.log(`  [!] ${a.code}${a.entryIndex !== undefined ? ` (entry #${a.entryIndex})` : ""}: ${a.detail}`);
  }
  if (report.anomalies.length > 20) {
    console.log(`  ... and ${report.anomalies.length - 20} more in report.`);
  }
  console.log(`\nSanitized report saved: ${reportPath}`);
}

function setupIsolatedLiveHome() {
  const realHome = getDataDir();
  const realProfileDir = getBrowserProfileDir();
  ensureDir(LIVE_HOME_DIR);
  for (const fname of ["cookies.enc.json", "master.key", "schema-overrides.json"]) {
    const src = path.join(realHome, fname);
    const dst = path.join(LIVE_HOME_DIR, fname);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dst);
    }
  }
  const isolatedProfileDir = path.join(LIVE_HOME_DIR, "browser-profile");
  const hasRealProfile = fs.existsSync(realProfileDir);
  if (hasRealProfile) {
    cloneBrowserProfile(realProfileDir, isolatedProfileDir);
  }
  process.env.GEMINI_ASSISTANT_HOME = LIVE_HOME_DIR;
  return {
    sourceHome: realHome,
    isolatedHome: LIVE_HOME_DIR,
    hasClonedProfile: hasRealProfile,
    cookiesPath: path.join(LIVE_HOME_DIR, "cookies.enc.json"),
    keyPath: path.join(LIVE_HOME_DIR, "master.key"),
    schemaCachePath: path.join(LIVE_HOME_DIR, "schema-cache.json"),
    overridesPath: path.join(LIVE_HOME_DIR, "schema-overrides.json"),
  };
}

async function runLayer(name, fn) {
  const t0 = Date.now();
  try {
    const data = await fn();
    return { layer: name, ok: true, durationMs: Date.now() - t0, data };
  } catch (err) {
    return {
      layer: name,
      ok: false,
      durationMs: Date.now() - t0,
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    };
  }
}

async function cmdLive(flags) {
  const ts = makeTimestampSlug();
  const accountIndex = flags.account ?? 0;
  const iso = setupIsolatedLiveHome();

  const cookieStore = new CookieStore(iso.cookiesPath, iso.keyPath);
  const http = new BrowserHttpClient(cookieStore);
  const schemaRegistry = new SchemaRegistry(iso.schemaCachePath, iso.overridesPath);

  const layers = [];
  let wiz = null;

  const cookieLayer = await runLayer("cookies", async () => {
    const summary = cookieStore.summarize();
    if (!summary.hasStore || !summary.hasPsid || !summary.hasSapisid) {
      throw new Error(
        `Missing required cookies (${summary.missingRecommended.join(", ")}) in ${iso.sourceHome}`,
      );
    }
    const rotation = await rotateGoogleCookies(cookieStore, http, {
      ifDueOnly: !flags.rotate,
    });
    return {
      totalCookies: summary.totalCookies,
      hasPsid: summary.hasPsid,
      hasPsidTs: summary.hasPsidTs,
      hasSapisid: summary.hasSapisid,
      rotation,
    };
  });
  layers.push(cookieLayer);

  if (cookieLayer.ok) {
    const bootstrapLayer = await runLayer("bootstrap", async () => {
      let recoveryTier = "none";
      let tier1Rotate = null;
      let tier2BrowserRefresh = null;

      try {
        wiz = await fetchWizBootstrap(http, accountIndex, {
          wizKeys: schemaRegistry.getWizKeys(),
          syncedBuildLabel: schemaRegistry.getSchema().buildLabel,
        });
      } catch (err) {
        if (!(err instanceof AuthRequiredError) || flags.noRecover) {
          throw err;
        }
        // Tier 1: force RotateCookies if initial check had ifDueOnly=true
        if (!flags.rotate) {
          tier1Rotate = await rotateGoogleCookies(cookieStore, http, {
            ifDueOnly: false,
          }).catch(() => null);
          try {
            wiz = await fetchWizBootstrap(http, accountIndex, {
              wizKeys: schemaRegistry.getWizKeys(),
              syncedBuildLabel: schemaRegistry.getSchema().buildLabel,
            });
            recoveryTier = "tier1_rotate";
          } catch (tier1Err) {
            if (!(tier1Err instanceof AuthRequiredError)) throw tier1Err;
          }
        }
        // Tier 2: silent headless refresh using cloned isolated browser-profile
        if (!wiz && iso.hasClonedProfile) {
          const refreshed = await refreshCookiesWithBrowserProfile({
            accountIndex,
          });
          tier2BrowserRefresh = {
            attempted: true,
            refreshedCount: refreshed?.length ?? 0,
          };
          if (refreshed && refreshed.length > 0) {
            await cookieStore.upsertManyLocked(refreshed);
            recoveryTier = "tier2_browser_profile";
            wiz = await fetchWizBootstrap(http, accountIndex, {
              wizKeys: schemaRegistry.getWizKeys(),
              syncedBuildLabel: schemaRegistry.getSchema().buildLabel,
            });
          } else {
            throw err;
          }
        } else if (!wiz) {
          throw err;
        }
      }

      return {
        buildLabel: wiz.buildLabel,
        locale: wiz.locale,
        bundleUrlCount: wiz.bundleUrls.length,
        hasAt: Boolean(wiz.at),
        hasFSid: Boolean(wiz.fSid),
        hasApiKey: Boolean(wiz.apiKey),
        hasServerToken: Boolean(wiz.serverToken),
        recoveryTier,
        ...(tier1Rotate ? { tier1Rotate } : {}),
        ...(tier2BrowserRefresh ? { tier2BrowserRefresh } : {}),
      };
    });
    layers.push(bootstrapLayer);
  }

  if (wiz) {
    const syncLayer = await runLayer("bundleSync", async () => {
      const schema = await schemaRegistry.syncForBootstrap(http, wiz, { force: true });
      return {
        source: schema.source,
        buildLabel: schema.buildLabel,
        rpcCount: Object.keys(schema.rpcids).length,
        processSessionPath: schema.processSessionPath,
      };
    });
    layers.push(syncLayer);

    if (syncLayer.ok) {
      const statusLayer = await runLayer("getUserStatus", async () => {
        const cap = await fetchUserStatusCapabilities(http, wiz, schemaRegistry);
        return {
          modesCount: cap.modes.length,
          unlockedModes: cap.modes.filter((m) => m.unlocked !== false).map((m) => m.name),
          policyParsed: cap.policyParsed,
          toolsCount: cap.tools.length,
        };
      });
      layers.push(statusLayer);

      const listLayer = await runLayer("listConversations", async () => {
        const res = await listRemoteConversations(http, wiz, schemaRegistry, { limit: 1 });
        return {
          returnedCount: res.conversations.length,
          hasNextCursor: Boolean(res.nextCursor),
        };
      });
      layers.push(listLayer);
    }
  }

  const allPassed = layers.every((l) => l.ok);
  const report = redactObject({
    generatedAt: new Date().toISOString(),
    accountIndex,
    isolatedHome: iso.isolatedHome,
    ok: allPassed,
    layers,
  });

  const reportPath = resolveProbeOutputPath(
    flags.out,
    REPORTS_DIR,
    `live-${ts}.json`,
  );
  writeJsonUtf8(reportPath, report);

  if (flags.json) {
    console.log(JSON.stringify({ reportPath, ...report }, null, 2));
  } else {
    console.log(`Live Read-Only Smoke Check (accountIndex=${accountIndex})`);
    for (const l of layers) {
      console.log(
        `  [${l.ok ? "PASS" : "FAIL"}] ${l.layer.padEnd(18)} (${l.durationMs} ms)${l.ok ? "" : ` -> ${l.error}`}`,
      );
    }
    console.log(`\nReport saved: ${reportPath}`);
  }

  if (!allPassed) {
    process.exitCode = 1;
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
    case "bundle":
      await cmdBundle(positionals[1], flags);
      break;
    case "har":
      await cmdHar(positionals[1], flags);
      break;
    case "live":
      await cmdLive(flags);
      break;
    default:
      throw new Error(`Unknown subcommand "${cmd}". Run with --help for usage.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

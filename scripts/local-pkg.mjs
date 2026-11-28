import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

function runNpm(args, options = {}) {
  const npmExecPath = process.env.npm_execpath;
  const stdio = options.capture ? ["ignore", "pipe", "inherit"] : "inherit";

  let result;
  if (npmExecPath && fs.existsSync(npmExecPath)) {
    result = spawnSync(process.execPath, [npmExecPath, ...args], {
      cwd: ROOT_DIR,
      encoding: "utf8",
      stdio,
    });
  } else if (process.platform === "win32") {
    const quotedArgs = args.map((arg) =>
      /[\s"&<>|^]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg,
    );
    result = spawnSync("cmd.exe", ["/d", "/s", "/c", `npm ${quotedArgs.join(" ")}`], {
      cwd: ROOT_DIR,
      encoding: "utf8",
      stdio,
    });
  } else {
    result = spawnSync("npm", args, {
      cwd: ROOT_DIR,
      encoding: "utf8",
      stdio,
    });
  }

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
  return result;
}

function readPackageJson() {
  const pkgPath = path.join(ROOT_DIR, "package.json");
  return JSON.parse(fs.readFileSync(pkgPath, "utf8"));
}

function cleanBuild() {
  const distDir = path.join(ROOT_DIR, "dist");
  console.log("Cleaning dist/...");
  fs.rmSync(distDir, { recursive: true, force: true });
  console.log("Building project...");
  runNpm(["run", "build"]);
}

function packTo(destDir) {
  const res = runNpm(["pack", "--json", "--pack-destination", destDir], {
    capture: true,
  });
  const parsed = JSON.parse(res.stdout.trim());
  const info = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!info || !info.filename) {
    throw new Error("Failed to parse `npm pack --json` output.");
  }
  return {
    ...info,
    tarballPath: path.join(destDir, info.filename),
  };
}

function getGlobalPrefix() {
  const res = runNpm(["prefix", "-g"], { capture: true });
  return res.stdout.trim();
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function cmdPack() {
  cleanBuild();
  const info = packTo(ROOT_DIR);
  console.log("");
  console.log(`Packed: ${info.tarballPath}`);
  console.log(`Size:   ${formatBytes(info.size)} (${info.entryCount} files)`);
  console.log(`Test globally with: npm install -g "${info.tarballPath}"`);
}

function cmdPublish() {
  const pkg = readPackageJson();
  cleanBuild();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-assistant-pack-"));
  try {
    console.log("Packing tarball...");
    const info = packTo(tmpDir);
    console.log(`Installing ${info.filename} globally...`);
    runNpm(["install", "-g", info.tarballPath]);

    const globalPrefix = getGlobalPrefix();
    const binNames =
      typeof pkg.bin === "string"
        ? [pkg.name]
        : Object.keys(pkg.bin ?? {});

    console.log("");
    console.log(`Published locally: ${pkg.name}@${pkg.version}`);
    console.log(`Global prefix:     ${globalPrefix}`);
    if (binNames.length > 0) {
      console.log(`Global commands:   ${binNames.join(", ")}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function cmdUninstall() {
  const pkg = readPackageJson();
  console.log(`Uninstalling global package ${pkg.name}...`);
  runNpm(["uninstall", "-g", pkg.name]);
  console.log(`Uninstalled ${pkg.name} from global npm prefix.`);
}

const command = process.argv[2];

switch (command) {
  case "pack":
    cmdPack();
    break;
  case "publish":
    cmdPublish();
    break;
  case "uninstall":
    cmdUninstall();
    break;
  default:
    console.error("Usage: node scripts/local-pkg.mjs <pack|publish|uninstall>");
    process.exit(1);
}

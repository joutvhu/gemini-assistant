import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let cachedPkgVersion: string | null = null;

export function getPackageVersion(): string {
  if (cachedPkgVersion) return cachedPkgVersion;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(dir, "package.json");
    if (fs.existsSync(candidate)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(candidate, "utf8")) as {
          name?: string;
          version?: string;
        };
        if (pkg.name === "gemini-assistant" && pkg.version) {
          cachedPkgVersion = pkg.version;
          return cachedPkgVersion;
        }
      } catch {
        // ignore malformed package.json and walk up
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  cachedPkgVersion = "0.0.0";
  return cachedPkgVersion;
}

export interface DesktopProfileInfo {
  installDir: string;
  appVersion: string;
  electronVersion?: string;
  chromiumMajor: string;
  userAgent: string;
  secChUa: string;
  secChUaFullVersion: string;
}

const DEFAULT_CHROME_MAJOR = "146";
const DEFAULT_CHROME_FULL = "146.0.7680.178";

export function getDataDir(): string {
  const override = process.env.GEMINI_ASSISTANT_HOME?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "gemini-assistant");
  }
  const xdg =
    process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(xdg, "gemini-assistant");
}

export function getCookiesPath(): string {
  return path.join(getDataDir(), "cookies.enc.json");
}

export function getMasterKeyPath(): string {
  return path.join(getDataDir(), "master.key");
}

export function getSchemaCachePath(): string {
  return path.join(getDataDir(), "schema-cache.json");
}

export function getSchemaOverridesPath(): string {
  const override = process.env.GEMINI_SCHEMA_OVERRIDES?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(getDataDir(), "schema-overrides.json");
}

export function getSessionsStorePath(accountIndex = 0): string {
  if (accountIndex > 0) {
    return path.join(getDataDir(), `sessions.u${accountIndex}.json`);
  }
  return path.join(getDataDir(), "sessions.json");
}

export function getBrowserProfileDir(): string {
  return path.join(getDataDir(), "browser-profile");
}

export function getLockDir(): string {
  return path.join(getDataDir(), "locks");
}

export function getImagesDir(): string {
  const override = process.env.GEMINI_IMAGES_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), "Pictures", "gemini");
}

export function getMusicDir(): string {
  const override = process.env.GEMINI_MUSIC_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), "Music", "gemini");
}

export function getVideosDir(): string {
  const override = process.env.GEMINI_VIDEOS_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), "Videos", "gemini");
}

function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

interface AsarNode {
  size?: number;
  offset?: string;
  unpacked?: boolean;
  files?: Record<string, AsarNode>;
}

/**
 * Reads a single small JSON file from an Electron ASAR archive without
 * loading the entire archive or shelling out.
 */
function readFileFromAsar(asarPath: string, targetLogicalPath: string): Buffer | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(asarPath, "r");
    const pre = Buffer.alloc(16);
    if (fs.readSync(fd, pre, 0, 16, 0) < 16) return null;
    const headerJsonLen = pre.readUInt32LE(12);
    if (headerJsonLen === 0 || headerJsonLen > 16 * 1024 * 1024) return null;

    const headerBuf = Buffer.alloc(headerJsonLen);
    if (fs.readSync(fd, headerBuf, 0, headerJsonLen, 16) < headerJsonLen) {
      return null;
    }
    const header = JSON.parse(headerBuf.toString("utf8")) as AsarNode;
    const parts = targetLogicalPath.split("/").filter(Boolean);
    let curr: AsarNode | undefined = header;
    for (const part of parts) {
      curr = curr?.files?.[part];
      if (!curr) return null;
    }
    if (typeof curr.size !== "number" || typeof curr.offset !== "string") {
      return null;
    }
    const headerPickSize = pre.readUInt32LE(4);
    const dataOffset = 8 + headerPickSize + Number.parseInt(curr.offset, 10);
    const out = Buffer.alloc(curr.size);
    const bytesRead = fs.readSync(fd, out, 0, curr.size, dataOffset);
    return bytesRead === curr.size ? out : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
  }
}

/**
 * Inspects the locally installed official Gemini Windows Desktop app
 * (%LOCALAPPDATA%\Google\Gemini\app-*\resources\app.asar) so our HTTP client
 * keeps User-Agent and client version aligned with the installed desktop app.
 */
export function readInstalledDesktopProfile(): DesktopProfileInfo | null {
  if (process.platform !== "win32") return null;
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const geminiRoot = path.join(localAppData, "Google", "Gemini");
  if (!fs.existsSync(geminiRoot)) return null;

  let dirs: string[];
  try {
    dirs = fs
      .readdirSync(geminiRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^app-\d+(\.\d+)+$/.test(d.name))
      .map((d) => d.name.slice(4))
      .sort(compareSemver);
  } catch {
    return null;
  }

  const latest = dirs.at(-1);
  if (!latest) return null;

  const installDir = path.join(geminiRoot, `app-${latest}`);
  const asarPath = path.join(installDir, "resources", "app.asar");
  if (!fs.existsSync(asarPath)) return null;

  let appVersion = latest;
  let electronVersion: string | undefined;
  const pkgBuf = readFileFromAsar(asarPath, "package.json");
  if (pkgBuf) {
    try {
      const pkg = JSON.parse(pkgBuf.toString("utf8")) as {
        version?: string;
        devDependencies?: { electron?: string };
      };
      if (pkg.version) appVersion = pkg.version;
      if (pkg.devDependencies?.electron) {
        electronVersion = pkg.devDependencies.electron.replace(/^[^\d]*/, "");
      }
    } catch {
      // keep folder version
    }
  }

  // Electron 42 bundles Chromium 146; default if unknown.
  const chromiumMajor = DEFAULT_CHROME_MAJOR;
  const chromiumFull = DEFAULT_CHROME_FULL;
  const userAgent =
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
    `(KHTML, like Gecko) Chrome/${chromiumFull} Safari/537.36 ` +
    `GeminiWindowsApp/${appVersion} (prod)`;

  return {
    installDir,
    appVersion,
    electronVersion,
    chromiumMajor,
    userAgent,
    secChUa: `"Chromium";v="${chromiumMajor}", "Not-A.Brand";v="24", "Google Chrome";v="${chromiumMajor}"`,
    secChUaFullVersion: `"${chromiumFull}"`,
  };
}

export function getDefaultBrowserProfile(): Pick<
  DesktopProfileInfo,
  "userAgent" | "secChUa" | "secChUaFullVersion" | "chromiumMajor"
> {
  const desktop = readInstalledDesktopProfile();
  if (desktop) {
    return {
      userAgent: desktop.userAgent,
      secChUa: desktop.secChUa,
      secChUaFullVersion: desktop.secChUaFullVersion,
      chromiumMajor: desktop.chromiumMajor,
    };
  }
  return {
    chromiumMajor: DEFAULT_CHROME_MAJOR,
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${DEFAULT_CHROME_FULL} Safari/537.36`,
    secChUa: `"Chromium";v="${DEFAULT_CHROME_MAJOR}", "Not-A.Brand";v="24", "Google Chrome";v="${DEFAULT_CHROME_MAJOR}"`,
    secChUaFullVersion: `"${DEFAULT_CHROME_FULL}"`,
  };
}

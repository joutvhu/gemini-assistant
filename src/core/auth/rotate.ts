import { BrowserHttpClient } from "../transport/http-client.js";
import { withFileLock } from "../transport/lock.js";
import { CookieStore } from "./cookie-store.js";

export interface RotateResult {
  rotated: boolean;
  status: number;
  updatedCookieNames: string[];
}

const PROACTIVE_ROTATE_INTERVAL_MS = 9 * 60 * 1000;
const RTS_REFRESH_LEAD_SEC = 60;

/**
 * Returns true when the stored session has master cookies (`__Secure-1PSID` +
 * `SAPISID`) and either `__Secure-1PSIDRTS` (10-minute Google rotation token)
 * is missing/expiring within 60s or the cookie store hasn't been updated in >9m.
 */
export function shouldProactivelyRotate(
  cookies: CookieStore,
  nowMs = Date.now(),
): boolean {
  const summary = cookies.summarize();
  if (!summary.hasPsid || !summary.hasSapisid) return false;

  const rts = cookies.getCookieEntry("__Secure-1PSIDRTS");
  if (rts?.expires && rts.expires > 0) {
    const nowSec = Math.floor(nowMs / 1000);
    return rts.expires - nowSec <= RTS_REFRESH_LEAD_SEC;
  }

  const mtimeMs = cookies.getFileMtimeMs();
  if (mtimeMs > 0) {
    return nowMs - mtimeMs >= PROACTIVE_ROTATE_INTERVAL_MS;
  }
  return false;
}

/**
 * Calls Google's cookie rotation endpoint (observed in HAR:
 * POST https://accounts.google.com/RotateCookies with body `[658,"0"]`)
 * under an exclusive file lock to keep `__Secure-1PSIDTS` fresh across
 * concurrent agent invocations.
 */
export async function rotateGoogleCookies(
  cookies: CookieStore,
  http: BrowserHttpClient,
  options: { ifDueOnly?: boolean } = {},
): Promise<RotateResult> {
  return withFileLock("rotate-cookies", async () => {
    cookies.reload();
    if (options.ifDueOnly && !shouldProactivelyRotate(cookies)) {
      return {
        rotated: false,
        status: 200,
        updatedCookieNames: [],
      };
    }

    const res = await http.request("https://accounts.google.com/RotateCookies", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://accounts.google.com",
        referer:
          "https://accounts.google.com/RotateCookiesPage?og_pid=658&rot=3&origin=https%3A%2F%2Fgemini.google.com&exp_id=0",
      },
      body: JSON.stringify([658, "0"]),
      timeoutMs: 15_000,
    });
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    const updatedCookieNames = setCookies
      .map((s) => s.split("=")[0]?.trim())
      .filter((s): s is string => Boolean(s));

    // Consume/dispose body cleanly
    await res.text().catch(() => {});

    return {
      rotated: res.ok,
      status: res.status,
      updatedCookieNames,
    };
  });
}

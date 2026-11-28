import { BrowserHttpClient } from "../transport/http-client.js";
import { withFileLock } from "../transport/lock.js";
import { CookieStore } from "./cookie-store.js";

export interface RotateResult {
  rotated: boolean;
  status: number;
  updatedCookieNames: string[];
}

/**
 * Calls Google's cookie rotation endpoint (observed in HAR:
 * POST https://accounts.google.com/RotateCookies with body `[658,"..."]`)
 * under an exclusive file lock to keep `__Secure-1PSIDTS` fresh across
 * concurrent agent invocations.
 */
export async function rotateGoogleCookies(
  cookies: CookieStore,
  http: BrowserHttpClient,
): Promise<RotateResult> {
  return withFileLock("rotate-cookies", async () => {
    cookies.reload();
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

    return {
      rotated: res.ok,
      status: res.status,
      updatedCookieNames,
    };
  });
}

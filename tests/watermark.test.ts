import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import {
  BrowserHttpClient,
  CookieStore,
  detectWatermark,
  downloadGeminiImage,
  getWatermarkShape,
  removeWatermark,
} from "../dist/index.js";

const FIXTURE_PATH = path.resolve(
  "..",
  "gemini-webapi-mcp",
  "tests",
  "fixtures",
  "busy_corner_1280.png",
);

function createSyntheticGradientPng(width: number, height: number): PNG {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const wave =
        110 +
        35 * Math.sin(x / 47) +
        30 * Math.cos(y / 53) +
        ((x * 13 + y * 7) % 11);
      png.data[idx] = Math.max(0, Math.min(255, Math.round(wave)));
      png.data[idx + 1] = Math.max(0, Math.min(255, Math.round(wave * 0.9)));
      png.data[idx + 2] = Math.max(0, Math.min(255, Math.round(wave * 0.8)));
      png.data[idx + 3] = 255;
    }
  }
  return png;
}

function blendFourPointSparkle(
  png: PNG,
  logoSize: 48 | 96,
  margin: number,
  opacity: number,
): void {
  const shapeArr = getWatermarkShape(logoSize);
  const x0 = png.width - margin - logoSize;
  const y0 = png.height - margin - logoSize;
  for (let y = 0; y < logoSize; y += 1) {
    for (let x = 0; x < logoSize; x += 1) {
      const shape = shapeArr[y * logoSize + x] ?? 0;
      if (shape <= 0) continue;
      const alpha = shape * opacity;
      const idx = ((y0 + y) * png.width + (x0 + x)) * 4;
      for (let c = 0; c < 3; c += 1) {
        const orig = png.data[idx + c]!;
        png.data[idx + c] = Math.round(orig * (1 - alpha) + 255 * alpha);
      }
    }
  }
}

test("detectWatermark and removeWatermark leave clean PNGs untouched (no false positive)", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-wm-clean-"));
  const cleanPath = path.join(tmpDir, "clean.png");
  try {
    const png = createSyntheticGradientPng(1024, 1024);
    const originalBuf = PNG.sync.write(png);
    fs.writeFileSync(cleanPath, originalBuf);

    const det = await detectWatermark(cleanPath);
    assert.equal(det.detected, false);

    const res = await removeWatermark(cleanPath, cleanPath);
    assert.equal(res.removed, false);
    assert.equal(res.appliedAnchors.length, 0);
    assert.deepEqual(fs.readFileSync(cleanPath), originalBuf);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("removeWatermark cleans synthetic 1x (48px) and 2x (96px) sparkles cleanly with upscaled hints", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-wm-synth-"));
  try {
    for (const cfg of [
      { width: 640, height: 640, logoSize: 48 as const, margin: 32, upscaled: false },
      { width: 1280, height: 1280, logoSize: 96 as const, margin: 64, upscaled: true },
    ]) {
      const p = path.join(tmpDir, `wm_${cfg.logoSize}.png`);
      const png = createSyntheticGradientPng(cfg.width, cfg.height);
      blendFourPointSparkle(png, cfg.logoSize, cfg.margin, 0.5);
      fs.writeFileSync(p, PNG.sync.write(png));

      const det = await detectWatermark(p, { upscaled: cfg.upscaled });
      assert.equal(det.detected, true);
      assert.equal(det.bestMatch?.logoSize, cfg.logoSize);
      assert.equal(det.bestMatch?.margin, cfg.margin);

      const rem = await removeWatermark(p, p, { upscaled: cfg.upscaled });
      assert.equal(rem.removed, true);
      assert.equal(rem.appliedAnchors.length, 1);
      assert.equal(rem.appliedAnchors[0]?.logoSize, cfg.logoSize);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("downloadGeminiImage follows 302 + ?alr=yes text/plain redirects, rejects HTML, and cleans watermark", async () => {
  const png = createSyntheticGradientPng(640, 640);
  blendFourPointSparkle(png, 48, 32, 0.5);
  const pngBytes = PNG.sync.write(png);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-dl-test-"));

  const server = http.createServer((req, res) => {
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    if (req.url === "/gg-dl/img=s0?alr=yes") {
      res.writeHead(302, { Location: "/rd-gg-dl/step2" });
      res.end();
      return;
    }
    if (req.url === "/rd-gg-dl/step2") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`http://127.0.0.1:${port}/rd-gg-dl/final`);
      return;
    }
    if (req.url === "/rd-gg-dl/final") {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(pngBytes);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<html>not an image</html>");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const store = new CookieStore(
    path.join(tmpDir, "cookies.json"),
    path.join(tmpDir, "master.key"),
  );
  const httpClient = new BrowserHttpClient(store);

  try {
    const outPath = path.join(tmpDir, "out.png");
    const dl = await downloadGeminiImage(
      httpClient,
      `http://127.0.0.1:${port}/gg-dl/img=s0?alr=yes`,
      outPath,
      { upscaled2x: false, removeWatermark: true },
    );
    assert.equal(dl.localPath, path.resolve(outPath));
    assert.equal(dl.width, 640);
    assert.equal(dl.height, 640);
    assert.equal(dl.watermarkRemoved, true);
    assert.equal(dl.byteSize, fs.statSync(outPath).size);

    await assert.rejects(
      () =>
        downloadGeminiImage(
          httpClient,
          `http://127.0.0.1:${port}/bad-html`,
          path.join(tmpDir, "bad.png"),
        ),
      /returned HTML/,
    );
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("detectWatermark and removeWatermark clean busy_corner_1280.png idempotently", async (t) => {
  if (!fs.existsSync(FIXTURE_PATH)) {
    t.skip(`Fixture not present at ${FIXTURE_PATH}`);
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gem-wm-test-"));
  const outPath = path.join(tmpDir, "cleaned.png");
  try {
    const before = await detectWatermark(FIXTURE_PATH);
    assert.equal(before.detected, true);
    assert.equal(before.bestMatch?.logoSize, 96);
    assert.equal(before.bestMatch?.margin, 64);

    const res = await removeWatermark(FIXTURE_PATH, outPath);
    assert.equal(res.removed, true);
    assert.equal(res.revertedAnchors.length, 0);
    assert.equal(res.appliedAnchors.length, 1);
    assert.ok((res.appliedAnchors[0]!.afterCorr ?? 1) < 0.2);

    const after = await detectWatermark(outPath);
    assert.equal(after.detected, false);

    const secondPass = await removeWatermark(outPath, outPath);
    assert.equal(secondPass.removed, false);
    assert.equal(secondPass.appliedAnchors.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { detectWatermark, removeWatermark } from "../dist/index.js";

const FIXTURE_PATH = path.resolve(
  "..",
  "gemini-webapi-mcp",
  "tests",
  "fixtures",
  "busy_corner_1280.png",
);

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

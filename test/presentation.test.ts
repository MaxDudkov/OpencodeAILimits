import assert from "node:assert/strict";
import { test } from "node:test";
import { resetLabel, usageBar, windowLabel } from "../src/presentation.ts";

test("bar shows the used proportion with semantic severity and bounded width", () => {
  assert.deepEqual(usageBar(75), {
    filled: "█".repeat(12),
    empty: "░".repeat(4),
    color: "warning",
  });
  assert.equal(usageBar(69).color, "success");
  assert.equal(usageBar(90).color, "error");
  assert.equal(usageBar(-1).filled, "");
  assert.equal(usageBar(105).filled.length, 16);
});

test("labels use reported durations and count down to absolute reset time", () => {
  assert.equal(windowLabel(18_000), "5 hours");
  assert.equal(windowLabel(604_800), "Week");
  assert.equal(windowLabel(5_400), "90 minutes");
  assert.equal(resetLabel(4_800, 0), "Resets in 1h 20m");
  assert.equal(resetLabel(288_000, 0), "Resets in 3d 8h");
  assert.equal(resetLabel(100, 99_500), "Resets in 1s");
  assert.equal(resetLabel(100, 100_000), "Reset due");
});

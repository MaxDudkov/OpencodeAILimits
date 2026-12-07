import assert from "node:assert/strict";
import { test } from "node:test";
import { resetLabel, updatedLabel, usageBar, windowLabel } from "../src/presentation.ts";

test("bar shows remaining quota with semantic severity and bounded width", () => {
  assert.deepEqual(usageBar(75), {
    filled: "█".repeat(4),
    empty: "░".repeat(12),
    color: "warning",
    remaining: 25,
  });
  assert.equal(usageBar(69).color, "success");
  assert.equal(usageBar(70).color, "warning");
  assert.equal(usageBar(89).color, "warning");
  assert.equal(usageBar(90).color, "error");
  assert.equal(usageBar(0).remaining, 100);
  assert.equal(usageBar(0).filled.length, 16);
  assert.equal(usageBar(100).remaining, 0);
  assert.equal(usageBar(100).filled, "");
  assert.equal(usageBar(-1).filled.length, 16);
  assert.equal(usageBar(105).filled, "");
  assert.equal(usageBar(69.9).remaining, 30.1);
  assert.equal(usageBar(69.9).color, "success");
  assert.equal(usageBar(89.9).remaining, 10.1);
  assert.equal(usageBar(89.9).color, "warning");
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

test("update label uses the local 24-hour clock with zero padding", () => {
  assert.equal(updatedLabel(new Date(2026, 0, 15, 0, 2, 3).getTime()), "Updated at 00:02:03");
  assert.equal(updatedLabel(new Date(2026, 0, 15, 19, 8, 1).getTime()), "Updated at 19:08:01");
});

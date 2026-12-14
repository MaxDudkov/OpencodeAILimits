import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accountHeaderLayout,
  resetLabel,
  updatedLabel,
  usageBar,
  windowLabel,
} from "../src/presentation.ts";

test("compact account header reserves room for the name, arrows and marker before chrome", () => {
  const header = {
    label: "Personal account with a long name",
    active: true,
    canNavigate: true,
    position: "1/2",
  };
  for (const width of [12, 16, 18]) {
    assert.deepEqual(accountHeaderLayout(width, header), {
      gap: width === 12 ? 0 : 1,
      prefix: false,
      position: false,
    });
  }
  assert.deepEqual(accountHeaderLayout(21, header), {
    gap: 1,
    prefix: true,
    position: false,
  });
  assert.deepEqual(accountHeaderLayout(32, header), {
    gap: 1,
    prefix: true,
    position: true,
  });
  assert.deepEqual(accountHeaderLayout(5, header), {
    gap: 0,
    prefix: false,
    position: false,
  });
});

test("account heading measures CJK, combining marks, emoji ZWJ and flags in terminal cells", () => {
  for (const [label, cells] of [
    ["東京", 4],
    ["e\u0301", 1],
    ["👩‍💻", 2],
    ["🇯🇵", 2],
  ] as const) {
    const header = { label, active: true, canNavigate: true, position: "1/2" };
    const prefixFits = 3 + 3 + cells + 6 + 1;
    assert.deepEqual(accountHeaderLayout(3 + 3 + cells - 1, header), {
      gap: 0,
      prefix: false,
      position: false,
    });
    assert.equal(accountHeaderLayout(prefixFits - 1, header).prefix, false);
    assert.equal(accountHeaderLayout(prefixFits, header).prefix, true);
    assert.equal(accountHeaderLayout(prefixFits + 4, header).position, true);
  }
});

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

test("positive remaining quota always keeps a visible segment", () => {
  for (const used of [97, 99, 99.9, 99.99]) {
    const bar = usageBar(used);
    assert.equal(bar.filled, "█");
    assert.equal(bar.empty.length, 15);
    assert.equal(bar.color, "error");
  }
  assert.equal(usageBar(100).filled, "");
  for (let used = 0; used <= 100; used++) {
    const bar = usageBar(used);
    assert.equal(bar.filled.length + bar.empty.length, 16);
    assert.equal(bar.filled.length === 0, used === 100);
  }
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

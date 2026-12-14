import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchQuota, parseQuota } from "../src/quota.ts";

const primary = {
  used_percent: 75,
  limit_window_seconds: 18_000,
  reset_at: 2_000_000_000,
};
const secondary = {
  used_percent: 0,
  limit_window_seconds: 604_800,
  reset_at: 2_000_604_800,
};
const expected = { usedPercent: 75, durationSeconds: 18_000, resetsAt: 2_000_000_000 };

test("maps primary, secondary, and named additional quota windows without copying the response", () => {
  assert.deepEqual(
    parseQuota({
      rate_limit: { primary_window: primary, secondary_window: secondary },
      additional_rate_limits: [
        { limit_name: " Extra\nwindow ", rate_limit: { secondary_window: primary } },
      ],
      extra_field: "must not cross RPC",
    }),
    [
      expected,
      { usedPercent: 0, durationSeconds: 604_800, resetsAt: 2_000_604_800 },
      { ...expected, group: "Extra window" },
    ],
  );
});

test("absent or malformed windows never become zero usage", () => {
  for (const window of [
    null,
    [],
    {},
    { ...primary, used_percent: "0" },
    { ...primary, used_percent: -1 },
    { ...primary, used_percent: 101 },
    { ...primary, used_percent: NaN },
    { ...primary, limit_window_seconds: 0 },
    { ...primary, reset_at: Infinity },
  ]) {
    assert.deepEqual(parseQuota({ rate_limit: { primary_window: window } }), []);
  }
  assert.deepEqual(parseQuota({ rate_limit: null }), []);
  assert.deepEqual(parseQuota({ rate_limit: { primary_window: {}, secondary_window: primary } }), [
    expected,
  ]);
});

test("uses a fixed GET with optional account routing, and never follows redirects", async () => {
  const signal = new AbortController().signal;
  for (const account of ["fixture-workspace", undefined]) {
    const result = await fetchQuota("fixture-placeholder", account, signal, async (url, init) => {
      assert.equal(url, "https://chatgpt.com/backend-api/wham/usage");
      assert.equal(init?.method, "GET");
      assert.equal(init?.redirect, "error");
      assert.equal(init?.cache, "no-store");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), "Bearer fixture-placeholder");
      assert.equal(headers.get("chatgpt-account-id"), account ?? null);
      return Response.json({ rate_limit: { primary_window: primary } });
    });
    assert.deepEqual(result, { status: "ready", windows: [expected] });
  }
});

test("HTTP failures return safe reasons without reading response bodies", async () => {
  for (const [status, reason] of [
    [400, "unknown"],
    [401, "auth-rejected"],
    [403, "access-denied"],
    [429, "rate-limited"],
    [499, "unknown"],
    [503, "upstream"],
  ] as const) {
    let cancelled = false;
    const body = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    assert.deepEqual(
      await fetchQuota("fixture-placeholder", undefined, new AbortController().signal, async () => {
        return new Response(body, { status });
      }),
      { status: "unavailable", reason },
    );
    assert.equal(cancelled, true);
    assert.equal(body.locked, false);
  }
});

test("malformed JSON and responses without a valid window are invalid responses", async () => {
  for (const body of ["synthetic malformed body", '{"rate_limit":null}']) {
    assert.deepEqual(
      await fetchQuota("fixture-placeholder", undefined, new AbortController().signal, async () => {
        return new Response(body);
      }),
      { status: "unavailable", reason: "invalid-response" },
    );
  }
});

test("only identifiable transport failures are reported as network errors", async () => {
  const cause = Object.assign(new Error("fixture detail"), { code: "ECONNRESET" });
  for (const [error, reason] of [
    [cause, "network"],
    [new TypeError("fetch failed", { cause }), "network"],
    [new TypeError("fixture redirect failure"), "unknown"],
    [new Error("fixture exception"), "unknown"],
  ]) {
    assert.deepEqual(
      await fetchQuota("fixture-placeholder", undefined, new AbortController().signal, async () => {
        throw error;
      }),
      { status: "unavailable", reason },
    );
  }
});

test("bounds the request through body reads and respects caller cancellation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const request: typeof fetch = async (_url, init) =>
    ({
      ok: true,
      json: () => {
        const signal = init?.signal;
        assert.ok(signal);
        return new Promise((_resolve, reject) => {
          if (signal.aborted) return reject(signal.reason);
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    }) as Response;

  const caller = new AbortController();
  const pending = fetchQuota("fixture-placeholder", undefined, caller.signal, request);
  caller.abort();
  await assert.rejects(pending, { name: "AbortError" });

  const timed = fetchQuota(
    "fixture-placeholder",
    undefined,
    new AbortController().signal,
    request,
    10,
  );
  await Promise.resolve();
  t.mock.timers.tick(10);
  assert.deepEqual(await timed, { status: "unavailable", reason: "timeout" });
});

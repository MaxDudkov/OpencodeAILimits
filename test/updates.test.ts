import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { OpenCode } from "@opencode/client";
import { OpenAILimits, type AccountList, type Snapshot } from "../src/rpc.ts";
import { startUsageUpdates, type ViewState } from "../src/updates.ts";

type Data = Parameters<typeof startUsageUpdates>[0];
type Event = Parameters<Parameters<Data["on"]>[1]>[0];
const a = { id: "fixture-a", label: "Example A" };
const b = { id: "fixture-b", label: "Example B" };
const key = { id: "fixture-key", label: "Example key" };
const list = (active = a, accounts = [a, b]): AccountList => ({
  status: "ready",
  active,
  accounts,
});
const ready = (usedPercent: number): Snapshot => ({
  status: "ready",
  label: "Fixture quota",
  windows: [{ durationSeconds: 18_000, resetsAt: 2_000_000_000, usedPercent }],
});
const gap = { type: "rpc.unavailable", message: "RPC is unavailable: openai-limits" };
const nativeError = (message: string) =>
  Object.assign(new Error(message), { name: "Error", _tag: "Error" });
const clientError = (reason: string, cause?: unknown) =>
  Object.assign(new Error("synthetic diagnostic", { cause }), { name: "ClientError", reason });
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function harness(t: TestContext) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000 });
  const schedulerNow = Date.now.bind(Date);
  let wallOffset = 0;
  t.mock.method(performance, "now", () => schedulerNow() - 1_000);
  t.mock.method(Date, "now", () => schedulerNow() + wallOffset);
  let state: ViewState | undefined;
  const handlers = new Map<string, (event: Event) => void>();
  const data: Data = {
    on(name, handler) {
      handlers.set(name, handler as (event: Event) => void);
      return () => handlers.delete(name);
    },
  };
  const lists: {
    signal: AbortSignal;
    result: ReturnType<typeof Promise.withResolvers<AccountList>>;
  }[] = [];
  const usages: {
    id: string;
    signal: AbortSignal;
    result: ReturnType<typeof Promise.withResolvers<Snapshot>>;
  }[] = [];
  let ticks = 0;
  const viewer = startUsageUpdates(
    data,
    (signal) => {
      const result = Promise.withResolvers<AccountList>();
      lists.push({ signal, result });
      return result.promise;
    },
    (id, signal) => {
      const result = Promise.withResolvers<Snapshot>();
      usages.push({ id, signal, result });
      return result.promise;
    },
    (next) => (state = next),
    () => ticks++,
  );
  t.after(viewer.stop);
  return {
    ...viewer,
    state: () => state,
    updatedAt: () => (state?.status === "ready" ? state.updatedAt : undefined),
    lists,
    usages,
    handlers,
    ticks: () => ticks,
    adjustWallClock(ms: number) {
      wallOffset += ms;
    },
    async listed(next = list()) {
      lists.at(-1)!.result.resolve(next);
      await flush();
    },
    async used(next = ready(75)) {
      usages.at(-1)!.result.resolve(next);
      await flush();
    },
    async rejectAccounts(error: unknown) {
      lists.at(-1)!.result.reject(error);
      await flush();
    },
    async rejectUsage(error: unknown) {
      usages.at(-1)!.result.reject(error);
      await flush();
    },
    emit(type: "credential.switched" | "credential.updated", integrationID = "openai") {
      handlers.get(type)?.({
        type,
        id: "fixture-event",
        created: 0,
        data: { integrationID, credentialID: b.id },
      });
    },
    reconnect() {
      handlers.get("server.connected")?.({
        type: "server.connected",
        id: "fixture-event",
        data: {},
      });
    },
  };
}

test("mounts on authoritative active and wraps in either direction without changing it", async (t) => {
  const h = harness(t);
  assert.deepEqual(h.state(), { status: "loading" });
  assert.equal(h.usages.length, 0);
  await h.listed(list(b));
  assert.deepEqual(h.state()?.header, {
    label: b.label,
    active: true,
    position: "2/2",
    canNavigate: true,
  });
  await h.used();
  assert.equal(h.updatedAt(), 1_000);
  h.navigate(1);
  assert.deepEqual(h.state(), {
    status: "loading",
    header: { label: a.label, active: false, position: "1/2", canNavigate: true },
  });
  h.navigate(-1);
  assert.equal(h.state()?.header?.active, true);
  assert.deepEqual(
    h.usages.map(({ id }) => id),
    [b.id, a.id, b.id],
  );
  assert.equal(h.lists.length, 1);
});

test("does not promote saved OAuth when active is a key or absent, but permits explicit viewing", async (t) => {
  const h = harness(t);
  await h.listed(list(key, [b]));
  assert.equal(h.state()?.status, "no-subscription");
  assert.equal(h.state()?.header?.label, key.label);
  assert.equal(h.state()?.header?.canNavigate, true);
  t.mock.timers.tick(60_000);
  assert.equal(h.usages.length, 0);
  h.navigate(-1);
  await h.used();
  assert.equal(h.usages[0].id, b.id);
  assert.equal(h.state()?.header?.active, false);
  assert.equal(h.state()?.header?.canNavigate, false);
  h.navigate(1);
  assert.equal(h.usages.length, 1);

  h.reconnect();
  await h.listed({ status: "ready", accounts: [b] });
  assert.equal(h.state()?.status, "no-subscription");
  assert.equal(h.state()?.header?.active, false);
  assert.equal(h.usages.length, 1);
});

test("keeps the viewed ID on rename and falls back to actual active on removal", async (t) => {
  const h = harness(t);
  await h.listed();
  h.navigate(1);
  await h.used();
  h.emit("credential.updated", "fixture-other-provider");
  assert.equal(h.lists.length, 1);

  h.emit("credential.updated");
  await h.listed(list(a, [a, { ...b, label: "Renamed" }]));
  assert.equal(h.usages.at(-1)?.id, b.id);
  assert.equal(h.state()?.header?.label, "Renamed");
  assert.equal(h.state()?.header?.active, false);

  h.emit("credential.updated");
  await h.listed(list(a, [a]));
  assert.equal(h.usages.at(-1)?.id, a.id);
  assert.equal(h.state()?.header?.active, true);
  assert.equal(h.state()?.header?.canNavigate, false);
});

test("reconnect and real OpenAI switches reset the view and ignore stale account lists", async (t) => {
  const h = harness(t);
  await h.listed();
  h.navigate(1);
  await h.used();
  h.emit("credential.switched", "fixture-other-provider");
  assert.equal(h.lists.length, 1);
  assert.equal(h.state()?.header?.label, b.label);

  h.emit("credential.updated");
  const stale = h.lists.at(-1)!;
  h.reconnect();
  assert.deepEqual(h.state(), { status: "loading" });
  await h.listed();
  assert.equal(stale.signal.aborted, true);
  stale.result.resolve(list(b));
  await Promise.resolve();
  assert.equal(h.usages.at(-1)?.id, a.id);

  h.emit("credential.switched");
  await h.listed(list(b));
  assert.equal(h.usages.at(-1)?.id, b.id);
  assert.equal(h.state()?.header?.active, true);
});

test("discards late A–B–A quota results, even when cancellation is ignored", async (t) => {
  const h = harness(t);
  await h.listed();
  h.navigate(1);
  h.navigate(-1);
  assert.equal(h.usages[0].signal.aborted, true);
  assert.equal(h.usages[1].signal.aborted, true);
  t.mock.timers.tick(1_000);
  await h.used(ready(15));
  const latest = h.state();
  assert.equal(h.updatedAt(), 2_000);
  h.usages[0].result.resolve(ready(5));
  h.usages[1].result.resolve(ready(99));
  await flush();
  assert.equal(h.state(), latest);
});

test("polls only the visible quota a minute after navigation, then stops all work on disposal", async (t) => {
  const h = harness(t);
  await h.listed();
  await h.used();
  t.mock.timers.tick(45_000);
  h.navigate(1);
  await h.used();
  assert.equal(h.updatedAt(), 46_000);
  t.mock.timers.tick(59_000);
  assert.deepEqual(
    h.usages.map(({ id }) => id),
    [a.id, b.id],
  );
  t.mock.timers.tick(1_000);
  assert.deepEqual(
    h.usages.map(({ id }) => id),
    [a.id, b.id, b.id],
  );
  assert.ok(h.ticks() > 0);
  await h.rejectUsage(new Error("synthetic transport failure"));
  assert.equal(h.state()?.status, "unavailable");
  assert.equal(h.updatedAt(), undefined);
  assert.equal(h.state()?.header?.label, b.label);

  t.mock.timers.tick(60_000);
  h.stop();
  assert.equal(h.handlers.size, 0);
  assert.equal(h.usages[3].signal.aborted, true);
  const last = h.state();
  const ticks = h.ticks();
  h.usages[3].result.resolve(ready(90));
  h.navigate(-1);
  t.mock.timers.tick(60_000);
  await Promise.resolve();
  assert.equal(h.lists.length, 1);
  assert.equal(h.usages.length, 4);
  assert.equal(h.state(), last);
  assert.equal(h.ticks(), ticks);
});

test("retries a failed account list and ignores a list that finishes after disposal", async (t) => {
  const h = harness(t);
  await h.listed({ status: "unavailable", reason: "unknown" });
  assert.equal(h.state()?.status, "unavailable");
  t.mock.timers.tick(60_000);
  assert.equal(h.lists.length, 2);
  h.stop();
  assert.equal(h.lists[1].signal.aborted, true);
  await h.listed();
  assert.equal(h.usages.length, 0);
  assert.equal(h.state()?.status, "loading");
});

test("the actual Promise RPC client surfaces the typed HTTP 400 registration failure", async (t) => {
  const rpc = OpenCode.make({
    baseUrl: "http://fixture.invalid",
    fetch: async () => Response.json({ _tag: "RpcError", ...gap }, { status: 400 }),
  }).rpc(OpenAILimits);
  const h = harness(t);
  const error = await rpc.accounts({}).catch((error: unknown) => error);
  assert.deepEqual(error, gap);
  await h.rejectAccounts(error);
  assert.deepEqual(h.state(), { status: "reloading" });
  t.mock.timers.tick(99);
  assert.equal(h.lists.length, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(h.lists.length, 2);
  await h.listed();
  assert.equal(h.usages.length, 1);
});

test("cold usage recognizes the native bridge's exact error and success gets a fresh timestamp", async (t) => {
  const h = harness(t);
  await h.listed();
  await h.rejectUsage(nativeError(gap.message));
  assert.equal(h.state()?.status, "reloading");
  assert.equal(h.updatedAt(), undefined);
  t.mock.timers.tick(100);
  await flush();
  assert.deepEqual(
    h.usages.map(({ id }) => id),
    [a.id, a.id],
  );
  await h.used();
  assert.equal(h.state()?.status, "ready");
  assert.equal(h.updatedAt(), 1_100);
  t.mock.timers.tick(59_899);
  assert.equal(h.usages.length, 2);
  t.mock.timers.tick(1);
  assert.equal(h.usages.length, 3);
});

for (const method of ["accounts", "usage"] as const) {
  test(`${method} makes at most four attempts, after 100/300/1000 ms`, async (t) => {
    const h = harness(t);
    if (method === "usage") await h.listed();
    const calls = method === "accounts" ? h.lists : h.usages;
    const reject = method === "accounts" ? h.rejectAccounts : h.rejectUsage;
    const signal = calls[0].signal;
    for (const [i, delay] of [100, 300, 1_000].entries()) {
      await reject(gap);
      assert.equal(h.state()?.status, "reloading");
      t.mock.timers.tick(delay - 1);
      assert.equal(calls.length, i + 1);
      t.mock.timers.tick(1);
      await flush();
      assert.equal(calls.length, i + 2);
      assert.equal(calls.at(-1)?.signal, signal);
    }
    await reject(gap);
    assert.deepEqual(h.state(), {
      status: "unavailable",
      reason: "rpc-unavailable",
      ...(method === "usage" ? { header: h.state()?.header } : {}),
    });
    t.mock.timers.tick(5_000);
    assert.equal(calls.length, 4);
  });
}

test("usage ignores permanent errors and near matches with no rapid retry", async (t) => {
  const h = harness(t);
  await h.listed();
  for (const [error, reason] of [
    [clientError("UnexpectedStatus", { status: 499 }), "cancelled"],
    [new DOMException("fixture", "AbortError"), "cancelled"],
    [clientError("UnexpectedStatus", { status: 400 }), "unknown"],
    [clientError("UnexpectedStatus", { status: 500 }), "unknown"],
    [clientError("Transport", new DOMException("fixture", "TimeoutError")), "timeout"],
    [clientError("Transport", new Error("transport without technical evidence")), "unknown"],
    [
      clientError("Transport", Object.assign(new Error("fixture"), { code: "ENOTFOUND" })),
      "network",
    ],
    [{ _tag: "UnauthorizedError", message: "fixture diagnostic" }, "auth-rejected"],
    [clientError("UnexpectedStatus", { status: 403 }), "access-denied"],
    [clientError("UnexpectedStatus", { status: 429 }), "rate-limited"],
    [{ type: "rpc.invalid_input", message: gap.message }, "rpc-invalid-request"],
    [{ type: "rpc.method_not_found", message: "fixture diagnostic" }, "rpc-invalid-request"],
    [{ type: "rpc.invalid_output", message: "fixture diagnostic" }, "invalid-response"],
    [nativeError("Unknown RPC method: openai-limits.usage"), "rpc-invalid-request"],
    [nativeError(`prefix ${gap.message}`), "unknown"],
    [nativeError(`${gap.message}-other`), "unknown"],
    [new Error(gap.message), "unknown"],
    [gap.message, "unknown"],
  ] as const) {
    const count = h.usages.length;
    await h.rejectUsage(error);
    assert.deepEqual(h.state(), {
      status: "unavailable",
      reason,
      header: h.state()?.header,
    });
    t.mock.timers.tick(2_000);
    assert.equal(h.usages.length, count);
    h.navigate(1);
  }
  for (const next of [
    { status: "no-subscription" },
    { status: "unavailable", reason: "unsupported-login" },
    { status: "unavailable", reason: "rate-limited" },
    { status: "unavailable", reason: "rpc-unavailable" },
    { status: "ready", windows: [{ usedPercent: "malformed" }] },
    null,
  ]) {
    const count = h.usages.length;
    await h.used(next as Snapshot);
    if (next === null || next.status === "ready" || next.reason === "rpc-unavailable") {
      assert.deepEqual(h.state(), {
        status: "unavailable",
        reason: "invalid-response",
        header: h.state()?.header,
      });
    } else {
      assert.deepEqual(h.state(), { ...next, header: h.state()?.header });
    }
    t.mock.timers.tick(2_000);
    assert.equal(h.usages.length, count);
    h.navigate(1);
  }
});

test("waiting retries are cancelled on account ABA, reconnect, credential update and unload", async (t) => {
  const h = harness(t);
  await h.listed();
  const oldA = h.usages[0].signal;
  await h.rejectUsage(gap);
  h.navigate(1);
  await h.rejectUsage(gap);
  h.navigate(-1);
  await h.used(ready(15));
  t.mock.timers.tick(1_400);
  await flush();
  assert.equal(h.usages.length, 3);
  assert.equal(oldA.aborted, true);
  assert.equal(h.usages[1].signal.aborted, true);
  assert.equal(h.state()?.status, "ready");

  h.reconnect();
  await h.rejectAccounts(gap);
  h.emit("credential.updated");
  await h.rejectAccounts(gap);
  h.reconnect();
  await h.rejectAccounts(gap);
  h.stop();
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(h.lists.length, 4);
  assert.ok(h.lists.slice(1).every(({ signal }) => signal.aborted));
  assert.equal(h.usages.length, 3);
});

for (const wallChange of [0, -60_000, 60_000]) {
  test(`stale quota expires at 120 elapsed seconds with a hanging retry and wall adjustment ${wallChange}ms`, async (t) => {
    const h = harness(t);
    await h.listed();
    await h.used();
    t.mock.timers.tick(60_000);
    await h.rejectUsage(gap);
    assert.deepEqual(h.state(), {
      ...ready(75),
      updatedAt: 1_000,
      stale: true,
      header: h.state()?.header,
    });
    t.mock.timers.tick(50);
    h.adjustWallClock(wallChange);
    t.mock.timers.tick(50);
    await flush();
    assert.equal(h.usages.length, 3);
    await h.rejectUsage(gap);
    assert.equal(h.updatedAt(), 1_000);
    t.mock.timers.tick(300);
    await flush();
    assert.equal(h.usages.length, 4);
    t.mock.timers.tick(59_599);
    assert.equal(h.updatedAt(), 1_000);
    t.mock.timers.tick(1);
    assert.deepEqual(h.state(), {
      status: "unavailable",
      reason: "rpc-unavailable",
      header: h.state()?.header,
    });
    assert.equal(h.usages.length, 4);
    await h.used(ready(30));
    assert.deepEqual(h.state(), {
      ...ready(30),
      updatedAt: 121_000 + wallChange,
      header: h.state()?.header,
    });
  });
}

test("successful recovery replaces a stale snapshot and cancels its original expiry", async (t) => {
  const h = harness(t);
  await h.listed();
  await h.used();
  t.mock.timers.tick(60_000);
  await h.rejectUsage(gap);
  t.mock.timers.tick(100);
  await flush();
  await h.used(ready(25));
  assert.deepEqual(h.state(), { ...ready(25), updatedAt: 61_100, header: h.state()?.header });
  t.mock.timers.tick(59_900);
  assert.equal(h.updatedAt(), 61_100);
  assert.equal(h.usages.length, 4);
});

for (const invalidate of [
  "navigate",
  "reconnect",
  "credential update",
  "no subscription",
  "other failure",
] as const) {
  test(`${invalidate} discards stale quota and its timer`, async (t) => {
    const h = harness(t);
    await h.listed();
    await h.used();
    t.mock.timers.tick(60_000);
    await h.rejectUsage(gap);
    assert.equal(h.updatedAt(), 1_000);
    if (invalidate === "navigate") {
      h.navigate(1);
      // Even returning to A cannot recover the cached quota.
      h.navigate(-1);
    } else if (invalidate === "reconnect" || invalidate === "credential update") {
      if (invalidate === "reconnect") h.reconnect();
      else h.emit("credential.updated");
      await h.listed(); // Same account ID on the new generation.
    } else {
      t.mock.timers.tick(100);
      await flush();
      await h.used(
        invalidate === "no subscription"
          ? { status: "no-subscription" }
          : { status: "unavailable", reason: "auth-rejected" },
      );
      t.mock.timers.tick(59_900);
    }
    assert.equal(h.updatedAt(), undefined);
    await h.rejectUsage(gap);
    assert.equal(h.state()?.status, "reloading");
    assert.equal(h.updatedAt(), undefined);
  });
}

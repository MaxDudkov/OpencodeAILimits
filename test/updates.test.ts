import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { AccountList, Snapshot } from "../src/rpc.ts";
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

function harness(t: TestContext) {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000 });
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
    lists,
    usages,
    handlers,
    ticks: () => ticks,
    async listed(next = list()) {
      lists.at(-1)!.result.resolve(next);
      await Promise.resolve();
    },
    async used(next = ready(75)) {
      usages.at(-1)!.result.resolve(next);
      await Promise.resolve();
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
  assert.equal(h.state()?.updatedAt, 1_000);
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
  assert.equal(latest?.updatedAt, 2_000);
  h.usages[0].result.resolve(ready(5));
  h.usages[1].result.resolve(ready(99));
  await Promise.resolve();
  assert.equal(h.state(), latest);
});

test("polls only the visible quota a minute after navigation, then stops all work on disposal", async (t) => {
  const h = harness(t);
  await h.listed();
  await h.used();
  t.mock.timers.tick(45_000);
  h.navigate(1);
  await h.used();
  assert.equal(h.state()?.updatedAt, 46_000);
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
  h.usages[2].result.reject(new Error("synthetic transport failure"));
  await Promise.resolve();
  assert.equal(h.state()?.status, "unavailable");
  assert.equal(h.state()?.updatedAt, 46_000);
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
  await h.listed({ status: "unavailable" });
  assert.equal(h.state()?.status, "unavailable");
  t.mock.timers.tick(60_000);
  assert.equal(h.lists.length, 2);
  h.stop();
  assert.equal(h.lists[1].signal.aborted, true);
  await h.listed();
  assert.equal(h.usages.length, 0);
  assert.equal(h.state()?.status, "loading");
});

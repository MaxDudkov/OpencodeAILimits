import assert from "node:assert/strict";
import { test } from "node:test";
import type { Snapshot } from "../src/rpc.ts";
import { startUsageUpdates, type ViewState } from "../src/updates.ts";

type Data = Parameters<typeof startUsageUpdates>[0];
type Event = Parameters<Parameters<Data["on"]>[1]>[0];
function harness() {
  const states: ViewState[] = [];
  const handlers = new Map<string, (event: Event) => void>();
  const data: Data = {
    on(name, handler) {
      handlers.set(name, handler as (event: Event) => void);
      return () => handlers.delete(name);
    },
  };
  const calls: {
    signal: AbortSignal;
    result: ReturnType<typeof Promise.withResolvers<Snapshot>>;
  }[] = [];
  let ticks = 0;
  const stop = startUsageUpdates(
    data,
    (signal) => {
      const result = Promise.withResolvers<Snapshot>();
      calls.push({ signal, result });
      return result.promise;
    },
    (state) => states.push(state),
    () => ticks++,
  );
  return {
    states,
    calls,
    handlers,
    stop,
    ticks: () => ticks,
    emit(type: "credential.switched" | "credential.updated", integrationID: string) {
      handlers.get(type)?.({
        type,
        id: "fixture-event",
        created: 0,
        data: { integrationID, credentialID: "fixture-credential" },
      });
    },
  };
}

const ready = (label: string, usedPercent: number) =>
  ({
    status: "ready",
    label,
    windows: [{ durationSeconds: 18_000, resetsAt: 2_000_000_000, usedPercent }],
  }) satisfies Snapshot;

test("clears immediately on switch and discards all old results including A–B–A", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const h = harness();
  t.after(h.stop);

  assert.deepEqual(h.states, [{ status: "loading" }]);
  h.calls[0].result.resolve(ready("Example A", 5));
  await Promise.resolve();
  assert.deepEqual(h.states.at(-1), { ...ready("Example A", 5), updatedAt: 0 });

  h.emit("credential.switched", "fixture-other-provider");
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.states.at(-1), { ...ready("Example A", 5), updatedAt: 0 });

  // Start an A refresh before switching to B and back.
  h.emit("credential.updated", "openai");
  h.emit("credential.switched", "openai");
  assert.deepEqual(h.states.at(-1), { status: "loading" });
  h.emit("credential.switched", "openai");
  assert.equal(h.calls[1].signal.aborted, true);
  assert.equal(h.calls[2].signal.aborted, true);

  t.mock.timers.setTime(1_000);
  h.calls[1].result.resolve(ready("Example A", 10));
  await Promise.resolve();
  assert.deepEqual(h.states.at(-1), { status: "loading" });

  t.mock.timers.setTime(2_000);
  h.calls[3].result.resolve(ready("Example A", 15));
  await Promise.resolve();
  t.mock.timers.setTime(3_000);
  h.calls[2].result.resolve(ready("Example B", 75));
  await Promise.resolve();
  assert.deepEqual(h.states.at(-1), { ...ready("Example A", 15), updatedAt: 2_000 });
  assert.equal(h.states.filter((s) => s.status === "ready").length, 2);
});

test("credential updates handle rename and logout without preserving old labels or windows", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const h = harness();
  t.after(h.stop);

  h.calls[0].result.resolve(ready("Example", 75));
  await Promise.resolve();
  h.emit("credential.updated", "openai");
  assert.deepEqual(h.states.at(-1), { status: "loading" });
  h.calls[1].result.resolve(ready("Example renamed", 75));
  await Promise.resolve();
  assert.deepEqual(h.states.at(-1), { ...ready("Example renamed", 75), updatedAt: 1_000 });

  h.emit("credential.updated", "openai");
  assert.deepEqual(h.states.at(-1), { status: "loading" });
  h.calls[2].result.resolve({ status: "no-subscription" });
  await Promise.resolve();
  assert.deepEqual(h.states.at(-1), { status: "no-subscription" });
});

test("reconnect clears the previous update time even if the first fetch is unavailable", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const h = harness();
  t.after(h.stop);

  h.calls[0].result.resolve(ready("Example", 75));
  await Promise.resolve();
  assert.equal(h.states.at(-1)?.updatedAt, 1_000);

  h.handlers.get("server.connected")?.({
    type: "server.connected",
    id: "fixture-event",
    data: {},
  });
  assert.deepEqual(h.states.at(-1), { status: "loading" });
  h.calls[1].result.resolve({ status: "unavailable", label: "Example" });
  await Promise.resolve();
  assert.deepEqual(h.states.at(-1), { status: "unavailable", label: "Example" });
});

test("polls each minute, handles RPC failure, and stops timers, subscriptions and late results", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000 });
  const h = harness();
  t.after(h.stop);
  h.calls[0].result.resolve(ready("Example", 75));
  await Promise.resolve();
  t.mock.timers.tick(59_000);
  assert.ok(h.ticks() > 0);
  assert.equal(h.calls.length, 1);
  t.mock.timers.tick(1_000);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.states.at(-1), { ...ready("Example", 75), updatedAt: 1_000 });
  h.calls[1].result.reject(new Error("synthetic transport failure"));
  await Promise.resolve();
  assert.deepEqual(h.states.at(-1), { status: "unavailable", updatedAt: 1_000 });

  t.mock.timers.tick(60_000);
  h.calls[2].result.resolve({ status: "unavailable", label: "Example" });
  await Promise.resolve();
  assert.deepEqual(h.states.at(-1), { status: "unavailable", label: "Example", updatedAt: 1_000 });

  t.mock.timers.tick(60_000);
  t.mock.timers.tick(2_000);
  h.calls[3].result.resolve(ready("Example", 80));
  await Promise.resolve();
  assert.deepEqual(h.states.at(-1), { ...ready("Example", 80), updatedAt: 183_000 });

  t.mock.timers.tick(58_000);
  h.calls[4].result.resolve({ status: "no-subscription" });
  await Promise.resolve();
  assert.deepEqual(h.states.at(-1), { status: "no-subscription" });

  t.mock.timers.tick(60_000);
  assert.equal(h.calls.length, 6);
  h.stop();
  const ticks = h.ticks();
  const renders = h.states.length;
  assert.equal(h.handlers.size, 0);
  assert.equal(h.calls[5].signal.aborted, true);
  h.calls[5].result.resolve(ready("Example", 90));
  t.mock.timers.tick(60_000);
  await Promise.resolve();
  assert.equal(h.calls.length, 6);
  assert.equal(h.ticks(), ticks);
  assert.equal(h.states.length, renders);
});

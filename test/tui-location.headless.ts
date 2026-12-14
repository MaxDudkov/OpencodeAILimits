import assert from "node:assert/strict";
import { createTestRenderer } from "@opentui/core/testing";
import { render } from "@opentui/solid";
import { createSignal, type JSX } from "solid-js";
import type { AccountList, Snapshot } from "../src/rpc.ts";
import plugin from "../src/tui.tsx";

type Context = Parameters<typeof plugin.setup>[0];
type Location = NonNullable<Context["location"]>;
type Options = { location: Location; signal: AbortSignal };
const a = { directory: "/fixture", workspaceID: "fixture-a" };
const b = { ...a, workspaceID: "fixture-b" };
const c = { ...a, directory: "/fixture-other" };
const [explicit, setExplicit] = createSignal<Location>();
const [fallback, setFallback] = createSignal<Location>(a);
const lists: (Options & { result: ReturnType<typeof Promise.withResolvers<AccountList>> })[] = [];
const usages: (Options & {
  id: string;
  result: ReturnType<typeof Promise.withResolvers<Snapshot>>;
})[] = [];
const listeners = new Set<symbol>();
const headless = await createTestRenderer({ width: 48, height: 8 });
const nativeInterval = globalThis.setInterval;
const nativeTimeout = globalThis.setTimeout;
let poll: (() => void) | undefined;
let waitingRetry: (() => void) | undefined;
let slot!: () => JSX.Element;
let keyLayers = 0;

const list = (id: string, label: string): AccountList => {
  const active = { id, label };
  return { status: "ready", active, accounts: [active] };
};
const ready = (usedPercent: number): Snapshot => ({
  status: "ready",
  label: "Fixture quota",
  windows: [{ durationSeconds: 18_000, resetsAt: 2_000_000_000, usedPercent }],
});

// Drive the plugin's minute poll and hold its first retry without altering renderer timing.
globalThis.setInterval = ((
  callback: (...args: unknown[]) => void,
  delay?: number,
  ...args: unknown[]
) => {
  if (delay === 60_000) poll = () => callback(...args);
  return nativeInterval(callback, delay, ...args);
}) as typeof setInterval;
globalThis.setTimeout = ((
  callback: (...args: unknown[]) => void,
  delay?: number,
  ...args: unknown[]
) => {
  if (delay !== 100) return nativeTimeout(callback, delay, ...args);
  waitingRetry = () => callback(...args);
  return nativeTimeout(callback, 60_000, ...args);
}) as typeof setTimeout;

try {
  await plugin.setup({
    renderer: headless.renderer,
    get location() {
      return explicit();
    },
    theme: { text: { base: "#FFFFFF", muted: "#BBBBBB" } },
    ui: {
      slot(spec: { render: () => JSX.Element }) {
        slot = spec.render;
        return () => {};
      },
    },
    data: {
      location: { default: fallback },
      on() {
        const key = Symbol();
        listeners.add(key);
        return () => listeners.delete(key);
      },
    },
    client: {
      rpc: () => ({
        accounts(_: object, options: Options) {
          const result = Promise.withResolvers<AccountList>();
          lists.push({ ...options, result });
          return result.promise;
        },
        usage({ credentialID }: { credentialID: string }, options: Options) {
          const result = Promise.withResolvers<Snapshot>();
          usages.push({ id: credentialID, ...options, result });
          return result.promise;
        },
      }),
    },
    keymap: { layer: () => keyLayers++ },
  } as unknown as Context);
  await render(slot, headless.renderer);
  assert.deepEqual(
    lists.map(({ location }) => location),
    [a],
  );
  lists[0].result.resolve(list("alpha", "Alpha"));
  await headless.waitForVisualIdle();
  usages[0].result.resolve(ready(75));
  await headless.waitForFrame((frame) => frame.includes("25% left"));

  setFallback({ ...a }); // An equal clone must not reset the updater.
  setExplicit({ ...a }); // Changing the source of the same effective scope must not reset it either.
  setFallback(b); // The explicit location still wins.
  assert.equal(lists.length, 1);
  assert.ok(poll);
  poll();
  const waiting = usages[1];
  assert.deepEqual(waiting.location, a);
  waiting.result.reject({ type: "rpc.unavailable", message: "RPC is unavailable: openai-limits" });
  await headless.waitForFrame((frame) => frame.includes("Stale · Updated at"));
  assert.ok(waitingRetry);

  setExplicit(undefined); // B differs only by workspaceID.
  assert.equal(waiting.signal.aborted, true);
  assert.deepEqual(
    lists.map(({ location }) => location),
    [a, b],
  );
  const loadingB = await headless.waitForFrame((frame) => frame.includes("Loading usage"));
  assert.doesNotMatch(loadingB, /Alpha|Stale|Updated at|25% left/);
  waitingRetry(); // Even if a queued timer callback runs after disposal, it cannot issue an RPC.
  await headless.waitForVisualIdle();
  assert.equal(usages.length, 2);

  lists[1].result.resolve(list("beta", "Beta"));
  await headless.waitForFrame((frame) => frame.includes("Beta"));
  assert.deepEqual(usages[2].location, b);
  assert.equal(usages[2].id, "beta");
  setFallback(a);
  assert.equal(usages[2].signal.aborted, true);
  lists[2].result.resolve(list("alpha", "Alpha"));
  await headless.waitForFrame((frame) => frame.includes("Alpha"));
  const firstA = usages[3];

  setFallback(c); // C differs from A only by directory.
  assert.equal(firstA.signal.aborted, true);
  const oldList = lists[3];
  setFallback(a);
  assert.equal(oldList.signal.aborted, true);
  assert.deepEqual(
    lists.map(({ location }) => location),
    [a, b, a, c, a],
  );
  lists[4].result.resolve(list("alpha", "New Alpha"));
  await headless.waitForFrame((frame) => frame.includes("New Alpha"));
  assert.deepEqual(usages[4].location, a);
  assert.equal(usages[4].id, firstA.id);

  // The host may not abort an already-sent fetch. Late replies cannot publish after A → C → A.
  usages[2].result.resolve(ready(80));
  firstA.result.resolve(ready(85));
  oldList.result.resolve(list("gamma", "Gamma"));
  await headless.waitForVisualIdle();
  assert.equal(usages.length, 5);
  assert.doesNotMatch(headless.captureCharFrame(), /Beta|Gamma|Updated at|20% left|15% left/);
  usages[4].result.resolve(ready(95));
  await headless.waitForFrame((frame) => /\s5% left/.test(frame) && frame.includes("Updated at"));
  assert.equal(keyLayers, 1);
  assert.equal(listeners.size, 3);
} finally {
  globalThis.setInterval = nativeInterval;
  globalThis.setTimeout = nativeTimeout;
  await headless.dispose();
}
assert.equal(listeners.size, 0);

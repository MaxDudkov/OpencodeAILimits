import assert from "node:assert/strict";
import { test } from "node:test";
import { Credential, Integration } from "@opencode/plugin";
import * as v from "valibot";
import plugin, { getUsage } from "../src/index.ts";
import { OpenAILimits, type Snapshot } from "../src/rpc.ts";

type Connections = Parameters<typeof getUsage>[0];
const signal = new AbortController().signal;
const selected = {
  type: "credential",
  method: "oauth",
  label: "Example",
  id: "fixture-a",
} as const;
const oauth = {
  type: "oauth",
  methodID: Integration.MethodID.make("chatgpt-browser"),
  access: "fixture-access-placeholder",
  refresh: "fixture-refresh-placeholder",
  expires: 2_000_000_000_000,
  metadata: { accountID: "fixture-workspace" },
} as const;
const windows = [{ durationSeconds: 18_000, resetsAt: 2_000_000_000, usedPercent: 75 }];
test("resolves only the selected OAuth credential and returns sanitized RPC data", async () => {
  let passes = 0;
  const result = await getUsage(
    {
      active: async (id) => {
        assert.equal(id, "openai");
        return ++passes === 3 ? { ...selected, label: " Example\tupdated\u001b " } : selected;
      },
      resolve: async (connection) => {
        assert.equal(connection, selected);
        return oauth;
      },
    },
    signal,
    async (access, account, requestSignal) => {
      assert.equal(access, oauth.access);
      assert.equal(account, oauth.metadata.accountID);
      assert.equal(requestSignal, signal);
      return windows;
    },
  );
  assert.deepEqual(result, { status: "ready", label: "Example updated", windows });
  assert.equal(v.safeParse(OpenAILimits.methods.usage.output, result).success, true);
  assert.equal(
    v.safeParse(OpenAILimits.methods.usage.output, { ...result, access: oauth.access }).success,
    false,
  );
  assert.equal(plugin.id, "openai-limits");
});

test("key, external, environment, and absent connections do not resolve or query quota", async (t) => {
  const resolve = t.mock.fn(async () => undefined);
  const fetch = t.mock.fn(async () => []);
  const cases: [Awaited<ReturnType<Connections["active"]>>, object][] = [
    [undefined, { status: "no-subscription" }],
    [{ type: "env", name: "FIXTURE_ENV" }, { status: "no-subscription" }],
    [
      { ...selected, method: "key" },
      { status: "no-subscription", label: "Example" },
    ],
    [
      { ...selected, method: "external" },
      { status: "no-subscription", label: "Example" },
    ],
  ];
  for (const [active, expected] of cases) {
    assert.deepEqual(
      await getUsage({ active: async () => active, resolve }, signal, fetch),
      expected,
    );
  }
  assert.equal(resolve.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test("token-sharing, unknown OAuth methods, and non-OAuth values do not query quota", async (t) => {
  const fetch = t.mock.fn(async () => []);
  const values = [
    { ...oauth, methodID: Integration.MethodID.make("chatgpt-token-sharing") },
    { ...oauth, methodID: Integration.MethodID.make("fixture-other") },
    Credential.Key.make({ type: "key", key: "fixture-key-placeholder" }),
    undefined,
  ];
  for (const value of values) {
    assert.deepEqual(
      await getUsage({ active: async () => selected, resolve: async () => value }, signal, fetch),
      { status: "unavailable", label: "Example" },
    );
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("a switch during credential resolution prevents the request", async (t) => {
  const fetch = t.mock.fn(async () => []);
  let active: string = selected.id;
  const result = await getUsage(
    {
      active: async () => ({ ...selected, id: active }),
      resolve: async () => {
        active = "fixture-b";
        return oauth;
      },
    },
    signal,
    fetch,
  );
  assert.deepEqual(result, { status: "unavailable" });
  assert.equal(fetch.mock.callCount(), 0);
});

test("logout during fetch discards quota and the old label", async () => {
  let active = true;
  const result = await getUsage(
    { active: async () => (active ? selected : undefined), resolve: async () => oauth },
    signal,
    async () => {
      active = false;
      return windows;
    },
  );
  assert.deepEqual(result, { status: "unavailable" });
});

test("network, malformed JSON, resolution failure and empty quota are sanitized", async () => {
  const failure = async () => {
    throw new Error("fixture diagnostic that must not cross RPC");
  };
  const connection = { active: async () => selected, resolve: async () => oauth };
  for (const actual of [
    await getUsage(connection, signal, failure),
    await getUsage(connection, signal, async () => JSON.parse("{broken")),
    await getUsage({ ...connection, resolve: failure }, signal, async () => windows),
    await getUsage(connection, signal, async () => []),
  ]) {
    assert.deepEqual(actual, { status: "unavailable", label: "Example" });
  }
});

for (const eventType of ["credential.switched", "credential.updated"] as const) {
  test(`server ${eventType} invalidates in-flight usage without waiting for TUI events`, async (t) => {
    type Event = {
      type: typeof eventType;
      data: { integrationID: string; credentialID: string };
    };
    type Delivery = { event: Event; handled: () => void };
    type Usage = (input: {}, context: { signal: AbortSignal }) => Promise<Snapshot>;
    let active = { ...selected, id: String(selected.id) };
    let next = Promise.withResolvers<Delivery | undefined>();
    let fetched = Promise.withResolvers<AbortSignal>();
    let response = Promise.withResolvers<Response>();
    let subscriptionClosed = false;
    let registrationDisposed = false;
    let usage!: Usage;

    t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
      assert.ok(init.signal);
      fetched.resolve(init.signal);
      // Deliberately ignore cancellation so the old response can still arrive.
      return response.promise;
    });

    const cleanup = await plugin.setup({
      integration: { connection: { active: async () => active, resolve: async () => oauth } },
      event: {
        async *subscribe(options: { types: string[]; signal: AbortSignal }) {
          assert.deepEqual(options.types, ["credential.switched", "credential.updated"]);
          const end = () => next.resolve(undefined);
          options.signal.addEventListener("abort", end, { once: true });
          try {
            for (let delivery = await next.promise; delivery; delivery = await next.promise) {
              yield delivery.event;
              delivery.handled();
            }
          } finally {
            options.signal.removeEventListener("abort", end);
            subscriptionClosed = true;
          }
        },
      },
      rpc: {
        async register(definition: typeof OpenAILimits, handlers: { usage: Usage }) {
          assert.equal(definition, OpenAILimits);
          usage = handlers.usage;
          return {
            dispose: async () => {
              registrationDisposed = true;
            },
          };
        },
      },
    } as unknown as Parameters<typeof plugin.setup>[0]);
    assert.ok(cleanup);
    t.after(async () => {
      if (!subscriptionClosed) await cleanup();
    });

    function publish(integrationID: string) {
      const { promise, resolve: handled } = Promise.withResolvers<void>();
      const deliver = next.resolve;
      next = Promise.withResolvers();
      deliver({
        event: { type: eventType, data: { integrationID, credentialID: active.id } },
        handled,
      });
      return promise;
    }

    const result = usage({}, { signal });
    const requestSignal = await fetched.promise;
    await publish("fixture-other-provider");
    assert.equal(requestSignal.aborted, false);
    if (eventType === "credential.switched") {
      active = { ...selected, id: "fixture-b" };
      await publish("openai");
      active = { ...selected };
    }
    await publish("openai");
    assert.equal(requestSignal.aborted, true);
    assert.equal(active.id, selected.id);

    const quotaResponse = () =>
      Response.json({
        rate_limit: {
          primary_window: {
            used_percent: 75,
            limit_window_seconds: 18_000,
            reset_at: 2_000_000_000,
          },
        },
      });
    response.resolve(quotaResponse());
    assert.deepEqual(await result, { status: "unavailable" });

    fetched = Promise.withResolvers();
    response = Promise.withResolvers();
    const fresh = usage({}, { signal });
    assert.equal((await fetched.promise).aborted, false);
    response.resolve(quotaResponse());
    assert.deepEqual(await fresh, { status: "ready", label: selected.label, windows });

    fetched = Promise.withResolvers();
    response = Promise.withResolvers();
    const unloading = usage({}, { signal });
    const unloadingSignal = await fetched.promise;
    await cleanup();
    assert.equal(unloadingSignal.aborted, true);
    assert.equal(subscriptionClosed, true);
    assert.equal(registrationDisposed, true);
    response.resolve(quotaResponse());
    assert.deepEqual(await unloading, { status: "unavailable" });
    assert.deepEqual(await usage({}, { signal }), { status: "unavailable" });
  });
}

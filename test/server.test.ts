import assert from "node:assert/strict";
import { test } from "node:test";
import { Credential, Integration } from "@opencode/plugin";
import * as v from "valibot";
import plugin, { getUsage, listAccounts } from "../src/index.ts";
import { OpenAILimits, type AccountList, type Snapshot } from "../src/rpc.ts";

type IntegrationAPI = Parameters<typeof getUsage>[0];
type Connections = IntegrationAPI["connection"];
type Connection = Parameters<Connections["resolve"]>[0];
const signal = new AbortController().signal;
const selected = {
  type: "credential",
  method: "oauth",
  label: "Example",
  id: "fixture-a",
} as const;
const other = { ...selected, id: "fixture-b", label: "Other" };
const key = { ...selected, method: "key", id: "fixture-key" } as const;
const oauth = {
  type: "oauth",
  methodID: Integration.MethodID.make("chatgpt-browser"),
  access: "fixture-access-placeholder",
  refresh: "fixture-refresh-placeholder",
  expires: 2_000_000_000_000,
  metadata: { accountID: "fixture-workspace" },
} as const;
const windows = [{ durationSeconds: 18_000, resetsAt: 2_000_000_000, usedPercent: 75 }];
const quota = { status: "ready", windows } as const;
const missing = { status: "unavailable", reason: "account-unavailable" } as const;
const cancelled = { status: "unavailable", reason: "cancelled" } as const;
function integration(
  connection: Connections,
  list = (): Connection[] => [selected],
): IntegrationAPI {
  return {
    connection,
    async get({ integrationID }) {
      assert.equal(integrationID, "openai");
      return {
        location: { directory: "/fixture" },
        data: { id: integrationID, name: "OpenAI", methods: [], connections: list() },
      };
    },
  };
}

test("resolves only the selected OAuth credential and returns sanitized RPC data", async () => {
  let passes = 0;
  const result = await getUsage(
    integration(
      {
        active: async (id) => {
          assert.equal(id, "openai");
          return selected;
        },
        resolve: async (connection) => {
          assert.equal(connection, selected);
          return oauth;
        },
      },
      () => [++passes === 3 ? { ...selected, label: " Example\tupdated\u001b " } : selected],
    ),
    signal,
    undefined,
    async (access, account, requestSignal) => {
      assert.equal(access, oauth.access);
      assert.equal(account, oauth.metadata.accountID);
      assert.equal(requestSignal, signal);
      return quota;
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

test("lists sanitized OAuth choices and separately identifies the actual active connection", async (t) => {
  const resolve = t.mock.fn(async () => undefined);
  const account = { ...other, label: " Other\naccount\u001b ", metadata: oauth.metadata };
  const result = await listAccounts(
    integration({ active: async () => key, resolve }, () => [selected, account, key]),
    signal,
  );
  assert.deepEqual(result, {
    status: "ready",
    accounts: [
      { id: selected.id, label: selected.label },
      { id: other.id, label: "Other account" },
    ],
    active: { id: key.id, label: key.label },
  });
  assert.equal(v.safeParse(OpenAILimits.methods.accounts.output, result).success, true);
  assert.equal(
    v.safeParse(OpenAILimits.methods.accounts.output, { ...result, metadata: oauth.metadata })
      .success,
    false,
  );
  assert.equal(resolve.mock.callCount(), 0);
  assert.deepEqual(
    await listAccounts(integration({ active: async () => other, resolve }), signal),
    missing,
  );
});

test("validates explicit selectors and resolves an inactive OAuth without activating it", async (t) => {
  const resolve = t.mock.fn(async (connection: Connection) => {
    assert.equal(connection, other);
    return { ...oauth, methodID: Integration.MethodID.make("chatgpt-headless") };
  });
  const fetch = t.mock.fn(async () => quota);
  const api = integration({ active: async () => selected, resolve }, () => [selected, other, key]);
  assert.deepEqual(await getUsage(api, signal, other.id, fetch), {
    status: "ready",
    label: other.label,
    windows,
  });
  for (const id of ["fixture-unknown", key.id, oauth.metadata.accountID]) {
    assert.deepEqual(await getUsage(api, signal, id, fetch), missing);
  }
  assert.equal(await api.connection.active("openai"), selected);
  assert.equal(resolve.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(
    v.safeParse(OpenAILimits.methods.usage.input, { credentialID: other.id }).success,
    true,
  );
  assert.equal(
    v.safeParse(OpenAILimits.methods.usage.input, { accountID: other.id }).success,
    false,
  );
});

test("removing the viewed inactive account during resolve or quota fetch discards its result", async (t) => {
  for (const phase of ["resolve", "fetch"] as const) {
    let exists = true;
    const resolve = async () => {
      if (phase === "resolve") exists = false;
      return oauth;
    };
    const fetch = t.mock.fn(async () => {
      exists = false;
      return quota;
    });
    const api = integration({ active: async () => selected, resolve }, () =>
      exists ? [selected, other] : [selected],
    );
    assert.deepEqual(await getUsage(api, signal, other.id, fetch), missing);
    assert.equal(fetch.mock.callCount(), phase === "resolve" ? 0 : 1);
  }
});

test("key, external, environment, and absent connections do not resolve or query quota", async (t) => {
  const resolve = t.mock.fn(async () => undefined);
  const fetch = t.mock.fn(async () => quota);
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
      await getUsage(
        integration({ active: async () => active, resolve }),
        signal,
        undefined,
        fetch,
      ),
      expected,
    );
  }
  assert.equal(resolve.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test("token-sharing, unknown OAuth methods, and non-OAuth values do not query quota", async (t) => {
  const fetch = t.mock.fn(async () => quota);
  const values = [
    [
      { ...oauth, methodID: Integration.MethodID.make("chatgpt-token-sharing") },
      "unsupported-login",
    ],
    [{ ...oauth, methodID: Integration.MethodID.make("fixture-other") }, "unsupported-login"],
    [Credential.Key.make({ type: "key", key: "fixture-key-placeholder" }), "account-unavailable"],
    [undefined, "account-unavailable"],
  ] as const;
  for (const [value, reason] of values) {
    assert.deepEqual(
      await getUsage(
        integration({ active: async () => selected, resolve: async () => value }),
        signal,
        selected.id,
        fetch,
      ),
      { status: "unavailable", label: "Example", reason },
    );
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("a switch during credential resolution prevents the request", async (t) => {
  const fetch = t.mock.fn(async () => quota);
  let active: string = selected.id;
  const result = await getUsage(
    integration({
      active: async () => ({ ...selected, id: active }),
      resolve: async () => {
        active = "fixture-b";
        return oauth;
      },
    }),
    signal,
    undefined,
    fetch,
  );
  assert.deepEqual(result, missing);
  assert.equal(fetch.mock.callCount(), 0);
});

test("logout during fetch discards quota and the old label", async () => {
  let active = true;
  const result = await getUsage(
    integration({
      active: async () => (active ? selected : undefined),
      resolve: async () => oauth,
    }),
    signal,
    undefined,
    async () => {
      active = false;
      return quota;
    },
  );
  assert.deepEqual(result, missing);
});

test("unexpected errors stay generic and typed quota failures cross RPC without details", async () => {
  const failure = async () => {
    throw new Error("fixture diagnostic that must not cross RPC");
  };
  const connection = { active: async () => selected, resolve: async () => oauth };
  for (const actual of [
    await getUsage(integration(connection), signal, selected.id, failure),
    await getUsage(
      integration({ ...connection, resolve: failure }),
      signal,
      selected.id,
      async () => quota,
    ),
  ]) {
    assert.deepEqual(actual, { status: "unavailable", label: "Example", reason: "unknown" });
  }
  for (const reason of ["timeout", "network", "auth-rejected", "invalid-response"] as const) {
    const result = await getUsage(integration(connection), signal, selected.id, async () => ({
      status: "unavailable",
      reason,
    }));
    assert.deepEqual(result, { status: "unavailable", label: "Example", reason });
    assert.equal(v.safeParse(OpenAILimits.methods.usage.output, result).success, true);
  }
  assert.deepEqual(await listAccounts(integration({ ...connection, active: failure }), signal), {
    status: "unavailable",
    reason: "unknown",
  });
  assert.equal(
    v.safeParse(OpenAILimits.methods.usage.output, {
      status: "unavailable",
      reason: "rpc-unavailable",
    }).success,
    false,
  );
});

for (const eventType of ["credential.switched", "credential.updated"] as const) {
  test(`server ${eventType} invalidates in-flight usage without waiting for TUI events`, async (t) => {
    type Event = {
      type: typeof eventType;
      data: { integrationID: string; credentialID: string };
    };
    type Delivery = { event: Event; handled: () => void };
    type Usage = (
      input: { credentialID?: string },
      context: { signal: AbortSignal },
    ) => Promise<Snapshot>;
    type Accounts = (input: {}, context: { signal: AbortSignal }) => Promise<AccountList>;
    let active = { ...selected, id: String(selected.id) };
    let next = Promise.withResolvers<Delivery | undefined>();
    let fetched = Promise.withResolvers<AbortSignal>();
    let response = Promise.withResolvers<Response>();
    let subscriptionClosed = false;
    let registrationDisposed = false;
    let usage!: Usage;
    let accounts!: Accounts;
    let heldList: ReturnType<typeof Promise.withResolvers<void>> | undefined;
    const api = integration({ active: async () => active, resolve: async () => oauth });

    t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
      assert.ok(init.signal);
      fetched.resolve(init.signal);
      // Deliberately ignore cancellation so the old response can still arrive.
      return response.promise;
    });

    const cleanup = await plugin.setup({
      integration: {
        ...api,
        async get(...args: Parameters<IntegrationAPI["get"]>) {
          if (heldList) await heldList.promise;
          return api.get(...args);
        },
      },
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
        async register(
          definition: typeof OpenAILimits,
          handlers: { accounts: Accounts; usage: Usage },
        ) {
          assert.equal(definition, OpenAILimits);
          usage = handlers.usage;
          accounts = handlers.accounts;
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

    const result = usage({ credentialID: selected.id }, { signal });
    const requestSignal = await fetched.promise;
    heldList = Promise.withResolvers();
    const oldList = accounts({}, { signal });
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
    heldList.resolve();
    heldList = undefined;
    assert.deepEqual(await oldList, cancelled);
    assert.deepEqual(await accounts({}, { signal }), {
      status: "ready",
      accounts: [{ id: selected.id, label: selected.label }],
      active: { id: selected.id, label: selected.label },
    });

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
    assert.deepEqual(await result, cancelled);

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
    assert.deepEqual(await unloading, cancelled);
    assert.deepEqual(await usage({}, { signal }), cancelled);
  });
}

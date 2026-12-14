import { Plugin } from "@opencode/plugin";
import { cleanLabel, fetchQuota } from "./quota.ts";
import { OPENAI, OpenAILimits, type AccountList, type Snapshot } from "./rpc.ts";

type Integration = Pick<Plugin.Context["integration"], "get"> & {
  connection: Pick<Plugin.Context["integration"]["connection"], "active" | "resolve">;
};
type SavedConnection = Extract<
  Parameters<Integration["connection"]["resolve"]>[0],
  { type: "credential" }
>;
// Token-sharing credentials are scoped to the OpenAI API, not this ChatGPT endpoint.
const whamMethods = new Set(["chatgpt-browser", "chatgpt-headless"]);

async function oauthConnections(integration: Integration, signal: AbortSignal) {
  signal.throwIfAborted();
  const { data } = await integration.get({ integrationID: OPENAI }, { signal });
  signal.throwIfAborted();
  return data.connections.filter(
    (entry): entry is SavedConnection => entry.type === "credential" && entry.method === "oauth",
  );
}

function publicAccount(connection: { id: string; label: string }) {
  return { id: connection.id, label: cleanLabel(connection.label) ?? "Saved account" };
}

export async function listAccounts(
  integration: Integration,
  signal: AbortSignal,
): Promise<AccountList> {
  try {
    const accounts = (await oauthConnections(integration, signal)).map(publicAccount);
    const active = await integration.connection.active(OPENAI);
    signal.throwIfAborted();
    if (
      active?.type === "credential" &&
      active.method === "oauth" &&
      !accounts.some(({ id }) => id === active.id)
    ) {
      return { status: "unavailable", reason: "account-unavailable" };
    }
    return {
      status: "ready",
      accounts,
      ...(active?.type === "credential" ? { active: publicAccount(active) } : {}),
    };
  } catch {
    return { status: "unavailable", reason: signal.aborted ? "cancelled" : "unknown" };
  }
}

export async function getUsage(
  integration: Integration,
  signal: AbortSignal,
  credentialID?: string,
  loadQuota = fetchQuota,
): Promise<Snapshot> {
  const { connection } = integration;
  try {
    signal.throwIfAborted();
    let id = credentialID;
    if (id === undefined) {
      const active = await connection.active(OPENAI);
      signal.throwIfAborted();
      if (active?.type !== "credential") return { status: "no-subscription" };
      if (active.method !== "oauth") {
        return { status: "no-subscription", label: publicAccount(active).label };
      }
      id = active.id;
    }

    async function currentConnection() {
      const saved = (await oauthConnections(integration, signal)).find((entry) => entry.id === id);
      if (saved && credentialID === undefined) {
        const active = await connection.active(OPENAI);
        signal.throwIfAborted();
        return active?.type === "credential" && active.id === id && active.method === "oauth"
          ? saved
          : undefined;
      }
      return saved;
    }

    const selected = await currentConnection();
    signal.throwIfAborted();
    if (!selected) return { status: "unavailable", reason: "account-unavailable" };

    let result: Awaited<ReturnType<typeof fetchQuota>>;
    try {
      const value = await connection.resolve(selected);
      if (!(await currentConnection()))
        return { status: "unavailable", reason: "account-unavailable" };
      signal.throwIfAborted();
      if (value?.type !== "oauth" || !value.access) {
        result = { status: "unavailable", reason: "account-unavailable" };
      } else if (!whamMethods.has(value.methodID)) {
        result = { status: "unavailable", reason: "unsupported-login" };
      } else {
        result = await loadQuota(value.access, value.metadata?.accountID, signal);
      }
    } catch {
      result = { status: "unavailable", reason: "unknown" };
    }

    const current = await currentConnection();
    signal.throwIfAborted();
    if (!current) return { status: "unavailable", reason: "account-unavailable" };
    return { ...result, label: publicAccount(current).label };
  } catch {
    return { status: "unavailable", reason: signal.aborted ? "cancelled" : "unknown" };
  }
}

export default Plugin.define({
  id: "openai-limits",
  async setup(ctx) {
    const subscription = new AbortController();
    // Each request captures an epoch that stays aborted even if the same ID is selected again.
    let generation = new AbortController();
    const watching = (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["credential.switched", "credential.updated"],
          signal: subscription.signal,
        })) {
          if (subscription.signal.aborted) break;
          if (event.data.integrationID !== OPENAI) continue;
          generation.abort();
          generation = new AbortController();
        }
      } catch {
        // Without credential events, no snapshot can be trusted.
      } finally {
        generation.abort();
      }
    })();

    function stop() {
      subscription.abort();
      generation.abort();
    }

    try {
      const registration = await ctx.rpc.register(OpenAILimits, {
        accounts: (_input, { signal }) =>
          listAccounts(ctx.integration, AbortSignal.any([signal, generation.signal])),
        usage: ({ credentialID }, { signal }) =>
          getUsage(ctx.integration, AbortSignal.any([signal, generation.signal]), credentialID),
      });
      return async () => {
        stop();
        await Promise.all([watching, registration.dispose()]);
      };
    } catch (error) {
      stop();
      await watching;
      throw error;
    }
  },
});

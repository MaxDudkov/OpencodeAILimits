import { Plugin } from "@opencode/plugin";
import { cleanLabel, fetchQuota } from "./quota.ts";
import { OPENAI, OpenAILimits, type Snapshot } from "./rpc.ts";

type Connections = Pick<Plugin.Context["integration"]["connection"], "active" | "resolve">;
// Token-sharing credentials are scoped to the OpenAI API, not this ChatGPT endpoint.
const whamMethods = new Set(["chatgpt-browser", "chatgpt-headless"]);

export async function getUsage(
  connection: Connections,
  signal: AbortSignal,
  loadQuota = fetchQuota,
): Promise<Snapshot> {
  try {
    signal.throwIfAborted();
    const active = await connection.active(OPENAI);
    signal.throwIfAborted();
    if (active?.type !== "credential") return { status: "no-subscription" };

    if (active.method !== "oauth") {
      return { status: "no-subscription", label: cleanLabel(active.label) ?? "Saved account" };
    }
    const activeID = active.id;

    async function stillActive() {
      signal.throwIfAborted();
      const current = await connection.active(OPENAI);
      signal.throwIfAborted();
      return current?.type === "credential" && current.id === activeID && current.method === "oauth"
        ? current
        : undefined;
    }

    let windows: Awaited<ReturnType<typeof fetchQuota>> = [];
    try {
      const value = await connection.resolve(active);
      if (!(await stillActive())) return { status: "unavailable" };
      signal.throwIfAborted();
      if (value?.type === "oauth" && whamMethods.has(value.methodID) && value.access) {
        windows = await loadQuota(value.access, value.metadata?.accountID, signal);
      }
    } catch {
      // The SDK or HTTP error may contain sensitive details. Return only a status.
    }

    const current = await stillActive();
    signal.throwIfAborted();
    if (!current) return { status: "unavailable" };
    const currentLabel = cleanLabel(current.label) ?? "Saved account";
    return windows.length
      ? { status: "ready", label: currentLabel, windows }
      : { status: "unavailable", label: currentLabel };
  } catch {
    return { status: "unavailable" };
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
        usage: (_input, { signal }) =>
          getUsage(ctx.integration.connection, AbortSignal.any([signal, generation.signal])),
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

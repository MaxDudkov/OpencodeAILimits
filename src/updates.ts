import type { Context } from "@opencode/plugin/tui/context";
import { OPENAI, type Snapshot } from "./rpc.ts";

export type ViewState = (Snapshot | { status: "loading" }) & { updatedAt?: number };

export function startUsageUpdates(
  data: Pick<Context["data"], "on">,
  load: (signal: AbortSignal) => Promise<Snapshot>,
  publish: (state: ViewState) => void,
  tick: () => void,
): () => void {
  let generation = 0;
  let pending: AbortController | undefined;
  let stopped = false;
  let updatedAt: number | undefined;

  async function refresh(clear: boolean) {
    if (stopped || (pending && !clear)) return;
    const current = ++generation;
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    if (clear) {
      updatedAt = undefined;
      publish({ status: "loading" });
    }

    let next: Snapshot;
    try {
      next = await load(controller.signal);
    } catch {
      next = { status: "unavailable" };
    }
    if (current !== generation) return;
    pending = undefined;
    if (next.status === "ready") updatedAt = Date.now();
    if (next.status === "no-subscription") updatedAt = undefined;
    publish(updatedAt === undefined ? next : { ...next, updatedAt });
  }

  const changed = (event: { data: { integrationID: string } }) => {
    if (event.data.integrationID === OPENAI) void refresh(true);
  };
  const offSwitched = data.on("credential.switched", changed);
  const offUpdated = data.on("credential.updated", changed);
  const offConnected = data.on("server.connected", () => void refresh(true));
  const poll = setInterval(() => void refresh(false), 60_000);
  const clock = setInterval(tick, 1_000);
  void refresh(true);

  return () => {
    stopped = true;
    generation++;
    pending?.abort();
    clearInterval(poll);
    clearInterval(clock);
    offSwitched();
    offUpdated();
    offConnected();
  };
}

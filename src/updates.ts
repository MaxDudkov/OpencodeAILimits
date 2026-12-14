import type { Context } from "@opencode/plugin/tui/context";
import * as v from "valibot";
import { rpcFailure, type ViewFailure } from "./errors.ts";
import { OPENAI, OpenAILimits, type AccountList, type Snapshot } from "./rpc.ts";

type Header = { label?: string; active: boolean; canNavigate: boolean; position?: string };
type Ready = Extract<Snapshot, { status: "ready" }> & { updatedAt: number; stale?: true };
export type ViewState = (
  | Ready
  | (ViewFailure & { label?: string })
  | Extract<Snapshot, { status: "no-subscription" }>
  | { status: "loading" | "reloading" }
) & { header?: Header };

const RETRY_DELAYS = [100, 300, 1_000];
const STALE_TTL = 120_000;

function waitForRetry(delay: number, signal: AbortSignal) {
  if (signal.aborted) return;
  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, delay);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

async function retryRegistration<T>(
  load: (signal: AbortSignal) => Promise<T>,
  schema: v.GenericSchema<unknown, T>,
  signal: AbortSignal,
  onGap: () => void,
): Promise<T | ViewFailure | undefined> {
  for (let attempt = 0; !signal.aborted; attempt++) {
    try {
      const result = v.safeParse(schema, await load(signal));
      return result.success ? result.output : { status: "unavailable", reason: "invalid-response" };
    } catch (error) {
      if (signal.aborted) return;
      const reason = rpcFailure(error);
      const delay = RETRY_DELAYS[attempt];
      if (reason !== "rpc-unavailable" || delay === undefined) {
        return { status: "unavailable", reason };
      }
      onGap();
      await waitForRetry(delay, signal);
    }
  }
}

export function startUsageUpdates(
  data: Pick<Context["data"], "on">,
  loadAccounts: (signal: AbortSignal) => Promise<AccountList>,
  loadUsage: (id: string, signal: AbortSignal) => Promise<Snapshot>,
  publish: (state: ViewState) => void,
  tick: () => void,
) {
  let list: Extract<AccountList, { status: "ready" }> | undefined;
  let viewedID: string | undefined;
  let pending: AbortController | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  let latest: { state: Ready; deadline: number } | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function view() {
    const accounts = list?.accounts ?? [];
    const index = accounts.findIndex((account) => account.id === viewedID);
    const account = index < 0 ? list?.active : accounts[index];
    return {
      accounts,
      index,
      header: {
        label: account?.label,
        active: account !== undefined && account.id === list?.active?.id,
        canNavigate: accounts.length > (index < 0 ? 0 : 1),
        position: index < 0 ? undefined : `${index + 1}/${accounts.length}`,
      } satisfies Header,
    };
  }

  function cancel() {
    pending?.abort();
    pending = undefined;
    clearInterval(poll);
    clearQuota();
  }

  function clearQuota() {
    clearTimeout(expiry);
    expiry = undefined;
    latest = undefined;
  }

  function showUsageGap(retrying: boolean) {
    const header = view().header;
    const remaining = latest ? latest.deadline - performance.now() : 0;
    if (latest && remaining > 0) {
      expiry ??= setTimeout(() => {
        clearQuota();
        publish({ status: "unavailable", reason: "rpc-unavailable", header });
      }, Math.ceil(remaining));
      publish({ ...latest.state, stale: true, header });
    } else {
      clearQuota();
      publish(
        retrying
          ? { status: "reloading", header }
          : { status: "unavailable", reason: "rpc-unavailable", header },
      );
    }
  }

  async function refresh(id: string) {
    if (stopped || pending) return;
    const controller = new AbortController();
    pending = controller;
    const next = await retryRegistration(
      (signal) => loadUsage(id, signal),
      OpenAILimits.methods.usage.output,
      controller.signal,
      () => showUsageGap(true),
    );
    // Cancellation identifies the request, not the account: A → B → A still invalidates old A.
    if (controller.signal.aborted || !next) return;
    pending = undefined;
    if (next.status === "unavailable" && next.reason === "rpc-unavailable") {
      showUsageGap(false);
      return;
    }
    clearQuota();
    if (next.status === "ready") {
      latest = {
        state: { ...next, updatedAt: Date.now() },
        deadline: performance.now() + STALE_TTL,
      };
      publish({ ...latest.state, header: view().header });
    } else {
      publish({ ...next, header: view().header });
    }
  }

  function select(id: string | undefined) {
    cancel();
    viewedID = id;
    const { header } = view();
    if (id === undefined) {
      publish({ status: "no-subscription", header });
      return;
    }
    publish({ status: "loading", header });
    poll = setInterval(() => void refresh(id), 60_000);
    void refresh(id);
  }

  async function syncAccounts(reset: boolean) {
    if (stopped) return;
    cancel();
    list = undefined;
    if (reset) viewedID = undefined;
    const controller = new AbortController();
    pending = controller;
    publish({ status: "loading" });

    const next = await retryRegistration(
      loadAccounts,
      OpenAILimits.methods.accounts.output,
      controller.signal,
      () => publish({ status: "reloading" }),
    );
    if (controller.signal.aborted || !next) return;
    pending = undefined;
    if (next.status === "unavailable") {
      publish(next);
      poll = setInterval(() => void syncAccounts(false), 60_000);
      return;
    }
    list = next;
    const saved =
      next.accounts.find(({ id }) => id === viewedID) ??
      next.accounts.find(({ id }) => id === next.active?.id);
    select(saved?.id);
  }

  const offSwitched = data.on("credential.switched", ({ data }) => {
    if (data.integrationID === OPENAI) void syncAccounts(true);
  });
  const offUpdated = data.on("credential.updated", ({ data }) => {
    if (data.integrationID === OPENAI) void syncAccounts(false);
  });
  const offConnected = data.on("server.connected", () => void syncAccounts(true));
  const clock = setInterval(tick, 1_000);
  void syncAccounts(true);

  return {
    navigate(direction: -1 | 1) {
      const { accounts, index, header } = view();
      if (stopped || !header.canNavigate) return;
      const next =
        index < 0 && direction < 0
          ? accounts.length - 1
          : (index + direction + accounts.length) % accounts.length;
      select(accounts[next].id);
    },
    stop() {
      stopped = true;
      cancel();
      clearInterval(clock);
      offSwitched();
      offUpdated();
      offConnected();
    },
  };
}

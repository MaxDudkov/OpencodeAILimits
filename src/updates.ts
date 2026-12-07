import type { Context } from "@opencode/plugin/tui/context";
import { OPENAI, type AccountList, type Snapshot } from "./rpc.ts";

type Header = { label?: string; active: boolean; canNavigate: boolean; position?: string };
export type ViewState = (Snapshot | { status: "loading" }) & {
  header?: Header;
  updatedAt?: number;
};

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
  let updatedAt: number | undefined;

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
    updatedAt = undefined;
  }

  async function refresh(id: string) {
    if (stopped || pending) return;
    const controller = new AbortController();
    pending = controller;
    let next: Snapshot;
    try {
      next = await loadUsage(id, controller.signal);
    } catch {
      next = { status: "unavailable" };
    }
    // Cancellation identifies the request, not the account: A → B → A still invalidates old A.
    if (controller.signal.aborted) return;
    pending = undefined;
    if (next.status === "ready") updatedAt = Date.now();
    if (next.status === "no-subscription") updatedAt = undefined;
    publish({ ...next, header: view().header, updatedAt });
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

    let next: AccountList;
    try {
      next = await loadAccounts(controller.signal);
    } catch {
      next = { status: "unavailable" };
    }
    if (controller.signal.aborted) return;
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

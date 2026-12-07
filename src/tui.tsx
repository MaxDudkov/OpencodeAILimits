/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui";
import { createSignal, For, Match, Show, Switch, type Accessor } from "solid-js";
import { resetLabel, updatedLabel, usageBar, windowLabel } from "./presentation.ts";
import { OpenAILimits, type QuotaWindow } from "./rpc.ts";
import { startUsageUpdates, type ViewState } from "./updates.ts";

function UsageBlock(props: {
  context: Plugin.Context;
  state: Accessor<ViewState>;
  now: Accessor<number>;
}) {
  const state = props.state;
  const theme = () => props.context.theme.text;
  const label = () => {
    const value = state();
    return value.status === "loading" ? undefined : value.label;
  };
  const windows = () => {
    const value = state();
    return value.status === "ready" ? value.windows : undefined;
  };
  const updated = () => {
    const { updatedAt } = state();
    return updatedAt === undefined ? undefined : updatedLabel(updatedAt);
  };
  const title = (window: QuotaWindow) => {
    const duration = windowLabel(window.durationSeconds);
    return window.group ? `${window.group} · ${duration}` : duration;
  };

  return (
    <box flexDirection="column">
      <text fg={theme().base} wrapMode="none" truncate>
        <strong>{label() ? `OpenAI · ${label()}` : "OpenAI"}</strong>
      </text>
      <Switch>
        <Match when={state().status === "loading"}>
          <text fg={theme().muted}>Loading usage…</text>
        </Match>
        <Match when={state().status === "unavailable"}>
          <text fg={theme().muted}>Usage unavailable</text>
        </Match>
        <Match when={state().status === "no-subscription"}>
          <text fg={theme().muted}>No ChatGPT OAuth account</text>
        </Match>
        <Match when={windows()}>
          {(items) => (
            <For each={items()}>
              {(window) => {
                const bar = usageBar(window.usedPercent);
                return (
                  <box flexDirection="column" marginTop={1}>
                    <text fg={theme().base} wrapMode="none" truncate>
                      {title(window)}
                    </text>
                    <box flexDirection="row">
                      <text fg={theme().feedback[bar.color].base} wrapMode="none">
                        {bar.filled}
                      </text>
                      <text fg={theme().muted} wrapMode="none">
                        {bar.empty}
                      </text>
                      <text fg={theme().base} marginLeft={1} wrapMode="none">
                        {window.usedPercent}%
                      </text>
                    </box>
                    <text fg={theme().muted}>{resetLabel(window.resetsAt, props.now())}</text>
                  </box>
                );
              }}
            </For>
          )}
        </Match>
      </Switch>
      <Show when={updated()}>
        <text fg={theme().muted}>{updated()}</text>
      </Show>
    </box>
  );
}

export default Plugin.define({
  id: "openai-limits",
  setup(context) {
    const [state, setState] = createSignal<ViewState>({ status: "loading" });
    const [now, setNow] = createSignal(Date.now());
    const removeSlot = context.ui.slot({
      append: "sidebar.content",
      render: () => <UsageBlock context={context} state={state} now={now} />,
    });
    const stop = startUsageUpdates(
      context.data,
      (signal) =>
        context.client.rpc(OpenAILimits).usage(
          {},
          {
            location: context.location ?? context.data.location.default(),
            signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          },
        ),
      setState,
      () => setNow(Date.now()),
    );
    return () => {
      stop();
      removeSlot();
    };
  },
});

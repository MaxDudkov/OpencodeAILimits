/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui";
import { MouseButton } from "@opentui/core";
import {
  createMemo,
  createRenderEffect,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import { usageErrorLabel } from "./errors.ts";
import {
  accountHeaderLayout,
  resetLabel,
  updatedLabel,
  usageBar,
  windowLabel,
} from "./presentation.ts";
import { OpenAILimits, type QuotaWindow } from "./rpc.ts";
import { startUsageUpdates, type ViewState } from "./updates.ts";

function UsageBlock({ context }: { context: Plugin.Context }) {
  const [state, setState] = createSignal<ViewState>({ status: "loading" });
  const [now, setNow] = createSignal(Date.now());
  const location = createMemo(
    () => {
      const { directory, workspaceID } = context.location ?? context.data.location.default();
      return workspaceID === undefined ? { directory } : { directory, workspaceID };
    },
    undefined,
    {
      equals: (a, b) => a.directory === b.directory && a.workspaceID === b.workspaceID,
    },
  );
  let viewer: ReturnType<typeof startUsageUpdates> | undefined;
  createRenderEffect(
    on(location, (scope) => {
      const options = (signal: AbortSignal) => ({
        location: scope,
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
      setNow(Date.now());
      const current = startUsageUpdates(
        context.data,
        (signal) => context.client.rpc(OpenAILimits).accounts({}, options(signal)),
        (credentialID, signal) =>
          context.client.rpc(OpenAILimits).usage({ credentialID }, options(signal)),
        setState,
        () => setNow(Date.now()),
      );
      viewer = current;
      onCleanup(current.stop);
    }),
  );
  const navigate = (direction: -1 | 1) => viewer?.navigate(direction);

  const theme = () => context.theme.text;
  const header = () => state().header;
  const canNavigate = () => header()?.canNavigate === true;
  const [headerWidth, setHeaderWidth] = createSignal(0);
  const layout = createMemo(() => accountHeaderLayout(headerWidth(), header()));
  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "openai-limits.previous-account",
        title: "View previous OpenAI account",
        palette: true,
        enabled: canNavigate,
        run: () => navigate(-1),
      },
      {
        id: "openai-limits.next-account",
        title: "View next OpenAI account",
        palette: true,
        enabled: canNavigate,
        run: () => navigate(1),
      },
    ],
  }));

  const windows = () => {
    const value = state();
    return value.status === "ready" ? value.windows : undefined;
  };
  const updated = () => {
    const value = state();
    if (value.status === "ready") {
      return `${value.stale ? "Stale · " : ""}${updatedLabel(value.updatedAt)}`;
    }
  };
  const errorLabel = () => {
    const value = state();
    return value.status === "unavailable" ? usageErrorLabel[value.reason] : undefined;
  };
  const title = (window: QuotaWindow) => {
    const duration = windowLabel(window.durationSeconds);
    return window.group ? `${window.group} · ${duration}` : duration;
  };

  function Chevron({ direction }: { direction: -1 | 1 }) {
    return (
      <box
        flexShrink={0}
        onMouseUp={(event) => {
          if (event.button !== MouseButton.LEFT) return;
          event.stopPropagation();
          navigate(direction);
        }}
      >
        <text fg={theme().base}>{direction < 0 ? "‹" : "›"}</text>
      </box>
    );
  }

  return (
    <box flexDirection="column">
      <box
        flexDirection="row"
        alignSelf="stretch"
        height={1}
        gap={layout().gap}
        overflow="hidden"
        onSizeChange={function () {
          setHeaderWidth(this.width);
        }}
      >
        <Show when={layout().prefix}>
          <text fg={theme().base} flexShrink={0} wrapMode="none">
            <strong>OpenAI</strong>
          </text>
        </Show>
        <Show when={canNavigate()}>
          <Chevron direction={-1} />
        </Show>
        <Show when={header()?.label}>
          <text fg={theme().base} flexShrink={1} minWidth={0} wrapMode="none" truncate>
            {header()?.label}
          </text>
        </Show>
        <Show when={header()?.active}>
          <text fg={theme().muted} flexShrink={0} wrapMode="none">
            ★
          </text>
        </Show>
        <Show when={canNavigate()}>
          <Chevron direction={1} />
          <Show when={layout().position}>
            <text fg={theme().muted} flexShrink={0} wrapMode="none">
              {header()?.position}
            </text>
          </Show>
        </Show>
      </box>
      <Switch>
        <Match when={state().status === "loading"}>
          <text fg={theme().muted}>Loading usage…</text>
        </Match>
        <Match when={state().status === "reloading"}>
          <text fg={theme().muted}>Plugin reloading…</text>
        </Match>
        <Match when={errorLabel()}>
          {(message) => <text fg={theme().muted}>{message()}</text>}
        </Match>
        <Match when={state().status === "no-subscription"}>
          <text fg={theme().muted}>No active ChatGPT OAuth account</text>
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
                      <text
                        fg={
                          bar.color === "error"
                            ? "#EF4444"
                            : bar.color === "warning"
                              ? "#FACC15"
                              : theme().feedback.success.base
                        }
                        wrapMode="none"
                      >
                        {bar.filled}
                      </text>
                      <text fg={theme().muted} wrapMode="none">
                        {bar.empty}
                      </text>
                      <text fg={theme().base} marginLeft={1} wrapMode="none">
                        {bar.remaining}% left
                      </text>
                    </box>
                    <text fg={theme().muted}>{resetLabel(window.resetsAt, now())}</text>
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
    return context.ui.slot({
      append: "sidebar.content",
      render: () => <UsageBlock context={context} />,
    });
  },
});

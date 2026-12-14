import * as v from "valibot";
import { networkFailure } from "./errors.ts";
import { quotaWindow, type FailureReason, type QuotaWindow } from "./rpc.ts";

const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const REQUEST_TIMEOUT_MS = 8_000;

export function cleanLabel(label: unknown): string | undefined {
  if (typeof label !== "string") return;
  const text = label.replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, " ").trim();
  return Array.from(text).slice(0, 80).join("") || undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

export function parseQuota(payload: unknown): QuotaWindow[] {
  const result: QuotaWindow[] = [];
  function addWindows(limit: unknown, group?: string) {
    const data = record(limit);
    for (const window of [data?.primary_window, data?.secondary_window]) {
      const entry = record(window);
      if (!entry) continue;
      const parsed = v.safeParse(quotaWindow, {
        ...(group === undefined ? {} : { group }),
        durationSeconds: entry.limit_window_seconds,
        usedPercent: entry.used_percent,
        resetsAt: entry.reset_at,
      });
      if (parsed.success) result.push(parsed.output);
    }
  }

  const data = record(payload);
  addWindows(data?.rate_limit);
  if (Array.isArray(data?.additional_rate_limits)) {
    for (const entry of data.additional_rate_limits) {
      const extra = record(entry);
      const group = cleanLabel(extra?.limit_name) ?? cleanLabel(extra?.metered_feature);
      if (group) addWindows(extra?.rate_limit, group);
    }
  }
  return result;
}

export async function fetchQuota(
  access: string,
  accountID: unknown,
  signal: AbortSignal,
  request = fetch,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<
  { status: "ready"; windows: QuotaWindow[] } | { status: "unavailable"; reason: FailureReason }
> {
  signal.throwIfAborted();
  const headers = new Headers({
    Accept: "application/json",
    Authorization: `Bearer ${access}`,
  });
  if (typeof accountID === "string" && accountID) {
    headers.set("ChatGPT-Account-Id", accountID);
  }

  const timeout = new AbortController();
  const bounded = AbortSignal.any([signal, timeout.signal]);
  const deadline = setTimeout(() => timeout.abort(), timeoutMs);
  try {
    const response = await request(USAGE_URL, {
      method: "GET",
      headers,
      redirect: "error",
      cache: "no-store",
      signal: bounded,
    });
    bounded.throwIfAborted();
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const { status } = response;
      const reason =
        status === 401
          ? "auth-rejected"
          : status === 403
            ? "access-denied"
            : status === 429
              ? "rate-limited"
              : status >= 500
                ? "upstream"
                : "unknown";
      return { status: "unavailable", reason };
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      bounded.throwIfAborted();
      return { status: "unavailable", reason: "invalid-response" };
    }
    bounded.throwIfAborted();
    const windows = parseQuota(payload);
    return windows.length
      ? { status: "ready", windows }
      : { status: "unavailable", reason: "invalid-response" };
  } catch (error) {
    signal.throwIfAborted();
    return {
      status: "unavailable",
      reason: timeout.signal.aborted ? "timeout" : (networkFailure(error) ?? "unknown"),
    };
  } finally {
    clearTimeout(deadline);
  }
}

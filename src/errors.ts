import type { FailureReason } from "./rpc.ts";

type ViewFailureReason = FailureReason | "rpc-unavailable" | "rpc-invalid-request";
export type ViewFailure = { status: "unavailable"; reason: ViewFailureReason };

export const usageErrorLabel: Record<ViewFailureReason, string> = {
  timeout: "Usage request timed out",
  network: "Network error while loading usage",
  "auth-rejected": "Authorization rejected (401)",
  "access-denied": "Access denied (403)",
  "rate-limited": "Usage request rate limited (429)",
  upstream: "ChatGPT usage service failed",
  "invalid-response": "Invalid usage response",
  "unsupported-login": "This OpenAI login does not support usage",
  "account-unavailable": "OpenAI account unavailable",
  cancelled: "Usage request cancelled",
  "rpc-unavailable": "OpenAI Limits plugin unavailable",
  "rpc-invalid-request": "Invalid plugin request or method",
  unknown: "Usage unavailable",
};

function errorCode(error: unknown) {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

export function networkFailure(error: unknown): "timeout" | "network" | undefined {
  const code = errorCode(error) ?? (error instanceof Error ? errorCode(error.cause) : undefined);
  switch (code) {
    case "ETIMEDOUT":
    case "UND_ERR_CONNECT_TIMEOUT":
      return "timeout";
    case "EAI_AGAIN":
    case "ENOTFOUND":
    case "ECONNREFUSED":
    case "ECONNRESET":
    case "EHOSTUNREACH":
    case "ENETUNREACH":
    case "UND_ERR_SOCKET":
      return "network";
  }
}

export function rpcFailure(error: unknown): ViewFailureReason {
  if (!error || typeof error !== "object") return "unknown";
  // The Promise RPC wrapper throws { type, message, data? } for declared RPC errors.
  if ("type" in error && "message" in error && typeof error.message === "string") {
    switch (error.type) {
      case "rpc.unavailable":
        return "rpc-unavailable";
      case "rpc.method_not_found":
      case "rpc.invalid_input":
        return "rpc-invalid-request";
      case "rpc.invalid_output":
        return "invalid-response";
    }
    return "unknown";
  }
  if ("_tag" in error) {
    switch (error._tag) {
      case "InvalidRequestError":
        return "rpc-invalid-request";
      case "UnauthorizedError":
        return "auth-rejected";
      case "ForbiddenError":
        return "access-denied";
      // The 2.5.1 native CLI bridge rebuilds declared failures as Error with _tag "Error".
      case "Error":
        if (error instanceof Error) {
          if (error.message === "RPC is unavailable: openai-limits") return "rpc-unavailable";
          if (
            error.message === "Unknown RPC method: openai-limits.accounts" ||
            error.message === "Unknown RPC method: openai-limits.usage"
          ) {
            return "rpc-invalid-request";
          }
        }
    }
  }
  if (error instanceof DOMException) {
    if (error.name === "TimeoutError") return "timeout";
    if (error.name === "AbortError") return "cancelled";
  }
  if (error instanceof Error && error.name === "ClientError" && "reason" in error) {
    switch (error.reason) {
      case "MalformedResponse":
      case "UnsupportedContentType":
        return "invalid-response";
      case "UnexpectedStatus":
        if (error.cause && typeof error.cause === "object" && "status" in error.cause) {
          switch (error.cause.status) {
            case 401:
              return "auth-rejected";
            case 403:
              return "access-denied";
            case 429:
              return "rate-limited";
            case 499:
              return "cancelled";
          }
        }
        break;
      case "Transport":
        if (error.cause instanceof DOMException) {
          if (error.cause.name === "TimeoutError") return "timeout";
          if (error.cause.name === "AbortError") return "cancelled";
        }
        return networkFailure(error.cause) ?? "unknown";
    }
  }
  return "unknown";
}

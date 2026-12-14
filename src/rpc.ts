import { Rpc } from "@opencode/plugin/rpc";
import * as v from "valibot";

export const OPENAI = "openai";

const label = v.pipe(v.string(), v.nonEmpty(), v.maxLength(160));
const credentialID = v.pipe(v.string(), v.nonEmpty());
const account = v.strictObject({ id: credentialID, label });
const failureReason = v.picklist([
  "timeout",
  "network",
  "auth-rejected",
  "access-denied",
  "rate-limited",
  "upstream",
  "invalid-response",
  "unsupported-login",
  "account-unavailable",
  "cancelled",
  "unknown",
]);
export type FailureReason = v.InferOutput<typeof failureReason>;

const accountList = v.variant("status", [
  v.strictObject({
    status: v.literal("ready"),
    accounts: v.array(account),
    active: v.optional(account),
  }),
  v.strictObject({ status: v.literal("unavailable"), reason: failureReason }),
]);
export type AccountList = v.InferOutput<typeof accountList>;

const positiveInt = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
export const quotaWindow = v.strictObject({
  group: v.optional(label),
  durationSeconds: positiveInt,
  usedPercent: v.pipe(v.number(), v.finite(), v.minValue(0), v.maxValue(100)),
  resetsAt: positiveInt,
});
export type QuotaWindow = v.InferOutput<typeof quotaWindow>;

const snapshot = v.variant("status", [
  v.strictObject({
    status: v.literal("ready"),
    label,
    windows: v.pipe(v.array(quotaWindow), v.minLength(1)),
  }),
  v.strictObject({
    status: v.literal("unavailable"),
    reason: failureReason,
    label: v.optional(label),
  }),
  v.strictObject({ status: v.literal("no-subscription"), label: v.optional(label) }),
]);
export type Snapshot = v.InferOutput<typeof snapshot>;

export const OpenAILimits = Rpc.define({
  id: "openai-limits",
  methods: {
    accounts: { input: v.strictObject({}), output: accountList },
    usage: { input: v.strictObject({ credentialID: v.optional(credentialID) }), output: snapshot },
  },
  events: {},
});

const BAR_WIDTH = 16;
const units = [
  [604_800, "week", "w"],
  [86_400, "day", "d"],
  [3_600, "hour", "h"],
  [60, "minute", "m"],
  [1, "second", "s"],
] as const;

export function accountHeaderLayout(
  width: number,
  header: { label?: string; active: boolean; canNavigate: boolean; position?: string } | undefined,
) {
  const name = header?.label ? stringWidth(header.label) : 0;
  const arrows = header?.canNavigate ? 2 : 0;
  const marker = header?.active ? 1 : 0;
  const fixed = (arrows ? stringWidth("‹›") : 0) + (marker ? stringWidth("★") : 0);
  const parts = arrows + marker + Number(name > 0);
  const spaces = Math.max(0, parts - 1);
  // Keep up to eight name cells before adding spacing, then optional chrome.
  const reservedName = Math.min(name, 8);
  const gap = width >= fixed + spaces + reservedName ? 1 : 0;
  const withPrefix = fixed + spaces * gap + reservedName + stringWidth("OpenAI") + gap;
  const prefix = parts === 0 || width >= withPrefix;
  const position =
    prefix &&
    arrows > 0 &&
    !!header?.position &&
    width >= withPrefix + gap + stringWidth(header.position);
  return { gap, prefix, position };
}

export function windowLabel(seconds: number): string {
  for (const [size, name] of units) {
    if (seconds % size === 0) {
      const count = seconds / size;
      if (size === 604_800 && count === 1) return "Week";
      return `${count} ${name}${count === 1 ? "" : "s"}`;
    }
  }
  return `${seconds} seconds`;
}

export function resetLabel(resetsAt: number, now: number): string {
  let seconds = Math.ceil(resetsAt - now / 1_000);
  if (seconds <= 0) return "Reset due";
  const parts: string[] = [];
  for (const [size, , suffix] of units) {
    const count = Math.floor(seconds / size);
    if (count) parts.push(`${count}${suffix}`);
    seconds %= size;
    if (parts.length === 2 || (parts.length && size === 60)) break;
  }
  return `Resets in ${parts.join(" ")}`;
}

export function updatedLabel(updatedAt: number): string {
  const date = new Date(updatedAt);
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  return `Updated at ${time}`;
}

export function usageBar(used: number) {
  const remaining = Number((100 - Math.min(100, Math.max(0, used))).toFixed(10));
  const filled = remaining > 0 ? Math.max(1, Math.round((remaining / 100) * BAR_WIDTH)) : 0;
  const color = remaining <= 10 ? "error" : remaining <= 30 ? "warning" : "success";
  return {
    filled: "█".repeat(filled),
    empty: "░".repeat(BAR_WIDTH - filled),
    color,
    remaining,
  } as const;
}
import stringWidth from "string-width";

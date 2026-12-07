const BAR_WIDTH = 16;
const units = [
  [604_800, "week", "w"],
  [86_400, "day", "d"],
  [3_600, "hour", "h"],
  [60, "minute", "m"],
  [1, "second", "s"],
] as const;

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
  const filled = Math.round((remaining / 100) * BAR_WIDTH);
  const color = remaining <= 10 ? "error" : remaining <= 30 ? "warning" : "success";
  return {
    filled: "█".repeat(filled),
    empty: "░".repeat(BAR_WIDTH - filled),
    color,
    remaining,
  } as const;
}

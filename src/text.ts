const FOCUS = /error|fail|econn|unknown option|cannot find|timeout|exception|not found/i;

export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").replace(/<!--/g, "< !--").trim();
}

export function safeExcerpt(text: string): string {
  const one = oneLine(text);
  if (one.length <= 240) return one;
  const match = FOCUS.exec(one);
  if (match && match.index > 60) {
    const start = Math.max(0, match.index - 60);
    return `…${one.slice(start, start + 220)}`;
  }
  return `${one.slice(0, 220)}…`;
}

export function roundConfidence(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatConfidence(value: number): string {
  return roundConfidence(value).toFixed(2);
}

export function isoTimestamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

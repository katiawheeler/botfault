const SECRET_PATTERNS: readonly RegExp[] = [
  /ghp_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /gho_[A-Za-z0-9]{20,}/g,
  /ghu_[A-Za-z0-9]{20,}/g,
  /ghs_[A-Za-z0-9]{20,}/g,
  /ghr_[A-Za-z0-9]{20,}/g,
  /sk-ant-[A-Za-z0-9_-]{10,}/g,
  /sk-[A-Za-z0-9]{20,}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /npm_[A-Za-z0-9]{20,}/g,
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /(api[_-]?key|token|secret|password|authorization)\s*[=:]\s*["']?[^\s"']+/gi,
];

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const ANSI = new RegExp(`${ESC}(?:\\[[0-9;]*[A-Za-z]|\\][^${BEL}]*(?:${BEL}|${ESC}\\\\))`, "g");

export function stripAnsi(input: string): string {
  return input.replace(ANSI, "");
}

export function redactText(input: string): string {
  let text = input;
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, (match) => {
      const key = match.match(/^[A-Za-z_-]+\s*[=:]/);
      if (key) return `${key[0]} [REDACTED]`;
      return "[REDACTED]";
    });
  }
  return text;
}

export function publicError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactText(message).slice(0, 500);
}

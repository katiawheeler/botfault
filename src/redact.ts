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
  /authorization\s*:\s*(?:basic|bearer)\s+\S+/gi,
  /Bearer\s+\S+/gi,
  /(["'])?(api[_-]?key|token|secret|password|authorization)\1\s*[:=]\s*["'][^"'\n]*["']/gi,
  /(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*\S+/gi,
];

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);

export function stripAnsi(input: string): string {
  const kept: string[] = [];
  let unterminatedUntil = -1;
  for (let index = 0; index < input.length; index += 1) {
    if (input[index] !== ESC) {
      kept.push(input[index] ?? "");
      continue;
    }
    const next = input[index + 1];
    if (next === "[") {
      const end = csiEnd(input, index + 2);
      if (end > index) {
        index = end;
        continue;
      }
    } else if (next === "]") {
      if (index < unterminatedUntil) {
        kept.push(ESC);
        continue;
      }
      const found = oscEnd(input, index + 2);
      if (found.end > index) {
        index = found.end;
        continue;
      }
      unterminatedUntil = found.next;
    }
    kept.push(ESC);
  }
  return kept.join("");
}

function csiEnd(input: string, start: number): number {
  const limit = Math.min(input.length, start + 32);
  for (let index = start; index < limit; index += 1) {
    const code = input.charCodeAt(index);
    if (code >= 0x40 && code <= 0x7e) return index;
  }
  return -1;
}

function oscEnd(input: string, start: number): { end: number; next: number } {
  for (let index = start; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    if (code === BEL.charCodeAt(0)) return { end: index, next: index + 1 };
    if (code === 0x1b && input[index + 1] === "\\") return { end: index + 1, next: index + 2 };
    if (code === 0x0a || code === 0x0d) return { end: -1, next: index };
  }
  return { end: -1, next: input.length };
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

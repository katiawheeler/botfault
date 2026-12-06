import { redactText, stripAnsi } from "./redact.js";
import { safeExcerpt } from "./text.js";
import type { Evidence } from "./types.js";

export interface LogLine {
  job: string;
  step: string;
  line: number;
  text: string;
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s?/;
const INTERESTING =
  /error|fail|exception|timeout|panic|econn|enotfound|eai_again|cannot find|could not|unknown option|missing script|not found|out of memory|killed|rate limit|##\[error\]|assertion|ts\d{3,}|erresolve|flaky|502|503|504/i;

const TAIL_CHARS = 2_000_000;

export function parseJobLog(job: string, raw: string): LogLine[] {
  const jobName = redactText(stripAnsi(job));
  let source = raw;
  let number = 0;
  if (raw.length > TAIL_CHARS) {
    const tail = logTail(raw, TAIL_CHARS);
    source = tail.source;
    number = tail.lineOffset;
  }
  const rows = source.split(/\r?\n/);
  const lines: LogLine[] = [];
  let step = "log";
  for (const row of rows) {
    number += 1;
    let text = stripAnsi(row).replace(TIMESTAMP, "");
    if (text.startsWith("##[group]")) {
      const name = redactText(text.slice("##[group]".length).trim());
      if (name) step = name;
      continue;
    }
    if (text.startsWith("##[endgroup]") || text.trim() === "") continue;
    text = redactText(text);
    lines.push({ job: jobName, step, line: number, text });
  }
  return lines;
}

export function findLines(lines: readonly LogLine[], pattern: RegExp, limit = 3): LogLine[] {
  const found: LogLine[] = [];
  for (const line of lines) {
    if (pattern.test(line.text)) {
      found.push(line);
      if (found.length >= limit) break;
    }
  }
  return found;
}

export function findLine(lines: readonly LogLine[], pattern: RegExp): LogLine | null {
  return findLines(lines, pattern, 1)[0] ?? null;
}

export function evidenceFrom(line: LogLine): Evidence {
  return {
    job: line.job,
    step: line.step,
    excerpt: safeExcerpt(line.text),
    line: line.line,
  };
}

export function capLines(lines: readonly LogLine[], maxChars: number, contextLines: number): LogLine[] {
  const keep = new Set<number>();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || !INTERESTING.test(line.text)) continue;
    const from = Math.max(0, i - contextLines);
    const to = Math.min(lines.length - 1, i + contextLines);
    for (let j = from; j <= to; j += 1) keep.add(j);
  }
  if (keep.size === 0) {
    const start = Math.max(0, lines.length - 40);
    for (let j = start; j < lines.length; j += 1) keep.add(j);
  }
  const selected: LogLine[] = [];
  let chars = 0;
  const indexes = [...keep].sort((a, b) => a - b);
  for (let n = indexes.length - 1; n >= 0; n -= 1) {
    const index = indexes[n];
    if (index === undefined) continue;
    const line = lines[index];
    if (!line) continue;
    chars += line.text.length + 1;
    if (chars > maxChars && selected.length > 0) break;
    selected.push(line);
  }
  selected.reverse();
  return selected;
}

function logTail(raw: string, tailChars: number): { source: string; lineOffset: number } {
  let start = raw.length - tailChars;
  if (start > 0 && raw[start - 1] !== "\n") {
    const newline = raw.indexOf("\n", start);
    if (newline < 0 || newline >= raw.length - 1) return { source: "", lineOffset: countNewlines(raw) };
    start = newline + 1;
  }
  return { source: raw.slice(start), lineOffset: countNewlines(raw.slice(0, start)) };
}

function countNewlines(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") count += 1;
  }
  return count;
}

export function mentionedTestFiles(lines: readonly LogLine[]): string[] {
  const found = new Set<string>();
  for (const line of lines) collectTestFiles(line.text, found);
  return [...found];
}

function collectTestFiles(text: string, found: Set<string>): void {
  const folded = text.toLowerCase();
  let index = 0;
  while (index < text.length) {
    if (!isPathChar(text[index] ?? "")) {
      index += 1;
      continue;
    }
    const runStart = index;
    while (index < text.length && isPathChar(text[index] ?? "")) index += 1;
    scanRun(text, folded, runStart, index, found);
  }
}

function scanRun(text: string, folded: string, runStart: number, runEnd: number, found: Set<string>): void {
  scanMarker(text, folded, runStart, runEnd, ".test.", true, found);
  scanMarker(text, folded, runStart, runEnd, ".spec.", true, found);
  scanMarker(text, folded, runStart, runEnd, "_test.py", false, found);
  scanMarker(text, folded, runStart, runEnd, "_test.go", false, found);
  scanPytest(text, folded, runStart, runEnd, found);
}

function scanMarker(
  text: string,
  folded: string,
  runStart: number,
  runEnd: number,
  marker: string,
  extension: boolean,
  found: Set<string>,
): void {
  let from = runStart;
  let segmentStart = runStart;
  let lastEnd = -1;
  while (from < runEnd) {
    const at = folded.indexOf(marker, from);
    if (at < 0 || at >= runEnd) break;
    const markerEnd = at + marker.length;
    if (markerEnd > runEnd) break;
    let slash = text.indexOf("/", segmentStart);
    while (slash >= 0 && slash < at) {
      if (lastEnd > runStart) addPath(text, runStart, lastEnd, found);
      lastEnd = -1;
      segmentStart = slash + 1;
      slash = text.indexOf("/", segmentStart);
    }
    from = markerEnd;
    if (at === runStart || !isNameChar(text[at - 1] ?? "")) continue;
    let end = markerEnd;
    if (extension) {
      while (end < runEnd && isAlnum(text[end] ?? "")) end += 1;
      if (end === markerEnd) continue;
    }
    lastEnd = end;
  }
  if (lastEnd > runStart) addPath(text, runStart, lastEnd, found);
}

function scanPytest(text: string, folded: string, runStart: number, runEnd: number, found: Set<string>): void {
  let from = runStart;
  while (from < runEnd) {
    const at = folded.indexOf("test_", from);
    if (at < 0 || at >= runEnd || at + 5 > runEnd) return;
    from = at + 5;
    if (at > runStart && isNameChar(text[at - 1] ?? "")) continue;
    let nameEnd = at;
    while (nameEnd < runEnd && isNameChar(text[nameEnd] ?? "")) nameEnd += 1;
    from = nameEnd;
    const rel = folded.slice(at, nameEnd).lastIndexOf(".py");
    if (rel < 5) continue;
    addPath(text, runStart, at + rel + 3, found);
  }
}

function addPath(text: string, start: number, end: number, found: Set<string>): void {
  if (end <= start) return;
  const raw = text.slice(start, end);
  if (!raw || raw.includes("//")) return;
  let path = raw;
  while (path.startsWith("./")) path = path.slice(2);
  if (!path || path.includes("//")) return;
  found.add(path);
}

function isPathChar(char: string): boolean {
  return isNameChar(char) || char === "/";
}

function isNameChar(char: string): boolean {
  return isAlnum(char) || char === "_" || char === "." || char === "-";
}

function isAlnum(char: string): boolean {
  const code = char.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

export function changedTouchesTests(changed: readonly string[], tests: readonly string[]): boolean {
  for (const changedPath of changed) {
    const left = changedPath.replace(/\\/g, "/").replace(/^\.\//, "");
    for (const testPath of tests) {
      const right = testPath.replace(/\\/g, "/").replace(/^\.\//, "");
      if (left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`)) return true;
    }
  }
  return false;
}

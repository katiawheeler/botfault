import type { History } from "./types.js";
import { emptyHistory } from "./types.js";
import { isTrustedStickyAuthor, STICKY_MARKER } from "./people.js";

const HISTORY_PREFIX = "<!-- botfault:history ";

export function historyMarker(history: History): string {
  const payload = {
    attempt: history.attempt,
    reruns: history.reruns,
    handbacks: history.handbacks,
    rerun_run_ids: history.rerun_run_ids,
  };
  return `${HISTORY_PREFIX}${JSON.stringify(payload)} -->`;
}

export function parseHistory(body: string | null | undefined): History {
  if (!body) return emptyHistory();
  const start = body.indexOf(HISTORY_PREFIX);
  if (start < 0) return emptyHistory();
  const jsonStart = start + HISTORY_PREFIX.length;
  const end = body.indexOf(" -->", jsonStart);
  if (end < 0) return emptyHistory();
  try {
    const value: unknown = JSON.parse(body.slice(jsonStart, end));
    if (!value || typeof value !== "object") return emptyHistory();
    const record = value as Record<string, unknown>;
    return {
      attempt: nonNegative(record.attempt),
      reruns: nonNegative(record.reruns),
      handbacks: nonNegative(record.handbacks),
      rerun_run_ids: Array.isArray(record.rerun_run_ids)
        ? record.rerun_run_ids.filter((item): item is number => typeof item === "number")
        : [],
    };
  } catch {
    return emptyHistory();
  }
}

export function historyFromComments(
  comments: readonly { userLogin: string; userType: string; body: string }[],
  writer: { login: string; type: string } | null = null,
): History {
  let merged = emptyHistory();
  let found = false;
  for (const comment of comments) {
    if (!comment.body.includes(STICKY_MARKER)) continue;
    if (!isTrustedStickyAuthor(comment.userLogin, comment.userType, writer)) continue;
    found = true;
    merged = mergeHistory(merged, parseHistory(comment.body));
  }
  return found ? merged : emptyHistory();
}

function mergeHistory(left: History, right: History): History {
  const ids = new Set<number>([...left.rerun_run_ids, ...right.rerun_run_ids]);
  return {
    attempt: Math.max(left.attempt, right.attempt),
    reruns: Math.max(left.reruns, right.reruns),
    handbacks: Math.max(left.handbacks, right.handbacks),
    rerun_run_ids: [...ids],
  };
}

function nonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

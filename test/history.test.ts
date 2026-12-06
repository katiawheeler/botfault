import { describe, expect, it } from "vitest";
import { historyMarker, parseHistory } from "../src/history.js";

describe("history marker", () => {
  it("round-trips the counters", () => {
    const marker = historyMarker({
      attempt: 2,
      reruns: 1,
      handbacks: 0,
      rerun_run_ids: [123],
    });
    expect(parseHistory(`<!-- botfault:sticky -->\n${marker}\n`)).toEqual({
      attempt: 2,
      reruns: 1,
      handbacks: 0,
      rerun_run_ids: [123],
    });
  });
});

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const TAGLINE = "Why did the bot's PR fail? botfault tells you, then fixes or escalates it.";

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === "coverage") continue;
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) found.push(...filesUnder(path));
    else if (/\.(ts|yml|yaml|md|json)$/.test(entry) && entry !== "package-lock.json") found.push(path);
  }
  return found;
}

describe("project metadata", () => {
  it("uses the tagline in the readme, action, and package", () => {
    expect(readFileSync("README.md", "utf8").startsWith(TAGLINE)).toBe(true);
    expect(readFileSync("package.json", "utf8")).toContain(`"description": "${TAGLINE}"`);
    expect(readFileSync("action.yml", "utf8")).toContain(`description: "${TAGLINE}"`);
  });

  it("does not use retired names or unrelated product names", () => {
    const blob = filesUnder(".").map((path) => readFileSync(path, "utf8")).join("\n").toLowerCase();
    for (const word of ["git" + "blame", "van" + "ta"]) {
      expect(blob, word).not.toContain(word);
    }
  });

  it("has no action that pushes or merges", () => {
    const blob = filesUnder("src").map((path) => readFileSync(path, "utf8")).join("\n");
    expect(blob).not.toContain("createOrUpdateFileContents");
    expect(blob).not.toContain("pulls.merge");
    expect(blob).not.toContain("repos.merge");
    expect(blob).not.toContain("git push");
    expect(blob).not.toContain("/merges");
  });

  it("asks for read access to contents in the workflows", () => {
    const workflow = readFileSync(".github/workflows/botfault.yml", "utf8");
    expect(workflow).toContain("contents: read");
    expect(workflow).not.toContain("contents: write");
    expect(workflow).toContain("dry-run: true");
    expect(workflow).toContain("actions/checkout@v4");
    expect(workflow).toContain("ref: ${{ github.event.repository.default_branch }}");
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toContain("uses: ./");
    expect(workflow).not.toContain("uses: $/");
  });
});

import { describe, expect, it } from "vitest";
import { matchCodeowners } from "../src/codeowners.js";

const sample = `
# default
* @katiawheeler
*.ts @typescript-owner
/docs/ @acme/docs
`;

describe("CODEOWNERS", () => {
  it("uses the last matching pattern for each path", () => {
    expect(matchCodeowners(sample, ["src/a.ts", "docs/guide.md"])).toEqual({
      reviewers: ["typescript-owner"],
      teams: ["docs"],
    });
  });

  it("falls back to the default owner", () => {
    expect(matchCodeowners(sample, ["README.md"])).toEqual({
      reviewers: ["katiawheeler"],
      teams: [],
    });
  });

  it("matches a double-star pattern at the repository root", () => {
    expect(matchCodeowners("* @general\n**/*.ts @typescript-owner\n", ["index.ts"]).reviewers).toEqual([
      "typescript-owner",
    ]);
  });

  it("matches an unanchored directory rule at any depth", () => {
    expect(matchCodeowners("* @general\ndocs/ @docs\n", ["packages/docs/guide.md"]).reviewers).toEqual(["docs"]);
  });

  it("does not treat embedded stars as an optional directory", () => {
    expect(matchCodeowners("* @general\nlib**/index.ts @library\n", ["libindex.ts"]).reviewers).toEqual([
      "general",
    ]);
    expect(matchCodeowners("* @general\nlib**/index.ts @library\n", ["lib/index.ts"]).reviewers).toEqual([
      "library",
    ]);
  });

  it("matches nested files under a terminal double star", () => {
    expect(matchCodeowners("* @general\n/docs/** @docs\n", ["docs/api/client.ts"]).reviewers).toEqual(["docs"]);
    expect(matchCodeowners("* @general\n/docs/** @docs\n", ["docs/guide.md"]).reviewers).toEqual(["docs"]);
  });

  it("lets an ownerless rule clear an earlier owner", () => {
    expect(matchCodeowners("* @general\n/generated/\n", ["generated/client.ts"])).toEqual({
      reviewers: [],
      teams: [],
    });
  });
});

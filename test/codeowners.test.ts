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
});

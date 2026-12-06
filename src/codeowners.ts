export interface CodeownerMatch {
  reviewers: string[];
  teams: string[];
}

export function matchCodeowners(content: string, paths: readonly string[]): CodeownerMatch {
  const rules = parseRules(content);
  const targets = paths.length > 0 ? paths : ["README.md"];
  const owners = new Set<string>();
  for (const path of targets) {
    let matched: string[] = [];
    for (const rule of rules) {
      if (codeownersMatch(rule.pattern, path)) matched = rule.owners;
    }
    for (const owner of matched) owners.add(owner);
  }
  const reviewers: string[] = [];
  const teams: string[] = [];
  for (const owner of owners) {
    if (!owner.startsWith("@")) continue;
    const name = owner.slice(1);
    if (name.includes("/")) {
      const slug = name.split("/")[1];
      if (slug) teams.push(slug);
    } else if (name) {
      reviewers.push(name);
    }
  }
  return { reviewers, teams };
}

interface OwnerRule {
  pattern: string;
  owners: string[];
}

function parseRules(content: string): OwnerRule[] {
  const rules: OwnerRule[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const pattern = parts[0];
    if (!pattern) continue;
    rules.push({ pattern, owners: parts.slice(1) });
  }
  return rules;
}

export function codeownersMatch(pattern: string, path: string): boolean {
  const normalized = path.replace(/^\/+/, "").replace(/\\/g, "/");
  let source = pattern.trim();
  const anchored = source.startsWith("/");
  source = source.replace(/^\/+/, "");
  const directory = source.endsWith("/");
  if (directory) source = source.slice(0, -1);
  const body = globToRegExp(source);
  if (directory) {
    const rooted = anchored || source.includes("/");
    const prefix = rooted ? "^" : "(?:^|/)";
    return new RegExp(`${prefix}${body}(?:/|$)`).test(normalized);
  }
  if (!anchored && !pattern.includes("/")) return new RegExp(`(^|/)${body}$`).test(normalized);
  return new RegExp(`^${body}$`).test(normalized);
}

function globToRegExp(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern.startsWith("**/", i) && (i === 0 || pattern[i - 1] === "/")) {
      out += "(?:.*/)?";
      i += 2;
      continue;
    }
    if (pattern.startsWith("**", i)) {
      const terminal = i + 2 === pattern.length && (i === 0 || pattern[i - 1] === "/");
      out += terminal ? ".*" : "[^/]*[^/]*";
      i += 1;
      continue;
    }
    const char = pattern[i];
    if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}

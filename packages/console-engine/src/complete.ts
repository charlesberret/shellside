/**
 * Tab completion for the console engine.
 * First token completes against command names; later tokens complete
 * VFS paths (dirs get a trailing slash, files a trailing space).
 */

import { nodeAt, resolve, resolvePath, type VfsNode } from "./path.js";

export type CompletionCtx = {
  cmds: Record<string, unknown>;
  fs: VfsNode;
  cwd: string[];
  home: string[];
  aliases?: Record<string, string>;
  /**
   * Narrow path candidates per command. Gets the command name (lowercased) and
   * the arguments typed so far, the fragment being completed included.
   * Default: dirs and files, no dotfiles.
   */
  pathFilter?: (cmd: string, args: string[]) => PathFilter;
};

export type PathFilter = {
  /** Only directories (`cd`). */
  dirsOnly?: boolean;
  /** Only non-directories (`cat`, `less`). */
  filesOnly?: boolean;
  /** Include dotfiles (`ls -a`). */
  showHidden?: boolean;
};

export type Completion = {
  /** The completed input line (unchanged if no unique-ish match). */
  line: string;
  /** All candidates for display on a second Tab. */
  matches: string[];
  /** The completed line for each match, in `matches` order (what a cycle would pick). */
  lines: string[];
};

export function commonPrefix(strings: string[]): string {
  if (!strings.length) return "";
  let p = strings[0];
  for (const s of strings.slice(1)) {
    while (!s.startsWith(p)) p = p.slice(0, -1);
    if (!p) break;
  }
  return p;
}

/**
 * Complete `line`. First Tab (cycle=0) fills the longest common prefix;
 * repeat Tabs (cycle≥1) cycle through the matches.
 */
export function completeLine(line: string, ctx: CompletionCtx, cycle = 0): Completion {
  const endsSpace = /\s$/.test(line);
  const parts = line.split(/\s+/).filter(Boolean);
  const isFirst = parts.length <= 1 && !endsSpace;
  const frag = endsSpace ? "" : parts[parts.length - 1] || "";
  const prefix = endsSpace ? line : line.slice(0, line.length - frag.length);

  if (isFirst) {
    const names = Object.keys(ctx.cmds).sort();
    const hits = names.filter((n) => n.startsWith(frag));
    if (!hits.length) return { line, matches: [], lines: [] };
    const lines = hits.map((h) => h + " ");
    if (cycle >= 1 && hits.length > 1) {
      return { line: lines[(cycle - 1) % hits.length], matches: hits, lines };
    }
    const lcp = commonPrefix(hits);
    const completed = lcp.length > frag.length ? lcp : frag;
    return { line: completed + (hits.length === 1 ? " " : ""), matches: hits, lines };
  }

  // A flag is not a path.
  if (frag.startsWith("-")) return { line, matches: [], lines: [] };

  const cmd = (parts[0] || "").toLowerCase();
  const args = endsSpace ? [...parts.slice(1), ""] : parts.slice(1);
  const filter = ctx.pathFilter?.(cmd, args) ?? {};

  // Path completion: split fragment into dir part + name prefix. A typed dir
  // part resolves like `ls` does (falls back to home when missing under cwd).
  const slash = frag.lastIndexOf("/");
  const dirPart = slash === -1 ? "" : frag.slice(0, slash + 1);
  const namePart = slash === -1 ? frag : frag.slice(slash + 1);
  const dirSegs = dirPart
    ? resolvePath(ctx.cwd, ctx.home, ctx.fs, dirPart, ctx.aliases)
    : resolve(ctx.cwd, ctx.home, ".", ctx.aliases);
  const dirNode = nodeAt(ctx.fs, dirSegs);
  if (!dirNode || dirNode.t !== "d" || !dirNode.children) return { line, matches: [], lines: [] };
  const children = dirNode.children;
  const hits = Object.keys(children)
    .filter((n) => n.startsWith(namePart))
    .filter((n) => filter.showHidden || !n.startsWith("."))
    .filter((n) => {
      if (filter.dirsOnly) return children[n].t === "d";
      if (filter.filesOnly) return children[n].t !== "d";
      return true;
    })
    .sort();
  if (!hits.length) return { line, matches: [], lines: [] };
  const suffixOf = (n: string) => (children[n]?.t === "d" ? "/" : " ");
  const lines = hits.map((n) => prefix + dirPart + n + suffixOf(n));
  if (cycle >= 1 && hits.length > 1) {
    return { line: lines[(cycle - 1) % hits.length], matches: hits, lines };
  }
  if (hits.length === 1) return { line: lines[0], matches: hits, lines };
  const lcp = commonPrefix(hits);
  const chosen = lcp.length > namePart.length ? lcp : namePart;
  return { line: prefix + dirPart + chosen, matches: hits, lines };
}

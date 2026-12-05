import assert from "node:assert/strict";
import { test } from "node:test";
import { completeLine, commonPrefix } from "./complete.js";
import type { VfsNode } from "./path.js";

const fs: VfsNode = {
  t: "d",
  children: {
    "~": {
      t: "d",
      children: {
        "about.txt": { t: "f", body: "" },
        "about.md": { t: "f", body: "" },
        "packages": { t: "d", children: { "site.txt": { t: "f", body: "" } } },
        "pages": { t: "d", children: {} },
        ".secret": { t: "d", children: {} },
        ".plan": { t: "f", body: "" },
      },
    },
  },
};
const ctx = { cmds: { ls: 1, less: 1, cat: 1 }, fs, cwd: ["~"], home: ["~"] };

test("common prefix", () => {
  assert.equal(commonPrefix(["about", "abound"]), "abou");
  assert.equal(commonPrefix([]), "");
});

test("command completion", () => {
  assert.deepEqual(completeLine("l", ctx).line, "l"); // lcp unchanged
  assert.deepEqual(completeLine("l", ctx).matches, ["less", "ls"]);
  assert.deepEqual(completeLine("l", ctx, 1).line, "less "); // cycle on repeat tab
  assert.deepEqual(completeLine("l", ctx, 2).line, "ls ");
  assert.deepEqual(completeLine("ca", ctx).line, "cat ");
});

test("path completion", () => {
  assert.deepEqual(completeLine("cat about.t", ctx).line, "cat about.txt ");
  assert.deepEqual(completeLine("cat pack", ctx).line, "cat packages/");
});

const readers = new Set(["cat", "less"]);
const filtered = {
  ...ctx,
  cmds: { ...ctx.cmds, cd: 1 },
  pathFilter: (cmd: string, args: string[]) => ({
    dirsOnly: cmd === "cd",
    filesOnly: readers.has(cmd),
    showHidden: cmd === "ls" && args.some((a) => /^-[^-]*a/.test(a)),
  }),
};

test("pathFilter: cd sees dirs, cat sees files", () => {
  assert.deepEqual(completeLine("cd pa", filtered).matches, ["packages", "pages"]);
  assert.deepEqual(completeLine("cd ", filtered).matches, ["packages", "pages"]);
  assert.deepEqual(completeLine("cat ", filtered).matches, ["about.md", "about.txt"]);
  assert.deepEqual(completeLine("cat pa", filtered).matches, []);
});

test("pathFilter: dotfiles only with ls -a", () => {
  assert.deepEqual(completeLine("ls .", filtered).matches, []);
  assert.deepEqual(completeLine("ls -la .", filtered).matches, [".plan", ".secret"]);
  assert.deepEqual(completeLine("ls -a .s", filtered).line, "ls -a .secret/");
});

test("a flag is not completed as a path", () => {
  assert.deepEqual(completeLine("ls -l", filtered), { line: "ls -l", matches: [], lines: [] });
});

test("lines lists each match's completed line", () => {
  const r = completeLine("ls pa", filtered);
  assert.equal(r.line, "ls pa"); // no common prefix beyond "pa"
  assert.deepEqual(r.lines, ["ls packages/", "ls pages/"]);
  assert.deepEqual(completeLine("ls pa", filtered, 2).line, "ls pages/");
  assert.deepEqual(completeLine("cat ab", filtered).lines, ["cat about.md ", "cat about.txt "]);
});

test("a typed dir part falls back to home, as ls does", () => {
  const inPkgs = { ...filtered, cwd: ["~", "packages"] };
  assert.deepEqual(completeLine("ls pages/", inPkgs).matches, []);
  assert.deepEqual(completeLine("cat about.t", inPkgs).matches, []); // bare name: cwd only
  assert.deepEqual(completeLine("ls packages/s", inPkgs).line, "ls packages/site.txt ");
});

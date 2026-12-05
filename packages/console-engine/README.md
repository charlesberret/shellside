# @shellside/console-engine

Terminal mechanics for the console surface: tokenize, path resolution,
pipelines (`|`), the runner (echo/capture/history hooks), fs commands
(ls/cd/cat/tree/open/find), filter commands (grep/head/tail/wc/sort/uniq/diff/strings),
plus `createHistory` and `completeLine`. Everything site-flavored arrives by
injection.

```js
import { createRunner, createFsCommands, createFilterCommands, createHistory, completeLine } from "@shellside/console-engine";
```

## Tab completion

`completeLine(line, ctx, cycle)` completes the first word against `ctx.cmds`
and later words against the VFS. A host narrows path candidates per command
with `ctx.pathFilter(cmd, args)`, returning `{ dirsOnly, filesOnly, showHidden }`:

```js
completeLine("cd pa", {
  cmds, fs, cwd, home,
  pathFilter: (cmd, args) => ({
    dirsOnly: cmd === "cd",
    filesOnly: cmd === "cat" || cmd === "less",
    showHidden: cmd === "ls" && args.some((a) => /^-[^-]*a/.test(a)),
  }),
});
// → { line, matches, lines }: `lines[i]` is the completed line for `matches[i]`
```

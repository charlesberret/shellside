import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import yaml from "js-yaml";
import {
  isSafeCssValue,
  isSafeFontStack,
  mergeTokens,
  normalizePresetColors,
  validateTokenUpdate,
  type DesignTokens,
} from "./tokens.js";
import {
  createDesignTokens,
  createPalettePresets,
  DesignTokensError,
} from "./design-tokens-fs.js";
import { createFieldStyles } from "./field-styles-fs.js";

const KEYS = {
  sizes: ["base", "lg"],
  colors: ["ink", "cool"],
  fonts: ["sans", "mono"],
};
const DEFAULTS = {
  sizes: { base: "1rem", lg: "1.5rem" },
  colors: { ink: "#ddd", cool: "#3391f3" },
  fonts: { sans: "system-ui, sans-serif", mono: "ui-monospace" },
};

test("isSafeCssValue", () => {
  for (const ok of ["1rem", "#fff", "#a1b2c3", "clamp(1rem, 2vw, 3rem)", "rgb(1,2,3)", "inherit", "calc(1rem + 2px)", "var(--x, 1rem)"])
    assert.ok(isSafeCssValue(ok), ok);
  for (const bad of ["", "1rem;position:fixed", "url(x)", "/*x*/", "{", "a".repeat(200)])
    assert.ok(!isSafeCssValue(bad), bad);
});

test("isSafeCssValue: hex only at the lengths CSS accepts", () => {
  for (const ok of ["#abc", "#abcd", "#abcdef", "#abcdef12"]) assert.ok(isSafeCssValue(ok), ok);
  for (const bad of ["#ab", "#abcde", "#abcdef1", "#abcdef123", "#2c66a", "#f2385"])
    assert.ok(!isSafeCssValue(bad), bad);
});

test("isSafeFontStack", () => {
  assert.ok(isSafeFontStack('"Foo Bar", system-ui, sans-serif'));
  assert.ok(!isSafeFontStack('x;body{color:red}'));
});

test("mergeTokens merges only known keys and safe values", () => {
  const merged = mergeTokens(
    { sizes: { lg: "2rem", nope: "9rem", base: "url(evil)" }, colors: { cool: "#fff" } },
    DEFAULTS,
    KEYS,
  );
  assert.equal(merged.sizes.lg, "2rem");
  assert.equal(merged.sizes.base, "1rem");
  assert.equal(merged.sizes.nope, undefined);
  assert.equal(merged.colors.cool, "#ffffff");
  assert.equal(merged.fonts.sans, "system-ui, sans-serif");
});

test("design tokens fs: defaults on missing file, set writes, unsafe throws", async () => {
  const dirp = await mkdtemp(path.join(tmpdir(), "dt-"));
  const store = createDesignTokens({ contentRoot: dirp, defaults: DEFAULTS, keys: KEYS });
  assert.deepEqual((await store.load()).colors.ink, "#ddd");
  const next = await store.set({ colors: { cool: "#123456" } });
  assert.equal(next.colors.cool, "#123456");
  const disk = await readFile(store.filePath, "utf8");
  assert.ok(disk.includes("cool"));
  assert.deepEqual((await store.load()).colors.cool, "#123456");
  await assert.rejects(() => store.set({ sizes: { lg: "1rem;hack{}" } }));
  await rm(dirp, { recursive: true, force: true });
});

test("presets fs: round-trip, builtins reserved, unsafe names rejected", async () => {
  const dirp = await mkdtemp(path.join(tmpdir(), "pr-"));
  const presets = createPalettePresets({
    contentRoot: dirp,
    defaults: DEFAULTS,
    keys: KEYS,
    builtinPresets: () => [{ name: "default", note: "site", colors: { ...DEFAULTS.colors }, sizes: { ...DEFAULTS.sizes } }],
  });
  assert.equal((await presets.list())[0].name, "default");
  const saved = await presets.save("dusk", { tokens: DEFAULTS, note: "x" });
  assert.equal(saved.colors.cool, "#3391f3");
  assert.equal((await presets.get("dusk"))?.name, "dusk");
  await assert.rejects(() => presets.save("default", { tokens: DEFAULTS }));
  await assert.rejects(() => presets.save("../evil", { tokens: DEFAULTS }));
  assert.equal(await presets.remove("dusk"), true);
  assert.equal(await presets.remove("dusk"), false);
  await rm(dirp, { recursive: true, force: true });
});

test("palette preset save stores folded hex and does not replace the file on reject", async () => {
  const dirp = await mkdtemp(path.join(tmpdir(), "pr-hex-"));
  const presets = createPalettePresets({
    contentRoot: dirp,
    defaults: DEFAULTS,
    keys: KEYS,
  });
  const readBytes = async (): Promise<Buffer | null> => {
    try {
      return await readFile(presets.filePath);
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? (err as { code?: string }).code : "";
      if (code === "ENOENT") return null;
      throw err;
    }
  };
  const sameBytes = (a: Buffer | null, b: Buffer | null) =>
    a === null || b === null ? a === b : a.equals(b);
  try {
    const before = await readBytes();
    assert.equal(before, null);
    await assert.rejects(
      () =>
        presets.save("dusk", {
          tokens: {
            ...DEFAULTS,
            colors: { ink: "#abc", cool: "rgb(1,2,3)" },
          },
        }),
      DesignTokensError,
    );
    assert.ok(sameBytes(before, await readBytes()));

    const saved = await presets.save("dusk", {
      tokens: {
        ...DEFAULTS,
        colors: { ...DEFAULTS.colors, ink: "#abc" },
      },
    });
    assert.equal(saved.colors.ink, "#aabbcc");
    const parsed = yaml.load(await readFile(presets.filePath, "utf8")) as {
      presets?: Record<string, { colors?: Record<string, string> }>;
    };
    assert.equal(parsed.presets?.dusk?.colors?.ink, "#aabbcc");

    const written = await readBytes();
    await assert.rejects(
      () =>
        presets.save("night", {
          tokens: { ...DEFAULTS, colors: { ink: "cool" } },
        }),
      DesignTokensError,
    );
    assert.ok(sameBytes(written, await readBytes()));

    for (const value of ["var(--x)", "calc(1rem + 2px)"]) {
      await assert.rejects(
        () =>
          presets.save("night", {
            tokens: { ...DEFAULTS, colors: { ink: value } },
          }),
        DesignTokensError,
        value,
      );
      assert.ok(sameBytes(written, await readBytes()), value);
    }

    await assert.rejects(
      () =>
        presets.save("night", {
          tokens: {
            ...DEFAULTS,
            sizes: { base: "javascript:alert(1)" },
          },
        }),
      DesignTokensError,
    );
    assert.ok(sameBytes(written, await readBytes()));
  } finally {
    await rm(dirp, { recursive: true, force: true });
  }
});

const REJECTED_COLORS = [
  "cool",
  "rgb(1,2,3)",
  "hsl(0,0%,50%)",
  "#336699aa",
  "red",
  "javascript:alert(1)",
  "",
  "var(--x)",
  "calc(1rem + 2px)",
  "clamp(1rem, 2vw, 3rem)",
  "inherit",
  ";",
  "{}",
  "url(",
  "/*c*/",
];

test("design-token colors fold hex and a rejected write leaves the file bytes", async () => {
  assert.equal(validateTokenUpdate({ colors: { cool: "#abc" } }, KEYS).colors?.cool, "#aabbcc");
  assert.equal(validateTokenUpdate({ colors: { cool: "#AABBCC" } }, KEYS).colors?.cool, "#aabbcc");
  const merged = mergeTokens(
    { colors: { cool: "#abc", ink: "#AABBCC" }, sizes: { base: "1rem", lg: "clamp(1rem, 2vw, 3rem)" } },
    DEFAULTS,
    KEYS,
  );
  assert.equal(merged.colors.cool, "#aabbcc");
  assert.equal(merged.colors.ink, "#aabbcc");
  assert.equal(merged.sizes.base, "1rem");
  assert.equal(merged.sizes.lg, "clamp(1rem, 2vw, 3rem)");
  assert.equal(normalizePresetColors({ cool: "#ABC" }, DEFAULTS.colors, KEYS.colors)?.cool, "#aabbcc");
  assert.equal(normalizePresetColors({ cool: "rgb(1,2,3)" }, DEFAULTS.colors, KEYS.colors), null);
  const sized = validateTokenUpdate(
    { sizes: { base: "1rem", lg: "clamp(1rem, 2vw, 3rem)" } },
    KEYS,
  );
  assert.equal(sized.sizes?.base, "1rem");
  assert.equal(sized.sizes?.lg, "clamp(1rem, 2vw, 3rem)");

  const dirp = await mkdtemp(path.join(tmpdir(), "dt-hex-"));
  try {
    const store = createDesignTokens({ contentRoot: dirp, defaults: DEFAULTS, keys: KEYS });
    await store.set({ colors: { cool: "#3391f3" } });
    const before = await readFile(store.filePath);
    for (const value of REJECTED_COLORS) {
      await assert.rejects(() => store.set({ colors: { cool: value } }), /unsafe colors value for cool/);
      assert.ok(before.equals(await readFile(store.filePath)), value);
    }
    const next = await store.set({ sizes: { base: "1rem", lg: "clamp(1rem, 2vw, 3rem)" } });
    assert.equal(next.sizes.base, "1rem");
    assert.equal(next.sizes.lg, "clamp(1rem, 2vw, 3rem)");
  } finally {
    await rm(dirp, { recursive: true, force: true });
  }
});

const REFERENCE_CONTENT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../apps/reference/src/content",
);

const SHAPE_TOKENS = `# Editable type scale, palette, and font stacks for live-edit (Tokens tab).
# Field Look picks size/color/font *names*; this file holds concrete CSS.

sizes:
  base: "1.0625rem"
  lg: "1.5rem"
  2xl: "clamp(1.65rem, 2.8vw, 2.05rem)"
colors:
  ink: "#d8d8e0"
  cool: "#7d9fc7"
  warm: "#3846c8"
  link: "#2e82e6"
fonts:
  sans: "\\"TASA Orbiter Variable\\", \\"TASA Orbiter\\", system-ui, sans-serif"
  mono: "\\"Victor Mono Variable\\", \\"Victor Mono\\", ui-monospace, monospace"
`;

const SHAPE_STYLES = `# Look by semantic role.
roles:
  item-title:
    portfolio:
      color: "link"
      font: "sans"
      size: "lg"
  page:portfolio.heroAccent1:
    portfolio:
      color: "#3192f7"
`;

test("reference content shape: design tokens and field styles refuse rgb(1,2,3)", async () => {
  const dirp = await mkdtemp(path.join(tmpdir(), "ref-shape-"));
  const realTokens = path.join(REFERENCE_CONTENT, "design-tokens.yaml");
  const realStyles = path.join(REFERENCE_CONTENT, "field-styles.yaml");
  let realTokenBytes: Buffer | null = null;
  let realStyleBytes: Buffer | null = null;
  try {
    realTokenBytes = await readFile(realTokens);
    realStyleBytes = await readFile(realStyles);
    await copyFile(realTokens, path.join(dirp, "design-tokens.yaml"));
    await copyFile(realStyles, path.join(dirp, "field-styles.yaml"));
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? (err as { code?: string }).code : "";
    if (code !== "ENOENT") throw err;
    await writeFile(path.join(dirp, "design-tokens.yaml"), SHAPE_TOKENS);
    await writeFile(path.join(dirp, "field-styles.yaml"), SHAPE_STYLES);
  }
  try {
    const parsed = yaml.load(await readFile(path.join(dirp, "design-tokens.yaml"), "utf8"));
    assert.ok(parsed && typeof parsed === "object");
    const root = parsed as { sizes?: unknown; colors?: unknown; fonts?: unknown };
    assert.ok(root.sizes && typeof root.sizes === "object");
    assert.ok(root.colors && typeof root.colors === "object");
    assert.ok(root.fonts && typeof root.fonts === "object");
    const defaults: DesignTokens = {
      sizes: { ...(root.sizes as Record<string, string>) },
      colors: { ...(root.colors as Record<string, string>) },
      fonts: { ...(root.fonts as Record<string, string>) },
    };
    const keys = {
      sizes: Object.keys(defaults.sizes),
      colors: Object.keys(defaults.colors),
      fonts: Object.keys(defaults.fonts),
    };
    const tokens = createDesignTokens({ contentRoot: dirp, defaults, keys });
    const tokenBytes = await readFile(tokens.filePath);
    await assert.rejects(() => tokens.set({ colors: { cool: "rgb(1,2,3)" } }), /unsafe colors/);
    assert.ok(tokenBytes.equals(await readFile(tokens.filePath)));

    const styles = createFieldStyles({ contentRoot: dirp, colorKeys: keys.colors });
    const saved = await styles.setRoleStyle("item-title", {
      size: "lg",
      font: "sans",
      color: "rgb(1,2,3)",
    });
    assert.deepEqual(saved, { size: "lg", font: "sans" });
    assert.equal((await readFile(styles.filePath, "utf8")).includes("rgb(1,2,3)"), false);

    if (realTokenBytes) assert.ok(realTokenBytes.equals(await readFile(realTokens)));
    if (realStyleBytes) assert.ok(realStyleBytes.equals(await readFile(realStyles)));
  } finally {
    await rm(dirp, { recursive: true, force: true });
  }
});

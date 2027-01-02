#!/usr/bin/env node
/**
 * Build a single pure-TS package `@blitzts/lezer` from the 18 workspace
 * packages, using subdirectories + `exports` subpaths (`@blitzts/lezer/common`,
 * `@blitzts/lezer/lr`, ...) instead of 18 NPM packages.
 *
 * Only files reachable from declared exports (via relative imports) are shipped.
 * Upstream imports (@lezer/*) are rewritten to relative paths inside the single
 * package, and all third-party dependencies are merged into the root manifest.
 *
 * Path conventions:
 *   pkgRel = relative to packages/<dir>  (e.g. "dist/index.ts")
 *   pRel   = relative to packages/       (e.g. "lezer-yaml/dist/index.ts")
 *   outRel = "packages/" + pRel          (used in the published exports map)
 *
 * Usage: node tools/single/cli.mjs [--out <dir>] [--version <semver>]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PACKAGES = path.join(ROOT, "packages");
const args = process.argv.slice(2);
function opt(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const OUT = path.resolve(ROOT, opt("out", "dist/single"));
const VERSION = opt("version", "0.1.0");
const NAME = "@blitzts/lezer";
const IMPORT_RE = /((?:from\s+|import\s*\(?\s*|export\s+\*\s+from\s+)["'])([^"']+)(["'])/g;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const dirs = fs.readdirSync(PACKAGES).filter((d) =>
  fs.existsSync(path.join(PACKAGES, d, "package.json")),
);
const info = dirs.map((dir) => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGES, dir, "package.json"), "utf8"));
  return { dir, name: pkg.name, version: pkg.version, upstream: pkg.blitzts?.upstream, pkg };
});
const upstreamToDir = new Map(info.filter((x) => x.upstream).map((x) => [x.upstream, x]));
const nameToDir = new Map(info.map((x) => [x.name, x]));
const tsFile = (p) => fs.existsSync(p) && p.endsWith(".ts") && fs.statSync(p).isFile();

/** Main .ts entry of a workspace package, relative to packages/<dir>. */
function mainEntry(item) {
  const root = path.join(PACKAGES, item.dir);
  const e = item.pkg.exports;
  const cands = [];
  if (e) {
    if (typeof e === "string") cands.push(e);
    else {
      if (e["."]?.default) cands.push(e["."].default);
      if (e["."]?.import) cands.push(e["."].import);
      if (typeof e["."] === "string") cands.push(e["."]);
      if (e.default) cands.push(e.default);
      if (e.import) cands.push(e.import);
    }
  }
  if (typeof item.pkg.main === "string") cands.push(item.pkg.main);
  cands.push("dist/index.ts");
  for (const c of cands) {
    const p = path.resolve(root, c);
    if (tsFile(p) && !p.endsWith(".d.ts")) return path.relative(root, p).replace(/\\/g, "/");
  }
  return null;
}

function mainDts(item, entry) {
  const root = path.join(PACKAGES, item.dir);
  const spec = item.pkg.exports?.["."]?.types || entry.replace(/\.ts$/, ".d.ts");
  const p = path.resolve(root, spec);
  return tsFile(p) ? path.relative(root, p).replace(/\\/g, "/") : null;
}

/** Resolve a relative import from a pRel file into a target pRel. */
function resolveRelative(fromP, spec) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromP), spec));
  const cands = [base];
  if (/\.(?:[cm]?js|ts)$/.test(base)) {
    cands.push(base.replace(/\.(?:[cm]?js|ts)$/, ".ts"), base.replace(/\.(?:[cm]?js|ts)$/, ".d.ts"));
  } else {
    cands.push(`${base}.ts`, `${base}.d.ts`, `${base}/index.ts`);
  }
  for (const c of cands) {
    if (tsFile(path.join(PACKAGES, c))) return c;
  }
  return null;
}

/** Resolve an upstream package specifier into a target pRel. */
function resolveUpstream(spec) {
  const segments = spec.split("/");
  const upstream = spec.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
  const sub = segments.slice(spec.startsWith("@") ? 2 : 1).join("/");
  const item = upstreamToDir.get(upstream) || nameToDir.get(spec);
  if (!item) return null;
  const root = path.join(PACKAGES, item.dir);
  const entry = mainEntry(item);
  const cands = sub
    ? [sub, `${sub}.ts`, `${sub}/index.ts`, `dist/${sub}`, `dist/${sub}.ts`, `dist/${sub}/index.ts`]
    : [entry];
  for (const c of cands) {
    if (!c) continue;
    if (tsFile(path.join(root, c)) && !c.endsWith(".d.ts")) return path.posix.join(item.dir, c);
  }
  return null;
}

function isExportable(pkgRel) {
  if (!pkgRel.endsWith(".ts") || pkgRel.endsWith(".d.ts")) return false;
  const parts = pkgRel.split("/");
  return !parts.includes("test") && !parts.includes("src") && !parts.includes("node_modules");
}

// 1. Build exports map and traverse the relative import closure from every entry.
const exportsMap = {};
const needed = new Set();
const queue = [];
const unresolved = new Set();

function addExport(key, pRel, dtsPRel) {
  exportsMap[key] = {
    ...(dtsPRel ? { types: `./packages/${dtsPRel}` } : {}),
    default: `./packages/${pRel}`,
  };
  queue.push(pRel);
  if (dtsPRel) queue.push(dtsPRel);
}

for (const item of info) {
  const root = path.join(PACKAGES, item.dir);
  const entry = mainEntry(item);
  if (entry) {
    const dts = mainDts(item, entry);
    addExport(`./${item.dir}`, path.posix.join(item.dir, entry), dts ? path.posix.join(item.dir, dts) : null);
  }
  for (const f of walk(root)) {
    const pkgRel = path.relative(root, f).replace(/\\/g, "/");
    if (!isExportable(pkgRel)) continue;
    const pRel = path.posix.join(item.dir, pkgRel);
    const key = `./${item.dir}/${pkgRel.replace(/\.ts$/, "")}`;
    if (exportsMap[key]) continue;
    const dts = pkgRel.replace(/\.ts$/, ".d.ts");
    addExport(key, pRel, tsFile(path.join(root, dts)) ? path.posix.join(item.dir, dts) : null);
  }
}

while (queue.length) {
  const pRel = queue.pop();
  if (needed.has(pRel)) continue;
  needed.add(pRel);
  const code = fs.readFileSync(path.join(PACKAGES, pRel), "utf8");
  for (const m of code.matchAll(IMPORT_RE)) {
    const spec = m[2];
    if (spec.startsWith(".")) {
      const target = resolveRelative(pRel, spec);
      if (target) queue.push(target);
      else unresolved.add(`${pRel} -> ${spec}`);
    } else if (/^@lezer\//.test(spec) || nameToDir.has(spec)) {
      const target = resolveUpstream(spec);
      if (target) queue.push(target);
      else unresolved.add(`${pRel} -> ${spec}`);
    }
  }
}

// 2. Copy reachable files + metadata into dist/single/packages/<dir>/...
fs.rmSync(OUT, { recursive: true, force: true });
for (const pRel of needed) {
  const dst = path.join(OUT, "packages", pRel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(path.join(PACKAGES, pRel), dst);
}
for (const item of info) {
  for (const meta of ["LICENSE", "README.md", "CHANGELOG.md"]) {
    const src = path.join(PACKAGES, item.dir, meta);
    if (fs.existsSync(src)) {
      const dst = path.join(OUT, "packages", item.dir, meta);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
}

// 3. Rewrite upstream imports in copied .ts files to relative paths.
let rewritten = 0;
for (const pRel of needed) {
  if (!pRel.endsWith(".ts")) continue;
  const file = path.join(OUT, "packages", pRel);
  const original = fs.readFileSync(file, "utf8");
  const next = original.replace(IMPORT_RE, (all, pre, spec, post) => {
    if (!/^@lezer\//.test(spec) && !nameToDir.has(spec)) return all;
    let target = resolveUpstream(spec);
    if (!target) return all;
    if (pRel.endsWith(".d.ts")) {
      const dtsTarget = target.replace(/\.ts$/, ".d.ts");
      if (needed.has(dtsTarget)) target = dtsTarget;
    }
    const fromOut = path.posix.join("packages", pRel);
    const toOut = path.posix.join("packages", target);
    let r = path.posix.relative(path.posix.dirname(fromOut), toOut);
    if (!r.startsWith(".")) r = `./${r}`;
    rewritten++;
    return pre + r + post;
  });
  if (next !== original) fs.writeFileSync(file, next);
}

// 4. Merge third-party dependencies (taking the highest version on conflict).
const dependencies = {};
const conflicts = [];
const parseSem = (s) => (s.match(/(\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number);
for (const item of info) {
  for (const [dep, range] of Object.entries(item.pkg.dependencies || {})) {
    if (upstreamToDir.has(dep) || nameToDir.has(dep)) continue;
    if (dependencies[dep] && dependencies[dep] !== range) {
      const a = parseSem(dependencies[dep]);
      const b = parseSem(range);
      const higher = b[0] > a[0] || (b[0] === a[0] && (b[1] > a[1] || (b[1] === a[1] && b[2] > a[2]))) ? range : dependencies[dep];
      conflicts.push(`${dep}: ${dependencies[dep]} vs ${range} -> ${higher}`);
      dependencies[dep] = higher;
      continue;
    }
    dependencies[dep] = range;
  }
}

const manifest = {
  name: NAME,
  version: VERSION,
  description: "Pure TypeScript source packages for Lezer parser infrastructure, with all OpenIDEA/ScriptC patches inlined",
  type: "module",
  exports: exportsMap,
  scriptc: { source: true },
  sideEffects: false,
  license: "MIT",
  dependencies: Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b))),
  publishConfig: { access: "public" },
  repository: {
    type: "git",
    url: "git+https://github.com/blitzts-projects/lezer.git",
  },
  blitzts: {
    upstream: "Lezer",
    packages: info.length,
    pureTypeScript: true,
  },
};
fs.writeFileSync(path.join(OUT, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);

const readme = [
  `# ${NAME}@${VERSION}`,
  "",
  "Pure TypeScript source release (0 JS/CJS/MJS files) with every historical OpenIDEA/ScriptC patch inlined.",
  "",
  "## Install",
  "",
  "```bash",
  `pnpm add "${NAME}"`,
  `# or through Git protocol (pin a tag):`,
  `pnpm add "git+https://github.com/blitzts-projects/lezer.git#<tag>"`,
  "```",
  "",
  "## Directory / subpath map",
  "",
  "| Import path | Source |",
  "| --- | --- |",
  ...info.map((x) => {
    const e = mainEntry(x);
    return `| \`${NAME}/${x.dir}\` | \`packages/${x.dir}/${e || "(subpaths only)"}\` |`;
  }),
  "",
].join("\n");
fs.writeFileSync(path.join(OUT, "README.md"), readme);

const jsFiles = walk(OUT).filter((f) => /\.(?:[cm]?js)$/.test(f));
console.log(JSON.stringify({
  name: NAME,
  version: VERSION,
  out: path.relative(ROOT, OUT),
  packages: info.length,
  filesShipped: needed.size,
  exports: Object.keys(exportsMap).length,
  thirdPartyDeps: Object.keys(dependencies).length,
  importsRewritten: rewritten,
  unresolved: [...unresolved],
  versionConflicts: conflicts,
  jsFiles: jsFiles.length,
}, null, 2));
if (unresolved.size || jsFiles.length) process.exit(1);

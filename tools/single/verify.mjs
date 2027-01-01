#!/usr/bin/env node
/** Verify the generated single-package release in dist/single. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(ROOT, "dist/single");

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const errors = [];
const pkg = JSON.parse(fs.readFileSync(path.join(OUT, "package.json"), "utf8"));
if (pkg.name !== "@blitzts/lezer") errors.push(`unexpected name ${pkg.name}`);
if (pkg.scriptc?.source !== true) errors.push("missing scriptc.source: true");
if (Object.values(pkg.dependencies || {}).some((v) => String(v).startsWith("workspace:"))) {
  errors.push("workspace:* dependency in single package");
}
const files = walk(OUT);
const js = files.filter((f) => /\.(?:[cm]?js)$/.test(f));
if (js.length) errors.push(`${js.length} JS files`);
const nested = files.filter((f) => path.basename(f) === "package.json" && f !== path.join(OUT, "package.json"));
if (nested.length) errors.push(`${nested.length} nested package.json`);

function checkTarget(file, spec) {
  const base = path.resolve(path.dirname(file), spec);
  const cands = [base, `${base}.ts`, `${base}.d.ts`, path.join(base, "index.ts")];
  if (!cands.some((p) => fs.existsSync(p) && p.endsWith(".ts"))) {
    errors.push(`${path.relative(OUT, file)}: broken import ${spec}`);
  }
}

const IMPORT_RE = /((?:from\s+|import\s*\(?\s*|export\s+\*\s+from\s+)["'])([^"']+)(["'])/g;
let importsChecked = 0;
for (const f of files) {
  if (!f.endsWith(".ts") || f.endsWith(".d.ts")) continue;
  const code = fs.readFileSync(f, "utf8");
  for (const m of code.matchAll(IMPORT_RE)) {
    const spec = m[2];
    if (/^@lezer\//.test(spec)) {
      errors.push(`${path.relative(OUT, f)}: unresolved upstream import ${spec}`);
    } else if (spec.startsWith(".")) {
      importsChecked++;
      checkTarget(f, spec);
    }
  }
}
let exportsChecked = 0;
for (const [key, val] of Object.entries(pkg.exports || {})) {
  const entry = typeof val === "string" ? val : val.default;
  if (!entry) { errors.push(`${key}: missing default`); continue; }
  exportsChecked++;
  const p = path.resolve(OUT, entry);
  if (!fs.existsSync(p)) errors.push(`${key}: missing ${entry}`);
  if (typeof val === "object" && val.types && !fs.existsSync(path.resolve(OUT, val.types))) {
    errors.push(`${key}: missing types ${val.types}`);
  }
}
console.log(`single package: ${pkg.name}@${pkg.version}, exports=${exportsChecked}, imports=${importsChecked}, files=${files.length}, js=${js.length}`);
if (errors.length) {
  console.error(`FAILED (${errors.length}):`);
  for (const e of errors.slice(0, 30)) console.error("  " + e);
  process.exit(1);
}
console.log("OK: self-contained pure-TS single package");

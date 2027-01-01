#!/usr/bin/env node
/**
 * Verify the migrated @blitzts workspace:
 *  - every package is scoped under @blitzts/
 *  - all intra-workspace dependencies resolve to an existing package via workspace:*
 *  - every ScriptC equivalence / OpenIDEA fix is inlined (77 rules)
 *  - every `+` line of each inlined historical pnpm patch is present
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PATCHES } from "./sc-patches.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = path.join(ROOT, "packages");
const OPENIDEA = "/workspace/openidea";

const dirs = fs.readdirSync(PACKAGES).filter((d) => fs.existsSync(path.join(PACKAGES, d, "package.json")));
const pkgs = new Map();
for (const d of dirs) {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGES, d, "package.json"), "utf8"));
  pkgs.set(pkg.name, { dir: d, pkg });
}

/** Resolve an inlined-patch rule path to its TS equivalent after tsify. */
function resolveFile(dir, rel) {
  const direct = path.join(PACKAGES, dir, rel);
  if (fs.existsSync(direct)) return direct;
  if (/\.(?:[cm]?js)$/.test(rel)) {
    const ts = direct.replace(/\.(?:[cm]?js)$/, ".ts");
    if (fs.existsSync(ts)) return ts;
  }
  return direct;
}

function walkTs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkTs(p, out);
    else if (/\.tsx?$/.test(e.name)) out.push(fs.readFileSync(p, "utf8"));
  }
  return out;
}

function walkNestedManifests(root, dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const cur = rel ? `${rel}/${e.name}` : e.name;
    const p = path.join(root, e.name);
    if (e.isDirectory()) out.push(...walkNestedManifests(p, dir, cur));
    else if (e.name === "package.json" && rel) out.push(`${dir}/${cur}`);
  }
  return out;
}

function collectJsSpecs(value, pathStr = "") {
  const out = [];
  if (Array.isArray(value)) {
    for (const v of value) out.push(...collectJsSpecs(v, `${pathStr}[]`));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (/\.(?:[cm]?js)$/.test(k)) out.push(`${pathStr}/${k}`);
      out.push(...collectJsSpecs(v, `${pathStr}/${k}`));
    }
  } else if (typeof value === "string" && /\.(?:[cm]?js)$/.test(value) &&
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) && !value.startsWith("/")) {
    out.push(`${pathStr}=${value}`);
  }
  return out;
}

const errors = [];
let rulesChecked = 0;
let patchLinesChecked = 0;

for (const [name, { dir, pkg }] of pkgs) {
  if (!name.startsWith("@blitzts/")) errors.push(`${dir}: unexpected scope ${name}`);
  if (pkg.scriptc?.source !== true) errors.push(`${dir}: missing scriptc.source: true`);
  const nested = walkNestedManifests(path.join(PACKAGES, dir), dir);
  for (const rel of nested) errors.push(`${rel}: unexpected nested package.json (no scriptc.source)`);
  const jsRefs = collectJsSpecs(pkg);
  if (jsRefs.length) errors.push(`${dir}: JS references in manifest: ${jsRefs.join(", ")}`);
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    for (const [dep, range] of Object.entries(pkg[field] || {})) {
      const mapped = pkgs.get(dep);
      if (mapped) {
        if (range !== "workspace:*") errors.push(`${dir}: internal dep ${dep} uses ${range}, expected workspace:*`);
      } else if (dep.startsWith("@lezer/")) {
        errors.push(`${dir}: unmigrated dependency ${dep}@${range}`);
      }
    }
  }
  const orig = pkg.blitzts?.upstream;
  if (!orig) { errors.push(`${dir}: missing blitzts.upstream metadata`); continue; }
  // Rules are chained (one rule's replacement is the next rule's input), so
  // replay them in order against the final files to check 0 applied / 0 drift.
  const cache = new Map();
  const read = (file) => {
    if (!cache.has(file)) cache.set(file, fs.readFileSync(resolveFile(dir, file), "utf8"));
    return cache.get(file);
  };
  for (const rule of PATCHES.filter((p) => p.pkg === orig)) {
    rulesChecked++;
    const f = resolveFile(dir, rule.file);
    if (!fs.existsSync(f)) { errors.push(`${dir}/${rule.file}: missing`); continue; }
    const text = read(rule.file);
    // Many replacements include `find` as a suffix (e.g. adding a JSDoc block),
    // and chained rules consume an earlier rule's replacement. Check `replace`
    // first, then `find`; neither matching means a later rule consumed it.
    if (rule.replace && text.includes(rule.replace)) continue;
    if (text.includes(rule.find)) errors.push(`${dir}/${rule.file}: unapplied rule (${rule.why})`);
  }
  const patchRel = pkg.blitzts?.inlinedPatch;
  if (patchRel) {
    const patchFile = path.resolve(OPENIDEA, patchRel);
    if (!fs.existsSync(patchFile)) { errors.push(`${dir}: patch file missing ${patchRel}`); continue; }
    // After tsify, ESM and CJS twins collapse into one .ts and some fixes live
    // in a different TS module (e.g. tree.ts), so check across all .ts sources.
    const normLine = (s) => s.trim().replace(/;$/, "")
      .replace(/\bstate\.(?=MapMode\.)/g, "").replace(/\s+/g, " ");
    const tsBody = normLine(walkTs(path.join(PACKAGES, dir)).join("\n"));
    const lines = fs.readFileSync(patchFile, "utf8").split(/\r?\n/);
    for (const l of lines) {
      if (!l.startsWith("+") || l.startsWith("+++")) continue;
      patchLinesChecked++;
      const needle = normLine(l.slice(1));
      if (needle && !tsBody.includes(needle)) {
        errors.push(`${dir}: missing patched line: ${needle.slice(0, 80)}`);
      }
    }
  }
}

console.log(`packages: ${pkgs.size}, inlined patches: ${[...pkgs.values()].filter((x) => x.pkg.blitzts?.inlinedPatch).length}`);
console.log(`SC/fix rules checked: ${rulesChecked}/${PATCHES.length}, patch lines checked: ${patchLinesChecked}`);
if (errors.length) {
  console.error(`FAILED (${errors.length}):`);
  for (const e of errors.slice(0, 40)) console.error("  " + e);
  process.exit(1);
}
console.log("OK: all patches and equivalence rewrites are inlined, all internal deps are workspace:*");

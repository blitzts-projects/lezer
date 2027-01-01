# @blitzts/lezer

Pure TypeScript source release for the Lezer parser ecosystem (18 packages), with all historical OpenIDEA/ScriptC patches inlined. Zero JS/CJS/MJS files, `scriptc: { source: true }`.

## Install

```bash
pnpm add "@blitzts/lezer"
# or via Git protocol (pin a tag):
pnpm add "git+https://github.com/blitzts-projects/lezer.git#<tag>"
```

## Subpath map

| Import path | Upstream | Source |
| --- | --- | --- |
| `@blitzts/lezer/common` | `@lezer/common` | `packages/common/dist/index.ts` |
| `@blitzts/lezer/lr` | `@lezer/lr` | `packages/lr/dist/index.ts` |
| `@blitzts/lezer/highlight` | `@lezer/highlight` | `packages/highlight/dist/index.ts` |
| `@blitzts/lezer/javascript` | `@lezer/javascript` | `packages/javascript/dist/index.ts` |
| ... | `@lezer/*` | `packages/*/dist/index.ts` |

All 18 upstream `@lezer/*` packages are available as `@blitzts/lezer/<short>` (plus their declared subpaths).

## Build / verify

```bash
node scripts/verify.mjs
node tools/single/cli.mjs
node tools/single/verify.mjs
```

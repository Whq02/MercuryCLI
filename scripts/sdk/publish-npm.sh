#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
push=false
case "${1:-}" in '') ;; --push) push=true ;; *) echo 'usage: publish-npm.sh [--push]' >&2; exit 2;; esac
[ "$#" -le 1 ] || exit 2
rm -rf "$root/sdk/dist"
node "$root/node_modules/typescript/bin/tsc" -p "$root/sdk/tsconfig.json"
node --input-type=module - "$root/sdk/package.json" <<'JS'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync, execSync } from 'node:child_process'
const p = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
execSync(p.scripts.build.split(' && ')[1], { cwd: path.dirname(process.argv[2]), stdio: 'inherit' })
if (p.name !== 'mercury-cli-sdk' || p.private) throw new Error('unexpected package identity')
const { VERSION } = await import(pathToFileURL(path.join(path.dirname(process.argv[2]), 'dist/version.js')).href)
if (VERSION !== p.version) throw new Error(`the built package reports version ${VERSION} and package.json says ${p.version}`)
const r = await fetch(`https://registry.npmjs.org/${p.name}`)
if (r.status === 404) console.log(`${new Date().toISOString()} npm ${p.name}: free (HTTP 404)`)
else if (r.ok) {
  const metadata = await r.json()
  const owner = execFileSync('npm', ['whoami', '--registry=https://registry.npmjs.org'], { encoding: 'utf8' }).trim()
  if (!metadata.maintainers?.some(m => m.name === owner)) throw new Error('authenticated npm user is not a package maintainer')
  if (metadata.versions?.[p.version]) throw new Error('version already published')
  console.log(`npm ${p.name}: authenticated maintainer verified`)
} else throw new Error(`registry check failed: HTTP ${r.status}`)
JS
version="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version' "$root/sdk/package.json")"
(cd "$root/sdk" && npm pack --dry-run --ignore-scripts)
if $push; then
  (cd "$root/sdk" && npm publish --access public --ignore-scripts)
else
  printf '\nDRY RUN: would publish mercury-cli-sdk@%s to npm; nothing uploaded.\n' "$version"
fi

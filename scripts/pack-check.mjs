// The tarball, checked before a tag can publish it.
//
// Every other gate runs against the working tree; what an install actually runs
// is the package `npm pack` builds, and `files` is a hand-kept list. This
// asserts the envelope once — from CI on a branch and from the release tag —
// so a bundle that fell out of the manifest fails on a push instead of on the
// version.
//
// What it asks for is derived from the manifest where the manifest says it:
// every `exports` target, every `bin`, and every literal `files` entry. Only two
// facts are named here because nothing declares them — the CLI module the bin
// loads, and the skill document the plugin registers.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8'))

// Only paths a tarball can actually list: a directory or a glob in the manifest
// names a set of files, and the file it would have to find is named by an
// export, a bin, or this check's own two additions.
const literal = function (value) {
  const path = String(value).replace(/^\.\//, '')
  return path.includes('*') || path.endsWith('/') ? '' : path
}
const want = new Set()
for (const value of Object.values(pkg.exports || {})) {
  if (typeof value === 'string' && literal(value)) want.add(literal(value))
}
for (const value of Object.values(pkg.bin || {})) want.add(literal(value))
for (const entry of pkg.files || []) {
  if (literal(entry)) want.add(literal(entry))
}
// The two the manifest does not name: the bin imports this module, and the
// plugin registers this document as its skill.
want.add('lib/cli.js')
want.add('lib/skill/custom-feeds.md')

// The build first: `--ignore-scripts` means pack will not run it, and a bundle
// this step needs would otherwise be whatever the tree happened to hold.
execFileSync(process.execPath, ['build.mjs'], { cwd: repo, stdio: 'inherit' })
const packed = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
  cwd: repo,
  encoding: 'utf8',
})

const files = JSON.parse(packed)[0].files.map(function (file) { return file.path })
const missing = [...want].filter(function (file) { return !files.includes(file) })
const unexpected = files.filter(function (file) { return /^(src|tests)\//.test(file) })
if (missing.length > 0 || unexpected.length > 0) {
  console.error('pack: missing', missing)
  console.error('pack: unexpected', unexpected)
  process.exit(1)
}
console.log(`pack: ${files.length} files, the CLI and the client bundle are present`)

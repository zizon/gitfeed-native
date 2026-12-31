// The clean-room ratchet: the Host half must not grow a second clock, and the
// job runner's timer surface must stay the one primitive it was designed around.
// `fetch.ts` is the documented exception: an abort deadline per HTTP request,
// shared with the CLI, which is not a schedule.
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { finish, lib, ok, repoRoot } from './harness.mjs'

const HOST_DIR = path.join(repoRoot, 'src', 'host')
const RAW_TIMER = /\bset(?:Timeout|Interval)\s*\(/
// `fetch.ts` arms the per-request abort deadline; `events.ts` holds one
// response open and pings it. Neither is a schedule.
const EXEMPT = new Set(['fetch.ts', 'events.ts'])

const hostFiles = readdirSync(HOST_DIR).filter((name) => name.endsWith('.ts'))
const offenders = []
for (const name of hostFiles) {
  if (EXEMPT.has(name)) continue
  const text = readFileSync(path.join(HOST_DIR, name), 'utf8')
  if (RAW_TIMER.test(text)) offenders.push(name)
}
ok(offenders.length === 0, 'no Host module arms its own timer', offenders)

const runner = readFileSync(path.join(HOST_DIR, 'runner.ts'), 'utf8')
ok(!RAW_TIMER.test(runner), 'the runner owns no timer of its own')

const surface = runner.match(/export interface JobTimers \{([\s\S]*?)\n\}/)
ok(!!surface, 'the runner declares its timer surface')
const methods = surface ? [...surface[1].matchAll(/(\w+)\s*\(/g)].map((match) => match[1]).filter((name) => name !== 'callback' && name !== 'delayMs') : []
ok(JSON.stringify(methods) === JSON.stringify(['timeout']), 'the timer surface is exactly one timeout', methods)

// One state path: a surface holds what the stream sent. A client module that
// builds a /state request is the removed fallback growing back.
const clientDir = path.join(repoRoot, 'src', 'client')
const stateRequests = readdirSync(clientDir, { recursive: true })
  .filter((name) => typeof name === 'string' && /\.tsx?$/.test(name))
  .filter((name) => readFileSync(path.join(clientDir, name), 'utf8').includes("'/state'"))
ok(stateRequests.length === 0, 'no client module asks the Host for its state', stateRequests)

// One answer to "when is the list rebuilt": every fact the derivation reads is
// either in the cache key or covered by an epoch bump. A field added to the view
// without that decision is how a row gets cached out of the list — the 3.12.0
// report, mechanically — and it is silent, so the ratchet asks the question
// before a field can land without an answer.
const deriveText = readFileSync(path.join(clientDir, 'derive.ts'), 'utf8')
const viewBody = deriveText.match(/export interface ReaderView \{([\s\S]*?)\n\}/)
const viewFields = viewBody ? [...viewBody[1].matchAll(/^ {2}(\w+):/gm)].map((match) => match[1]) : []
const controllerText = readFileSync(path.join(clientDir, 'controller.ts'), 'utf8')
const keyBody = controllerText.match(/const key = \[([\s\S]*?)\]\.join/)
const keyText = keyBody ? keyBody[1] : ''
// Three ways a fact can reach the key, and a field belongs to one of them by
// name here — adding a fourth way is a decision this list has to grow, not a
// field that slips through.
// `listEpoch`: bumped by every writer of a new item model, the read and starred
// sets, and a search answer.
const EPOCH = new Set(['items', 'read', 'starred', 'searchIds'])
// The transport's `rowStamp`: the pointer's keeps and the held arrivals live in
// stamped sets, so every mutation of either moves the key.
const STAMPED = new Set(['kept', 'heldArrivals'])
const unkeyed = viewFields.filter(function (name) {
  return !EPOCH.has(name) && !STAMPED.has(name) && keyText.indexOf(name) === -1
})
ok(viewFields.length >= 8, 'the list view is read', viewFields.length)
ok(unkeyed.length === 0, 'every fact the list is derived from is in its cache key or the epoch', unkeyed)

// One place decides that an answer is a failure. A command that inspects `ok`
// itself is the per-call handling growing back — and it duplicated a catch once.
const okSites = readdirSync(clientDir, { recursive: true })
  .filter((name) => typeof name === 'string' && /\.tsx?$/.test(name))
  .filter((name) => readFileSync(path.join(clientDir, name), 'utf8').match(/\.ok === false|\.ok !== true/))
  .sort()
ok(JSON.stringify(okSites) === JSON.stringify(['transport-core.ts']), 'the transport core is the one place a non-ok answer becomes a failure', okSites)

// A status is chosen by the error's type, never by its words: matching the
// message was how every untaught failure became a 500.
const proseStatus = hostFiles.filter((name) => /\.test\(messageOf\(/.test(readFileSync(path.join(HOST_DIR, name), 'utf8')))
ok(proseStatus.length === 0, 'no Host module decides a status from an error message', proseStatus)

// The compiler is asked about dead bindings, not only the linter: an unused
// local, import, type, or parameter fails the build. `_` is the one opt-out.
for (const name of ['tsconfig.json', 'tsconfig.host.json', 'tsconfig.client.json']) {
  const config = JSON.parse(readFileSync(path.join(repoRoot, name), 'utf8'))
  const options = config.compilerOptions || {}
  ok(options.noUnusedLocals === true && options.noUnusedParameters === true,
    `${name} rejects unused locals and parameters`, options)
}

// One control per row action. The rail once drew two identical unsubscribe
// buttons after the row's actions moved into their own part: one handler, one
// label, two presses.
const rail = readFileSync(path.join(repoRoot, 'src', 'client', 'components', 'feed-rail-parts.tsx'), 'utf8')
const removeControls = rail.match(/className="gf-rail-x"/g) || []
ok(removeControls.length === 1, 'a feed row draws one unsubscribe control', removeControls.length)

const entry = readFileSync(path.join(repoRoot, 'src', 'index.ts'), 'utf8')
ok(/export const inject = \[[^\]]*'std:timer'[^\]]*\]/.test(entry), 'the plugin injects the timer service')
ok(/ctx\.timeout\(/.test(entry), 'the plugin arms each job through ctx.timeout')

// One error-message helper for the whole package. Every half used to carry its
// own copy and they had already drifted (git's prefers stderr), so the check is
// on the shape rather than the name: a renamed copy still trips it.
const sources = readdirSync(path.join(repoRoot, 'src'), { recursive: true }).filter((name) => /\.tsx?$/.test(name))
const copies = sources.filter((name) => {
  if (name.endsWith(path.join('shared', 'errors.ts'))) return false
  const text = readFileSync(path.join(repoRoot, 'src', name), 'utf8')
  return /function \w+\(\w+: unknown\): string \{/.test(text) && text.includes("|| 'unknown error'")
})
ok(copies.length === 0, 'no module keeps its own error-message helper', copies)

// A component module is named for what it exports. `ItemList.tsx` exports
// `ItemList`, and `Prefs.tsx` used to export `DisplayPrefs` while a `FilterBar.tsx`
// exported no `FilterBar` — the file list stopped telling a reader what was in a
// file. Two shapes are allowed instead of a same-name export: a surface's
// internals (`*-parts.tsx`, kebab, any exports) and a group of small widgets
// (plural file, several leaf components), and both are named here so a new
// exception is a decision rather than a slip.
const COMPONENTS = path.join(repoRoot, 'src', 'client', 'components')
const WIDGET_GROUPS = new Set(['Controls.tsx', 'Launchers.tsx', 'Placeholders.tsx', 'Status.tsx'])
const misnamed = []
for (const name of readdirSync(COMPONENTS).filter((entry) => entry.endsWith('.tsx'))) {
  if (name.includes('-') || WIDGET_GROUPS.has(name)) continue
  const text = readFileSync(path.join(COMPONENTS, name), 'utf8')
  const base = name.replace(/\.tsx$/, '')
  const exported = new RegExp(`export (?:function|const|class) ${base}\\b`)
  if (!exported.test(text)) misnamed.push(name)
}
ok(misnamed.length === 0, 'a component file is named for the component it exports', misnamed)

// One word per thing on the left pane: it is the rail. The classes and the
// component names said `source` and `rail` at once, so a reader looking for the
// pane's styles could not guess which.
const styleText = readdirSync(path.join(repoRoot, 'src', 'client', 'styles'))
  .map((name) => readFileSync(path.join(repoRoot, 'src', 'client', 'styles', name), 'utf8'))
  .join('\n')
ok(!/gf-source/.test(styleText), 'the left pane\'s classes say rail, not source', /gf-source[a-z-]*/g.exec(styleText))

// A bin path npm accepts: it normalizes `bin/*` and silently drops anything
// else at publish time, which is how a released package lost its CLI while the
// repository still advertised one.
const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
for (const [name, target] of Object.entries(pkg.bin || {})) {
  ok(target === pkg.bin[name].replace(/^\.\//, '') && !target.startsWith('/'),
    `${name} is a package-relative bin path`, target)
}

const { messageOf } = await import(lib('shared', 'errors.js'))
ok(messageOf(new Error('  boom ')) === 'boom', 'an Error contributes its trimmed message')
ok(messageOf(' plain ') === 'plain', 'a thrown string contributes itself')
ok(messageOf({ message: ' shaped ' }) === 'shaped', 'an object with a message is read')
ok(messageOf(null) === 'unknown error' && messageOf(undefined) === 'unknown error', 'anything else is "unknown error"')

finish()

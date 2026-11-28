// A hand-edited feeds.json with a syntax error must not read as "no
// subscriptions": a forgiving read made the next subscribe write that empty
// list back and lose every entry. The parse failure is therefore reported and
// no route may rewrite the file until it is valid again.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { finish, lib, nodeTimers, ok } from './harness.mjs'
import { makeDataRoot, removeRoot, sampleLibrary } from './fixtures.mjs'

const { createGitfeed } = await import(lib('host', 'service.js'))
const { createHandler } = await import(lib('host', 'http.js'))
const { readFeeds } = await import(lib('host', 'feeds.js'))

const library = sampleLibrary(1)
const root = makeDataRoot({ feeds: library.feeds })
const file = path.join(root, 'feeds.json')
const broken = [
  '{',
  '  "feeds": [',
  '    { "id": "feed-a", "url": "https://example.com/a.xml" },',
  '  ]',
  '}',
  '',
].join('\n')
writeFileSync(file, broken)

const service = createGitfeed({ root: root, timers: nodeTimers(), allowGit: false, refreshMinutes: 0, syncMinutes: 0 })
const handler = createHandler(service)

function post(route, body) {
  const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  const req = {
    url: `/gitfeed/api${route}`,
    method: 'POST',
    headers: { host: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { yield* payload },
  }
  return new Promise(function (resolve) {
    const res = {
      status: 0,
      headersSent: false,
      writeHead(status) { this.status = status; this.headersSent = true },
      end(text) {
        let parsed = null
        try { parsed = JSON.parse(text || '') } catch { /* not json */ }
        resolve({ status: this.status, body: parsed })
      },
    }
    void handler(req, res)
  })
}

// --- reading reports the failure instead of inventing an empty list ---
let readError = null
try { await readFeeds(root) } catch (err) { readError = err }
ok(readError && /feeds\.json is not valid JSON/.test(readError.message),
  'readFeeds names the parse failure', readError && readError.message)
ok(readFileSync(file, 'utf8') === broken, 'reading does not rewrite the file')

let stateError = null
try { await service.getState() } catch (err) { stateError = err }
ok(stateError && /feeds\.json is not valid JSON/.test(stateError.message),
  'the state read reports the parse failure', stateError && stateError.message)

// --- a route that rewrites the list refuses, and leaves the file alone ---
const removed = await post('/feeds/remove', { id: 'feed-a' })
ok(removed.status === 500 && /feeds\.json is not valid JSON/.test(removed.body.error),
  'the unsubscribe answers with the parse failure', removed)
ok(readFileSync(file, 'utf8') === broken, 'the refused write leaves the broken file alone')

// --- a valid file works again, so the failure is the file, not the reader ---
writeFileSync(file, JSON.stringify({ feeds: library.feeds }, null, 2) + '\n')
const repaired = await post('/feeds/remove', { id: 'feed-a' })
ok(repaired.status === 200 && repaired.body.ok === true, 'a repaired list can be written again', repaired)
const remaining = JSON.parse(readFileSync(file, 'utf8')).feeds
ok(remaining.length === 1 && remaining[0].id === 'feed-b', 'the repaired write took effect', remaining)

// --- a missing file is still a fresh root, not an error ---
const empty = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-feeds-corrupt-'))
const missing = await readFeeds(empty)
ok(Array.isArray(missing) && missing.length === 0, 'a missing feeds.json reads as an empty list')

service.dispose()
removeRoot(root)
removeRoot(empty)
finish()

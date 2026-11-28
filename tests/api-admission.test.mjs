// The JSON routes answer to the same admission as the stream: the Harness's
// browser check when it provides one, and the origin fence otherwise. A
// cross-origin write must not be served just because the check lives on the
// other route.
import { finish, lib, nodeTimers, ok } from './harness.mjs'
import { makeDataRoot, removeRoot, sampleLibrary } from './fixtures.mjs'

const { createGitfeed } = await import(lib('host', 'service.js'))
const { createHandler } = await import(lib('host', 'http.js'))

const library = sampleLibrary(1)
const root = makeDataRoot({ feeds: library.feeds, items: library.items })
const service = createGitfeed({ root: root, timers: nodeTimers(), allowGit: false, refreshMinutes: 0, syncMinutes: 0 })

function get(handler, headers) {
  const req = {
    url: '/gitfeed/api/state',
    method: 'GET',
    headers: Object.assign({ host: '127.0.0.1:7797' }, headers),
    async *[Symbol.asyncIterator]() { /* a GET has no body */ },
  }
  return new Promise(function (resolve) {
    const res = {
      status: 0,
      headersSent: false,
      writeHead(status) { this.status = status; this.headersSent = true },
      on() { /* the mocked response has no close event */ },
      end(text) {
        let parsed = null
        try { parsed = JSON.parse(text || '') } catch { /* not json */ }
        resolve({ status: this.status, body: parsed })
      },
    }
    void handler(req, res)
  })
}

// --- the default fence ---
const fenced = await get(createHandler(service), { origin: 'http://evil.example' })
ok(fenced.status === 403, 'a cross-origin API request is refused', fenced)
const own = await get(createHandler(service), { origin: 'http://127.0.0.1:7797' })
ok(own.status === 200 && own.body.feeds.length === 2, 'a same-origin request is served', own)

// --- the Harness's admission, when the route is given one ---
const rejected = await get(createHandler(service, function () { return 401 }), {})
ok(rejected.status === 401 && rejected.body.error === 'unauthorized',
  'the API asks the caller admission before serving', rejected)
const admitted = await get(createHandler(service, function () { return undefined }), {
  origin: 'http://127.0.0.1:7797',
})
ok(admitted.status === 200, 'an admitted request is served without a second fence', admitted)

service.dispose()
removeRoot(root)
finish()

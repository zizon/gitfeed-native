// The one HTTP surface the native Client page talks to. It runs on the
// Harness web server under /gitfeed/api; no separate port or process.

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { GitfeedService } from './service.js'
import { InputError, messageOf } from '../shared/errors.js'
import { API_PREFIX } from '../shared/stream.js'

interface ApiBody {
  ids?: string[]
  /** Text one search asks about. */
  query?: string
  read?: boolean
  star?: boolean
  url?: string
  folder?: string
  id?: string
  title?: string
  type?: string
  script?: string
  options?: unknown
  /** An OPML document uploaded from the reader, and whether it replaces the list. */
  opml?: string
  replace?: boolean
  /** The attention act: `open` or `star`, its row, and its source. */
  kind?: unknown
  item?: unknown
  feed?: unknown
}

const PREFIX = API_PREFIX
// A feed export is a text document, not a request: a 1,000-subscription OPML
// from Inoreader is around 250 KB of XML once JSON-encoded, and a browser can
// send the whole library. Still bounded, because every other route shares it.
const MAX_BODY = 4 * 1024 * 1024

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-gitfeed': 'native',
  })
  res.end(body)
}

function sendEmpty(res: ServerResponse, status: number, headers: Record<string, string | number> = {}): void {
  res.writeHead(status, Object.assign({ 'cache-control': 'no-store' }, headers))
  res.end()
}

export function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

async function readBody(req: IncomingMessage): Promise<ApiBody> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > MAX_BODY) throw new InputError('request body too large')
    chunks.push(buffer)
  }
  if (!chunks.length) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new InputError('invalid JSON body')
  }
  return validateBody(parsed)
}

/** The string fields a request may carry. */
const STRING_FIELDS = ['query', 'url', 'folder', 'id', 'title', 'type', 'script', 'opml', 'kind', 'item', 'feed']
/** The boolean fields it may carry; an absent one means "the default". */
const BOOLEAN_FIELDS = ['read', 'star', 'replace']

/**
 * The body as the routes read it, or the caller's error.
 *
 * The parse is a cast otherwise: `{"opml": 5}` would reach `String.trim` and
 * answer 500 for what is a 400, and `{"ids": 5}` would reach the store. The
 * fields are few and known, so they are checked by name — an unknown field is
 * still ignored, because a client may send more than this version reads.
 * @param raw - what `JSON.parse` produced.
 * @returns the body, typed.
 */
function validateBody(raw: unknown): ApiBody {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InputError('body must be a JSON object')
  }
  const body = raw as Record<string, unknown>
  for (const key of STRING_FIELDS) {
    if (body[key] !== undefined && typeof body[key] !== 'string') throw new InputError(`${key} must be a string`)
  }
  for (const key of BOOLEAN_FIELDS) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') throw new InputError(`${key} must be a boolean`)
  }
  if (body.ids !== undefined) {
    if (!Array.isArray(body.ids) || body.ids.some(function (id) { return typeof id !== 'string' })) {
      throw new InputError('ids must be an array of strings')
    }
  }
  return body
}

/**
 * A signal that fires when the response is over — sent, or the client gone.
 *
 * Only reads take it. A build nobody is waiting for should stop; a write must
 * finish, because its side effect is the point and a half-done fetch is worse
 * than a fetch nobody watched.
 * @param res - the response the work is being done for.
 * @returns an abort signal tied to that response's lifetime.
 */
function responseSignal(res: ServerResponse): AbortSignal {
  const controller = new AbortController()
  res.on('close', function () { controller.abort() })
  return controller.signal
}

/** What one request carries into its route. */
interface RouteContext {
  service: GitfeedService
  res: ServerResponse
  url: URL
  /** The parsed request body; empty for a method that carries none. */
  body: ApiBody
  method: string
}

/** One route: the methods it answers, and the work it does. */
interface RouteDef {
  methods: readonly string[]
  run: (ctx: RouteContext) => Promise<void>
}

/**
 * The API's shape in one place: path, methods, handler. The known-path set, the
 * method check and the dispatch all read from this table, so a route cannot be
 * listed without an implementation or hidden in a switch the list never knew
 * about — and a route that only reads is answerable by GET as well as POST.
 */
const ROUTES: Record<string, RouteDef> = {
  '/state': {
    methods: ['GET', 'HEAD'],
    run: async function ({ service, res, url, method }) {
      const version = url.searchParams.get('version') || undefined
      const itemsVersion = url.searchParams.get('itemsVersion') || undefined
      const state = await service.getState(version, itemsVersion, responseSignal(res))
      if (method === 'HEAD') sendEmpty(res, 200)
      else sendJson(res, 200, state)
    },
  },
  '/export-opml': {
    methods: ['GET'],
    run: async function ({ service, res }) {
      // A download, not JSON: the reader hands the document to the browser's own
      // save, so the file is the Host's answer as it stands.
      const document = await service.exportOpml()
      res.writeHead(200, {
        'content-type': 'text/x-opml; charset=utf-8',
        'content-disposition': 'attachment; filename="gitfeed-subscriptions.opml"',
        'cache-control': 'no-store',
        'x-gitfeed': 'native',
      })
      res.end(document)
    },
  },
  '/search': {
    methods: ['GET', 'POST'],
    run: async function ({ service, res, url, body }) {
      const query = body.query || url.searchParams.get('query') || ''
      const result = await service.search(query, responseSignal(res))
      sendJson(res, 200, { ok: true, ids: result.ids })
    },
  },
  '/item': {
    methods: ['GET', 'POST'],
    run: async function ({ service, res, url, body }) {
      // The body an open article shows: the one row the digest was cut from.
      const item = await service.itemBody(body.id || url.searchParams.get('id') || '')
      if (!item) {
        sendJson(res, 404, { ok: false, error: 'no such item' })
        return
      }
      sendJson(res, 200, { ok: true, item: item })
    },
  },
  '/mark': {
    methods: ['POST'],
    run: async function ({ service, res, body }) {
      sendJson(res, 200, await service.mark(body.ids, body.read !== false))
    },
  },
  '/star': {
    methods: ['POST'],
    run: async function ({ service, res, body }) {
      sendJson(res, 200, await service.star(body.ids, body.star !== false))
    },
  },
  '/attention': {
    methods: ['POST'],
    run: async function ({ service, res, body }) {
      // Attention, not a mark: answered ok even when the log already held the
      // act, because the reader's hand does not need to be told twice.
      sendJson(res, 200, await service.attention(body.kind, body.item, body.feed))
    },
  },
  '/feeds': {
    methods: ['POST'],
    run: async function ({ service, res, body }) {
      const feed = await service.addFeed({
        url: body.url, folder: body.folder, title: body.title,
        type: body.type, script: body.script, options: body.options,
      })
      sendJson(res, 200, { ok: true, feed: feed })
    },
  },
  '/feeds/remove': {
    methods: ['POST'],
    run: async function ({ service, res, body }) {
      sendJson(res, 200, await service.removeFeed(body.id))
    },
  },
  '/feeds/folder': {
    methods: ['POST'],
    run: async function ({ service, res, body }) {
      sendJson(res, 200, { ok: true, feed: await service.setFeedFolder(body.id, body.folder) })
    },
  },
  '/import-opml': {
    methods: ['POST'],
    run: async function ({ service, res, body }) {
      sendJson(res, 200, { ok: true, summary: await service.importOpml(body.opml || '', body.replace === true) })
    },
  },
  '/fetch': {
    methods: ['POST'],
    run: async function ({ service, res }) {
      const result = await service.runLocalFetch()
      sendJson(res, 200, {
        ok: result.code === 0,
        action: 'fetch',
        output: result.summary,
        error: result.code === 0 ? undefined : result.summary,
        fresh: result.fresh,
        failed: result.failed,
        logs: result.logs.slice(-8),
      })
    },
  },
  '/pull': {
    methods: ['POST'],
    run: async function ({ service, res }) {
      sendJson(res, 200, await service.pull())
    },
  },
  '/sync': {
    methods: ['POST'],
    run: async function ({ service, res }) {
      sendJson(res, 200, await service.sync())
    },
  },
}

/**
 * Create the Node request handler mounted at the web server prefix.
 * @param {object} service Host reader created by `createGitfeed`.
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>} handler.
 */
export function createHandler(
  service: GitfeedService,
  admit?: (req: IncomingMessage) => 401 | 403 | undefined,
) {
  return function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    return route(service, req, res, admit)
  }
}

/**
 * One request: the fence, the route, and the answer for it. Each part is a named
 * step below, so the dispatch reads as the API's shape rather than a body of
 * inline branches.
 */
async function route(
  service: GitfeedService, req: IncomingMessage, res: ServerResponse,
  admit?: (req: IncomingMessage) => 401 | 403 | undefined,
): Promise<void> {
  try {
    // The stream and the writes answer to the same admission: Connection's
    // browser check when the Harness still offers one, and the origin fence
    // otherwise.
    const rejection = admit ? admit(req) : (sameOrigin(req) ? undefined : 403)
    if (rejection !== undefined) {
      refuse(res, rejection, rejection === 401 ? 'unauthorized' : 'cross-origin request refused')
      return
    }
    const url = new URL(req.url || '/', 'http://gitfeed.local')
    const match = routeOf(url.pathname)
    if (match === null) {
      refuse(res, 404, 'no such endpoint')
      return
    }
    const method = req.method || 'GET'
    if (!match.methods.includes(method)) {
      refuse(res, 405, 'method not allowed')
      return
    }
    // A POST carries a body; a read route's arguments are in the URL.
    const body = method === 'POST' ? await readBody(req) : {}
    await match.run({ service: service, res: res, url: url, body: body, method: method })
  } catch (err) {
    respondError(res, err)
  }
}

/** The route this path names, or null when the path is not ours or not known. */
function routeOf(pathname: string): RouteDef | null {
  if (pathname !== PREFIX && pathname.indexOf(`${PREFIX}/`) !== 0) return null
  const name = pathname.slice(PREFIX.length) || '/'
  return Object.hasOwn(ROUTES, name) ? ROUTES[name] : null
}

function refuse(res: ServerResponse, status: number, error: string): void {
  sendJson(res, status, { ok: false, error: error })
}

/** A failure the caller can read, or the Host's own. */
function respondError(res: ServerResponse, err: unknown): void {
  // A client that went away is not an error to report to it; the response is
  // already unreachable.
  if (res.destroyed) return
  // A request the caller got wrong is 400; anything else is the Host's.
  // Decided on the type, so a reworded message cannot change the status.
  const status = err instanceof InputError ? 400 : 500
  if (!res.headersSent) sendJson(res, status, { ok: false, error: messageOf(err) })
  else res.end()
}

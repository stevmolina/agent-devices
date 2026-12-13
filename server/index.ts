import { createServer, type IncomingMessage } from 'node:http'
import { fileURLToPath } from 'node:url'
import { errorReply, Store } from './store.ts'
import { permit, Problem, requireThat } from './rules.ts'

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    requireThat(size <= 16384, 'TOO_LARGE', 'Enviá menos datos.', 413)
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Problem('INVALID_JSON', 'Revisá el formato de la solicitud.', 400)
  }
}
export function api(store: Store) {
  return createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    try {
      const origin = req.headers.origin
      if (origin) {
        permit(
          /^(https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|tauri\.localhost)(:\d+)?|tauri:\/\/localhost|app:\/\/localhost|null)$/
            .test(origin),
        )
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Vary', 'Origin')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key, X-Profile')
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end()
        return
      }
      const actor = req.headers['x-profile']
      permit(typeof actor === 'string')
      const path = req.url?.split('?')[0] ?? ''
      let reply
      if (req.method === 'GET' && path === '/state') reply = { status: 200, body: store.state(actor) }
      else if (req.method === 'GET' && path.startsWith('/operations/')) {
        let key
        try {
          key = decodeURIComponent(path.slice(12))
        } catch {
          throw new Problem('INVALID_KEY', 'Revisá la clave de operación.', 400)
        }
        reply = store.operation(actor, key)
      } else if (req.method === 'POST' && path === '/action') {
        const key = req.headers['idempotency-key']
        requireThat(typeof key === 'string', 'INVALID_KEY', 'Falta la clave de operación.')
        reply = store.perform(actor, key, await body(req))
      } else throw new Problem('NOT_FOUND', 'No encontramos esa ruta.', 404)
      res.writeHead(reply.status).end(JSON.stringify(reply.body))
    } catch (e) {
      const reply = errorReply(
        e instanceof Problem ? e : new Problem('INTERNAL', 'No se pudo procesar la solicitud.', 500),
      )
      res.writeHead(reply.status).end(JSON.stringify(reply.body))
    }
  })
}
if (import.meta.main) {
  const host = process.env.HOST ?? '127.0.0.1'
  const port = Number(process.env.PORT ?? 4179)
  const store = new Store(process.env.HUERTA_DB ?? fileURLToPath(new URL('./demo.sqlite', import.meta.url)))
  const server = api(store)
  server.listen(port, host, () => console.log(`Huerta Demo · http://${host}:${port}`))
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => store.close()))
}

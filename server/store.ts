import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { act } from './actions.ts'
import { actorOf, type Demo, seed, state } from './data.ts'
import { Problem, requireThat } from './rules.ts'
import type { Action } from '../shared/contract.ts'

type Reply = { status: number; body: unknown }
export const errorReply = (e: Problem): Reply => ({
  status: e.status,
  body: { code: e.code, message: e.message },
})
function fingerprint(input: unknown) {
  const json = JSON.stringify(
    input,
    (_, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
        : v,
  )
  return createHash('sha256').update(json).digest('hex')
}
// One isolated demo world. Each writer locks SQLite before loading a private
// snapshot, then commits the new world and the operation receipt together.
// No in-memory cache survives requests. Failed commands discard the snapshot.
export class Store {
  sql: DatabaseSync
  constructor(path = ':memory:') {
    this.sql = new DatabaseSync(path)
    this.sql.exec('PRAGMA busy_timeout=5000')
    this.transaction(() => {
      const version = this.sql.prepare('PRAGMA user_version').get()!.user_version
      const tables = this.sql.prepare("SELECT name,sql FROM sqlite_schema WHERE type='table'").all()
      if (version === 0) {
        requireThat(tables.length === 0, 'NOT_DEMO', 'La base de datos no está vacía.')
        this.sql.exec(`
          CREATE TABLE world (
            id INTEGER PRIMARY KEY CHECK (id=1),
            payload TEXT NOT NULL CHECK(json_valid(payload))
          ) STRICT;
          CREATE TABLE operations (
            actor TEXT NOT NULL, operation_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
            response TEXT NOT NULL CHECK(json_valid(response)), PRIMARY KEY(actor,operation_key)
          ) STRICT;
          PRAGMA user_version=1;
        `)
        this.sql.prepare('INSERT INTO world VALUES(1,?)').run(JSON.stringify(seed()))
      } else {
        const schema = new Map(tables.map((t) => [t.name, String(t.sql)]))
        requireThat(
          version === 1 && schema.get('world')?.includes('json_valid(payload)') &&
            schema.get('operations')?.includes('PRIMARY KEY(actor,operation_key)'),
          'NOT_DEMO',
          'Base desconocida. Elegí un archivo nuevo para Huerta Demo.',
        )
      }
    })
    this.sql.exec('PRAGMA journal_mode=WAL')
  }
  transaction<T>(fn: () => T): T {
    this.sql.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.sql.exec('COMMIT')
      return result
    } catch (e) {
      this.sql.exec('ROLLBACK')
      throw e
    }
  }
  read(): Demo {
    return JSON.parse(String(this.sql.prepare('SELECT payload FROM world WHERE id=1').get()!.payload))
  }
  state(actor: string) {
    const db = this.read()
    return state(db, actorOf(db, actor))
  }
  receipt(actor: string, key: string) {
    return this.sql.prepare('SELECT fingerprint,response FROM operations WHERE actor=? AND operation_key=?')
      .get(actor, key)
  }
  operation(actor: string, key: string): Reply {
    actorOf(this.read(), actor)
    const row = this.receipt(actor, key)
    requireThat(row, 'NOT_FOUND', 'No encontramos esa operación.', 404)
    return JSON.parse(String(row.response))
  }
  perform(actor: string, key: string, input: Action): Reply {
    requireThat(
      typeof key === 'string' && /^[a-zA-Z0-9._:-]{1,160}$/.test(key),
      'INVALID_KEY',
      'Falta una clave de operación válida.',
    )
    requireThat(input && typeof input.type === 'string')
    const hash = fingerprint(input)
    return this.transaction(() => {
      const db = this.read()
      const p = actorOf(db, actor)
      const row = this.receipt(actor, key)
      if (row) {
        requireThat(
          row.fingerprint === hash,
          'IDEMPOTENCY_CONFLICT',
          'Ya usaste esta clave para otra operación.',
          409,
        )
        return JSON.parse(String(row.response))
      }
      let result: Reply
      try {
        result = { status: 200, body: act(db, p, input) }
        this.sql.prepare('UPDATE world SET payload=? WHERE id=1').run(JSON.stringify(db))
        if (input.type === 'reset') this.sql.exec('DELETE FROM operations')
      } catch (e) {
        if (!(e instanceof Problem)) throw e
        result = errorReply(e)
      }
      this.sql.prepare('INSERT INTO operations VALUES(?,?,?,?)').run(
        actor,
        key,
        hash,
        JSON.stringify(result),
      )
      return result
    })
  }
  close() {
    this.sql.close()
  }
}

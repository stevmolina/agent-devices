import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { Store } from './store.ts'
import { api } from './index.ts'
import { at, civil, overlaps, price, select } from './rules.ts'
import { actorOf, seed } from './data.ts'
import type { Action, ProfileId, Result, Selection, State } from '../shared/contract.ts'

const room: Selection = {
  kind: 'room',
  roomId: 'patio',
  siteId: 'humboldt',
  date: '2026-12-15',
  start: '15:00',
  duration: 60,
  people: 4,
  screen: true,
}
const desk: Selection = {
  kind: 'desk',
  siteId: 'humboldt',
  date: '2026-12-16',
  start: '08:00',
  duration: 720,
  people: 1,
}
const eventId = 'asado'
function world(t: test.TestContext) {
  const store = new Store()
  t.after(() => store.close())
  function doAction<A extends Action>(
    action: A,
    actor: ProfileId = 'malena',
    key: string = randomUUID(),
  ): Result<A> {
    const r = store.perform(actor, key, action)
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body as Result<A>
  }
  function fails(code: string, action: Action, actor: ProfileId = 'malena') {
    const result = store.perform(actor, randomUUID(), action)
    assert.ok(result.status >= 400)
    assert.equal((result.body as { code: string }).code, code)
  }
  function book(fields: Partial<Selection> = {}, actor: ProfileId = 'malena') {
    const q = doAction({ type: 'quote', ...room, ...fields }, actor)
    return doAction({ type: 'confirm', quoteId: q.id }, actor)
  }
  return { store, doAction, fails, book, state: (actor: ProfileId = 'malena') => store.state(actor) }
}
test('rule boundaries, Buenos Aires date, equipment, plans and integer costs', () => {
  const db = seed(), p = actorOf(db, 'malena')
  assert.equal(at(room.date, '23:30'), '2026-12-16T02:30:00.000Z')
  assert.deepEqual(civil(at(room.date, '23:30')), { today: room.date, time: '23:30' })
  assert.ok(overlaps(room, { ...room, start: '15:30' }))
  assert.ok(!overlaps(room, { ...room, start: '16:00' }))
  assert.equal(price(room, p).credits, 2)
  assert.equal(price({ ...room, duration: 30, roomId: 'taller' }, p).credits, 2)
  assert.throws(() => select({ ...room, video: true }, p, db.now), { code: 'CAPACITY' })
  assert.throws(() => select({ ...room, date: '2026-12-25' }, p, db.now), { code: 'CLOSED' })
  assert.throws(() => select({ ...desk, siteId: 'dorrego' }, actorOf(db, 'desk'), db.now), {
    code: 'FIXED_DESK',
  })
  assert.throws(() => select(desk, actorOf(db, 'lv'), db.now), { code: 'PLAN_DAY_INVALID' })
  assert.equal(select({ ...desk, date: '2026-12-18' }, actorOf(db, 'lv'), db.now).kind, 'desk')
  const late = { ...room, siteId: 'retiro', roomId: 'rio', start: '21:00' } as const
  assert.throws(() => select(late, actorOf(db, 'visita'), db.now), { code: 'RECEPTION_CLOSED' })
  assert.equal(select(late, actorOf(db, 'desk'), db.now).start, '21:00')
})
test('agenda, ordered choices, retry, replays and reversal with a second cancellation', (t) => {
  const { store, state, doAction, fails } = world(t)
  const before = state()
  assert.equal(before.time, '10:10')
  assert.deepEqual(before.balance, { days: 3, credits: 9, passes: 0 })
  assert.equal(before.bookings.filter((x) => x.date === before.today).length, 1)
  assert.deepEqual(doAction({ type: 'availability', ...room }).map((x) => x.id), ['patio', 'taller'])
  const q = doAction({ type: 'quote', ...room })
  assert.equal(q.after.credits, 7)
  assert.deepEqual(state().balance, before.balance)
  const action = { type: 'confirm', quoteId: q.id } as const
  const b = doAction(action, 'malena', 'double')
  assert.equal(doAction(action, 'malena', 'double').id, b.id)
  assert.throws(() => store.perform('malena', 'double', { type: 'reset' }), {
    code: 'IDEMPOTENCY_CONFLICT',
  })
  fails('QUOTE_USED', action)
  assert.equal(state().balance.credits, 7)
  assert.equal(state().ledger[0].bookingId, b.id)
  assert.equal(state().ledger[0].credits, -2)
  const cancel = { type: 'cancel', version: b.version, bookingId: b.id } as const
  assert.equal(doAction({ ...cancel, type: 'refund' }).credits, 2)
  fails('FORBIDDEN', cancel, 'tomas')
  assert.ok(!JSON.stringify(state('tomas')).includes(b.id))
  assert.equal(doAction(cancel).status, 'cancelled')
  assert.equal(doAction(cancel).refund.credits, 2)
  assert.deepEqual(state().balance, before.balance)
  assert.equal(state().ledger.filter((m) => m.bookingId === b.id).length, 2)
  assert.equal(
    state().bookings.find((x) => x.date === before.today && x.kind === 'desk')?.status,
    'confirmed',
  )
  assert.equal(doAction({ type: 'availability', ...room }, 'tomas')[0].id, 'patio')
})
test('race button, nearby slots, versioned changes, exact price delta and rollback', (t) => {
  const { state, book, doAction, fails } = world(t)
  const q = doAction({ type: 'quote', ...room })
  doAction({ type: 'simulateTaken', quoteId: q.id })
  fails('SLOT_TAKEN', { type: 'confirm', quoteId: q.id })
  assert.equal(state().balance.credits, 9)
  assert.deepEqual(doAction({ type: 'availability', ...room }).map((r) => r.id), ['taller'])
  const original = book({ start: '16:00' })
  fails('SLOT_TAKEN', { type: 'quote', ...room, start: '15:30' })
  const change = {
    type: 'quote',
    ...room,
    bookingId: original.id,
    version: 1,
    start: '17:00',
    roomId: 'taller',
  } as const
  const first = doAction(change)
  book({ start: '17:00', roomId: 'taller' }, 'tomas')
  fails('SLOT_TAKEN', { type: 'confirm', quoteId: first.id })
  assert.deepEqual(state().bookings.find((b) => b.id === original.id), original)
  assert.equal(state().balance.credits, 7)
  const second = doAction({ ...change, start: '18:00' })
  const changed = doAction({ type: 'confirm', quoteId: second.id })
  assert.equal(changed.id, original.id)
  assert.equal(changed.version, 2)
  assert.equal(state().balance.credits, 6)
  fails('VERSION_CONFLICT', { type: 'cancel', bookingId: original.id, version: 1 })
  doAction({ type: 'cancel', bookingId: original.id, version: 2 })
  assert.equal(state().balance.credits, 9)
})
test('trial approval is separate from requesting, reception is scoped, blocks require resolution', (t) => {
  const { state, book, doAction, fails } = world(t)
  const trial = doAction({
    type: 'request',
    kind: 'trial',
    date: '2026-12-18',
    siteId: 'humboldt',
    details: '',
  }, 'visita')
  assert.equal(state('visita').bookings.length, 0)
  const approve = { type: 'approve', requestId: trial.id } as const
  fails('FORBIDDEN', approve)
  assert.ok(doAction(approve, 'recepcion').bookingId)
  fails('TRIAL_USED', { type: 'approve', requestId: 'P-001' }, 'recepcion')
  assert.equal(state('visita').ledger.length, 0)
  assert.equal(state('visita').bookings[0].cost.money, 0)
  const b = book()
  const block = {
    type: 'block',
    roomId: 'patio',
    date: room.date,
    start: room.start,
    duration: 120,
    reason: 'Obras',
  } as const
  fails('FORBIDDEN', block)
  fails('FORBIDDEN', { ...block, roomId: 'rio' }, 'recepcion')
  fails('BLOCK_CONFLICT', block, 'recepcion')
  assert.equal(state().balance.credits, 7)
  const item = doAction({ ...block, cancelIds: [b.id] }, 'recepcion')
  assert.equal(state().balance.credits, 9)
  fails('SLOT_TAKEN', { type: 'quote', ...room })
  assert.ok(!JSON.stringify(state('tomas')).includes('Obras'))
  doAction({ type: 'unblock', blockId: item.id }, 'recepcion')
  assert.ok(book().id)
})
test('offers keep seats, expire in order and can be accepted only once', (t) => {
  const { state, doAction, fails } = world(t)
  assert.equal(doAction({ type: 'join', eventId }).status, 'confirmed')
  assert.equal(doAction({ type: 'join', eventId }, 'tomas').position, 1)
  assert.equal(doAction({ type: 'join', eventId }, 'lv').position, 2)
  doAction({ type: 'leave', eventId })
  assert.equal(state('tomas').events[0].mine?.expiresAt, at(room.date, '10:20'))
  assert.equal(state('lv').events[0].available, 0)
  doAction({ type: 'advance', minutes: 10 })
  fails('OFFER_EXPIRED', { type: 'accept', eventId }, 'tomas')
  assert.equal(doAction({ type: 'accept', eventId }, 'lv').status, 'confirmed')
  fails('OFFER_EXPIRED', { type: 'accept', eventId }, 'lv')
  assert.equal(state('recepcion').events[0].attendees?.filter((x) => x.status === 'confirmed').length, 2)
  assert.equal(state().events[0].attendees, undefined)
})
test('payments are separate, replay-safe and handle late approval and refund', (t) => {
  const { state, doAction, fails } = world(t)
  const visitor = 'visita'
  const q = doAction({ type: 'quote', ...desk, kind: 'pass' }, visitor)
  assert.equal(q.cost.money, 3800000)
  fails('PAYMENT_PENDING', { type: 'confirm', quoteId: q.id }, visitor)
  const order = doAction({ type: 'pay', quoteId: q.id, status: 'pending' }, visitor)
  assert.equal(state(visitor).bookings.length, 0)
  const callback = { type: 'payment', orderId: order.id, status: 'approved' } as const
  fails('FORBIDDEN', callback)
  const paid = doAction(callback, visitor)
  assert.equal(doAction(callback, visitor).bookingId, paid.bookingId)
  assert.equal(doAction({ ...callback, status: 'rejected' }, visitor).status, 'approved')
  assert.equal(state(visitor).bookings.length, 1)
  doAction({ type: 'cancel', version: 1, bookingId: paid.bookingId! }, visitor)
  assert.equal(state(visitor).orders[0].status, 'refund_pending')
  doAction({ ...callback, status: 'refunded' }, visitor)
  assert.equal(doAction(callback, visitor).status, 'refunded')
  const late = doAction({ type: 'quote', ...room }, visitor)
  const pending = doAction({ type: 'pay', quoteId: late.id, status: 'pending' }, visitor)
  doAction({ type: 'advance', minutes: 5 })
  const result = doAction({ ...callback, orderId: pending.id }, visitor)
  assert.ok(result.incident)
  assert.equal(result.status, 'refund_pending')
  assert.equal(state(visitor).bookings.length, 1)
  doAction({ ...callback, orderId: pending.id, status: 'refunded' }, visitor)
  assert.equal(state(visitor).ledger.reduce((n, m) => n + m.money, 0), 0)
})
test('directory consent, team isolation, quote invalidation, pass allocation', (t) => {
  const { state, doAction, fails } = world(t)
  assert.equal(state().people[0].id, 'tomas')
  assert.equal(state('tomas').people.length, 0)
  doAction({ type: 'profile', visible: true })
  assert.equal(state('tomas').people.length, 1)
  doAction({ type: 'profile', visible: false })
  assert.equal(state('tomas').people.length, 0)
  doAction({ type: 'hide', profileId: 'tomas' })
  assert.equal(state().people.length, 0)
  const q = doAction({ type: 'quote', ...room })
  fails('FORBIDDEN', { type: 'account', account: 'team' }, 'lv')
  doAction({ type: 'account', account: 'team' })
  assert.ok(state().ledger.every((m) => m.account === 'team'))
  fails('FORBIDDEN', { type: 'assign', profileId: 'malena', passes: 1 }, 'tomas')
  doAction({ type: 'assign', profileId: 'tomas', passes: 3 })
  const d = doAction({ type: 'quote', ...desk })
  assert.equal(d.after.passes, 2)
  doAction({ type: 'confirm', quoteId: d.id })
  doAction({ type: 'account', account: 'personal' })
  fails('QUOTE_EXPIRED', { type: 'confirm', quoteId: q.id })
  assert.equal(state().balance.days, 3)
})
test('check-in requires reception and a valid one-use token, reset invalidates it', (t) => {
  const { state, doAction, fails } = world(t)
  const bookingId = state().bookings.find((x) => x.date === room.date)!.id
  fails('FORBIDDEN', { type: 'qr', bookingId }, 'tomas')
  const { token } = doAction({ type: 'qr', bookingId })
  fails('FORBIDDEN', { type: 'checkin', token })
  doAction({ type: 'advance', minutes: 5 })
  fails('INVALID_CODE', { type: 'checkin', token }, 'recepcion')
  const next = doAction({ type: 'qr', bookingId })
  assert.ok(doAction({ type: 'checkin', token: next.token }, 'recepcion').checkedInAt)
  fails('INVALID_CODE', { type: 'checkin', token: next.token }, 'recepcion')
  doAction({ type: 'reset' })
  assert.equal(state().time, '10:10')
  assert.equal(state().bookings.find((x) => x.id === bookingId)?.checkedInAt, null)
})
test('HTTP two clients, shared last slot, lost response, restart and concurrent event releases', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'huerta-demo-'))
  const path = join(dir, 'test.sqlite')
  let store = new Store(path)
  let server = api(store)
  const start = async () => {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  }
  const stop = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    store.close()
  }
  t.after(async () => {
    await stop()
    rmSync(dir, { recursive: true, force: true })
  })
  let url = await start()
  async function send(p: ProfileId, input: Action | string, key: string = randomUUID()) {
    const get = typeof input === 'string'
    const r = await fetch(url + (get ? input : '/action'), {
      method: get ? 'GET' : 'POST',
      headers: { 'X-Profile': p, 'Idempotency-Key': key, 'Content-Type': 'application/json' },
      body: get ? undefined : JSON.stringify(input),
    })
    return { status: r.status, body: await r.json() as any }
  }
  const local = 'http://localhost:5173'
  const preflight = await fetch(url + '/action', { method: 'OPTIONS', headers: { Origin: local } })
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), local)
  assert.equal(
    (await fetch(url + '/state', { headers: { Origin: 'https://example.org', 'X-Profile': 'malena' } }))
      .status,
    403,
  )
  assert.equal((await fetch(url + '/state')).status, 403)
  const actors = ['malena', 'tomas'] as const
  const quotes = await Promise.all(actors.map((p) => send(p, { type: 'quote', ...room })))
  const results = await Promise.all(
    actors.map((p, i) => send(p, { type: 'confirm', quoteId: quotes[i].body.id }, 'lost')),
  )
  const won = results.findIndex((r) => r.status === 200), lost = 1 - won
  assert.ok(won >= 0)
  assert.equal(results[lost].body.code, 'SLOT_TAKEN')
  assert.equal(results[lost].status, 409)
  await stop()
  store = new Store(path)
  server = api(store)
  url = await start()
  for (const i of [won, lost]) assert.deepEqual(await send(actors[i], '/operations/lost'), results[i])
  assert.equal((await send('lv', '/operations/lost')).status, 404)
  const winner: State = (await send(actors[won], '/state')).body
  const loser: State = (await send(actors[lost], '/state')).body
  assert.equal(winner.ledger.filter((x) => x.bookingId === results[won].body.id).length, 1)
  assert.equal(loser.balance.credits, lost === 0 ? 9 : 15)
  assert.ok(!loser.bookings.some((b) => b.id === results[won].body.id))
  for (const p of ['malena', 'tomas', 'lv'] as const) await send(p, { type: 'join', eventId })
  await Promise.all([send('malena', { type: 'leave', eventId }), send('flex', { type: 'leave', eventId })])
  const staff: State = (await send('recepcion', '/state')).body
  assert.equal(staff.events[0].available, 0)
  assert.deepEqual(
    staff.events[0].attendees!.filter((x) => x.status === 'offered').map((x) => x.profileId),
    ['tomas', 'lv'],
  )
  await send('malena', { type: 'reset' })
  assert.equal((await send('malena', '/operations/lost')).status, 404)
})
test('guest access, cross-profile restrictions and balance revalidation', (t) => {
  const { state, doAction, fails, book } = world(t)
  const q = doAction({ type: 'quote', ...room })
  fails('FORBIDDEN', { type: 'confirm', quoteId: q.id }, 'tomas')
  const adjust = {
    type: 'adjust',
    profileId: 'malena',
    credits: -8,
    reason: 'Corrección de ejemplo',
  } as const
  fails('FORBIDDEN', adjust, 'tomas')
  doAction(adjust, 'recepcion')
  fails('INSUFFICIENT_CREDITS', { type: 'confirm', quoteId: q.id })
  assert.equal(state().balance.credits, 1)
  assert.equal(state().bookings.filter((b) => b.date === room.date).length, 1)
  const night = book({ start: '21:00' }, 'desk')
  fails('RECEPTION_CLOSED', { type: 'guest', bookingId: night.id, name: 'Juan' }, 'desk')
  const meeting = book({ people: 2 }, 'desk')
  const guest = { type: 'guest', bookingId: meeting.id, name: 'Juan' } as const
  fails('FORBIDDEN', guest, 'malena')
  assert.deepEqual(doAction(guest, 'desk').guests, ['Juan'])
  fails('CAPACITY', guest, 'desk')
  assert.ok(!JSON.stringify(state()).includes('Juan'))
})
test('desk transfer charges only once, invalid slots never spend a day', (t) => {
  const { state, doAction, fails, book } = world(t)
  fails('ALREADY_BOOKED', { type: 'quote', ...desk, date: room.date })
  fails('INVALID_DATE', { type: 'quote', ...desk, date: '2026-12-32' })
  fails('INVALID_INPUT', { type: 'quote', ...room, start: '25:00' })
  const b = book(desk)
  assert.equal(state().balance.days, 2)
  const change = doAction({
    type: 'quote',
    ...desk,
    siteId: 'dorrego',
    bookingId: b.id,
    version: b.version,
  })
  assert.equal(change.after.days, 2)
  const moved = doAction({ type: 'confirm', quoteId: change.id })
  assert.equal(moved.siteId, 'dorrego')
  assert.equal(state().balance.days, 2)
  doAction({ type: 'cancel', bookingId: b.id, version: moved.version })
  assert.equal(state().balance.days, 3)
})

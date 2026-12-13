import type { Action, Booking, Cost, Payment, Quote, Selection } from '../shared/contract.ts'
import type { Actor, Demo, Estimate, Reservation } from './data.ts'
import { audit, balance, bookingView, id, post, ref, refund } from './data.ts'
import {
  at,
  catalog,
  civil,
  delta,
  empty,
  findRoom,
  findSite,
  overlaps,
  permit,
  plus,
  price,
  Problem,
  requireThat,
  rooms,
  select,
} from './rules.ts'

export function own(db: Demo, p: Actor, bookingId: string) {
  const b = db.bookings.find((x) => x.id === bookingId)
  permit(b && b.profileId === p.id)
  return b
}
export function inventory(db: Demo, actor: Actor, s: Selection, ignore?: string) {
  const others = db.bookings.filter((b) => b.status === 'confirmed' && b.date === s.date && b.id !== ignore)
  const local = others.filter((b) => b.siteId === s.siteId)
  if (s.kind === 'room') {
    if (
      local.some((b) => b.roomId === s.roomId && overlaps(s, b)) ||
      db.blocks.some((b) => b.roomId === s.roomId && overlaps(s, b))
    ) {
      throw new Problem('SLOT_TAKEN', 'Se ocupó la sala. Elegí otra sala u otro horario.')
    }
  } else {
    if (others.some((b) => b.profileId === actor.id && b.kind !== 'room')) {
      throw new Problem('ALREADY_BOOKED', 'Ya tenés escritorio ese día. Cambiá la reserva vigente.')
    }
    if (local.filter((b) => b.kind !== 'room').length >= findSite(s.siteId).desks) {
      throw new Problem('SLOT_TAKEN', 'Ya no quedan escritorios. Elegí otra sede.')
    }
  }
}
export function available(db: Demo, p: Actor, a: Extract<Action, { type: 'availability' }>) {
  const ignore = a.bookingId ? own(db, p, a.bookingId).id : undefined
  findSite(a.siteId)
  return rooms.filter((r) => r.siteId === a.siteId).filter((r) => {
    try {
      const s = select({ ...a, kind: 'room', roomId: r.id }, p, db.now)
      inventory(db, p, s, ignore)
      return true
    } catch (e) {
      if (e instanceof Problem && ['SLOT_TAKEN', 'CAPACITY'].includes(e.code)) return false
      throw e
    }
  }).sort((a, b) => a.capacity - b.capacity || a.credits - b.credits)
}
type Choice = Selection & { bookingId?: string; version?: number }
function verify(db: Demo, p: Actor, a: Choice) {
  const s = select(a, p, db.now)
  const old = a.bookingId !== undefined ? own(db, p, a.bookingId) : undefined
  if (old) {
    permit(old.account === p.account && old.kind === s.kind)
    requireThat(
      old.version === a.version && old.status === 'confirmed',
      'VERSION_CONFLICT',
      'La reserva cambió. Volvé a abrir el detalle.',
      409,
    )
    requireThat(
      !old.checkedInAt && old.startsAt > db.now && !old.orderId && old.guests.length < s.people,
      'CHANGE_UNAVAILABLE',
      'No se puede cambiar esta reserva. Consultá a recepción.',
      409,
    )
  }
  inventory(db, p, s, old?.id)
  const cost = price(s, p)
  const change = delta(old?.cost ?? empty(), cost)
  const after = balance(db, p)
  if (after.credits + change.credits < 0) {
    throw new Problem(
      'INSUFFICIENT_CREDITS',
      `Tenés ${after.credits} créditos y necesitás ${-change.credits}.`,
    )
  }
  after.credits += change.credits
  if (after.days !== null) {
    after.days += change.days
    if (after.days < 0) throw new Problem('INSUFFICIENT_DAYS', 'No te quedan días. Elegí un pase diario.')
  }
  after.passes += change.passes
  if (after.passes < 0) throw new Problem('INSUFFICIENT_PASSES', 'Pedí más pases a tu equipo.')
  return { s, cost, old, change, after }
}
export function quote(db: Demo, p: Actor, a: Choice): Quote {
  const { s, cost, old, after } = verify(db, p, a)
  const q = {
    ...s,
    id: id(),
    account: p.account,
    cost,
    after,
    refund: at(s.date, s.start) > db.now ? cost : empty(),
    expiresAt: plus(db.now, catalog.quoteMinutes),
    policy: catalog.policy,
    bookingId: old?.id,
    version: old?.version,
  }
  db.quotes.push({ ...q, owner: p.id, epoch: p.epoch, terms: catalog.version })
  return q
}
export function estimate(db: Demo, p: Actor, quoteId: string) {
  const q = db.quotes.find((q) => q.id === quoteId)
  permit(q && q.owner === p.id)
  return q
}
export function addBooking(
  db: Demo,
  p: Actor,
  s: Selection,
  cost: Cost,
  change: Cost,
  old?: Reservation,
  orderId?: string,
) {
  const startsAt = at(s.date, s.start), endsAt = plus(startsAt, s.duration)
  const b: Reservation = {
    ...s,
    startsAt,
    endsAt,
    end: civil(endsAt).time,
    profileId: p.id,
    account: p.account,
    name: p.name,
    status: 'confirmed',
    id: old?.id ?? ref(),
    version: (old?.version ?? 0) + 1,
    checkedInAt: null,
    guests: old?.guests ?? [],
    ...(orderId ? { orderId } : {}),
    cost,
    refund: empty(),
  }
  if (old) db.bookings[db.bookings.indexOf(old)] = b
  else db.bookings.push(b)
  const label = (old ? 'Cambio · ' : '') + (b.roomId ? findRoom(b.roomId).name : 'Escritorio') + ' · ' +
    findSite(b.siteId).name
  if (Object.values(change).some(Boolean)) post(db, p.id, label, change, b)
  audit(db, b.siteId, p.name + ' · ' + label + ' · ' + b.id)
  if (old && old.siteId !== b.siteId) audit(db, old.siteId, 'Cambio de sede · ' + b.id)
  return bookingView(b, db.now)
}
export function confirm(db: Demo, p: Actor, q: Estimate, orderId?: string): Booking {
  if (q.used) throw new Problem('QUOTE_USED', 'Esta cotización ya se usó. Consultá tu agenda.')
  if (
    q.expiresAt <= db.now || q.terms !== catalog.version || q.epoch !== p.epoch || q.account !== p.account
  ) {
    throw new Problem('QUOTE_EXPIRED', 'La cotización venció. Volvé a consultar.')
  }
  const { s, cost, change, old } = verify(db, p, q)
  for (const unit of Object.keys(cost) as (keyof Cost)[]) {
    requireThat(q.cost[unit] === cost[unit], 'QUOTE_EXPIRED', 'Cambió el costo. Volvé a consultar.', 409)
  }
  if (cost.money && !orderId) throw new Problem('PAYMENT_PENDING', 'Falta confirmar el pago de prueba.')
  const b = addBooking(db, p, s, cost, change, old, orderId)
  q.used = b.id
  return b
}
export function cancel(db: Demo, b: Reservation, version: number, force = false) {
  if (b.status === 'cancelled') return bookingView(b, db.now)
  if (version !== b.version) throw new Problem('VERSION_CONFLICT', 'La reserva cambió. Revisá el detalle.')
  requireThat(force || b.endsAt > db.now, 'PAST', 'La reserva ya terminó.', 409)
  b.refund = force ? b.cost : refund(b, db.now)
  b.status = 'cancelled'
  b.version++
  const reversal = { ...b.refund, money: 0 }
  if (Object.values(reversal).some(Boolean)) post(db, b.profileId, 'Reintegro · ' + b.id, reversal, b)
  if (b.refund.money) {
    const order = db.orders.find((o) => o.id === b.orderId)!
    order.status = 'refund_pending'
  }
  audit(db, b.siteId, 'Cancelación · ' + b.name + ' · ' + b.id)
  return bookingView(b, db.now)
}
export function payment(db: Demo, p: Actor, a: Extract<Action, { type: 'pay' | 'payment' }>) {
  const order = a.type === 'pay'
    ? db.orders.find((o) => o.quoteId === a.quoteId)
    : db.orders.find((o) => o.id === a.orderId)
  if (order) permit(order.owner === p.id)
  else permit(a.type === 'pay')
  const q = estimate(db, p, a.type === 'pay' ? a.quoteId : order!.quoteId)
  requireThat(q.cost.money > 0)
  const o: Demo['orders'][number] = order ??
    { id: ref(), owner: p.id, quoteId: q.id, status: 'pending', amount: q.cost.money }
  if (!order) db.orders.push(o)
  const status: Payment = a.status
  requireThat(
    ['approved', 'pending', 'rejected', 'refunded'].includes(status) &&
      (a.type !== 'pay' || status !== 'refunded'),
  )
  if (status === 'refunded' && o.status === 'refund_pending') {
    o.status = 'refunded'
    const b = db.bookings.find((b) => b.id === o.bookingId)
    post(db, p.id, 'Devolución de prueba · ' + o.id, { ...empty(), money: o.amount }, b)
  } else if (o.status === 'pending' || o.status === 'rejected') {
    if (status === 'approved') {
      try {
        o.bookingId = confirm(db, p, q, o.id).id
        o.status = 'approved'
      } catch (e) {
        if (!(e instanceof Problem)) throw e
        o.status = 'refund_pending'
        o.incident = 'Pago sin reserva · ' + e.message
        post(db, p.id, 'Cobro sin reserva · ' + o.id, { ...empty(), money: -o.amount })
        audit(db, q.siteId, o.incident + ' · ' + o.id)
      }
    } else if (status === 'rejected') o.status = 'rejected'
  }
  const { owner, ...result } = o
  return result
}

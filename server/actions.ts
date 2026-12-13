import type { Action, Ticket } from '../shared/contract.ts'
import type { Actor, Demo, Listing } from './data.ts'
import {
  actorOf,
  audit,
  balance,
  bookingView,
  id,
  post,
  profileView,
  ref,
  refund,
  seats,
  seed,
  team,
} from './data.ts'
import {
  at,
  catalog,
  checkInterval,
  civil,
  empty,
  field,
  findRoom,
  findSite,
  hours,
  integer,
  overlaps,
  permit,
  plus,
  Problem,
  requireThat,
  select,
  weekday,
} from './rules.ts'
import {
  addBooking,
  available,
  cancel,
  confirm,
  estimate,
  inventory,
  own,
  payment,
  quote,
} from './bookings.ts'

function promote(db: Demo, e: Listing) {
  let position = 0
  for (const x of e.attendees) {
    if (x.status === 'waiting' && seats(e) > 0 && db.now < at(e.date, e.start)) {
      x.status = 'offered'
      x.expiresAt = plus(db.now, catalog.offerMinutes)
      audit(db, e.siteId, 'Lugar ofrecido · ' + x.name + ' · ' + e.title)
    }
    x.position = x.status === 'waiting' ? ++position : null
  }
}
function advance(db: Demo, minutes: number) {
  const target = plus(db.now, integer(minutes, 1, 60 * 24 * 17))
  requireThat(
    civil(target).today <= catalog.through,
    'INVALID_DATE',
    'El ciclo de la demo termina el 31 de diciembre.',
  )
  // Replay each deadline in order even when skipping several offer windows.
  for (;;) {
    const next = db.events.flatMap((e) =>
      e.attendees.flatMap((x) =>
        x.expiresAt && x.status === 'offered' && x.expiresAt <= target ? [x.expiresAt] : []
      )
    ).sort()[0]
    if (!next) {
      break
    }
    db.now = next
    for (const e of db.events) {
      for (const x of e.attendees) {
        if (x.status === 'offered' && x.expiresAt === next) {
          x.status = 'expired'
          x.expiresAt = null
          audit(db, e.siteId, 'Oferta vencida · ' + x.name)
        }
      }
      promote(db, e)
    }
  }
  db.now = target
}
function rsvp(db: Demo, p: Actor, a: Extract<Action, { type: 'join' | 'accept' | 'leave' }>) {
  permit(p.role === 'member')
  const e = db.events.find((e) => e.id === a.eventId)
  requireThat(e)
  requireThat(at(e.date, e.start) > db.now, 'PAST', 'El evento ya empezó.', 409)
  let x = e.attendees.find((x) => x.profileId === p.id)
  if (a.type === 'join') {
    if (x && x.status !== 'cancelled' && x.status !== 'expired') return x
    e.attendees = e.attendees.filter((y) => y !== x)
    x = {
      profileId: p.id,
      eventId: e.id,
      name: p.name,
      status: seats(e) > 0 ? 'confirmed' : 'waiting',
      position: null,
      expiresAt: null,
    }
    e.attendees.push(x)
  } else {
    requireThat(x, 'NO_RSVP', 'Todavía no te anotaste.', 409)
    if (a.type === 'accept') {
      requireThat(
        x.status === 'offered' && x.expiresAt && x.expiresAt > db.now,
        'OFFER_EXPIRED',
        'Ya no tenés una oferta vigente.',
        409,
      )
      x.status = 'confirmed'
    } else x.status = 'cancelled'
    x.expiresAt = null
  }
  promote(db, e)
  const label = {
    confirmed: 'Confirmado',
    waiting: 'En espera',
    cancelled: 'Baja',
    offered: 'Oferta',
    expired: 'Venció',
  }
  audit(db, e.siteId, e.title + ' · ' + p.name + ' · ' + label[x.status])
  return x
}
function resolve(db: Demo, p: Actor, a: Extract<Action, { type: 'approve' | 'reject' }>) {
  const r = db.requests.find((r) => r.id === a.requestId)
  permit(p.role === 'staff' && r && r.siteId === p.siteId)
  requireThat(r.status === 'pending', 'VERSION_CONFLICT', 'Este pedido ya se resolvió.', 409)
  if (a.type === 'approve' && r.kind === 'trial') {
    requireThat(
      !db.requests.some((other) =>
        other.profileId === r.profileId && other.kind === 'trial' && other.status === 'approved'
      ),
      'TRIAL_USED',
      'La visita ya tiene una prueba aprobada.',
      409,
    )
    const visitor = actorOf(db, r.profileId)
    const s = select(
      { kind: 'pass', siteId: r.siteId, date: r.date, start: '08:00', duration: 720, people: 1 },
      visitor,
      db.now,
    )
    inventory(db, visitor, s)
    r.bookingId = addBooking(db, visitor, s, empty(), empty()).id
  }
  r.status = a.type === 'approve' ? 'approved' : 'rejected'
  audit(db, r.siteId, (a.type === 'approve' ? 'Aprobación' : 'Rechazo') + ' · ' + r.id)
  return r
}
function block(db: Demo, p: Actor, a: Extract<Action, { type: 'block' }>) {
  permit(p.role === 'staff' && findRoom(a.roomId).siteId === p.siteId)
  weekday(a.date)
  checkInterval(a)
  requireThat(plus(at(a.date, a.start), a.duration) > db.now)
  const reason = field(a.reason)
  const affected = db.bookings.filter((b) =>
    b.roomId === a.roomId && b.status === 'confirmed' && overlaps(a, b)
  )
  const ids = a.cancelIds ?? []
  requireThat(
    Array.isArray(ids) && affected.length === ids.length && affected.every((b) => ids.includes(b.id)),
    'BLOCK_CONFLICT',
    affected.length
      ? 'Resolvé las reservas afectadas antes de bloquear: ' + affected.map((b) => b.id).join(', ')
      : 'La lista de reservas cambió.',
    409,
  )
  for (const b of affected) cancel(db, b, b.version, true)
  const { roomId, date, start, duration } = a
  const item = { roomId, date, start, duration, reason, id: ref() }
  db.blocks.push(item)
  audit(db, p.siteId, 'Bloqueo · ' + findRoom(roomId).name + ' · ' + reason)
  return item
}
function checkin(db: Demo, p: Actor, token: string) {
  permit(p.role === 'staff')
  const code = db.codes.find((c) => c.token === token)
  requireThat(code && code.expiresAt > db.now, 'INVALID_CODE', 'Código inválido o vencido.', 409)
  const b = db.bookings.find((b) => b.id === code.bookingId)
  permit(b && b.siteId === p.siteId)
  requireThat(
    b.version === code.version && b.status === 'confirmed' && !b.checkedInAt && b.endsAt > db.now,
    'INVALID_CODE',
    'Pedí un código nuevo.',
    409,
  )
  b.checkedInAt = db.now
  b.version++
  db.codes = db.codes.filter((c) => c !== code)
  audit(db, p.siteId, 'Ingreso · ' + b.name + ' · ' + b.id)
  return bookingView(b, db.now)
}
export function act(db: Demo, p: Actor, a: Action) {
  switch (a.type) {
    case 'reset':
      Object.assign(db, seed())
      break
    case 'advance':
      advance(db, a.minutes)
      break
    case 'availability':
      return available(db, p, a)
    case 'quote':
      return quote(db, p, a)
    case 'confirm':
      return confirm(db, p, estimate(db, p, a.quoteId))
    case 'simulateTaken': {
      permit(p.id === 'malena')
      const q = estimate(db, p, a.quoteId)
      requireThat(q.kind === 'room' && !q.used && q.expiresAt > db.now)
      const tomas = actorOf(db, 'tomas')
      const simulated = quote(db, tomas, { ...q, bookingId: undefined, version: undefined })
      confirm(db, tomas, estimate(db, tomas, simulated.id))
      break
    }
    case 'pay':
    case 'payment':
      return payment(db, p, a)
    case 'cancel':
    case 'refund': {
      const b = own(db, p, a.bookingId)
      if (a.type === 'cancel') return cancel(db, b, a.version)
      requireThat(b.version === a.version, 'VERSION_CONFLICT', 'Revisá la reserva actualizada.', 409)
      return refund(b, db.now)
    }
    case 'join':
    case 'leave':
    case 'accept':
      return rsvp(db, p, a)
    case 'capacity': {
      const e = db.events.find((e) => e.id === a.eventId)
      permit(p.role === 'staff' && e && e.siteId === p.siteId)
      requireThat(
        integer(a.capacity) >= e.capacity - seats(e),
        'CAPACITY',
        'Hay más lugares comprometidos.',
        409,
      )
      e.capacity = a.capacity
      promote(db, e)
      audit(db, p.siteId, 'Cupo · ' + e.title + ' · ' + a.capacity)
      break
    }
    case 'request': {
      permit(p.role !== 'staff')
      findSite(a.siteId)
      weekday(a.date)
      requireThat(
        a.date >= civil(db.now).today &&
          ['trial', 'event', 'changePlan', 'cancelPlan', 'delete', 'report', 'support'].includes(a.kind),
      )
      if (a.kind === 'trial') {
        permit(p.role === 'visitor')
        requireThat(
          !db.requests.some((r) => r.profileId === p.id && r.kind === 'trial' && r.status === 'approved'),
          'TRIAL_USED',
          'Ya tenés una prueba aprobada.',
          409,
        )
        select(
          { kind: 'pass', siteId: a.siteId, date: a.date, start: '08:00', duration: 720, people: 1 },
          p,
          db.now,
        )
      }
      const r: Ticket = {
        id: ref(),
        name: p.name,
        profileId: p.id,
        kind: a.kind,
        siteId: a.siteId,
        date: a.date,
        details: field(a.details, 1200, true),
        status: 'pending',
      }
      db.requests.unshift(r)
      audit(db, r.siteId, 'Solicitud · ' + r.id)
      return r
    }
    case 'approve':
    case 'reject':
      return resolve(db, p, a)
    case 'block':
      return block(db, p, a)
    case 'unblock': {
      const b = db.blocks.find((b) => b.id === a.blockId)
      permit(p.role === 'staff' && b && findRoom(b.roomId).siteId === p.siteId)
      db.blocks = db.blocks.filter((x) => x !== b)
      audit(db, p.siteId, 'Fin del bloqueo · ' + b.id)
      break
    }
    case 'adjust': {
      const member = actorOf(db, a.profileId)
      permit(
        p.role === 'staff' && member.plan &&
          (member.siteId === p.siteId ||
            db.bookings.some((b) =>
              b.profileId === member.id && b.siteId === p.siteId && b.status === 'confirmed' &&
              b.endsAt > db.now
            )),
      )
      const reason = field(a.reason)
      requireThat(
        integer(a.credits, -100, 100) !== 0 && balance(db, member, 'personal').credits + a.credits >= 0,
      )
      post(db, member.id, 'Ajuste · ' + reason, { ...empty(), credits: a.credits })
      audit(db, p.siteId, 'Ajuste · ' + member.name + ' · ' + reason + ' · ' + a.credits)
      break
    }
    case 'guest': {
      const b = own(db, p, a.bookingId)
      requireThat(
        b.kind === 'room' && b.status === 'confirmed' && b.endsAt > db.now &&
          b.guests.length + 1 < b.people,
        'CAPACITY',
        'Revisá la cantidad de invitados.',
        409,
      )
      const h = hours(findSite(b.siteId), b.date)
      requireThat(
        h && at(b.date, b.start) >= plus(at(b.date, '00:00'), h.open) &&
          b.endsAt <= plus(at(b.date, '00:00'), h.close),
        'RECEPTION_CLOSED',
        'Tus invitados necesitan recepción abierta.',
        409,
      )
      b.guests.push(field(a.name, 60))
      b.version++
      audit(db, b.siteId, 'Invitación · ' + b.id)
      return bookingView(b, db.now)
    }
    case 'qr': {
      const b = own(db, p, a.bookingId)
      requireThat(
        b.status === 'confirmed' && !b.checkedInAt && b.date === civil(db.now).today && b.endsAt > db.now,
        'CHECKIN_UNAVAILABLE',
        'El código se habilita el día de tu reserva.',
        409,
      )
      const code = { token: 'DEMO-' + id(), expiresAt: plus(db.now, 5) }
      db.codes = db.codes.filter((c) => c.bookingId !== b.id && c.expiresAt > db.now)
      db.codes.push({ ...code, bookingId: b.id, version: b.version })
      return code
    }
    case 'checkin':
      return checkin(db, p, a.token)
    case 'profile': {
      permit(p.role !== 'staff')
      if (a.visible !== undefined) {
        requireThat(typeof a.visible === 'boolean' && p.role === 'member')
        p.visible = a.visible
      }
      for (const key of ['project', 'profession', 'topic', 'name'] as const) {
        if (a[key] !== undefined) p[key] = field(a[key], 90, key !== 'name')
      }
      for (const b of db.bookings) if (b.profileId === p.id) b.name = p.name
      for (const e of db.events) for (const x of e.attendees) if (x.profileId === p.id) x.name = p.name
      return profileView(p)
    }
    case 'hide': {
      permit(p.role === 'member' && actorOf(db, a.profileId).role === 'member' && p.id !== a.profileId)
      db.hidden.push([p.id, a.profileId])
      break
    }
    case 'account': {
      permit(p.teamRole && ['personal', 'team'].includes(a.account))
      if (p.account !== a.account) {
        p.epoch++
        p.account = a.account
      }
      return profileView(p)
    }
    case 'assign': {
      const member = actorOf(db, a.profileId)
      permit(p.teamRole === 'admin' && member.teamRole === 'member')
      const n = integer(a.passes, 0) - balance(db, member, 'team').passes
      requireThat(
        n <= balance(db, p, 'team').passes,
        'INSUFFICIENT_PASSES',
        'No quedan tantos pases para asignar.',
        409,
      )
      for (const actor of [p, member]) {
        post(
          db,
          actor.id,
          'Asignación de pases',
          { ...empty(), passes: actor === p ? -n : n },
          undefined,
          db.now,
          'team',
        )
      }
      return team(db, p)
    }
    default:
      throw new Problem('INVALID_ACTION', 'Acción desconocida.', 400)
  }
  return { ok: true }
}

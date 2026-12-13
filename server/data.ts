import { randomUUID } from 'node:crypto'
import type {
  Block,
  Booking,
  CommunityEvent,
  Cost,
  Movement,
  Order,
  Profile,
  ProfileId,
  Quote,
  RSVP,
  SiteId,
  State,
  Ticket,
} from '../shared/contract.ts'
import { at, catalog, civil, empty, permit, plans, plus, rooms, sites } from './rules.ts'

export type Actor = Profile & { epoch: number }
export type Reservation = Booking & { startsAt: string; endsAt: string }
export type Estimate = Quote & { owner: ProfileId; epoch: number; terms: string; used?: string }
export type Listing = Omit<CommunityEvent, 'available' | 'mine' | 'waiting'> & { attendees: RSVP[] }
export interface Demo {
  now: string
  profiles: Actor[]
  bookings: Reservation[]
  quotes: Estimate[]
  ledger: (Movement & { owner: ProfileId })[]
  blocks: Block[]
  events: Listing[]
  requests: Ticket[]
  orders: (Order & { owner: ProfileId })[]
  audit: (State['audit'][number] & { siteId: SiteId })[]
  hidden: [ProfileId, ProfileId][]
  codes: { token: string; expiresAt: string; bookingId: string; version: number }[]
}
export const id = () => randomUUID()
export const ref = () => 'H-' + id().slice(0, 8).toUpperCase()
function profile(id: ProfileId, name: string, plan: Profile['plan'], siteId: SiteId = 'humboldt'): Actor {
  return {
    id,
    name,
    plan,
    siteId,
    epoch: 0,
    role: plan ? 'member' : id === 'recepcion' ? 'staff' : 'visitor',
    account: 'personal',
    teamRole: id === 'malena' ? 'admin' : id === 'tomas' ? 'member' : null,
    access24: plan === 'Desk' || plan === 'Flex',
    visible: id === 'tomas',
    project: '',
    profession: '',
    topic: '',
  }
}
export function actorOf(db: Demo, id: string) {
  const user = db.profiles.find((p) => p.id === id)
  permit(user)
  return user
}
export function post(
  db: Demo,
  owner: ProfileId,
  label: string,
  change: Cost,
  booking?: Booking,
  createdAt = db.now,
  account = booking?.account ?? 'personal',
) {
  db.ledger.unshift({ id: id(), owner, label, createdAt, account, bookingId: booking?.id, ...change })
}
export function audit(db: Demo, siteId: SiteId, label: string) {
  db.audit.unshift({ createdAt: db.now, siteId, label })
}
export function seed(): Demo {
  const db: Demo = {
    now: at('2026-12-15', '10:10'),
    profiles: [
      profile('malena', 'Malena Ríos', '8D', 'dorrego'),
      profile('tomas', 'Tomás Vega', '8D'),
      profile('lv', 'Luz Díaz', 'LV', 'dorrego'),
      profile('desk', 'Diego Soto', 'Desk'),
      profile('flex', 'Flor Núñez', 'Flex', 'retiro'),
      profile('visita', 'Ana Paz', null),
      profile('recepcion', 'Recepción Humboldt', null),
    ],
    events: [{
      id: 'asado',
      siteId: 'humboldt',
      title: 'Asado en Humboldt',
      date: '2026-12-17',
      start: '19:00',
      end: '22:00',
      host: 'Equipo de Humboldt',
      accessibility: 'Terraza con ascensor',
      conditions: 'Un lugar por persona. La primera persona en espera tiene 10 minutos para aceptar.',
      capacity: 2,
      attendees: [{
        profileId: 'flex',
        name: 'Flor Núñez',
        status: 'confirmed',
        position: null,
        eventId: 'asado',
        expiresAt: null,
      }],
    }, {
      id: 'charla',
      siteId: 'dorrego',
      title: 'Charla de ilustración',
      date: '2026-12-18',
      start: '16:00',
      end: '17:00',
      host: 'Equipo de Dorrego',
      accessibility: 'Planta baja',
      conditions: 'Un lugar por persona.',
      capacity: 8,
      attendees: [],
    }],
    bookings: [],
    quotes: [],
    ledger: [],
    requests: [],
    orders: [],
    audit: [],
    hidden: [],
    codes: [],
    blocks: [],
  }
  const startCycle = at(catalog.from, '00:00')
  for (const p of db.profiles) {
    const plan = plans.find((v) => v.id === p.plan)
    if (plan) {
      post(
        db,
        p.id,
        'Inicio del ciclo · ' + plan.id,
        { ...empty(), days: plan.days ?? 0, credits: plan.credits },
        undefined,
        startCycle,
      )
    }
    if (p.teamRole) {
      post(
        db,
        p.id,
        'Asignación inicial',
        { ...empty(), passes: p.teamRole === 'admin' ? 4 : 2, credits: 6 },
        undefined,
        startCycle,
        'team',
      )
    }
  }
  function history(day: string, room: boolean, owner: ProfileId = 'malena') {
    const date = '2026-12-' + day,
      start = room ? '14:00' : '08:00',
      startsAt = at(date, start),
      duration = room ? 60 : 720
    const cost = { ...empty(), days: room ? 0 : 1, credits: room ? 2 : 0 }
    const b: Reservation = {
      id: 'H-' + owner.toUpperCase() + '-' + day + (room ? 'R' : 'D'),
      profileId: owner,
      name: actorOf(db, owner).name,
      account: 'personal',
      kind: room ? 'room' : 'desk',
      roomId: room ? 'patio' : undefined,
      siteId: 'humboldt',
      date,
      start,
      duration,
      end: room ? '15:00' : '20:00',
      startsAt,
      endsAt: plus(startsAt, duration),
      status: 'confirmed',
      version: 1,
      guests: [],
      people: room ? 4 : 1,
      checkedInAt: null,
      cost,
      refund: empty(),
    }
    db.bookings.push(b)
    post(
      db,
      owner,
      room ? 'Sala Patio' : 'Escritorio · Humboldt',
      { ...empty(), days: -cost.days, credits: -cost.credits },
      b,
      at(date, '07:30'),
    )
  }
  for (const d of ['01', '03', '07', '10', '15']) {
    history(d, false)
    if (d !== '01' && d !== '15') history(d, true)
  }
  history('15', false, 'tomas')
  db.requests.push({
    id: 'P-001',
    profileId: 'visita',
    name: 'Ana Paz',
    siteId: 'humboldt',
    date: '2026-12-16',
    kind: 'trial',
    details: 'Primera visita',
    status: 'pending',
  })
  return db
}
export function balance(db: Demo, p: Profile, account = p.account) {
  const plan = plans.find((x) => x.id === p.plan)
  const rows = db.ledger.filter((m) => m.owner === p.id && m.account === account)
  return {
    days: account === 'personal' && plan?.days ? rows.reduce((v, m) => v + m.days, 0) : null,
    credits: rows.reduce((v, m) => v + m.credits, 0),
    passes: rows.reduce((v, m) => v + m.passes, 0),
  }
}
export function team(db: Demo, p: Profile) {
  permit(p.teamRole)
  const members = db.profiles.filter((x) => x.teamRole && (p.teamRole === 'admin' || x === p)).map((x) => ({
    id: x.id,
    name: x.name,
    passes: balance(db, x, 'team').passes,
  }))
  return {
    name: 'Estudio Sur · Demo',
    expires: catalog.through,
    passes: members.reduce((n, m) => n + m.passes, 0),
    members,
  }
}
export function refund(b: Reservation, now: string) {
  return b.status === 'cancelled' ? b.refund : b.startsAt > now && !b.checkedInAt ? b.cost : empty()
}
export function profileView({ epoch, ...p }: Actor) {
  return p
}
export function bookingView(b: Reservation, now: string): Booking {
  const { startsAt, endsAt, ...rest } = b
  return { ...rest, refund: refund(b, now) }
}
export function seats(e: Listing) {
  return e.capacity - e.attendees.filter((x) => x.status === 'confirmed' || x.status === 'offered').length
}
export function state(db: Demo, p: Actor): State {
  const staff = p.role === 'staff', { now } = db, { today, time } = civil(now)
  const active = db.bookings.filter((b) => b.status === 'confirmed' && b.date >= today)
  const seen = new Set<string>()
  const days = new Set(
    active.filter((b) => b.profileId === p.id && b.account === p.account).map((b) => b.siteId + b.date),
  )
  return {
    profile: profileView(p),
    now,
    today,
    time,
    cycleEnd: catalog.through,
    balance: balance(db, p),
    sites,
    rooms,
    plans,
    bookings: db.bookings.filter((b) => staff ? b.siteId === p.siteId : b.profileId === p.id).map((b) =>
      bookingView(b, now)
    )
      .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)),
    ledger: db.ledger.filter((m) => m.owner === p.id && m.account === p.account).map(({ owner, ...m }) =>
      m
    ),
    busy: active.map(({ date, siteId, roomId, start, duration }) => ({
      date,
      siteId,
      roomId,
      start,
      duration,
    })),
    events: db.events.filter((e) => !staff || e.siteId === p.siteId).map((e) => ({
      ...e,
      available: seats(e),
      attendees: staff ? e.attendees : undefined,
      mine: e.attendees.find((x) => x.profileId === p.id) ?? null,
      waiting: e.attendees.filter((x) => x.status === 'waiting').length,
    })),
    requests: db.requests.filter((r) => staff ? r.siteId === p.siteId : r.profileId === p.id),
    orders: db.orders.filter((o) => o.owner === p.id).map(({ owner, ...o }) => o),
    audit: db.audit.filter((a) => staff && a.siteId === p.siteId).map(({ siteId, ...a }) => a),
    blocks: db.blocks.filter((b) => !staff || rooms.some((r) => r.siteId === p.siteId && r.id === b.roomId))
      .map((b) => staff ? b : { ...b, reason: 'No disponible' }),
    team: p.teamRole ? team(db, p) : null,
    benefits: sites.map((s) => ({
      siteId: s.id,
      name: 'Café Ejemplo ' + s.number + ' · Ficticio',
      details: 'Mostrá tu carnet vigente para pedir un 10 % de descuento en café.',
      expires: catalog.through,
    })),
    people: p.role !== 'member' ? [] : active.flatMap((b) => {
      const other = actorOf(db, b.profileId)
      if (
        other === p || !other.visible || other.role !== 'member' || other.account !== b.account ||
        db.hidden.some((pair) => pair.includes(p.id) && pair.includes(other.id))
      ) return []
      const day = b.siteId + b.date
      const key = other.id + day
      if (!days.has(day) || seen.has(key) || p.account !== other.account) return []
      seen.add(key)
      const { id, name, project, profession, topic } = other
      return [{ id, name, project, profession, topic, date: b.date, siteId: b.siteId }]
    }),
  }
}

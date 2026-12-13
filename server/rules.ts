import type { Cost, Plan, Profile, Room, Selection, Site, Slot } from '../shared/contract.ts'

export class Problem extends Error {
  code: string
  status: number
  constructor(code: string, message: string, status = 409) {
    super(message)
    this.code = code
    this.status = status
  }
}
export function requireThat(
  condition: unknown,
  code = 'INVALID_INPUT',
  message = 'Revisá los datos e intentá de nuevo.',
  status = 400,
): asserts condition {
  if (!condition) throw new Problem(code, message, status)
}
export function permit(condition: unknown): asserts condition {
  requireThat(condition, 'FORBIDDEN', 'No tenés acceso a esta operación.', 403)
}
export function integer(n: number, min = 1, max = 1000) {
  requireThat(Number.isSafeInteger(n) && n >= min && n <= max)
  return n
}
export function field(s: string, limit = 120, optional = false) {
  requireThat(typeof s === 'string' && s.length <= limit && (optional || s.trim().length))
  return s.trim()
}
export const catalog = {
  version: 'demo-dec-1',
  label: 'Ejemplo',
  from: '2026-12-01',
  through: '2026-12-31',
  currency: 'ARS',
  source: 'Brief de la demo, diciembre 2026',
  reviewed: '2026-12-13',
  owner: 'Equipo de demo',
  pass: 3800000,
  externalHour: 2500000,
  offerMinutes: 10,
  quoteMinutes: 5,
  policy: 'Ejemplo · Antes del inicio recuperás el total. Una vez que empieza, no hay reintegro.',
}
export const plans: Plan[] = [
  { id: 'LV', days: null, credits: 4, price: 9000000 },
  { id: '4D', days: 4, credits: 5, price: 13500000 },
  { id: '8D', days: 8, credits: 15, price: 21900000 },
  { id: '12D', days: 12, credits: 20, price: 25000000 },
  { id: 'Flex', days: null, credits: 26, price: 27000000 },
  { id: 'Desk', days: null, credits: 40, price: 32000000 },
]
export const sites: Site[] = [
  {
    id: 'dorrego',
    number: '01',
    name: 'Dorrego',
    address: 'Av. Dorrego 2133, Palermo Hollywood, CABA',
    hours: 'Lun a vie 8–20 h · Sáb 9–18 h',
    access24: false,
    desks: 10,
  },
  {
    id: 'humboldt',
    number: '02',
    name: 'Humboldt',
    address: 'Humboldt 1967, Palermo Hollywood, CABA',
    hours: 'Lun a vie 8–20 h',
    access24: true,
    desks: 12,
  },
  {
    id: 'retiro',
    number: '03',
    name: 'Puerto Retiro',
    address: 'Av. Antártida Argentina 1455, Quartier Plaza, CABA',
    hours: 'Lun a vie 8–19 h',
    access24: true,
    desks: 8,
  },
]
export const rooms: Room[] = [
  {
    id: 'patio',
    name: 'Sala Patio',
    siteId: 'humboldt',
    capacity: 4,
    credits: 2,
    screen: true,
    video: null,
    layout: 'Mesa redonda',
    accessibility: 'Planta baja, sin escalones',
  },
  {
    id: 'taller',
    name: 'Sala Taller',
    siteId: 'humboldt',
    capacity: 6,
    credits: 3,
    screen: true,
    video: true,
    layout: 'Mesa rectangular',
    accessibility: 'Ascensor disponible',
  },
  {
    id: 'jardin',
    name: 'Sala Jardín',
    siteId: 'dorrego',
    capacity: 6,
    credits: 2,
    screen: true,
    video: true,
    layout: 'Mesa rectangular',
    accessibility: 'Planta baja',
  },
  {
    id: 'rio',
    name: 'Sala Río',
    siteId: 'retiro',
    capacity: 8,
    credits: 4,
    screen: true,
    video: true,
    layout: 'Mesa ovalada',
    accessibility: 'Ascensor disponible',
  },
]
export const empty = (): Cost => ({ days: 0, credits: 0, passes: 0, money: 0 })
export const delta = (a: Cost, b: Cost): Cost => ({
  days: a.days - b.days,
  credits: a.credits - b.credits,
  passes: a.passes - b.passes,
  money: a.money - b.money,
})
export const at = (date: string, start: string) => new Date(date + 'T' + start + ':00-03:00').toISOString()
export const plus = (instant: string, min: number) =>
  new Date(Date.parse(instant) + min * 60000).toISOString()
export function civil(instant: string) {
  // Buenos Aires is UTC−03 throughout this fixed demo cycle.
  const local = plus(instant, -180)
  return { today: local.slice(0, 10), time: local.slice(11, 16) }
}
export function minutes(start: string) {
  requireThat(typeof start === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(start))
  return Number(start.slice(0, 2)) * 60 + Number(start.slice(3))
}
export function weekday(date: string) {
  requireThat(
    typeof date === 'string' && /^2026-12-(0[1-9]|[12]\d|3[01])$/.test(date),
    'INVALID_DATE',
    'Elegí una fecha de diciembre de 2026.',
  )
  return new Date(date + 'T12:00:00Z').getUTCDay()
}
export function hours(site: Site, date: string) {
  const day = weekday(date)
  if (date === '2026-12-25' || date === '2026-12-08') {
    throw new Problem('CLOSED', 'La sede está cerrada por feriado.')
  }
  if (day === 6 && site.id === 'dorrego') return { open: 540, close: 1080 }
  if (day === 6 || !day) return null
  return { open: 480, close: site.id === 'retiro' ? 1140 : 1200 }
}
export function findSite(id: string) {
  const site = sites.find((s) => s.id === id)
  requireThat(site, 'INVALID_SITE', 'Elegí una sede vigente.')
  return site
}
export function findRoom(id?: string) {
  const room = rooms.find((r) => r.id === id)
  requireThat(room, 'INVALID_ROOM', 'Elegí una sala.')
  return room
}
type Interval = Pick<Slot, 'date' | 'start' | 'duration'>
export function overlaps(a: Interval, b: Interval) {
  return a.date === b.date && minutes(a.start) < minutes(b.start) + b.duration &&
    minutes(b.start) < minutes(a.start) + a.duration
}
export function checkInterval(s: Interval) {
  const m = minutes(s.start)
  requireThat(m % 15 === 0 && integer(s.duration, 15, 1440) % 15 === 0 && m + s.duration <= 1440)
  return m
}
export function select(input: Selection, actor: Profile, now: string): Selection {
  permit(actor.role !== 'staff')
  const { siteId, kind, date } = input
  const site = findSite(siteId)
  const day = weekday(date)
  requireThat(date >= civil(now).today, 'PAST', 'Elegí un día a partir de hoy.')
  const reception = hours(site, date)
  if (kind === 'desk' || kind === 'pass') {
    if (kind === 'pass') {
      permit(actor.account === 'personal')
      requireThat(day > 0 && day < 6, 'PLAN_DAY_INVALID', 'El pase diario es de lunes a viernes.')
    } else {
      requireThat(actor.plan, 'NO_PLAN', 'Elegí un pase diario o pedí un día de prueba.')
      if (actor.account === 'personal') {
        if (actor.plan === 'LV' && day !== 1 && day !== 5) {
          throw new Problem(
            'PLAN_DAY_INVALID',
            'Tu plan cubre lunes y viernes. Elegí el próximo lunes o viernes.',
          )
        }
        if (actor.plan === 'Desk' && siteId !== actor.siteId) {
          throw new Problem(
            'FIXED_DESK',
            'Tu puesto fijo está en ' + findSite(actor.siteId).name +
              '. Podés reservar salas en las otras sedes.',
          )
        }
      }
    }
    requireThat(reception, 'CLOSED', 'No hay escritorios disponibles ese día.', 409)
    const start = reception.open === 540 ? '09:00' : '08:00'
    const duration = reception.close - reception.open
    requireThat(plus(at(date, start), duration) > now, 'CLOSED', 'Ya terminó la jornada.', 409)
    return { kind, date, siteId, start, duration, people: 1 }
  }
  requireThat(kind === 'room')
  const { roomId, start, people, duration, screen = false, video = false } = input
  const room = findRoom(roomId)
  requireThat(room.siteId === siteId && typeof screen === 'boolean' && typeof video === 'boolean')
  const m = checkInterval(input)
  requireThat(
    duration % 30 === 0 && duration <= 480,
    'DURATION',
    'Elegí entre 30 minutos y 8 horas, en bloques de media hora.',
  )
  requireThat(at(date, start) > now, 'PAST', 'Elegí un horario más tarde.')
  requireThat(
    (actor.access24 && site.access24) ||
      (reception && m >= reception.open && m + duration <= reception.close),
    'RECEPTION_CLOSED',
    'Recepción está cerrada. Solo pueden ingresar socios habilitados.',
    409,
  )
  requireThat(
    integer(people) <= room.capacity && (!screen || room.screen) && (!video || room.video),
    'CAPACITY',
    'La sala no cumple los requisitos.',
    409,
  )
  return { kind, date, siteId, roomId, start, duration, people, screen, video }
}
export function price(s: Selection, actor: Profile): Cost {
  const cost = empty()
  if (s.kind === 'pass') cost.money = catalog.pass
  else if (s.kind === 'desk') {
    if (actor.account === 'team') cost.passes = 1
    else if (plans.find((p) => p.id === actor.plan)?.days) cost.days = 1
  } else if (!actor.plan) cost.money = catalog.externalHour * s.duration / 60
  else cost.credits = Math.ceil(findRoom(s.roomId).credits * s.duration / 60)
  return cost
}

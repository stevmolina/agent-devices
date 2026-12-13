import type { Cost, Selection, State, Booking, Slot } from '../../shared/contract'
import { clock, minutes } from './finder'

export function dateName(date: string, short = false) {
  return new Date(date + 'T12:00:00Z').toLocaleDateString(
    'es-AR',
    short
      ? { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }
      : { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
  )
}
export const quantity = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's')
export const hour = (start: string) => start.replace(/^0(\d):00$/, '$1').replace(/:00$/, '')
export const span = (s: Pick<Slot, 'start' | 'duration'>) =>
  hour(s.start) + ' a ' + hour(clock(minutes(s.start) + s.duration)) + ' h'
export function price(cost: Cost) {
  return [
    cost.credits && quantity(cost.credits, 'crédito'),
    cost.days && quantity(cost.days, 'día'),
    cost.passes && quantity(cost.passes, 'pase'),
    cost.money && '$' + (cost.money / 100).toLocaleString('es-AR'),
  ]
    .filter(Boolean)
    .join(' + ')
}
export function refundText(cost: Cost) {
  return price(cost)
    ? 'Si cancelás ahora, recuperás ' + price(cost) + '.'
    : 'Si cancelás ahora, no hay reintegro.'
}
export const siteFor = (s: State, id: string) => s.sites.find((site) => site.id === id)!
export const roomFor = (s: State, id?: string) => s.rooms.find((room) => room.id === id)
export function resource(s: State, selection: Selection) {
  if (selection.kind === 'room') return roomFor(s, selection.roomId)?.name ?? 'Sala'
  if (selection.kind === 'pass') return 'Pase diario'
  return s.profile.plan === 'Desk' && 'account' in selection && selection.account === 'personal'
    ? 'Puesto fijo'
    : 'Escritorio flexible'
}
export function slotFields({ siteId, date, start, duration, people, screen, video }: Slot): Slot {
  return { siteId, date, start, duration, people, screen, video }
}
export function changeFields(booking?: Booking) {
  return booking ? { bookingId: booking.id, version: booking.version } : {}
}
export function errorText(e: unknown) {
  return e instanceof Error ? e.message : 'No pudimos verificar los datos. Volvé a intentar.'
}

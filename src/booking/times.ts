import type { Booking, Slot, State } from '../../shared/contract'
import { clock, minutes, weekday } from './finder.ts'

// Rank candidate times from the last inventory snapshot. A server availability
// check and then a fresh quote still precede every confirmation.
export function candidates(state: State, slot: Slot, changing?: Booking) {
  const { date, siteId, duration, people, screen, video } = slot
  const day = weekday(date)
  const fullDay = state.profile.access24 && state.sites.find((s) => s.id === siteId)?.access24
  const saturday = day === 6 && siteId === 'dorrego'
  if (!fullDay && (day === 0 || (day === 6 && !saturday))) return []
  const open = fullDay ? 0 : saturday ? 540 : 480
  const close = fullDay ? 1440 : saturday ? 1080 : siteId === 'retiro' ? 1140 : 1200
  const earliest = date === state.today ? Math.floor(minutes(state.time) / 15) * 15 + 15 : 0
  const rooms = state.rooms.filter(
    (room) =>
      room.siteId === siteId &&
      room.capacity >= people &&
      (!screen || room.screen) &&
      (!video || room.video),
  )
  const occupied = state.busy.filter(
    (b) =>
      !(changing && changing.roomId === b.roomId && changing.date === b.date && changing.start === b.start),
  )
  const unavailable = [...occupied, ...state.blocks].filter((b) => b.date === date)
  const starts: string[] = []
  for (let m = Math.max(open, earliest); m + duration <= close; m += 15) {
    if (
      rooms.some(
        (room) =>
          !unavailable.some(
            (b) =>
              b.roomId === room.id && minutes(b.start) < m + duration && minutes(b.start) + b.duration > m,
          ),
      )
    )
      starts.push(clock(m))
  }
  return starts
}

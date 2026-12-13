import type { Slot } from '../../shared/contract'

// Calendar arithmetic on civil dates. "Today" always comes from the demo server.
export function addDays(day: string, days: number) {
  const d = new Date(day + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
export const weekday = (day: string) => new Date(day + 'T12:00:00Z').getUTCDay()
export const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
const pad = (n: number) => String(n).padStart(2, '0')
export const clock = (m: number) => pad(Math.floor(m / 60)) + ':' + pad(m % 60)
const weekdays = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado']
const numbers = [
  'cero',
  'uno',
  'dos',
  'tres',
  'cuatro',
  'cinco',
  'seis',
  'siete',
  'ocho',
  'nueve',
  'diez',
  'once',
  'doce',
]

export type Filters = Slot & { asap: boolean }
export type Search =
  { changes: Partial<Filters>; error?: undefined } | { error: string; changes?: undefined }

// A search only fills in fields. Never create a quote or take an action here.
export function parseFinder(input: string, today: string): Search {
  const changes: Partial<Filters> = {}
  const text = input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(un|una)\b/g, '1')
    .replace(new RegExp('\\b(' + numbers.join('|') + ')\\b', 'g'), (word) => String(numbers.indexOf(word)))
    .replace(/\s+/g, ' ')
    .trim()
  const sites = (['humboldt', 'dorrego', 'retiro'] as const).filter((id) => text.includes(id))
  if (sites.length > 1) return { error: 'Elegí una sola sede por búsqueda.' }
  if (sites[0]) changes.siteId = sites[0]
  const date = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/)
  const dow = weekdays.findIndex((day) => new RegExp('\\b' + day + '\\b').test(text))
  if (date) {
    const day = (date[3] || today.slice(0, 4)) + '-' + pad(+date[2]) + '-' + pad(+date[1])
    if (!Number.isFinite(Date.parse(day)) || addDays(day, 0) !== day || day < today)
      return { error: 'Revisá la fecha. Usá día/mes y elegí desde hoy.' }
    changes.date = day
  } else if (dow >= 0) {
    changes.date = addDays(today, (dow - weekday(today) + 7) % 7 || (/proximo/.test(text) ? 7 : 0))
  } else if (/pasado manana/.test(text)) changes.date = addDays(today, 2)
  else if (/\bhoy\b/.test(text)) changes.date = today
  else if (/\bmanana\b/.test(text) && !/de la manana|por la manana/.test(text))
    changes.date = addDays(today, 1)
  const group =
    text.match(/\b(\d+)\s*(?:personas?|pax|socios?|asistentes?)\b/) ||
    text.match(/\b(?:somos|para|entran) (\d+)\b(?![:/.]|\s*(?:hs?|horas?|min(?:utos?)?|de la)\b)/)
  if (group) {
    if (+group[1] < 1 || +group[1] > 99) return { error: 'Indicá de 1 a 99 personas.' }
    changes.people = +group[1]
  }
  if (/pantalla|monitor|televisor/.test(text))
    changes.screen = !/sin (?:pantalla|monitor|televisor)/.test(text)
  if (/video|camara|zoom/.test(text)) changes.video = !/sin (?:video|camara|zoom)/.test(text)
  const range = text.match(
    /\b(?:de|desde)(?: las)? (\d{1,2})(?::(\d{2}))? (?:a|hasta)(?: las)? (\d{1,2})(?::(\d{2}))?\b/,
  )
  const start =
    range ||
    text.match(/\b(?:a las?|tipo|desde las?|a partir de las?) (\d{1,2})(?:[:.](\d{2})| y (media))?\b/) ||
    text.match(/\b(\d{1,2})[:.](\d{2})\b/) ||
    text.replace(/(?:por|durante) \d+\s*hs?\b/g, '').match(/\b(\d{1,2})\s*(?:hs?|pm|am)\b(?! y media)/)
  if (/lo antes posible|cuanto antes|ahora|primer horario/.test(text)) changes.asap = true
  else if (start) {
    let hour = +start[1]
    const minute = start[3] === 'media' ? 30 : Number(start[2] || 0)
    if (hour < 12 && /\bpm\b|\dpm\b|de la tarde|de la noche/.test(text)) hour += 12
    if (hour === 12 && /(?:\b|\d)am\b/.test(text)) hour = 0
    if (hour > 23 || ![0, 15, 30, 45].includes(minute))
      return { error: 'Elegí un horario cada 15 minutos, por ejemplo 15:30.' }
    changes.start = clock(hour * 60 + minute)
    changes.asap = false
    if (range) {
      if (+range[3] > 23 || ![0, 15, 30, 45].includes(Number(range[4] || 0)))
        return { error: 'Revisá la hora de fin.' }
      changes.duration = +range[3] * 60 + Number(range[4] || 0) - minutes(changes.start)
    }
  }
  const duration = text
    .replace(start?.[0] ?? '', '')
    .match(/\b(\d+)\s*(min(?:uto)?s?|horas?|hs?)\b( y media)?/)
  if (duration)
    changes.duration = +duration[1] * (duration[2].startsWith('min') ? 1 : 60) + (duration[3] ? 30 : 0)
  else if (/media hora/.test(text)) changes.duration = 30
  if (
    changes.duration !== undefined &&
    (changes.duration < 30 || changes.duration % 30 || changes.duration > 480)
  )
    return { error: 'Elegí una duración de 30 a 480 minutos, en bloques de media hora.' }
  if (!Object.keys(changes).length) return { error: 'Probá con “Mañana a las 15 para cuatro en Humboldt”.' }
  return { changes }
}

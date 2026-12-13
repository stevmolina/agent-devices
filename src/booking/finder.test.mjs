import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseFinder, addDays } from './finder.ts'

const parse = (input) => parseFinder(input, '2026-12-15')
test('finds the complete example without making a reservation', () => {
  assert.deepEqual(parse('Una sala en Humboldt hoy a las 15 para cuatro, 60 min con pantalla').changes, {
    siteId: 'humboldt',
    date: '2026-12-15',
    people: 4,
    start: '15:00',
    asap: false,
    duration: 60,
    screen: true,
  })
})
test('uses BA civil dates and accents', () => {
  assert.deepEqual(parse('Miércoles en Puerto Retiro de 15:30 a 17 con videollamada').changes, {
    siteId: 'retiro',
    date: '2026-12-16',
    start: '15:30',
    asap: false,
    duration: 90,
    video: true,
  })
  assert.equal(parse('pasado mañana').changes.date, '2026-12-17')
  assert.equal(parse('mañana').changes.date, '2026-12-16')
  assert.equal(parse('próximo martes').changes.date, '2026-12-22')
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
  assert.equal(parse('el 18/12').changes.date, '2026-12-18')
})
test('does not overwrite omitted filters', () => {
  assert.deepEqual(parse('Lo antes posible en Dorrego sin pantalla').changes, {
    siteId: 'dorrego',
    asap: true,
    screen: false,
  })
  assert.deepEqual(parse('para 6').changes, { people: 6 })
  assert.deepEqual(parse('para 4 a las tres y media de la tarde por una hora y media').changes, {
    people: 4,
    start: '15:30',
    asap: false,
    duration: 90,
  })
  assert.deepEqual(parse('15 hs por media hora, somos 3').changes, {
    people: 3,
    start: '15:00',
    asap: false,
    duration: 30,
  })
})
test('returns feedback instead of silently rounding or selecting another venue', () => {
  for (const input of [
    'Dorrego o Humboldt',
    'sala',
    'a las 32',
    '12:13',
    'para 0',
    '31/02',
    'de 16 a 15',
    'por 45 minutos',
  ])
    assert.ok(parse(input).error, input)
})
test('matches the service grid and duration limit', () => {
  assert.deepEqual(parse('a las 12:15 por 8 h').changes, { start: '12:15', asap: false, duration: 480 })
  assert.deepEqual(parse('por 2 hs').changes, { duration: 120 })
  assert.ok(parse('por 9 horas').error)
})
test('separates group size from dates, times and places', () => {
  assert.equal(parse('para 5 hoy en Humboldt').changes.people, 5)
  assert.equal(parse('somos 2 Humboldt 15:30').changes.people, 2)
  assert.deepEqual(parse('para 18/12 a las 10').changes, {
    date: '2026-12-18',
    start: '10:00',
    asap: false,
  })
  assert.equal(parse('a las 12 con cámara y Zoom').changes.start, '12:00')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { candidates } from './times.ts'

const slot = {
  date: '2026-12-15',
  siteId: 'humboldt',
  people: 4,
  start: '15:00',
  duration: 60,
  screen: true,
}
const room = { id: 'patio', siteId: 'humboldt', capacity: 4, screen: true, video: null }
const state = {
  today: slot.date,
  time: '10:10',
  profile: { access24: false },
  sites: [{ id: 'humboldt', access24: true }],
  rooms: [room],
  busy: [],
  blocks: [],
}
const booked = { ...slot, roomId: room.id }
test('earliest start is strictly in the future on the service grid', () => {
  assert.equal(candidates(state, slot)[0], '10:15')
  assert.equal(candidates({ ...state, time: '10:15' }, slot)[0], '10:30')
  assert.equal(candidates(state, slot).at(-1), '19:00')
  assert.equal(candidates({ ...state, profile: { access24: true } }, slot).at(-1), '23:00')
})
test('touching boundaries are available, overlapping times are not', () => {
  const starts = candidates({ ...state, busy: [booked] }, slot)
  assert.ok(starts.includes('14:00') && starts.includes('16:00'))
  assert.ok(!starts.includes('14:15') && !starts.includes('15:30'))
})
test('a change excludes the original, retaining maintenance blocks', () => {
  const moving = { ...state, busy: [booked] }
  assert.ok(candidates(moving, slot, booked).includes('15:00'))
  assert.ok(!candidates({ ...moving, blocks: [booked] }, slot, booked).includes('15:00'))
})
test('race alternatives retain equipment and capacity filters', () => {
  const after = {
    ...state,
    busy: [booked],
    rooms: [room, { ...room, id: 'taller', capacity: 6, video: true }],
  }
  assert.ok(candidates(after, slot).includes('15:00'))
  assert.deepEqual(candidates(after, { ...slot, people: 7 }), [])
  assert.deepEqual(candidates(state, { ...slot, video: true }), [])
})

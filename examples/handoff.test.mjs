import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo, mailbox, runWorker } from './handoff.mjs'

test('new worker recovers the edit while revoked access fails before the provider', () => {
  const { checkpoint, resumed, before, after } = demo('Córdoba')
  assert.deepEqual(resumed, { task: checkpoint.task, label: 'Córdoba' })
  assert.deepEqual(before, { status: 'OK', calls: 1, message: 'fixture-A' })
  assert.deepEqual(after, { status: 'DENIED', calls: 1 })
  assert.deepEqual(Object.keys(checkpoint).sort(), ['digest', 'next', 'revision', 'task'])
})

test('control run reads a fresh message when access remains active', () => {
  assert.deepEqual(demo('Sol', true).after, { status: 'OK', calls: 2, message: 'fixture-B' })
})

test('another task and a send request both fail without an upstream call', () => {
  const box = mailbox('first')
  assert.deepEqual(box.read('second', 'read', 'A'), { status: 'DENIED', calls: 0 })
  assert.deepEqual(box.read('first', 'send', 'A'), { status: 'DENIED', calls: 0 })
})

test('changed bytes, wrong task and stale revision fail before inspection', () => {
  const saved = runWorker('edit', { task: 'one', word: 'Luna' })
  for (const patch of [
    { artifact: '{}' }, { task: 'two' },
    { checkpoint: { ...saved.checkpoint, revision: 0 } }
  ]) {
    assert.throws(() => runWorker('inspect', { task: 'one', ...saved, ...patch }), /INVALID_CHECKPOINT/)
  }
})

test('only a short synthetic marker is accepted', () => {
  assert.throws(() => demo('two words'))
  assert.throws(() => demo('a'.repeat(49)))
})

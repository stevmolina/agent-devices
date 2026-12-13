// Local contract experiment. The parent represents a trusted coordinator.
// Workers are ordinary processes on this computer, not isolated cloud machines.
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

const digest = value => createHash('sha256').update(value).digest('hex')

function worker(step) {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  if (step === 'edit') {
    // Only the first worker receives the original request.
    const artifact = JSON.stringify({ label: input.word })
    return {
      artifact,
      checkpoint: { task: input.task, revision: 1, digest: digest(artifact), next: 'inspect' }
    }
  }
  if (step === 'inspect') {
    const { artifact, checkpoint } = input
    if (checkpoint.task !== input.task || checkpoint.revision !== 1 ||
        checkpoint.next !== step || digest(artifact) !== checkpoint.digest) {
      throw new Error('INVALID_CHECKPOINT')
    }
    return { task: checkpoint.task, label: JSON.parse(artifact).label }
  }
  throw new Error('INVALID_STEP')
}

function runWorker(step, input) {
  const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--worker', step], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 5000, env: {}
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr || 'Worker failed')
  return JSON.parse(result.stdout)
}

// The simulated mailbox and grant stay in the parent. No message body crosses
// into the checkpoint. A refusal must not increment the upstream call count.
function mailbox(task) {
  let enabled = true
  let calls = 0
  return {
    revoke() { enabled = false },
    read(requestTask, action, message) {
      if (!enabled || requestTask !== task || action !== 'read') {
        return { status: 'DENIED', calls }
      }
      calls++
      return { status: 'OK', calls, message }
    }
  }
}

export function demo(word, keepAccess = false) {
  if (typeof word !== 'string' || !/^[\p{L}\p{N}_-]{1,48}$/u.test(word)) {
    throw new Error('Use one word of up to 48 letters, digits, underscores or hyphens')
  }
  const task = randomUUID()
  const inbox = mailbox(task)
  const before = inbox.read(task, 'read', 'fixture-A')
  const saved = runWorker('edit', { task, word })
  // spawnSync returns only once the first worker has exited.
  if (!keepAccess) inbox.revoke()
  const resumed = runWorker('inspect', { task, ...saved })
  const after = inbox.read(resumed.task, 'read', 'fixture-B')
  return { mode: 'offline', checkpoint: saved.checkpoint, resumed, before, after }
}

export { runWorker, mailbox }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , command, arg] = process.argv
  if (command === '--worker') {
    console.log(JSON.stringify(worker(arg)))
  } else {
    if (arg && arg !== '--keep-access') throw new Error('Unknown option')
    console.log(JSON.stringify(demo(command ?? 'Huerta', arg === '--keep-access'), null, 2))
  }
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, open, rm } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { once } from 'node:events'
import { fileQueue } from '../file-manager.mjs'
import { fileStore, localFiles } from '../file-store.mjs'
import { transferScope, openJournal, partPaths } from '../file-resume.mjs'
import { zipWorker } from '../file-zip.mjs'
import { sftpFiles } from '../sftp-files.mjs'

const stride = 512 * 1024
const base = path.resolve(process.env.VM_TEST_DIR || tmpdir())
const target = {
  name: 'lab',
  user: 'test',
  rustdeskId: '123456789',
  port: 22011,
  identityFile: path.join(base, 'key'),
  exchangeDir: base,
}
async function until(queue, check) {
  for (let i = 0; i < 1200; i++) {
    const job = (await queue.request({ op: 'status' })).jobs[0]
    if (check(job)) return job
    if (job?.done) assert.fail(job.error || job.state)
    await sleep(15)
  }
  assert.fail('queue timeout')
}
const done = (queue) => until(queue, (j) => j?.done)
const waiting = (queue) => until(queue, (j) => j?.state === 'waiting')
const act = (queue, command) => queue.request({ op: 'control', command, job: 'all' })

async function scenario(t, { archive = null, dir = false, side = 0, move = false, remote = false } = {}) {
  const home = await mkdtemp(path.join(base, 'resume-'))
  const dirs = ['本地', 'remote'].map((d) => path.join(home, d))
  for (const d of dirs) await mkdir(d)
  const name = dir ? '数据集' : 'example.bin'
  const root = path.join(dirs[side], name)
  const source = dir ? path.join(root, '大文件.jpg') : root
  const payload = randomBytes(4 * stride + 101)
  if (dir) {
    await mkdir(root)
    await writeFile(path.join(root, 'first.txt'), 'text')
    await mkdir(path.join(root, 'empty'))
  }
  await writeFile(source, payload)
  const fileName = archive === 'zip' ? name + '.zip' : name
  const dest = path.join(dirs[1 - side], fileName)
  const identity = { target, machine: { hostname: 'lab' }, runner: { tokenStamp: 'S-1-5-21 0 8192 0' } }
  const workspace = { id: 'project', path: dirs[0] }
  const scope = transferScope(workspace, identity, dirs)
  const journalFile = path.join(home, 'file-transfers', scope + '.json')
  const events = { packed: 0, writes: [], resumes: 0 }
  let current
  async function connect({ failure = '', retryDelays = [] } = {}) {
    current?.abort()
    const stop = (current = new AbortController())
    let server
    const io = remote
      ? sftpFiles(target, stop.signal, {
          launch: (_cmd, _args, options) => (server = spawn(process.env.VM_TEST_SFTP, ['-e'], options)),
          encodePath: (p) => p.replace(/^([a-z]):/i, (_, drive) => '/' + drive.toLowerCase()).replaceAll('\\', '/'),
        })
      : localFiles
    const stores = dirs.map((d, i) => {
      const underlying = i ? io : localFiles
      const store = fileStore(
        {
          ...underlying,
          async open(p, mode) {
            const handle = await underlying.open(p, mode)
            if (i !== side && mode) {
              if (mode === 'resume') events.resumes++
              const original = handle.write
              handle.write = async (offset, bytes) => {
                if (failure === 'kill' && offset >= stride) {
                  failure = ''
                  server.kill()
                }
                if (failure && offset >= stride) {
                  if (failure === 'disconnect') stop.abort()
                  if (failure === 'once' && offset === stride) failure = ''
                  throw Object.assign(new Error('network interrupted'), { code: 'ECONNRESET' })
                }
                await original(offset, bytes)
                events.writes.push(offset)
              }
            }
            return handle
          },
        },
        d,
      )
      store.archiveDir = d
      store.archive = async (task, update, j) => {
        if (task.op === 'pack') events.packed++
        return zipWorker(task, async (...args) => {
          stop.signal.throwIfAborted()
          if (j.cancel) throw new Error('STOP')
          update(...args)
        })
      }
      return store
    })
    const journal = await openJournal(home, scope, stores, stop.signal)
    const queue = fileQueue(stores, stop.signal, () => {}, { journal, retryDelays })
    const start = async () => {
      const item = (await stores[side].list(dirs[side])).entries.find((f) => f.name === name)
      return queue.request({
        op: 'transfer',
        side,
        to: 1 - side,
        items: [{ ...item, as: fileName }],
        move,
        archive,
        path: dirs[side],
        destination: dirs[1 - side],
      })
    }
    return { queue, start, journal, stores, stop }
  }
  t.after(async () => {
    current?.abort()
    const end = new AbortController()
    const state = await openJournal(
      home,
      scope,
      dirs.map((d) => fileStore(localFiles, d)),
      end.signal,
    )
    await state.close()
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  return { home, scope, dirs, identity, workspace, source, root, payload, dest, journalFile, events, connect }
}

for (const [label, opts] of [
  ['plain upload', {}],
  ['download and recycle after verification', { side: 1, move: true }],
  ['ordinary directory with a partial child', { dir: true }],
  ['ZIP upload and unpack', { dir: true, archive: 'unpack' }],
  ['ZIP download and unpack', { side: 1, archive: 'unpack' }],
  ['keep ZIP at destination', { archive: 'zip', side: 1 }],
  ['OpenSSH upload with offset writes', { remote: true }],
  ['OpenSSH ZIP download with offset reads', { remote: true, archive: 'unpack', side: 1, dir: true }],
]) {
  test(
    'resumes after connection replacement: ' + label,
    { skip: opts.remote && (!process.env.VM_TEST_SFTP || process.platform !== 'win32') },
    async (t) => {
      const c = await scenario(t, opts)
      const before = await c.connect({ failure: 'disconnect' })
      await before.start()
      if (!before.stop.signal.aborted) await once(before.stop.signal, 'abort', { signal: AbortSignal.timeout(6000) })
      await assert.rejects(before.queue.request({ op: 'status' }), { name: 'AbortError' })
      assert.deepEqual(await readFile(c.source), c.payload)
      const after = await c.connect()
      const state = await waiting(after.queue)
      assert.equal(state.paused, true)
      assert.ok(state.bytes >= stride)
      assert.doesNotMatch(await readFile(c.journalFile, 'utf8'), /tokenStamp|identityFile|rustdeskId|password|S-1-5-21/)
      await assert.rejects(after.start(), /相同目标/)
      c.events.writes = []
      await act(after.queue, 'resume')
      const final = await until(after.queue, (j) => j.done || j.state === 'waiting')
      assert.equal(final.state, 'done', final.notice || final.error)
      assert.ok(final.reused >= stride)
      assert.equal(c.events.resumes, 1)
      assert.ok(!c.events.writes.includes(0) || (opts.dir && !opts.archive))
      assert.ok(c.events.writes.includes(stride))
      if (opts.archive) {
        assert.equal(c.events.packed, 1)
        assert.equal(final.reusedZip, true)
      }
      if (opts.archive === 'zip') assert.equal((await readFile(c.dest)).readUInt32LE(), 0x04034b50)
      else assert.deepEqual(await readFile(opts.dir ? path.join(c.dest, '大文件.jpg') : c.dest), c.payload)
      if (opts.move) await assert.rejects(readFile(c.source), { code: 'ENOENT' })
      for (const d of c.dirs) assert.ok(!(await readdir(d)).some((n) => n.endsWith('.part')))
      const reopened = await c.connect()
      assert.deepEqual((await reopened.queue.request({ op: 'status' })).jobs, [])
    },
  )
}

test('transient SFTP failure retries only the tail, including a partially acknowledged window', async (t) => {
  const c = await scenario(t)
  const { queue, start } = await c.connect({ failure: 'once', retryDelays: [5, 10] })
  await start()
  const final = await until(queue, (j) => j.done || j.state === 'waiting')
  assert.equal(final.state, 'done', final.error || final.notice)
  assert.equal(final.reused, stride)
  assert.equal(c.events.writes.filter((n) => n === 0).length, 1)
  assert.deepEqual(await readFile(c.dest), c.payload)
})

test('two interrupted resumes retain confirmed offsets until manual cleanup', async (t) => {
  const c = await scenario(t, { archive: 'unpack', dir: true })
  const one = await c.connect({ failure: 'always' })
  await one.start()
  await waiting(one.queue)
  const two = await c.connect({ failure: 'always' })
  await act(two.queue, 'resume')
  await waiting(two.queue)
  const three = await c.connect()
  assert.equal((await waiting(three.queue)).bytes, stride)
  await act(three.queue, 'cancel')
  assert.equal((await done(three.queue)).state, 'cancelled')
  assert.equal(c.events.packed, 1)
  assert.deepEqual(await readFile(c.source), c.payload)
  for (const d of c.dirs) assert.ok(!(await readdir(d)).some((n) => n.endsWith('.part')))
})

for (const what of ['prefix', 'archive', 'nested source', 'source', 'destination']) {
  test('resume refuses changed ' + what + ' and preserves the originals', async (t) => {
    const zip = what === 'archive' || what === 'nested source'
    const c = await scenario(t, { archive: zip ? 'unpack' : null, dir: zip })
    const one = await c.connect({ failure: 'disconnect' })
    await one.start()
    if (!one.stop.signal.aborted) await once(one.stop.signal, 'abort', { signal: AbortSignal.timeout(6000) })
    const { queue, stores, journal } = await c.connect()
    const parts = partPaths(journal.jobs[0], stores)
    if (what === 'destination') await writeFile(c.dest, 'unrelated')
    else if (what.includes('source')) await writeFile(c.source, 'changed')
    else {
      const h = await open(what === 'archive' ? parts.packed : parts.receive, 'r+')
      const buf = Buffer.alloc(1)
      await h.read(buf, 0, 1, 0)
      buf[0] ^= 1
      await h.write(buf, 0, 1, 0)
      await h.close()
    }
    await act(queue, 'resume')
    const blocked = await waiting(queue)
    assert.match(blocked.notice, /变化|校验|同名/)
    if (what === 'destination') assert.equal(await readFile(c.dest, 'utf8'), 'unrelated')
    else await assert.rejects(readFile(c.dest), { code: 'ENOENT' })
    await act(queue, 'cancel')
    assert.equal((await done(queue)).state, 'cancelled')
    assert.deepEqual(await readFile(c.source), what.includes('source') ? Buffer.from('changed') : c.payload)
  })
}

test('transfer records are isolated by authenticated endpoint, account and workspace', async (t) => {
  const c = await scenario(t)
  const { queue, start } = await c.connect({ failure: 'always' })
  await start()
  await waiting(queue)
  for (const key of [
    transferScope({ ...c.workspace, id: 'other' }, c.identity, c.dirs),
    transferScope(c.workspace, { ...c.identity, target: { ...target, user: 'other' } }, c.dirs),
    transferScope(c.workspace, { ...c.identity, target: { ...target, rustdeskId: '999888777' } }, c.dirs),
    transferScope(c.workspace, { ...c.identity, runner: { tokenStamp: 'S-1-5-999 0 8192 0' } }, c.dirs),
  ]) {
    const journal = await openJournal(c.home, key, [], new AbortController().signal)
    assert.deepEqual(journal.jobs, [])
    await journal.close()
  }
})

test(
  'real SFTP process exit opens a new subsystem and continues at a verified offset',
  { skip: !process.env.VM_TEST_SFTP || process.platform !== 'win32' },
  async (t) => {
    const c = await scenario(t, { remote: true })
    const { queue, start } = await c.connect({ failure: 'kill', retryDelays: [80, 150] })
    await start()
    const final = await until(queue, (j) => j.done || j.state === 'waiting')
    assert.equal(final.state, 'done', final.error || final.notice)
    assert.equal(final.retry, 1)
    assert.equal(final.reused, stride)
    assert.deepEqual(await readFile(c.dest), c.payload)
  },
)

test('an interruption during extraction reuses the full ZIP without transmitting another byte', async (t) => {
  const c = await scenario(t, { archive: 'unpack', dir: true })
  const first = await c.connect()
  first.stores[1].archive = async (task) => {
    assert.equal(task.op, 'unpack')
    throw Object.assign(new Error('simulated interruption'), { interrupted: true })
  }
  await first.start()
  const pending = await waiting(first.queue)
  assert.equal(pending.bytes, pending.total)
  const second = await c.connect()
  c.events.writes = []
  await act(second.queue, 'resume')
  const final = await until(second.queue, (j) => j.done || j.state === 'waiting')
  assert.equal(final.state, 'done', final.error || final.notice)
  assert.equal(final.reused, final.total)
  assert.deepEqual(c.events.writes, [])
  assert.equal(c.events.packed, 1)
  assert.deepEqual(await readFile(path.join(c.dest, '大文件.jpg')), c.payload)
})

test('a restored but unstarted queued item waits for the operator and can be discarded', async (t) => {
  const c = await scenario(t)
  const first = await c.connect({ failure: 'always' })
  await first.start()
  await waiting(first.queue)
  const item = (await first.stores[0].list(c.dirs[0])).entries[0]
  await first.queue.request({
    op: 'transfer',
    side: 0,
    to: 1,
    path: c.dirs[0],
    destination: c.dirs[1],
    items: [{ ...item, as: 'another' }],
  })
  const reopened = await c.connect()
  const q = reopened.queue
  const { jobs } = await q.request({ op: 'status' })
  assert.equal(jobs.length, 2)
  assert.ok(jobs.every((j) => j.paused && j.state === 'waiting'))
  await act(q, 'cancel')
  await until(q, (j) => j.done)
  for (let i = 0; i < 200 && !(await q.request({ op: 'status' })).jobs[1].done; i++) await sleep(10)
  assert.ok((await q.request({ op: 'status' })).jobs.every((j) => j.state === 'cancelled'))
  assert.deepEqual(await readdir(c.dirs[1]), [])
})

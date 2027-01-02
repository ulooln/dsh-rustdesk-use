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

async function scenario(t, { archive = null, dir = false, side = 0, move = false, remote = false, blocks = 4 } = {}) {
  const home = await mkdtemp(path.join(base, 'resume-'))
  const dirs = ['本地', 'remote'].map((d) => path.join(home, d))
  for (const d of dirs) await mkdir(d)
  const name = dir ? '数据集' : 'example.bin'
  const root = path.join(dirs[side], name)
  const source = dir ? path.join(root, '大文件.jpg') : root
  const payload = randomBytes(blocks * stride + 101)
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
  async function connect({ failure = '', retryDelays = [], failAt = stride } = {}) {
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
                if (failure === 'kill' && offset >= failAt) {
                  failure = ''
                  server.kill()
                }
                if (failure && offset >= failAt) {
                  if (failure === 'disconnect') stop.abort()
                  if (failure === 'once' && offset === failAt) failure = ''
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

async function flip(file, ...positions) {
  const h = await open(file, 'r+')
  try {
    const byte = Buffer.alloc(1)
    for (const pos of positions) {
      assert.equal((await h.read(byte, 0, 1, pos)).bytesRead, 1)
      byte[0] ^= 1
      await h.write(byte, 0, 1, pos)
    }
  } finally {
    await h.close()
  }
}

async function broken(t, opts, at = 5 * stride) {
  const c = await scenario(t, { blocks: 6, ...opts })
  const one = await c.connect({ failure: 'always', failAt: at })
  await one.start()
  assert.equal((await waiting(one.queue)).bytes, at)
  const job = one.journal.jobs[0] ?? JSON.parse(await readFile(c.journalFile, 'utf8')).jobs[0]
  const parts = partPaths(job, one.stores)
  c.events.writes = []
  return { c, parts }
}

for (const [label, opts] of [
  ['regular upload', {}],
  ['move after verification', { side: 1, move: true }],
  ['ZIP and extract', { archive: 'unpack', dir: true }],
  ['ZIP download from OpenSSH', { archive: 'zip', dir: true, side: 1, remote: true }],
  ['ordinary OpenSSH upload', { remote: true }],
])
  test(
    'sparse repair skips every verified island: ' + label,
    { skip: !!opts.remote && (!process.env.VM_TEST_SFTP || process.platform !== 'win32') },
    async (t) => {
      const { c, parts } = await broken(t, opts)
      const original = opts.archive === 'zip' ? await readFile(parts.packed) : c.payload
      await flip(parts.receive, stride + 41, 3 * stride + 17)
      const { queue } = await c.connect()
      await act(queue, 'resume')
      const final = await until(queue, (j) => j.done || j.state === 'waiting')
      assert.equal(final.state, 'done', final.notice || final.error)
      assert.equal(final.repaired, 2 * stride)
      assert.equal(final.reused, 3 * stride)
      assert.equal(final.bytes, final.total)
      assert.ok(final.resumeLog.some((x) => x.includes('回退到字节 ' + stride)))
      assert.ok(final.resumeLog.some((x) => x.includes('偏移 524288–1048575、1572864–2097151')))
      assert.ok(final.resumeLog.some((x) => x.includes('SHA-256 校验通过')))
      assert.ok(!JSON.stringify(final.resumeLog).includes(c.home))
      const expected = []
      for (let at = 0; at < final.total; at += 32768)
        if ([1, 3].includes(Math.floor(at / stride)) || at >= 5 * stride) expected.push(at)
      assert.deepEqual(
        c.events.writes.sort((a, b) => a - b),
        expected,
      )
      assert.deepEqual(await readFile(opts.archive === 'unpack' ? path.join(c.dest, '大文件.jpg') : c.dest), original)
      if (opts.archive) assert.equal(c.events.packed, 1)
    },
  )

test('a full-length tracked directory child can recover after an interrupted final proof', async (t) => {
  const c = await scenario(t, { dir: true })
  await rm(path.join(c.root, 'first.txt'))
  const one = await c.connect({ failure: 'always', failAt: 3 * stride })
  await one.start()
  await waiting(one.queue)
  const two = await c.connect()
  const parts = partPaths(two.journal.jobs[0], two.stores)
  const child = path.join(parts.receive, '大文件.jpg')
  const provider = two.stores[1].archive
  two.stores[1].archive = async (task, ...args) => {
    if (task.source === parts.receive && task.op === 'proof') await flip(child, stride + 23)
    return provider(task, ...args)
  }
  await act(two.queue, 'resume')
  assert.match((await waiting(two.queue)).notice, /最终回读 SHA-256/)
  c.events.writes = []
  const three = await c.connect()
  await act(three.queue, 'resume')
  const result = await until(three.queue, (j) => j.done || j.state === 'waiting')
  assert.equal(result.state, 'done', result.notice)
  assert.equal(result.repaired, stride)
  assert.equal(c.events.writes.length, stride / 32768)
  assert.ok(c.events.writes.every((at) => at >= stride && at < 2 * stride))
  assert.deepEqual(await readFile(path.join(c.dest, '大文件.jpg')), c.payload)
})

test('a shorter .part resumes at the exact matching byte, including an unaligned tail', async (t) => {
  const { c, parts } = await broken(t, { archive: 'zip', side: 1 })
  const length = 2 * stride + 743
  const h = await open(parts.receive, 'r+')
  await h.truncate(length)
  await h.close()
  const source = await readFile(parts.packed)
  const { queue } = await c.connect()
  await act(queue, 'resume')
  const result = await done(queue)
  assert.equal(result.reused, length)
  assert.equal(Math.min(...c.events.writes), length)
  assert.deepEqual(await readFile(c.dest), source)
})

test('another disconnect mid-repair only retries the unrepaired interval and remaining tail', async (t) => {
  const { c, parts } = await broken(t, { archive: 'unpack', side: 1 })
  await flip(parts.receive, stride + 1, 3 * stride + 7)
  const two = await c.connect({ failure: 'always', failAt: 3 * stride })
  await act(two.queue, 'resume')
  const stopped = await waiting(two.queue)
  assert.ok(stopped.resumeLog.some((s) => s.includes('回退到字节')))
  const three = await c.connect()
  const restored = await waiting(three.queue)
  assert.deepEqual(restored.resumeLog, stopped.resumeLog)
  c.events.writes = []
  await act(three.queue, 'resume')
  const result = await done(three.queue)
  assert.equal(result.reused, 4 * stride)
  assert.ok(c.events.writes.every((n) => n >= 3 * stride && (n < 4 * stride || n >= 5 * stride)))
  assert.deepEqual(await readFile(c.dest), c.payload)
})

test('wrong saved source proof, missing block receipts and excess data block writes and publication', async (t) => {
  const { c, parts } = await broken(t, { side: 1 })
  const { queue, journal, stores } = await c.connect()
  const cursor = journal.jobs[0].cursor
  const original = cursor.prefix
  cursor.prefix = '0'.repeat(64)
  await act(queue, 'resume')
  assert.match((await waiting(queue)).notice, /目标机.*源文件前.*已确认记录/)
  cursor.prefix = original
  const provider = stores[1].archive
  stores[1].archive = async (...args) => ({ ...(await provider(...args)), segments: [] })
  await act(queue, 'resume')
  assert.match((await waiting(queue)).notice, /目标机.*分块摘要不完整/)
  stores[1].archive = async (...args) => ({ ...(await provider(...args)), hash: null })
  await act(queue, 'resume')
  assert.match((await waiting(queue)).notice, /目标机.*完整 SHA-256 或长度回执缺失/)
  stores[1].archive = provider
  const h = await open(parts.receive, 'r+')
  await h.truncate(c.payload.length + 1)
  await h.close()
  await act(queue, 'resume')
  assert.match((await waiting(queue)).notice, /本机.*超过源文件/)
  assert.deepEqual(c.events.writes, [])
  await assert.rejects(readFile(c.dest), { code: 'ENOENT' })
  assert.deepEqual(await readFile(c.source), c.payload)
})

test('ZIP changed after repair is not published and can be repaired again after reconnect', async (t) => {
  const { c, parts } = await broken(t, { archive: 'unpack', side: 1 })
  await flip(parts.receive, stride)
  const { queue, stores } = await c.connect()
  const provider = stores[0].archive
  stores[0].archive = async (task, ...args) => {
    if (task.op === 'unpack') await flip(parts.receive, 3 * stride + 19)
    return provider(task, ...args)
  }
  await act(queue, 'resume')
  const result = await waiting(queue)
  assert.match(result.notice, /本机.*ZIP 长度或完整 SHA-256/)
  assert.ok(result.resumeLog.at(-1).includes(result.notice))
  await assert.rejects(readFile(c.dest), { code: 'ENOENT' })
  const again = await c.connect()
  c.events.writes = []
  await act(again.queue, 'resume')
  assert.equal((await done(again.queue)).repaired, stride)
  assert.ok(c.events.writes.every((at) => at >= 3 * stride && at < 4 * stride))
  assert.deepEqual(await readFile(c.dest), c.payload)
})

test('corruption introduced after repair fails final proof and never recycles a move source', async (t) => {
  const { c, parts } = await broken(t, { move: true })
  await flip(parts.receive, 2 * stride)
  const { queue, stores } = await c.connect()
  const provider = stores[1].archive
  stores[1].archive = async (task, ...args) => {
    if (task.op === 'proof' && task.compareBytes === undefined) await flip(parts.receive, 17)
    return provider(task, ...args)
  }
  await act(queue, 'resume')
  const result = await waiting(queue)
  assert.match(result.notice, /目标机.*最终回读 SHA-256/)
  assert.deepEqual(await readFile(c.source), c.payload)
  await assert.rejects(readFile(c.dest), { code: 'ENOENT' })
  assert.ok((await readFile(parts.receive)).length > 0)
})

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

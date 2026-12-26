import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'
import { createTransport, runtime } from '../deploy.mjs'
import { encode, sha256 } from '../wire.mjs'

const base = resolve(process.env.VM_TEST_DIR || tmpdir())
const home = () => mkdtemp(join(base, 'lab-progress-'))
const host = { name: 'win11', port: 22011, user: 'tester', rustdeskId: '123456789',
  identityFile: join(base, 'secret-key'), exchangeDir: base, serverMode: 'public' }
const signal = new AbortController().signal
const output = value => ({ stdout: Buffer.from(value), stderr: Buffer.alloc(0) })

test('read progress concurrently, shared within a workspace and cleared on attach', { timeout: 5000 }, async t => {
  const dir = await home()
  const uploading = Promise.withResolvers(), finish = Promise.withResolvers()
  const vm = createWorkspace(dir, { workspaceRegistry: registry(['a','side'], ['b']),
    manage: async (_, target, password, sig, { report }) => {
      report('listen')
      return { signal: sig, close() {}, error: () => '已断开' }
    },
    send: createTransport(dir, {
      getRuntime: async () => Buffer.concat([Buffer.from('ab'), Buffer.alloc(3 * 32768)]),
      run: async (_, cmd, input, sig, timeout, limit, emit) => {
        if (cmd.endsWith('-Command -')) {
          emit(Buffer.from('DSH_CHECKING\r\n'))
          return output('DSH_CHECKING\r\nDSH_PLAN x64 user 100 2 ' + sha256(Buffer.from('ab')))
        }
        if (emit) {
          // Partial lines, stale offsets and invalid markers cannot advance the bar.
          input({ write() {}, end() {} })
          emit(Buffer.from('DSH_READY\r\nDSH_BY'))
          emit(Buffer.from('TES 32770\r\nDSH_BYTES 3\nDSH_BYTES 123456\nDSH_BYTES 65538'))
          uploading.resolve(emit)
          await finish.promise
          return output('DSH_READY\r\nDSH_BYTES 32770\r\nDSH_BYTES 65538\r\nDSH_BYTES 98306\r\nDSH_INSTALLED\r\n')
        }
        return output(Buffer.concat([Buffer.from('DSH_TOKEN S-1-5-21-1001 0 8192 0\r\n'),
          encode({ state: 'ready', os: 'Windows', hostname: 'test' })]))
      }
    })
  })
  t.after(() => { finish.resolve(); vm.dispose() })
  const ui = (action, extra) => vm.ui({ action, sessionId: 'a', ...extra }, signal)
  await ui('save', { host })
  const connected = ui('auto', { name: host.name, password: 'secret-pass', project: 'demo' })
  const emit = await uploading.promise
  const { progress } = await ui('progress')
  const { elapsed, quiet, ...state } = progress
  assert.ok(elapsed >= quiet && quiet >= 0)
  assert.deepEqual(state, { stage: 'upload', file: 'node.exe', bytes: 32770, total: 98306, offset: 2, retry: false })
  assert.equal((await ui('progress', { sessionId: 'side' })).progress.bytes, 32770)
  assert.equal((await ui('list', { sessionId: 'side' })).connecting, host.name)
  await assert.rejects(ui('auto', { sessionId: 'side', name: host.name, project: 'demo' }), /正在连接/)
  assert.deepEqual(await ui('progress', { sessionId: 'b' }), { progress: null })
  assert.equal((await ui('list')).connecting, host.name)
  emit(Buffer.from('\r\n'))
  assert.equal((await ui('progress')).progress.bytes, 65538)
  emit(Buffer.from('DSH_BYTES 98306\n'))
  assert.equal((await ui('progress')).progress.stage, 'verify')
  finish.resolve()
  assert.equal((await connected).active.name, host.name)
  assert.equal((await ui('list', { sessionId: 'side' })).active.name, host.name)
  await ui('disconnect', { sessionId: 'side' })
  assert.equal((await ui('list')).active, null)
  assert.deepEqual(await ui('progress'), { progress: null })
  assert.equal((await ui('list')).connecting, undefined)
})

test('cancelling a manual connection clears progress and ignores late stream events', async t => {
  const reached = Promise.withResolvers(), finish = Promise.withResolvers()
  const vm = createWorkspace(await home(), { workspaceRegistry: registry(['a','side'], ['b']), send: async (_, meta, data, sig, runner, report) => {
    reached.resolve(report)
    await finish.promise
    sig.throwIfAborted()
  } })
  t.after(() => { finish.resolve(); vm.dispose() })
  const ui = (action, extra) => vm.ui({ action, sessionId: 'a', ...extra }, signal)
  await ui('save', { host })
  const pending = ui('connect', { name: host.name, project: 'demo' })
  const report = await reached.promise
  assert.equal((await ui('progress')).progress.stage, 'ssh')
  report('probe')
  assert.equal((await ui('progress')).progress.stage, 'probe')
  await ui('disconnect')
  report('launch')
  finish.resolve()
  await assert.rejects(pending, /aborted/i)
  assert.deepEqual(await ui('progress'), { progress: null })
})

test('download progress uses actual bytes and only reports a known usable content length', async () => {
  for (const length of [null, 3]) {
    const reports = []
    const download = async () => new Response('bad', { headers: length ? { 'content-length': String(length) } : {} })
    await assert.rejects(runtime(await home(), 'x64', signal, download, (stage, info) => {
      if (stage === 'download') reports.push(info)
    }), /下载校验失败/)
    assert.equal(reports[0].bytes, 0)
    assert.deepEqual(reports.at(-1), { file: 'node.exe', bytes: 3, total: length ?? undefined })
  }
})

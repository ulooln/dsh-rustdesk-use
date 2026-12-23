import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'
import { hostAlias, unknownKeyType } from '../hostkey.mjs'

const base = resolve(process.env.VM_TEST_DIR || tmpdir())
const host = { name: 'test_win11', user: 'tester', port: 22011, serverMode: 'public',
  rustdeskId: '123456789', identityFile: join(base, 'test-key'), exchangeDir: base }
const alias = hostAlias(host)
const unknown = 'No ED25519 host key is known for ' + alias + ' and you have requested strict checking.\r\nHost key verification failed.'
const fingerprint = 'SHA256:' + 'A'.repeat(43)
const password = 'test-only-secret'
const signal = new AbortController().signal

test('enrollment requires an unambiguous OpenSSH diagnostic for this exact alias', () => {
  assert.equal(unknownKeyType(unknown, host), 'ED25519')
  assert.equal(unknownKeyType(unknown.replace('ED25519', 'ECDSA'), host), 'ECDSA')
  for (const detail of ['Host key verification failed.', unknown.replace(alias, 'other'),
    'REVOKED\n' + unknown, 'Offending ED25519 key\n' + unknown, 'HOST IDENTIFICATION HAS CHANGED!\n' + unknown])
    assert.equal(unknownKeyType(detail, host), undefined)
})

async function fixture(t, { timeout, change = false, refuse = false } = {}) {
  const dir = await mkdtemp(join(base, 'trust-'))
  const stats = { opens: 0, starts: 0, stops: 0, writes: 0 }
  const remote = new AbortController()
  const candidate = { kind: 'ED25519', alias, key: 'test-key-not-for-the-browser', fingerprint }
  const vm = createWorkspace(dir, { workspaceRegistry: registry(['one','two']),
    trustTimeout: timeout,
    manage: async (_, target, pass) => {
      assert.equal(pass, password)
      stats.starts++
      return { signal: remote.signal, close: () => stats.stops++, error: () => 'tunnel ended' }
    },
    hostKeys: {
      inspect: async () => candidate,
      save: async (target, value) => {
        assert.equal(value, candidate)
        if (change) throw new Error('确认期间 SSH 主机指纹已变化')
        stats.writes++
      }
    },
    send: async (_, op) => {
      stats.opens++
      if (refuse) throw new Error('REMOTE HOST IDENTIFICATION HAS CHANGED!')
      if (!stats.writes) throw Object.assign(new Error(unknown), { unknownKey: 'ED25519' })
      assert.equal(op.project, 'demo')
      return { meta: { state: 'ready', os: 'Windows', hostname: 'lab' } }
    }
  })
  t.after(() => vm.dispose())
  const ui = (action, args, sessionId = 'one') => vm.ui({ action, sessionId, ...args }, signal)
  const start = (action = 'auto') => ui(action, { name: host.name, project: 'demo', password })
  await ui('save', { host })
  return { dir, ui, start, stats, remote, vm }
}

test('approval consumes one session-bound token, reuses the tunnel and trusts only the observed key', async t => {
  const { start, ui, stats, vm, dir } = await fixture(t)
  const value = await start()
  const { token } = value.trust
  assert.equal(value.trust.fingerprint, fingerprint)
  assert.ok(!JSON.stringify(value).includes('test-key-not-for-the-browser'))
  assert.ok(!JSON.stringify(value).includes(password))
  assert.ok(!(await readFile(join(dir, 'targets.json'), 'utf8')).includes(password))
  assert.equal(value.active, null)
  assert.equal((await ui('list')).trust, undefined)
  await assert.rejects(vm.tool('status', {}, { agent: { session: { id: 'one' } } }), /没有绑定/)
  const other = await ui('progress', {}, 'two')
  assert.equal(other.progress.stage, 'confirm')
  assert.ok(!JSON.stringify(other).includes(token))
  await assert.rejects(ui('trust', { token }, 'two'), /失效/)
  await assert.rejects(ui('trust', { token: 'guess' }), /失效/)
  await assert.rejects(start(), /正在连接/)
  assert.deepEqual(stats, { opens: 1, starts: 1, stops: 0, writes: 0 })
  const accepted = ui('trust', { token, key: 'ignored', name: 'other', project: 'other' })
  await assert.rejects(ui('trust', { token }), /失效/)
  assert.equal((await accepted).active.project, 'demo')
  assert.deepEqual(stats, { opens: 2, starts: 1, stops: 0, writes: 1 })
  await ui('disconnect')
  assert.equal((await start()).trust, undefined)
  assert.equal(stats.writes, 1)
})

test('manual tunnels use the same fingerprint confirmation', async t => {
  const { start, ui, stats } = await fixture(t)
  const { trust } = await start('connect')
  assert.equal((await ui('trust', { token: trust.token })).active.automatic, false)
  assert.equal(stats.starts, 0)
})

for (const reason of ['cancel', 'edit', 'disconnect', 'expiry', 'lost', 'dispose']) {
  test('pending trust is invalidated on ' + reason, async t => {
    const { start, ui, stats, remote, vm } = await fixture(t, { timeout: reason === 'expiry' ? 25 : undefined })
    const { trust: { token } } = await start()
    if (reason === 'cancel') await ui('cancelTrust', { token })
    if (reason === 'edit') await ui('save', { host: { ...host, rustdeskId: '987654321' } })
    if (reason === 'disconnect') await ui('disconnect')
    if (reason === 'expiry') await delay(60)
    if (reason === 'lost') remote.abort()
    if (reason === 'dispose') vm.dispose()
    await assert.rejects(ui('trust', { token }), /失效/)
    assert.equal(stats.stops, 1)
    assert.equal(stats.writes, 0)
    assert.equal((await ui('list')).active, null)
  })
}

test('changed keys cannot enter the trust flow or overwrite existing records', async t => {
  const old = await fixture(t, { refuse: true })
  await assert.rejects(old.start(), /公钥已变化/)
  assert.equal(old.stats.writes, 0)
  assert.equal(old.stats.stops, 1)
  const next = await fixture(t, { change: true })
  const { trust } = await next.start()
  await assert.rejects(next.ui('trust', { token: trust.token }), /指纹已变化/)
  assert.equal(next.stats.writes, 0)
  assert.equal(next.stats.stops, 1)
  assert.equal((await next.ui('list')).active, null)
})

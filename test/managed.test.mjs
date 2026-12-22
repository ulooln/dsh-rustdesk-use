import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { binary, serverArgs, startManaged } from '../managed.mjs'
import { createWorkspace } from '../workspace.mjs'

const base = resolve(process.env.VM_TEST_DIR || tmpdir())
const target = { name: 'win11', rustdeskId: '123456789', serverMode: 'public', port: 22011, user: 'dshtest',
  exchangeDir: base, identityFile: join(base, 'fixture-key') }
const key = Buffer.alloc(32, 64).toString('base64')
const secret = ' test-credential-!@# \u4e2d'
const signal = new AbortController().signal

function fakeProcess() {
  const child = new EventEmitter()
  child.stderr = new PassThrough()
  child.kill = () => { child.signalCode = 'SIGKILL' }
  child.ready = () => {
    child.stderr.write('listening on 127.')
    child.stderr.write('0.0.1:22011, forwarding to 127.0.0.1:22\n')
  }
  return child
}

test('public, custom and client settings use distinct server options', async () => {
  assert.deepEqual(await serverArgs(target, signal), [])
  const custom = { ...target, serverMode: 'custom', server: 'test.example.org', publicKey: key }
  const expected = ['--server', 'test.example.org:21116', '--key', key, '--token=']
  assert.deepEqual(await serverArgs(custom, signal), expected)
  const follow = { ...target, serverMode: 'default' }
  assert.deepEqual(await serverArgs(follow, signal, async name => name === 'key' ? key : custom.server), expected)
  await assert.rejects(serverArgs(follow, signal, async () => ''), /明确选择/)
})

test('refuse unsigned replacement data and refuse a corrupt cached helper', async () => {
  const dir = await mkdtemp(join(base, 'managed-'))
  const dep = { arch: 'x64', platform: 'linux', download: async () => new Response('broken') }
  await assert.rejects(binary(dir, signal, dep), /校验失败/)
  await writeFile(join(dir, 'bin', 'rdcli-0.2.0-linux-amd64'), 'bad')
  await assert.rejects(binary(dir, signal, dep), /不符/)
})

test('listener, Windows verification, no credential on disk/argv/in tool status, disconnect', async () => {
  const dir = await mkdtemp(join(base, 'managed-'))
  const child = fakeProcess()
  let verified = false, launched
  const spawned = new Promise(resolve => { launched = resolve })
  const vm = createWorkspace(dir, {
    manage: (...params) => startManaged(...params, {
      binary: async () => '/pinned/rdcli',
      spawn(program, args, opts) {
        assert.equal(program, '/pinned/rdcli')
        assert.deepEqual(args, ['tunnel', target.rustdeskId, '-L', '22011:127.0.0.1:22'])
        assert.equal(opts.env.RDC_PASSWORD, secret)
        assert.equal(opts.env.RDC_TOKEN, undefined)
        launched()
        return child
      }
    }),
    async send(t, meta) {
      assert.equal(JSON.stringify([t, meta]).includes(secret), false)
      verified = true
      return { meta: { state: 'ready', os: 'Windows', hostname: 'lab' } }
    }
  })
  const ui = (action, extra) => vm.ui({action, sessionId: 's', ...extra}, signal)
  await ui('save', { host: { ...target, password: secret } })
  const args = { name: 'win11', password: secret, project: 'demo' }
  const result = ui('auto', args)
  await spawned
  try {
    assert.equal(verified, false)
    await assert.rejects(ui('auto', args), /正在连接/)
    child.ready()
    const snapshot = await result
    assert.ok(verified && snapshot.active.automatic)
    assert.ok(!JSON.stringify(snapshot).includes(secret))
    assert.ok(!(await readFile(join(dir, 'targets.json'), 'utf8')).includes(secret))
    await assert.rejects(ui('connect', { ...args, sessionId: 'second' }), /另一个对话/)
    await ui('disconnect')
    assert.equal(child.signalCode, 'SIGKILL')
    assert.equal((await ui('list')).active, null)
  } finally { vm.dispose() }
})

test('occupied port, password rejection and cancellation discard raw helper diagnostics', async () => {
  for (const cause of ['port', 'auth', 'abort']) {
    const child = fakeProcess()
    const abort = new AbortController()
    const promise = startManaged(base, target, secret, abort.signal, {
      binary: async () => 'fixture',
      spawn: () => {
        setImmediate(() => {
          if (cause === 'port') {
            child.stderr.write('bind 127.0.0.1:22011: address already in use ' + secret + '\n')
            child.emit('close', 1)
          } else if (cause === 'abort') abort.abort()
          else child.ready()
        })
        return child
      }
    })
    if (cause === 'auth') {
      const managed = await promise
      child.stderr.write('tunnel: wrong password ' + secret + '\n')
      assert.ok(managed.signal.aborted)
      assert.match(managed.error(), /密码错误/)
      assert.ok(!managed.error().includes(secret))
      assert.match(managed.diagnostic(), /wrong password/)
      assert.ok(!managed.diagnostic().includes(secret))
    } else await assert.rejects(promise, err => {
      assert.ok(!err.message.includes(secret))
      assert.ok(!err.diagnostic?.includes(secret))
      if (cause === 'port') assert.match(err.diagnostic, /address already in use/)
      return cause === 'port' ? err.message.includes('端口被占用') : err.message.includes('取消')
    })
    assert.equal(child.signalCode, 'SIGKILL')
  }
})

test('OpenSSH post-quantum warnings do not masquerade as a tunnel failure', async () => {
  const child = fakeProcess()
  const managedPromise = startManaged(base, target, secret, signal, {
    binary: async () => 'fixture',
    spawn: () => {
      setImmediate(() => {
        child.stderr.write('** WARNING: connection is not using a post-quantum key exchange algorithm.\n')
        child.stderr.write('** This session may be vulnerable to "store now, decrypt later" attacks.\n')
        child.ready()
      })
      return child
    }
  })
  const managed = await managedPromise
  child.emit('close', 0)
  assert.ok(managed.signal.aborted)
  assert.equal(managed.error(), '自动隧道已退出，请重新连接。')
  assert.match(managed.diagnostic(), /post-quantum/)
})

test('failed SSH verification never binds the session and stops the listener', async () => {
  const dir = await mkdtemp(join(base, 'managed-'))
  let stopped = false
  const vm = createWorkspace(dir, {
    manage: async () => ({ signal, close: () => { stopped = true } }),
    send: async () => { throw new Error('Host key verification failed') }
  })
  await vm.ui({action: 'save', host: target}, signal)
  await assert.rejects(vm.ui({action: 'auto', sessionId: 's', name: 'win11', password: secret, project: 'demo'}, signal), /主机公钥/)
  assert.equal(stopped, true)
  assert.equal((await vm.ui({action: 'list',sessionId: 's'}, signal)).active, null)
  vm.dispose()
})

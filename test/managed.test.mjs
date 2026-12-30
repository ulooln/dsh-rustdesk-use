import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { binary, serverArgs, startManaged } from '../managed.mjs'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'
import { sshFailure } from '../transport.mjs'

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
  const vm = createWorkspace(dir, { workspaceRegistry: registry(['s','windows'], ['second']),
    manage: (home, t, pass, signal, hooks) => startManaged(home, t, pass, signal, {
      ...hooks,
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
    await assert.rejects(ui('connect', { ...args, sessionId: 'second' }), /另一个 dsh 工作区/)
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

const reset='tunnel: local side: writeto tcp 127.0.0.1:22011->127.0.0.1:60841: read tcp 127.0.0.1:22011->127.0.0.1:60841: wsarecv: An existing connection was forcibly closed by the remote host.'

async function tunnelFixture(t, send) {
  const dir=await mkdtemp(join(base,'managed-'))
  const child=fakeProcess()
  const vm=createWorkspace(dir,{workspaceRegistry:registry(['chat']),
    manage:(home,t,pass,signal,hooks)=>startManaged(home,t,pass,signal,{
      ...hooks,binary:async()=>'fixture',spawn:()=>{setImmediate(child.ready);return child}
    }),
    send:(...args)=>send(child,...args)
  })
  t.after(()=>vm.dispose())
  const ui=(action,args)=>vm.ui({action,sessionId:'chat',...args},signal)
  await ui('save',{host:target})
  const connect=()=>ui('auto',{name:target.name,password:secret,project:'demo'})
  return {connect,child,ui}
}

test('a Windows loopback reset and individual stream failures leave the listener and SSH handshake alive',async t=>{
  let opens=0
  const {connect,child,ui}=await tunnelFixture(t,async (proc,host,meta,_,active)=>{
    opens++
    proc.stderr.write(reset.slice(0,41))
    proc.stderr.write(reset.slice(41)+'\r\ntunnel: peer side: read tcp: connection reset by peer\n')
    proc.stderr.write('tunnel: max connections (128) reached; rejecting 127.0.0.1:60001\n')
    assert.ok(!active.aborted)
    return {meta:{state:'ready',os:'Windows',hostname:'lab'}}
  })
  assert.equal((await connect()).active.hostname,'lab')
  child.stderr.write(reset+'\n')
  assert.ok((await ui('list')).active.automatic)
  assert.equal(opens,1)
  assert.equal(child.signalCode,undefined)
  await ui('disconnect')
  assert.equal(child.signalCode,'SIGKILL')
})

test('stream diagnostics do not shadow the real SSH error or repeat the transcript',async t=>{
  const {connect,child}=await tunnelFixture(t,async (proc,host)=>{
    proc.stderr.write(reset+'\r\ntunnel: dial tcp: connection refused\n')
    throw sshFailure(host,{code:255},Buffer.from('kex_exchange_identification: read: Connection reset by peer'))
  })
  await assert.rejects(connect(),err=>{
    assert.match(err.message,/SSH 连接失败/)
    assert.equal(err.diagnostic.split(reset).length,2)
    assert.match(err.diagnostic,/\[SSH\] exit code=255/)
    assert.match(err.diagnostic,/kex_exchange_identification/)
    assert.doesNotMatch(err.message,/RustDesk 隧道/)
    return true
  })
  assert.equal(child.signalCode,'SIGKILL')
})

test('a confirmed device rejection still closes the listener and appears only once in redacted diagnostics',async t=>{
  for (const [reason,expected] of [
    ['hbb: Wrong Password',/设备密码错误/], ['permission denied',/隧道授权/],
    ['TCP tunneling is disabled',/隧道授权/], ['remote desktop is offline',/未在线/],
    ['id does not exist',/ID 不存在/], ['hbb: peer 2FA required',/二次验证/], ['key mismatch',/服务器/]
  ]) {
    const {connect,child}=await tunnelFixture(t,async (proc,host,meta,_,active)=>{
      proc.stderr.write(reset+'\n'+'x'.repeat(2400)+'\n')
      proc.stderr.write('tunnel: '+reason+' '+secret+'\n')
      active.throwIfAborted()
      assert.fail('an explicit rejection must end the handshake')
    })
    await assert.rejects(connect(),err=>{
      assert.match(err.message,expected)
      assert.equal(err.diagnostic.split(reason).length,2)
      assert.equal(err.diagnostic.split('[rdcli]').length,2)
      assert.ok(!err.diagnostic.includes(secret.trim()))
      return true
    })
    assert.equal(child.signalCode,'SIGKILL')
  }
})

test('a live listener has no failure and a later exit still reports its own status', async () => {
  const child = fakeProcess()
  const managedPromise = startManaged(base, target, secret, signal, {
    binary: async () => 'fixture',
    spawn: () => {
      setImmediate(() => {
        child.stderr.write('starting listener\n')
        child.ready()
      })
      return child
    }
  })
  const managed = await managedPromise
  assert.equal(managed.error(), undefined)
  child.emit('close', 0)
  assert.ok(managed.signal.aborted)
  assert.equal(managed.error(), '自动隧道已退出，请重新连接。')
  assert.match(managed.diagnostic(), /rdcli exit code=0/)
})

test('a remote exit with an OpenSSH warning and CP936 path error survives automatic tunnel cleanup', async t => {
  const dir = await mkdtemp(join(base, 'managed-'))
  const child = fakeProcess()
  const warning = '** WARNING: connection is not using a post-quantum key exchange algorithm.\n** UTF-8 提示\n'
  const stderr = Buffer.concat([Buffer.from(warning), Buffer.from('cfb5cdb3d5d2b2bbb5bdd6b8b6a8b5c4c2b7beb6a1a30d0a', 'hex')])
  const vm = createWorkspace(dir, { workspaceRegistry: registry(['s','windows'], ['second']),
    manage: (home, t, pass, signal, hooks) => startManaged(home, t, pass, signal, {
      ...hooks,
      binary: async () => 'fixture', spawn: () => { setImmediate(child.ready); return child }
    }),
    send: async host => { throw sshFailure(host, { code: 1 }, stderr) }
  })
  t.after(() => vm.dispose())
  const ui = (action, args) => vm.ui({ action, sessionId: 'windows', ...args }, signal)
  await ui('save', { host: target })
  await assert.rejects(ui('auto', { name: target.name, password: secret, project: 'demo' }), err => {
    assert.match(err.message, /Windows 找不到运行器路径.*node\.exe/)
    assert.match(err.diagnostic, /\[rdcli\]\nlistening on 127\.0\.0\.1:22011/)
    assert.match(err.diagnostic, /\[SSH\] exit code=1\n\*\* WARNING/)
    assert.match(err.diagnostic, /UTF-8 提示\n系统找不到指定的路径。/)
    assert.doesNotMatch(err.diagnostic, /�/)
    assert.ok(!err.diagnostic.includes(secret))
    return true
  })
  assert.equal(child.signalCode, 'SIGKILL')
  assert.equal((await ui('list')).active, null)
})

test('remote script errors, SSH denial and missing local ssh are distinct', () => {
  const error = (code, text) => sshFailure(target, { code }, Buffer.from(text))
  assert.match(error(1, 'Error [ERR_MODULE_NOT_FOUND]: Cannot find module wire.mjs').message, /缺少脚本/)
  assert.match(error(1, 'Permission denied').message, /拒绝执行运行器/)
  assert.match(error(2, 'remote failure').message, /远端退出码 2/)
  assert.match(error('ENOENT', '').message, /缺少 OpenSSH/)
  const denied = 'Permission denied (publickey,password).'
  assert.equal(error(1, denied).loginMethods, undefined)
  assert.deepEqual(error(255, '** WARNING: post-quantum\n' + denied).loginMethods, ['publickey', 'password'])
  assert.equal(error(255, 'No ED25519 host key is known for dsh-vm-win11 and you have requested strict checking.\nHost key verification failed.').unknownKey, 'ED25519')
})

test('failed SSH verification never binds the workspace and stops the listener', async () => {
  const dir = await mkdtemp(join(base, 'managed-'))
  let stopped = false
  const vm = createWorkspace(dir, { workspaceRegistry: registry(['s','windows'], ['second']),
    manage: async () => ({ signal, close: () => { stopped = true } }),
    send: async () => { throw new Error('Host key verification failed') }
  })
  await vm.ui({action: 'save', host: target}, signal)
  await assert.rejects(vm.ui({action: 'auto', sessionId: 's', name: 'win11', password: secret, project: 'demo'}, signal), /主机公钥/)
  assert.equal(stopped, true)
  assert.equal((await vm.ui({action: 'list',sessionId: 's'}, signal)).active, null)
  vm.dispose()
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, writeFile, stat } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { loginKey, installScript, passwordArgs, withAskpass } from '../login.mjs'
import { loginUser, loginMethods, sshArgs } from '../transport.mjs'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'

const dir = () => mkdtemp(join(resolve(process.env.VM_TEST_DIR || tmpdir()), 'login-test-'))
const signal = new AbortController().signal
const secret = ' only-for-login-123! '
const base = { name: 'test_win11', user: 'old', port: 22011, serverMode: 'public', rustdeskId: '987654321',
  identityFile: resolve('manual-key'), exchangeDir: resolve('.') }
const denial = 'tester@127.0.0.1: Permission denied (publickey,password,keyboard-interactive).'

test('only password enrollment uses interactive auth, with strict host checking and one prompt', () => {
  const args = passwordArgs(base)
  assert.ok(args.includes('StrictHostKeyChecking=yes'))
  assert.ok(args.includes('NumberOfPasswordPrompts=1'))
  assert.ok(args.includes('HostKeyAlias=dsh-vm-test_win11'))
  assert.ok(args.includes('PreferredAuthentications=password'))
  assert.ok(sshArgs(base).includes('PreferredAuthentications=publickey'))
  assert.deepEqual(loginMethods(denial), ['publickey','password','keyboard-interactive'])
  assert.equal(loginMethods('Host key verification failed.\n' + denial), undefined)
  assert.equal(loginMethods('Permission denied writing file'), undefined)
  assert.equal(loginUser('测试 用户'), '测试 用户')
  for (const name of [null, '-v', 'a\nb', 'a/b', 'a;whoami']) assert.throws(() => loginUser(name))
})

test('IPC helper exposes no password in argv, file or environment and releases the secret once', async () => {
  const home = await dir()
  await withAskpass(home, secret, signal, async env => {
    assert.ok(!JSON.stringify(env).includes(secret))
    assert.ok(!JSON.stringify(passwordArgs(base)).includes(secret))
    assert.ok(!(await readFile(env.SSH_ASKPASS,'utf8')).includes(secret))
    const read = async () => {
      const socket = connect(env.DSH_LOGIN_SOCKET)
      const parts = []
      for await (const chunk of socket) parts.push(chunk)
      return Buffer.concat(parts).toString()
    }
    assert.equal(await read(), secret + '\n')
    assert.equal(await read(), '')
  })
  assert.deepEqual(await readdir(home), [])
  await assert.rejects(withAskpass(home, 'first\nsecond', signal, () => {}), /密码/)
})

test('isolated user keys are stable, separate from manual paths and derived from the private key', async () => {
  const home = await dir()
  const target = { ...base, identityFile: join(home, 'existing') }
  await writeFile(target.identityFile, 'unchanged')
  const a = await loginKey(home, target, signal)
  const b = await loginKey(home, { ...target, user: 'other' }, signal)
  assert.notEqual(a.key, b.key)
  await writeFile(a.identityFile + '.pub', b.key)
  assert.deepEqual(await loginKey(home, target, signal), a)
  assert.equal(await readFile(target.identityFile,'utf8'), 'unchanged')
  if (process.platform !== 'win32') assert.equal((await stat(a.identityFile)).mode & 0o077,0)
  const script = installScript(a.key, target.name)
  assert.match(script,/S-1-5-32-544/)
  assert.ok(!script.includes('administrators_authorized_keys'))
  assert.throws(() => installScript(a.key + '\nfoo',target.name))
  assert.throws(() => installScript(a.key,"a'; exit"))
  const admin = installScript(a.key, target.name, { admin: true })
  assert.match(admin, /administrators_authorized_keys/)
  assert.match(admin, /icacls\.exe/)
  assert.doesNotMatch(admin, /DSH_ADMIN_ACCOUNT/)
})

async function fixture(t, { trusted = true, fail = '', methods = loginMethods(denial) } = {}) {
  const home = await dir()
  const generated = join(home, 'auto-key')
  const counts = { starts: 0, logins: 0, closes: 0 }
  const vm = createWorkspace(home, { workspaceRegistry: registry(['a','b']),
    manage: async () => { counts.starts++; return { signal, close: () => counts.closes++, error: () => 'tunnel' } },
    hostKeys: {
      inspect: async () => ({ alias: 'dsh-vm-test_win11', kind: 'ED25519', fingerprint: 'fixture' }),
      save: async () => { trusted = true }
    },
    enroll: async (_, target, pass) => {
      counts.logins++
      assert.ok(trusted)
      assert.equal(pass, secret)
      assert.equal(target.user, 'tester')
      assert.equal(target.identityFile, base.identityFile)
      if (fail === 'password') throw new Error('Windows 登录失败')
      return generated
    },
    send: async target => {
      if (!trusted) throw Object.assign(new Error('unknown'), { unknownKey: 'ED25519' })
      if (fail === 'verify' || target.identityFile !== generated)
        throw Object.assign(new Error(denial), { loginMethods: methods })
      return { meta: { state: 'ready', os: 'Windows', hostname: 'test' } }
    }
  })
  t.after(() => vm.dispose())
  const ui = (action, extra = {}, sessionId = 'a') => vm.ui({ sessionId, action, ...extra },signal)
  await ui('save', { host: base })
  const start = () => ui('auto', { name: base.name, project: 'demo', password: 'device-password' })
  const login = token => ({ token, user: 'tester', windowsPassword: secret, identityFile: 'ignored' })
  return { counts, ui, start, login, generated, home }
}

for (const trusted of [true, false]) {
  test('enroll and reconnect with ' + (trusted ? 'an already verified host' : 'a new host'), async t => {
    const { ui, start, login, generated, counts, home } = await fixture(t, { trusted })
    let first = await start()
    if (!trusted) {
      await assert.rejects(ui('login', login(first.trust.token)), /失效/)
      first = await ui('trust', { token: first.trust.token })
    }
    const { token } = first.login
    assert.equal(first.active,null)
    assert.equal((await ui('list')).login,undefined)
    await assert.rejects(ui('login', login(token), 'b'), /失效/)
    await assert.rejects(ui('trust', { token }), /失效/)
    const value = await ui('login', login(token))
    assert.equal(value.active.project,'demo')
    assert.equal(value.hosts[0].user,'tester')
    assert.equal(value.hosts[0].identityFile,generated)
    assert.equal(counts.starts,1)
    await assert.rejects(ui('login',login(token)),/失效/)
    const contents = JSON.stringify(value) + await readFile(join(home,'targets.json'),'utf8')
    assert.ok(!contents.includes(secret) && !contents.includes('device-password'))
    await ui('disconnect')
    assert.equal((await start()).active.hostname,'test')
    assert.equal(counts.logins,1)
  })
}

for (const fail of ['cancel', 'password', 'verify']) {
  test('no new profile, attachment or automatic password retry on ' + fail, async t => {
    const { ui, start, login, counts } = await fixture(t, { fail })
    const { login: { token } } = await start()
    if (fail === 'cancel') await ui('cancelTrust',{ token })
    else await assert.rejects(ui('login',login(token)),fail === 'password' ? /登录失败/ : /密钥登录验证失败/)
    assert.equal(counts.logins,fail === 'cancel' ? 0 : 1)
    assert.equal(counts.closes,1)
    assert.equal((await ui('list')).active,null)
    assert.equal((await ui('list')).hosts[0].identityFile,base.identityFile)
    await assert.rejects(ui('login',login(token)),/失效/)
  })
}

test('no account password prompt if the SSH server does not offer password auth', async t => {
  const { start, counts } = await fixture(t, { methods: ['publickey'] })
  await assert.rejects(start(), /未提供密码登录/)
  assert.equal(counts.logins,0)
})

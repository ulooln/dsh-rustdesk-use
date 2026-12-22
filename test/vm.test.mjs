import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { createWorkspace } from '../workspace.mjs'
import { encode, receive, partsOf } from '../wire.mjs'
import { rustdeskPeer, sshArgs } from '../transport.mjs'

const base = resolve(process.env.VM_TEST_DIR || tmpdir())
const host = { name: 'win11', port: 22011, user: 'dshtest', rustdeskId: '123456789',
  identityFile: join(base, 'test-key'), exchangeDir: base }
const signal = new AbortController().signal
const exec = { agent: { session: { id: 'one' } }, signal }
const allow = { request: async () => 'allowed-once' }
const packet = (meta, data) => receive(Readable.from([encode(meta, data)]))

test('RustDesk server selection, key escaping and fixed SSH destination', () => {
  assert.equal(rustdeskPeer(host), '123456789')
  assert.equal(rustdeskPeer({ ...host, serverMode: 'public' }), '123456789@public')
  const key = Buffer.alloc(32, 251).toString('base64')
  const custom = { ...host, serverMode: 'custom', server: 'rd.example.org:21116', publicKey: key }
  assert.equal(rustdeskPeer(custom), '123456789@rd.example.org:21116?key=' + key)
  assert.equal(new URL('rustdesk://port-forward/' + rustdeskPeer(custom, true)).searchParams.get('key'), key)
  for (const server of ['public', 'bad?key=abc', 'foo:65536', 'https://host', '1.2.3.400'])
    assert.throws(() => rustdeskPeer({ ...custom, server }))
  assert.throws(() => rustdeskPeer({ ...custom, publicKey: 'not a key' }))
  assert.throws(() => rustdeskPeer({ ...host, rustdeskId: '--help' }))
  const args = sshArgs(host)
  assert.ok(args.includes('HostKeyAlias=dsh-vm-win11'))
  assert.ok(args.includes('StrictHostKeyChecking=yes'))
  assert.equal(args.at(-2), '127.0.0.1')
  assert.equal(args.at(-1), 'C:\\DshVM\\node.exe C:\\DshVM\\runner.mjs')
})

test('no traversal, absolute paths or truncated transfers', async () => {
  for (const bad of ['../x', '/file', 'C:/file', 'a/./b', 'a//b', 'a\\b', 'x:ads', 'file.', 'CON.txt', 'LPT1'])
    assert.throws(() => partsOf(bad))
  const b = encode({ state: 'uploaded' }, Buffer.from([0, 10, 255]))
  await assert.rejects(receive(Readable.from([b.subarray(0, -1)])), /SHA-256/)
})

async function fixture(send) {
  const root = await mkdtemp(join(base, 'dsh-vm-'))
  const exchangeDir = join(root, 'exchange')
  await mkdir(exchangeDir)
  const vm = createWorkspace(join(root, 'plugin'), { send: (...args) => send(root, ...args) })
  const ui = (action, args) => vm.ui({ sessionId: 'one', action, ...args }, signal)
  const tool = (op, args, auth = allow) => vm.tool(op, args, exec, auth)
  const target = { ...host, exchangeDir }
  await ui('save', { host: target })
  await ui('connect', { name: target.name, project: 'sample' })
  return { vm, ui, tool, exchangeDir, target }
}

test('approval, disconnect and session isolation, no replay after SSH failure', async () => {
  let n = 0
  const { vm, ui, tool, target } = await fixture(async (_, t, m) => {
    if (m.op === 'open') return packet({ state: 'ready', os: 'Windows', hostname: 'win11' })
    n++
    throw new Error('offline')
  })
  await assert.rejects(vm.tool('status', {}, { agent: { session: { id: 'two' } } }, allow), /没有绑定/)
  await assert.rejects(ui('save', { host: target, createOnly: true }), /别名已存在/)
  await assert.rejects(tool('exec', { command: 'Get-Date' }, { request: async () => 'rejected' }), /未批准/)
  assert.equal(n, 0)
  await assert.rejects(tool('exec', { command: 'Get-Date' }), /结果未知/)
  assert.equal(n, 1)
  assert.match((await tool('status', {})).lastJob, /^[0-9a-f-]{36}$/)
  await ui('disconnect')
  await assert.rejects(tool('status', {}), /没有绑定/)
  vm.dispose()
})

test('SSH and RustDesk diagnostics are retained separately for the error panel', async () => {
  const root = await mkdtemp(join(base, 'dsh-diagnostic-'))
  const vm = createWorkspace(join(root, 'plugin'), {
    manage: async () => ({ signal, close() {}, error: () => undefined,
      diagnostic: () => 'rdcli: listening on 127.0.0.1:22011' }),
    send: async () => {
      throw Object.assign(new Error('SSH 连接或执行失败'), { diagnostic: 'ssh: connect to host 127.0.0.1 port 22011: Connection refused' })
    }
  })
  const ui = (action, args = {}) => vm.ui({ sessionId: 'diagnostic', action, ...args }, signal)
  await ui('save', { host })
  await assert.rejects(ui('auto', { name: host.name, project: 'demo', password: 'device-password' }), err => {
    assert.equal(err.message, 'SSH 连接或执行失败')
    assert.match(err.diagnostic, /Connection refused/)
    assert.match(err.diagnostic, /rdcli: listening/)
    return true
  })
  vm.dispose()
})

test('sidebar diagnostics stay out of tool status and clear after recovery', async t => {
  let failed = false
  const { vm, ui, tool } = await fixture(async (_, target, meta) => {
    if (meta.op === 'open') return packet({ state: 'ready', os: 'Windows' })
    if (!failed) {
      failed = true
      throw Object.assign(new Error('SSH 连接失败'), { diagnostic: '[SSH] exit code=255' })
    }
    return packet({ state: 'finished' })
  })
  t.after(() => vm.dispose())
  await assert.rejects(tool('status', { job: 'test' }), /SSH 连接失败/)
  assert.equal((await ui('list')).active.lastDiagnostic, '[SSH] exit code=255')
  assert.equal((await tool('status', {})).lastDiagnostic, undefined)
  await tool('status', { job: 'test' })
  assert.equal((await ui('list')).active.lastDiagnostic, undefined)
})

test('real Windows child process, binary roundtrip, exit code, job retrieval and timeout',
  { skip: process.platform !== 'win32' }, async () => {
    const runner = new URL('../runner.mjs', import.meta.url).href
    const { vm, ui, tool, exchangeDir } = await fixture(async (root, t, meta, data) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e',
        'import {serve} from ' + JSON.stringify(runner) + '; await serve(process.argv[1])', root],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
      const finished = once(child, 'close')
      child.stdin.end(encode(meta, data))
      const result = await receive(child.stdout)
      assert.equal((await finished)[0], 0)
      if (result.meta.state === 'error') throw new Error(result.meta.message)
      return result
    })
    const payload = Buffer.from([0, 0, 10, 13, 254, 255, 0, 32])
    await writeFile(join(exchangeDir, 'app.bin'), payload)
    await tool('push', { local: 'app.bin', remote: '中文 文件/app.bin' })
    const result = await tool('exec', { command: "Copy-Item -LiteralPath '中文 文件/app.bin' -Destination output.bin\nWrite-Output '测试成功'\ncmd.exe /d /c exit 7" })
    assert.equal(result.exitCode, 7, JSON.stringify(result))
    assert.match(result.stdout.text, /测试成功/)
    await ui('disconnect')
    await ui('connect', { name: 'win11', project: 'sample' })
    assert.equal((await tool('status', { job: result.job })).exitCode, 7)
    await tool('pull', { remote: 'output.bin', local: 'result.bin' })
    assert.deepEqual(await readFile(join(exchangeDir, 'result.bin')), payload)
    await assert.rejects(tool('pull', { remote: 'output.bin', local: 'result.bin' }), /EEXIST/)
    const timed = await tool('exec', { command: 'Start-Sleep -Seconds 5', seconds: 1 })
    assert.equal(timed.state, 'timeout')
    vm.dispose()
  })

test('real DSH defineTool, route header and no remote tools before attachment',
  { skip: !process.env.DSH_TOOLS_ENTRY }, async () => {
    const { registerHooks } = await import('node:module')
    const hook = registerHooks({ resolve(spec, ctx, next) {
      return spec === '@deepseek-ai/dsh-tools' ? { url: pathToFileURL(process.env.DSH_TOOLS_ENTRY).href, shortCircuit: true } : next(spec, ctx)
    } })
    const { apply, name } = await import('../index.js')
    assert.equal(name, 'dsh-rustdesk-use')
    hook.deregister()
    const registered = new Map()
    let route
    const ctx = { effect: fn => fn(), tools: { register(t) { registered.set(t.name, t) } },
      connection: { fetch: { register(r) { route = r } } }, approval: allow }
    apply(ctx, { home: await mkdtemp(join(base, 'dsh-vm-plugin-')) })
    assert.equal(registered.size, 4)
    assert.equal(route.path, '/api/rustdesk-use')
    const call = headers => route.fetch(new Request('http://localhost/api/rustdesk-use', {
      method: 'POST', headers, body: JSON.stringify({ action: 'list' })
    }))
    assert.equal((await call({})).status, 403)
    assert.equal((await (await call({ 'content-type': 'application/json', 'x-dsh-rustdesk-use': '1' })).json()).ok, true)
    assert.match(await registered.get('vm_status').execute({}, exec), /没有绑定/)
  })

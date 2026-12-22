import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { gunzipSync, gzipSync } from 'node:zlib'
import { createTransport, runnerDirectory, runtime } from '../deploy.mjs'
import { sshArgs, sshFailure } from '../transport.mjs'
import { encode } from '../wire.mjs'
import { createWorkspace } from '../workspace.mjs'

const base = resolve(process.env.VM_TEST_DIR || tmpdir())
const home = () => mkdtemp(join(base, 'lab-deploy-'))
const signal = new AbortController().signal
const host = { name: 'win11', port: 22011, user: 'tester', rustdeskId: '123456789',
  identityFile: join(base, 'test-key'), exchangeDir: base, serverMode: 'public' }
const open = { op: 'open', project: 'demo' }
const output = text => ({ stdout: Buffer.from(text), stderr: Buffer.alloc(0) })
const ready = () => output(encode({ state: 'ready', os: 'Windows', hostname: 'lab' }))
const script = cmd => Buffer.from(cmd.split(' ').at(-1), 'base64').toString('utf16le')

test('per-host runner directory is normalized and cannot escape a local drive', async t => {
  assert.equal(runnerDirectory(), '')
  assert.equal(runnerDirectory('d:/中文 测试/VM/'), 'D:\\中文 测试\\VM')
  for (const bad of ['C:\\','C:relative','..','/tmp','\\\\host\\share','C:\\..\\us','D:\\tmp\\NUL',
    'D:\\x.','D:\\x:y','D:\\a|b','C:\\$(whoami)','C:\\bad\npath','D:\\a"b',true])
    assert.throws(() => runnerDirectory(bad), /运行器目录/)
  const vm = createWorkspace(await home())
  t.after(() => vm.dispose())
  await vm.ui({ action: 'save', host: { ...host, runnerDir: 'd:/tools/DshVM' } }, signal)
  assert.equal((await vm.ui({ action: 'list' }, signal)).hosts[0].runnerDir, 'D:\\tools\\DshVM')
})

test('only a trusted, authenticated read-only probe can trigger a deployment', async () => {
  for (const issue of ['Host key verification failed.', 'Permission denied (publickey,password).']) {
    let count = 0
    const send = createTransport(base, {
      run: async (t, cmd) => {
        count++
        assert.match(cmd, /-Command -$/)
        assert.ok(sshArgs(t, cmd).includes('StrictHostKeyChecking=yes'))
        throw sshFailure(t, { code: 255 }, Buffer.from(issue))
      }, getRuntime: () => assert.fail('unexpected download')
    })
    await assert.rejects(send(host, open, undefined, signal), err => err.diagnostic.includes(issue))
    assert.equal(count, 1)
  }
  for (const plan of ['DSH_PLAN x86 user 111','DSH_PLAN x64 custom 111','DSH_PLAN x64 legacy 111','banner\nDSH_PLAN x64 user 111']) {
    const send = createTransport(base, { run: async () => output(plan), getRuntime: () => assert.fail() })
    await assert.rejects(send(host, open, undefined, signal), /检测结果异常/)
  }
})

test('fresh deployment, one missing script and lazy reuse of an existing legacy installation', async () => {
  for (const [plan, names] of [['arm64 user 111', ['node.exe','runner.mjs','wire.mjs']],
    ['x64 user 001',['wire.mjs']], ['x64 legacy 000',[]]]) {
    const sent = []
    const send = createTransport(base, {
      getRuntime: async (_, arch) => { assert.equal(arch, 'arm64'); return Buffer.from('sample') },
      run: async (t, cmd, data) => {
        if (cmd.endsWith('-Command -')) return output('DSH_PLAN ' + plan)
        const code = script(cmd)
        if (code.includes('DSH_INSTALLED')) {
          const name = /Join-Path \$dir '([a-z.]+)'/.exec(code)[1]
          sent.push(name)
          const expected = name === 'node.exe' ? Buffer.from('sample') : await readFile(new URL('../' + name, import.meta.url))
          assert.deepEqual(gunzipSync(data), expected)
          return output('DSH_INSTALLED')
        }
        assert.ok(code.includes('ProcessStartInfo'))
        return ready()
      }
    })
    const { runner } = await send(host, open, undefined, signal)
    assert.equal(runner.installed, !!names.length)
    assert.equal(runner.path, names.length ? '%USERPROFILE%\\DshVM\\runtime' : 'C:\\DshVM')
    assert.deepEqual(sent, names)
  }
})

test('reject corrupt downloads and cache entries without executing them', async () => {
  const dir = await home()
  await assert.rejects(runtime(dir,'x64',signal, async url => {
    assert.equal(url,'https://nodejs.org/dist/v24.22.1/win-x64/node.exe')
    return new Response('wrong')
  }), /下载校验失败/)
  assert.deepEqual(await readdir(join(dir,'bin')),[])
  await writeFile(join(dir,'bin','node-v24.22.1-win-arm64.exe'),'wrong')
  await assert.rejects(runtime(dir,'arm64',signal, () => assert.fail()), /缓存校验失败/)
  await assert.rejects(runtime(dir,'../../bad',signal), /不支持/)
})

test('remote directory denial stays a deployment error even with a stale tunnel warning', async t => {
  const dir = await home()
  const vm = createWorkspace(dir, {
    manage: async () => ({ signal, close() {}, error: () => 'RustDesk 隧道未能连接。' }),
    send: createTransport(dir, { run: async (target, cmd) => {
      if (cmd.endsWith('-Command -')) return output('DSH_PLAN x64 user 010')
      throw sshFailure(target, { code: 1 }, Buffer.from('Permission denied'))
    } })
  })
  t.after(() => vm.dispose())
  await vm.ui({ action: 'save', host }, signal)
  await assert.rejects(vm.ui({ sessionId: 'a', action: 'auto', name: host.name, project: 'demo', password: 'fixture' }, signal),
    err => /自动部署 runner\.mjs 失败/.test(err.message) && err.diagnostic.includes('[deploy] runner.mjs'))
})

test('cancelling while acquiring Node.js prevents uploads and runner launch', async () => {
  const controller = new AbortController()
  let calls = 0
  const send = createTransport(base, {
    run: async () => { calls++; return output('DSH_PLAN x64 user 111') },
    getRuntime: async () => { controller.abort(); return Buffer.from('unused') }
  })
  await assert.rejects(send(host, open, undefined, controller.signal), { name: 'AbortError' })
  assert.equal(calls, 1)
})

test('bad install acknowledgment closes the tunnel, never attaches or launches', async t => {
  const dir = await home()
  let stopped = 0, calls = 0
  const vm = createWorkspace(dir, {
    manage: async () => ({ signal, close: () => stopped++ }),
    send: createTransport(dir, { run: async () => output(++calls === 1 ? 'DSH_PLAN x64 user 010' : 'wrong') })
  })
  t.after(() => vm.dispose())
  const ui = (action, extra) => vm.ui({ sessionId: 'a', action, ...extra }, signal)
  await ui('save',{ host })
  await assert.rejects(ui('auto',{name:host.name,project:'demo',password:'fixture'}), /写入结果/)
  assert.equal(stopped,1)
  assert.equal(calls,2)
  assert.equal((await ui('list')).active,null)
})

test('real Windows PowerShell repairs a failed transfer in a custom directory, reuses, roundtrips binary and preserves conflicts',
  { skip: process.platform !== 'win32' }, async () => {
    const dir = await home()
    const target = { ...host, runnerDir: join(dir,'测试 工具','DshVM') }
    const env = { ...process.env, USERPROFILE: dir, HOME: dir }
    let downloads = 0, corrupt = true
    const send = createTransport(dir, {
      getRuntime: async () => { downloads++; return readFile(process.execPath) },
      run: (t, cmd, data) => new Promise((resolve, reject) => {
        if (corrupt && cmd.includes('-EncodedCommand ') && script(cmd).includes("Join-Path $dir 'wire.mjs'")) {
          data = gzipSync(Buffer.from('corrupt'))
          corrupt = false
        }
        const child = execFile(process.env.ComSpec, ['/d','/c',cmd], {
          cwd:dir, env, encoding:'buffer', windowsHide:true, timeout:30000
        }, (err,stdout,stderr) => {
          if (err) return reject(sshFailure(t,err,stderr))
          resolve({stdout,stderr})
        })
        child.stdin.on('error', () => {})
        child.stdin.end(data)
      })
    })
    await assert.rejects(send(target, open, undefined, signal), /校验失败/)
    assert.deepEqual((await readdir(target.runnerDir)).sort(), ['node.exe','runner.mjs'])
    const result = await send(target, open, undefined, signal)
    assert.equal(result.meta.root, join(dir,'DshVM','work','demo'))
    assert.equal(result.runner.installed,true)
    const { runner } = await send(target, open, undefined, signal)
    assert.equal(runner.installed,false)
    assert.equal(downloads,1)
    const bytes = Buffer.from([0,255,10,13,0,128,250])
    await send(target,{...open,op:'push',remote:'unit.bin'},bytes,signal,runner)
    assert.deepEqual((await send(target,{...open,op:'pull',remote:'unit.bin'},undefined,signal,runner)).data,bytes)
    const file = join(target.runnerDir,'wire.mjs')
    await writeFile(file,'preserved')
    await assert.rejects(send(target,open,null,signal),/不匹配/)
    assert.equal(await readFile(file,'utf8'),'preserved')
  })

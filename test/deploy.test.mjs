import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { gunzipSync, gzipSync } from 'node:zlib'
import { createTransport, runnerDirectory, runtime } from '../deploy.mjs'
import { sshArgs, sshFailure } from '../transport.mjs'
import { encode, sha256 } from '../wire.mjs'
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

function lost(status = -1) {
  return sshFailure(host, { code: 255 }, Buffer.from([
    'debug1: identity file /private/testkey type 3',
    '** WARNING: connection is not using a post-quantum key exchange algorithm.',
    'Authenticated to 127.0.0.1 ([127.0.0.1]:22011) using "publickey".',
    'debug1: Sending command: powershell.exe -EncodedCommand DO_NOT_SHOW',
    'debug1: Exit status ' + status
  ].join('\r\n')), Buffer.from('DSH_BYTES 3\r\nDO_NOT_SHOW\r\n'), 42000)
}

test('differentiate missing status and remote 255 without exposing debug logs or stdout', () => {
  const interrupted = lost(), remote = lost(255)
  assert.ok(sshArgs(host).includes('-v'))
  assert.ok(interrupted.sshInterrupted && interrupted.sshSession)
  assert.match(interrupted.diagnostic, /已通过 SSH 身份验证.*未收到远端退出状态.*42\.0 秒/)
  assert.equal(interrupted.received, 3)
  assert.equal(remote.remoteExit, 255)
  assert.equal(remote.sshInterrupted, undefined)
  assert.match(remote.diagnostic, /远端退出码 255/)
  for (const err of [interrupted, remote]) {
    assert.match(err.diagnostic, /WARNING/)
    assert.doesNotMatch(err.diagnostic, /debug1|testkey|DO_NOT_SHOW|powershell\.exe/)
  }
  const denied = sshFailure(host, { code: 255 }, Buffer.from(
    'debug1: No more authentication methods to try.\ntester@127.0.0.1: Permission denied (publickey,password).\n'))
  assert.deepEqual(denied.loginMethods, ['publickey','password'])
  assert.doesNotMatch(denied.diagnostic, /tester|debug1:/)
})

test('interrupted upload rechecks the prefix, sends only the suffix or accepts a verified completed installation', async () => {
  const bytes = Buffer.from('abcdef')
  for (const complete of [false, true]) {
    let probes = 0
    const uploads = []
    const send = createTransport(base, {
      getRuntime: async () => bytes,
      run: async (t, cmd, data) => {
        if (cmd.endsWith('-Command -')) {
          if (++probes === 1) return output('DSH_PLAN x64 user 100')
          return output(complete ? 'DSH_PLAN x64 user 000' : 'DSH_PLAN x64 user 100 3 ' + sha256(bytes.subarray(0,3)))
        }
        if (script(cmd).includes('ProcessStartInfo')) return ready()
        uploads.push(gunzipSync(data).toString())
        if (uploads.length === 1) throw lost()
        return output('DSH_BYTES 6\r\nDSH_INSTALLED\r\n')
      }
    })
    assert.equal((await send(host, open, undefined, signal)).meta.state, 'ready')
    assert.equal(probes, 2)
    assert.deepEqual(uploads,complete ? ['abcdef'] : ['abcdef','def'])
  }
})

test('invalid resume offsets and mismatched prefixes cannot start a write', async () => {
  for (const count of [3, 15]) {
    const send = createTransport(base, {
      getRuntime: async () => Buffer.from('abcdef'),
      run: async (t, cmd) => {
        assert.ok(cmd.endsWith('-Command -'))
        return output('DSH_PLAN x64 user 100 ' + count + ' ' + sha256(Buffer.from('abcXX')))
      }
    })
    await assert.rejects(send(host, open, undefined, signal), /续传文件校验失败/)
  }
})

test('recheck is bounded, reports both stages and never repeats an authenticated remote exit 255', async () => {
  for (const status of [-1,255]) {
    let probes = 0
    const send = createTransport(base, {
      getRuntime: async () => Buffer.from('abcdef'),
      run: async (t, cmd) => {
        if (cmd.endsWith('-Command -')) { probes++; return output('DSH_PLAN x64 user 100') }
        throw lost(status)
      }
    })
    await assert.rejects(send(host, open, undefined, signal), err => {
      assert.match(err.message, /上传 node\.exe 时/)
      if (status === -1) {
        assert.match(err.diagnostic, /首次尝试[\s\S]*3 \/ 6 字节[\s\S]*重新检查[\s\S]*上传 node\.exe/)
      } else assert.match(err.message, /Windows 命令返回了 255/)
      return true
    })
    assert.equal(probes, status === -1 ? 2 : 1)
  }
})

test('authenticated probe loss can recover, but authentication failures cannot trigger a recheck', async () => {
  let probes = 0
  const send = createTransport(base, { run: async (t, cmd) => {
    if (!cmd.endsWith('-Command -')) return ready()
    if (++probes === 1) throw lost()
    return output('DSH_PLAN x64 user 000')
  } })
  assert.equal((await send(host, open, undefined, signal)).meta.state, 'ready')
  assert.equal(probes, 2)
  const denied = createTransport(base, { run: async () => {
    probes++
    throw sshFailure(host, {code:255}, Buffer.from('debug1: No more authentication methods to try.\ntester@127.0.0.1: Permission denied (publickey,password).'))
  } })
  await assert.rejects(denied(host, open, undefined, signal), err => err.loginMethods.includes('password'))
  assert.equal(probes,3)
})

test('a lost launch or job response is never replayed', async () => {
  for (const op of ['open','exec','push','pull','status']) {
    let launches = 0
    const send = createTransport(base, { run: async (t, cmd) => {
      if (cmd.endsWith('-Command -')) return output('DSH_PLAN x64 user 000')
      launches++
      throw lost()
    } })
    await assert.rejects(send(host, {op,project:'demo'}, undefined, signal, {path:'D:\\DshVM'}),
      err => err.diagnostic.includes(op === 'open' ? '启动 Windows 运行器' : '执行 vm_' + op))
    assert.equal(launches, 1)
  }
})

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
    const sizes = []
    const binary = await readFile(process.execPath)
    const pinned = ['d702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5',
      '8bea91dc437fe01e7d92ef0efc6c9eaf654369aaba9b2d3e9841552ea7b95a00'].includes(sha256(binary))
    const send = createTransport(dir, {
      getRuntime: async () => { downloads++; return binary },
      run: (t, cmd, data) => new Promise((resolve, reject) => {
        // Only the pinned runtime has a resumable filename known to the probe.
        const node = cmd.includes('-EncodedCommand ') && script(cmd).includes('DSH_BYTES')
        if (node) sizes.push(data.length)
        const cut = node && pinned && sizes.length === 1
        if (cut) data = data.subarray(0, 4000000)
        if (corrupt && cmd.includes('-EncodedCommand ') && script(cmd).includes("Join-Path $dir 'wire.mjs'")) {
          data = gzipSync(Buffer.from('corrupt'))
          corrupt = false
        }
        const child = execFile(process.env.ComSpec, ['/d','/c',cmd], {
          cwd:dir, env, encoding:'buffer', windowsHide:true, timeout:30000
        }, (err,stdout,stderr) => {
          if (cut) return reject(lost())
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
    assert.equal(downloads, pinned ? 2 : 1)
    if (pinned) assert.ok(sizes[1] < sizes[0] - 3000000)
    const bytes = Buffer.from([0,255,10,13,0,128,250])
    await send(target,{...open,op:'push',remote:'unit.bin'},bytes,signal,runner)
    assert.deepEqual((await send(target,{...open,op:'pull',remote:'unit.bin'},undefined,signal,runner)).data,bytes)
    const file = join(target.runnerDir,'wire.mjs')
    await writeFile(file,'preserved')
    await assert.rejects(send(target,open,null,signal),/不匹配/)
    assert.equal(await readFile(file,'utf8'),'preserved')
  })

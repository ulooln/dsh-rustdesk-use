import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { gunzipSync, gzipSync } from 'node:zlib'
import { createTransport, runnerDirectory, runtime } from '../deploy.mjs'
import { sshArgs, sshFailure } from '../transport.mjs'
import { encode, sha256 } from '../wire.mjs'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'

const base = resolve(process.env.VM_TEST_DIR || tmpdir())
const home = () => mkdtemp(join(base, 'lab-deploy-'))
const signal = new AbortController().signal
const host = { name: 'win11', port: 22011, user: 'tester', rustdeskId: '123456789',
  identityFile: join(base, 'test-key'), exchangeDir: base, serverMode: 'public' }
const open = { op: 'open', project: 'demo' }
const output = text => ({ stdout: Buffer.from(text), stderr: Buffer.alloc(0) })
const ready = () => output(Buffer.concat([Buffer.from('DSH_TOKEN S-1-5-21-1001 0 8192 0\r\n'),
  encode({ state: 'ready', os: 'Windows', hostname: 'lab' })]))
const script = cmd => Buffer.from(cmd.split(' ').at(-1), 'base64').toString('utf16le')

function frameData(frame) {
  assert.equal(frame.readUInt32LE(0),frame.length - 4)
  return gunzipSync(frame.subarray(4))
}

function singleBlock(send, emit, size) {
  let bytes
  send({ write(frame) { bytes = frameData(frame) }, end() {} })
  const reply = 'DSH_READY\r\nDSH_BYTES ' + size + '\r\nDSH_INSTALLED\r\n'
  emit(Buffer.from(reply))
  return { bytes, reply: output(reply) }
}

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
  assert.match(denied.message, /SSH 身份验证失败/)
  assert.doesNotMatch(denied.diagnostic, /tester|debug1:/)
})

test('interrupted upload rechecks the prefix, sends only the suffix or accepts a verified completed installation', async () => {
  const bytes = Buffer.from('abcdef')
  for (const complete of [false, true]) {
    let probes = 0
    const uploads = []
    const send = createTransport(base, {
      getRuntime: async () => bytes,
      run: async (t, cmd, data, sig, timeout, limit, emit) => {
        if (cmd.endsWith('-Command -')) {
          if (++probes === 1) return output('DSH_PLAN x64 user 100')
          return output(complete ? 'DSH_PLAN x64 user 000' : 'DSH_PLAN x64 user 100 3 ' + sha256(bytes.subarray(0,3)))
        }
        if (script(cmd).includes('ProcessStartInfo')) return ready()
        const block = singleBlock(data,emit,6)
        uploads.push(block.bytes.toString())
        if (uploads.length === 1) throw lost()
        return block.reply
      }
    })
    assert.equal((await send(host, open, undefined, signal)).meta.state, 'ready')
    assert.equal(probes, 2)
    assert.deepEqual(uploads,complete ? ['abcdef'] : ['abcdef','def'])
  }
})

test('a stall at 65536 bounds the send window and resumes from a verified prefix', {timeout:3000}, async () => {
  const bytes = Buffer.alloc(32768 * 12 + 37, 45)
  let probes = 0, uploads = 0
  const reports = []
  const send = createTransport(base, {
    idleMs: 40, getRuntime: async () => bytes,
    run: async (target, cmd, input, sig, timeout, limit, emit) => {
      if (cmd.endsWith('-Command -')) {
        return output('DSH_PLAN x64 user 100' + (++probes === 1 ? '' : ' 65536 ' + sha256(bytes.subarray(0,65536))))
      }
      if (typeof input !== 'function') return ready()
      assert.equal(timeout, 0)
      const resume = ++uploads === 2
      let written = resume ? 65536 : 0
      const queue = []
      input({ write: frame => queue.push(frameData(frame)), end() {} })
      assert.equal(queue.length,1)
      let reply = 'DSH_READY\r\n'
      emit(Buffer.from(reply))
      while (queue.length && (resume || written < 65536)) {
        assert.ok(queue.length <= (resume ? 2 : 4))
        const block = queue.shift()
        assert.ok(block.length <= 32768)
        assert.deepEqual(block,bytes.subarray(written,written+block.length))
        written += block.length
        const line = 'DSH_BYTES ' + written + '\r\n'
        reply += line
        emit(Buffer.from(line))
      }
      if (!resume) {
        assert.equal(written,65536)
        assert.equal(queue.length,4)
        return new Promise((resolve,reject) => sig.addEventListener('abort', () => reject(sig.reason), {once:true}))
      }
      assert.equal(written,bytes.length)
      return output(reply + 'DSH_INSTALLED\r\n')
    }
  })
  const result = await send(host,open,undefined,signal,undefined,(stage,info)=>reports.push({stage,...info}))
  assert.equal(result.meta.state,'ready')
  assert.equal(uploads,2)
  assert.equal(probes,2)
  assert.equal(reports.filter(e=>e.stage==='retry').length,1)
  assert.ok(reports.some(e=>e.offset===65536 && e.bytes===65536))
})

test('an occupied partial after an interruption keeps both failures in the diagnosis', async () => {
  let calls = 0
  const send = createTransport(base, { getRuntime: async () => Buffer.alloc(65536),
    run: async t => {
      calls++
      if (calls===1) return output('DSH_PLAN x64 user 100')
      if (calls===2) throw lost()
      throw sshFailure(t, {code:1}, Buffer.from('DSH_BUSY'))
    }
  })
  await assert.rejects(send(host,open,undefined,signal), err=>{
    assert.match(err.message,/运行时上传中断.*续传文件仍被占用/)
    assert.match(err.diagnostic,/首次尝试[\s\S]*上传 node\.exe[\s\S]*重新检查[\s\S]*DSH_BUSY/)
    return true
  })
  assert.equal(calls,3)
})

test('a busy primary uses a fixed backup, validates its prefix and fits a long Windows path', async () => {
  const bytes = Buffer.from('abcdef')
  const runnerDir = 'D:\\' + '测'.repeat(177)
  for (const length of [0,3]) {
    const events = []
    const send = createTransport(base, {getRuntime:async()=>bytes,
      run:async(t,cmd,data,sig,timeout,limit,emit)=>{
        if (cmd.endsWith('-Command -')) return output('DSH_PLAN x64 custom 100 ALT' +
          (length ? ' 3 ' + sha256(bytes.subarray(0,3)) : ''))
        if (typeof data !== 'function') return ready()
        assert.match(script(cmd),/\.alt\.part'/)
        assert.ok(cmd.length < 7900)
        const block = singleBlock(data,emit,bytes.length)
        assert.deepEqual(block.bytes,bytes.subarray(length))
        return block.reply
      }
    })
    await send({...host,runnerDir},open,undefined,signal,undefined,(stage,info)=>events.push({stage,...info}))
    assert.ok(events.some(e=>e.stage==='upload' && e.alternate && e.offset===length))
  }
})

test('direct download is opt-in, pins the architecture and hash, and sends scripts over SSH', async () => {
  const events = []
  const calls = []
  const send = createTransport(base, { getRuntime: () => assert.fail('Linux download'),
    run: async (t, cmd, data, sig, timeout, limit, emit) => {
      if (calls.length === 0) {
        calls.push('probe')
        return output('DSH_PLAN arm64 user 111')
      }
      if (cmd.endsWith('-Command -')) {
        calls.push('direct')
        assert.match(data,/https:\/\/nodejs\.org\/dist\/v24\.22\.1\/win-arm64\/node\.exe/)
        assert.match(data,/8bea91dc437fe01e7d92ef0efc6c9eaf654369aaba9b2d3e9841552ea7b95a00/)
        assert.match(data,/AllowAutoRedirect = \$false/)
        const reply = 'DSH_TOTAL 1000\r\nDSH_BYTES 750\r\nDSH_BYTES 1000\r\nDSH_VERIFY\r\nDSH_INSTALLED'
        emit(Buffer.from(reply))
        return output(reply)
      }
      if (script(cmd).includes('ProcessStartInfo')) { calls.push('launch'); return ready() }
      calls.push(/Join-Path \$dir '([a-z.]+)'/.exec(script(cmd))[1])
      return output('DSH_INSTALLED')
    }
  })
  await send({...host,runtimeSource:'windows'},open,undefined,signal,undefined,(stage,info)=>events.push({stage,...info}))
  assert.deepEqual(calls,['probe','direct','runner.mjs','wire.mjs','launch'])
  assert.ok(events.some(e=>e.stage==='windowsDownload' && e.bytes===750 && e.total===1000))
})

test('direct download integrity failure stops deployment without a silent fallback', async () => {
  let calls = 0
  const send = createTransport(base, { getRuntime: () => assert.fail('Linux download'), run: async t => {
    if (++calls===1) return output('DSH_PLAN x64 user 111')
    throw sshFailure(t,{code:1},Buffer.from('DSH_HASH'))
  } })
  await assert.rejects(send({...host,runtimeSource:'windows'},open,undefined,signal),/Windows 直接下载.*校验失败/)
  assert.equal(calls,2)
})

test('Windows direct download recovers a stalled read and checks Range, full responses and the final hash',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const dir = await home()
    const payload = Buffer.concat([Buffer.alloc(65536,11),Buffer.alloc(120003,42)])
    const pinned = 'd702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5'
    const requests = [], events = []
    let mode = 'stall'
    const server = createServer((req,res) => {
      requests.push(req.headers.range)
      if (mode === 'stall' && !req.headers.range) {
        res.writeHead(200, { 'Content-Length': payload.length })
        res.write(payload.subarray(0,65536))
        return // force a real HttpWebRequest.Read timeout
      }
      if (mode === 'whole') return res.end(payload)
      const start = mode === 'wrong' ? 65535 : 65536
      res.writeHead(206, {
        'Content-Length': payload.length - start,
        'Content-Range': 'bytes ' + start + '-' + (payload.length - 1) + '/' + payload.length
      })
      res.end(payload.subarray(start))
    })
    server.listen(0, '127.0.0.1')
    await once(server,'listening')
    t.after(() => { server.close(); server.closeAllConnections() })
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/node.exe'
    const send = createTransport(dir, { getRuntime: () => assert.fail('unexpected Linux download'),
      run(target, cmd, data, sig, timeout, limit, emit) {
        if (!cmd.endsWith('-Command -')) return ready() // never execute the fixture
        if (!data.includes('HttpWebRequest')) return output('DSH_PLAN x64 custom 100')
        const fixture = data.replace('https://nodejs.org/dist/v24.22.1/win-x64/node.exe',endpoint)
          .replace(pinned,sha256(payload)).replace('ReadWriteTimeout = 30000','ReadWriteTimeout = 600')
        assert.ok(fixture.includes(endpoint) && !fixture.includes('nodejs.org'))
        return new Promise((resolve,reject) => {
          const child = execFile(process.env.ComSpec,['/d','/c',cmd],{
            cwd: dir, windowsHide:true, encoding:'buffer', timeout:12000, signal:sig
          },(err,stdout,stderr) => err ? reject(sshFailure(target,err,stderr,stdout)) : resolve({stdout,stderr}))
          child.stdout.on('data',emit)
          child.stdin.on('error',()=>{})
          child.stdin.end(fixture)
        })
      }
    })
    const connect = runnerDir => send({...host,runnerDir,runtimeSource:'windows'},open,undefined,signal,
      undefined,(stage,info)=>events.push({stage,...info}))
    await connect(dir)
    assert.deepEqual(requests,[undefined,'bytes=65536-'])
    assert.ok(events.some(e=>e.attempt===1 && e.offset===65536))
    assert.deepEqual(await readFile(join(dir,'node.exe')),payload)
    const saved = await home(), partial = join(saved,'.dsh-download-' + pinned.slice(0,16) + '.part')
    await writeFile(partial,payload.subarray(0,65536))
    mode = 'wrong'
    await assert.rejects(connect(saved),/不匹配的续传范围/)
    assert.deepEqual(await readFile(partial),payload.subarray(0,65536))
    mode = 'whole'
    await connect(saved)
    assert.ok(events.some(e=>e.full))
    assert.deepEqual(await readFile(join(saved,'node.exe')),payload)
    assert.deepEqual(requests.slice(2),['bytes=65536-','bytes=65536-'])
    const corrupt = await home(), partName = '.dsh-download-' + pinned.slice(0,16) + '.part'
    const unexpected = Buffer.alloc(65536,99)
    await writeFile(join(corrupt,partName),unexpected)
    await assert.rejects(connect(corrupt),/校验失败/)
    assert.deepEqual(await readFile(join(corrupt,partName)),unexpected)
    assert.deepEqual(await readdir(corrupt),[partName])
    // A disconnect after the last write can leave a complete, uninstalled file.
    const complete = await home()
    await writeFile(join(complete,partName),payload)
    const before = requests.length
    await connect(complete)
    assert.equal(requests.length,before)
    assert.deepEqual(await readFile(join(complete,'node.exe')),payload)
  })

test('direct read retries are bounded and cancellation during backoff stops the next request', async () => {
  for (const cancel of [true,false]) {
    const ctrl = new AbortController()
    let calls = 0
    const send = createTransport(base,{run:async (t,cmd,data,sig,timeout,limit,emit)=>{
      if (++calls===1) return output('DSH_PLAN x64 user 100')
      emit(Buffer.from('DSH_TOTAL 90000\r\nDSH_BYTES 65536\r\n'))
      throw sshFailure(t,{code:1},Buffer.from('DSH_READ timeout'))
    }})
    await assert.rejects(send({...host,runtimeSource:'windows'},open,undefined,ctrl.signal,undefined,(_,info)=>{
      if (cancel && info?.attempt===1) ctrl.abort()
    }),err=>{
      if (cancel) return err.name==='AbortError'
      assert.match(err.message,/Windows 直接下载中断/)
      assert.match(err.diagnostic,/65536 \/ 90000 字节，已自动重试 3 次/)
      return true
    })
    assert.equal(calls,cancel?2:5)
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
    await assert.rejects(send(host, {op,project:'demo'}, undefined, signal, {path:'D:\\DshVM',tokenStamp:'S-1-5-21-1001 0 8192 0'}),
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
  for (const plan of ['DSH_PLAN x86 user 111','DSH_PLAN x64 custom 111','DSH_PLAN x64 legacy 111',
    'DSH_PLAN x64 user 000 ALT','DSH_PLAN x64 user 100 ALT2','banner\nDSH_PLAN x64 user 111']) {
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
      run: async (t, cmd, data, sig, timeout, limit, emit) => {
        if (cmd.endsWith('-Command -')) return output('DSH_PLAN ' + plan)
        const code = script(cmd)
        if (code.includes('DSH_INSTALLED')) {
          const name = /Join-Path \$dir '([a-z.]+)'/.exec(code)[1]
          sent.push(name)
          const expected = name === 'node.exe' ? Buffer.from('sample') : await readFile(new URL('../' + name, import.meta.url))
          if (name === 'node.exe') {
            const block = singleBlock(data,emit,expected.length)
            assert.deepEqual(block.bytes,expected)
            return block.reply
          }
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
  const vm = createWorkspace(dir, { workspaceRegistry: registry(['a']),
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
  const vm = createWorkspace(dir, { workspaceRegistry: registry(['a']),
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
      run: (t, cmd, data, signal, timeout, limit, emit) => new Promise((resolve, reject) => {
        // Only the pinned runtime has a resumable filename known to the probe.
        const node = typeof data === 'function'
        if (node) sizes.push(0)
        const cut = node && pinned && sizes.length === 1
        if (corrupt && cmd.includes('-EncodedCommand ') && script(cmd).includes("Join-Path $dir 'wire.mjs'")) {
          data = gzipSync(Buffer.from('corrupt'))
          corrupt = false
        }
        const child = execFile(process.env.ComSpec, ['/d','/c',cmd], {
          // The runtime stream has its own idle watchdog. A slow but advancing
          // 90 MiB transfer can exceed one minute on a shared Windows runner.
          cwd:dir, env, encoding:'buffer', windowsHide:true, timeout:node ? 180000 : 60000, signal
        }, (err,stdout,stderr) => {
          if (cut) return reject(lost())
          if (err) return reject(sshFailure(t,err,stderr))
          resolve({stdout,stderr})
        })
        child.stdin.on('error', () => {})
        if (emit) child.stdout.on('data',emit)
        if (node) {
          data({
            get writableEnded() { return child.stdin.writableEnded },
            write(frame) {
              if (child.stdin.writableEnded) return
              sizes[sizes.length - 1] += gunzipSync(frame.subarray(4)).length
              if (cut && sizes[0] > 4_000_000) child.stdin.end(frame.subarray(0, 12))
              else child.stdin.write(frame)
            },
            end() { child.stdin.end() }
          })
        } else child.stdin.end(data)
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
    if (pinned) assert.equal(sizes[1],binary.length - sizes[0] + 32768)
    const bytes = Buffer.from([0,255,10,13,0,128,250])
    await send(target,{...open,op:'push',remote:'unit.bin'},bytes,signal,runner)
    assert.deepEqual((await send(target,{...open,op:'pull',remote:'unit.bin'},undefined,signal,runner)).data,bytes)
    const file = join(target.runnerDir,'wire.mjs')
    await writeFile(file,'preserved')
    await assert.rejects(send(target,open,null,signal),/不匹配/)
    assert.equal(await readFile(file,'utf8'),'preserved')
  })

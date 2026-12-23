import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, copyFile, readFile, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { sandboxFiles, desktopSandbox } from '../sandbox.mjs'
import { createTransport } from '../deploy.mjs'
import { sshFailure } from '../transport.mjs'
import { sha256 } from '../wire.mjs'

const signal = new AbortController().signal
const base = resolve(process.env.VM_TEST_DIR || tmpdir())
const home = () => mkdtemp(join(base, 'lab-acl-'))
const offline = process.env.VM_TEST_KOFFI_DIR
const archive = arch => readFile(join(offline, 'koromix-koffi-win32-' + arch + '-3.1.1.tgz'))

test('an unsupported architecture, wrong digest or missing component cannot start ordinary exec', async () => {
  const dir = await home()
  await assert.rejects(sandboxFiles(dir, 'x86', signal), /ARM64/)
  let calls = 0
  const send = createTransport(dir, {
    download: async () => new Response('tampered'),
    run: async (_, cmd) => {
      calls++
      const script = Buffer.from(cmd.split(' ').at(-1),'base64').toString('utf16le')
      assert.doesNotMatch(script, /ProcessStartInfo/)
      return { stdout: Buffer.from('0\r\n1\r\n0\r\n') }
    }
  })
  await assert.rejects(send({}, {op:'workspaceExec',project:'demo',arch:'x64'},undefined,signal,
    {path:'C:\\Tools'}), err => err.beforeLaunch && /校验失败/.test(err.message))
  assert.equal(calls,1)
})

test('verified native archives for x64 and arm64 can be used offline', { skip: !offline }, async () => {
  const dir = await home()
  for (const arch of ['x64','arm64']) {
    const [, native] = await sandboxFiles(dir, arch, signal, async url => {
      assert.equal(url, 'https://registry.npmjs.org/@koromix/koffi-win32-' + arch + '/-/koffi-win32-' + arch + '-3.1.1.tgz')
      return new Response(await archive(arch))
    })
    assert.equal(sha256(await native.load()),native.digest)
    const [, cached] = await sandboxFiles(dir,arch,signal,async () => assert.fail('already cached'))
    assert.equal(sha256(await cached.load()),native.digest)
    await writeFile(join(dir,'bin',native.file),'other')
    await assert.rejects(cached.load(),/缓存校验失败/)
  }
})

test('real Windows ACL confines the existing runner and child PowerShell, detects tampering and never replays',
  { skip: process.platform !== 'win32' || !offline }, async () => {
    const dir = await home()
    const path = join(dir,'运行器 with spaces')
    await mkdir(path)
    await copyFile(process.execPath,join(path,'node.exe'))
    for (const file of ['runner.mjs','wire.mjs'])
      await copyFile(new URL('../'+file,import.meta.url),join(path,file))
    const project = 'demo'
    const root = join(dir,'DshVM','work',project)
    await mkdir(root,{recursive:true})
    const send = createTransport(dir, {
      download:async () => new Response(await archive(process.arch)),
      run: (t, cmd, data, signal) => new Promise((resolve, reject) => {
        const child = execFile(process.env.ComSpec,['/d','/c',cmd],{
          cwd:dir, env:{ ...process.env, USERPROFILE:dir, HOME:dir }, windowsHide:true, encoding:'buffer', signal, timeout:30000
        }, (err, stdout, stderr) => {
          if (err) return reject(sshFailure(t,err,stderr,stdout))
          resolve({stdout,stderr})
        })
        child.stdin.on('error',()=>{})
        child.stdin.end(data)
      })
    })
    const runner = { path }
    const run = async (job, command) => {
      try {
        const res = await send({}, {op:'workspaceExec',project,job,arch:process.arch,seconds:10,command},undefined,signal,runner)
        return res.meta
      } catch (err) {
        if (err.diagnostic) err.message += '\n' + err.diagnostic
        throw err
      }
    }
    const ok = await run('one',"Set-Content -LiteralPath .\\ok.txt -Value 'inside'; Write-Output 'ok'")
    assert.equal(ok.exitCode,0,JSON.stringify(ok))
    assert.equal(await desktopSandbox(path),join(path,'windows-acl-ed8a775ed6f36afb.mjs'))
    assert.match(await readFile(join(root,'ok.txt'),'utf8'),/inside/)
    const processResult = await run('native',"cmd.exe /d /c echo child")
    assert.equal(processResult.exitCode,0,JSON.stringify(processResult))
    assert.match(processResult.stdout.text,/child/)
    const denied = await run('two',"Set-Content -LiteralPath ..\\refused.txt -Value 'outside'")
    assert.notEqual(denied.exitCode,0,JSON.stringify(denied))
    await assert.rejects(readFile(join(root,'..','refused.txt')), {code:'ENOENT'})
    assert.equal((await send({}, {op:'status',project,job:'two'},undefined,signal,runner)).meta.exitCode,denied.exitCode)
    const old = await readFile(join(path,'runner.mjs'))
    await writeFile(join(path,'runner.mjs'),'// Simulate an older installed runner')
    const legacy = await send({}, {op:'workspaceExec',project,job:'upgrade',arch:process.arch,seconds:10,command:'Get-Date'},
      undefined,signal,{path,legacyRunner:true})
    assert.equal(legacy.meta.exitCode,0,JSON.stringify(legacy.meta))
    assert.equal(await readFile(join(path,'runner.mjs'),'utf8'),'// Simulate an older installed runner')
    await writeFile(join(path,'runner.mjs'),old)
    const sidecar = (await readdir(path)).find(s=>s.endsWith('.node'))
    await writeFile(join(path,sidecar),'changed')
    assert.equal(await desktopSandbox(path),undefined)
    await assert.rejects(run('three',"Set-Content .\\unsafe.txt 'bad'"),/沙箱执行失败/)
    await assert.rejects(readFile(join(root,'unsafe.txt')), {code:'ENOENT'})
  })

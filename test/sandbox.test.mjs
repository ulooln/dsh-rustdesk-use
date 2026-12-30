import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, copyFile, readFile, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { sandboxFiles, desktopSandbox, prepareDesktopSandbox } from '../sandbox.mjs'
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
    {path:'C:\\Tools',tokenStamp:'S-1-5-21-1001 0 8192 0'}), err => err.beforeLaunch && /校验失败/.test(err.message))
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
    const {runner,meta}=await send({runnerDir:path},{op:'open',project},undefined,signal)
    assert.ok(['high','medium','system','low'].includes(meta.integrity))
    assert.equal(typeof meta.elevated,'boolean')
    assert.ok(Number.isInteger(meta.sessionId))
    assert.ok(!JSON.stringify(runner).includes('S-1-'))
    await assert.rejects(send({},{op:'exec',project,job:'stale',seconds:10,command:'Set-Content changed.txt bad'},
      undefined,signal,{path,tokenStamp:'S-1-5-21-999 0 12288 1'}),e=>e.tokenChanged && e.beforeLaunch)
    await assert.rejects(readFile(join(root,'changed.txt')),{code:'ENOENT'})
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
      undefined,signal,{path,legacyRunner:true,tokenStamp:runner.tokenStamp})
    assert.equal(legacy.meta.exitCode,0,JSON.stringify(legacy.meta))
    assert.equal(await readFile(join(path,'runner.mjs'),'utf8'),'// Simulate an older installed runner')
    await writeFile(join(path,'runner.mjs'),old)
    const sidecar = (await readdir(path)).find(s=>s.endsWith('.node'))
    await writeFile(join(path,sidecar),'changed')
    assert.equal(await desktopSandbox(path),undefined)
    await assert.rejects(run('three',"Set-Content .\\unsafe.txt 'bad'"),/沙箱执行失败/)
    await assert.rejects(readFile(join(root,'unsafe.txt')), {code:'ENOENT'})
  })

test('desktop startup provisions verified Koffi locally and preserves an existing conflict', {skip:!offline}, async()=>{
  for (const arch of ['x64','arm64']) {
    const dir=await home()
    const file=join(dir,'koffi-3.1.1-'+arch+'.node')
    const acl=join(dir,'windows-acl-ed8a775ed6f36afb.mjs')
    const download=async(url,options)=>{
      assert.equal(options.redirect,'error')
      assert.equal(url,'https://registry.npmjs.org/@koromix/koffi-win32-'+arch+'/-/koffi-win32-'+arch+'-3.1.1.tgz')
      return new Response(await archive(arch))
    }
    const reuse=async()=>assert.fail('download should not run')
    await copyFile(new URL('../vendor/windows-acl.mjs',import.meta.url),acl)
    assert.match(await prepareDesktopSandbox(dir,{arch,download:async()=>new Response('bad')}),/校验失败/)
    await assert.rejects(readFile(file),{code:'ENOENT'})
    assert.match(await prepareDesktopSandbox(dir,{arch,download:async()=>{throw new Error('offline')}}),/Windows 网络/)
    const stages=[]
    assert.equal(await prepareDesktopSandbox(dir,{arch,download,report:name=>stages.push(name)}),undefined)
    assert.deepEqual(stages,['安装目录','沙箱脚本校验','本地 Koffi 校验','Koffi 下载','压缩包校验','Koffi 解压','原生库校验','Koffi 安装','安装后复核'])
    assert.equal(await desktopSandbox(dir,arch),acl)
    stages.length=0
    assert.equal(await prepareDesktopSandbox(dir,{arch,download:reuse,report:name=>stages.push(name)}),undefined)
    assert.deepEqual(stages,['安装目录','沙箱脚本校验','本地 Koffi 校验'])
    await writeFile(file,'conflict')
    assert.match(await prepareDesktopSandbox(dir,{arch,download:reuse}),/保留/)
    assert.equal(await readFile(file,'utf8'),'conflict')
    assert.equal(await desktopSandbox(dir,arch),undefined)
    assert.equal((await readdir(dir)).length,2)
  }
})

test('sandbox diagnostics separate download, integrity and local conflicts without exposing private details',async()=>{
  const dir=await home()
  const file=join(dir,'koffi-3.1.1-x64.node')
  await copyFile(new URL('../vendor/windows-acl.mjs',import.meta.url),join(dir,'windows-acl-ed8a775ed6f36afb.mjs'))
  for(const [download,stage,why] of [
    [async()=>new Response('private',{status:503}),'Koffi 下载',/HTTP 503/],
    [async()=>{throw new DOMException('private','TimeoutError')},'Koffi 下载',/超时/],
    [async()=>{throw Object.assign(Error('private'),{cause:{code:'ENOTFOUND'}})},'Koffi 下载',/ENOTFOUND/],
    [async()=>new Response(Buffer.alloc(1000001)),'Koffi 下载',/大小限制/],
    [async()=>new Response('private'),'压缩包校验',/SHA-256 校验失败/]
  ]){
    const stages=[]
    const reason=await prepareDesktopSandbox(dir,{arch:'x64',download,report:m=>stages.push(m)})
    assert.equal(stages.at(-1),stage)
    assert.match(reason,why)
    assert.doesNotMatch(reason,/private/)
    await assert.rejects(readFile(file),{code:'ENOENT'})
  }
  await writeFile(file,'private')
  const problem=await prepareDesktopSandbox(dir,{arch:'x64',download:async()=>assert.fail('unexpected download')})
  assert.match(problem,/koffi-3\.1\.1-x64\.node.*已保留/)
  assert.equal(await readFile(file,'utf8'),'private')
  await assert.rejects(prepareDesktopSandbox(dir,{signal:AbortSignal.abort()}),{name:'AbortError'})
})

test('desktop sandbox preparation fails closed without a trusted local ACL module',async()=>{
  const dir=await home()
  const download=async()=>assert.fail('download should not run')
  assert.match(await prepareDesktopSandbox(dir,{arch:'x86',download}),/ARM64/)
  assert.match(await prepareDesktopSandbox(dir,{arch:'x64',download}),/读取/)
  await writeFile(join(dir,'windows-acl-ed8a775ed6f36afb.mjs'),'wrong')
  assert.match(await prepareDesktopSandbox(dir,{arch:'x64',download}),/校验失败/)
})

test('installed desktop components enforce workspace boundaries in a real PowerShell child',
  {skip: process.platform!=='win32' || !offline},async()=>{
    const base=await home(), dir=join(base,'DshDesktop')
    await mkdir(dir)
    for (const file of ['sandbox.mjs','runner.mjs','wire.mjs','desktop-helper.mjs'])
      await copyFile(new URL('../'+file,import.meta.url),join(dir,file))
    await copyFile(new URL('../vendor/windows-acl.mjs',import.meta.url),join(dir,'windows-acl-ed8a775ed6f36afb.mjs'))
    const error=await prepareDesktopSandbox(dir,{download:async()=>new Response(await archive(process.arch))})
    assert.equal(error,undefined)
    // Supply the same argv[1] and installed module directory as the desktop
    // helper, without opening a pairing port or attaching to the user's desktop.
    const script=[
      "import {desktopSandbox} from './sandbox.mjs'",
      "import {handle} from './runner.mjs'",
      "import {receive} from './wire.mjs'",
      "const dir=process.cwd(), project='demo', base=process.argv[2]",
      "await handle({meta:{project,op:'open'}},base)",
      "for(const [job,command] of [['one',\"Set-Content .\\\\ok.txt 'inside'\"],['two',\"Set-Content ..\\\\outside.txt 'bad'\"]]) {",
      "  const acl=await desktopSandbox(dir)",
      "  const packet=await handle({meta:{project,op:'workspaceExec',job,command,seconds:10}},base,acl)",
      "  const {meta}=await receive([packet])",
      "  if(meta.state!=='finished') throw new Error(JSON.stringify(meta))",
      "  console.log(meta.exitCode)",
      "}"
    ].join('\n')
    const {stdout}=await promisify(execFile)(process.execPath,
      ['--input-type=module','-e',script,join(dir,'desktop-helper.mjs'),base],
      {cwd:dir,windowsHide:true,timeout:35000})
    const [inside,outside]=stdout.trim().split(/\s+/).map(Number)
    assert.equal(inside,0)
    assert.ok(outside>0)
    const work=join(base,'DshVM','work')
    assert.match(await readFile(join(work,'demo','ok.txt'),'utf8'),/inside/)
    await assert.rejects(readFile(join(work,'outside.txt')),{code:'ENOENT'})
  })

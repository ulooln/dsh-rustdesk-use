import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, copyFile, readFile, writeFile, unlink, readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { prepareDesktop } from '../deploy.mjs'
import { createWorkspace } from '../workspace.mjs'
import { sha256 } from '../wire.mjs'
import { registry } from './registry.mjs'

const signal = new AbortController().signal
const home = () => mkdtemp(join(resolve(process.env.VM_TEST_DIR || tmpdir()),'lab-setup-'))
const profile = { name:'lab', port:22011, user:'tester', rustdeskId:'123456789',
  identityFile:resolve('key'),exchangeDir:resolve('.') }
const machine = {state:'ready',os:'Windows',hostname:'WIN',arch:'x64',root:'C:\\Users\\tester\\DshVM\\work\\demo'}
const runner = {path:'%USERPROFILE%\\DshVM\\runtime'}

test('only the trusted installer path is returned and invalid probe replies never trigger a write',async()=>{
  for (const bad of ['DSH_SETUP OK 1 1 '+Buffer.from('X:\\other.exe').toString('base64'),'DSH_SETUP UNKNOWN']) {
    let calls=0
    await assert.rejects(prepareDesktop(profile,runner,machine,signal,async(t,cmd,input)=>{
      calls++
      assert.ok(cmd.endsWith('-Command -'))
      assert.match(input.toString(),/\$bundle = ''/)
      return {stdout:Buffer.from(bad)}
    }),/校验|路径/)
    assert.equal(calls,1)
  }
  const stop=new AbortController()
  let calls=0
  await assert.rejects(prepareDesktop(profile,runner,machine,stop.signal,async()=>{
    calls++
    stop.abort()
    return {stdout:Buffer.from('DSH_SETUP MISSING')}
  }),{name:'AbortError'})
  assert.equal(calls,1)
})

test('native SSH payload stages a private read-only installer, reuses it and protects conflicts',
  {skip:process.platform!=='win32',timeout:90000},async()=>{
    const dir=await home()
    const root=join(dir,'DshVM','work','demo')
    const source=join(dir,'运行器 目录')
    await mkdir(root,{recursive:true})
    await mkdir(source)
    const runtime=join(source,'node.exe')
    await writeFile(runtime,'existing unpinned runtime')
    const env={...process.env,USERPROFILE:dir,HOME:dir}
    const calls=[]
    async function run(t,cmd,input) {
      calls.push(input.length)
      return new Promise((resolve,reject)=>{
        const child=execFile(process.env.ComSpec,['/d','/c',cmd],{cwd:dir,env,windowsHide:true,encoding:'buffer',timeout:30000},
          (err,stdout,stderr)=>err?reject(new Error(stderr.toString().slice(-600)+' '+stdout.toString().slice(-120))):resolve({stdout}))
        child.stdin.on('error',()=>{})
        child.stdin.end(input)
      })
    }
    const setup=()=>prepareDesktop(profile,{path:source},{...machine,root},signal,run)
    const first=await setup()
    assert.equal(first.runtime,false)
    assert.equal(first.installed,true)
    assert.equal(calls.length,2)
    assert.ok(calls[1]>calls[0])
    const folder=dirname(first.path)
    assert.equal(dirname(folder),join(dir,'DshVM'))
    const expected=['desktop-helper.mjs','desktop-channel.mjs','desktop-setup.ps1','LICENSE',
      'Install-Desktop.cmd','Remove-Desktop.cmd','runner.mjs','wire.mjs']
    assert.deepEqual((await readdir(folder)).sort(),expected.sort())
    const ps=await readFile(join(folder,'desktop-setup.ps1'))
    assert.deepEqual(ps,await readFile(new URL('../desktop-setup.ps1',import.meta.url)))
    assert.equal(ps.subarray(0,3).toString('hex'),'efbbbf')
    assert.ok((await readFile(first.path,'utf8')).includes('\r\n'))
    const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '$a=[IO.Directory]::GetAccessControl($env:TEST_ACL); $a.GetSecurityDescriptorSddlForm("Access")'],
      {env:{...env,TEST_ACL:folder},windowsHide:true})
    assert.match(stdout,/D:P/)
    assert.match(stdout,/\(A;OICI;0x1200a9;;;IU\)/)
    assert.doesNotMatch(stdout,/;;;WD\)|;;;BU\)/)
    const stamp=(await stat(first.path)).mtimeMs
    const next=await setup()
    assert.equal(next.installed,false)
    assert.equal(next.path,first.path)
    assert.equal(calls.length,3)
    assert.equal((await stat(first.path)).mtimeMs,stamp)
    const digest=sha256(await readFile(process.execPath))
    if (digest==='d702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5') {
      await copyFile(process.execPath,runtime)
      assert.equal((await setup()).runtime,true)
      assert.equal(sha256(await readFile(join(folder,'node.exe'))),digest)
    }
    await unlink(join(folder,'wire.mjs'))
    assert.equal((await setup()).installed,true)
    assert.equal((await stat(first.path)).mtimeMs,stamp)
    await writeFile(join(folder,'wire.mjs'),'preserved')
    await assert.rejects(setup(),/DSH_SETUP_CONFLICT/)
    assert.equal(await readFile(join(folder,'wire.mjs'),'utf8'),'preserved')
  })

test('a verified connection stages the helper separately, retries only from the sidebar and respects opt-out',async t=>{
  const dir=await home()
  const sessions=new Map([['a',{id:'a',header:{}}]])
  let checks=0, opens=0, fail=true
  const vm=createWorkspace(dir,{sessions,workspaceRegistry:registry(['a']),
    policyOf:()=>({policy:'never',preset:'danger-full-access',sandbox:'danger-full-access'}),
    async send(t,meta) {
      opens++
      assert.equal(meta.op,'open')
      return {meta:machine,runner}
    },
    async prepareDesktop(t,r,m) {
      assert.equal(m,machine)
      assert.equal(r,runner)
      checks++
      if(fail)throw new Error('DSH_SETUP_CONFLICT')
      return {state:'ready',path:'installer',installed:true}
    }
  })
  t.after(()=>vm.dispose())
  const ui=(action,args={})=>vm.ui({sessionId:'a',action,expectedWorkspaceId:'workspace-0',...args},signal)
  const connect=()=>ui('connect',{name:'lab',project:'demo'})
  await ui('save',{host:profile})
  const initial=(await connect()).active
  assert.equal(initial.execution,'ssh')
  assert.equal(initial.helperSetup.state,'error')
  assert.match(initial.helperSetup.message,/冲突/)
  assert.equal(initial.access.granted,false)
  const status=await vm.tool('status',{},{agent:{session:sessions.get('a')},signal},{})
  assert.equal(status.helperSetup,undefined)
  await assert.rejects(ui('prepareDesktop',{revision:'stale'}),/刷新/)
  fail=false
  const after=(await ui('prepareDesktop',{revision:initial.access.revision})).active
  assert.equal(after.helperSetup.state,'ready')
  assert.equal(checks,2)
  assert.equal(opens,1)
  await ui('disconnect')
  await ui('save',{host:{...profile,desktopSetup:false}})
  assert.equal((await connect()).active.helperSetup,undefined)
  assert.equal(checks,2)
  assert.equal(opens,2)
})

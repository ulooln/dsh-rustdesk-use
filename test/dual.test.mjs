import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'
import { sha256, encode } from '../wire.mjs'
import { request } from '../transport.mjs'
import { createTransport } from '../deploy.mjs'

const signal = new AbortController().signal
const command = 'Get-Date'
const code = 'e'.repeat(32)
const full = {policy:'never',preset:'danger-full-access',sandbox:'danger-full-access'}
const ask = {policy:'ask',preset:'workspace-write',sandbox:'workspace-write'}

async function fixture(t,{high=true,separate=false,policy=full}={}) {
  const dir = await mkdtemp(join(resolve(process.env.VM_TEST_DIR || tmpdir()),'dual-'))
  const host = {name:'test',user:'tester',rustdeskId:'123456789',port:22011,
    identityFile:join(dir,'key'),exchangeDir:dir}
  const calls=[],prompts=[]
  const sessions=new Map(['main','side','limited'].map(id=>[id,{id,header:{}}]))
  const stop=new AbortController()
  const machine={os:'Windows',hostname:'lab',root:'C:\\Users\\tester\\DshVM\\work\\demo',
    sessionId:0,elevated:high,integrity:high?'high':'medium'}
  function dispatch(channel,m,data) {
    calls.push([channel,m.op])
    if (m.op==='push') return {meta:{state:'uploaded',fileSha256:sha256(data)}}
    if (m.op==='pull') return {meta:{state:'downloaded',file:m.remote},data:Buffer.from(channel)}
    return {meta:{state:'finished',job:m.job,exitCode:0}}
  }
  const vm=createWorkspace(dir,{
    workspaceRegistry:registry([...sessions.keys()]),sessions,
    policyOf:s=>s.id==='limited'?ask:policy,
    computerUse:({send,action})=>send(action),
    async pair(t,p,secret) {
      assert.equal(secret,code)
      return {signal:stop.signal,close:()=>stop.abort(),machine:{...machine,user:separate?'other':t.user,
        root:separate?'D:\\other':machine.root,sessionId:1,integrity:'medium',elevated:false,
        computerUse:true,workspaceExec:true},request:async(m,data)=>dispatch('desktop',m,data)}
    },
    async send(t,m,data) {
      if(m.op==='open')return {meta:{...machine,state:'ready'}}
      if(m.command==='stale')throw Object.assign(new Error('token changed'),{tokenChanged:true,beforeLaunch:true})
      return dispatch('ssh',m,data)
    }
  })
  t.after(()=>vm.dispose())
  const ui=(action,params={})=>vm.ui({action,sessionId:'main',expectedWorkspaceId:'workspace-0',...params},signal)
  const change=async(action,params)=>ui(action,{scope:'workspace',revision:(await ui('list')).active.access.revision,...params})
  const access=(setting,params)=>change('access',{setting,...params})
  const mode=(mode,params)=>change('execution',{mode,...params})
  const tool=(op,args={},id='side',answer='rejected')=>vm.tool(op,args,{signal,agent:{session:sessions.get(id)}},{
    request:async r=>{prompts.push(r);return answer}
  })
  await ui('save',{host})
  await ui('connect',{name:host.name,project:'demo'})
  return {ui,access,tool,mode,calls,prompts,stop}
}

test('dual keeps desktop as default, names SSH explicitly and routes job queries without replay',async t=>{
  const {calls,mode,tool,access,stop}=await fixture(t,{high:false,separate:true})
  assert.equal((await tool('ssh_exec',{command})).reason,'dual_required')
  assert.equal((await tool('read',{path:'test',channel:'desktop'})).reason,'desktop_required')
  await mode('full',{code})
  await access('grant')
  await mode('dual',{reuse:true})
  assert.equal((await tool('status')).access.granted,false)
  await access('grant')
  const status=await tool('status')
  assert.equal(status.mode,'dual')
  assert.equal(status.desktop.sharedWorkspace,false)
  assert.equal(status.channels.ssh.user,'tester')
  assert.equal(status.channels.desktop.user,'other')
  const a=await tool('exec',{command}),b=await tool('ssh_exec',{command})
  assert.equal(a.channel,'desktop')
  assert.equal(b.channel,'ssh')
  assert.equal(b.sessionId,0)
  assert.equal((await tool('process',{job:b.job})).channel,'ssh')
  assert.equal((await tool('status',{job:a.job})).channel,'desktop')
  assert.deepEqual((await tool('process')).jobs.map(j=>j.channel),['ssh','desktop'])
  assert.equal((await tool('read',{path:'test'})).content,'desktop')
  assert.equal((await tool('read',{path:'test',channel:'ssh'})).content,'ssh')
  await tool('computer_use',{method:'getApps'})
  assert.equal((await tool('ssh_exec',{interactive:true,command})).executed,false)
  await assert.rejects(tool('exec',{channel:'ssh',command}),/文件工具/)
  assert.deepEqual(calls,[['desktop','exec'],['ssh','exec'],['ssh','status'],['desktop','status'],
    ['desktop','pull'],['ssh','pull'],['desktop','computer_use']])
  stop.abort()
  assert.equal((await tool('exec',{command})).reason,'desktop_disconnected')
  await assert.rejects(tool('ssh_exec',{command}),/never/)
  await access('grant')
  assert.equal((await tool('ssh_exec',{command})).channel,'ssh')
  assert.equal((await tool('process',{job:a.job})).reason,'desktop_disconnected')
  assert.equal((await tool('process',{job:b.job})).channel,'ssh')
})

test('high SSH access has a separate five-second, session-bound review and revocable workspace grant',async t=>{
  const {access,mode,tool,ui,calls}=await fixture(t)
  await access('grant')
  await assert.rejects(tool('exec',{command}),/高权限 SSH/)
  await mode('dual',{code})
  await access('grant')
  const s=await tool('status')
  assert.equal(s.desktop.sharedWorkspace,true)
  assert.equal(s.channels.ssh.integrity,'high')
  assert.equal(s.channels.desktop.integrity,'medium')
  assert.equal(s.channels.ssh.access,'high_grant_required')
  assert.equal((await tool('exec',{command})).channel,'desktop')
  await assert.rejects(tool('ssh_exec',{command}),/高权限 SSH/)
  await assert.rejects(tool('read',{path:'a',channel:'ssh'}),/高权限 SSH/)
  await assert.rejects(access('grantHigh'),/变化/)
  const {highReview:{confirmation}}=await access('reviewHigh')
  assert.ok(!JSON.stringify(await ui('list')).includes(confirmation))
  await assert.rejects(access('grantHigh',{confirmation}),/五秒/)
  await assert.rejects(access('grantHigh',{confirmation,sessionId:'side'}),/变化/)
  await delay(5020)
  await access('grantHigh',{confirmation})
  assert.equal((await tool('status')).access.highGranted,true)
  assert.equal((await tool('ssh_exec',{command})).elevated,true)
  await assert.rejects(tool('ssh_exec',{command},'limited'),/未批准/)
  await access('revokeHigh')
  assert.equal((await tool('status')).access.granted,true)
  await assert.rejects(access('grantHigh',{confirmation}),/变化/)
  await assert.rejects(tool('ssh_exec',{command}),/高权限 SSH/)
  assert.deepEqual(calls,[['desktop','exec'],['ssh','exec']])
})

test('workspace approval never covers high SSH, including file and job calls',async t=>{
  const {mode,tool,access,calls,prompts}=await fixture(t,{policy:ask})
  await mode('dual',{code})
  await access('workspace')
  await tool('exec',{command})
  await assert.rejects(tool('ssh_exec',{command}),/未批准/)
  assert.match(prompts.at(-1).reason,/高权限 SSH/)
  assert.equal(prompts.at(-1).toolName,'vm_ssh_exec')
  const job=await tool('ssh_exec',{command},'main','allowed-once')
  await assert.rejects(tool('status',{job:job.job}),/未批准/)
  await assert.rejects(tool('write',{path:'test',content:'a',channel:'ssh'}),/未批准/)
  assert.deepEqual(calls,[['desktop','workspaceExec'],['ssh','workspaceExec']])
  await mode('full',{reuse:true})
  assert.equal((await tool('process',{job:job.job})).reason,'ssh_disabled')
  assert.equal((await tool('ssh_exec',{command})).reason,'dual_required')
  await assert.rejects(access('reviewHigh'),/没有可授权/)
})

test('a changed SSH token detaches both channels and a deliberate desktop change pauses both',async t=>{
  const {mode,tool,ui,access,stop}=await fixture(t,{high:false})
  await mode('dual',{code})
  await access('grant')
  await assert.rejects(tool('ssh_exec',{command:'stale'}),/token changed/)
  assert.ok(stop.signal.aborted)
  assert.equal((await ui('list')).active,null)
  const second=await fixture(t,{high:false})
  await second.mode('dual',{code})
  await second.mode('replace')
  assert.equal((await second.tool('ssh_exec',{command})).executed,false)
  assert.equal((await second.tool('exec',{command})).executed,false)
})

test('checked sandbox commands fit a long Unicode runner path and legacy helper names',async()=>{
  const dir=await mkdtemp(join(resolve(process.env.VM_TEST_DIR || tmpdir()),'dual-path-'))
  const path='C:\\'+'测'.repeat(177)
  const runner={path,tokenStamp:'S-1-5-21-1234567890-1234567890-1234567890-1000 0 12288 1',legacyRunner:true}
  const send=createTransport(dir,{run:async(_,cmd)=>{
    assert.ok(cmd.length<7900)
    const script=Buffer.from(cmd.split(' ').at(-1),'base64').toString('utf16le')
    if (!script.includes('ProcessStartInfo')) return {stdout:Buffer.from('0\n0\n0\n')}
    assert.ok(script.includes(runner.tokenStamp))
    assert.ok(script.includes(path))
    return {stdout:encode({state:'finished'})}
  }})
  const meta={op:'workspaceExec',project:'a'.repeat(48),arch:'x64'}
  assert.equal((await send({},meta,undefined,signal,runner)).meta.state,'finished')
})

test('the SSH launch stamp decodes the mandatory label and preserves the binary response',async()=>{
  for(const [rid,admin,level] of [[8192,0,'medium'],[12288,1,'high'],[16384,1,'system']]){
    const stdout=Buffer.concat([Buffer.from('DSH_TOKEN S-1-5-21-1001 0 '+rid+' '+admin+'\r\n'),encode({state:'ready'})])
    const {meta}=await request({},{op:'open'},undefined,signal,'mock',async()=>({stdout}))
    assert.equal(meta.integrity,level)
    assert.equal(meta.elevated,!!admin)
    assert.equal(meta.sessionId,0)
  }
})

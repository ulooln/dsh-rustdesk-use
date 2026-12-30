import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import { join,resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdtemp,readFile,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createWorkspace } from '../workspace.mjs'
import { createModelTools,cuaHelp } from '../model-tools.mjs'
import { sha256 } from '../wire.mjs'
import { registry } from './registry.mjs'

const basic=['vm_status','vm_transfer','vm_read','vm_search','vm_write','vm_apply_patch','vm_exec']
const names=tools=>tools.map(t=>t.name).sort()
const signal=new AbortController().signal
const entry=process.env.DSH_TOOLS_ENTRY
const ask={policy:'ask',sandbox:'workspace-write',preset:'workspace-write'}
const full={policy:'never',sandbox:'danger-full-access',preset:'danger-full-access'}

test('single-action output removes undefined diagnostics and preserves DSH attachment identity',async()=>{
  const attachment={id:'from-dsh'}
  const vm={tool:async()=>({state:'ok',attachment,optional:undefined,timings:{sample:10,extra:undefined}})}
  const tool=createModelTools({},vm,row=>row).get('vm_computer_use')
  const result=await tool.execute({method:'screenshot'},{signal})
  assert.equal(result.attachment,attachment)
  assert.deepEqual(result,{state:'ok',attachment,timings:{sample:10}})
})

async function lab(t,{high=false}={}) {
  const home=await mkdtemp(join(resolve(process.env.VM_TEST_DIR||tmpdir()),'tool-profile-'))
  const sessions=new Map(['main','side','other'].map(id=>[id,{id,header:{}}]))
  const workspaceRegistry=registry(['main','side'],['other'])
  const scope={session:sessions.get('main')}
  const host={name:'test',user:'A',port:22012,rustdeskId:'123456789',identityFile:join(home,'key'),exchangeDir:home}
  const machine={hostname:'test',os:'Windows',root:'testroot',sessionId:0,integrity:'medium',elevated:false}
  const packets=[],approvals=[]
  const config={ptc:true,access:ask,computer:true,changes:0,prepared:0}
  const ctx={approval:{request:async req=>{approvals.push(req.toolName);return 'allowed-once'}}}
  const send=async (target,meta,bytes)=>{
    packets.push(meta.op)
    if (meta.op==='open') return {meta:{...machine,state:'ready',...(high && {elevated:true,integrity:'high'})}}
    if (meta.op==='push') return {meta:{state:'uploaded',fileSha256:sha256(bytes)}}
    if (meta.op==='pull') return {meta:{state:'downloaded',file:meta.remote},data:Buffer.from('ok')}
    return {meta:{state:'finished',job:meta.job,exitCode:0}}
  }
  const vm=createWorkspace(home,{sessions,workspaceRegistry,send,
    programs:{available:()=>config.ptc,prepare:async()=>{config.prepared++},invalidate(){}},
    computerUse:()=>assert.fail('discovery never operates the desktop'),
    policyOf:()=>config.access,toolsChanged:()=>config.changes++,
    pair:async()=>{
      const controller=config.desktop=new AbortController()
      return {signal:controller.signal,close:()=>controller.abort(),request:(m,d)=>send(null,m,d),
        machine:{...machine,user:'B',sessionId:2,workspaceExec:true,computerUse:config.computer}}
    }})
  t.after(()=>vm.dispose())
  const ui=(action,body={})=>vm.ui({action,sessionId:'main',expectedWorkspaceId:'workspace-0',...body},signal)
  const change=async (action,body)=>ui(action,{scope:'workspace',revision:(await ui('list')).active.access.revision,...body})
  const connect=()=>ui('connect',{name:'test',project:'demo'})
  const pair=mode=>change('execution',{mode,code:'a'.repeat(32)})
  const swap=mode=>change('execution',{mode,reuse:true})
  await ui('save',{host})
  const tools=createModelTools(ctx,vm,s=>s)
  const exec={agent:scope,signal,callId:'test'}
  const call=async (name,args={})=>JSON.parse(await tools.get('vm_'+name,scope).execute(args,exec))
  return {ctx,scope,vm,home,tools,call,change,ui,config,connect,pair,swap,packets,approvals,sessions,workspaceRegistry}
}

test('agent-specific views follow live routes, permissions and pairing across workspaces',async t=>{
  const {tools,scope,sessions,workspaceRegistry,connect,pair,swap,config,change,ui,packets}=await lab(t)
  const offered=(view=scope)=>names(tools.getAll(view))
  const side={session:sessions.get('side')},other={session:sessions.get('other')}
  assert.deepEqual(offered(),['vm_status'])
  assert.equal(tools.get('vm_exec',scope),undefined)
  await connect()
  assert.equal(config.prepared,0)
  assert.deepEqual(offered(),[...basic].sort())
  assert.deepEqual(offered(side),offered())
  assert.deepEqual(offered(other),['vm_status'])
  assert.deepEqual(offered({}),['vm_status'])
  const detached={session:{id:'detached',header:{cwd:workspaceRegistry.get('workspace-0').path}}}
  assert.deepEqual(offered(detached),offered())
  await pair('full')
  assert.equal(config.prepared,1)
  assert.deepEqual(offered(),[...basic,'vm_cua_run_code'].sort())
  assert.equal(tools.get('vm_computer_use',side),undefined)
  assert.equal(tools.get('vm_ssh_exec',scope),undefined)
  assert.equal(tools.get('vm_cua_run_code',scope),tools.getAll(side).find(t=>t.name==='vm_cua_run_code'))
  const child={session:{id:'child',header:{origin:'subagent',parentSession:'main'}}}
  assert.deepEqual(offered(child),[...basic].sort())
  await swap('dual')
  assert.deepEqual(offered(side),[...basic,'vm_ssh_exec','vm_cua_run_code'].sort())
  assert.deepEqual(offered(other),['vm_status'])
  config.ptc=false
  assert.deepEqual(offered(),[...basic,'vm_ssh_exec','vm_computer_use'].sort())
  config.ptc=true
  config.access=full
  assert.deepEqual(offered(),['vm_computer_use','vm_status'])
  await change('access',{setting:'grant'})
  assert.equal(tools.get('vm_cua_run_code',scope).name,'vm_cua_run_code')
  assert.equal(tools.get('vm_computer_use',scope),undefined)
  config.desktop.abort()
  assert.equal(tools.get('vm_exec',scope),undefined)
  assert.deepEqual(offered(),['vm_status']) // losing the desktop revoked the grant
  await change('access',{setting:'grant'})
  assert.ok(tools.get('vm_ssh_exec',scope))
  assert.ok(!offered().some(n=>n.includes('cua') || n.includes('computer')))
  await swap('lite')
  config.computer=false
  config.access=ask
  await pair('full')
  assert.deepEqual(offered(),[...basic].sort())
  await change('access',{setting:'readonly'})
  assert.deepEqual(offered(),['vm_status'])
  await ui('disconnect')
  assert.deepEqual(offered(side),['vm_status'])
  assert.ok(config.changes>=7)
  assert.deepEqual(packets,['open'])
})

test('an unlisted side chat with a path alias discovers tools only after DSH resolves the workspace',async t=>{
  const {tools,workspaceRegistry,connect,packets}=await lab(t)
  await connect()
  const alias=resolve('through-alias')
  const view={session:{id:'unlisted',header:{cwd:alias}}}
  const other=workspaceRegistry.get('workspace-1')
  let target=workspaceRegistry.get('workspace-0')
  workspaceRegistry.resolveByPath=async path=>path===alias ? target : other
  const status=()=>tools.get('vm_status',view).execute({},{agent:view,signal})
  assert.deepEqual(names(tools.getAll(view)),['vm_status'])
  assert.equal(JSON.parse(await status()).mode,'lite')
  assert.deepEqual(names(tools.getAll(view)),[...basic].sort())
  target=other
  assert.match(await status(),/没有绑定/)
  assert.deepEqual(names(tools.getAll(view)),['vm_status'])
  assert.deepEqual(packets,['open'])
})

test('tool discovery follows high SSH grants independently from desktop permissions',async t=>{
  const {connect,pair,config,change,tools,scope,call}=await lab(t,{high:true})
  await connect()
  assert.ok(tools.get('vm_exec',scope)) // can request one-time approval
  config.access=full
  await change('access',{setting:'grant'})
  assert.equal((await call('status')).channels.ssh.access,'high_grant_required')
  assert.deepEqual(names(tools.getAll(scope)),['vm_status'])
  await pair('dual')
  await change('access',{setting:'grant'})
  assert.equal(tools.get('vm_ssh_exec',scope),undefined)
  assert.ok(tools.get('vm_exec',scope))
  assert.ok(tools.get('vm_cua_run_code',scope))
  config.access=ask
  assert.ok(tools.get('vm_ssh_exec',scope))
})

test('cached definitions cannot carry permissions across workspace changes, revocation or disconnect',async t=>{
  const {tools,scope,connect,change,ui,packets,approvals,workspaceRegistry}=await lab(t)
  await connect()
  const saved=tools.get('vm_exec',scope)
  const run=async()=>JSON.parse(await saved.execute({command:'Get-Date'},{agent:scope,signal}))
  const home=workspaceRegistry.get('workspace-0'),other=workspaceRegistry.get('workspace-1')
  home.sessionIds.shift()
  other.sessionIds.push('main')
  assert.deepEqual(names(tools.getAll(scope)),['vm_status'])
  assert.match((await run()).message,/没有绑定/)
  home.sessionIds.unshift(other.sessionIds.pop())
  await change('access',{setting:'readonly'})
  assert.match((await run()).message,/只读/)
  await ui('disconnect')
  assert.match((await run()).message,/没有绑定/)
  assert.deepEqual(packets,['open'])
  assert.deepEqual(approvals,[])
})

test('collapsed job and transfer calls retain authorization, transport and no-overwrite checks',async t=>{
  const {connect,call,approvals,packets,home}=await lab(t)
  await connect()
  await writeFile(join(home,'in.txt'),'ok')
  const file={local:'in.txt',remote:'remote.txt'}
  assert.equal((await call('transfer',{...file,direction:'push'})).state,'uploaded')
  assert.equal((await call('transfer',{...file,direction:'pull',local:'out.txt'})).state,'downloaded')
  assert.equal(await readFile(join(home,'out.txt'),'utf8'),'ok')
  assert.equal((await call('transfer',{...file,direction:'pull',replace:true})).state,'error')
  assert.equal((await call('transfer',{...file,direction:'invalid'})).state,'error')
  assert.equal((await call('status',{jobs:true})).state,'listed')
  assert.equal((await call('status',{job:'demo'})).state,'finished')
  assert.equal((await call('status',{jobs:true,job:'demo'})).state,'error')
  assert.deepEqual(packets,['open','push','pull','status'])
  assert.deepEqual(approvals,['vm_transfer','vm_transfer','vm_status','vm_status'])
})

test('help reads a bounded packaged section without touching a machine or accepting arbitrary paths',async t=>{
  const {tools,packets,approvals,scope}=await lab(t)
  const status=tools.get('vm_status',scope)
  const query=help=>status.execute({help},{signal,agent:scope})
  const index=await query('cua')
  assert.ok(index.length<1100)
  const topics=Array.from(index.matchAll(/^([a-z]+) · (.+)$/gm))
  assert.ok(topics.length>=15)
  for (const [,key,title] of topics) {
    const section=await query(key)
    assert.equal(section.split('\n')[0],title,key)
    assert.ok(section.length<5000,key)
    assert.doesNotMatch(section,/^## /m)
  }
  assert.match(await query('windows'),/waitForDialog/)
  for (const key of ['../package.json','constructor','toString','__proto__','https://example.com'])
    await assert.rejects(cuaHelp(key),/未知主题/)
  assert.match(await status.execute({help:'cua',job:'demo'},{signal}),/单独查询/)
  assert.deepEqual([packets,approvals],[[],[]])
})

test('DSH schema comparison against the 12-tool beta.4 surface and real scoped registry', {skip:!entry},async t=>{
  const {ctx,vm,scope,config,connect,pair,swap}=await lab(t)
  const {projectToolSchema,defineTool,ToolsService}=await import(pathToFileURL(entry))
  const {Context}=await import(pathToFileURL(createRequire(entry).resolve('@deepseek-ai/cordis')))
  const host=new Context()
  host.provide('systemPrompt',{tools(){}})
  host.plugin(ToolsService)
  await new Promise(resolve=>setImmediate(resolve))
  let source
  host.tools.setRoot({include:r=>{source=r;return ()=>{}},get:(...args)=>source.get(...args),getAll:s=>source.getAll(s)})
  const registry=createModelTools(ctx,vm,defineTool)
  host.tools.include(registry)
  const original=createModelTools(ctx,vm,defineTool,true).getAll()
  const json=list=>JSON.stringify(list.map(d=>projectToolSchema(d,false)))
  const baseline=json(original)
  assert.equal(original.length,12)
  const results=[]
  function measure(mode,count) {
    const list=host.tools.getAll(scope)
    for(const tool of list) assert.equal(tool,host.tools.get(tool.name,scope))
    const chars=json(list).length
    assert.equal(list.length,count,mode)
    assert.ok(chars<baseline.length*(mode==='dual (no PTC)'?0.6:0.4),mode)
    results.push([mode,list.length,chars,Buffer.byteLength(json(list)),((1-chars/baseline.length)*100).toFixed(1)+'%'])
  }
  results.push(['beta.4',original.length,baseline.length,Buffer.byteLength(baseline),'0%'])
  measure('offline',1)
  await connect()
  measure('SSH',7)
  await pair('full')
  measure('desktop',8)
  await swap('dual')
  measure('dual',9)
  config.ptc=false
  measure('dual (no PTC)',9)
  assert.equal(host.tools.get('vm_cua_run_code',scope),undefined)
  assert.ok(host.tools.get('vm_computer_use',scope))
  t.diagnostic('profile | tools | JSON chars | UTF-8 bytes | chars saved\n'+results.map(r=>r.join(' | ')).join('\n'))
})

test('plugin uses one dynamic inclusion and disposes it with the plugin', {skip:!entry},async t=>{
  const hook=registerHooks({resolve(spec,ctx,next){
    return spec==='@deepseek-ai/dsh-tools'?{url:pathToFileURL(entry).href,shortCircuit:true}:next(spec,ctx)
  }})
  t.after(()=>hook.deregister())
  const {apply}=await import('../index.js')
  let offered
  const effects=[]
  const ctx={effect:fn=>effects.push(fn()),tools:{include:r=>{offered=r;return ()=>{offered=undefined}}},
    connection:{fetch:{register:()=>()=>{}}},workspaceRegistry:registry(['main']),sessions:new Map()}
  apply(ctx,{})
  assert.deepEqual(names(offered.getAll({session:{id:'main'}})),['vm_status'])
  for (const dispose of effects.reverse()) dispose()
  assert.equal(offered,undefined)
  const registered=new Map()
  effects.length=0
  ctx.tools.register=tool=>{
    registered.set(tool.name,tool)
    return ()=>registered.delete(tool.name)
  }
  apply(ctx,{legacyTools:true})
  assert.equal(offered,undefined)
  assert.equal(registered.size,12)
  assert.ok(registered.has('vm_push') && registered.has('vm_computer_use') && registered.has('vm_cua_run_code'))
  for (const dispose of effects.reverse()) dispose()
  assert.equal(registered.size,0)
})

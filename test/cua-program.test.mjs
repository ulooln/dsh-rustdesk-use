import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createCuaPrograms, programArgs, programOutput } from '../cua-program.mjs'

const appId='b'.repeat(24), windowId='123:456:789'
const snapshotId=randomUUID(), screenshotId=randomUUID()
const image={id:'trusted-attachment',width:800,height:400}
const reply = action=>{
  const {method} = action
  const ok={state:'ok'}
  if (method==='getCapabilities') return {...ok,methods:['getCapabilities','getApps','listApps']}
  if (method==='show') return {...ok,windowId,minimized:false,bounds:{x:42,y:0,width:190,height:100},dispatched:true}
  if (method==='listApps') return {...ok,apps:[{appId,name:'Demo',isRunning:true}]}
  if (method==='getWindows') return {...ok,windows:[{windowId,title:'Test',appName:'Demo',
    bounds:{x:-600,y:2,width:500,height:320},isOnScreen:true,onCurrentSpace:null}]}
  if (method==='getAccessibilityTree') return {...ok,tree:'[42] Refresh',snapshotId}
  if (method==='screenshot') return {...ok,attachment:image,snapshotId:screenshotId,treeRetained:true,pixelWidth:800,pixelHeight:400}
  if (method==='listActions') return {...ok,actions:['Invoke.Invoke']}
  if (method==='getActionSchema') return {...ok,schema:{type:'object',properties:{argument:{}},required:[],additionalProperties:false}}
  return {...ok,dispatched:true}
}
function fixture(run) {
  const released=[],calls=[]
  const runtime={retainsState:true,language:'typescript',isolation:'process',programFormat:'scoped-repl',
    resolve:spec=>spec,release:async owner=>released.push(owner),
    run:async spec=>run(spec.bindings[0].functions.step,spec)}
  const policy={mode:'workspace-write',workspaceRoot:process.cwd()}
  const services={ptcRuntime:runtime,sandboxPolicy:{resolve:()=>policy}}
  const programs=createCuaPrograms({get:name=>services[name]})
  const base={session:{},desktop:{},revision:1,signal:new AbortController().signal,
    check:async()=>{},dispatch:async action=>{calls.push(action);return reply(action)}}
  const call=(extra={})=>programs.run({...base,args:programArgs({code:'42'}),...extra})
  return {programs,call,services,policy,runtime,base,released,calls}
}

test('programs require a persistent process provider, host policy and bounded code',async()=>{
  for (const args of [{},{code:''},{code:'0'.repeat(16001)},{code:'0',timeoutMs:0},{code:'0',reset:'yes'}])
    assert.throws(()=>programArgs(args))
  const {runtime,services,call,programs,base}=fixture(()=>assert.fail())
  assert.equal(programs.available(base.session),true)
  await assert.rejects(call({session:{header:{origin:'subagent'}}}),/主对话/)
  runtime.retainsState=false
  assert.equal(programs.available(base.session),false)
  await assert.rejects(call(),/PTC/)
  runtime.retainsState=true
  services.sandboxPolicy=undefined
  assert.equal(programs.available(base.session),false)
  await assert.rejects(call(),/沙箱/)
})

test('private state owners follow the caller, sandbox, pairing, access changes and explicit reset',async()=>{
  const owners=[]
  const {programs,call,released,policy,base}=fixture(async (step,spec)=>{
    assert.deepEqual(spec.sandboxPolicy,policy)
    assert.deepEqual(spec.bindings.map(b=>Object.keys(b.functions)),[['step']])
    owners.push(spec.stateOwner)
    return {value:2}
  })
  await call()
  assert.equal((await call()).resumed,true)
  assert.equal(owners[0],owners[1])
  const other={}
  await call({session:other})
  assert.notEqual(owners[1],owners[2])
  await call({revision:2})
  assert.deepEqual(released,[owners[0]])
  assert.notEqual(owners[1],owners[3])
  policy.mode='read-only'
  await call({revision:2})
  assert.equal(released[1],owners[3])
  await call({desktop:{}})
  assert.equal(released[2],owners[4])
  assert.equal((await call({args:programArgs({reset:true})})).state,'reset')
  assert.equal(released[3],owners[5])
  programs.invalidate(base.desktop)
  assert.equal(released[4],owners[2])
})

test('a refused step stops even a catching program, and forged methods cannot reach the desktop',async()=>{
  let tries=0
  const {call,released,calls}=fixture(async step=>{
    await step({method:'getApps',command:'ignored'})
    await step({method:tries++?'exec':'getWindows',appId}).catch(()=>{})
    await step({method:'getApps'}).catch(()=>{})
    return {value:'pretend success'}
  })
  const denied=await call({dispatch:async action=>{
    calls.push(action)
    return action.method==='getWindows'?{state:'blocked',reason:'user_active',executed:false}:reply(action)
  }})
  assert.equal(denied.reason,'user_active')
  assert.equal(denied.value,undefined)
  assert.equal(denied.steps,2)
  assert.deepEqual(calls,[{method:'getApps'},{method:'getWindows',appId}])
  assert.equal((await call()).reason,'step_failed')
  assert.equal(calls.length,3)
  assert.equal(released.length,2)
})

test('step limit, concurrent operations and stale callbacks fail closed',async()=>{
  let late
  const {call,calls}=fixture(async step=>{
    late=step
    for(let i=0;i<65;i++) await step({method:'getApps'})
  })
  assert.equal((await call()).reason,'step_limit')
  await assert.rejects(late({method:'getApps'}))
  assert.equal(calls.length,64)
  const parallel=fixture(async step=>{
    await Promise.allSettled([step({method:'getApps'}),step({method:'getApps'})])
    return {}
  })
  assert.match((await parallel.call()).message,/并行/)
  assert.ok(parallel.calls.length<=1)
})

test('screenshot objects map only the DSH attachment and distinguish file dimensions from click pixels',async()=>{
  const attachment={attachmentId:'image-ref',path:'remote/private.png',width:400,height:200}
  const {call,services}=fixture(async step=>({value:await step({method:'screenshot',appId,windowId})}))
  const shot=async()=>await call({dispatch:async a=>({...reply(a),attachment,path:'untrusted',attachmentId:'other'})})
  services.attachments={imageHostPath:ref=>ref===attachment?'/host/cache/private.png':undefined}
  services.fs={processPathFromHostPath:p=>p==='/host/cache/private.png'?'/ptc/read-only/photo.png':undefined}
  const {value,attachments}=await shot()
  assert.deepEqual(attachments,[])
  assert.equal(value.attachmentId,'image-ref')
  assert.equal(value.path,'/ptc/read-only/photo.png')
  assert.deepEqual([value.width,value.height,value.pixelWidth,value.pixelHeight],[400,200,800,400])
  assert.doesNotMatch(JSON.stringify(value),/host|private|remote|untrusted/)
  for (const map of [undefined,()=>undefined,()=> '../host.png',()=>{throw Error('mapping unavailable')}]) {
    services.fs={processPathFromHostPath:map}
    assert.equal((await shot()).value.path,null)
  }
})

test('a failed postcondition stops the program and retains the previous dispatch receipt',async()=>{
  let sent=0
  const {call}=fixture(async step=>{
    await step({method:'pressKey',key:'enter',appId,windowId,verify:{text:'Saved'}})
    await step({method:'getWindows',appId})
  })
  const verification={verified:false,polls:5,elapsedMs:1000,reason:'wait_timeout'}
  const result=await call({dispatch:async()=>{
    sent++
    return {state:'error',reason:'verification_failed',message:'unconfirmed',dispatched:true,verification}
  }})
  assert.equal(sent,1)
  assert.equal(result.reason,'verification_failed')
  assert.equal(result.actions[0].dispatched,true)
  assert.deepEqual(result.actions[0].verification,verification)
  assert.equal(result.retained,false)
})

test('key receipts including Win32 errors without a reason survive DSH lossless JSON checks',async()=>{
  const validator=process.env.DSH_TOOLS_ENTRY && await import(pathToFileURL(
    createRequire(process.env.DSH_TOOLS_ENTRY).resolve('@deepseek-ai/dsh-util-values')))
  const key={method:'sendKeyEvent',key:'right',direction:'down',useSystemInput:true,appId,windowId}
  for (const input of [key,{method:'pressKey',key:'ctrl+a',appId,windowId}]) {
    const {call}=fixture(async step=>({value:await step(input)}))
    let calls=0
    const result=await call({dispatch:async()=>{
      calls++
      return {state:'error',message:'目标窗口不在前台',executed:false,timings:{totalMs:1,optional:undefined}}
    }})
    assert.equal(calls,1)
    assert.equal(result.reason,'desktop_error')
    assert.equal(result.message,'目标窗口不在前台')
    assert.equal(result.actions[0].executed,false)
    assert.equal(result.retained,false)
    assert.deepEqual(result,JSON.parse(JSON.stringify(result)))
    if (validator) assert.ok(validator.snapshotJsonValue(result))
    const success=await call({dispatch:async()=>({state:'ok',dispatched:true,foregroundChanged:false,
      heldInputs:[{control:'right',useSystemInput:true}],releaseWithinMs:14999.9})})
    assert.equal(success.retained,true)
    assert.equal(success.actions[0].releaseWithinMs,14999.9)
    if (validator) assert.ok(validator.snapshotJsonValue(success))
  }
  const {call}=fixture(async step=>{await step(key);return {}})
  const withoutValue=await call()
  assert.deepEqual(withoutValue,JSON.parse(JSON.stringify(withoutValue)))
  const refused=await call({dispatch:async()=>({state:'blocked',reason:'user_active'})})
  assert.equal(refused.reason,'user_active')
  assert.deepEqual(refused,JSON.parse(JSON.stringify(refused)))
})

test('programs keep each step timing, including a blocked action',async()=>{
  const {call}=fixture(async step=>{
    await step({method:'getApps'})
    await step({method:'getWindows',appId})
  })
  const result=await call({dispatch:async ({method})=>method==='getApps'
    ? {state:'ok',apps:[],timings:{totalMs:55}}
    : {state:'blocked',reason:'user_active',executed:false,timings:{totalMs:14}}})
  assert.equal(result.state,'blocked')
  assert.deepEqual(result.actions.map(a=>a.timings.totalMs),[55,14])
})

test('only inspected, host-issued screenshots become DSH attachments',async()=>{
  const {call}=fixture(async step=>{
    const result=await step({method:'screenshot',appId,windowId})
    assert.equal(result.attachment,undefined)
    return {output:[{type:'image',attachment:{path:'untrusted'}},{type:'text',text:result.imageId.slice(0,9)},
      {type:'text',text:result.imageId.slice(9)+' __vm_image__'+randomUUID()}],
      value:{attachments:[{path:'untrusted'}]}}
  })
  const result=await call()
  const parts=programOutput.render(null,result)
  assert.equal(parts.length,2)
  assert.equal(parts[1].attachment,image)
  assert.match(result.output,/截图 1.*过期/)
})

test('real DSH Node REPL keeps variables, objects, AX and screenshot handles across calls',
  {skip:!process.env.DSH_TOOLS_ENTRY,timeout:30000},async t=>{
    const {registerHooks}=await import('node:module')
    const hook=registerHooks({resolve(spec,context,next){
      return spec==='@deepseek-ai/dsh-tools'?{url:pathToFileURL(process.env.DSH_TOOLS_ENTRY).href,shortCircuit:true}:next(spec,context)
    }})
    t.after(()=>hook.deregister())
    const require=createRequire(process.env.DSH_TOOLS_ENTRY)
    const mod=async name=>import(pathToFileURL(require.resolve('@deepseek-ai/'+name)).href)
    const ctx=new (await mod('cordis')).Context()
    const policy={mode:'danger-full-access',workspaceRoot:process.env.VM_TEST_DIR||process.cwd()}
    ctx.provide('sandbox',{})
    ctx.provide('sandboxPolicy',{resolve:()=>policy})
    ctx.plugin((await mod('dsh-fs-local')).default,{})
    ctx.plugin((await mod('dsh-subprocess-local')).default,{})
    const owner=createCuaPrograms(ctx)
    await owner.prepare()
    assert.equal(owner.available({}),true)
    t.after(()=>owner.invalidate())
    const actions=[]
    const base={session:{},desktop:{},revision:1,signal:new AbortController().signal,check:async()=>{},
      dispatch:async action=>{actions.push(action);return reply(action)}}
    const run=(code,options)=>owner.run({...base,args:programArgs({code,...options})})
    const result=await run(`
      const entries = await cua.listApps()
      const app = await cua.getApp(entries[0].id)
      const targets = await app.getWindows()
      const w = await app.getWindow(targets[0].windowId)
      const tree: string = await w.getAccessibilityTree()
      inspect(tree)
      targets.length
    `)
    assert.equal(result.value,1,result.message)
    assert.equal(result.steps,3)
    assert.match(result.output,/Refresh/)
    const next=await run(`
      const sameWindow = await app.getWindow(targets[0])
      await sameWindow.invoke('42')
      const screen = await w.getScreenshot()
      await w.click([40,50],{clickCount:2})
      inspect(app.displayName,screen)
      screen.pixelWidth
    `)
    assert.equal(next.value,800,next.message)
    assert.equal(next.resumed,true)
    assert.deepEqual(next.attachments,[image])
    assert.equal(actions[3].snapshotId,snapshotId)
    assert.equal(actions[5].count,2)
    assert.equal(actions[5].useSystemInput,false)
    assert.equal(actions[5].snapshotId,screenshotId)
    const objects=await run(`
      const appAlias = await cua.getApp({appHandle:app.appHandle})
      const actionSpec = await appAlias.getActionSchema('Invoke.Invoke')
      const failures = []
      for (const func of [()=>app.getWindow(''),()=>app.pressKey('a'),()=>app.getAccessibilityTree()]) {
        try { await func() } catch (e) { failures.push(e.message) }
      }
      ;[entries[0].identity,app.isRunning,app.appHandle,appAlias.id,sameWindow===w,w.title,w.bounds.x,
        w.isOnScreen,w.onCurrentSpace,w.appName,screen.attachmentId,screen.path,screen.width,screen.height,
        actionSpec.type,failures.length]
    `)
    assert.deepEqual(objects.value,[null,true,appId,appId,true,'Test',-600,true,null,'Demo',image.id,null,800,400,'object',3],objects.message)
    assert.deepEqual(actions.at(-1),{method:'getActionSchema',appId,action:'Invoke.Invoke'})
    const elements=await run(`
      await w.getAccessibilityTree()
      await w.getScreenshot()
      const names=await w.listActions('42')
      const schema=await w.getActionSchema(names[0])
      await w.mouseMove('42')
      await w.click('42',{mouseButton:'right',holdMs:80})
      schema.type
    `)
    assert.equal(elements.value,'object',elements.message)
    assert.equal(actions.at(-4).snapshotId,snapshotId)
    assert.equal(actions.at(-3).action,'Invoke.Invoke')
    assert.deepEqual(actions.at(-2),{appId,windowId,method:'mouseMove',snapshotId,elementId:'42',useSystemInput:false})
    assert.deepEqual(actions.at(-1),{appId,windowId,method:'click',snapshotId,elementId:'42',useSystemInput:false,
      button:'right',count:1,holdMs:80})
    const gestures=await run(`
      await w.getAccessibilityTree()
      await w.click('42',{modifiers:['control','shift']})
      await w.getScreenshot()
      await w.drag([1,2],[7,8],{mouseButton:'right',modifiers:['alt']})
      await w.getScreenshot()
      await w.scroll({x:50,y:40,deltaLinesX:-3,useSystemInput:true})
    `)
    assert.equal(gestures.state,'ok',gestures.message)
    assert.deepEqual(actions.at(-5).modifiers,['ctrl','shift'])
    assert.equal(actions.at(-5).elementId,'42')
    assert.deepEqual(actions.at(-3),{appId,windowId,method:'drag',snapshotId:screenshotId,x:1,y:2,toX:7,toY:8,
      button:'right',modifiers:['alt'],useSystemInput:false})
    assert.deepEqual(actions.at(-1),{appId,windowId,method:'scroll',snapshotId:screenshotId,x:50,y:40,
      deltaLinesX:-3,deltaLinesY:0,useSystemInput:true})
    const reverse=await run(`
      await w.getScreenshot()
      await w.getAccessibilityTree()
      await w.mouseMove([20,30])
    `)
    assert.equal(reverse.state,'ok',reverse.message)
    assert.equal(actions.at(-1).snapshotId,screenshotId)
    const third=await run(`
      for (const k of ['a','c']) await w.pressKey(k,['ctrl'])
      inspect(screen)
    `)
    assert.equal(third.steps,2,third.message)
    assert.equal(third.attachments[0],image)
    assert.equal(actions.at(-1).key,'ctrl+c')
    const refreshed=await run(`
      const state=await cua.getState()
      const byName=await cua.getApp('demo')
      const restored=await w.show()
      const afterShow=w.bounds.x
      await byName.getWindows()
      const current=await byName.getWindow(w.windowId)
      ;[state.browsers.length,state.apps[0].isRunning,byName===app,restored.dispatched,afterShow,current===w,w.bounds.x]
    `)
    assert.deepEqual(refreshed.value,[0,true,true,true,42,true,-600],refreshed.message)
    // Upgrade to negotiated observation metadata. Each step carries only
    // IDs and remaining lifetimes. Reading a cached object makes no RPC.
    const sibling='123:456:790'
    const live=new Map()
    let captures=0
    base.dispatch=async action=>{
      const result=reply(action)
      const {method,windowId:key}=action
      if (method==='getWindows') result.windows.push({...result.windows[0],windowId:sibling})
      const row={appId,windowId:key,...live.get(key)}
      if (method==='screenshot') {
        captures++
        result.snapshotId=randomUUID()
        live.set(key,{...row,screenshotId:result.snapshotId,shotMs:120000})
      }
      if (method==='getAccessibilityTree') live.set(key,{...row,treeId:snapshotId,treeMs:120000,relativeTreeId:snapshotId})
      if (method==='click') live.delete(key)
      return {...result,observations:[...live.values()]}
    }
    const saved=await run(`
      const alt = await app.getWindow((await app.getWindows())[1])
      const mainPic = await w.getScreenshot()
      await w.getAccessibilityTree()
      const altPic = await alt.getScreenshot()
      await app.getWindows()
      await w.mouseMove([18,19])
      ;[w.lastScreenshot===mainPic,alt.lastScreenshot===altPic,w.lastTree.tree]
    `)
    assert.deepEqual(saved.value,[true,true,'[42] Refresh'],saved.message)
    const reused=await run('inspect(w.lastScreenshot); w.lastTree.snapshotId')
    assert.equal(reused.steps,0)
    assert.equal(reused.value,snapshotId,reused.message)
    assert.equal(reused.attachments[0],image)
    const cleared=await run('await w.click([18,19]); [!w.lastTree,!w.lastScreenshot,alt.lastScreenshot===altPic]')
    assert.deepEqual(cleared.value,[true,true,true],cleared.message)
    assert.equal(captures,2)
    const waited=[]
    const verified={verified:true,polls:3,elapsedMs:520}
    base.dispatch=async action=>{
      waited.push(action)
      if (action.method==='waitForWindow') return {state:'ok',window:{windowId,title:'Save'},observations:[],...verified}
      if (action.method==='waitForElement') return {state:'ok',snapshotId,elementId:'1/2',...verified,
        observations:[{appId,windowId,treeId:snapshotId,treeMs:30000}]}
      return {state:'ok',...verified,observations:[],...(action.locator && {location:verified}),
        ...(action.verify && {dispatched:true,verification:verified})}
    }
    const ready=await run(`
      const dialog=await app.waitForWindow({title:"Save"})
      const submit=await dialog.waitForElement({role:"Button",name:"OK",enabled:true})
      if (dialog.lastTree) throw new Error("wait must not manufacture a full tree")
      const done=await submit.click({verify:{text:"Saved"}})
      await dialog.waitForText("Saved")
      await dialog.waitForElementGone({name:"Saving"})
      await dialog.waitForChange()
      await dialog.waitForIdle({stableMs:400})
      let stale=false
      try {await submit.invoke()} catch {stale=true}
      ;[done.verification.verified,dialog.title,stale]
    `)
    assert.deepEqual(ready.value,[true,'Save',true],ready.message)
    assert.deepEqual(ready.actions[2].verification,verified)
    assert.equal(ready.actions[1].polls,3)
    assert.equal(waited.length,7)
    assert.equal(waited[2].snapshotId,snapshotId)
    assert.equal(waited[2].elementId,'1/2')
    assert.equal(waited[2].verify.text,'Saved')
    const located=await run(`
      const filter={role:'Edit',name:'Memo'}
      const memo=dialog.locator(filter)
      filter.name='unrelated'
      const receipt=await memo.setValue('one',{verify:{role:'Edit',name:'Memo',value:'one'}})
      ;[receipt.location.verified,receipt.verification.verified]
    `)
    assert.deepEqual(located.value,[true,true],located.message)
    assert.equal(located.actions.length,1)
    assert.deepEqual(located.actions[0].location,verified)
    assert.equal(waited[7].locator.name,'Memo')
    assert.equal(waited[7].snapshotId,undefined)
    const again=await run(`
      await memo.selectText('one')
      await memo.performAction('Value.SetValue','two')
      const saveButton=dialog.locator({role:'Button',name:'OK'})
      await saveButton.click({modifiers:['ctrl']})
      await saveButton.invoke()
    `)
    assert.equal(again.state,'ok',again.message)
    assert.deepEqual(waited.slice(8).map(a=>a.method),['selectText','performAction','click','invoke'])
    assert.ok(waited.slice(8).every(a=>a.windowId===windowId && a.locator && !a.snapshotId))
    assert.deepEqual(waited[10].modifiers,['ctrl'])
    const child={windowId:'12:34:56',title:'Review'}
    const flow=[]
    base.dispatch=async action=>{
      flow.push(action)
      const reply={state:'ok',...verified,observations:[]}
      if (action.method==='invoke') return {...reply,verification:{...verified,window:child}}
      if (action.method==='waitForWindowClosed') return {...reply,closed:true}
      return {...reply,window:action.method==='waitForTitleChange'?{...child,title:'Done'}:child}
    }
    const windows=await run(`
      const opened=await saveButton.invoke({verify:{windowOpened:{dialog:true}}})
      const popup=await app.getWindow(opened.verification.window)
      const titleBefore=popup.title
      const samePopup=await dialog.waitForDialog({title:'Review'})
      const created=await app.waitForNewWindow({title:'Review'})
      await popup.waitForTitleChange({title:'Done'})
      const titleAfter=popup.title
      await popup.waitForWindowClosed()
      ;[titleBefore,titleAfter,popup.title===undefined,popup===samePopup,popup===created]
    `)
    assert.deepEqual(windows.value,['Review','Done',true,true,true],windows.message)
    assert.equal(windows.actions[0].verification.windowId,child.windowId)
    assert.doesNotMatch(JSON.stringify(windows.actions),/Review/)
    assert.deepEqual(flow.map(a=>a.windowId),[windowId,windowId,undefined,child.windowId,child.windowId])
    base.dispatch=async action=>action.method==='getCapabilities'?{state:'ok',methods:['getApps']}:
      action.method==='getApps'?{state:'ok',apps:[{name:'Legacy',appId}]}:reply(action)
    const fallback=await run('const oldState=await cua.getState(); oldState.apps[0].displayName')
    assert.equal(fallback.value,'Legacy',fallback.message)
    assert.equal((await run('typeof w',{reset:true})).value,'undefined')
    const timeout=await run('await new Promise(()=>{})',{timeoutMs:1000})
    assert.equal(timeout.reason,'timeout',timeout.message)
    assert.equal(timeout.retained,false)
    base.dispatch=async action=>{
      actions.push(action)
      return {state:'blocked',reason:'user_active',executed:false,message:'用户正在输入'}
    }
    const count=actions.length
    const failed=await run('try {await cua.getApps()} catch {}\nawait cua.getApps()')
    assert.equal(failed.state,'blocked')
    assert.equal(failed.reason,'user_active')
    assert.equal(failed.retained,false)
    assert.equal(actions.length,count+1)
    // Exercise the actual REPL and validator, with only the OS input
    // replaced by the missing-reason response from older desktop helpers.
    const keys=[]
    base.dispatch=async action=>{
      if (action.method!=='sendKeyEvent') return reply(action)
      keys.push(action)
      return {state:'error',message:'目标窗口不在前台',executed:false}
    }
    const denied=await run(`
      const list = await cua.listApps()
      const editor = await cua.getApp(list[0].id)
      const doc = await editor.getWindow((await editor.getWindows())[0].windowId)
      await doc.sendKeyEvent('right','down',{useSystemInput:true})
    `)
    assert.equal(denied.reason,'desktop_error',denied.message)
    assert.equal(denied.message,'目标窗口不在前台')
    assert.equal(denied.actions.at(-1).executed,false)
    assert.deepEqual(keys.map(k=>[k.key,k.direction,k.useSystemInput]),[['right','down',true]])
    assert.ok((await mod('dsh-util-values')).snapshotJsonValue(denied))
  })

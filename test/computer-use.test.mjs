import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { windowLoader, messageParams, inputSession, scalePosition, activitySession, gapBlock, activateNativeWindow, checkBackgroundKey } from '../desktop-helper.mjs'
import { computerAction } from '../desktop-channel.mjs'
import { sha256 } from '../wire.mjs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtemp } from 'node:fs/promises'
import { animationWorker, preparedRequest, pointerHint, elementGeometry, elementHint, waitForDesktop, verifyDesktopResult } from '../desktop-helper.mjs'
import { appPermissions, createComputerUse, computerOutput, computerSpec } from '../computer-use.mjs'

const appId='a'.repeat(24), windowId='123:456:789'
const app={appId,name:'Test.exe',path:'C:\\Test.exe'}
const target={appId,windowId}
const appQuestion='rustdesk-cua-app-access', inputQuestion='rustdesk-cua-system-input'
const caller=()=>({session:{id:'chat',requestHeader:()=>({config:{provider:'test',model:'vision'}})}})
function harness() {
  const prompts=[],calls=[],images=[]
  const services={
    userQuestions:{async ask({questions:[q]}) {
      prompts.push(q)
      return {answers:[{id:q.id,selected:[q.intent.approve]}]}
    }},
    attachments:{
      async saveImages([file]) {
        images.push(file)
        return [{id:'test',width:400,height:200,originalDimensions:{width:1600,height:800}}]
      },
      async readImageRequest(ref,to) { assert.equal(to,'small'); return {width:800,height:400} }
    },
    llm:{
      resolveModelInfo(provider,model) {
        assert.equal(provider,'test');assert.equal(model,'vision')
        return {inputModalities:['image']}
      },
      imageRequestTarget:()=>'small'
    }
  }
  const perform=createComputerUse({get:name=>services[name]})
  const scope={desktop:{},revision:'abc',signal:new AbortController().signal,host:'win · test',exec:{agent:caller()},
    check:async()=>{},send:async action=>{
      calls.push(action)
      const meta={state:'ok'}
      if(action.method==='getApps') meta.apps=[app]
      if(action.method==='getWindows') meta.windows=[{windowId,title:'Testing'}]
      if(action.method==='screenshot') {
        const data=Buffer.alloc(24)
        data.write('89504e470d0a1a0a',0,'hex')
        data.writeUInt32BE(1600,16);data.writeUInt32BE(800,20)
        return {meta:{...meta,snapshotId:randomUUID(),width:1600,height:800},data}
      }
      return {meta}
    }}
  const call=(method,extra={})=>perform({...scope,action:computerAction({method,...target,...extra})})
  const discover=async()=>{await call('getApps');await call('getWindows')}
  return {call,discover,services,scope,calls,prompts,images}
}

function localWait(method,params,samples) {
  let clock=0, index=0
  const action=computerAction({method,appId,...(!['waitForWindow','waitForNewWindow'].includes(method) && {windowId}),timeoutMs:600,intervalMs:100,...params})
  return waitForDesktop(action,{signal:new AbortController().signal,now:()=>clock,sleep:async ms=>{clock+=ms},
    read:async()=>{
      const sample=samples[Math.min(index++,samples.length-1)]
      const row=typeof sample==='string'?{treeData:Buffer.from(sample),snapshotId:randomUUID()}:sample
      return {state:'ok',...row}
    }})
}

test('idle polling accounts for AX cost and distinguishes late, insufficient and changing samples',async()=>{
  const run=async(cost,row,timeoutMs=2000)=>{
    let time=0,count=0
    const args=computerAction({...target,method:'waitForIdle',timeoutMs,stableMs:200})
    return waitForDesktop(args,{signal:new AbortController().signal,now:()=>time,sleep:async ms=>{time+=ms},
      read:async()=>{time+=cost;return {state:'ok',treeData:Buffer.from(row(++count))}}})
  }
  const steady=i=>'- ['+i+'] Document focused = "notes" selection=['+i+',0]'
  const slow=await run(980,steady)
  assert.equal(slow.verified,true)
  assert.equal(slow.polls,2)
  assert.deepEqual(slow.idle,{samples:2,changes:0,incomplete:0,lateSamples:0,maxReadMs:980,stableForMs:980})
  const late=await run(1100,steady)
  assert.equal(late.reason,'wait_sample_timeout')
  assert.equal(late.idle.samples,1)
  assert.equal(late.idle.lateSamples,1)
  const single=await run(2000,steady)
  assert.equal(single.reason,'wait_insufficient_samples')
  assert.equal(single.idle.stableForMs,0)
  const changing=await run(100,i=>'- [1] Document = "literal selection=['+i+',0]"')
  assert.equal(changing.reason,'wait_unstable')
  assert.ok(changing.idle.changes>0)
  assert.doesNotMatch(JSON.stringify(changing),/literal/)
  const selected='- [1] Document = "abc" selection=[0,3] selectedText="abc"'
  const caret='- [2] Document = "abc" selection=[3,0]'
  assert.equal((await localWait('waitForChange',{},[selected,caret])).verified,true)
  assert.equal((await localWait('waitForIdle',{stableMs:100},[selected,caret])).polls,2)
})

test('background chord checks distinguish dispatched keys from observed selection and never inject input',async()=>{
  const receipt={state:'ok',inputDelivery:'window-message',dispatched:true}
  const action={...target,method:'pressKey',key:'ctrl+a'}
  const row=(sel,id=1)=>'- ['+id+'] Document focused = "A🙂" selection=['+sel+']'
  const run=async(rows,extra={},response=receipt)=>{
    let polls=0
    const result=await checkBackgroundKey({...action,...extra},response,{
      signal:new AbortController().signal,sleep:async()=>{},read:async()=>{
        const sample=rows[polls++]
        return typeof sample==='string'?{state:'ok',treeData:Buffer.from(sample)}:sample
      }})
    assert.ok(polls<=rows.length)
    assert.doesNotMatch(JSON.stringify(result),/A🙂/)
    return result.keyEffect
  }
  const ignored=await run([row('3,0'),row('3,0')])
  assert.equal(ignored.status,'not_observed')
  assert.equal(ignored.verified,false)
  const completed=await run([row('3,0'),row('0,3')])
  assert.equal(completed.verified,true)
  assert.equal(completed.polls,2)
  assert.equal((await run([row('3,0')],{key:'ctrl+end'})).verified,true)
  assert.equal((await run([row('0,3')+'\n'+row('0,3',2)])).status,'ambiguous')
  const other='- [2] Edit = "unrelated" selection=unavailable'
  assert.equal((await run([row('0,3').replace(' focused','')+'\n'+other])).status,'ambiguous')
  assert.equal((await run([row('0,3')+'\n'+other])).status,'satisfied')
  const interrupted=await checkBackgroundKey(action,receipt,{signal:new AbortController().signal,
    read:async()=>({state:'blocked',reason:'window_activity',recentActivity:'external-input'})})
  assert.equal(interrupted.recentActivity,'external-input')
  assert.equal(interrupted.keyEffect.status,'interrupted')
  assert.equal(interrupted.dispatched,true)
  assert.equal((await run(['- [2] Document selection=unavailable'])).status,'unavailable')
  assert.equal((await run([{state:'ok',treeData:Buffer.from(row('0,3')),truncated:true}])).status,'unavailable')
  assert.equal((await run([{state:'blocked'}])).status,'interrupted')
  for (const change of [{key:'enter'},{useSystemInput:true},{verify:{changed:true}}])
    assert.equal(await run([],change),undefined)
  assert.equal(await run([],{}, {...receipt,dispatched:false}),undefined)
})

test('native activation separates target checks, Windows denial, receipt mismatch and final focus checks',async()=>{
  const signal=new AbortController().signal
  for (const outcome of ['missing','denied','timeout','wrong','unconfirmed','confirmed']) {
    let sent=0,checks=0
    const call=async method=>{
      if(method==='getApp')return {running:true,appHandle:'h'}
      if(method==='listWindows')return outcome==='missing'?[]:[{windowId:'789'}]
      assert.equal(method,'activate')
      sent++
      if(outcome==='denied')throw Error('FOREGROUND_DENIED')
      if(outcome==='timeout')throw Error('TIMEOUT')
      return {windowId:outcome==='wrong'?'987':'789',dispatched:true,foregroundChanged:true}
    }
    const inspect=async action=>{
      if (action.method==='inspectTreeTarget') return {state:'ok',path:app.path}
      assert.equal(action.method,'confirmActivation')
      checks++
      return outcome==='confirmed'?{state:'ok',activation:{stage:'confirmed',checks:3,elapsedMs:100}}:
        {state:'error',reason:'activation_unconfirmed',activation:{stage:'confirm',checks:11,elapsedMs:500}}
    }
    const res=await activateNativeWindow({...target,method:'activate'},signal,call,inspect)
    assert.equal(sent,outcome==='missing'?0:1)
    assert.equal(checks,['confirmed','unconfirmed'].includes(outcome)?1:0)
    assert.equal(res.reason,({missing:'activation_target',denied:'foreground_denied',timeout:'activation_request',
      wrong:'activation_receipt',unconfirmed:'activation_unconfirmed'})[outcome])
    if(outcome==='confirmed')assert.equal(res.activation.checks,3)
    if(outcome==='unconfirmed')assert.equal(res.dispatched,true)
    if(outcome==='denied')assert.equal(res.dispatched,false)
  }
})

test('smart wait conditions are bounded and strictly validated on both sides',()=>{
  const click={method:'click',...target,x:1,y:2,snapshotId:randomUUID()}
  for (const verify of [{},{text:''},{text:'done',gone:true},{role:'Edit',enabled:1},{name:'x',timeoutMs:30001},
    {text:'a',intervalMs:0},{text:'ok',method:'click'},{role:'Button',windowId},{name:'a',stableMs:100,timeoutMs:100}])
    assert.throws(()=>computerAction({...click,verify}))
  for (const params of [{method:'waitForWindow',title:'test',titleIncludes:'te'},
    {method:'waitForElement',windowId,enabled:true},{method:'waitForIdle',windowId,stableMs:0},
    {method:'waitForText',windowId,text:'hello',useSystemInput:true},{method:'activate',windowId,verify:{text:'ok'}}])
    assert.throws(()=>computerAction({appId,...params}))
  const valid=computerAction({...click,verify:{role:'Text',gone:true}})
  assert.deepEqual(computerAction(valid),valid)
  assert.equal(valid.verify.timeoutMs,5000)
  for (const method of ['waitForWindow','waitForIdle','waitForChange','waitForText','waitForElement','waitForElementGone'])
    assert.ok(computerSpec[2].method.enum.includes(method))
})

test('smart waits distinguish JSON quoted values, transient matches, metadata and incomplete AX reads',async()=>{
  const text='Line 1\n"quoted"'
  const row='  - [1/2] Edit focused "field" = '+JSON.stringify(text)+' helpText="private" automationId="box" patterns=["Value", "Text"] bounds=[0,0,5,6]'
  const busy='- [3] Text "busy"'
  const selector={role:'Edit',automationId:'box',name:'field',enabled:true,value:text,stableMs:200}
  const match=await localWait('waitForElement',selector,[busy,row,busy,row,row,row])
  assert.equal(match.polls,6)
  assert.equal(match.verified,true)
  assert.equal(match.elementId,'1/2')
  assert.doesNotMatch(JSON.stringify(match),/private|field|quoted/)
  assert.equal((await localWait('waitForText',{text:'quoted'},[row])).verified,true)
  assert.equal((await localWait('waitForText',{text:'private'},[row])).reason,'wait_timeout')
  assert.equal((await localWait('waitForElement',{role:'Edit'},[row+'\n'+row])).reason,'wait_ambiguous')
  const {locator}=computerAction({method:'invoke',...target,locator:{role:'Button',name:'Save'}})
  const button='- [1] Button "Save"'
  assert.equal((await localWait('waitForElement',locator,['- [1] Button disabled "Save"',button])).polls,2)
  assert.equal((await localWait('waitForElement',locator,[button+'\n- [2] Button "Save"'])).reason,'wait_ambiguous')
  const gone={role:'Edit'}
  for (const missing of [{truncated:true},{hasUnreadableElements:true}]) {
    const partial={treeData:Buffer.from(busy),...missing}
    assert.equal((await localWait('waitForElementGone',gone,[partial])).reason,'wait_incomplete')
    assert.equal((await localWait('waitForIdle',{},[partial])).reason,'wait_incomplete')
  }
  assert.equal((await localWait('waitForElementGone',gone,['- [2] Edit "unfinished'])).reason,'wait_incomplete')
  assert.equal((await localWait('waitForElementGone',gone,[row,busy])).polls,2)
  assert.equal((await localWait('waitForChange',{},[busy,busy,row])).polls,3)
  assert.equal((await localWait('waitForIdle',{stableMs:200},[busy,row,row,row])).polls,4)
  assert.equal((await localWait('waitForText',{text:'done'},[{state:'blocked',reason:'desktop_unavailable'},row])).polls,1)
  assert.equal((await localWait('waitForText',{text:'field'},[{treeData:Buffer.from(row),recentActivity:'agent'}])).reason,'window_activity')
})

test('window waits ignore minimized windows, reject ambiguity and abort during the local sleep',async()=>{
  const win={windowId,title:'Save dialog'}
  const found=await localWait('waitForWindow',{titleIncludes:'Save'},[{windows:[{...win,minimized:true}]},{windows:[win]}])
  assert.equal(found.polls,2)
  assert.deepEqual(found.window,win)
  assert.equal((await localWait('waitForWindow',{title:win.title},[{windows:[win,win]}])).reason,'wait_ambiguous')
  const controller=new AbortController()
  let reads=0
  const action=computerAction({method:'waitForWindow',appId,title:'Missing'})
  const task=waitForDesktop(action,{signal:controller.signal,read:async()=>{reads++;return {state:'ok',windows:[]}}})
  setImmediate(()=>controller.abort())
  await assert.rejects(task,/abort/i)
  assert.equal(reads,1)
})

test('window transitions distinguish hidden, minimized, old, same-title and unrelated windows',async()=>{
  const source={windowId,title:'Original'}
  const old={windowId:'10:20:30',title:'Save'}
  const hidden={windowId:'10:20:31',title:'Save'}
  const fresh={windowId:'10:20:32',title:'Save',owned:true}
  const initial={windows:[source,{...old,minimized:true}],existing:['789','30','31']}
  const visible={windows:[source,old,hidden]}
  const next={windows:[...visible.windows,fresh]}
  const opened=await localWait('waitForNewWindow',{title:'Save',stableMs:100},[initial,visible,next,next])
  assert.equal(opened.polls,4)
  assert.equal(opened.window.windowId,fresh.windowId)
  assert.equal(opened.existing,undefined)
  assert.equal((await localWait('waitForDialog',{title:'Save'},[visible,next])).window.windowId,fresh.windowId)
  assert.equal((await localWait('waitForDialog',{},[{windows:[fresh]}])).reason,'wait_incomplete')
  assert.equal((await localWait('waitForNewWindow',{},[initial,{windows:[fresh,{...fresh,windowId:'10:20:33'}]}])).reason,'wait_ambiguous')
  assert.equal((await localWait('waitForNewWindow',{},[{windows:Array(100).fill(old),existing:[]}])).reason,'baseline_unavailable')
  const closed=await localWait('waitForWindowClosed',{},[{windows:[],closed:false},{windows:[{...source,minimized:true}]},{windows:[],closed:true}])
  assert.equal(closed.polls,3)
  assert.equal(closed.closed,true)
  const title=await localWait('waitForTitleChange',{titleIncludes:'New',stableMs:100},
    [initial,{windows:[{...source,title:'New...'}]},{windows:[{...source,title:'New title'}]}])
  assert.equal(title.polls,4)
  assert.equal(title.window.title,'New title')
  assert.equal((await localWait('waitForTitleChange',{title:source.title},[initial])).reason,'wait_timeout')
})

test('transition filters are data-only and cannot smuggle target IDs or other actions',()=>{
  const action={...target,method:'pressKey',key:'enter'}
  for (const verify of [{windowOpened:true},{windowOpened:{dialog:true,title:'Save'}},{windowClosed:true},
    {titleChanged:{titleIncludes:'ok'}},{changed:true},{changed:true,text:'ok'},{changed:true,name:'Busy',gone:true}]) {
    const validated=computerAction({...action,verify})
    assert.deepEqual(computerAction(validated),validated)
  }
  for (const verify of [{windowOpened:{appId}},{windowOpened:{dialog:1}},{windowOpened:{title:'A',titleIncludes:'B'}},
    {titleChanged:{dialog:true}},{windowOpened:'yes'},{windowClosed:1},{windowClosed:true,text:'ok'},
    {windowClosed:true,windowOpened:true},{titleChanged:false},{windowOpened:true,changed:true},
    {changed:false},{changed:true,gone:true},{changed:true,method:'click'},{changed:true,windowId}])
    assert.throws(()=>computerAction({...action,verify}))
  assert.throws(()=>computerAction({method:'waitForDialog',appId}))
  assert.throws(()=>computerAction({method:'waitForNewWindow',...target}))
  assert.throws(()=>computerAction({method:'waitForWindowClosed',...target,title:'X'}))
})

test('a failed or interrupted verification preserves dispatch and never retries input',async()=>{
  const signal=new AbortController().signal
  const verify={text:'Saved'}
  let reads=0
  const wait=async action=>{reads++;assert.equal(action.method,'waitForText');throw Error('private data')}
  for (const result of [{state:'blocked',executed:false},{state:'ok',dispatched:false},{state:'ok',dispatched:true,recentActivity:'agent'}])
    assert.ok(!(await verifyDesktopResult(result,verify,wait,signal)).verification?.verified)
  assert.equal(reads,0)
  const failed=await verifyDesktopResult({state:'ok',dispatched:true},verify,wait,signal)
  assert.equal(failed.verification.reason,'observation_failed')
  assert.equal(failed.dispatched,true)
  assert.equal(failed.executed,undefined)
  assert.doesNotMatch(JSON.stringify(failed),/private/)
  assert.equal(reads,1)
})

test('locators are bounded, revalidated on the helper and cannot overwrite a target or mix input paths',()=>{
  const locator={role:'Edit',automationId:'field',value:'old'}
  const params={...target,method:'setValue',locator,value:'new',verify:{role:'Edit',automationId:'field',value:'new'}}
  for (const invalid of [null,[],{},'field',{enabled:true},{name:'ok',enabled:false},{role:'Edit',gone:false},
    {...locator,elementId:'4'},{...locator,appId},{...locator,timeoutMs:30001},{...locator,intervalMs:10},
    {...locator,verify:{text:'wrong'}},{...locator,method:'click'}])
    assert.throws(()=>computerAction({...params,locator:invalid}))
  for (const invalid of [{snapshotId:randomUUID()},{elementId:'4'},{x:1,y:2},{text:'wrong'},
    {method:'getApps'},{method:'waitForElement'},{method:'click',x:10,y:15,value:undefined},
    {method:'click',elementId:'4',value:undefined},{method:'click',normalized:false,value:undefined},
    {method:'invoke',value:undefined,useSystemInput:true}])
    assert.throws(()=>computerAction({...params,...invalid}))
  const matched=computerAction(params)
  assert.equal(matched.locator.enabled,true)
  assert.equal(matched.locator.timeoutMs,5000)
  assert.equal(matched.locator.value,'old')
  assert.equal(matched.value,'new')
  assert.equal(matched.verify.value,'new')
  for(const action of [matched,{method:'click',count:2,modifiers:['ctrl']},{method:'invoke'},
    {method:'selectText',text:'a',prefix:'1'},{method:'performAction',action:'Toggle.Toggle'}]){
    const sent=computerAction({...target,locator,...action})
    assert.deepEqual(computerAction(sent),sent)
    assert.equal(sent.elementId,undefined)
    assert.equal(sent.snapshotId,undefined)
  }
})

test('locator dispatch gates old helpers, uses one request, preserves system input checks and validates receipts',async()=>{
  const {call,scope,discover,calls,prompts}=harness()
  scope.desktop.machine={computerProtocol:3,observationProtocol:1,performanceProtocol:1,inputProtocol:1,
    elementProtocol:1,waitProtocol:1,windowMessageProtocol:1}
  const locator={role:'Button',name:'Save'}
  assert.equal((await call('invoke',{locator})).reason,'helper_update_required')
  assert.equal(calls.length,0)
  assert.equal(prompts.length,0)
  scope.desktop.machine.locatorProtocol=1
  await assert.rejects(call('invoke',{locator}),/getApps/)
  await discover()
  const location={verified:true,polls:2,elapsedMs:252},verification={verified:true,polls:1,elapsedMs:15}
  const actions=[]
  scope.send=async a=>{
    actions.push(a)
    return {meta:{state:'ok',method:a.method,appId,windowId,location,verification,
      inputDelivery:a.useSystemInput?'system':'window-message',dispatched:true}}
  }
  const result=await call('click',{locator,verify:{text:'Saved'}})
  assert.deepEqual(result.location,location)
  assert.deepEqual(result.verification,verification)
  assert.equal(result.dispatched,true)
  assert.equal(actions.length,1)
  assert.equal(actions[0].locator.name,'Save')
  assert.ok(actions[0].treeOwner && actions[0].treeOwner===actions[0].clientOwner)
  assert.equal(actions[0].elementId,undefined)
  assert.equal(prompts.length,1)
  await call('click',{locator,useSystemInput:true})
  assert.deepEqual(prompts.map(p=>p.id),[appQuestion,inputQuestion])
  scope.send=async()=>({meta:{state:'ok',method:'invoke',appId,windowId,dispatched:true}})
  await assert.rejects(call('invoke',{locator}),/回执/)
  scope.send=async()=>({meta:{state:'error',reason:'wait_ambiguous',executed:false,
    location:{verified:false,polls:1,elapsedMs:12,reason:'wait_ambiguous'}}})
  const ambiguous=await call('invoke',{locator})
  assert.equal(ambiguous.executed,false)
  assert.equal(ambiguous.location.reason,'wait_ambiguous')
})

test('transitions gate old helpers and only register a validated window for the authorized app',async()=>{
  const {call,scope,discover,calls,prompts}=harness()
  scope.desktop.machine={computerProtocol:3,observationProtocol:1,performanceProtocol:1,inputProtocol:1,
    elementProtocol:1,waitProtocol:1,windowMessageProtocol:1,locatorProtocol:1}
  const params={key:'enter',verify:{windowOpened:{title:'Review',dialog:true}}}
  assert.equal((await call('pressKey',params)).reason,'helper_update_required')
  assert.equal((await call('pressKey',{key:'enter',verify:{changed:true}})).reason,'helper_update_required')
  assert.equal((await call('waitForDialog')).reason,'helper_update_required')
  assert.equal(calls.length,0)
  assert.equal(prompts.length,0)
  scope.desktop.machine.transitionProtocol=1
  await discover()
  const child='88:11:32'
  const row={windowId:child,title:'Review',isOnScreen:true,minimized:false,owned:true,path:'private'}
  const receipt={verified:true,polls:2,elapsedMs:250,method:'waitForDialog',appId,windowId,window:row}
  const meta={state:'ok',method:'pressKey',appId,windowId,inputDelivery:'window-message',dispatched:true}
  scope.send=async()=>({meta:{...meta,verification:{...receipt,window:{...row,owned:false}}}})
  await assert.rejects(call('pressKey',params),/归属/)
  scope.send=async()=>({meta:{...meta,verification:{...receipt,appId:'b'.repeat(24)}}})
  await assert.rejects(call('pressKey',params),/回执/)
  await assert.rejects(call('waitForWindowClosed',{windowId:child}),/getWindows/)
  scope.send=async()=>({meta:{...meta,verification:receipt}})
  const opened=await call('pressKey',params)
  assert.equal(opened.verification.window.windowId,child)
  assert.equal(opened.verification.window.path,undefined)
  scope.send=async()=>({meta:{state:'ok',...receipt,method:'waitForWindowClosed',windowId:child,closed:true}})
  assert.equal((await call('waitForWindowClosed',{windowId:child})).closed,true)
  await assert.rejects(call('waitForWindowClosed',{windowId:child}),/getWindows/)
  assert.equal(prompts.length,1)
})

test('host preserves bounded diagnostics for idle, activation and background input without leaking text',async()=>{
  const {call,discover,scope}=harness()
  scope.desktop.machine={computerProtocol:3,observationProtocol:1,performanceProtocol:1,inputProtocol:1,
    elementProtocol:1,waitProtocol:1,windowMessageProtocol:1}
  await discover()
  const idle={samples:1,changes:0,incomplete:0,lateSamples:1,maxReadMs:1200,stableForMs:0}
  scope.send=async()=>({meta:{state:'error',verified:false,polls:2,elapsedMs:2400,reason:'wait_sample_timeout',
    idle:{...idle,text:'private'},message:'timeout'}})
  assert.deepEqual((await call('waitForIdle')).idle,idle)
  const activation={stage:'request',checks:0,elapsedMs:12}
  scope.send=async()=>({meta:{state:'error',reason:'foreground_denied',message:'denied',dispatched:false,
    activation:{...activation,title:'private'}}})
  const denied=await call('activate')
  assert.equal(denied.dispatched,false)
  assert.deepEqual(denied.activation,activation)
  const effect={expected:'selectAll',status:'not_observed',verified:false,polls:2,elapsedMs:120}
  scope.send=async()=>({meta:{...target,method:'pressKey',state:'ok',inputDelivery:'window-message',
    dispatched:true,keyEffect:{...effect,selectedText:'private'}}})
  const result=await call('pressKey',{key:'ctrl+a'})
  assert.equal(result.dispatched,true)
  assert.equal(result.verified,false)
  assert.deepEqual(result.keyEffect,effect)
  assert.match(result.reminder,/未确认/)
  await assert.rejects(call('pressKey',{key:'ctrl+end'}),/效果/)
  scope.send=async()=>({meta:{state:'error',message:'需要前台',executed:false}})
  const missing=await call('sendKeyEvent',{key:'right',direction:'down',useSystemInput:true})
  assert.equal(missing.reason,'desktop_error')
  assert.equal(missing.message,'需要前台')
  assert.deepEqual(missing,JSON.parse(JSON.stringify(missing)))
})

test('smart wait protocol gates dispatch and binds exact window, caller, snapshot, and verification receipts',async()=>{
  const {call,scope,discover,calls,prompts}=harness()
  scope.desktop.machine={computerProtocol:3,observationProtocol:1,performanceProtocol:1,inputProtocol:1,elementProtocol:1}
  const args={key:'enter',verify:{text:'ok'}}
  assert.equal((await call('pressKey',args)).reason,'helper_update_required')
  assert.equal((await call('waitForText',{text:'ready'})).executed,false)
  assert.equal(calls.length,0)
  scope.desktop.machine.waitProtocol=1
  scope.desktop.machine.windowMessageProtocol=1
  await discover()
  const receipt={verified:true,polls:4,elapsedMs:760}
  const snapshotId=randomUUID()
  scope.send=async a=>({meta:{state:'ok',method:a.method,appId,windowId,elementId:'1/8',snapshotId,...receipt}})
  const match=await call('waitForElement',{role:'Button'})
  assert.equal(match.snapshotId,snapshotId)
  scope.send=async a=>({meta:{state:'ok',method:a.method,appId,windowId,verification:receipt,dispatched:true}})
  const invoke={elementId:match.elementId,snapshotId,verify:{text:'Saved'}}
  assert.deepEqual((await call('invoke',invoke)).verification,receipt)
  assert.equal(prompts.length,1)
  await assert.rejects(call('invoke',invoke),/快照/)
  scope.send=async()=>({meta:{state:'ok',method:'waitForText',appId,windowId:'1:1:1',...receipt}})
  await assert.rejects(call('waitForText',{text:'done'}),/不匹配/)
  scope.send=async()=>({meta:{state:'ok',dispatched:true}})
  await assert.rejects(call('pressKey',args),/回执/)
})

test('dsh approvals separate app discovery, content and input by caller and link',async()=>{
  const {call,prompts,scope,discover}=harness()
  await assert.rejects(call('getWindows'),/getApps/)
  assert.deepEqual((await call('getApps')).apps,[{name:'Test.exe',appId}])
  assert.equal(prompts.length,0)
  await call('getWindows')
  await call('activate')
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion])
  assert.equal(prompts[0].intent.kind,'approval')
  assert.equal(prompts[0].intent.subject.name,app.name)
  assert.ok(prompts[0].intent.display.detail.zh.includes(app.path))
  await call('pressKey',{useSystemInput:true,key:'Ctrl+A'})
  await call('typeText',{useSystemInput:true,text:'Unicode 中文'})
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion,inputQuestion])
  assert.ok(!JSON.stringify(prompts).includes('Unicode'))
  scope.exec.agent=caller()
  await assert.rejects(call('pressKey',{useSystemInput:true,key:'enter'}),/getApps/)
  await discover()
  scope.revision='new'
  await discover()
  scope.callerVersion=Symbol()
  await discover()
  scope.desktop={}
  await discover()
  assert.equal(prompts.length,6)
})

test('window messages never request or inherit system input and system consent remains independent',async()=>{
  const {call,scope,discover,prompts,calls,services}=harness()
  scope.desktop.machine={computerProtocol:3,windowMessageProtocol:1}
  const original=scope.send
  scope.send=async action=>{
    const result=await original(action)
    if (action.method==='pressKey' && !action.useSystemInput)
      return {meta:{...target,method:action.method,state:'ok',inputDelivery:'window-message',dispatched:true}}
    return result
  }
  await discover()
  for (const args of [{},{useSystemInput:false}]) {
    const reply=await call('pressKey',{key:'tab',...args})
    assert.equal(reply.inputDelivery,'window-message')
    assert.equal(reply.authorization.systemInput,'not_required')
    assert.equal(calls.at(-1).useSystemInput,false)
  }
  assert.equal((await call('typeText',{text:'test'})).reason,'system_input_required')
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion])
  const system=await call('pressKey',{key:'tab',useSystemInput:true})
  assert.equal(system.inputDelivery,'system')
  assert.equal(system.authorization.systemInput,'approved_now')
  assert.equal(calls.at(-1).useSystemInput,true)
  assert.equal((await call('pressKey',{key:'tab'})).inputDelivery,'window-message')
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion,inputQuestion])
  scope.revision='new'
  await discover()
  services.userQuestions.ask=async({questions:[q]})=>({answers:[{id:q.id,selected:[q.intent.reject]}]})
  const count=calls.length
  await assert.rejects(call('pressKey',{key:'tab',useSystemInput:true}),/系统键鼠/)
  assert.equal(calls.length,count)
  assert.equal((await call('pressKey',{key:'tab'})).inputDelivery,'window-message')
  assert.equal(calls.length,count+1)
})

test('background input fails closed on legacy helpers, missing components and invalid receipts',async()=>{
  const {call,scope,discover,prompts,calls}=harness()
  scope.desktop.machine={computerProtocol:3}
  await discover()
  const count=calls.length
  assert.equal((await call('pressKey',{key:'f8'})).reason,'helper_update_required')
  assert.equal(calls.length,count)
  for(const value of ['true',1,null,{},[]])
    assert.throws(()=>call('pressKey',{key:'f8',useSystemInput:value}),/useSystemInput/)
  const inherited=Object.assign(Object.create({useSystemInput:true}),target,{method:'pressKey',key:'f8'})
  assert.equal(computerAction(inherited).useSystemInput,false)
  assert.throws(()=>call('activate',{useSystemInput:true}),/useSystemInput/)
  assert.throws(()=>call('windowKey',{key:'f8'}),/method/)
  scope.desktop.machine.windowMessageProtocol=1
  const requests=[]
  scope.send=async action=>{
    requests.push(action)
    if (action.method==='getCapabilities') return {meta:{state:'ok',methods:['getCapabilities','pressKey','scroll'],
      native:{available:false,reason:'not_installed'}}}
    return {meta:{state:'blocked',reason:'not_installed',executed:false}}
  }
  const caps=await call('getCapabilities')
  assert.deepEqual(caps.windowMessageMethods,[])
  assert.deepEqual(caps.requiresSystemInput,['scroll','pressKey'])
  assert.equal((await call('pressKey',{key:'f8'})).executed,false)
  assert.equal(requests.length,2)
  assert.equal(requests[1].useSystemInput,false)
  scope.send=async()=>({meta:{state:'ok',inputDelivery:'system',dispatched:true}})
  await assert.rejects(call('pressKey',{key:'f8'}),/回执/)
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion])
})

test('native pointer coordinates account for DWM borders, refuse resize and never clamp',()=>{
  const outer={x:-530,y:10,width:419,height:238}
  const visible={x:-521,y:10,width:401,height:229}
  const before={outer,visible,aumid:'test'}
  const action={method:'click',x:40,y:55,width:419,height:238,frameAumid:'test',count:2,button:'right'}
  assert.deepEqual(messageParams(action,before,visible),{x:31,y:55,clickCount:2,mouseButton:'right'})
  assert.deepEqual(messageParams({...action,method:'mouseMove'},before,outer),{x:40,y:55,useSystemInput:false})
  const drag={...action,method:'drag',toX:409,toY:228}
  assert.deepEqual(messageParams(drag,before,visible),{fromX:31,fromY:55,toX:400,toY:228,durationMs:300,steps:20,mouseButton:'right'})
  for(const extra of [{x:8},{height:235},{frameAumid:'other'},{toX:410},{toY:229}])
    assert.throws(()=>messageParams({...drag,...extra},before,visible),/CUA_FRAME/)
  assert.throws(()=>messageParams(action,before,{...visible,x:-520}),/CUA_FRAME/)
  assert.throws(()=>messageParams({...action,useSystemInput:true},before,visible),/CUA_ROUTE/)
})

test('timings use only bounded numeric fields and control ownership rotates with the calling session',async()=>{
  const {scope,call,calls}=harness()
  const send=scope.send
  scope.desktop.machine={computerProtocol:3,performanceProtocol:1}
  scope.send=async action=>{
    const result=await send(action)
    result.meta.timings={workerStarts:1,workerStartMs:2.3,helperMs:6,nativeStartMs:-5,
      nativeRpcMs:'secret',path:'sensitive',nativeReuses:1.5,totalMs:-100}
    return result
  }
  await call('getApps')
  await call('getWindows')
  const {timings}=await call('screenshot')
  assert.equal(timings.workerStarts,1)
  assert.equal(timings.workerStartMs,2.3)
  assert.ok(timings.totalMs>=0 && timings.roundTripMs>=0 && timings.imageMs>=0)
  assert.doesNotMatch(JSON.stringify(timings),/secret|sensitive|nativeReuses|nativeStartMs/)
  const owner=calls[0].clientOwner
  assert.match(owner,/^[a-f0-9-]{36}$/)
  assert.ok(calls.every(a=>a.clientOwner===owner))
  scope.exec.agent=caller()
  await call('getApps',{clientOwner:owner})
  assert.notEqual(calls.at(-1).clientOwner,owner)
  scope.desktop.machine.performanceProtocol=0
  assert.equal((await call('getApps')).timings,undefined)
  assert.equal(calls.at(-1).clientOwner,undefined)
})

test('capabilities are scoped to the plugin and older pairings never receive unsupported methods',async()=>{
  const {scope,call,calls,prompts}=harness()
  scope.desktop.machine={computerProtocol:1,helperVersion:'0.2.2-beta.7'}
  const old=await call('getCapabilities')
  assert.equal(old.native.reason,'helper_update_required')
  assert.ok(!old.methods.includes('show'))
  assert.deepEqual(old.permissions,{accessibility:false,screenRecording:true})
  assert.equal(old.sessionLocked,null)
  assert.deepEqual(old.keyboard,['window'])
  assert.equal(old.systemInput,true)
  assert.equal(old.appLevelAccessibility,false)
  assert.equal(old.browser,false)
  assert.equal((await call('show')).reason,'helper_update_required')
  assert.equal(calls.length,0)
  scope.desktop.machine.computerProtocol=2
  scope.send=async action=>{
    assert.deepEqual(action,{method:'getCapabilities'})
    return {meta:{state:'ok',methods:['getCapabilities','show','getState','shell'],
      native:{version:'0.3.0-rc.5',available:true,accessibility:true,screenRecording:true,secret:'private'}}}
  }
  const result=await call('getCapabilities')
  assert.deepEqual(result.methods,['getCapabilities','show'])
  assert.equal(result.native.permissions.accessibility,true)
  assert.equal(result.native.secret,undefined)
  assert.equal(prompts.length,0)
  scope.send=async()=>({meta:{state:'ok'}})
  await assert.rejects(call('getCapabilities'),/能力响应无效/)
})

test('accessibility actions accept only typed native fields and bounded JSON',()=>{
  const common={...target,snapshotId:randomUUID(),elementId:'42/123'}
  const tree={...target,method:'getAccessibilityTree',details:true,includeMenus:false,showDiff:true,maxDepth:7,maxElements:150}
  assert.deepEqual(computerAction({...tree,selector:'other',appHandle:'private',treeOwner:'forged'}),tree)
  for (const [key,value] of [['maxDepth',0],['maxDepth',101],['maxElements',10001],['maxElements',1.5],['details','true'],['showDiff',null]])
    assert.throws(()=>computerAction({...tree,[key]:value}),new RegExp(key))
  for (const value of ['',false,0,1.5,'Hello\n测试']) {
    const action={...common,method:'setValue',value}
    assert.deepEqual(computerAction({...action,text:'ignored'}),action)
    assert.throws(()=>computerAction({...action,useSystemInput:true}),/useSystemInput/)
  }
  const perform={...common,method:'performAction',action:'RangeValue.SetValue',argument:{value:1}}
  assert.deepEqual(computerAction({...perform,methodName:'shell',selector:'untrusted'}),perform)
  const select={...common,method:'selectText',text:'word',selectionType:'cursor_before',prefix:'',suffix:'!'}
  assert.deepEqual(computerAction(select),select)
  for (const args of [{method:'invoke',elementId:''},{method:'invoke',snapshotId:'old'},
    {method:'setValue'},{method:'setValue',value:NaN},{method:'setValue',value:'x'.repeat(16385)},
    {method:'selectText',text:''},{...select,selectionType:'invalid'},
    {...perform,action:'show'},{...perform,action:'Open.File.run'},{...perform,argument:JSON.parse('{"__proto__":1}')},
    {...perform,argument:JSON.parse('[[[[[[[[[0]]]]]]]]]')}])
    assert.throws(()=>computerAction({...common,...args}),/参数无效/)
})

test('element targets never mix with coordinates, and older helpers reject them before sending',async()=>{
  const snap={snapshotId:randomUUID(),elementId:'42/99'}
  for (const extra of [{x:2,y:4},{relative:true},{normalized:false},{modifiers:['bad']},
    {button:'right',count:2},{elementId:'[42]'},{snapshotId:undefined}])
    assert.throws(()=>computerAction({method:'click',...target,...snap,...extra}),/参数无效/)
  assert.throws(()=>computerAction({method:'drag',...target,...snap,x:1,y:2,toX:3,toY:4}),/elementId/)
  assert.throws(()=>computerAction({method:'getActionSchema',...target,action:'other'}),/action/)
  assert.deepEqual(computerAction({method:'getActionSchema',...target,action:'Value.SetValue',argument:'omit'}),
    {method:'getActionSchema',...target,action:'Value.SetValue'})
  const {call,scope,calls}=harness()
  scope.desktop.machine={computerProtocol:3,windowMessageProtocol:1,inputProtocol:1}
  for (const method of ['listActions','click','mouseMove','getActionSchema']) {
    const reply=await call(method,method==='getActionSchema'?{action:'Value.SetValue'}:snap)
    assert.equal(reply.reason,'helper_update_required')
  }
  assert.equal(calls.length,0)
})

function multiFixture() {
  const fixture=harness()
  const {scope}=fixture
  scope.program=true
  scope.desktop.machine={computerProtocol:3,elementProtocol:1,windowMessageProtocol:1,inputProtocol:1,
    activityProtocol:1,performanceProtocol:1,observationProtocol:1}
  const second={appId:'e'.repeat(24),name:'Other.exe',path:'C:\\Other.exe'}
  const windows=[windowId,'123:456:800','123:456:801','123:456:802','123:456:803'].map(windowId=>
    ({windowId,outerSize:{width:1600,height:800}}))
  const send=scope.send
  scope.send=async a=>{
    const {method,appId,windowId}=a
    const meta={state:'ok',method,appId,windowId}
    assert.equal(a.clientOwner!==undefined,true)
    assert.equal(a.observationProtocol,1)
    if (windowId) assert.equal(a.clientOwner,a.inputOwner)
    if (method==='getApps') return {meta:{...meta,apps:[app,second]}}
    if (method==='getWindows') return {meta:{...meta,windows}}
    if (method==='getAccessibilityTree') return {meta:{...meta,snapshotId:randomUUID(),truncated:false,
      hasUnreadableElements:false,screenshotRetained:true,outerSize:{width:1600,height:800}},data:Buffer.from('[9] Button')}
    if (method==='listActions') return {meta:{...meta,actions:['Invoke.Invoke']}}
    if (method==='click'||method==='mouseMove') return {meta:{...meta,dispatched:true,inputDelivery:'window-message'}}
    return send(a)
  }
  return {...fixture,windows,second:{appId:second.appId,windowId:windows[2].windowId}}
}

test('multi-window observations survive discovery and passive hover without more images or approvals',async()=>{
  const {scope,discover,call,second,images,windows,prompts}=multiFixture()
  await discover()
  const sibling={windowId:windows[1].windowId}
  const shot=await call('screenshot')
  const tree=await call('getAccessibilityTree')
  const next=await call('screenshot',sibling)
  await call('getWindows',second)
  const other=await call('getAccessibilityTree',second)
  await discover()
  const element={elementId:'9',snapshotId:tree.snapshotId}
  const point={x:41,y:8,snapshotId:shot.snapshotId}
  assert.deepEqual((await call('listActions',element)).actions,['Invoke.Invoke'])
  await assert.rejects(call('click',{...point,...sibling}),/重新对目标窗口截图/)
  await assert.rejects(call('listActions',{...element,...second}),/快照/)
  const hover=await call('mouseMove',point)
  assert.equal(hover.observations.length,3)
  const first=hover.observations.find(o=>o.appId===appId && o.windowId===windowId)
  assert.equal(first.screenshotId,shot.snapshotId)
  assert.equal(first.treeId,tree.snapshotId)
  assert.equal((await call('click',point)).dispatched,true)
  await assert.rejects(call('click',point),/重新对目标窗口截图/)
  assert.equal((await call('listActions',{...element,...second,snapshotId:other.snapshotId})).state,'ok')
  assert.equal((await call('click',{...point,...sibling,snapshotId:next.snapshotId})).dispatched,true)
  assert.equal(images.length,2)
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion,appQuestion])
  const original=scope.exec.agent
  scope.exec.agent=caller()
  await discover()
  assert.deepEqual((await call('getWindows',second)).observations,[])
  await assert.rejects(call('listActions',{...element,...second,snapshotId:other.snapshotId}),/快照/)
  scope.exec.agent=original
  assert.equal((await call('listActions',{...element,...second,snapshotId:other.snapshotId})).state,'ok')
  scope.permissions={version:2,get:()=>undefined}
  await discover()
  await call('getWindows',second)
  await assert.rejects(call('listActions',{...element,...second,snapshotId:other.snapshotId}),/快照/)
})

test('duplicate app selectors cannot replay a consumed observation on the same window',async()=>{
  const {call,discover,second}=multiFixture()
  await discover()
  await call('getWindows',second)
  const alias={appId:second.appId,windowId}
  const first=await call('screenshot')
  const secondShot=await call('screenshot',alias)
  const result=await call('click',{x:6,y:7,snapshotId:first.snapshotId})
  assert.deepEqual(result.observations,[])
  await assert.rejects(call('click',{...alias,x:6,y:7,snapshotId:secondShot.snapshotId}),/重新对目标窗口截图/)
})

test('observations expire independently and are never renewed by passive reuse',async t=>{
  t.mock.timers.enable({apis:['Date']})
  const {call,discover,windows}=multiFixture()
  await discover()
  const a=await call('screenshot')
  t.mock.timers.tick(90000)
  const b=await call('screenshot',{windowId:windows[1].windowId})
  const point={snapshotId:a.snapshotId,x:5,y:6}
  await call('mouseMove',point)
  t.mock.timers.tick(30001)
  await assert.rejects(call('click',point),/重新对目标窗口截图/)
  const rows=await call('getWindows')
  assert.deepEqual(rows.observations.map(o=>o.screenshotId),[b.snapshotId])
})

test('per-pair LRU, resize, minimize and disappearance invalidate only affected observations',async()=>{
  const {call,discover,windows}=multiFixture()
  await discover()
  const shots=[]
  for (const {windowId} of windows.slice(0,4)) shots.push(await call('screenshot',{windowId}))
  const point=i=>({windowId:windows[i].windowId,snapshotId:shots[i].snapshotId,x:1,y:2})
  await call('mouseMove',point(0))
  const last=await call('screenshot',{windowId:windows[4].windowId})
  assert.equal(last.observations.length,4)
  await assert.rejects(call('click',point(1)),/重新对目标窗口截图/)
  windows[2].outerSize.width++
  windows[3].minimized=true
  windows.pop()
  const active=await call('getWindows')
  assert.deepEqual(active.observations.map(o=>o.screenshotId),[shots[0].snapshotId])
  await assert.rejects(call('click',point(2)),/重新对目标窗口截图/)
  await assert.rejects(call('click',point(3)),/重新对目标窗口截图/)
  assert.equal((await call('click',point(0))).dispatched,true)
})

test('coexisting pixel and AX observations preserve authorization, separate IDs and validate action receipts',async()=>{
  const {call,scope,discover,prompts}=harness()
  scope.desktop.machine={computerProtocol:3,elementProtocol:1,windowMessageProtocol:1,inputProtocol:1,activityProtocol:1}
  const send=scope.send
  const schema={type:'object',properties:{argument:{type:'string'}},required:['argument'],additionalProperties:false}
  let fault=false
  scope.send=async a=>{
    const {method}=a
    const meta={state:'ok',method,...target}
    if (method==='getAccessibilityTree') return {meta:{...meta,snapshotId:randomUUID(),truncated:false,
      hasUnreadableElements:false},data:Buffer.from('- [12] Button')}
    if (method==='screenshot') {
      const screenshot=await send(a)
      screenshot.meta.treeRetained=!fault
      return screenshot
    }
    if (method==='listActions') return {meta:{...meta,actions:fault?['bad action']:['Value.SetValue']}}
    if (method==='getActionSchema') return {meta:{...meta,action:a.action,schema:fault?{...schema,private:'forged'}:schema}}
    if (method==='mouseMove' || method==='click') {
      assert.equal(a.x,undefined)
      assert.ok(a.treeOwner && a.treeOwner===a.inputOwner)
      return {meta:{...meta,dispatched:true,inputDelivery:a.useSystemInput?'system':'window-message',
        hoverRoute:'window-message',systemPointerMoved:fault}}
    }
    return send(a)
  }
  await discover()
  const {snapshotId}=await call('getAccessibilityTree')
  const args={snapshotId,elementId:'12'}
  const shot=await call('screenshot')
  assert.equal(shot.treeRetained,true)
  await assert.rejects(call('mouseMove',{...args,snapshotId:shot.snapshotId}),/快照/)
  assert.deepEqual((await call('listActions',args)).actions,['Value.SetValue'])
  assert.deepEqual((await call('getActionSchema',{action:'Value.SetValue'})).schema,schema)
  const hover=await call('mouseMove',args)
  assert.equal(hover.systemPointerMoved,false)
  assert.equal(hover.authorization.systemInput,'not_required')
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion])
  const click=await call('click',{...args,useSystemInput:true,holdMs:90})
  assert.equal(click.authorization.systemInput,'approved_now')
  assert.equal(click.holdMs,90)
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion,inputQuestion])
  fault=true
  await assert.rejects(call('listActions',args),/动作列表/)
  await assert.rejects(call('getActionSchema',{action:'Value.SetValue'}),/参数定义/)
  await assert.rejects(call('mouseMove',args),/悬停/)
  assert.equal((await call('screenshot')).treeRetained,false)
  await assert.rejects(call('click',args),/快照/)
})

test('legacy tree snapshots belong to one window, caller and pairing, and never authorize pointer input',async()=>{
  const {call,scope,discover,prompts}=harness()
  scope.desktop.machine={computerProtocol:3}
  const send=scope.send,owners=[]
  scope.send=async action=>{
    const {appId,windowId,method,treeOwner}=action
    if (method==='getAccessibilityTree') {
      owners.push(treeOwner)
      return {meta:{method,appId,windowId,state:'ok',snapshotId:randomUUID(),truncated:true,hasUnreadableElements:true,
        appHandle:'private',windows:[{title:'private'}]},data:Buffer.from('- [42/123] Button "示例"')}
    }
    if (method==='invoke') {
      assert.equal(treeOwner,owners.at(-1))
      return {meta:{method,appId,windowId,state:'ok',dispatched:false}}
    }
    return send(action)
  }
  const observe=()=>call('getAccessibilityTree')
  const invoke=shot=>call('invoke',{snapshotId:shot.snapshotId,elementId:'42/123'})
  await assert.rejects(observe(),/getApps/)
  await discover()
  const first=await observe()
  assert.equal(first.truncated,true)
  assert.equal(first.hasUnreadableElements,true)
  assert.doesNotMatch(JSON.stringify(first),/private|treeOwner/)
  assert.match(first.tree,/示例/)
  assert.equal((await invoke(first)).dispatched,false)
  await assert.rejects(call('click',{snapshotId:first.snapshotId,x:0,y:0}),/重新/)
  const second=await observe()
  await assert.rejects(invoke(first),/快照/)
  const shot=await call('screenshot')
  await assert.rejects(invoke(shot),/快照/)
  await assert.rejects(invoke(second),/快照/)
  const third=await observe()
  scope.exec.agent=caller()
  await discover()
  await assert.rejects(invoke(third),/快照/)
  const other=await observe()
  assert.notEqual(owners.at(-1),owners[0])
  scope.desktop={machine:{computerProtocol:3}}
  await discover()
  await assert.rejects(invoke(other),/快照/)
  assert.ok(prompts.every(p=>p.id===appQuestion))
})

test('expired native observations cannot dispatch an action or request a keyboard grant',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1234})
  const {scope,call,discover,prompts}=harness()
  scope.desktop.machine={computerProtocol:3}
  await discover()
  let sends=0
  scope.send=async()=>{
    sends++
    return {meta:{method:'getAccessibilityTree',...target,state:'ok',snapshotId:randomUUID(),
      truncated:false,hasUnreadableElements:false},data:Buffer.from('- [42/123] Button')}
  }
  const {snapshotId}=await call('getAccessibilityTree')
  t.mock.timers.tick(120001)
  await assert.rejects(call('invoke',{snapshotId,elementId:'42/123'}),/快照/)
  assert.equal(sends,1)
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion])
})

test('older helpers, absent components and malformed tree replies do not yield element handles',async()=>{
  const {call,scope,discover}=harness()
  scope.desktop.machine={computerProtocol:2}
  assert.equal((await call('getAccessibilityTree')).reason,'helper_update_required')
  scope.desktop.machine.computerProtocol=3
  await discover()
  scope.send=async()=>({meta:{state:'ok',methods:['getCapabilities','show','invoke'],native:{available:false,reason:'not_installed'}}})
  assert.deepEqual((await call('getCapabilities')).methods,['getCapabilities','show'])
  const meta={state:'ok',...target,method:'getAccessibilityTree',snapshotId:randomUUID(),truncated:false,hasUnreadableElements:false}
  scope.send=async()=>({meta:{...meta,windowId:'9:8:7'},data:Buffer.from('secret')})
  await assert.rejects(call('getAccessibilityTree'),/不匹配/)
  scope.send=async()=>({meta,data:Buffer.alloc(256*1024+1)})
  await assert.rejects(call('getAccessibilityTree'),/响应无效/)
  await assert.rejects(call('invoke',{snapshotId:meta.snapshotId,elementId:'42/123'}),/快照/)
})

test('application methods are version gated and exclude paths, arguments and raw native handles',async()=>{
  const {scope,call,calls}=harness()
  scope.desktop.machine={computerProtocol:3,windowMessageProtocol:1}
  for(const method of ['listApps','findApps','app.launch','app.show']) {
    assert.ok(computerSpec[2].method.enum.includes(method))
    assert.equal((await call(method,{windowId:undefined})).reason,'helper_update_required')
  }
  assert.equal(calls.length,0)
  assert.deepEqual(computerAction({method:'findApps'}),{method:'findApps',query:null,offset:0,limit:50})
  for(const query of [[],false,'   ','x'.repeat(129),'cmd\n.exe','C:\\app.exe','file://x','\\\\share\\x'])
    assert.throws(()=>computerAction({method:'findApps',query}),/query/)
  for(const [k,v] of [['offset',-1],['offset',10001],['limit',0],['limit',1.2],['limit',101]])
    assert.throws(()=>computerAction({method:'listApps',[k]:v}),new RegExp(k))
  for(const k of ['selector','path','file','args','command','url','arguments','appHandle','useSystemInput','windowId'])
    assert.throws(()=>computerAction({method:'app.launch',appId,[k]:'blocked'}),new RegExp(k))
  assert.throws(()=>computerAction({method:'app.launch'}),/appId/)
})

test('discoveries stay scoped to the caller, launch is explicit and window access uses the verified app ID',async()=>{
  const {scope,call,prompts,calls}=harness()
  scope.desktop.machine={computerProtocol:3,applicationProtocol:1}
  const installed={appId,name:'Memo',path:'shell:AppsFolder\\Test.Memo!App',isRunning:false,selector:'Test.Memo!App'}
  const running={appId:'b'.repeat(24),name:'Memo',path:'C:\\Memo.exe',isRunning:true,appHandle:'secret'}
  const args={windowId:undefined}
  scope.send=async action=>{
    calls.push(action)
    const {method}=action
    const response={
      findApps:{apps:[installed],nextOffset:1,total:2},
      listApps:{apps:[running],nextOffset:null,total:1},
      'app.launch':{requestedAppId:appId,dispatched:true,alreadyRunning:false,app:running},
      'app.show':{appId:running.appId,windowId,restored:true,minimized:false,wasForeground:true,foreground:true,provider:'dsh-cua-windows'}
    }
    return {meta:{state:'ok',method,...response[method]}}
  }
  const found=await call('findApps',{...args,query:' Memo ',limit:1})
  assert.deepEqual(calls[0],{method:'findApps',query:'Memo',limit:1,offset:0})
  assert.deepEqual(found.apps,[{appId,name:'Memo',isRunning:false}])
  assert.equal(found.nextOffset,1)
  assert.equal((await call('app.show',args)).reason,'not_running')
  assert.equal(prompts.length,0)
  const agent=scope.exec.agent
  scope.exec.agent=caller()
  await assert.rejects(call('app.launch',args),/findApps/)
  scope.exec.agent=agent
  const launched=await call('app.launch',args)
  assert.equal(launched.windowReady,true)
  assert.equal(launched.appId,running.appId)
  assert.ok(!JSON.stringify(launched).includes('secret'))
  assert.match(prompts[0].intent.display.question.zh,/启动/)
  assert.equal(prompts[0].intent.remember,undefined)
  await assert.rejects(call('app.launch',args),/findApps/)
  const shown=await call('app.show',{...args,appId:launched.appId})
  assert.equal(shown.windowId,windowId)
  assert.equal(shown.restored,true)
  assert.equal(shown.wasForeground,true)
  assert.equal(shown.foreground,true)
  assert.equal(shown.authorization.application,'approved_now')
  assert.deepEqual((await call('listApps',args)).apps,[{appId:running.appId,name:'Memo',isRunning:true}])
  const again=await call('app.show',{...args,appId:running.appId})
  assert.equal(again.authorization.application,'reused')
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion,appQuestion])
  assert.deepEqual(calls[1],{method:'app.launch',appId})
})

test('a running app cannot bypass an executable refusal by switching discovery methods',async()=>{
  const {scope,call,services}=harness()
  scope.desktop.machine={computerProtocol:3,applicationProtocol:1}
  const scoped='d'.repeat(24)
  const legacy=scope.send
  const pathId=sha256(app.path).slice(0,24)
  scope.send=async action=>{
    if(action.method==='getApps') return {meta:{state:'ok',apps:[{...app,appId:pathId}]}}
    if(action.method==='listApps') return {meta:{state:'ok',method:'listApps',apps:[{...app,appId:scoped,isRunning:true}],total:1,nextOffset:null}}
    return legacy(action)
  }
  let prompts=0
  services.userQuestions.ask=async()=>{prompts++;return {answers:[{id:appQuestion,selected:['Deny']}]}}
  await call('getApps')
  await assert.rejects(call('getWindows',{appId:pathId}),/未获准/)
  await call('listApps',{windowId:undefined})
  await assert.rejects(call('app.show',{appId:scoped,windowId:undefined}),/未获准/)
  assert.equal(prompts,1)
})

test('denied launches never reach the helper and an unknown launch result is not replayed',async()=>{
  const {scope,call,services,prompts}=harness()
  const args={windowId:undefined}
  scope.desktop.machine={computerProtocol:3,applicationProtocol:1}
  const launched=[]
  scope.send=async action=>{
    if(action.method==='findApps') return {meta:{state:'ok',method:'findApps',apps:[{...app,isRunning:false}],total:1,nextOffset:null}}
    launched.push(action)
    return {meta:{state:'ok',method:'app.launch',requestedAppId:appId,alreadyRunning:false,dispatched:true}}
  }
  const allow=services.userQuestions.ask
  services.userQuestions.ask=async()=>({answers:[{id:appQuestion,selected:['Deny']}]})
  await call('findApps',args)
  await assert.rejects(call('app.launch',args),/未获准/)
  assert.equal(launched.length,0)
  scope.revision='new'
  services.userQuestions.ask=allow
  await call('findApps',args)
  const pending=await call('app.launch',args)
  assert.equal(pending.windowReady,false)
  assert.equal(pending.appId,undefined)
  await assert.rejects(call('app.launch',args),/findApps/)
  assert.equal(launched.length,1)
  assert.equal(prompts.length,1)
})

test('window attributes use the authorized name, preserve off-origin bounds, and handle old helpers',async()=>{
  const {scope,call,calls}=harness()
  await call('getApps')
  const legacy=(await call('getWindows')).windows[0]
  assert.equal(legacy.bounds,null)
  assert.equal(legacy.onCurrentSpace,null)
  const schema={windowId:undefined,action:'Invoke.Invoke'}
  scope.desktop.machine={computerProtocol:3,elementProtocol:1}
  assert.equal((await call('getActionSchema',schema)).reason,'helper_update_required')
  assert.equal(calls.length,2)
  const bounds={x:-1920,y:-1,width:960,height:600}
  const row={windowId,title:'Test',foreground:false,minimized:false,isOnScreen:true,
    appName:'untrusted',path:'private',bounds:{...bounds,handle:'secret'}}
  scope.send=async()=>({meta:{state:'ok',windows:[row]}})
  const {windows}=await call('getWindows')
  assert.deepEqual(windows,[{windowId,title:'Test',appName:app.name,foreground:false,minimized:false,
    isOnScreen:true,onCurrentSpace:null,bounds}])
  row.bounds.width=-4
  await assert.rejects(call('getWindows'),/窗口范围/)
  row.bounds=null
  row.windowId='forged'
  await assert.rejects(call('getWindows'),/窗口属性/)
})

test('show is app-scoped, refuses a different window and invalidates any previous frame',async()=>{
  const {scope,call,prompts}=harness()
  await assert.rejects(call('show'),/getApps/)
  await call('getApps')
  await assert.rejects(call('show'),/getWindows/)
  await call('getWindows')
  await assert.rejects(call('show',{windowId:'1:2:3'}),/getWindows/)
  const {snapshotId}=await call('screenshot')
  scope.send=async action=>{
    assert.deepEqual(action,{...target,method:'show'})
    return {meta:{state:'ok',windowId,provider:'win32',restored:true,minimized:false,foreground:false,foregroundChanged:false}}
  }
  const result=await call('show',{path:'ignored',methodName:'invoke'})
  assert.equal(result.restored,true)
  assert.equal(result.foregroundChanged,false)
  assert.deepEqual(result.authorization,{application:'reused',systemInput:'not_required'})
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion])
  await assert.rejects(call('click',{snapshotId,x:1,y:1}),/重新/)
  scope.send=async()=>({meta:{state:'ok',windowId:'1:2:3',provider:'win32',restored:true,minimized:false}})
  await assert.rejects(call('show'),/无法确认/)
  assert.throws(()=>computerAction({...target,method:'invoke'}),/snapshotId/)
  for(const method of ['confirmShow','prepareShow','inspectTreeTarget','getState','launchApp'])assert.throws(()=>computerAction({...target,method}),/method/)
})

test('advanced inputs reject ambiguous routes and scale both endpoints from the observed window',()=>{
  const snapshotId=randomUUID()
  const point={...target,snapshotId,x:500,y:0,toX:999,toY:750,method:'drag',relative:true}
  const action=computerAction(point)
  assert.equal(action.normalized,true)
  assert.deepEqual(computerAction(action),action)
  scalePosition(action,{width:1251,height:841,tree:true})
  assert.deepEqual([action.x,action.y,action.toX,action.toY],[625,0,1249,630])
  assert.throws(()=>scalePosition({...point},{width:10,height:20,tree:true}),/千分比/)
  for (const extra of [{x:1000},{y:-1},{toX:1.25},{toY:1000},{normalized:false},{relative:'true'}])
    assert.throws(()=>computerAction({...point,...extra}),/Computer Use/)
  for (const invalid of [
    {method:'sendKeyEvent',key:'ctrl+a',direction:'down'},{method:'sendKeyEvent',key:'win',direction:'down'},
    {method:'toggleMouse',direction:'up'},{method:'toggleMouse',button:'middle',direction:'toggle'},
    {method:'toggleMouse',button:'left',direction:'down',x:1,y:2},{method:'pressKey',key:'a',holdMs:1},
    {method:'click',snapshotId,x:1,y:2,holdMs:5001},{method:'click',snapshotId,x:1,y:2,holdMs:2501,count:2},
    {method:'paste',text:'\0'},{method:'paste',text:'a'.repeat(16385)},{method:'paste',text:'ok',format:'rtf'},
    {method:'releaseHeldInputs'},{method:'getHeldInputs'}])
    assert.throws(()=>computerAction({...target,...invalid}),/Computer Use/)
  for (const method of ['sendKeyEvent','toggleMouse','paste']) assert.ok(computerSpec[2].method.enum.includes(method))
})

test('old helpers cannot silently downgrade a hold, a split event or normalized coordinates',async()=>{
  const {scope,call,calls,prompts}=harness()
  scope.desktop.machine={computerProtocol:3,windowMessageProtocol:1,applicationProtocol:1}
  const point={snapshotId:randomUUID(),x:20,y:30}
  for(const [method,args] of [['click',{...point,holdMs:0}],['mouseMove',{...point,normalized:true}],
    ['toggleMouse',{button:'left',direction:'down'}],['sendKeyEvent',{key:'a',direction:'down'}],['paste',{text:'abc'}]]) {
    assert.equal((await call(method,{...args,useSystemInput:true})).reason,'helper_update_required')
  }
  assert.equal(calls.length,0)
  assert.equal(prompts.length,0)
  scope.send=async()=>({meta:{state:'ok',methods:['getCapabilities','paste','sendKeyEvent','toggleMouse'],
    native:{available:true,version:'0.3.0-rc.5',accessibility:true}}})
  assert.deepEqual((await call('getCapabilities')).methods,['getCapabilities'])
})

test('paste and held system events require consent, strip secrets and reuse the selected release route',async()=>{
  const {scope,discover,call,prompts}=harness()
  scope.desktop.machine={computerProtocol:3,windowMessageProtocol:1,inputProtocol:1}
  await discover()
  const calls=[]
  scope.send=async action=>{
    calls.push(action)
    return {meta:{...target,state:'ok',method:action.method,inputDelivery:action.useSystemInput?'system':'window-message',
      direction:action.direction,control:action.key,dispatched:true,text:'private',appHandle:'native-only',
      heldInputs:action.direction==='down'?[{method:action.method,control:action.key,useSystemInput:true}]:[]}}
  }
  const paste={text:'private\n文',format:'html'}
  assert.equal((await call('paste',paste)).reason,'system_input_required')
  assert.equal(calls.length,0)
  const result=await call('paste',{...paste,useSystemInput:true})
  assert.equal(result.clipboardReplaced,true)
  assert.equal(result.authorization.systemInput,'approved_now')
  assert.match(prompts.at(-1).intent.display.detail.zh,/剪贴板/)
  assert.doesNotMatch(JSON.stringify([result,prompts]),/private|native-only|inputOwner/)
  const down=await call('sendKeyEvent',{key:'F8',direction:'down',useSystemInput:true})
  assert.equal(down.heldInputs[0].control,'f8')
  const up=await call('sendKeyEvent',{key:'f8',direction:'up'})
  assert.equal(up.inputDelivery,'system')
  assert.equal(up.authorization.systemInput,'reused')
  assert.equal(calls.at(-1).useSystemInput,true)
  assert.equal(calls.at(-1).inputOwner,calls.at(-2).inputOwner)
  assert.deepEqual(prompts.map(p=>p.id),[appQuestion,inputQuestion])
  const other=harness()
  other.scope.desktop.machine=scope.desktop.machine
  await other.discover()
  other.services.userQuestions.ask=async()=>({answers:[{id:inputQuestion,selected:['Deny']}]})
  const before=other.calls.length
  await assert.rejects(other.call('paste',{...paste,useSystemInput:true}),/系统键鼠/)
  assert.equal(other.calls.length,before)
})

test('only a negotiated activity monitor exposes per-window notices and legacy helpers keep their capabilities',async()=>{
  const {scope,discover,call}=harness()
  const machine=scope.desktop.machine={computerProtocol:3,windowMessageProtocol:1,inputProtocol:1}
  await discover()
  scope.send=async()=>({meta:{state:'ok',methods:['getCapabilities','activate'],native:{available:false}}})
  assert.equal((await call('getCapabilities')).inputGap,undefined)
  machine.activityProtocol=1
  const fallback=await call('getCapabilities')
  assert.equal(fallback.recentActivityWindowMs,0)
  assert.equal(fallback.inputGap.activate.events,'all')
  scope.send=async()=>({meta:{state:'blocked',reason:'window_activity',recentActivity:'private',executed:false}})
  assert.equal((await call('activate')).recentActivity,undefined)
  scope.send=async()=>({meta:{state:'blocked',reason:'window_activity',recentActivity:'external-input',executed:false}})
  assert.equal((await call('activate')).recentActivity,'external-input')
})

function monitorRig() {
  const abort=new AbortController()
  const queue=[],calls=[]
  let time=0,closed=0,fail=false
  const connection={
    async call(method,params){
      calls.push(method)
      if (method==='getApp') return {running:true,appHandle:'local'}
      if (method==='listWindows') return [{windowId:'789'},{windowId:'790'}]
      if (method==='getState') {
        assert.equal(params.maxElements,1)
        return {...params,tree:'private'}
      }
      assert.equal(method,'takeWindowActivity')
      if (fail) throw Error('private')
      return queue.splice(0)
    },
    async close(){closed++}
  }
  const monitor=activitySession(abort.signal,[],{
    connect:async()=>connection,now:()=>time,
    inspect:async()=>({state:'ok',path:app.path})
  })
  const hit=(source='external-input',hwnd='789',handle='local')=>queue.push({appHandle:handle,windowId:hwnd,source})
  const run=(method,options={},dispatch=()=>({state:'ok'}))=>{
    const {owner='one',...params}=options
    const action={...target,method,...params}
    return monitor.run(action,owner,()=>dispatch(action,Object.getOwnPropertySymbols(action).map(s=>action[s])[0]))
  }
  return {run,hit,calls,abort,closed:()=>closed,advance:ms=>time+=ms,fail:()=>fail=true}
}

test('CUA window notices stay on target, invalidate stale actions and require a fresh observation',async()=>{
  const {run,hit,abort,closed,calls,advance}=monitorRig()
  const second={windowId:'123:456:790'}
  await run('screenshot')
  await run('getAccessibilityTree',second)
  hit('external-input','789','unbound')
  hit('external-input','790')
  assert.equal((await run('pressKey')).state,'ok')
  advance(31000) // a confirmed hit survives expiry of the native watch
  for (const method of ['invoke','pressKey','click']) {
    const blocked=await run(method,second,()=>assert.fail('stale dispatch'))
    assert.equal(blocked.reason,'window_activity')
    assert.equal(blocked.executed,false)
    assert.equal(blocked.recentActivity,'external-input')
    assert.doesNotMatch(JSON.stringify(blocked),/local|private|790/)
  }
  const failed=await run('screenshot',second,()=>({state:'error'}))
  assert.equal(failed.state,'error')
  assert.equal((await run('pressKey',second)).reason,'window_activity')
  const refreshed=await run('getAccessibilityTree',second)
  assert.equal(refreshed.recentActivity,'external-input')
  assert.equal((await run('invoke',second)).state,'ok')
  const count=calls.filter(s=>s==='getApp').length
  advance(30000)
  await run('screenshot',second)
  assert.equal(calls.filter(s=>s==='getApp').length,count+1)
  abort.abort()
  assert.equal(closed(),1)
})

test('activity from our own pipe is not a conflict, other callers and in-flight user input are',async()=>{
  const {run,hit,abort}=monitorRig()
  await run('screenshot')
  await run('screenshot',{owner:'two'})
  const click=await run('click',{},()=>{hit('agent');return {state:'ok',dispatched:true}})
  assert.equal(click.recentActivity,undefined)
  assert.equal((await run('click',{owner:'two'})).recentActivity,'agent')
  assert.equal((await run('click')).state,'ok')
  const interrupted=await run('pressKey',{},async(_,check)=>{
    hit()
    await check()
    assert.fail('dispatch after concurrent input')
  })
  assert.equal(interrupted.reason,'window_activity')
  const raced=await run('screenshot',{},()=>{hit();return {state:'ok',png:'private'}})
  assert.equal(raced.reason,'window_activity')
  assert.equal(raced.png,undefined)
  const fresh=await run('screenshot')
  assert.equal(fresh.recentActivity,'external-input')
  const sent=await run('click',{},()=>{hit();return {state:'ok',dispatched:true}})
  assert.equal(sent.dispatched,true)
  assert.equal(sent.recentActivity,'external-input')
  assert.equal((await run('click')).executed,false)
  abort.abort()
})

test('activity and monitor errors never block release or replay a dispatched action',async()=>{
  const {run,hit,fail,abort,calls}=monitorRig()
  await run('screenshot')
  hit()
  const before=calls.length
  const up=await run('sendKeyEvent',{direction:'up'},()=>{
    assert.equal(calls.length,before)
    return {state:'ok',dispatched:true}
  })
  assert.equal(up.dispatched,true)
  assert.equal((await run('paste')).reason,'window_activity')
  await run('screenshot')
  let count=0
  const result=await run('click',{},()=>{count++;fail();return {state:'ok',dispatched:true}})
  assert.equal(count,1)
  assert.equal(result.activityUnavailable,true)
  assert.equal(result.dispatched,true)
  assert.equal((await run('click',{},()=>assert.fail())).reason,'activity_unavailable')
  abort.abort()
})

test('native input-gap denials are sanitized and do not fall through to another route',async()=>{
  for(const reason of ['USER_ACTIVE','DESKTOP_QUEUE_TIMEOUT','INPUT_GAP_TIMEOUT']) {
    const rig=gestureRig()
    rig.fail('paste',reason)
    const result=await rig.act({method:'paste',text:'sensitive',format:'text',useSystemInput:true})
    assert.equal(result.reason,reason.toLowerCase())
    assert.equal(result.state,'blocked')
    assert.equal(result.executed,false)
    assert.doesNotMatch(JSON.stringify(result),/sensitive/)
    assert.equal(rig.calls.filter(c=>c.method==='paste').length,1)
  }
  assert.equal(gapBlock(Error('INPUT_UNAVAILABLE')).executed,undefined)
  assert.equal(gapBlock(Error('STALE_SNAPSHOT')),undefined)
})

function gestureRig(timeout=15000) {
  const abort=new AbortController(), calls=[], closed=[], held=[]
  let fail,error,deny=false
  const owner=randomUUID(),cue='a'.repeat(32)
  const responses={
    getCapabilities:{sessionLocked:false,permissions:{accessibility:true}},
    getApp:{appHandle:'bound',running:true},listWindows:[{windowId:'789'}],
    getState:{appHandle:'bound',windowId:'789',windows:[{windowId:'789',bounds:{x:0,y:0,width:500,height:300}}]}
  }
  async function call(method,args={}) {
    calls.push({method,...args})
    if (Object.hasOwn(responses,method)) return responses[method]
    if (method===fail) throw Error(error??'sensitive user value')
    if (method==='getHeldInputs') return held
    if (method==='releaseHeldInputs') return held.splice(0)
    if (method==='sendKeyEvent' || method==='toggleMouse') {
      if (args.direction==='down') held.push({appHandle:args.appHandle,windowId:args.windowId,
        kind:args.key?'key':'mouse',mode:args.useSystemInput?'system':'window',button:args.mouseButton,key:args.key})
      else held.splice(0)
    }
    return {dispatched:true,hoverRoute:'window-message',systemPointerMoved:false}
  }
  const session=inputSession(abort.signal,[],()=>{},{
    timeout,connect:async()=>({call,close:async()=>{closed.push(true);held.length=0}}),
    inspect:async()=>deny?{state:'error',message:'foreground'}:{state:'ok',path:app.path,outer:{x:0,y:0,width:500,height:300}},
  })
  const act=(action,who=owner)=>session.dispatch({...target,...action},who,cue)
  return {act,session,cue,calls,closed,held,abort,fail:(method,code)=>{fail=method;error=code},deny:()=>deny=true}
}

test('native event lifetime is scoped to the caller, target, route and turn, including timeout and abort',async()=>{
  const down={method:'toggleMouse',button:'left',direction:'down',useSystemInput:true}
  const empty=gestureRig()
  assert.equal((await empty.act({...down,useSystemInput:false})).executed,false)
  assert.equal((await empty.act({method:'paste',text:'test'})).reason,'system_input_required')
  assert.equal(empty.calls.length,0)
  for(const path of ['turn','timeout','abort','caller','window','route','duplicate','error']) {
    const rig=gestureRig(path==='timeout'?20:15000)
    assert.equal((await rig.act(down)).dispatched,true,path)
    await rig.session.clear('b'.repeat(32))
    assert.equal(rig.closed.length,0)
    if(path==='turn') await rig.session.clear(rig.cue)
    if(path==='timeout') await new Promise(resolve=>setTimeout(resolve,70))
    if(path==='abort'){rig.abort.abort();await rig.session.clear()}
    if(path==='caller') assert.equal((await rig.act(down,randomUUID())).executed,false)
    if(path==='window') assert.equal((await rig.act({...down,windowId:'999:1:2'})).executed,false)
    if(path==='route') assert.equal((await rig.act({...down,useSystemInput:false,direction:'up'})).executed,false)
    if(path==='duplicate') assert.equal((await rig.act(down)).executed,false)
    if(path==='error'){
      rig.fail('toggleMouse')
      const result=await rig.act({...down,direction:'up'})
      assert.equal(result.state,'error')
      assert.doesNotMatch(JSON.stringify(result),/sensitive/)
    }
    assert.equal(rig.held.length,0,path)
    assert.equal(rig.closed.length,1,path)
    if (path!=='abort') assert.ok(rig.calls.some(c=>c.method==='releaseHeldInputs'),path)
    assert.equal(rig.calls.filter(c=>c.direction==='down').length,1)
  }
})

test('native system key and click receipts use one verified target and never resend a paste',async()=>{
  const rig=gestureRig()
  const key={method:'sendKeyEvent',key:'shift',useSystemInput:true}
  const down=await rig.act({...key,direction:'down'})
  assert.equal(down.heldInputs[0].control,'shift')
  assert.equal((await rig.act({...key,direction:'up'})).dispatched,true)
  assert.equal(rig.closed.length,1)
  const click={method:'click',x:22,y:33,width:500,height:300,button:'right',count:1,holdMs:150,useSystemInput:true}
  await rig.act(click)
  assert.deepEqual(rig.calls.find(c=>c.method==='click'),{method:'click',appHandle:'bound',windowId:'789',
    x:22,y:33,mouseButton:'right',clickCount:1,holdMs:150,useSystemInput:true})
  const paste={method:'paste',text:'<p>hello</p>',format:'html',useSystemInput:true}
  rig.fail('paste')
  const failed=await rig.act(paste)
  assert.equal(failed.state,'error')
  assert.equal(failed.executed,undefined)
  assert.doesNotMatch(JSON.stringify(failed),/hello|sensitive/)
  rig.deny()
  assert.equal((await rig.act(paste)).executed,false)
  const attempts=rig.calls.filter(c=>c.method==='paste')
  assert.equal(attempts.length,1)
  assert.deepEqual(attempts[0],{method:'paste',text:paste.text,format:'html',appHandle:'bound',windowId:'789',
    maxElements:2000,maxDepth:25,maxClipboardBytes:32*1024*1024,pasteReadTimeoutMs:1000})
})

test('pointer options survive two validation passes or fail before any dispatch',()=>{
  const point={...target,snapshotId:randomUUID(),x:15,y:50}
  const drag={method:'drag',...point,toX:78,toY:77}
  const click={method:'click',...point}
  const scroll={method:'scroll',...point,useSystemInput:true}
  const clickOptions={modifiers:['CTRL','alt','WIN','shift'],mouseButton:'middle'}
  const normalized=computerAction({...click,...clickOptions})
  assert.deepEqual(normalized.modifiers,['ctrl','alt','win','shift'])
  assert.equal(normalized.button,'middle')
  for (const input of [normalized,{...drag,button:'right',modifiers:['control','shift']},
      {...scroll,deltaLinesX:-10},{...scroll,deltaLinesY:10},{...scroll,lines:-20},
      {...click,mouseButton:'left',button:'left',clickCount:2,count:2}]) {
    const action=computerAction(input)
    assert.deepEqual(computerAction(action),action)
  }
  for (const value of [null,'ctrl',{},['command'],['control','ctrl'],['alt','ALT'],['ctrl',false],Array(1)])
    assert.throws(()=>computerAction({...click,modifiers:value}),/modifiers/)
  for (const extra of [
    {...click,button:'right',mouseButton:'left'},{...click,count:2,clickCount:1},
    {...click,clickCount:2,button:'middle'},{...click,modifer:['ctrl']},{...click,deltaLinesX:2},
    {...drag,button:null},{...drag,mouseButton:'x1'},{...drag,count:2},{...drag,holdMs:30},
    {...drag,method:'mouseMove'},{...point,method:'mouseMove',modifiers:['alt']},
    {...scroll,button:'left',lines:1},{...scroll,lines:1,deltaLinesY:1},
    {...scroll,deltaLinesX:0,deltaLinesY:0},{...scroll,deltaLinesX:1.2},
    {...scroll,deltaLinesX:11},{...scroll,deltaLinesY:-11},{...scroll,deltaLinesX:null},
    {method:'pressKey',...target,key:'a',modifiers:['ctrl']}
  ]) assert.throws(()=>computerAction(extra),/参数无效/)
})

test('older helpers cannot silently drop modifiers, drag buttons or native wheel axes',async()=>{
  const {call,calls,prompts,scope}=harness()
  scope.desktop.machine={computerProtocol:3,windowMessageProtocol:1,inputProtocol:1,elementProtocol:1}
  const p={snapshotId:randomUUID(),x:1,y:2}
  for(const [method,args] of [
    ['click',{...p,modifiers:['ctrl']}],['click',{snapshotId:p.snapshotId,elementId:'42',modifiers:['shift']}],
    ['drag',{...p,toX:4,toY:8,button:'right'}],['scroll',{...p,deltaLinesX:-2,useSystemInput:true}]
  ]){
    const result=await call(method,args)
    assert.equal(result.reason,'helper_update_required')
    assert.equal(result.executed,false)
  }
  assert.equal(prompts.length,0)
  assert.equal(calls.length,0)
})

test('dual-axis scrolling needs explicit system access and preserves scaled coordinates',async()=>{
  const {call,calls,prompts,scope,discover}=harness()
  scope.desktop.machine={computerProtocol:3,windowMessageProtocol:1,inputProtocol:1,pointerProtocol:1}
  const original=scope.send
  scope.send=async action=>{
    const reply=await original(action)
    if (action.method==='scroll') Object.assign(reply.meta,{...target,method:'scroll',inputDelivery:'system',dispatched:true})
    return reply
  }
  await discover()
  const {snapshotId}=await call('screenshot')
  const p={snapshotId,x:12,y:23,deltaLinesX:-1,deltaLinesY:3}
  assert.equal((await call('scroll',p)).reason,'system_input_required')
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion])
  const reply=await call('scroll',{...p,useSystemInput:true})
  assert.equal(reply.provider,'dsh-cua-windows')
  assert.equal(reply.authorization.systemInput,'approved_now')
  const {inputOwner,...action}=calls.at(-1)
  assert.ok(inputOwner)
  assert.deepEqual(action,{...target,...p,method:'scroll',useSystemInput:true,x:25,y:47})
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion,inputQuestion])
})

test('native pointer dispatch preserves drag options and both wheel axes without replay',async()=>{
  const rig=gestureRig()
  const point={x:22,y:33,width:500,height:300}
  const bound={appHandle:'bound',windowId:'789'}
  const drag={method:'drag',...point,toX:48,toY:60,button:'right',modifiers:['ctrl','shift'],useSystemInput:true}
  assert.equal((await rig.act(drag)).dispatched,true)
  assert.deepEqual(rig.calls.at(-1),{...bound,method:'drag',fromX:22,fromY:33,toX:48,toY:60,
    mouseButton:'right',modifiers:['ctrl','shift'],durationMs:300,steps:20,useSystemInput:true})
  const scroll={method:'scroll',...point,deltaLinesX:-5,deltaLinesY:3}
  assert.equal((await rig.act(scroll)).reason,'system_input_required')
  rig.fail('scroll','TIMEOUT')
  const failed=await rig.act({...scroll,useSystemInput:true})
  assert.equal(failed.state,'error')
  assert.equal(failed.executed,undefined)
  assert.deepEqual(rig.calls.filter(c=>c.method==='scroll'),[{...bound,method:'scroll',x:22,y:33,deltaLinesX:-5,deltaLinesY:3}])
})

test('scroll requires a snapshot, both pixel coordinates and a nonzero line count',async()=>{
  const [,description,schema]=computerSpec
  assert.match(description,/scroll 必填 appId、windowId、snapshotId、x、y、useSystemInput/)
  for (const name of ['snapshotId','x','y','lines']) assert.match(schema[name].description,/scroll.*必填/)
  const {call,discover,calls,prompts}=harness()
  await discover()
  const {snapshotId}=await call('screenshot')
  const args={snapshotId,x:0,y:399,lines:-20}
  for (const k of Object.keys(args)) {
    assert.throws(()=>call('scroll',{...args,[k]:undefined}),new RegExp('缺少 '+k+'$'))
  }
  assert.throws(()=>call('scroll',{...args,lines:0}),/lines/)
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion])
  assert.equal((await call('scroll',args)).reason,'system_input_required')
  assert.equal((await call('scroll',{...args,useSystemInput:false})).executed,false)
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion])
  const result=await call('scroll',{...args,useSystemInput:true})
  assert.deepEqual(calls.at(-1),{...target,method:'scroll',snapshotId,x:1,y:799,lines:-20,useSystemInput:true})
  assert.deepEqual(result.authorization,{application:'reused',systemInput:'approved_now'})
  await assert.rejects(call('scroll',args),/重新/)
})

test('reports new and reused decisions independently without forwarding authorization to Windows',async()=>{
  const {call,scope,prompts,calls}=harness()
  const unused={application:'not_required',systemInput:'not_required'}
  assert.deepEqual((await call('getApps')).authorization,unused)
  assert.deepEqual((await call('getWindows')).authorization,{...unused,application:'approved_now'})
  const shot=await call('screenshot')
  assert.deepEqual(shot.authorization,{...unused,application:'reused'})
  assert.deepEqual(JSON.parse(computerOutput.render({},shot)[0].text).authorization,shot.authorization)
  assert.deepEqual((await call('pressKey',{useSystemInput:true,key:'tab'})).authorization,{application:'reused',systemInput:'approved_now'})
  assert.deepEqual((await call('typeText',{useSystemInput:true,text:'hello'})).authorization,{application:'reused',systemInput:'reused'})
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion,inputQuestion])
  assert.ok(calls.every(a=>!Object.hasOwn(a,'authorization')))
  scope.desktop={}
  await call('getApps')
  assert.equal((await call('getWindows')).authorization.application,'approved_now')
  assert.equal((await call('pressKey',{useSystemInput:true,key:'tab'})).authorization.systemInput,'approved_now')
})

test('an explicit denial of either approval card blocks dispatch and is not silently retried',async()=>{
  for(const deny of [appQuestion,inputQuestion]) {
    const {services,call,calls}=harness()
    const asked=[]
    services.userQuestions.ask=async({questions:[q]})=>{
      asked.push(q.id)
      assert.equal(q.intent.kind,'approval')
      assert.equal(q.intent.always,undefined)
      assert.deepEqual(q.options.map(o=>o.label),[q.intent.approve,q.intent.reject])
      return {answers:[{id:q.id,selected:[q.id===deny ? q.intent.reject : q.intent.approve]}]}
    }
    await call('getApps')
    if (deny===inputQuestion) await call('getWindows')
    for(let i=0;i<2;i++) await assert.rejects(deny===appQuestion ? call('getWindows') :
      call('pressKey',{useSystemInput:true,key:'enter'}),/未获准/)
    assert.deepEqual(asked,deny===appQuestion?[appQuestion]:[appQuestion,inputQuestion])
    assert.deepEqual(calls.map(a=>a.method),deny===appQuestion?['getApps']:['getApps','getWindows'])
    if (deny===inputQuestion) assert.equal((await call('screenshot')).state,'ok')
  }
})

test('denied, unavailable, custom and stale answers cannot cause input',async()=>{
  const {services,discover,call,calls,scope}=harness()
  await discover()
  let tries=0
  services.userQuestions.ask=async()=>{tries++; return {answers:[{id:inputQuestion,selected:['Allow for this session'],custom:'Deny'}]}}
  for(let i=0;i<2;i++) await assert.rejects(call('pressKey',{useSystemInput:true,key:'Enter'}),/未获准/)
  assert.equal(tries,1)
  scope.exec.agent=caller()
  await call('getApps')
  services.userQuestions.ask=async()=>{throw new Error('cancelled')}
  await assert.rejects(call('getWindows'),/cancelled/)
  scope.check=async()=>{}
  services.userQuestions=null
  await assert.rejects(call('getWindows'),/授权不可用/)
  assert.deepEqual(calls.map(x=>x.method),['getApps','getWindows','getApps'])
})

test('revocation during an application prompt blocks execution and concurrent reentry',async()=>{
  const {services,call,calls,scope}=harness()
  let changed=false
  scope.check=async()=>{if(changed) throw new Error('changed')}
  await call('getApps')
  services.userQuestions.ask=async()=>{
    await assert.rejects(call('getApps'),/等待/)
    changed=true
    return {answers:[{id:appQuestion,selected:['Allow for this session']}]}
  }
  await assert.rejects(call('getWindows'),/changed/)
  assert.equal(calls.length,1)
})

test('screenshots use dsh image attachments and model pixels, reject stale and out-of-range actions',async()=>{
  const {call,discover,images,calls,services}=harness()
  await discover()
  const image=await call('screenshot')
  assert.equal(images[0].mediaType,'image/png')
  assert.equal(image.pixelWidth,800)
  assert.deepEqual([image.width,image.height,image.pixelHeight],[400,200,400])
  const parts=computerOutput.render({},image)
  assert.equal(parts[1].type,'image')
  assert.equal(parts[1].attachment.id,'test')
  assert.ok(!parts[0].text.includes('attachment'))
  const point={x:799,y:0,snapshotId:image.snapshotId}
  await assert.rejects(call('click',{...point,x:800}),/超出/)
  await call('drag',{...point,toX:10,toY:399,useSystemInput:true})
  assert.deepEqual(calls.at(-1),{...target,method:'drag',x:1599,y:1,toX:21,toY:799,snapshotId:point.snapshotId,useSystemInput:true})
  await assert.rejects(call('click',point),/重新/)
  services.llm.resolveModelInfo=()=>({inputModalities:['text']})
  await assert.rejects(call('screenshot'),/图片输入/)
  assert.equal(calls.at(-1).method,'drag')
})

test('only pre-dispatch BAD_INTENT can downgrade app choices on older dsh hosts',async()=>{
  for (const outcome of ['Always allow','Always deny','timeout','cancel']) {
    const {call,services,scope}=harness()
    const saved=[], controller=new AbortController()
    scope.signal=controller.signal
    scope.permissions={version:0,get(){},save:async(_,name,allow)=>saved.push(allow)}
    let count=0
    services.userQuestions.ask=async({questions:[q]})=>{
      if (++count===1) {
        assert.ok(q.intent.remember)
        if (outcome==='timeout') throw new Error('timeout')
        if (outcome==='cancel') controller.abort()
        throw Object.assign(new Error('unsupported approval options'),{code:'BAD_INTENT'})
      }
      assert.equal(q.intent.remember,undefined)
      assert.equal(q.intent.always,'Always allow')
      assert.deepEqual(q.options.map(o=>o.label),[q.intent.approve,q.intent.reject,q.intent.always])
      return {answers:[{id:q.id,selected:[outcome]}]}
    }
    await call('getApps')
    if (outcome==='Always allow') assert.equal((await call('getWindows')).authorization.application,'saved_now')
    else await assert.rejects(call('getWindows'),outcome==='cancel'?/abort/i:outcome==='timeout'?/timeout/:/未获准/)
    assert.equal(count,outcome.startsWith('Always')?2:1)
    assert.deepEqual(saved,outcome==='Always allow'?[true]:[])
  }
})

test('DSH native remember choices are scoped, revocable and never grant system input',async()=>{
  const dir=await mkdtemp(join(process.env.VM_TEST_DIR||tmpdir(),'app-permissions-'))
  const scopeId=['workspace','host','account']
  const h=harness()
  h.scope.permissions=await appPermissions(dir,scopeId)
  h.services.userQuestions.ask=async({questions:[q]})=>{
    h.prompts.push(q)
    assert.equal(q.id,appQuestion)
    assert.deepEqual(q.intent.remember,{approve:'Always allow',reject:'Always deny'})
    assert.equal(q.intent.always,undefined)
    return {answers:[{id:q.id,selected:[q.intent.remember.approve]}]}
  }
  await h.call('getApps')
  assert.equal((await h.call('getWindows')).authorization.application,'saved_now')
  const next=harness()
  next.scope.permissions=await appPermissions(dir,scopeId)
  await next.call('getApps')
  assert.equal((await next.call('getWindows')).authorization.application,'remembered')
  assert.equal(next.prompts.length,0)
  await next.call('pressKey',{useSystemInput:true,key:'tab'})
  assert.equal(next.prompts.length,1)
  assert.equal(next.prompts[0].id,inputQuestion)
  assert.equal(next.prompts[0].intent.remember,undefined)
  for (const i of [0,1,2]) {
    const other=[...scopeId]
    other[i]='different'
    assert.equal((await appPermissions(dir,other)).list().length,0)
  }
  await next.scope.permissions.forget(next.scope.permissions.list()[0].id,async()=>{})
  assert.equal((await appPermissions(dir,scopeId)).list().length,0)
  await assert.rejects(next.call('getWindows'),/getApps/)
  next.services.userQuestions.ask=async({questions:[q]})=>({answers:[{id:q.id,selected:[q.intent.remember.reject]}]})
  await next.call('getApps')
  await assert.rejects(next.call('getWindows'),/未获准/)
  const last=harness()
  last.scope.permissions=await appPermissions(dir,scopeId)
  await last.call('getApps')
  await assert.rejects(last.call('getWindows'),/未获准/)
  assert.equal(last.prompts.length,0)
})

test('one application and one input card survive agent wrapper changes in the same live chat',async()=>{
  const h=harness()
  await h.discover()
  await h.call('pressKey',{key:'tab',useSystemInput:true})
  h.scope.exec.agent={session:h.scope.exec.agent.session}
  await h.call('pressKey',{key:'tab',useSystemInput:true})
  assert.equal(h.prompts.length,2)
  h.scope.exec.agent={session:{header:{origin:'subagent'}}}
  await assert.rejects(h.call('getApps'),/主对话/)
})

test('native prepare frames dispatch exactly once and never delay a nonwaiting operation',async()=>{
  const request={id:'r',method:'invoke',params:{elementId:'private'}}
  const pointer={x:22,y:33,gesture:{kind:'click',count:1}}
  for (const wait of [true,false]) {
    const order=[]
    const reply={id:'r',result:{dispatched:true}}
    const exchange=async message=>{
      order.push(message)
      return message.type==='dispatch'?reply:{type:'prepare',requestId:'r',wait,pointer}
    }
    const result=await preparedRequest(exchange,async()=>{order.push('read');return reply},request,async(p,canWait)=>{
      assert.deepEqual(p,pointer)
      assert.equal(canWait,wait)
      order.push('point')
      if (!wait) return new Promise(()=>{})
      throw Error('visual worker unavailable')
    })
    assert.equal(result,reply)
    assert.deepEqual(order,[{...request,prepare:true},'point',wait?{type:'dispatch',id:'r'}:'read'])
  }
  let calls=0
  await assert.rejects(preparedRequest(async()=>{calls++;return {type:'prepare',requestId:'other',wait:true}},
    assert.fail,request,assert.fail),/CUA_REPLY/)
  assert.equal(calls,1)
  const denied={id:'r',error:{code:'USER_ACTIVE'}}
  assert.equal(await preparedRequest(async()=>denied,assert.fail,request,assert.fail),denied)
})

test('element hints use provider pixels and exact snapshot bounds without forwarding tree content',()=>{
  const outer={x:-410,y:-80,width:392,height:300},visible={x:-402,y:-80,width:376,height:292}
  const before={outer,visible}
  const text='  - [42/8] Edit "private bounds=[1,2,3,4]" bounds=[-390,-40,81,35]\n'+
    '- [42/9] Edit "spoof bounds=[-390,-40,80,35]"\n'+
    '- [43] Button bounds=[-999,0,50,5]\n- [44] Menu bounds=[1,2,-10,5]'
  const geo=elementGeometry(text,visible,before)
  const target={method:'selectText',elementId:'42/8'}
  assert.equal(geo.centers.size,1)
  assert.deepEqual(elementHint(target,geo,before),{x:60,y:57,width:392,height:300})
  assert.deepEqual(elementHint(target,geo,before,{x:20.9,y:30.3}),{x:28,y:30,width:392,height:300})
  assert.equal(elementHint(target,geo,before,{x:376,y:1}),undefined)
  assert.equal(elementHint(target,geo,{...before,outer:{...outer,width:400}}),undefined)
  assert.equal(elementGeometry(text,{...outer,x:50},before),undefined)
  assert.equal(elementHint({...target,elementId:'42/9'},geo,before),undefined)
  assert.equal(elementHint(target,elementGeometry(text+'\n'+text,visible,before),before),undefined)
  assert.equal(pointerHint({method:'drag'},{x:0,y:0,toX:-1,toY:0},outer),undefined)
})

test('virtual cursor packets have a bounded handshake, matching tickets and no key or element content',async()=>{
  const abort=new AbortController(),packets=[]
  const {PassThrough}=await import('node:stream')
  const proc=new EventEmitter()
  proc.stdout=new PassThrough()
  proc.stdin={on(){},write(data){packets.push(JSON.parse(data))},end(){proc.stdout.end();setImmediate(()=>proc.emit('exit'))}}
  const worker=animationWorker(abort.signal,assert.fail,()=>proc,'C:\\Windows')
  const action={...target,method:'invoke',text:'private',elementId:'private',argument:'private'}
  const hint={x:10,y:15,width:300,height:200,tree:'private'}
  await worker.hold('turn',action)
  let reached=false
  const ack=worker.point('turn',action,hint,true).then(()=>{reached=true})
  const packet=packets.at(-1)
  assert.equal(packet.point,true)
  assert.equal(packet.ticket,1)
  assert.doesNotMatch(JSON.stringify(packets.slice(1)),/private/)
  proc.stdout.write('2\n')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(reached,false)
  proc.stdout.write('1\n')
  await ack
  assert.equal(reached,true)
  assert.equal(worker.point('turn',action,hint,false),undefined)
  const systemAck=worker.point('turn',{...action,useSystemInput:true},hint,true)
  assert.deepEqual(packets.at(-1),{...packet,ticket:2},'identical animation for both input routes')
  proc.stdout.write('2\n')
  await systemAck
  await worker.point('turn',action,hint,true) // a missing receipt must time out
  const pending=worker.point('turn',action,hint,true)
  abort.abort()
  await pending
})

test('the paired animator reuses one process without receiving input text and closes its pipe on abort',async()=>{
  const signal=new AbortController()
  const packets=[]
  let started=0,closed=0
  const painter=animationWorker(signal.signal,assert.fail,(_file,args)=>{
    assert.match(args.at(-1),/::Animate/)
    started++
    const proc=new EventEmitter()
    proc.stdin={on(){},write(data){packets.push(JSON.parse(data))},end(){closed++;setImmediate(()=>proc.emit('exit'))}}
    return proc
  },'C:\\Windows')
  await painter.hold('session',{appId,method:'getWindows'})
  await painter.hold('session',{...target,method:'typeText',text:'do not disclose'})
  await painter.hold('session',{...target,method:'pressKey',key:'ctrl+x'})
  painter.control('session','clear')
  signal.abort()
  await painter.hold('session',{...target,method:'activate'})
  assert.equal(started,1)
  assert.equal(closed,1)
  assert.deepEqual(packets.slice(1).map(x=>x.method),['typeText','pressKey','clear'])
  assert.doesNotMatch(JSON.stringify(packets),/do not disclose|ctrl\+x/)
})

test('only bounded single-window actions are allowed on either end',()=>{
  for (const invalid of [{method:'shell'},{method:'pressKey',key:'alt+tab'},{method:'pressKey',key:'win+r'},
    {method:'typeText',text:'a\nb'},{method:'click',x:1,y:2},{method:'pressKey',key:'ctrl+alt+delete'},
    {method:'scroll',snapshotId:randomUUID(),x:0,y:1,lines:-90},{method:'screenshot',windowId:'0x0'}])
    assert.throws(()=>computerAction({...target,...invalid}),/Computer Use/)
  assert.deepEqual(computerAction({method:'getApps',code:'ignored'}),{method:'getApps'})
})

test('PowerShell 5.1 checks the current process with a query-only token and draws the cue off screen', {skip:process.platform!=='win32'}, async()=>{
  const env={...process.env}
  for (const key of Object.keys(env)) if(key.toLowerCase()==='psmodulepath') delete env[key]
  const ps=join(env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script=windowLoader+`
$codec=[Web.Script.Serialization.JavaScriptSerializer]::new()
$action=$codec.DeserializeObject([Console]::ReadLine())
if ($action.text -cne '测试文字') {throw 'Input encoding mismatch'}
if (![DshWindow]::Connected()) {throw 'Peer absent'}
if ([DshWindow]::GapDecision(500,1,999,500,1000) -ne 'wait') {throw 'Short gap'}
if ([DshWindow]::GapDecision(500,1,1000,500,1000) -ne 'user_active') {throw 'Activity at deadline'}
if ([DshWindow]::GapDecision(501,1,1000,500,1000) -ne 'ok') {throw 'Quiet at deadline'}
if ([DshWindow]::GapDecision(501,1,1010,500,1000) -ne 'input_gap_timeout') {throw 'Late gap'}
if ([DshWindow]::GapDecision(20,4294966296,15,1000,4000) -ne 'ok') {throw 'Tick wrap'}
if ([DshWindow]::GapDecision(20,30,4000,1000,4000) -ne 'user_active') {throw 'Future timestamp'}
# Exercise the exact token query against our own process without accessing the desktop.
$me=[Security.Principal.WindowsIdentity]::GetCurrent()
$p=[Diagnostics.Process]::GetCurrentProcess()
try {
  $admin=[Security.Principal.WindowsPrincipal]::new($me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $ok=[DshWindow]::StandardOwner($p.Handle,$me.User)
  if ($ok -eq $admin) {throw 'Wrong token filtering'}
  $foreign=[Security.Principal.SecurityIdentifier]::new('S-1-0-0')
  if ([DshWindow]::StandardOwner($p.Handle,$foreign)) {throw 'Accepted another account'}
} finally {$me.Dispose();$p.Dispose()}
[CueTest]::Run()
Write-Output 'drawn'`
  const {readFile}=await import('node:fs/promises')
  const code=await readFile(new URL('../desktop-window.cs',import.meta.url),'utf8')+'\n'+
    await readFile(new URL('./desktop-cue.cs',import.meta.url),'utf8')
  assert.doesNotMatch(code,/SetSystemCursor|ShowCursor\s*\(|CursorMask|WatchCursor|BlockInput\s*\(/)
  const work=promisify(execFile)(ps,['-NoProfile','-NonInteractive','-STA','-Command',script],{env,windowsHide:true,timeout:20000})
  work.child.stdin.write(JSON.stringify({code})+'\n'+JSON.stringify({text:'测试文字'})+'\n')
  try { assert.equal((await work).stdout.trim(),'drawn') }
  finally { work.child.stdin.destroy() }
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { windowLoader, messageParams } from '../desktop-helper.mjs'
import { computerAction } from '../desktop-channel.mjs'
import { sha256 } from '../wire.mjs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtemp } from 'node:fs/promises'
import { animationWorker } from '../desktop-helper.mjs'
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
  assert.deepEqual(messageParams(drag,before,visible),{fromX:31,fromY:55,toX:400,toY:228,durationMs:300,steps:20})
  for(const extra of [{x:8},{height:235},{frameAumid:'other'},{toX:410},{toY:229}])
    assert.throws(()=>messageParams({...drag,...extra},before,visible),/CUA_FRAME/)
  assert.throws(()=>messageParams(action,before,{...visible,x:-520}),/CUA_FRAME/)
  assert.throws(()=>messageParams({...action,useSystemInput:true},before,visible),/CUA_ROUTE/)
})

test('capabilities are scoped to the plugin and older pairings never receive unsupported methods',async()=>{
  const {scope,call,calls,prompts}=harness()
  scope.desktop.machine={computerProtocol:1,helperVersion:'0.2.2-beta.7'}
  const old=await call('getCapabilities')
  assert.equal(old.native.reason,'helper_update_required')
  assert.ok(!old.methods.includes('show'))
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

test('tree snapshots belong to one window, caller and pairing, and never authorize pointer input',async()=>{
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

test('scroll requires a snapshot, both pixel coordinates and a nonzero line count',async()=>{
  const [,description,schema]=computerSpec
  assert.match(description,/scroll 必填 appId、windowId、snapshotId、x、y、lines/)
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
  const work=promisify(execFile)(ps,['-NoProfile','-NonInteractive','-STA','-Command',script],{env,windowsHide:true,timeout:20000})
  work.child.stdin.write(JSON.stringify({code})+'\n'+JSON.stringify({text:'测试文字'})+'\n')
  try { assert.equal((await work).stdout.trim(),'drawn') }
  finally { work.child.stdin.destroy() }
})

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createComputerUse } from '../computer-use.mjs'

// Exercise the packaged client entry without a browser or a running DSH host.
const code = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const { name } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
assert.match(code, /查看具体错误日志/)
assert.match(code, /diagnostic/)

function register(layout, overlay = true, react, env = {}) {
  const entries = new Map()
  const slots = {
    inject(key, fn) { if (overlay || key !== 'shell.overlay') fn() },
    register(options, render) {
      assert.equal(entries.has(options.name), false)
      entries.set(options.name, { options, render })
    }
  }
  const ctx = {
    slots,
    effect(fn) { fn() },
    inject(deps, fn) { if (deps.every(dep => ctx[dep])) fn(ctx) }
  }
  if (layout) ctx.layout = layout
  const load = ({ id, factory }) => {
    assert.equal(id, name)
    const plugin = factory(() => react ?? ({ createElement: (type, props) => ({ type, props }) }))
    assert.ok(plugin.inject.every(dep => ctx[dep]), 'sidebar must load with slots alone')
    plugin.apply(ctx)
  }
  runInNewContext(code, {
    ...env, window: { isSecureContext:true, location:{hostname:'localhost'}, matchMedia:()=>({matches:false}), __ModuleLoader__: { load } },
    document: { createElement: () => ({ dataset: {} }), head: { appendChild() {} } }
  })
  return entries
}

test('remote Computer Use wins before generic questions and answers the same dsh request', async () => {
  const entry = register(undefined,false).get('conversation.composer')
  assert.ok(entry.options.priority < 0)
  const appId='a'.repeat(24), windowId='123:456:789', saved=[], sent=[]
  const app={appId,name:'Word',path:'C:\\Word.exe',icon:'data:image/png;base64,AAAA'}
  const scope={desktop:{},revision:1,signal:new AbortController().signal,host:'win · test',
    exec:{agent:{session:{id:'chat'}}},check:async()=>{},
    permissions:{version:0,get(){},save:async(_,name,allow)=>saved.push([name,allow])},
    send:async ({method})=>{
      sent.push(method)
      return {meta:{state:'ok',apps:[app],windows:[{windowId}]}}
    }}
  const perform=createComputerUse({get:()=>({async ask({questions}){
    const key='req-'+sent.length
    let closed=false
    const pending={kind:'question',key,questions:structuredClone(questions),
      snapshot:()=>({channel:'server',closed}),answer:reply=>reply}
    const select=pendingInteraction=>entry.options.select({pendingInteraction})
    const matched=select(pending)
    assert.ok(matched)
    for (const id of ['cua-app-access','cua-system-input','cua-mouse-control','ordinary']) {
      assert.equal(select({...pending,questions:[{...questions[0],id}]}),null)
    }
    assert.equal(select({...pending,questions:[{...questions[0],options:[]}]}),null)
    assert.equal(select({...pending,questions:[...questions,...questions]}),null)
    const props={matched,...entry.options.inject('chat'),
      useQuestionCard:(request,fn)=>{
        assert.equal(request,key)
        return fn({autoReject:{remainingMs:123,hold(){}}})
      }}
    const card=entry.render({...props,renderFactorySlot:(name,card,{fallback})=>{
      assert.equal(name,'conversation.approval.card')
      assert.equal(fallback.props.card,card)
      return card
    }})
    assert.equal(card.requestKey,key)
    assert.equal(card.rejectCountdown.remainingMs,123)
    assert.match(card.description,/win · test/)
    closed=true
    assert.equal(card.onAllow(),undefined)
    closed=false
    if (matched.app) {
      assert.equal(card.subject.name,'Word')
      assert.equal(card.subject.icon,app.icon)
      assert.equal(card.warning.label,'风险提示')
      assert.equal(card.allowLabel,'允许')
      assert.equal(card.remember.onReject().answers[0].selected[0],'Always deny')
      return card.remember.onAllow()
    }
    assert.match(card.title,/鼠标和键盘/)
    assert.equal(card.remember,undefined)
    assert.equal(card.onAlways,undefined)
    return card.onReject()
  }})})
  const call=action=>perform({...scope,action})
  await call({method:'getApps'})
  const result=await call({method:'getWindows',appId})
  assert.equal(result.authorization.application,'saved_now')
  assert.deepEqual(saved,[['Word',true]])
  await assert.rejects(call({method:'pressKey',appId,windowId,key:'Enter',useSystemInput:true}),/系统键鼠/)
  assert.deepEqual(sent,['getApps','getWindows'])
})

const layout = { panelInfo: { subscribe() {}, getSnapshot() {} }, selectPanel() {} }
for (const [label, service, overlay] of [
  ['slots only', undefined, true], ['no overlay', layout, false], ['partial layout', {}, true], ['full Web shell', layout, true]
]) {
  test('RustDesk navigation with ' + label, () => {
    const entries = register(service, overlay)
    const nav = entries.get('sidebar.panellist').options
    assert.equal(nav.label(), 'RustDesk 连接')
    assert.ok(nav.order > 10 && nav.order < 20)
    assert.equal(entries.has('sidebar.footer.action'), false)
    const main = entries.get('main')
    assert.equal(main.options.key, nav.id)
    const useSessions = select => select({ byId: { chat: { id: 'chat', retainedBy: { mainView: 1 } } } })
    const panel = main.render({ useSessions })
    assert.equal(panel.props.sessionId, 'chat')
    assert.equal(panel.props.layout, undefined)
    assert.equal(entries.has('shell.overlay'), service === layout && overlay)
    if (entries.has('shell.overlay')) {
      const modal = entries.get('shell.overlay').render({ useSessions })
      assert.equal(modal.type, main.render)
      assert.equal(modal.props.modalLayout, layout)
    }
  })
}

async function openFiles(fetch) {
  const host={name:'demo',user:'tester'}
  const active={...host,mode:'lite',access:{revision:'r'},verifiedAt:1}
  const state=[], messages=[], view={contentWindow:{postMessage:m=>messages.push(m)}}
  let next=0, open, panel, mount, effect, error, port
  const ui=register(null,false,{
    useEffect(fn){ if(mount) effect=fn },
    useRef:current=>({current}),
    useState(value) {
      if (mount) return [value,v=>{if(typeof v==='string') error=v}]
      if (value?.hosts) return [{hosts:[host],active,workspace:{id:'demo'}},()=>{}]
      const i=next++
      return [state[i]??value,v=>{state[i]=v}]
    },
    createElement(type,props,...children) {
      if(type==='button' && children[0]==='文件传输') open=props.onClick
      if(type.name==='FilePanel') panel={type,props}
      if(mount && type==='iframe') props.ref.current=view
      if(mount && type==='dialog') props.ref.current={showModal(){},close(){}}
      return {type,props,children}
    }
  },{fetch,AbortController,MessageChannel:class {
    constructor(){port=this.port1={close(){},postMessage:m=>messages.push(m)};this.port2={}}
  }})
  const main=ui.get('main').render({useSessions:()=> 'session'})
  main.type(main.props)
  open()
  next=0
  main.type(main.props)
  mount=true
  panel.type(panel.props)
  const close=effect()
  await new Promise(resolve=>setImmediate(resolve))
  return {view,port,messages,close,error}
}

test('file button obtains a one-use grant, keeps both secrets outside the frame and reuses the ticket',async()=>{
  const calls=[]
  const replies={fileAuthorize:{grant:'one-use'},fileOpen:{ticket:'live',page:'html',meta:[]},fileRequest:{entries:[]}}
  const panel=await openFiles(async(url,init)=>{
    const body=JSON.parse(init.body)
    calls.push({url,init,body})
    return Response.json({ok:true,value:replies[body.action]})
  })
  assert.equal(panel.error,undefined)
  assert.equal(panel.view.srcdoc,'html')
  panel.view.onload()
  await panel.port.onmessage({data:{id:1,request:{op:'list',side:0}}})
  assert.deepEqual(calls.map(x=>x.body.action),['fileAuthorize','fileOpen','fileRequest'])
  for(const {url,init,body} of calls) {
    assert.equal(url,'api/rustdesk-use')
    assert.equal(init.headers['x-dsh-file-panel'],'1')
    assert.equal(init.headers['x-dsh-rustdesk-use'],'1')
    assert.equal(init.redirect,'error')
    assert.equal(init.credentials,'same-origin')
    assert.equal(body.sessionId,'session')
    assert.equal(body.expectedWorkspaceId,'demo')
    assert.equal(body.revision,'r')
    assert.equal(body.grant,body.action==='fileOpen'?'one-use':undefined)
    assert.equal(body.ticket,body.action==='fileRequest'?'live':undefined)
  }
  assert.doesNotMatch(JSON.stringify(panel.messages),/one-use|live/)
  assert.deepEqual(panel.messages[1].value.entries,[])
  panel.close()
})

test('file panel explains host and plugin denials without displaying arbitrary response text or replaying',async()=>{
  for(const [status,code,hint] of [[401,null,/登录已失效/],[403,null,/代理拒绝/],[403,'file_origin',/来源与/],
    [403,'file_desktop_service',/桌面认证服务/],[403,'file_desktop_auth',/桌面会话/],
    [403,'file_headers',/面板标识/],[403,'file_source_missing',/验证请求来源/],
    [403,'cross_site',/跨站/],[403,'request_headers',/请求标识/],[404,null,/插件接口/],[502,null,/服务暂时不可用/]]) {
    let count=0
    const panel=await openFiles(async()=>{
      count++
      return code?Response.json({code,message:'private'},{status}):new Response('private',{status})
    })
    assert.equal(count,1)
    assert.match(panel.error,hint)
    assert.match(panel.error,new RegExp('HTTP '+status))
    assert.doesNotMatch(panel.error,/private/)
    assert.equal(panel.view.srcdoc,undefined)
    panel.close()
  }
})

test('runtime buttons follow the pending choice immediately and return on cancel', () => {
  const host={name:'demo',user:'test'}
  const access={scope:'workspace',revision:'r1',canWorkspace:true}
  const active={...host,mode:'lite',access,verifiedAt:1,kitVersion:'test'}
  let selection=false, panelMode
  const buttons=new Map(), calls=[]
  const ui=register(null,false,{
    useEffect(){},
    useRef:current=>({current}),
    useState(value) {
      if (value?.hosts) return [{hosts:[host],active,workspace:{id:'demo'}},()=>{}]
      if (panelMode) return [selection,v=>{selection=v}]
      return [value,()=>{}]
    },
    createElement(type,props,...children) {
      if (type.name==='RuntimeMode') panelMode={type,props}
      if (type==='button') buttons.set(children[0],props)
      return {type,props,children}
    }
  })
  const panel=ui.get('main').render({useSessions:()=> 's'})
  panel.type(panel.props)
  assert.equal(buttons.get('更换')['aria-label'],'更换 SSH 登录账户')
  panelMode.props.run=(action,params)=>calls.push([action,params.mode,params.revision])
  function check(label) {
    buttons.clear()
    const row=panelMode.type(panelMode.props)
    const keys=row.children.map(c=>c?.props?.key).filter(Boolean)
    assert.equal(new Set(keys).size,keys.length)
    for (const name of ['SSH 通道','交互桌面通道','双通道']) assert.equal(buttons.get(name)['aria-pressed'],name===label)
  }
  check('SSH 通道')
  buttons.get('交互桌面通道').onClick()
  check('交互桌面通道')
  assert.equal(active.mode,'lite')
  buttons.get('取消').onClick()
  check('SSH 通道')
  active.mode='full'
  active.desktop={connected:true,user:'B',sessionId:2}
  check('交互桌面通道')
  buttons.get('SSH 通道').onClick()
  check('SSH 通道')
  assert.equal(active.mode,'full')
  buttons.get('取消').onClick()
  check('交互桌面通道')
  buttons.get('双通道').onClick()
  check('双通道')
  buttons.get('确认切换').onClick()
  assert.deepEqual(calls.pop(),['execution','dual','r1'])
  buttons.get('取消').onClick()
  check('交互桌面通道')
  buttons.get('更换桌面').onClick()
  check('交互桌面通道')
  buttons.get('断开并更换').onClick()
  assert.deepEqual(calls,[['execution','replace','r1']])
  selection=false
  active.desktop.connected=false
  active.access.revision='r2'
  check('交互桌面通道')
  assert.ok(buttons.has('配对并切换'))
  buttons.get('解除配对').onClick()
  check('SSH 通道')
  buttons.get('确认切换').onClick()
  assert.deepEqual(calls.at(-1),['execution','lite','r2'])
})

test('desktop setup keeps pairing available, marks historical versions and retries with the current revision',()=>{
  const host={name:'demo',user:'test'}
  const access={scope:'workspace',revision:'new-revision',canWorkspace:true}
  const active={...host,mode:'full',access,verifiedAt:1,kitVersion:'0.2.2-beta.4',kitRelation:'older',
    desktop:{connected:false,user:'tester',sessionId:1,helperVersion:'0.2.2-beta.1'},
    sshUser:'test',helperSetup:{state:'error',message:'检查失败',diagnostic:'[失败阶段] 解压助手 ZIP',
      sshInstall:{version:'0.2.2-beta.2',source:'other'}}}
  let runtime,kit,calls=[]
  const buttons=new Map()
  const ui=register(null,false,{
    useEffect(){},useRef:current=>({current}),
    useState(value){return [value?.hosts?{hosts:[host],active,workspace:{id:'demo'}}:value,()=>{}]},
    createElement(type,props,...children){
      if(type.name==='RuntimeMode')runtime={type,props}
      if(type.name==='DesktopKit')kit={type,props}
      if(type==='button')buttons.set(children[0],props)
      return {type,props,children}
    }
  })
  const panel=ui.get('main').render({useSessions:()=> 's'})
  panel.type(panel.props)
  runtime.props.run=(action,params)=>calls.push([action,params.scope,params.revision])
  function render(){
    buttons.clear()
    runtime.type(runtime.props)
    return JSON.stringify(kit.type(kit.props))
  }
  const failed=render()
  assert.match(failed,/上次配对 0.2.2-beta.1/)
  assert.match(failed,/SSH 账户 test 已安装 0.2.2-beta.2/)
  assert.match(failed,/测试版 dev/)
  assert.match(failed,/按 C 切换并确认/)
  assert.match(failed,/不会更改 DSH 插件来源/)
  assert.match(failed,/更新目录与本次运行器目录不同/)
  assert.doesNotMatch(failed,/当前运行/)
  assert.match(failed,/查看助手错误日志/)
  assert.match(failed,/解压助手 ZIP/)
  assert.ok(buttons.has('配对并切换'))
  buttons.get('重试准备助手').onClick()
  assert.deepEqual(calls,[['checkKit','workspace','new-revision']])
  active.helperSetup={state:'ready',path:'new/Install-Desktop.cmd'}
  active.desktop.connected=true
  assert.match(render(),/当前运行 0.2.2-beta.1，低于插件配套版本/)
  assert.ok(buttons.has('复制安装入口'))
  assert.match(render(),/切换通道/)
  active.desktop.helperVersion='0.2.2-beta.10'
  active.kitRelation='newer'
  assert.match(render(),/高于插件配套版本/)
  assert.ok(!buttons.has('复制安装入口'))
  active.desktop.helperVersion=active.kitVersion
  active.kitRelation='current'
  assert.match(render(),/已是配套版本/)
  assert.ok(!buttons.has('复制安装入口'))
  active.desktop.helperVersion=active.kitVersion='0.2.3'
  assert.match(render(),/稳定版 main/)
  active.kitVersion='0.2.4-beta.8'
  active.kitRelation='older'
  for(const version of ['0.2.3-beta.18','0.2.3']){
    active.desktop.helperVersion=version
    const guide=render()
    assert.match(guide,/旧助手升级指引/)
    assert.match(guide,/U 只检查稳定版 main/)
    assert.match(guide,/按 Q .*退出/)
    assert.match(guide,/Win \+ R/)
    assert.match(guide,/确认安装 0\.2\.4-beta\.8/)
    assert.doesNotMatch(guide,/按 C 切换|按 U 重试/)
    assert.equal(buttons.get('复制安装入口').className,'primary')
  }
  active.desktop.helperVersion='0.2.4-beta.1'
  assert.match(render(),/按 U 更新后再使用 C/)
  active.desktop.helperVersion='0.2.4-beta.2'
  active.helperSetup.sshInstall={version:'0.2.3',source:'same'}
  assert.doesNotMatch(render(),/旧助手升级指引/)
  active.desktop=undefined
  assert.match(render(),/如果桌面仍在使用 0\.2\.3/)
  active.helperSetup={state:'error',message:'连接失败',lastPaired:'0.2.3-beta.18'}
  const historical=render()
  assert.match(historical,/如果桌面仍在使用 0\.2\.3-beta\.18/)
  assert.match(historical,/将 ZIP 解压到空目录/)
  assert.ok(buttons.has('重试准备助手'))
  assert.ok(!buttons.has('复制安装入口'))
  active.helperSetup={state:'ready',path:'new/Install-Desktop.cmd'}
  assert.match(render(),/0.2.3 及以前的版本无法用 U 更新到 dev/)
  active.helperSetup.lastPaired=active.kitVersion
  active.helperSetup.sshInstall={version:'0.2.3',source:'same'}
  assert.match(render(),/如果桌面仍在使用 0.2.3/)
  active.desktop={connected:true,helperVersion:active.kitVersion,workspaceExec:false,sandboxRetry:true}
  active.kitRelation='current'
  assert.doesNotMatch(render(),/没有 C 切换通道|旧助手升级指引/)
  assert.match(JSON.stringify(runtime.type(runtime.props)),/按 R 重试写入沙箱/)
  active.desktop.sandboxRetry=false
  assert.doesNotMatch(JSON.stringify(runtime.type(runtime.props)),/按 R 重试写入沙箱/)
})

test('assistant ZIP progress shows confirmed bytes, block count and resumption on connect and on manual retry',()=>{
  const host={name:'demo',user:'tester'}
  const active={...host,mode:'full',access:{canWorkspace:true},kitVersion:'test',helperSetup:{state:'error'},verifiedAt:1}
  let runtime,kit,progress,sample,bar
  const ui=register(null,false,{
    useEffect(){},useRef:current=>({current}),
    useState(value){
      if(value?.hosts)return [{hosts:[host],active,workspace:{id:'demo'}},()=>{}]
      if(sample && value===null)return [sample,()=>{}]
      return [typeof value==='function'?1000:value,()=>{}]
    },
    createElement(type,props,...children){
      const item={type,props,children}
      if(type.name==='RuntimeMode')runtime=item
      if(type.name==='DesktopKit')kit=item
      if(type.name==='ConnectionProgress')progress=item
      if(props?.role==='progressbar')bar=props
      return item
    }
  })
  const panel=ui.get('main').render({useSessions:()=> 's'})
  panel.type(panel.props)
  runtime.type({...runtime.props,busy:'checkKit'})
  kit.type(kit.props)
  assert.equal(progress.props.action,'checkKit')
  for (const action of ['connect','checkKit']) {
    const render=()=>JSON.stringify(progress.type({...progress.props,action}))
    sample={stage:'helperTransfer',at:1000,elapsed:2000,quiet:0,attempt:2,ready:true,offset:16384,
      block:1,blocks:3,bytes:32768,total:65536}
    const partial=render()
    assert.match(partial,/正在续传助手 ZIP/)
    assert.match(partial,/本次已写入 1 \/ 3 块/)
    assert.match(partial,/等待第 2 块写入确认/)
    assert.match(partial,/已核对前 16.0 KiB/)
    assert.equal(partial.includes('连接步骤'),action==='connect')
    assert.equal(bar['aria-valuenow'],50)
    assert.equal(bar['aria-valuetext'],'Windows 已确认 32.0 / 64.0 KiB')
    Object.assign(sample,{stage:'helperChecksum',block:3,bytes:65536})
    assert.match(render(),/正在校验并解压助手 ZIP/)
    assert.equal(bar['aria-valuenow'],100)
    sample={stage:'helperDownload',files:3,bytes:16384,at:1000,elapsed:2000,quiet:0}
    assert.match(render(),/HTTPS 下载助手/)
    assert.equal(bar['aria-valuetext'],'已下载 3 个文件，共 16.0 KiB')
    assert.equal(bar['aria-valuenow'],undefined)
    sample.stage='helperVerify'
    assert.match(render(),/正在核验下载的助手文件/)
  }
})

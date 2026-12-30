// Sent as source to DSH's Node PTC worker. No host objects cross the bridge.
// Handles outlive an evaluation, so always resolve the current call binding.
export function installCua() {
  if (globalThis.cua) {
    if (globalThis.cua.remoteWindows!==true) throw new Error('当前 PTC 有其他 cua 对象，不能用于远程操作。')
    return
  }
  // Only keep values that this program actually read. The host sends IDs,
  // never another caller's data. A read always requests a fresh observation.
  let observations
  const keyOf=(a,w)=>a+'/'+w
  async function step(method,params) {
    const {observations:live,...result}=await globalThis.vmBridge.step(
      Object.fromEntries(Object.entries({...params,method}).filter(([,v])=>v!==undefined))
    )
    if (Array.isArray(live)) {
      const next=new Map(), now=Date.now()
      for (const row of live) {
        const key=keyOf(row.appId,row.windowId)
        const prior=observations?.get(key)
        const shot=method==='screenshot' && result.snapshotId===row.screenshotId ? result : prior?.shot
        const tree=(method==='getAccessibilityTree'||method==='waitForElement') && result.snapshotId===row.treeId ? result : prior?.tree
        next.set(key,{
          shot:shot?.snapshotId===row.screenshotId?shot:undefined,shotUntil:now+row.shotMs,
          tree:tree?.snapshotId===row.treeId?tree:undefined,treeUntil:now+row.treeMs,
          relativeTreeId:row.relativeTreeId,
          latest:method==='screenshot' || method==='getAccessibilityTree'
            ? (key===keyOf(params.appId,params.windowId)?result.snapshotId:prior?.latest) : prior?.latest
        })
      }
      observations=next
    }
    return result
  }
  const apps = new Map()
  const selectedApps = new Map()
  function remember(app) {
    // The remote app selector is intentionally opaque. Do not reveal a
    // native handle, executable path or AUMID to the program.
    const item = {...app,id:app.appId,displayName:app.name,identity:null,isRunning:app.isRunning??true}
    apps.set(item.id,item)
    return {...item}
  }
  async function discover(method, query, page) {
    const result = []
    let offset = page?.offset ?? 0
    do {
      const reply = await step(method,{query,offset,limit:page?.limit ?? 100})
      result.push(...reply.apps.map(remember))
      if (page || reply.nextOffset == null) break
      if (reply.nextOffset <= offset) throw new Error('应用列表分页异常，请重新查询。')
      offset = reply.nextOffset
    } while (true)
    return result
  }
  function point(p) {
    if (!Array.isArray(p) || p.length!==2) throw new Error('请提供 [x,y]，click 和 mouseMove 也接受元素 ID。')
    return {x:p[0],y:p[1]}
  }
  function windowHandle(appId,windowId,info,shown,observeWindow) {
    const call = async (method,params) => {
      const reply=await step(method,{...params,appId,windowId})
      const change=reply.verification??reply
      if (change.window || change.closed) {
        const selected=observeWindow(change,windowId)
        if (method==='waitForDialog') return selected
      }
      return reply
    }
    let legacyTree, legacyFrame, legacyLatest
    const view=()=>observations?.get(keyOf(appId,windowId))
    const lastTree=()=>!observations?legacyTree:Date.now()<view()?.treeUntil?view().tree:undefined
    const lastScreenshot=()=>Date.now()<view()?.shotUntil?view().shot:undefined
    const element = (method,elementId,params) => call(method,{...params,elementId,snapshotId:lastTree()?.snapshotId})
    function elementActions(target,use) {
      return Object.defineProperties(target,{
        click:{value:options=>use('click',options)},
        invoke:{value:options=>use('invoke',options)},
        setValue:{value:(value,options)=>use('setValue',{...options,value})},
        selectText:{value:(text,options)=>use('selectText',{...options,text})},
        performAction:{value:(action,argument,options)=>use('performAction',{...options,action,argument})}
      })
    }
    function locator(selector) {
      if (!selector || typeof selector!=='object' || Array.isArray(selector))
        throw new Error('locator 需要控件条件对象。')
      const condition=Object.freeze({...selector})
      return Object.freeze(elementActions({},(method,options)=>{
        if (options?.locator!==undefined) throw new Error('请勿覆盖 locator 条件。')
        return call(method,{...options,locator:condition})
      }))
    }
    async function waitForElement(selector) {
      const result=await call('waitForElement',selector)
      const {elementId,snapshotId}=result
      // A subsequent observation may reuse an ID for another element.
      // Handles never silently switch to the new underlying snapshot.
      const use=(method,params)=>{
        if (observations && lastTree()?.snapshotId!==snapshotId)
          throw new Error('控件快照已变化，请重新等待或读取控件树。')
        return call(method,{...params,elementId,snapshotId})
      }
      return elementActions(result,use)
    }
    function pointer(method,p,options,params) {
      if (options!==undefined && (!options || typeof options!=='object' || Array.isArray(options)))
        throw new Error('指针操作的选项必须是对象。')
      for (const key of ['method','appId','windowId','snapshotId','elementId','toX','toY',...(method==='scroll'?[]:['x','y'])])
        if (Object.hasOwn(options??{},key)) throw new Error('请勿在选项中覆盖 '+key+'。')
      if (typeof p==='string' && (method==='click' || method==='mouseMove'))
        return element(method,p,{...options,...params})
      const frame=observations?lastScreenshot()?.snapshotId:legacyFrame
      const latest=observations ? (view()?.latest===view()?.relativeTreeId?lastTree()?.snapshotId:frame) : legacyLatest
      const snapshotId=options?.relative || options?.normalized ? latest : frame
      return call(method,{...options,...params,...point(p),snapshotId})
    }
    return {
      appId,windowId,
      get appName(){return info()?.appName},
      get title(){return info()?.title},
      get bounds(){return info()?.bounds??null},
      get isOnScreen(){return info()?.isOnScreen},
      get onCurrentSpace(){return info()?.onCurrentSpace??null},
      show:async()=>shown(await call('show')),
      activate:()=>call('activate'),
      waitForElement,locator,
      waitForElementGone:selector=>call('waitForElementGone',selector),
      waitForText:(text,options)=>call('waitForText',{...options,text}),
      waitForChange:options=>call('waitForChange',options),
      waitForDialog:options=>call('waitForDialog',options),
      waitForWindowClosed:options=>call('waitForWindowClosed',options),
      waitForTitleChange:options=>call('waitForTitleChange',options),
      waitForIdle:options=>call('waitForIdle',options),
      async getScreenshot() {
        const result = await call('screenshot')
        if (!observations) {
          legacyFrame = legacyLatest = result.snapshotId
          if (!result.treeRetained) legacyTree=undefined
        }
        return result
      },
      async getAccessibilityTree(options) {
        const tree = await call('getAccessibilityTree',options)
        if (!observations) {
          legacyTree=tree
          legacyLatest=tree.snapshotId
        }
        return tree.tree
      },
      get lastTree() {
        const snapshot=lastTree()
        // A wait returns a usable ID, but its tree stayed on Windows.
        return typeof snapshot?.tree==='string'?snapshot:undefined
      },
      get lastScreenshot() { return lastScreenshot() },
      listActions:async id=>(await element('listActions',id)).actions,
      getActionSchema:async action=>(await call('getActionSchema',{action})).schema,
      invoke:(id,options)=>element('invoke',id,options),
      setValue:(id,value,options)=>element('setValue',id,{...options,value}),
      selectText:(id,text,options)=>element('selectText',id,{...options,text}),
      performAction:(id,action,argument,options)=>element('performAction',id,{...options,action,argument}),
      mouseMove:(p,options)=>pointer('mouseMove',p,options),
      click:(p,options)=>pointer('click',p,options),
      drag:(from,to,options)=>pointer('drag',from,options,{toX:point(to).x,toY:to[1]}),
      scroll:options=>pointer('scroll',[options?.x,options?.y],options),
      pressKey(key,modifiers=[],options) {
        if (!Array.isArray(modifiers)) throw new Error('按键格式为 pressKey(key, modifiers[], options)。')
        return call('pressKey',{...options,key:[...modifiers,key].join('+')})
      },
      sendKeyEvent:(key,direction,options)=>call('sendKeyEvent',{...options,key,direction}),
      toggleMouse:(button,direction,options)=>call('toggleMouse',{...options,button,direction}),
      typeText:(text,options)=>call('typeText',{...options,text}),
      paste:(text,options)=>call('paste',{...options,text})
    }
  }
  function appHandle(item) {
    let id = item.id
    if (selectedApps.has(id)) return selectedApps.get(id)
    const call = (method,params) => step(method,{...params,appId:id})
    const handles = new Map()
    let records = new Map()
    async function windows() {
      const list = (await call('getWindows')).windows
      records = new Map(list.map(row=>[row.windowId,row]))
      for (const key of handles.keys()) if (!records.has(key)) handles.delete(key)
      return list
    }
    function shown(reply) {
      const record=records.get(reply.windowId)
      if (record && reply.minimized===false) records.set(reply.windowId,{...record,
        minimized:false,isOnScreen:true,bounds:reply.bounds??null,foreground:reply.foreground})
      return reply
    }
    function observeWindow({window,closed},sourceId) {
      if (closed) {
        handles.delete(sourceId)
        records.delete(sourceId)
      }
      if (window) records.set(window.windowId,window)
    }
    function getWindow(selector) {
      const key = typeof selector==='string' ? selector : selector?.windowId
      if (typeof key!=='string' || !/^\d{1,10}:\d{1,20}:\d{1,20}$/.test(key))
        throw new Error('请提供 getWindows 或 show 返回的 windowId。')
      const selected=id
      if (!handles.has(key)) {
        if (handles.size>=100) handles.delete(handles.keys().next().value)
        const onWindow=(reply,sourceId)=>{
          if (id!==selected) throw new Error('应用已经重新启动，请重新选择窗口。')
          observeWindow(reply,sourceId)
          if (reply.window) return getWindow(reply.window.windowId)
        }
        handles.set(key,windowHandle(selected,key,()=>id===selected?records.get(key):undefined,shown,onWindow))
      }
      return handles.get(key)
    }
    // CuaApp implements the shared surface. Windows requires a window for
    // accessibility and keyboard input, even for a single-window app.
    const requireWindow = async () => {
      throw new Error('Windows 的辅助功能和键盘操作需要指定窗口。请先用 app.getWindows() 和 app.getWindow(windowId) 选择窗口。')
    }
    const handle = {
      get appHandle(){return id},
      get appId(){return id},
      get id(){return id},
      get displayName(){return (apps.get(id)??item).displayName},
      get identity(){return item.identity},
      get isRunning(){return (apps.get(id)??item).isRunning},
      getAccessibilityTree:requireWindow, listActions:requireWindow, performAction:requireWindow,
      invoke:requireWindow, setValue:requireWindow, selectText:requireWindow,
      pressKey:requireWindow, sendKeyEvent:requireWindow, typeText:requireWindow, paste:requireWindow,
      getActionSchema:async action=>(await call('getActionSchema',{action})).schema,
      async launch() {
        const reply = await call('app.launch')
        records.clear()
        handles.clear()
        if (reply.appId) {
          apps.delete(id)
          selectedApps.delete(id)
          item = remember({appId:reply.appId,name:reply.name,isRunning:true})
          id = item.id
          selectedApps.set(id,handle)
        }
        return reply
      },
      show:async()=>shown(await call('app.show')),
      async activate() {
        const list = await windows()
        const visible = list.filter(w=>!w.minimized)
        const target = list.find(w=>w.foreground) ?? (visible.length===1?visible[0]:list.length===1?list[0]:null)
        if (!target) throw new Error('请用 getWindows 和 getWindow 明确选择窗口。')
        return (await getWindow(target)).activate()
      },
      getWindows:windows,
      async waitForWindow(options) {
        const {window}=await call('waitForWindow',options)
        records.set(window.windowId,window)
        return getWindow(window.windowId)
      },
      async waitForNewWindow(options) {
        const {window}=await call('waitForNewWindow',options)
        records.set(window.windowId,window)
        return getWindow(window.windowId)
      },
      getWindow:async selector=>getWindow(selector)
    }
    if (selectedApps.size>=512) selectedApps.delete(selectedApps.keys().next().value)
    selectedApps.set(id,handle)
    return handle
  }
  const cua = {
    remoteWindows:true,
    getCapabilities:()=>step('getCapabilities'),
    async getApps() {
      const reply = await step('getApps')
      apps.clear()
      return reply.apps.map(remember)
    },
    listApps:page=>discover('listApps',undefined,page),
    findApps:(query,page)=>discover('findApps',query,page),
    async getState() {
      const native=(await cua.getCapabilities()).methods.includes('listApps')
      return {apps:native?await cua.listApps():await cua.getApps(),browsers:[]}
    },
    async getApp(selector) {
      const key = typeof selector==='string' ? selector : selector?.appId ?? selector?.id ?? selector?.appHandle ?? selector?.displayName
      if (typeof key!=='string' || !key.trim()) throw new Error('请提供应用 ID 或完整名称。')
      if (apps.has(key)) return appHandle(apps.get(key))
      const {apps:list} = await cua.getState()
      const matches = list.filter(a=>a.id===key || a.name.toLowerCase()===key.toLowerCase())
      if (matches.length!==1) throw new Error('没有唯一匹配的运行中应用。请使用 listApps 或 findApps 返回的 ID。')
      return appHandle(matches[0])
    }
  }
  globalThis.cua = cua
  globalThis.inspect ??= (...items) => {
    for (const item of items) console.log(item?.imageId ?? item)
  }
}

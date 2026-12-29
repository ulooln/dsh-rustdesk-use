// Sent as source to DSH's Node PTC worker. No host objects cross the bridge.
// Handles outlive an evaluation, so always resolve the current call binding.
export function installCua() {
  if (globalThis.cua) {
    if (globalThis.cua.remoteWindows!==true) throw new Error('当前 PTC 有其他 cua 对象，不能用于远程操作。')
    return
  }
  const step = (method, params) => globalThis.vmBridge.step(
    Object.fromEntries(Object.entries({...params,method}).filter(([,v])=>v!==undefined))
  )
  const apps = new Map()
  function remember(app) {
    const item = {...app,id:app.appId,displayName:app.name}
    apps.set(item.id,item)
    return item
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
  function windowHandle(appId,windowId) {
    const call = (method,params) => step(method,{...params,appId,windowId})
    let frame, tree, latest
    const element = (method,elementId,params) => call(method,{...params,elementId,snapshotId:tree?.snapshotId})
    function pointer(method,p,options,params) {
      if (options!==undefined && (!options || typeof options!=='object' || Array.isArray(options)))
        throw new Error('指针操作的选项必须是对象。')
      for (const key of ['method','appId','windowId','snapshotId','elementId','toX','toY',...(method==='scroll'?[]:['x','y'])])
        if (Object.hasOwn(options??{},key)) throw new Error('请勿在选项中覆盖 '+key+'。')
      if (typeof p==='string' && (method==='click' || method==='mouseMove'))
        return element(method,p,{...options,...params})
      const snapshotId=options?.relative || options?.normalized ? latest : frame
      return call(method,{...options,...params,...point(p),snapshotId})
    }
    return {
      appId,windowId,
      show:()=>call('show'),
      activate:()=>call('activate'),
      async getScreenshot() {
        const result = await call('screenshot')
        frame = latest = result.snapshotId
        if (!result.treeRetained) tree=undefined
        return result
      },
      async getAccessibilityTree(options) {
        tree = await call('getAccessibilityTree',options)
        latest = tree.snapshotId
        return tree.tree
      },
      get lastTree() { return tree },
      listActions:async id=>(await element('listActions',id)).actions,
      getActionSchema:async action=>(await call('getActionSchema',{action})).schema,
      invoke:id=>element('invoke',id),
      setValue:(id,value)=>element('setValue',id,{value}),
      selectText:(id,text,options)=>element('selectText',id,{...options,text}),
      performAction:(id,action,argument)=>element('performAction',id,{action,argument}),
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
    const call = method => step(method,{appId:id})
    const windows = async () => (await call('getWindows')).windows
    return {
      get appId(){return id},
      get id(){return id},
      get displayName(){return item.displayName},
      async launch() {
        const reply = await call('app.launch')
        if (reply.appId) {
          apps.delete(id)
          item = remember({appId:reply.appId,name:reply.name,isRunning:true})
          id = item.id
        }
        return reply
      },
      show:()=>call('app.show'),
      async activate() {
        const list = await windows()
        if (list.length!==1) throw new Error('请用 getWindows 和 getWindow 明确选择窗口。')
        return windowHandle(id,list[0].windowId).activate()
      },
      getWindows:windows,
      getWindow:async windowId=>windowHandle(id,windowId)
    }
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
    getState:async()=>({apps:await cua.listApps(),browsers:[]}),
    async getApp(selector) {
      const key = typeof selector==='string' ? selector : selector?.appId ?? selector?.id
      if (!key) throw new Error('请提供应用 ID 或完整名称。')
      if (apps.has(key)) return appHandle(apps.get(key))
      const list = (await cua.getCapabilities()).methods.includes('listApps') ? await cua.listApps() : await cua.getApps()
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

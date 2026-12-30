import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { connect, createServer } from 'node:tls'
import { encode, receive, MAX_FILE } from './wire.mjs'

// A single live TLS channel, established with a fresh 128-bit key entered
// through the trusted panel. Never accept a client-supplied address or port.
export const desktopPort = 49579
const identity = 'dsh-desktop-v1'
const options = {
  minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2',
  ciphers: 'ECDHE-PSK-CHACHA20-POLY1305'
}
const maxPacket = MAX_FILE + 512 * 1024
export const pairingCode = () => randomBytes(16).toString('hex').toUpperCase()

function key(code) {
  if (typeof code !== 'string' || !/^[0-9a-f]{32}$/i.test(code)) throw new Error('请输入桌面助手显示的 32 位一次性配对码。')
  return Buffer.from(code, 'hex')
}

export async function* packets(socket) {
  let buffer = Buffer.alloc(4), position = 0, header = true
  for await (const chunk of socket) {
    for (let offset = 0; offset < chunk.length;) {
      const n = chunk.copy(buffer, position, offset)
      position += n
      offset += n
      if (position !== buffer.length) continue
      position = 0
      if (header) {
        const size = buffer.readUInt32BE()
        if (!size || size > maxPacket) throw new Error('桌面消息长度无效。')
        buffer = Buffer.alloc(size)
      } else {
        yield await receive([buffer])
        buffer = Buffer.alloc(4)
      }
      header = !header
    }
  }
  if (!header || position) throw new Error('桌面消息不完整。')
}

export function writePacket(socket, packet) {
  const size = Buffer.alloc(4)
  size.writeUInt32BE(packet.length)
  socket.write(size)
  socket.write(packet)
}

// The listener is closed after one successful handshake or expiry. Clients
// that haven't authenticated when the pairing window closes are discarded.
export async function listenForPair(code, accept, expired, { port = desktopPort, ttl = 120000 } = {}) {
  const secret = key(code)
  let waiting = true, timer
  const server = createServer({ ...options, handshakeTimeout: 8000,
    pskCallback: (_, name) => waiting && name === identity ? secret : null
  }, socket => {
    if (!waiting) return socket.destroy()
    stop()
    socket.on('error', () => {})
    Promise.resolve().then(() => accept(socket)).catch(() => socket.destroy())
  })
  function stop() {
    if (!waiting) return
    waiting = false
    secret.fill(0)
    clearTimeout(timer)
    server.close()
  }
  server.maxConnections = 4
  server.listen({host:'127.0.0.1', port, exclusive:true})
  await once(server,'listening')
  server.on('error', () => { if (waiting) { stop(); expired() } })
  timer = setTimeout(() => { stop(); expired() }, ttl)
  return { stop, port: server.address().port }
}

export async function pairChannel(stream, code, signal) {
  const secret = key(code)
  // Only the PSK cipher suite is enabled. Authentication uses the one-time
  // key, with no certificates or DNS hostnames in this protocol.
  const socket = connect({ ...options, socket: stream, checkServerIdentity: () => undefined,
    pskCallback: () => ({ psk: secret, identity }) })
  const reader = packets(socket)
  const closed = new AbortController()
  const close = () => { closed.abort(); socket.destroy() }
  let busy = false
  socket.on('error', close)
  socket.once('close', close)
  socket.once('end', close)
  try {
    signal.throwIfAborted()
    await once(socket,'secureConnect',{signal})
  } catch (err) {
    close()
    throw err
  } finally { secret.fill(0) }
  async function request(meta, data, signal) {
    if (busy) throw Object.assign(new Error('桌面正在执行另一项测试，请等它完成后再试。'), {beforeLaunch:true})
    signal.throwIfAborted()
    if (closed.signal.aborted) throw new Error('桌面已断开，请重新配对。')
    const packet = encode(meta, data)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(((meta.seconds ?? 120) + 30) * 1000)])
    busy = true
    deadline.addEventListener('abort',close,{once:true})
    try {
      writePacket(socket, packet)
      const frame = await reader.next()
      if (frame.done) throw new Error('桌面已断开。')
      return frame.value
    } catch (err) {
      close()
      deadline.throwIfAborted()
      throw err
    } finally {
      busy = false
      deadline.removeEventListener('abort',close)
    }
  }
  function cue(project,cueOwner,method) {
    if (!closed.signal.aborted && !socket.destroyed && ['clear','renew'].includes(method))
      writePacket(socket,encode({op:'cue',project,cueOwner,method}))
  }
  return { request, close, signal:closed.signal, cue }
}

function versionParts(version) {
  const match = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-beta\.(\d{1,6}))?$/.exec(version)
  return match && [+match[1],+match[2],+match[3],match[4]===undefined ? Infinity : +match[4]]
}

// Older Win32 adapters report a message with no reason. DSH rejects
// undefined properties even in the log of a failed program step.
export function desktopFailure(reply) {
  const state=reply.state==='blocked'?'blocked':'error'
  const reason=typeof reply.reason==='string' && reply.reason ? reply.reason :
    state==='blocked'?'desktop_blocked':'desktop_error'
  const message=typeof reply.message==='string' && reply.message ? reply.message :
    state==='blocked'?'桌面操作受阻。':'桌面操作失败，请先核对目标窗口。'
  return {state,reason,message}
}

export function newerHelper(candidate, current) {
  const a = versionParts(candidate), b = versionParts(current)
  if (!a || !b) return false
  const i = a.findIndex((n,i)=>n!==b[i])
  return i !== -1 && a[i] > b[i]
}

// Shared validation. Only these fields can reach the fixed Windows adapter.
export const legacyComputerMethods = ['getApps','getWindows','activate','screenshot','mouseMove','click','scroll','drag','pressKey','typeText']
export const basicComputerMethods = ['getCapabilities',...legacyComputerMethods,'show']
export const elementMethods = ['invoke','setValue','selectText','performAction','listActions']
export const accessibilityMethods = ['getAccessibilityTree','getActionSchema',...elementMethods]
export const discoveryMethods = ['listApps','findApps']
export const appMethods = [...discoveryMethods,'app.launch','app.show']
export const eventMethods = ['sendKeyEvent','toggleMouse']
export const nativeInputMethods = [...eventMethods,'paste']
export const holdTimeoutMs = 15000
// dsh-cua-windows defaults. These are helper policy, never model arguments.
export const recentActivityWindowMs = 30000
export const inputGap = Object.freeze({
  show:'off',
  activate:Object.freeze({quietForMs:1000,maxWaitMs:4000,events:'keyboard'}),
  useSystemInput:Object.freeze({quietForMs:500,maxWaitMs:1000,events:'all'})
})
export const maxClickHoldMs = 5000
export const transitionMethods = ['waitForNewWindow','waitForDialog','waitForWindowClosed','waitForTitleChange']
export const windowWaitMethods = ['waitForWindow',...transitionMethods]
export const appWaitMethods = ['waitForWindow','waitForNewWindow']
export const waitMethods = [...windowWaitMethods,'waitForElement','waitForElementGone','waitForText','waitForIdle','waitForChange']
export const locatorMethods = ['click','invoke','setValue','selectText','performAction']
export const verifiableMethods = ['click','invoke','setValue','selectText','performAction','pressKey','typeText','paste','drag','scroll']
export const computerMethods = [...basicComputerMethods,...accessibilityMethods,...appMethods,...nativeInputMethods,...waitMethods]
export const maxTreeBytes = 256*1024
export const treeLifetime = 120000
export const pointerMethods = ['mouseMove','click','scroll','drag']
export const pointerModifiers = ['ctrl','shift','alt','win']
export const mouseButtons = ['left','right','middle']
export const nativeGesture = action => action.modifiers!==undefined ||
  (action.method==='drag' && action.button!==undefined) || action.deltaLinesX!==undefined
const pointerFields = {
  mouseMove:['elementId'],
  click:['elementId','locator','button','mouseButton','count','clickCount','modifiers','holdMs'],
  drag:['toX','toY','button','mouseButton','modifiers'],
  scroll:['lines','deltaLinesX','deltaLinesY']
}
const basePointerFields = new Set(['method','appId','windowId','snapshotId','x','y','relative','normalized','useSystemInput','verify'])

// A dropped modifier or button can turn a selection into an open or a copy into a move.
function gestureOptions(args,action,need) {
  const {method}=action
  for (const key of Object.keys(args)) {
    if (args[key]!==undefined) need(basePointerFields.has(key) || pointerFields[method].includes(key),key)
  }
  function option(name,alias,fallback) {
    const value=args[name], other=args[alias]
    need(value===undefined || other===undefined || value===other,name+' / '+alias)
    return value!==undefined ? value : other!==undefined ? other : fallback
  }
  if (method==='click' || method==='drag') {
    if (args.modifiers!==undefined) {
      const keys=args.modifiers
      need(Array.isArray(keys) && keys.length<=pointerModifiers.length,'modifiers')
      const normalized=Array.from(keys,k=>typeof k==='string'?k.toLowerCase():'').map(k=>k==='control'?'ctrl':k)
      need(normalized.every(k=>pointerModifiers.includes(k)) && new Set(normalized).size===normalized.length,'modifiers')
      if (normalized.length) action.modifiers=normalized
    }
    const button=option('button','mouseButton',method==='click'?'left':undefined)
    if (button!==undefined) {
      need(mouseButtons.includes(button),'button / mouseButton')
      action.button=button
    }
    if (method==='click') {
      action.count=option('count','clickCount',1)
      need([1,2].includes(action.count),'count / clickCount')
      need(button==='left' || action.count===1,'仅支持左键双击')
      if (action.holdMs) need(action.count===1 || action.holdMs<=maxClickHoldMs/2,'holdMs × count')
    }
  } else if (method==='scroll') {
    if (args.deltaLinesX!==undefined || args.deltaLinesY!==undefined) {
      need(args.lines===undefined,'lines 不能与 deltaLinesX/Y 混用')
      for (const key of ['deltaLinesX','deltaLinesY']) {
        const value=args[key]===undefined?0:args[key]
        need(Number.isInteger(value) && Math.abs(value)<=10,key)
        action[key]=value
      }
      need(action.deltaLinesX!==0 || action.deltaLinesY!==0,'deltaLinesX/Y 不能同时为零')
    } else {
      need(Number.isInteger(args.lines) && args.lines && Math.abs(args.lines)<=20,'lines')
      action.lines=args.lines
    }
  }
}

export const inputMethods = [...pointerMethods,'pressKey','typeText',...nativeInputMethods]
export const windowMessageMethods = ['mouseMove','click','drag','pressKey',...eventMethods]

// Older helpers ignore unknown fields and always use foreground input.
// Reject the default route before sending anything to those helpers.
export function inputBlock({method,useSystemInput},windowMessages) {
  if (!inputMethods.includes(method) || useSystemInput===true) return
  if (!windowMessageMethods.includes(method)) return {state:'blocked',executed:false,reason:'system_input_required',
    message:method+' 仅支持系统键鼠。请先核对目标前台窗口，显式指定 useSystemInput: true 并取得独立授权。'}
  if (!windowMessages) return {state:'blocked',executed:false,reason:'helper_update_required',
    message:'后台输入需要 0.2.3-beta.4 或更新的桌面助手。请更新插件和助手并重新配对。未发送系统键鼠。'}
}

// Only JSON values may enter native action arguments. Keep their cost bounded,
// including deeply nested values that would otherwise exhaust serialization.
function nativeValue(value,depth=0) {
  if (depth>8) return false
  if (typeof value==='string') return value.length<=16384 && value.isWellFormed() && !value.includes('\0')
  if (typeof value==='boolean' || value===null || Number.isFinite(value)) return true
  if (!value || typeof value!=='object') return false
  if (Array.isArray(value)) return value.length<=256 && value.every(item=>nativeValue(item,depth+1))
  if (![Object.prototype,null].includes(Object.getPrototypeOf(value))) return false
  const keys=Object.keys(value)
  return keys.length<=64 && keys.every(key=>key.length<=128 && !['__proto__','prototype','constructor'].includes(key) &&
    nativeValue(key,depth+1) && nativeValue(value[key],depth+1))
}

const actionPattern=/^[A-Za-z][A-Za-z0-9_]{0,63}\.[A-Za-z][A-Za-z0-9_]{0,63}$/
export const actionQuery = method=>method==='listActions' || method==='getActionSchema'
export const elementPointer = a=>(a.method==='click' && a.locator!==undefined) ||
  (a.elementId!==undefined && (a.method==='mouseMove' || a.method==='click'))
export const treeRequest = a=>accessibilityMethods.includes(a.method) || elementPointer(a)
export function validHover(result,system) {
  return ['window-message','accessibility','system-pointer'].includes(result.hoverRoute) &&
    typeof result.systemPointerMoved==='boolean' &&
    (system || (!result.systemPointerMoved && result.hoverRoute!=='system-pointer'))
}
export function validActions(names) {
  return Array.isArray(names) && names.length<=256 && names.every(name=>typeof name==='string' && actionPattern.test(name))
}
export function validActionSchema(schema) {
  const {properties,required}=schema??{}
  const argument=properties?.argument
  return schema?.type==='object' && schema.additionalProperties===false && Object.keys(schema).length===4 &&
    properties && Object.keys(properties).length===1 && argument && typeof argument==='object' && !Array.isArray(argument) &&
    Array.isArray(required) && (!required.length || (required.length===1 && required[0]==='argument')) &&
    nativeValue(schema) && Buffer.byteLength(JSON.stringify(schema))<=32768
}

// Both ends retain a pixel mapping and an AX-relative mapping independently.
// Neither is the native element snapshot, which lives on the Windows AX pipe.
export function coordinateFrames() {
  let shot, tree
  const same = (frame,action,owner)=>frame && frame.owner===owner && frame.appId===action.appId &&
    frame.windowId===action.windowId && Date.now()<frame.expires
  return {
    clear() { shot=tree=undefined },
    forgetTree() { tree=undefined },
    ids(now) {
      return {
        ...(shot?.expires>now && {screenshotId:shot.snapshotId,shotMs:shot.expires-now}),
        ...(tree?.expires>now && {relativeTreeId:tree.snapshotId})
      }
    },
    before(action,owner,coexist=true) {
      const {method}=action
      if (method==='getCapabilities' || (method==='getActionSchema' && !action.windowId)) return
      if (!same(shot,action,owner) || !coexist || (method!=='getAccessibilityTree' && !actionQuery(method))) shot=undefined
      if (!same(tree,action,owner) || !coexist || (method!=='screenshot' && !actionQuery(method))) tree=undefined
    },
    save(frame,owner) {
      const item={...frame,owner,expires:Date.now()+treeLifetime}
      if (frame.tree) tree=item
      else shot=item
    },
    select(action,owner) {
      const frame=action.snapshotId===shot?.snapshotId ? shot : tree
      if (same(frame,action,owner) && frame.snapshotId===action.snapshotId) return frame
    }
  }
}

// A pairing may have multiple callers. A window ID alone cannot identify
// the caller, app permission, or AX connection that produced the snapshot.
export const observationLimit=4
export function observationStore() {
  const slots=new Set()
  function drop(predicate) {
    for (const slot of slots) {
      if (!predicate(slot)) continue
      slots.delete(slot)
      slot.frames.clear()
      slot.tree=null
      void slot.ax?.clear()
    }
  }
  function lookup({appId,windowId},owner) {
    for (const slot of slots) {
      if (slot.owner===owner && slot.appId===appId && slot.windowId===windowId) return slot
    }
    return {owner,appId,windowId,frames:coordinateFrames()}
  }
  function touch(slot,{method,useSystemInput}) {
    if (!slot.windowId) return
    const reading=method==='screenshot' || method==='getAccessibilityTree' || method==='waitForElement'
    // The same HWND can be discovered by path and by native app selector.
    // Once input may have changed it, an alias must not replay stale pixels.
    if (!reading && !waitMethods.includes(method) && !actionQuery(method) && !(method==='mouseMove' && !useSystemInput))
      drop(s=>s!==slot && s.windowId===slot.windowId)
    if (!slots.delete(slot) && !reading) return
    if (slots.size>=observationLimit) {
      const now=Date.now()
      drop(s=>!s.frames.ids(now).screenshotId && !(s.tree?.expires>now) && !s.ax?.matches(s.owner,s))
    }
    slots.add(slot)
    if (slots.size>observationLimit) {
      const oldest=slots.values().next().value
      drop(other=>other===oldest)
    }
  }
  function reconcile({method,appId},owner,reply) {
    if (method==='getWindows') {
      const visible=new Map(reply.windows.map(w=>[w.windowId,w]))
      drop(s=>{
        if (s.owner!==owner || s.appId!==appId) return false
        const w=visible.get(s.windowId)
        return !w || w.minimized || w.isOnScreen===false || !!(w.outerSize && s.size &&
          (s.size.width!==w.outerSize.width || s.size.height!==w.outerSize.height))
      })
    } else if (method==='getApps') {
      const running=new Set(reply.apps.map(a=>a.appId))
      // getApps lists path-based IDs. It cannot revoke a native selector
      // issued by listApps or findApps, even for the very same executable.
      drop(s=>s.owner===owner && !s.native && !running.has(s.appId))
    } else if (method==='app.launch') {
      drop(s=>s.owner===owner && (s.appId===appId || s.appId===reply.app?.appId))
    } else if (method==='app.show' && reply.restored) {
      drop(s=>s.windowId===reply.windowId)
    }
  }
  function describe(owner) {
    const now=Date.now(), observations=[]
    for (const s of slots) {
      if (s.owner!==owner) continue
      const ids=s.frames.ids(now)
      if (s.tree?.expires>now) Object.assign(ids,{treeId:s.tree.id,treeMs:s.tree.expires-now})
      if (ids.screenshotId || ids.treeId) observations.push({appId:s.appId,windowId:s.windowId,...ids})
    }
    return observations
  }
  return {lookup,touch,reconcile,describe,drop,clear:()=>drop(()=>true)}
}

// Conditions are data only. No regex, remote callbacks, or nested actions.
function waitOptions(args,method,need,nested=false) {
  const allowed=['timeoutMs','intervalMs','stableMs']
  const out = {}
  const literal=(key,max,empty=false)=>{
    const s=args[key]
    need(typeof s==='string' && s.isWellFormed() && (empty || s.trim().length>0) && !s.includes('\0') && s.length<=max,key)
    out[key]=s
  }
  for (const [key,min,max,fallback] of [['timeoutMs',100,30000,5000],['intervalMs',100,2000,250],
      ['stableMs',0,10000,method==='waitForIdle'?500:0]]) {
    const n=args[key]===undefined?fallback:args[key]
    need(Number.isInteger(n) && n>=min && n<=max,key)
    out[key]=n
  }
  need(out.stableMs<out.timeoutMs && (method!=='waitForIdle'||out.stableMs>0),'stableMs')
  if (windowWaitMethods.includes(method) && method!=='waitForWindowClosed') {
    if (method==='waitForWindow' || args.title!==undefined || args.titleIncludes!==undefined) {
      need((args.title!==undefined)!==(args.titleIncludes!==undefined),'title / titleIncludes')
      const key=args.title===undefined?'titleIncludes':'title'
      allowed.push(key)
      literal(key,1024)
    }
  } else if (method==='waitForText') {
    allowed.push('text')
    literal('text',4096)
  } else if (method==='waitForElement' || method==='waitForElementGone') {
    need(['role','name','automationId'].some(k=>args[k]!==undefined),'role / name / automationId')
    for (const k of ['role','name','automationId','value']) {
      allowed.push(k)
      if (args[k]!==undefined) literal(k,k==='role'?64:k==='value'?16384:1024,k==='value')
    }
    allowed.push('enabled')
    if (args.enabled!==undefined) {
      need(typeof args.enabled==='boolean','enabled')
      out.enabled=args.enabled
    }
    if (nested && args.gone!==undefined) {
      need(typeof args.gone==='boolean','gone')
      allowed.push('gone')
      out.gone=args.gone
    }
  }
  if (!nested) allowed.push('method','appId',...(appWaitMethods.includes(method)?[]:['windowId']))
  for (const k of Object.keys(args)) need(args[k]===undefined || allowed.includes(k),k)
  return out
}

export function verifyMethod(v) {
  if (v.windowOpened!==undefined) return v.windowOpened?.dialog===true?'waitForDialog':'waitForNewWindow'
  if (v.windowClosed!==undefined) return 'waitForWindowClosed'
  if (v.titleChanged!==undefined) return 'waitForTitleChange'
  if (v.changed && ['role','name','automationId','text'].every(k=>v[k]===undefined)) return 'waitForChange'
  return v.text!==undefined?'waitForText':v.gone?'waitForElementGone':'waitForElement'
}

export function verificationCondition(v) {
  const {windowOpened,windowClosed,titleChanged,changed,...rest}=v
  const {title,titleIncludes}=windowOpened ?? titleChanged ?? {}
  return {...rest,...(title!==undefined && {title}),...(titleIncludes!==undefined && {titleIncludes}),method:verifyMethod(v)}
}

// Keep verification declarative and idempotent across host, wire and helper validation.
function verificationOptions(v,need) {
  const method=verifyMethod(v)
  if (windowWaitMethods.includes(method)) {
    const key=v.windowOpened!==undefined?'windowOpened':v.windowClosed!==undefined?'windowClosed':'titleChanged'
    const {[key]:condition,...times}=v
    const result=waitOptions(times,'waitForWindowClosed',need,true)
    if (key==='windowClosed') need(condition===true,key)
    else if (condition!==true) {
      need(condition && typeof condition==='object' && !Array.isArray(condition),key)
      for (const field of Object.keys(condition))
        need(field==='title' || field==='titleIncludes' || (key==='windowOpened' && field==='dialog' && typeof condition.dialog==='boolean'),field)
      const {dialog,...filter}=condition
      waitOptions(filter,method,need,true)
    }
    return {...result,[key]:condition}
  }
  const {changed,...rest}=v
  need(changed===undefined || changed===true,'changed')
  return {...waitOptions(rest,method,need,true),...(changed && {changed:true})}
}

export function computerAction(args) {
  const method = args?.method
  function need(ok, name) { if (!ok) throw new Error('Computer Use 参数无效或缺少 ' + name) }
  need(computerMethods.includes(method),'method')
  for (const key of ['windowOpened','windowClosed','titleChanged','changed','dialog'])
    need(args[key]===undefined,'verify / '+key)
  const action = {method}
  if (args.locator!==undefined) {
    const locator=args.locator
    need(locatorMethods.includes(method) && locator && typeof locator==='object' && !Array.isArray(locator),'locator')
    need(locator.gone===undefined && (locator.enabled===undefined || locator.enabled===true),'locator.enabled / gone')
    const extra={click:[...pointerFields.click,'useSystemInput'],invoke:[],setValue:['value'],
      selectText:['text','prefix','suffix','selectionType'],performAction:['action','argument']}[method]
    const allowed=['method','appId','windowId','locator','verify',...extra]
    for (const k of Object.keys(args)) need(args[k]===undefined || (k!=='elementId' && allowed.includes(k)),'locator / '+k)
    action.locator={...waitOptions(locator,'waitForElement',need,true),enabled:true}
  }
  if (args.verify!==undefined) {
    const v=args.verify
    need(verifiableMethods.includes(method) && v && typeof v==='object' && !Array.isArray(v),'verify')
    action.verify=verificationOptions(v,need)
  }
  if (!waitMethods.includes(method)) {
    for (const k of ['timeoutMs','intervalMs','stableMs','title','titleIncludes','role','name','automationId','enabled'])
      need(args[k]===undefined,k)
  }
  if (!pointerMethods.includes(method)) {
    for (const key of ['modifiers','mouseButton','clickCount','count','lines','deltaLinesX','deltaLinesY','toX','toY'])
      need(args[key]===undefined,key)
    if (method!=='toggleMouse') need(args.button===undefined,'button')
  }
  if (args.useSystemInput!==undefined)
    need(inputMethods.includes(method) && typeof args.useSystemInput==='boolean','useSystemInput')
  if (inputMethods.includes(method)) action.useSystemInput=Object.hasOwn(args,'useSystemInput') && args.useSystemInput===true
  if (args.direction!==undefined) need(eventMethods.includes(method),'direction')
  if (args.format!==undefined) need(method==='paste','format')
  if (args.holdMs!==undefined) {
    need(method==='click' && Number.isInteger(args.holdMs) && args.holdMs>=0 && args.holdMs<=maxClickHoldMs,'holdMs')
    action.holdMs=args.holdMs
  }
  if (args.normalized!==undefined || args.relative!==undefined) {
    need(pointerMethods.includes(method) && (args.normalized===undefined || typeof args.normalized==='boolean') &&
      (args.relative===undefined || typeof args.relative==='boolean') &&
      (args.normalized===undefined || args.relative===undefined || args.normalized===args.relative),'normalized / relative')
    if (args.normalized===true || args.relative===true) action.normalized=true
  }
  if (eventMethods.includes(method)) {
    need(['down','up'].includes(args.direction),'direction')
    action.direction=args.direction
    if (args.direction==='up' && !Object.hasOwn(args,'useSystemInput')) delete action.useSystemInput
    if (method==='toggleMouse') {
      need(['left','right','middle'].includes(args.button),'button')
      need(args.x===undefined && args.y===undefined && args.snapshotId===undefined,'toggleMouse 请先 mouseMove，再传 button 和 direction')
      action.button=args.button
    } else {
      need(typeof args.key==='string' && /^(?:ctrl|shift|alt|[a-z0-9]|f(?:[1-9]|1[012])|enter|tab|space|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown)$/i.test(args.key),'key')
      action.key=args.key.toLowerCase()
    }
  }
  if (method==='paste') {
    need(typeof args.text==='string' && args.text.length>0 && args.text.length<=16384 &&
      args.text.isWellFormed() && !args.text.includes('\0'),'text')
    action.text=args.text
    action.format=args.format??'text'
    need(['text','html'].includes(action.format),'format')
  }
  if (appMethods.includes(method)) {
    for (const k of ['selector','path','executable','file','args','arguments','command','url','appHandle','windowId','launchTarget','workingDirectory','newInstance'])
      need(args[k]===undefined,k)
    if (method!=='findApps') need(args.query===undefined,'query')
    if (!discoveryMethods.includes(method)) need(args.limit===undefined && args.offset===undefined,'limit/offset')
    if (method==='findApps') {
      // The provider accepts literal executable paths. This tool searches
      // installed entries only, never a caller-supplied path, URI or command.
      const q=args.query??''
      need(typeof q==='string' && q.length<=128 && q.isWellFormed() &&
        !/[\x00-\x1f\x7f\\/:]/.test(q) && (!q || q.trim().length>0),'query')
      action.query=q.trim()||null
    }
    if (discoveryMethods.includes(method)) {
      if (args.limit!==undefined) need(Number.isInteger(args.limit) && args.limit>=1 && args.limit<=100,'limit')
      if (args.offset!==undefined) need(Number.isInteger(args.offset) && args.offset>=0 && args.offset<=10000,'offset')
      action.limit=args.limit??50
      action.offset=args.offset??0
      return action
    }
  }
  if (method === 'getApps' || method === 'getCapabilities') return action
  function token(key,pattern) {
    need(typeof args[key] === 'string' && pattern.test(args[key]),key)
    action[key] = args[key]
  }
  token('appId',/^[a-f0-9]{24}$/)
  if (waitMethods.includes(method)) {
    if (!appWaitMethods.includes(method)) token('windowId',/^\d{1,10}:\d{1,20}:\d{1,20}$/)
    return {...action,...waitOptions(args,method,need)}
  }
  if (method === 'getWindows' || appMethods.includes(method)) return action
  if (method!=='getActionSchema' || args.windowId!==undefined) token('windowId',/^\d{1,10}:\d{1,20}:\d{1,20}$/)
  if (method==='getAccessibilityTree') {
    for (const [key,limit] of [['maxElements',10000],['maxDepth',100]]) {
      if (args[key]===undefined) continue
      need(Number.isInteger(args[key]) && args[key]>=1 && args[key]<=limit,key)
      action[key]=args[key]
    }
    for (const key of ['details','includeMenus','showDiff']) {
      if (args[key]===undefined) continue
      need(typeof args[key]==='boolean',key)
      action[key]=args[key]
    }
    return action
  }
  if (method==='getActionSchema') {
    token('action',actionPattern)
    return action
  }
  if (elementMethods.includes(method) || elementPointer(args)) {
    if (!action.locator) {
      token('snapshotId',/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/)
      token('elementId',/^[^\s\x00-\x1f\x7f\[\]]{1,1024}$/u)
    }
    if (method==='performAction') token('action',actionPattern)
    if (method==='setValue' || (method==='performAction' && args.argument!==undefined)) {
      const key=method==='setValue'?'value':'argument'
      need(nativeValue(args[key]) && Buffer.byteLength(JSON.stringify(args[key]))<=32768,key)
      action[key]=args[key]
    }
    if (method==='selectText') {
      for (const key of ['text','prefix','suffix']) {
        if (key!=='text' && args[key]===undefined) continue
        const value=args[key]
        need(typeof value==='string' && (key!=='text'||value.length>0) && nativeValue(value),key)
        action[key]=value
      }
      if (args.selectionType!==undefined) {
        need(['text','cursor_before','cursor_after'].includes(args.selectionType),'selectionType')
        action.selectionType=args.selectionType
      }
    }
    if (!elementPointer(action)) return action
  }
  if (pointerMethods.includes(method)) {
    if (elementPointer(action)) {
      need(['x','y','toX','toY','relative','normalized'].every(k=>args[k]===undefined),'elementId 不能与坐标或相对定位混用')
    } else {
      need(args.elementId===undefined,'elementId')
      token('snapshotId',/^[a-f0-9-]{36}$/)
      for (const k of method === 'drag' ? ['x','y','toX','toY'] : ['x','y']) {
        need(Number.isInteger(args[k]) && args[k]>=0 && args[k]<(action.normalized?1000:32768),k)
        action[k] = args[k]
      }
    }
    gestureOptions(args,action,need)
  }
  if (method === 'typeText') {
    need(typeof args.text === 'string' && args.text.length && args.text.length <= 1000 &&
      args.text.isWellFormed() && !/[\x00-\x1f\x7f]/.test(args.text),'text')
    action.text = args.text
  }
  if (method === 'pressKey') {
    need(typeof args.key === 'string' && /^(?:(?:ctrl|shift|alt)\+){0,2}(?:[a-z0-9]|f(?:[1-9]|1[012])|enter|tab|space|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown)$/i.test(args.key),'key')
    action.key = args.key.toLowerCase()
    const keys = action.key.split('+')
    need(new Set(keys).size === keys.length && !(keys.includes('alt') && ['tab','escape','delete','space'].includes(keys.at(-1))) &&
      !(keys.includes('ctrl') && keys.at(-1)==='escape'),'key')
  }
  return action
}

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Exercise the packaged client entry without a browser or a running DSH host.
const code = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const { name } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
assert.match(code, /查看具体错误日志/)
assert.match(code, /diagnostic/)

function register(layout, overlay = true, react) {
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
    window: { isSecureContext:true, __ModuleLoader__: { load } },
    document: { createElement: () => ({ dataset: {} }), head: { appendChild() {} } }
  })
  return entries
}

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

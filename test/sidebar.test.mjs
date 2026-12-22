import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Exercise the packaged client entry without a browser or a running DSH host.
const code = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const { name } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
assert.match(code, /查看具体错误日志/)
assert.match(code, /diagnostic/)

function register(layout, overlay = true) {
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
    const plugin = factory(() => ({ createElement: (type, props) => ({ type, props }) }))
    assert.ok(plugin.inject.every(dep => ctx[dep]), 'sidebar must load with slots alone')
    plugin.apply(ctx)
  }
  runInNewContext(code, {
    window: { __ModuleLoader__: { load } },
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

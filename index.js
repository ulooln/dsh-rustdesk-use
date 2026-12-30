import { homedir } from 'node:os'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createComputerUse } from './computer-use.mjs'
import { createCuaPrograms } from './cua-program.mjs'
import { createModelTools } from './model-tools.mjs'
import { createWorkspace } from './workspace.mjs'
import { prepareDesktopKit } from './deploy.mjs'
import { redactDiagnostic } from './diagnostic.mjs'

export const name = 'dsh-rustdesk-use'
export const inject = ['tools', 'connection', 'approval', 'workspaceRegistry', 'sessions']

export function apply(ctx, config) {
  const legacy=config?.legacyTools===true || typeof ctx.tools.include!=='function'
  let scheduled=false, disposed=false
  function toolsChanged() {
    if (scheduled || disposed || legacy) return
    scheduled=true
    queueMicrotask(()=>{
      scheduled=false
      if (!disposed) ctx.emit?.('tools/change')
    })
  }
  const home = config?.home ?? join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'rustdesk-use')
  const vm = createWorkspace(home, {
    prepareKit:prepareDesktopKit, computerUse:createComputerUse(ctx), programs:createCuaPrograms(ctx),
    workspaceRegistry: ctx.workspaceRegistry, sessions: ctx.sessions, toolsChanged,
    policyOf(session) {
      const policy = ctx.approval.effectivePolicy(session)
      const presets = ctx.get?.('permissionPresets', false)
      const preset = presets?.current(session)
      const resolved = ctx.get?.('sandboxPolicy', false)?.resolve({ session })
      return { policy, preset, sandbox: resolved?.mode, workspaceRoot: resolved?.workspaceRoot }
    }
  })
  ctx.on?.('session/event', (session, event) => {
    if (event.type==='turn/start') vm.beginTurn(session)
    if (event.type==='turn/end') vm.endTurn(session)
    if (['approval/policy', 'permission/preset', 'sandbox/mode'].includes(event.type))
      vm.invalidateAccess(session)
  })
  ctx.on?.('session/disposed', session => {vm.endTurn(session);vm.invalidateAccess(session)})
  ctx.on?.('agent/disposed', ({agent}) => { if (agent?.session) vm.endTurn(agent.session) })
  ctx.effect(() => () => { disposed=true; vm.dispose() }, 'rustdesk-use: disconnect')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/rustdesk-use', methods: ['POST','GET'], requestBody: 'buffered',
    async fetch(request) {
      if (request.method === 'GET') {
        const kit = vm.takeKit(new URL(request.url).searchParams.get('desktopKit'))
        if (!kit) return new Response('助手下载链接已失效，请在 dsh 中重新获取。', {status:404})
        return new Response(kit.bytes, {headers:{
          'content-type':'application/zip', 'cache-control':'private, no-store',
          'content-disposition':'attachment; filename="' + kit.filename + '"',
          'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer'
        }})
      }
      if (request.headers.get('x-dsh-rustdesk-use') !== '1' ||
          !/^application\/json\b/i.test(request.headers.get('content-type') ?? '') ||
          request.headers.get('sec-fetch-site') === 'cross-site') return new Response(null, { status: 403 })
      const options = { headers: { 'cache-control': 'no-store' } }
      try {
        const body = await request.json()
        if (body?.action === 'fileOpen' || body?.action === 'fileRequest') {
          const site = request.headers.get('sec-fetch-site')
          const origin = request.headers.get('origin')
          // Fetch Metadata may be absent on an HTTP-only LAN deployment.
          const same = site === 'same-origin' || (!site && origin && origin !== 'null' && origin === new URL(request.url).origin)
          if (!same || request.headers.get('x-dsh-file-panel') !== '1') return new Response(null, {status:403})
        }
        const value = await vm.ui(body, request.signal)
        return Response.json({ ok: true, value }, options)
      } catch (err) {
        const diagnostic = redactDiagnostic(err?.diagnostic)
        return Response.json({ ok: false, message: err.message, ...(diagnostic ? { diagnostic } : {}) }, options)
      }
    }
  }), 'rustdesk-use: sidebar')
  const registry=createModelTools(ctx,vm,defineTool,legacy)
  if (legacy) {
    for (const tool of registry.getAll())
      ctx.effect(()=>ctx.tools.register(tool),'rustdesk-use: '+tool.name)
  } else ctx.effect(()=>ctx.tools.include(registry),'rustdesk-use: workspace tools')
}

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

// Desktop's protocol handler checks dsh-app://app, removes the browser
// origin headers and replaces the complete Cookie header. Ask DSH to
// verify just that credential, never a bearer token or another cookie.
function fileSource(request, authentication) {
  const site = request.headers.get('sec-fetch-site')
  const origin = request.headers.get('origin')
  if (site !== null && site !== 'same-origin') return 'file_origin'
  if (origin !== null) {
    const url = new URL(request.url)
    if (url.origin !== 'http://dsh.internal') return origin === url.origin ? null : 'file_origin'
    // The DSH HTTP bridge constructs a synthetic URL after validating
    // Host. Compare the browser's origin with the original authority.
    const host = request.headers.get('host')
    if (host && !/[\s\\/@?#,]/.test(host)) {
      try {
        const {protocol} = new URL(origin)
        if (['http:','https:'].includes(protocol) && new URL(protocol+'//'+host).origin === origin) return null
      } catch { /* malformed origin or host */ }
    }
    return 'file_origin'
  }
  if (site === 'same-origin') return null
  const cookie = request.headers.get('cookie')
  if (!cookie || !/^dsh-desktop-session=[A-Za-z0-9_-]+$/.test(cookie)) return 'file_source_missing'
  if (!authentication) return 'file_desktop_service'
  try {
    const result = authentication.authenticate({headers:{cookie}, signal:request.signal})
    if (result?.rejection === 503) return 'file_desktop_service'
    if (result?.peer?.principal?.kind === 'owner' && !result.peer.signal?.aborted) return null
  } catch { return 'file_desktop_service' }
  return 'file_desktop_auth'
}

function forbidden(code) {
  return Response.json({ok:false,code},{status:403,headers:{'cache-control':'no-store'}})
}

export function apply(ctx, config) {
  // Cordis treats connection.authentication as a separate dependency.
  // Bind it in its own scope so older Web hosts can still load the plugin.
  let desktopAuth
  ctx.inject?.(['connection.authentication'], scope => {
    const service = scope['connection.authentication']
    desktopAuth = service
    return () => { if (desktopAuth === service) desktopAuth = undefined }
  })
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
      if (request.headers.get('sec-fetch-site') === 'cross-site') return forbidden('cross_site')
      if (request.headers.get('x-dsh-rustdesk-use') !== '1' ||
          !/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return forbidden('request_headers')
      const options = { headers: { 'cache-control': 'no-store' } }
      try {
        const body = await request.json()
        if (['fileAuthorize','fileOpen','fileRequest'].includes(body?.action)) {
          if (request.headers.get('x-dsh-file-panel') !== '1') return forbidden('file_headers')
          const denied = fileSource(request, desktopAuth)
          if (denied) return forbidden(denied)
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

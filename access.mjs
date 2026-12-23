import { randomUUID } from 'node:crypto'

const modes = ['follow', 'workspace', 'readonly', 'ask']
const stale = '远程操作权限已变化，请刷新状态后重试。'
const never = '此对话的审批策略为 never，dsh 不会弹出逐次确认。'
const askHint = '需要逐次确认时，请在 dsh 中选择支持审批的模式，例如「工作区内修改」。'
const readonly = '只读模式仅允许无参数 vm_status 查看本地连接状态。'

// One instance per verified connection. Neither settings nor authorizations
// are host properties. Browser revisions never appear in the tool response.
export function connectionAccess(sessions, policyOf) {
  const states = new Map()

  function reset(id, mode = 'follow', grant = null) {
    const next = { mode, grant, owner: mode === 'workspace' ? sessions.get(id) : null, revision: randomUUID() }
    states.set(id, next)
    return next
  }

  function invalidate(id) {
    const state = states.get(id)
    if (state) reset(id, state.mode === 'workspace' ? 'follow' : state.mode)
  }

  function evaluate(id, session) {
    let host
    try { if (session) host = policyOf?.(session) }
    catch { /* Custom hosts can lack the permission projection. Never infer a grant. */ }
    const { policy = 'unknown', preset = 'unknown', sandbox = 'unknown' } = host ?? {}
    let state = states.get(id) ?? reset(id)
    const live = session != null && session.id === id && sessions?.get(id) === session &&
      session.header?.origin !== 'subagent'
    const full = live && preset === 'danger-full-access' && sandbox === 'danger-full-access' && policy === 'never'
    const canWorkspace = full || (live && preset === 'workspace-write' && sandbox === 'workspace-write' && policy === 'ask')
    if (state.owner && (state.owner !== session || !canWorkspace)) state = reset(id)
    const canGrant = state.mode === 'follow' && full
    if (state.grant && (!canGrant || state.grant !== session)) state = reset(id, state.mode)

    let effect = 'prompt', message = '每次远程操作都需要 dsh 批准。'
    if (state.mode === 'readonly' || sandbox === 'read-only' || preset === 'read-only') {
      effect = 'blocked'
      message = readonly
    } else if (state.mode === 'workspace') {
      effect = 'workspace'
      message = '工作区内操作免审批。Windows 沙箱限制写入和删除，允许私有临时目录，不限制读取和联网。' +
        (policy === 'never' ? 'never 禁止区外审批，请切换到支持审批的会话模式。' : '区外写入需单次审批。')
    } else if (state.grant) {
      effect = 'authorized'
      message = '当前对话已授权本次连接，可执行命令、传输文件和查询任务。'
    } else if (policy === 'never') {
      effect = 'blocked'
      message = never + (canGrant
        ? '请在「RustDesk 连接 → 远程操作权限」中手动授权本次连接。'
        : full ? '请选「跟随会话」后手动授权，或使用「工作区操作」。' : askHint)
    } else if (policy !== 'ask') {
      message = '无法确认会话权限。每次操作仍须由 dsh 批准。'
    }
    return { state, info: { mode: state.mode, policy, preset, effect, message, canGrant: canGrant && !state.grant, canWorkspace } }
  }

  function describe(id, session, sidebar) {
    const { state, info } = evaluate(id, session)
    return sidebar ? { ...info, revision: state.revision } : info
  }

  function change(id, { revision, setting }) {
    const session = sessions?.get(id)
    const { state, info } = evaluate(id, session)
    if (revision !== state.revision) throw new Error(stale)
    if (setting === 'grant') {
      if (!info.canGrant || state.grant) throw new Error('仅当前使用「完全权限」且审批策略为 never 的主对话可授权本次连接。')
      reset(id, 'follow', session)
    } else if (setting === 'revoke') {
      invalidate(id)
    } else {
      if (!modes.includes(setting)) throw new Error('无效的远程操作权限。')
      if (setting === 'ask' && info.policy === 'never') throw new Error(never + askHint)
      if (setting === 'workspace' && !info.canWorkspace) throw new Error('当前对话不支持工作区操作。')
      reset(id, setting)
    }
  }

  async function authorize(session, approval, request, outside) {
    request.signal.throwIfAborted()
    const { state, info } = evaluate(session.id, session)
    if (info.effect === 'blocked') throw new Error(info.message)
    // An explicit connection grant is only applicable to this live, full-access
    // session. A refusal or failure from DSH is always final for the operation.
    const workspace = info.effect === 'workspace'
    if (workspace && outside && info.policy !== 'ask') throw new Error(never + '本次操作超出工作区。' + askHint)
    if (info.effect === 'prompt' || (workspace && outside)) {
      const decision = await approval.request(request)
      if (decision === 'cancelled') throw new Error('审批已取消，本次操作未执行。')
      if (decision === 'unavailable') throw new Error('dsh 暂时无法提供审批，本次操作未执行。')
      if (decision !== 'allowed-once') throw new Error('dsh 未批准，本次操作未执行。')
    }
    function recheck() {
      request.signal.throwIfAborted()
      const current = evaluate(session.id, session)
      if (current.state !== state || current.info.effect !== info.effect ||
          current.info.policy !== info.policy || current.info.preset !== info.preset)
        throw new Error(stale)
    }
    return { recheck, confined: workspace && !outside, canAsk: info.policy === 'ask' }
  }

  return { describe, change, authorize, invalidate }
}

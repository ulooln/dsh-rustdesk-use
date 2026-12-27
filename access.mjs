import { randomUUID } from 'node:crypto'

const modes = ['follow', 'workspace', 'readonly', 'ask']
const stale = '远程操作权限已变化，请刷新状态后重试。'
const never = '此对话的审批策略为 never，dsh 不会弹出逐次确认。'
const askHint = '需要逐次确认时，请在 dsh 中选择支持审批的模式，例如「工作区内修改」。'
const readonly = '只读模式仅允许无参数 vm_status 查看本地连接状态。'

// Both grants belong to one verified workspace connection. Changing the base
// permission also clears the narrower consent for a high-privilege SSH token.
export function connectionAccess(sessions, policyOf, signal) {
  const setting = (mode = 'follow', granted = false, highGranted = false) => ({ mode, granted, highGranted, revision: randomUUID() })
  let review
  let state = setting()
  signal.addEventListener('abort', () => { state = setting() }, { once: true })

  // Only invalidate in-flight operations from the affected caller. A policy
  // change or disposal must not revoke or widen the other chats' access.
  const changes = new WeakMap()
  function invalidate(session) {
    changes.set(session, Symbol())
  }

  function evaluate(session) {
    let host
    try { if (session) host = policyOf?.(session) }
    catch { /* A missing host projection cannot qualify for unattended access. */ }
    const { policy = 'unknown', preset = 'unknown', sandbox = 'unknown' } = host ?? {}
    const { mode, granted } = state
    const full = preset === 'danger-full-access' && sandbox === 'danger-full-access' && policy === 'never'
    const writable = ['workspace-write', 'danger-full-access'].includes(sandbox) &&
      ['ask', 'never'].includes(policy) && preset !== 'read-only'
    // Only a live main chat can initiate a grant. Tool calls are already bound
    // by workspaceOf(), including side chats absent from the main session list.
    const main = !signal.aborted && !!session?.id && session.header?.origin !== 'subagent'
    const canGrant = main && mode === 'follow' && !granted && full
    const canWorkspace = main && (full || (preset === 'workspace-write' && sandbox === 'workspace-write' && policy === 'ask'))

    let effect = 'prompt', message = '每次远程操作都需要 dsh 批准。'
    if (signal.aborted) {
      effect = 'blocked'
      message = '连接已关闭，工作区授权已失效。请断开后重新连接。'
    } else if (mode === 'readonly' || sandbox === 'read-only' || preset === 'read-only') {
      effect = 'blocked'
      message = readonly
    } else if (granted && full) {
      effect = 'authorized'
      message = '当前对话可执行任意 PowerShell 命令、传输文件和查询任务。'
    } else if (mode === 'workspace' || granted) {
      // The grant is shared, but a less privileged caller cannot borrow
      // the granting chat's full-access preset or its one-off approvals.
      if (writable) {
        effect = 'workspace'
        message = (granted ? '当前对话受 dsh 写入权限限制。' : '') +
          '区内操作免审批。Windows 沙箱限制写入和删除，允许私有临时目录，不限制读取和联网。' +
          (policy === 'never' ? 'never 禁止区外审批。' : '区外写入需单次审批。')
      } else {
        effect = 'blocked'
        message = '无法确认当前对话的 dsh 写入权限，已停止远程操作。'
      }
    } else if (policy === 'never') {
      effect = 'blocked'
      message = never + (canGrant
        ? '命令和文件操作需授权本次连接。已配对的 Computer Use 可在对话中按应用授权。'
        : mode === 'follow' ? '请从同一工作区的主对话设置远程操作权限。' : askHint)
    } else if (policy !== 'ask') {
      message = '无法确认会话权限。每次操作仍须由 dsh 批准。'
    }
    return { scope: 'workspace', mode, granted, policy, preset, effect, message, canGrant, canWorkspace,
      highGranted:state.highGranted, canGrantHigh:main && effect === 'authorized' && !state.highGranted }
  }

  function describe(session, sidebar = false) {
    const info = evaluate(session)
    return sidebar ? { ...info, revision: state.revision } : info
  }

  function change(id, { revision, setting: action, scope, confirmation }) {
    // An old browser may still display beta.16's single-chat consent text.
    if (scope !== 'workspace') throw new Error('远程操作权限现由整个工作区共享，请刷新网页后重新确认。')
    if (signal.aborted || revision !== state.revision) throw new Error(stale)
    const session = sessions?.get(id)
    if (!session || session.id !== id) throw new Error('无法确认发起设置的对话，请在工作区主对话中刷新后重试。')
    const info = evaluate(session)
    if (action === 'reviewHigh') {
      if (!info.canGrantHigh) throw new Error('请先从完全权限主对话授权本次连接。')
      review = {session,revision,at:performance.now(),confirmation:randomUUID()}
      return {confirmation:review.confirmation,seconds:5}
    }
    if (action === 'grantHigh') {
      if (!info.canGrantHigh || !review || review.session !== session || review.revision !== revision ||
          review.confirmation !== confirmation || performance.now() - review.at > 120000) throw new Error(stale)
      if (performance.now() - review.at < 5000) throw new Error('请完整阅读高权限警告并等待五秒。')
      review = undefined
      state = setting('follow',true,true)
    } else if (action === 'revokeHigh') {
      if (!info.highGranted) throw new Error(stale)
      state = setting('follow',true)
    } else if (action === 'grant') {
      if (!info.canGrant) throw new Error('仅当前使用「完全权限」且审批策略为 never 的主对话可授权本次连接。')
      state = setting('follow', true)
    } else if (action === 'revoke') {
      if (!state.granted) throw new Error(stale)
      state = setting()
    } else {
      if (!modes.includes(action)) throw new Error('无效的远程操作权限。')
      if (action === 'ask' && info.policy === 'never') throw new Error(never + askHint)
      if (action === 'workspace' && !info.canWorkspace) throw new Error('当前对话不支持工作区操作。')
      state = setting(action)
    }
  }

  async function authorize(session, approval, request, outside, high = false) {
    request.signal.throwIfAborted()
    const selected = state
    const version = changes.get(session)
    const info = evaluate(session)
    // DSH's application card is independent of shell approval policy. This
    // exception only reaches the paired, application-gated Computer Use path.
    const appConsent = request.toolName==='vm_computer_use' && !high && info.canGrant
    if (info.effect === 'blocked' && !appConsent) throw new Error(info.message)
    const highApproval = high && !(info.highGranted && info.effect === 'authorized')
    if (highApproval && info.policy !== 'ask')
      throw new Error('高权限 SSH 通道未授权。请在主对话的「高权限通道」单独授权。未执行，禁止自动改用其他通道。')
    const workspace = info.effect === 'workspace'
    if (workspace && outside && info.policy !== 'ask') throw new Error(never + '本次操作超出工作区。' + askHint)
    if (highApproval || info.effect === 'prompt' || (workspace && outside)) {
      const decision = await approval.request(request)
      if (decision === 'cancelled') throw new Error('审批已取消，本次操作未执行。')
      if (decision === 'unavailable') throw new Error('dsh 暂时无法提供审批，本次操作未执行。')
      if (decision !== 'allowed-once') throw new Error('dsh 未批准，本次操作未执行。')
    }
    function recheck() {
      request.signal.throwIfAborted()
      const current = evaluate(session)
      if (state !== selected || changes.get(session) !== version || current.effect !== info.effect ||
          current.policy !== info.policy || current.preset !== info.preset)
        throw new Error(stale)
    }
    return { recheck, revision:selected.revision, callerVersion:version, confined: workspace && !outside, canAsk: info.policy === 'ask' }
  }

  function retarget() {
    // A grant for one Windows account cannot be reused on another account.
    state = setting(state.mode)
  }

  return { describe, change, authorize, invalidate, retarget }
}

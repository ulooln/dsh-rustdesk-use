window.__ModuleLoader__.load({
  id: 'dsh-rustdesk-use',
  factory(require) {
    const { createElement: h, useEffect, useRef, useState, useSyncExternalStore } = require('react')
    const id = 'dsh-rustdesk-use'
    const css = `.rdvm { --vm-fg: var(--dsw-alias-label-primary,#1d2939); --vm-muted: var(--dsw-alias-label-secondary,#637082);
  --vm-surface: var(--dsw-alias-bg-layer-1,#fff); --vm-line: color-mix(in srgb,currentColor 14%,transparent);
  --vm-soft: color-mix(in srgb,currentColor 4%,transparent); --vm-accent: #1768ca;
  --vm-ok: #087b60; --vm-bad: #bb3434; color: var(--vm-fg); font: 14px/1.5 system-ui,sans-serif; }
@media (prefers-color-scheme:dark){.rdvm{--vm-fg:var(--dsw-alias-label-primary,#edf2fa);--vm-surface:var(--dsw-alias-bg-layer-1,#20242d);--vm-muted:var(--dsw-alias-label-secondary,#a6b1c0);--vm-ok:#44c9a3;--vm-bad:#ff9191}}
.rdvm * {box-sizing:border-box}
.rdvm button,.rdvm input,.rdvm select{font:inherit;line-height:1.35;color:inherit;border:1px solid var(--vm-line);background:transparent;border-radius:8px;padding:8px 11px;min-height:34px}
.rdvm button{cursor:pointer;font-size:13px;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;justify-content:center}
.rdvm button:hover:not(:disabled){background:var(--vm-soft)}
.rdvm :is(button,input,select):focus-visible{outline:2px solid #579afa;outline-offset:2px}
.rdvm button:disabled{opacity:.48;cursor:default}
.rdvm .primary{background:var(--vm-accent);color:white;border-color:transparent}
.rdvm .primary:hover:not(:disabled){background:#1556aa}
.rdvm button.plain{border:0}
.rdvm .warn{color:var(--vm-bad)}
.rdvm .ok{color:var(--vm-ok)}
.rdvm-icon{position:relative;display:inline-flex}
.rdvm-icon[data-linked]::after{content:"";position:absolute;right:-1px;bottom:0;width:6px;height:6px;border-radius:50%;background:#10a37f}
.rdvm-icon[data-linked="error"]::after{background:#d64040}
.rdvm .dot{display:inline-block;flex:none;width:7px;height:7px;background:currentColor;border-radius:50%}
.rdvm .panel{background:var(--vm-surface);color:inherit;border:1px solid var(--vm-line);padding:0;margin:auto;width:min(680px,94vw);max-width:94vw;max-height:92vh;border-radius:16px;box-shadow:0 20px 85px #08172e33;overflow:auto;text-align:left;font:inherit}
.rdvm .panel::backdrop{background:#0b182e42}
.rdvm .panel.trust{width:min(482px,94vw);padding:22px;max-height:92vh}
.rdvm .trust .badge{display:flex;align-items:center;justify-content:center;background:#2781e419;color:#3283e6;border-radius:10px;width:36px;height:36px}
.rdvm .trust strong{font-size:17px}
.rdvm .trust .facts{margin:18px 0 14px}
.rdvm .trust .route{gap:6px;margin-bottom:12px}
.rdvm .trust code{user-select:text;word-break:break-all;white-space:normal;font:13px/1.6 ui-monospace,monospace}
.rdvm .trust .bar{justify-content:flex-end;margin-top:20px}
.rdvm .trust details{margin-top:7px}
.rdvm.inline{width:100%;height:100%;overflow:auto;padding:24px 12px}
.rdvm.inline > section.panel{width:100%;max-width:680px;max-height:none;box-shadow:none}
.rdvm .top,.rdvm .bar,.rdvm .line{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.rdvm .top{padding:14px 18px 14px 22px;border-bottom:1px solid var(--vm-line);gap:12px}
.rdvm .top strong{font-size:16px;font-weight:650}
.rdvm .top .badge{height:34px;width:34px;display:grid;place-items:center;background:#2781e419;color:#3283e6;border-radius:10px}
.rdvm .top .signal{font-size:12px;display:flex;align-items:center;gap:7px}
.rdvm .push{margin-left:auto}
.rdvm .grid{display:grid;grid-template-columns:174px minmax(0,1fr);min-height:372px}
.rdvm .hosts{padding:16px 10px;border-right:1px solid var(--vm-line);background:var(--vm-soft);min-width:0}
.rdvm .hosts button{width:100%;justify-content:flex-start;margin-bottom:5px;text-align:left;gap:9px}
.rdvm .hosts .chosen,.rdvm .segment button[aria-pressed=true]{background:#2885ef1a;color:var(--vm-fg);font-weight:600;box-shadow:inset 0 0 0 1px #287cdf4d}
.rdvm .hosts .label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block;min-width:0}
.rdvm small,.rdvm .hint{color:var(--vm-muted);font-size:12px;display:block;line-height:1.55;overflow-wrap:anywhere;font-weight:400}
.rdvm .detail{padding:20px 22px;min-width:0;display:flex;flex-direction:column;gap:15px}
.rdvm .pair{display:grid;gap:12px;grid-template-columns:1fr 1fr}
.rdvm .field{display:flex;flex-direction:column;gap:5px;font-weight:500;font-size:13px;min-width:0}
.rdvm .field input{width:100%;font-size:13px;font-weight:400;background:var(--vm-surface)}
.rdvm .segment{display:flex;gap:3px;background:var(--vm-soft);padding:3px;border-radius:10px}
.rdvm .segment button{flex:1;border:0;padding:6px 3px;min-height:30px}
.rdvm .sub{display:flex;flex-direction:column;gap:11px}
.rdvm .bar{margin-top:auto;border-top:1px solid var(--vm-line);padding-top:15px}
.rdvm .message{font-size:12px;overflow-wrap:anywhere;white-space:pre-wrap;padding:9px 11px;border-radius:8px;background:var(--vm-soft)}
.rdvm .facts{display:grid;grid-template-columns:max-content minmax(0,1fr);align-items:baseline;gap:9px 16px;font-size:13px;margin:0;word-break:break-word}
.rdvm .facts dt{color:var(--vm-muted)}
.rdvm .facts dd{margin:0;white-space:normal;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.rdvm .route{padding:13px 14px;border-radius:10px;background:var(--vm-soft);display:flex;flex-direction:column;gap:5px}
.rdvm .route code{font:13px/1.5 ui-monospace,monospace;overflow-wrap:anywhere}
.rdvm .code{font-size:12px;font-family:ui-monospace,monospace;letter-spacing:0}
.rdvm summary{cursor:pointer;font-size:13px;font-weight:550;padding:4px 0}
.rdvm details[open] summary{margin-bottom:9px}
.rdvm .secret{display:flex;flex-direction:column;gap:6px}
.rdvm .secret input{letter-spacing:.1em}
.rdvm .secret input::placeholder{letter-spacing:normal}
.rdvm .linknote{color:var(--vm-muted);font-size:12px;line-height:1.55}
.rdvm .linknote a{color:inherit;text-decoration:underline}
@media(max-width:610px){.rdvm .grid{grid-template-columns:1fr}.rdvm .hosts{display:flex;overflow:auto;gap:5px;border-bottom:1px solid var(--vm-line);border-right:0;padding:8px}.rdvm .hosts button{width:auto;flex:none;max-width:156px;margin-bottom:0}.rdvm .detail{padding:14px}.rdvm .top{padding:10px}.rdvm .pair{gap:8px}.rdvm .segment button{font-size:12px}}`
    const modes = { default: '跟随客户端', public: '官方公共', custom: '自建服务器' }
    const button = (text, onClick, props = {}) => h('button', { type: 'button', onClick, ...props }, text)
    const box = (className, ...children) => h('div', { className }, ...children)
    const hint = text => h('small', null, text)
    const monitor = (size = 17) => h('svg', { width: size, height: size, viewBox: '0 0 24 24',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', 'aria-hidden': true },
      h('rect', { x: 2.5, y: 3.5, width: 19, height: 13, rx: 2.5 }),
      h('path', { d: 'M12 17v3.5M8 20.5h8m-9-13 2.5 2.4L7 12.5m5 0h4' }))

    async function api(action, sessionId, extra = {}) {
      const response = await fetch('api/rustdesk-use', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-dsh-rustdesk-use': '1' },
        body: JSON.stringify({ action, sessionId, ...extra })
      })
      if (!response.ok) throw new Error('dsh 请求失败，HTTP ' + response.status)
      const reply = await response.json()
      if (!reply.ok) throw new Error(reply.message)
      return reply.value
    }

    function TrustDialog({ challenge, decide }) {
      const ref = useRef(null)
      const cancel = useRef(null)
      const { name, rustdeskId, alias, kind, fingerprint } = challenge
      const command = 'ssh-keygen -lf "$env:ProgramData\\ssh\\ssh_host_' + kind.toLowerCase() + '_key.pub" -E sha256'
      useEffect(() => {
        const dialog = ref.current
        dialog.showModal()
        cancel.current.focus()
        const timer = setTimeout(() => decide(false, true), challenge.expiresIn)
        return () => { clearTimeout(timer); dialog.close() }
      }, [challenge])
      return h('dialog', { ref, className: 'panel trust', 'aria-label': '确认 SSH 主机指纹',
        onCancel: e => { e.preventDefault(); decide(false) } },
        box('line', box('badge', monitor(21)), h('strong', null, '确认 SSH 主机指纹')),
        h('dl', { className: 'facts' },
          h('dt', null, '主机别名'), h('dd', null, name),
          h('dt', null, 'RustDesk ID'), h('dd', null, rustdeskId)),
        box('route', hint(kind + ' · SHA256 指纹'), h('code', null, fingerprint)),
        hint('首次连接，请在目标主机上核对完整指纹。确认一致后将公钥保存到 ~/.ssh/known_hosts，以后连接自动核验。'),
        h('details', null, h('summary', null, '如何在 Windows 上核对？'),
          hint('在可信的 Windows PowerShell 中运行以下命令，比较 SHA256 指纹。若不一致，请取消连接。'),
          h('code', null, command), hint('保存别名：' + alias)),
        box('bar', button('取消', () => decide(false), { ref: cancel }), button('信任并连接', () => decide(true), { className: 'primary' })))
    }

    function Password({ inputRef, busy }) {
      return box('secret',
        h('label', { className: 'field' }, 'RustDesk 设备密码',
          h('input', { ref: inputRef, type: 'password', autoComplete: 'off', placeholder: '仅本次连接使用，不保存',
            disabled: !!busy, maxLength: 512, spellCheck: false })),
        h('div', { className: 'linknote' }, '自动连接使用第三方 ',
          h('a', { href: 'https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.2.0', target: '_blank', rel: 'noreferrer' }, 'rdcli 0.2.0'),
          '，首次从 GitHub 下载并校验。设备密码只传给本次隧道进程。公共服务可能需要主控端已登录。'))
    }

    function HostForm({ draft, setDraft, existing, cancel, save, busy, inputRef, canConnect }) {
      const update = patch => setDraft(previous => ({ ...previous, ...patch }))
      function field(label, key, placeholder, props = {}) {
        return h('label', { className: 'field' }, label, h('input', {
          value: draft[key] ?? '', placeholder, required: true, autoComplete: 'off', spellCheck: false,
          onChange: e => update({ [key]: e.target.value }), ...props
        }))
      }
      const mode = draft.serverMode
      return h('form', { className: 'sub', onSubmit: e => {
        e.preventDefault()
        const host = Object.fromEntries(Object.entries(draft).map(([key, v]) => [key, typeof v === 'string' ? v.trim() : v]))
        host.rustdeskId = host.rustdeskId.replace(/\s+/g, '')
        host.port = Number(host.port)
        if (!host.name) host.name = 'win-' + host.rustdeskId.toLowerCase()
        save(host, e.nativeEvent.submitter?.value === 'auto')
      } },
      box('pair', field('RustDesk ID', 'rustdeskId', '123 456 789'),
        field('主机别名', 'name', '默认 win-设备ID', { required: false, disabled: existing, pattern: '[a-z0-9][a-z0-9_\\-]{0,47}', title: '小写英文、数字、下划线和短横线，首位为字母或数字' })),
      canConnect && h(Password, { inputRef, busy }),
      box('field', 'RustDesk 服务器', box('segment', ...Object.entries(modes).map(([key, label]) =>
        button(label, () => update({ serverMode: key }), { key, 'aria-pressed': mode === key })))),
      mode === 'custom' ? box('sub',
        field('ID 服务器（hbbs）', 'server', 'rd.example.com:21116'),
        field('服务器公钥（Key）', 'publicKey', 'id_ed25519.pub 文件内容'),
        hint('仅用于这台主机。不要填写私钥、密码或 API 令牌。'))
        : hint(mode === 'public' ? '本次通过 RustDesk 公共服务器查找设备。' : '使用 Linux 端 RustDesk 当前的网络配置。'),
      h('details', { open: existing || undefined }, h('summary', null, '高级设置 · SSH 与文件交换'),
        box('sub', box('pair', field('本地 TCP 端口', 'port', '22011', { type: 'number', min: 1024, max: 65535 }),
        field('Windows 用户', 'user', 'dshtest')),
      field('Linux SSH 私钥路径', 'identityFile', '/home/dev/.ssh/dsh_win11'),
      field('Linux 文件交换目录', 'exchangeDir', '/home/dev/project/vm-exchange'),
      hint('请预先建立交换目录。首次连接会提示核对 SSH 主机指纹。编辑配置会解除使用该主机的对话绑定。'))),
      hint(canConnect ? '连接会保存主机配置并进入 default 工作区。首次使用请核对高级设置。' : '打开未绑定主机的对话后可以直接连接。'),
      box('bar', button('取消', cancel, { className: 'plain', disabled: busy }),
        button('保存主机', undefined, { type: 'submit', value: 'save', className: canConnect ? 'push' : 'primary push', disabled: busy }),
        canConnect && button(busy === 'auto' ? '正在连接…' : '连接', undefined, { type: 'submit', value: 'auto', className: 'primary', disabled: !!busy })))
    }

    function Panel({ sessionId, layout, setLink }) {
      const dialog = useRef(null)
      const passwordRef = useRef(null)
      const clearPassword = () => { if (passwordRef.current) passwordRef.current.value = '' }
      const [snapshot, setSnapshot] = useState({ hosts: [], active: null })
      const [draft, setDraft] = useState(null)
      const [key, setKey] = useState('')
      const [project, setProject] = useState('default')
      const [busy, setBusy] = useState('')
      const [note, setNote] = useState(null)
      const [removing, setRemoving] = useState(false)
      const [challenge, setChallenge] = useState(null)
      const waiting = useRef(null)
      function cancelPending() {
        const token = waiting.current
        waiting.current = null
        if (token) void api('cancelTrust', sessionId, { token }).catch(() => {})
      }
      useEffect(() => cancelPending, [])
      function receive(value) {
        const { trust, ...next } = value
        setSnapshot(next)
        if (!trust) return
        waiting.current = trust.token
        if (!dialog.current || (layout && !dialog.current.open)) return cancelPending()
        setChallenge(trust)
      }
      function decide(accept, expired = false) {
        const token = waiting.current
        if (!token) return
        setChallenge(null)
        if (expired) {
          cancelPending()
          setNote({ error: true, text: '指纹确认已超时，请重新连接。' })
          return
        }
        waiting.current = null
        void run(accept ? 'trust' : 'cancelTrust', { token })
      }
      const { hosts, active } = snapshot
      const selected = hosts.find(t => t.name === key) ?? hosts.find(t => t.name === active?.name) ?? hosts[0]
      const here = selected && selected.name === active?.name
      const existing = draft && hosts.some(t => t.name === draft.name) && draft.peer != null
      const failed = active?.lastError || note?.error
      const signal = failed ? 'warn' : active ? 'ok' : 'hint'
      const indicator = h('span', { className: 'dot ' + signal })
      function choose(name) { clearPassword(); setKey(name); setNote(null); setDraft(null); setRemoving(false); setProject('default') }
      function create() {
        choose('')
        let port = 22011
        while (hosts.some(t => t.port === port)) port++
        setDraft({ ...snapshot.defaults, name: '', rustdeskId: '', serverMode: 'public', port })
      }
      async function automatic(t, saveFirst = false) {
        if (!window.isSecureContext) {
          clearPassword()
          setNote({ error: true, text: '输入设备密码需要 HTTPS 或本机 localhost 页面。' })
          return
        }
        let password = passwordRef.current?.value
        if (!password) {
          passwordRef.current?.focus()
          setNote({ error: true, text: '请填写 RustDesk 设备密码。' })
          return
        }
        clearPassword()
        setNote(null)
        setBusy('auto')
        try {
          if (saveFirst) {
            setSnapshot(await api('save', sessionId, { host: t, createOnly: !existing }))
            choose(t.name)
          }
          const response = api('auto', sessionId, { name: t.name, project: saveFirst ? 'default' : project.trim(), password })
          password = undefined
          receive(await response)
        } catch (err) { setNote({ error: true, text: err.message }) }
        finally { password = undefined; setBusy('') }
      }
      async function run(action, payload) {
        if (busy) return
        setBusy(action)
        setNote(null)
        try {
          const value = await api(action, sessionId, payload)
          receive(value)
          if (action === 'save') choose(payload.host.name)
          if (action === 'remove') choose('')
          if (action === 'tunnel') setNote({ text: value.tunnel.note })
          if (action === 'disconnect') setNote({ text: active.automatic ? '已断开对话并关闭自动隧道。Windows 工作区已保留。' : '已断开对话。请在 RustDesk 中关闭不再使用的手动隧道。' })
          if (action === 'list' && value.active) setKey(value.active.name)
        } catch (err) { setNote({ error: true, text: err.message }) }
        finally { setBusy('') }
      }
      useEffect(() => {
        setLink(active)
        return () => setLink(null)
      }, [active, setLink])
      useEffect(() => {
        if (!layout) {
          void run('list')
          return
        }
        // Native navigation selects a main panel. Keep the previous view behind our dialog.
        let previous = null
        function syncPanel() {
          const selected = layout.panelInfo.getSnapshot().activePanelId
          if (selected !== id) { previous = selected; return }
          layout.selectPanel(previous)
          dialog.current.showModal()
          void run('list')
        }
        const unsubscribe = layout.panelInfo.subscribe(syncPanel)
        syncPanel()
        if (!dialog.current.open) void run('list')
        return unsubscribe
      }, [layout])
      async function copy() {
        try { await navigator.clipboard.writeText(selected.peer); setNote({ text: '已复制完整的 RustDesk 连接 ID。' }) }
        catch { setNote({ text: selected.peer }) }
      }
      function details(t) {
        const facts = [
          ['RustDesk ID', t.rustdeskId],
          ['服务器', t.serverMode === 'custom' ? t.server : modes[t.serverMode]],
          ['Windows 用户', t.user], ['文件交换目录', t.exchangeDir]
        ]
        if (here) facts.push(['Windows', active.hostname + ' · ' + active.windows + ' · ' + active.arch],
          ['工作区', active.root], ['上次验证', new Date(active.verifiedAt).toLocaleString()])
        return h('div', { className: 'sub' },
          box('line', h('strong', null, t.name), button('复制连接 ID', copy, { className: 'push plain' }),
            button('编辑', () => { setDraft({ ...t }); setNote(null); setRemoving(false) }, { disabled: !!busy })),
          h('dl', { className: 'facts' }, ...facts.flatMap(([k, v]) => [
            h('dt', { key: k }, k), h('dd', { key: k + 'Value' }, v)
          ])),
          !active && sessionId && h(Password, { inputRef: passwordRef, busy, key: t.name }),
          here && box('route', hint(active.automatic ? '自动隧道 · 断开时释放端口' : '手动隧道 · 由 RustDesk 客户端管理'),
            h('code', null, '127.0.0.1:' + t.port + '  →  127.0.0.1:22')),
          !here && h('label', { className: 'field' }, 'Windows 工作区名',
            h('input', { value: project, placeholder: 'default', onChange: e => setProject(e.target.value) })),
          !sessionId && hint('请先打开一个 dsh 对话，再连接工作区。'),
          active && !here && hint('此对话已绑定 ' + active.name + '。请先断开再切换。'),
          here && hint('本对话可用 vm_push、vm_exec、vm_status 和 vm_pull。SSH 每次操作重新连接。'),
          !active && h('details', null, h('summary', null, '手动隧道'),
            box('route', h('code', null, '127.0.0.1:' + t.port + '  →  127.0.0.1:22'),
              hint('由 RustDesk 客户端授权并映射，不使用上方密码。'),
              box('line', button('打开隧道', () => { clearPassword(); run('tunnel', { name: t.name }) }, { disabled: !!busy }),
                button('连接已有隧道', () => { clearPassword(); run('connect', { name: t.name, project: project.trim() }) },
                  { disabled: !!busy || !sessionId || !project.trim() })))),
          box('bar',
            button('刷新状态', () => run('list'), { className: 'plain', disabled: !!busy }),
            active ? button('断开 ' + active.name, () => run('disconnect'), { disabled: !!busy, className: 'push' })
              : button(busy === 'auto' ? '正在连接…' : '连接', () => automatic(t),
                { className: 'push primary', disabled: !!busy || !sessionId || !project.trim() })),
          removing ? box('line', hint('仅移除主机配置，保留远端文件。'),
            button('取消', () => setRemoving(false), { disabled: !!busy }),
            button('确认移除', () => run('remove', { host: { name: t.name } }), { className: 'warn', disabled: !!busy }))
            : box('line', button('移除主机', () => setRemoving(true), { className: 'plain warn', disabled: !!busy })))
      }
      return box(layout ? 'rdvm' : 'rdvm inline',
        challenge && h(TrustDialog, { challenge, decide }),
        h(layout ? 'dialog' : 'section', { ref: dialog, className: 'panel', 'aria-label': 'RustDesk 连接',
          onClose: () => { cancelPending(); setChallenge(null); clearPassword(); setNote(null); setRemoving(false); setDraft(null) } },
          box('top', box('badge', monitor(21)), h('strong', null, 'RustDesk 连接'),
            box('signal push ' + signal, indicator, active?.lastError ? '需检查连接' : active ? '已验证 · ' + active.name : '未连接'),
            layout && button('✕', () => dialog.current.close(), { className: 'plain', 'aria-label': '关闭' })),
          box('grid',
            box('hosts',
              button('＋ 添加主机', create, { disabled: !!busy }),
              ...hosts.map(t => button(
                h('span', { className: 'label' }, t.name, hint(t.rustdeskId)),
                () => choose(t.name),
                { key: t.name, className: 'plain' + (selected === t && !draft ? ' chosen' : ''), disabled: !!busy }))),
            box('detail',
              draft ? h(HostForm, { draft, setDraft, existing, cancel: () => setDraft(null), inputRef: passwordRef, canConnect: !!sessionId && !active,
                save: (host, connect) => connect ? automatic(host, true) : run('save', { host, createOnly: !existing }), busy })
              : selected ? details(selected)
              : box('sub', h('strong', null, busy ? '正在读取…' : '添加远程主机'),
                  hint('在当前对话中传输文件、构建和测试程序。请准备好 Windows 测试账户和 RustDesk ID。'),
                  box('line', button('添加第一台主机', create, { className: 'primary', disabled: !!busy }))),
              (note || active?.lastError) && h('div', { role: 'status', className: 'message' + (failed ? ' warn' : '') },
                note?.text ?? active.lastError)))))
    }

    function apply(ctx) {
      let link = null
      const listeners = new Set()
      function setLink(value) { link = value; for (const notify of listeners) notify() }
      function subscribe(notify) { listeners.add(notify); return () => listeners.delete(notify) }
      function HostIcon({ size }) {
        const active = useSyncExternalStore(subscribe, () => link)
        return h('span', { className: 'rdvm-icon',
          title: active ? active.name + ' / ' + active.project : undefined,
          'data-linked': active ? active.lastError ? 'error' : 'ok' : undefined
        }, monitor(size))
      }
      function HostPanel({ useSessions, modalLayout }) {
        const sessionId = useSessions?.(s => Object.values(s.byId ?? {}).find(x => x.retainedBy?.mainView > 0)?.id)
        return h(Panel, { key: sessionId ?? 'none', sessionId, layout: modalLayout, setLink })
      }
      ctx.effect(() => {
        const style = document.createElement('style')
        style.dataset.plugin = id
        style.textContent = css
        document.head.appendChild(style)
        return () => style.remove()
      }, id + ': styles')
      // The navigation entry and its destination only require the two native slots.
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: id }, HostPanel))
      // Automation is order 10, Context Insights is order 20.
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id, order: 15, label: () => 'RustDesk 连接'
      }, HostIcon))
      // A shell with the layout service can show a dialog over the current chat.
      // Without it the same form opens in the main panel, like Context Insights.
      ctx.inject(['slots', 'layout'], scope => {
        const { layout } = scope
        if (!layout.panelInfo?.subscribe || !layout.panelInfo.getSnapshot || !layout.selectPanel) return
        scope.slots.inject('shell.overlay', () => scope.slots.register(
          { name: 'shell.overlay', id }, props => h(HostPanel, { ...props, modalLayout: layout })
        ))
      })
    }

    return Object.defineProperty({ inject: ['slots'], apply }, Symbol.toStringTag, { value: 'Module' })
  }
})

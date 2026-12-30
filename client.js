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
.rdvm.remote-approval{display:grid;gap:12px;padding:16px 20px;border:1px solid #df9600;border-radius:18px;background:var(--vm-surface);overflow-wrap:anywhere}
.rdvm.remote-approval>.line:first-child{color:#df9600}
.rdvm.remote-approval .description{white-space:pre-wrap;color:var(--vm-muted)}
.rdvm.remote-approval input[type=checkbox]{width:18px;height:18px;min-height:0;accent-color:var(--vm-accent)}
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
.rdvm .grid.in-progress{min-height:312px}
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
.rdvm .connecting{display:flex;flex-direction:column;gap:22px;padding:4px 0;min-width:0;font-variant-numeric:tabular-nums}
.rdvm .connecting strong{overflow-wrap:anywhere}
.rdvm .steps{display:flex;margin:0;padding:0;list-style:none;color:var(--vm-muted);font-size:12px}
.rdvm .steps li{flex:1;text-align:center;position:relative;display:grid;justify-items:center;gap:6px}
.rdvm .steps li:not(:first-child):before{content:"";position:absolute;top:12px;width:calc(100% - 32px);right:calc(50% + 16px);height:2px;background:var(--vm-line)}
.rdvm .steps li span{border-radius:50%;display:grid;place-items:center;height:26px;width:26px;background:var(--vm-soft);font-weight:600}
.rdvm .steps .done span{background:color-mix(in srgb,var(--vm-ok) 12%,transparent);color:var(--vm-ok)}
.rdvm .steps .current{font-weight:600;color:var(--vm-fg)}
.rdvm .steps .current span{background:var(--vm-accent);color:white}
.rdvm .steps :is(.current,.done):not(:first-child):before{background:var(--vm-ok)}
.rdvm .transfer{padding:16px;border-radius:12px;background:var(--vm-soft);display:grid;gap:12px}
.rdvm .transfer .percent{font-weight:650;font-size:18px}
.rdvm .meter{overflow:hidden;height:8px;border-radius:6px;background:var(--vm-line)}
.rdvm .meter span{display:block;height:100%;background:#3085ec;border-radius:inherit;transition:width .35s ease}
.rdvm .meter:not([aria-valuenow]) span{width:35%;animation:rdvm-wait 1.65s infinite ease-in-out}
@keyframes rdvm-wait{from{transform:translateX(-100%)}to{transform:translateX(290%)}}
@media(prefers-reduced-motion:reduce){.rdvm .meter span{transition:none}.rdvm .meter:not([aria-valuenow]) span{animation:none;background:repeating-linear-gradient(110deg,#3085ec 0 6px,transparent 6px 10px);width:100%}}
.rdvm button.problem{width:100%;justify-content:space-between;text-align:left;gap:12px;line-height:1.6;color:var(--vm-bad);border:1px solid color-mix(in srgb,currentColor 16%,transparent);background:color-mix(in srgb,currentColor 5%,transparent)}
.rdvm button.problem:hover{background:color-mix(in srgb,currentColor 10%,transparent)}
.rdvm .problem span:first-child{min-width:0;max-height:6.4em;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere}
.rdvm .problem span:last-child{flex:none;font-weight:600;white-space:nowrap}
.rdvm .diagnosis .message{max-height:23vh;overflow:auto;user-select:text}
.rdvm .diagnosis .sub{margin-top:16px;gap:12px;line-height:1.6}
.rdvm .diagnosis ol{margin:0;padding-left:22px}
.rdvm .diagnosis li{padding-left:3px}
.rdvm .diagnosis li+li{margin-top:7px}
.rdvm .diagnosis li::marker{color:var(--vm-accent);font-weight:600}
.rdvm :is(.diagnosis,.kit) .log{border:1px solid var(--vm-line);border-radius:8px;padding:9px 11px;background:var(--vm-soft)}
.rdvm :is(.diagnosis,.kit) .log summary{padding:0;font-weight:600}
.rdvm :is(.diagnosis,.kit) .log pre{margin:9px 0 0;max-height:30vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;font:12px/1.55 ui-monospace,monospace}
.rdvm .admin-warning{color:var(--vm-bad);background:color-mix(in srgb,currentColor 5%,transparent);border:1px solid color-mix(in srgb,currentColor 25%,transparent);border-radius:10px;padding:12px 14px;line-height:1.55}
.rdvm .admin-warning strong{display:block;font-size:15px;margin-bottom:5px}
.rdvm .admin-warning code{font:12px/1.5 ui-monospace,monospace;overflow-wrap:anywhere}
.rdvm .facts{display:grid;grid-template-columns:max-content minmax(0,1fr);align-items:baseline;gap:9px 16px;font-size:13px;margin:0;word-break:break-word}
.rdvm .facts dt{color:var(--vm-muted)}
.rdvm .facts dd{margin:0;white-space:normal;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.rdvm .route{padding:13px 14px;border-radius:10px;background:var(--vm-soft);display:flex;flex-direction:column;gap:5px}
.rdvm .route code{font:13px/1.5 ui-monospace,monospace;overflow-wrap:anywhere}
.rdvm .account{overflow-wrap:anywhere;font-size:13px}
.rdvm .account button{min-height:28px;padding:4px 9px;font-size:12px}
.rdvm .access{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;border-top:1px solid var(--vm-line);padding-top:12px;font-size:13px}
.rdvm .access .segment{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}
@media(max-width:500px){.rdvm .access .segment{grid-template-columns:repeat(2,minmax(0,1fr))}}
.rdvm .setup{display:grid;gap:7px;padding:10px 12px;border-radius:10px;background:var(--vm-soft);min-width:0;grid-template-columns:minmax(0,1fr)}
@media(max-width:450px){.rdvm .top{gap:6px;padding:10px}.rdvm .top .signal{max-width:32%;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}}
.rdvm .setup button{font-size:12px;padding:5px 8px}
.rdvm .access .segment.execution{grid-template-columns:1fr 1.4fr 1fr}
.rdvm .routes{display:grid;gap:8px;font-size:13px}
.rdvm .routes .line{gap:5px 10px;overflow-wrap:anywhere}
.rdvm .routes .line+.line{padding-top:8px;border-top:1px solid var(--vm-line)}
.rdvm .routes small{font-variant-numeric:tabular-nums}
.rdvm .routes .warn,.rdvm .access .warn{color:var(--vm-bad)}
.rdvm .danger{color:white;background:#bb3434;border-color:#bb3434}
.rdvm .danger:hover:not(:disabled){background:#a32727}
@media(max-width:390px){.rdvm .segment.execution button{white-space:normal;font-size:12px;padding:6px 1px}}
.rdvm .segment.execution button[aria-pressed=true]{background:var(--vm-accent);color:#fff;box-shadow:none}
.rdvm .kit{display:block}
.rdvm .kit code{overflow-wrap:anywhere;user-select:all;font:12px/1.55 ui-monospace,monospace}
.rdvm .kit .line{gap:6px}
.rdvm .kit .sub{gap:7px;min-width:0}
.rdvm .kit .upgrade{display:grid;gap:6px;padding:10px 12px;border-left:3px solid var(--vm-accent);background:color-mix(in srgb,var(--vm-accent) 6%,transparent);border-radius:6px}
.rdvm .kit .upgrade ol{margin:0;padding-left:19px;font-size:13px}
.rdvm .kit .upgrade li+li{margin-top:4px}
.rdvm .access .line small{font-size:12px}
.rdvm .access>button{justify-self:start}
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

    async function httpError(response, panel) {
      const status = response.status
      const prefix = (panel ? '文件面板' : 'DSH 请求') + '（HTTP ' + status + '）'
      if (status === 401) return prefix + '登录已失效，请重新登录 DSH。'
      if (status === 403) {
        let code
        try { code = (await response.json())?.code } catch { /* DSH or proxy rejection */ }
        const hints = {
          cross_site:'已拒绝跨站请求。请从 DSH 原窗口打开插件。',
          request_headers:'缺少插件请求标识或请求格式不正确。请刷新 DSH，并检查代理是否保留请求头。',
          file_headers:'缺少文件面板标识。请刷新 DSH，并检查代理是否保留 X-DSH-File-Panel。',
          file_origin:'来源与 DSH 地址不匹配。请从 DSH 原窗口打开，并检查代理的 Host 和 Origin 配置。',
          file_source_missing:'未能验证请求来源。桌面版请完全退出并重新打开 DSH，Web 版请核对访问地址和代理设置。',
          file_desktop_service:'插件未能使用 DSH 桌面认证服务。请检查插件是否已更新，并查看 DSH 插件加载日志。',
          file_desktop_auth:'DSH 未接受当前桌面会话。请核对 DSH 登录状态和当前使用的配置。'
        }
        return prefix + (typeof code==='string' && Object.hasOwn(hints,code) ? hints[code] :
          'DSH 或代理拒绝访问。请检查当前 DSH 登录状态和访问权限。')
      }
      if (status === 404) return prefix + '未找到插件接口，请检查插件是否已加载并刷新 DSH。'
      if (status >= 500) return prefix + '服务暂时不可用，请检查 DSH 服务或代理状态。'
      return prefix + '请求失败。'
    }

    async function api(action, sessionId, extra = {}, signal) {
      const panel = ['fileAuthorize','fileOpen','fileRequest'].includes(action)
      const response = await fetch('api/rustdesk-use', {
        method: 'POST', credentials: 'same-origin', signal,
        ...(panel && {redirect:'error',cache:'no-store'}),
        headers: { 'content-type': 'application/json', 'x-dsh-rustdesk-use': '1',
          ...(panel && {'x-dsh-file-panel':'1'}) },
        body: JSON.stringify({ action, sessionId, ...extra })
      })
      if (!response.ok) throw new Error(await httpError(response,panel))
      const reply = await response.json()
      if (!reply.ok) {
        const error = new Error(reply.message)
        if (typeof reply.diagnostic === 'string' && reply.diagnostic) error.diagnostic = reply.diagnostic
        throw error
      }
      return reply.value
    }

    const steps = ['隧道', 'SSH', '检查', '部署', '启动']
    const phases = {
      tunnel: [0, '正在准备 RustDesk 隧道', '检查服务器配置和隧道组件。'],
      listen: [0, '正在启动端口映射', '等待本地端口开始监听。'],
      ssh: [1, '正在验证 SSH 连接', '等待 Windows 响应并验证登录身份。'],
      confirm: [1, '正在等待连接确认', '请回到发起连接的对话完成确认。'],
      fingerprint: [1, '正在读取 SSH 主机指纹'],
      trust: [1, '正在核对并保存主机公钥'],
      login: [1, '正在检查公钥文件权限并配置登录密钥'],
      repairKeys: [1, '正在修复公钥文件权限', '完成后会重新验证密钥登录。'],
      probe: [2, '正在检查 Windows 运行器', '核对系统架构、文件完整性和可续传的位置。'],
      retry: [2, '连接中断，正在重新检查', '即将核对 Windows 已接收的文件。'],
      cache: [3, '正在校验本地运行时', '检查主控端缓存的 node.exe。'],
      windowsDownload: [3, 'Windows 正在直接下载 node.exe'],
      verify: [3, '正在校验 node.exe', '等待 Windows 确认完整文件的 SHA-256。'],
      launch: [4, '正在启动 Windows 运行器', '等待运行器返回主机信息和工作区。'],
      helperBuild: [5, '正在生成桌面助手安装包'],
      helperProbe: [5, '正在检查桌面助手', '核对配套版本、安装文件和可续传的位置。'],
      helperRetry: [5, '正在复查助手文件', '检查已写入的内容和配套版本。'],
      helperDownload: [5, 'Windows 正在通过 HTTPS 下载助手', 'SFTP 未完成，已切换到 GitHub 指定提交。下载后校验文件清单。'],
      helperChecksum: [5, '正在校验并解压助手 ZIP', '等待 Windows 确认 ZIP 和配套文件的 SHA-256。'],
      helperVerify: [5, '正在核验下载的助手文件', '完成后请在桌面账户中确认安装。']
    }
    function amount(bytes, total) {
      if (total >= 1048576 && bytes > 0 && bytes < 1048576)
        return (bytes / 1024).toFixed(0) + ' KiB / ' + (total / 1048576).toFixed(1) + ' MiB'
      const scale = (total || bytes) >= 1048576 ? 1048576 : 1024
      const unit = scale === 1048576 ? ' MiB' : ' KiB'
      return (bytes / scale).toFixed(1) + (total ? ' / ' + (total / scale).toFixed(1) : '') + unit
    }
    function ConnectionProgress({ sessionId, action, name, onIdle }) {
      const [sample, setSample] = useState(null)
      const [unavailable, setUnavailable] = useState(false)
      const [now, setNow] = useState(() => performance.now())
      const since = useRef(now)
      useEffect(() => {
        let stopped = false, next, timeout, controller
        const tick = setInterval(() => setNow(performance.now()), 1000)
        async function poll() {
          let interval = 650
          controller = new AbortController()
          timeout = setTimeout(() => controller.abort(), 4500)
          try {
            const { progress } = await api('progress', sessionId, {}, controller.signal)
            if (stopped) return
            setUnavailable(false)
            if (progress?.stage === 'helperTransfer' || progress?.stage === 'helperProbe') interval = 250
            if (progress) setSample({ ...progress, at: performance.now() })
            else if (onIdle) { onIdle(); return }
          } catch {
            if (!stopped) setUnavailable(true)
          } finally { clearTimeout(timeout) }
          if (!stopped) next = setTimeout(poll, interval)
        }
        void poll()
        return () => {
          stopped = true
          controller?.abort()
          clearTimeout(next)
          clearTimeout(timeout)
          clearInterval(tick)
        }
      }, [sessionId, action])
      const manual = action === 'checkKit'
      const fallback = manual ? 'helperProbe' : action === 'auto' ? 'tunnel' : action === 'trust' ? 'trust'
        : action === 'repairKeys' ? 'repairKeys' : action === 'login' || action === 'adminLogin' ? 'login' : 'ssh'
      const { stage = fallback, file, bytes, total, offset, retry, attempt, full, alternate, block, blocks, files } = sample || {}
      const elapsed = Math.floor(((sample?.elapsed || 0) + Math.max(0, now - (sample?.at ?? since.current))) / 1000)
      const quiet = sample ? Math.floor((sample.quiet + Math.max(0, now - sample.at)) / 1000) : 0
      const duration = Math.floor(elapsed / 60) + ' 分 ' + String(elapsed % 60).padStart(2, '0') + ' 秒'
      const [current, title, info] = stage === 'download' ? [file === 'rdcli' ? 0 : 3, '正在下载 ' + file]
        : stage === 'helperTransfer' ? [5, offset ? 'SFTP 正在续传助手 ZIP' : 'SFTP 正在上传助手 ZIP']
        : stage === 'upload' ? [3, (offset ? '正在续传 ' : '正在上传 ') + file] : phases[stage] || phases[fallback]
      const labels = current === 5 ? [...steps, '助手'] : steps
      const kit = stage === 'helperTransfer' || stage === 'helperChecksum'
      const script = stage === 'upload' && file !== 'node.exe'
      const measured = !script && Number.isFinite(bytes) && total > 0
      const percent = measured ? (bytes > 0 && bytes * 100 < total
        ? Math.floor(10000 * bytes / total) / 100 : Math.floor(100 * bytes / total)) : undefined
      const count = stage === 'download' ? '主控端已下载 ' + amount(bytes, total)
        : stage === 'windowsDownload' ? 'Windows 已下载 ' + amount(bytes, total)
        : stage === 'helperDownload' && files ? '已下载 ' + files + ' 个文件，共 ' + amount(bytes)
        : kit ? 'Windows 已确认 ' + amount(bytes, total)
        : script ? null : stage === 'upload' || stage === 'verify' ? 'Windows 已写入 ' + amount(bytes, total) : null
      return box('connecting',
        box('line', h('strong', null, name), h('small', { className: 'push' }, '已用 ' + duration)),
        !manual && h('ol', { className: 'steps', 'aria-label': '连接步骤' }, ...labels.map((label, i) =>
          h('li', { key: label, className: i < current ? 'done' : i === current ? 'current' : '',
            'aria-current': i === current ? 'step' : undefined },
            h('span', { 'aria-hidden': true }, i < current ? '✓' : i + 1), label))),
        box('transfer',
          box('line', h('strong', { role: 'status' }, title),
            measured && h('span', { className: 'percent push' }, percent + '%')),
          h('div', { className: 'meter', role: 'progressbar', 'aria-label': title,
            'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent, 'aria-valuetext': count || undefined },
            h('span', { style: measured ? { width: (100 * bytes / total) + '%' } : undefined })),
          count && box('line', count, stage === 'upload' && hint('解压后'),
            kit && blocks > 0 && hint('本次已写入 ' + block + ' / ' + blocks + ' 块')),
          stage === 'helperTransfer' && hint(block < blocks ? '等待第 ' + (block + 1) + ' 块写入确认。' : '等待 SFTP 保存。'),
          kit && offset > 0 && hint('已核对前 ' + amount(offset) + '，只补传缺失内容。'),
          stage === 'windowsDownload' && hint(attempt
            ? '下载中断后正在重试（' + attempt + '/3），完成后会核对 SHA-256。'
            : '下载来源为 nodejs.org，完成后会核对 SHA-256。'),
          stage === 'windowsDownload' && offset > 0 && hint(full
            ? '服务器返回了完整文件，核对已有内容后再写入剩余部分。'
            : '从已保存的 ' + amount(offset) + ' 处继续下载。'),
          script && hint('文件大小 ' + amount(total) + '，等待 Windows 确认写入。'),
          info && hint(info),
          stage === 'upload' && offset > 0 && hint('已校验前 ' + amount(offset) + '，只传输剩余部分。'),
          stage === 'upload' && alternate && hint('原续传文件仍被占用，已改用备用文件。'),
          retry && !offset && stage !== 'retry' && stage !== 'helperRetry' && hint('连接曾中断，已触发自动复查。')),
        unavailable ? hint('暂时无法刷新进度，正在重试。连接请求仍在等待结果。')
          : quiet >= 15 && hint('已 ' + quiet + ' 秒没有新进度。' +
            (stage === 'windowsDownload' && !(attempt >= 3) ? '读取超时后会自动重试。'
              : stage === 'helperTransfer' ? 'SFTP 超时后将复查文件，必要时由 Windows 直接下载。'
              : stage === 'upload' && !script && bytes > offset && !retry
              ? '连续 30 秒未收到写入确认时，将自动复查并续传一次。' : '仍在等待响应。')))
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

    // Keep troubleshooting local. Never turn remote stderr into HTML, links or commands.
    const problems = [
      [/HTTPS|localhost 页面/i, '当前页面无法安全提交密码', '浏览器没有把当前地址识别为安全环境。',
        '通过 HTTPS 访问 dsh，或在主控机上通过 localhost 打开。', '确认地址属于你的 dsh 服务后再输入密码。'],
      [/管理员组|管理员共享/, '账户属于管理员组', 'Windows OpenSSH 默认让管理员共用授权文件。写入管理员共享文件需要单独确认。',
        '如果确实要测试管理员权限，请重新连接并完成红色警告中的五秒确认。', '普通软件测试建议使用普通 Windows 本地测试账户。', '如需使用现有管理员密钥，在高级设置中选用已由管理员配置的私钥。'],
      [/未提供密码登录/, 'SSH 服务未提供密码登录', '目标主机只允许其他登录方式，插件无法用密码添加公钥。',
        '核对目标电脑与 Windows 用户名。', '请管理员确认该账户允许的 SSH 登录方式。若只允许密钥，在高级设置中选择已授权的私钥。'],
      [/未提供公钥登录/, 'SSH 服务未提供密钥登录', '目标账户没有可用的公钥认证方式，保存公钥也无法用于重连。',
        '确认选中了正确的测试机和本地账户。', '请管理员检查 OpenSSH 的 PubkeyAuthentication 和该账户适用的规则。'],
      [/Windows 登录失败|Windows 账户密码|Windows 本地账户名/, 'Windows 账户登录失败', '常见原因是用户名或密码不匹配，或该账户没有 SSH 登录权限。',
        '在目标 Windows 上运行 whoami，核对普通本地账户名。', '填写账户密码。Windows Hello PIN 和 RustDesk 设备密码都不能代替账户密码。',
        '确认账户可用且允许 SSH 密码登录。连续失败时先停止尝试，避免账户锁定。'],
      [/主机指纹|主机公钥|SSH 主机记录|known_hosts|host key verification|identification has changed/i, '主机身份未能核实', '连接的设备可能已更换、重装或更新过 SSH 主机密钥。也可能连到了其他设备。',
        '暂停登录，核对 RustDesk ID、自建服务器和隧道目标。', '通过可信的目标机控制台比对 SSH 主机指纹。', '查明变化原因后再由管理员处理旧记录。不要直接删除记录或关闭主机校验。'],
      [/原 SSH 登录连接已失效/, 'SSH 登录连接已失效', '检查命令已经结束，后续命令需要复用同一次 SSH 登录。插件不会自动重试密码。',
        '重新连接并核对权限清单。若反复出现，请检查主控端的 SSH 连接状态和临时目录权限。'],
      [/Windows 登录脚本已达到运行时限/, 'Windows 登录脚本超时', '本次配置脚本运行达到三分钟，已自行退出。已完成的修改会保留。',
        '展开日志核对最后执行的阶段，在 Windows 上检查公钥文件后重新连接。'],
      [/公钥文件仍被占用/, '公钥文件暂时被占用', '插件已自动重试打开文件。为保护现有授权，没有强制解除其他进程的占用。',
        '关闭其他仍在配置登录密钥的窗口，再重新连接。', '若持续出现，可在 Windows 资源监视器的「CPU → 关联的句柄」中搜索 authorized_keys，核对占用进程。'],
      [/检查后 authorized_keys 文件/, '公钥文件发生变化', '首次检查后，文件被删除、替换或内容已改变。插件已停止本次修改。', '核对目标账户和文件，重新连接并检查新的权限清单。'],
      [/未能确认 authorized_keys 权限修复结果/, 'SSH 公钥权限修复未确认', 'Windows 可能已修改权限。插件没有收到完整的成功回执，或 SSH 在确认期间异常退出。',
        '展开日志，查看最后执行的阶段、失败原因和退出码。', '请先核对文件权限或重新连接一次。若密钥可以登录，无需重复修复。'],
      [/authorized_keys 的所有者|authorized_keys 权限/, '公钥文件权限需要核对', '插件只会按你确认的清单收紧当前普通账户的公钥文件权限。',
        '重新连接并核对文件路径、所有者和冲突账户。', '若文件属于其他用户、存在链接或当前账户无权修改，请在 Windows 上检查该文件和 OpenSSH 日志。'],
      [/SSH 身份验证|密钥登录验证|公钥写入|authorized_keys|permission denied \(publickey/i, 'SSH 登录认证失败', '主机指纹用于确认设备身份。Windows 账户还需要接受当前登录密钥。',
        '检查 Windows 用户名是否对应已授权的普通账户。', '断开后重新连接。若出现 Windows 登录框，输入账户密码后会自动检查公钥文件，发现冲突时可确认修复。',
        '检查该用户 .ssh 目录与 authorized_keys 的权限，以及 Windows OpenSSH 日志。'],
      [/ssh-keygen|ssh-keyscan|OpenSSH 组件|生成 SSH 密钥|专用密钥路径|登录公钥|临时目录|私钥路径|Load key/i, '主控端无法使用密钥', '主控端可能缺少 OpenSSH 工具，或运行 dsh 的账户无法访问密钥目录。',
        '在 dsh 所在的机器或容器里检查 ssh、ssh-keygen 和 ssh-keyscan。', '核对运行账户、文件路径和权限。不要把私钥发到对话里。'],
      [/RustDesk 设备密码|wrong password/i, 'RustDesk 设备密码不匹配', '设备密码用于建立隧道，和 Windows 登录密码分开验证。',
        '核对 RustDesk ID 和被控端当前的设备密码。', '临时密码可能已经更新，请在被控端确认后再输入。'],
      [/端口.*占用|端口.*分配|端口.*使用|address already in use/i, '本地端口正在使用', '其他工作区、手动隧道或本机程序可能已经使用该端口。',
        '检查该主机是否已经在其他工作区中连接。', '已有手动映射时选择「连接已有隧道」。否则在高级设置中选择空闲端口。'],
      [/自建|服务器公钥|ID 服务器|网络设置|服务器要求账户/, 'RustDesk 服务器设置需要核对', '主控端与被控端可能使用了不同的服务器，或服务要求账户登录。',
        '确认两端使用相同的公共或自建服务器。', '自建服务请核对 hbbs 地址和服务器公钥。跟随客户端时确认本机能读取网络设置。'],
      [/Windows 登录组件加载失败/, 'Windows 登录组件加载失败', '首次用密码配置 SSH 密钥需要插件内置的登录组件。已有私钥可以继续使用。',
        '请确认插件目录包含 vendor/ssh2.cjs。', '若文件缺失或损坏，请重新安装完整的插件包并重启 DSH Web。'],
      [/rdcli|自动隧道支持|不支持自动配置登录密钥/i, '主控端组件不可用', '请检查主控端架构和插件依赖，下载或执行权限可能受限。',
        '确认 dsh Host 的系统、架构和执行权限。', '若下载或校验失败，请按部署指南核对固定版本和文件摘要。'],
      [/桌面配对|桌面助手|交互桌面|配对码|输入桌面/, '检查交互桌面', '桌面助手需要在这台主机已解锁的普通账户下运行。可使用 SSH 登录账户或其他账户。',
        '在桌面账户中运行测试助手，解锁并保持该桌面处于活动状态。', '在助手窗口按 P 并回车，再把新配对码粘贴到本面板。',
        '确认 SSH 服务允许该 SSH 账户转发到 127.0.0.1:49579。无需向局域网开放此端口。'],
      [/远程操作权限|审批策略|授权本次连接|连接已变化/, '检查工作区授权', '同一工作区的对话共享本次连接的授权。实际操作仍受各自的 dsh 权限限制，never 会阻止逐次审批。',
        '刷新状态并核对当前对话的 dsh 权限模式。', '需要逐次审批时，请切换到「工作区内修改」等支持审批的模式。'],
      [/确认已|配置已变化|正在连接|没有绑定|dsh 工作区/, '检查工作区连接', '同一 dsh 工作区中的对话共用连接。首次登录或指纹确认只能在发起连接的对话中完成。',
        '核对当前工作区，刷新状态并检查是否已连接。', '如需切换主机，请在原工作区断开，再重新连接。'],
      [/^Windows 直接下载中断/, 'Windows 下载中断', 'Windows 从 nodejs.org 获取文件时超时或连接中断，自动重试后仍未下载完成。',
        '展开日志查看最后的下载字节数和重试次数。保持目录不变，重新连接即可继续下载。',
        '若反复中断，请检查测试机的网络和代理，或在「编辑 → 高级设置 → 运行时来源」切换到「SSH 上传」。'],
      [/^Windows 直接下载.*(?:校验失败|续传范围)/, '下载内容与预期不符', '下载的数据范围或文件摘要与预期不符，插件已停止安装。',
        '检查测试机的网络代理，确认可以访问 nodejs.org。', '可在高级设置指定新的空目录重试，或改用「SSH 上传」。'],
      [/^Windows 直接下载仍在使用/, '上次下载尚未结束', 'Windows 仍在写入同一目录中的下载文件。',
        '请勿删除正在写入的文件。等待上次下载结束后，在同一目录重新连接。',
        '也可在「编辑 → 高级设置 → 运行时来源」改用「SSH 上传」，使用独立的暂存文件。'],
      [/^Windows 直接下载/, 'Windows 直接下载失败', '目标机需要能通过 HTTPS 访问 nodejs.org，下载的文件必须与插件指定的版本及校验值一致。',
        '检查 Windows 的网络、系统时间和安装目录写入权限。', '若目标机无法联网，请在高级设置中改用「SSH 上传」。'],
      [/续传文件仍被占用/, '上次上传尚未释放文件', '原续传文件和备用文件都被占用，插件已停止写入并保留两个文件。',
        '请稍后重新连接，避免同时向同一目录上传。', '也可在高级设置中选择「Windows 直接下载」，它使用独立的临时文件。'],
      [/上传 node\.exe 时.*(?:SSH 已登录|传输中断|没有收到写入确认)|运行时上传中断/, '运行时传输中断', '已通过 SSH 登录，尚未确认 node.exe 完整写入。连接可能在传输或返回结果时中断。',
        '展开日志查看中断阶段和 Windows 最后报告的写入字节数。密钥交换警告本身无法说明中断原因。',
        '保留原目录，重新连接。插件会核验已接收的部分，校验通过后续传。',
        '若反复中断且测试机可以联网，进入「编辑 → 高级设置 → 运行时来源」改用「Windows 直接下载」。'],
      [/Windows 命令返回了 255|远端退出码 255/, 'Windows 命令返回了 255', 'SSH 已收到远端退出状态。日志中的阶段能区分运行器检查、文件写入和启动。',
        '先核对该阶段的 Windows 错误输出和 OpenSSH 事件。', '确认测试账户可以使用 PowerShell 并访问运行器目录。'],
      [/SSH 已登录/, 'SSH 登录后未收到完整结果', '已完成账户认证。SSH 会话可能在 Windows 执行命令或回传结果时中断。',
        '展开日志查看具体阶段、耗时和远端退出状态。密钥交换警告本身无法说明中断原因。',
        '检查同一时间的 Windows OpenSSH 事件。若正在执行测试，请先用 vm_status 核对任务，避免重复执行。'],
      [/Windows Node\.js/, '无法准备 Windows 运行时', '主控端需要取得与目标 Windows 架构匹配的 Node.js，并验证文件摘要。',
        '检查 DSH 主控端到 nodejs.org 的网络和插件缓存目录。', '也可按部署文档将经过校验的 node.exe 预置到 DSH 主控端。'],
      [/Windows 找不到运行器路径|Windows 运行器缺少脚本|运行器目录|自动部署|运行器文件|运行器检测/, '检查 Windows 运行器', '连接时会通过 SSH 检测文件并补齐缺失项。已有文件冲突、目录权限或传输中断都可能阻止部署。',
        '在「编辑 → 高级设置」中检查 Windows 运行器目录。留空自动选择，也可指定有写入权限的本地专用目录。',
        '确认 Windows 为 x64 或 ARM64，测试账户可使用 PowerShell。若存在文件冲突，请改用新的空目录。',
        '重新连接会检查 node.exe、runner.mjs 和 wire.mjs。旧目录不会被删除。'],
      [/DshVM|runner\.mjs|Windows 运行器|Windows 验证|远端结果未知|MODULE_NOT_FOUND/i, '未能确认 Windows 执行结果', '运行器可能未正确部署，或会话在执行中断开。',
        '核对连接详情所示目录下的 node.exe、runner.mjs 和 wire.mjs 及读取执行权限。', '若已提交任务，先用 vm_status 查询任务结果，避免重复执行。'],
      [/SSH 连接失败/, 'SSH 连接未完成', '还无法确认 SSH 登录结果。仅凭端口监听记录和密钥交换警告无法确定退出原因。',
        '查看下方 SSH 日志，核对本地端口映射和连接中断原因。', '在 Windows 上运行 Get-Service sshd 并检查 OpenSSH 事件日志。自动连接失败时，插件会释放端口。'],
      [/隧道|远端未在线|连接被拒绝|监听超时|connection refused|timed out|connection reset/i, '未能建立或保持隧道', '设备离线、TCP 隧道权限不足或 Windows SSH 服务未启动，都可能导致此错误。',
        '检查两端 RustDesk 在线状态、设备 ID 和 TCP 隧道授权。', '在 Windows PowerShell 中运行 Get-Service sshd，确认状态为 Running。',
        '核对映射目标是被控机的 127.0.0.1:22。手动隧道需要保持开启。'],
      [/HTTP|Failed to fetch|NetworkError/i, '网页与 dsh 服务通信失败', '网络中断、登录过期或前后端插件版本不同都可能导致请求失败。',
        '确认当前 dsh Web 服务可访问且账户仍已登录。', '若刚升级，重启对应 Web 服务并强制刷新页面。']
    ]

    function ErrorNotice({ message, diagnostic }) {
      const ref = useRef(null)
      const log = typeof diagnostic === 'string' ? diagnostic.trim() : ''
      const [, title, why, ...checks] = problems.find(([test]) => test.test(message)) ?? [
        null, '连接操作未完成', '当前信息不足以确定唯一原因。',
        '先核对原始错误、所选主机和高级设置。', '刷新状态，确认是否已经连接或提交任务。',
        '需要反馈时，提供插件版本和脱敏后的报错。不要发送密码、私钥或带登录凭据的地址。']
      return h('div', { role: 'status' },
        button([h('span', { key: 'error' }, message), h('span', { key: 'help' }, '查看原因 ›')],
          () => ref.current.showModal(), { className: 'message problem', 'aria-haspopup': 'dialog' }),
        h('dialog', { ref, className: 'panel trust diagnosis', 'aria-label': '错误原因与排查',
          onClose: e => e.stopPropagation(), onCancel: e => e.stopPropagation() },
          box('line', box('badge', monitor(21)), h('strong', null, title)),
          box('sub', box('message warn', message), box('field', '可能原因', h('span', null, why)),
            box('field', '排查步骤', h('ol', null, ...checks.map(step => h('li', { key: step }, step)))),
            h('details', { className: 'log' }, h('summary', null, log ? '查看具体错误日志（已脱敏）' : '没有可用的原始错误日志'),
              log ? h('pre', null, log) : hint('本次连接没有返回原始日志，可能在隧道进程启动前就已经失败。'))),
          box('bar', button('知道了', () => ref.current.close(), { className: 'primary' }))))
    }

    function LoginDialog({ challenge, decide }) {
      const ref = useRef(null)
      const user = useRef(null)
      const password = useRef(null)
      const secure = window.isSecureContext
      useEffect(() => {
        const dialog = ref.current
        const input = password.current
        dialog.showModal()
        user.current?.select()
        const timer = setTimeout(() => decide(false, true), challenge.expiresIn)
        return () => { if (input) input.value = ''; clearTimeout(timer); dialog.close() }
      }, [challenge])
      function submit(e) {
        e.preventDefault()
        if (!secure || !password.current?.value || !user.current?.value.trim()) return
        const credentials = { user: user.current.value.trim(), windowsPassword: password.current.value }
        password.current.value = ''
        decide(true, false, credentials)
      }
      return h('dialog', { ref, className: 'panel trust', 'aria-label': '配置 Windows 登录密钥',
        onCancel: e => { e.preventDefault(); decide(false) } },
        box('line', box('badge', monitor(21)), h('strong', null, '配置 Windows 登录密钥')),
        h('dl', { className: 'facts' },
          h('dt', null, '主机别名'), h('dd', null, challenge.name),
          h('dt', null, 'RustDesk ID'), h('dd', null, challenge.rustdeskId)),
        h('form', { className: 'sub', onSubmit: submit, autoComplete: 'off' },
          secure ? h('label', { className: 'field' }, 'SSH 登录账户（Windows 用户名）', h('input', { ref: user, required: true,
            defaultValue: challenge.user, maxLength: 63, spellCheck: false, autoComplete: 'off', placeholder: '普通本地账户' }))
            : h(ErrorNotice, { message: '输入 Windows 密码需要通过 HTTPS 或 localhost 打开 dsh。' }),
          secure && h('label', { className: 'field' }, 'Windows 账户密码',
            h('input', { ref: password, type: 'password', required: true, maxLength: 512, autoComplete: 'off',
              placeholder: 'Windows 登录密码，非 PIN 或 RustDesk 密码' })),
          hint('主机指纹已核验。用密码登录后会检查普通账户的公钥文件，按需补充专用公钥。遇到权限冲突会先请你确认。不保存密码。'),
          box('bar', button('取消', () => decide(false)),
            secure && button('配置密钥并连接', undefined, { type: 'submit', className: 'primary' }))))
    }

    function KeyAccessDialog({ challenge, decide }) {
      const ref = useRef(null)
      const cancel = useRef(null)
      useEffect(() => {
        const dialog = ref.current
        dialog.showModal()
        cancel.current?.focus()
        const timer = setTimeout(() => decide(false, true), challenge.expiresIn)
        return () => { clearTimeout(timer); dialog.close() }
      }, [challenge])
      return h('dialog',{ref,className:'panel trust','aria-label':'修复 SSH 公钥文件权限',
        onCancel:e=>{ e.preventDefault(); decide(false) }},
        box('line',box('badge',monitor(21)),h('strong',null,'SSH 公钥文件权限冲突')),
        h('dl',{className:'facts'},
          h('dt',null,'主机'),h('dd',null,challenge.name,' · ',challenge.rustdeskId),
          h('dt',null,'SSH 账户'),h('dd',null,challenge.user),
          h('dt',null,'公钥文件'),h('dd',null,h('code',null,challenge.file))),
        box('sub',
          box('admin-warning',h('strong',null,'将移除下列账户或组的授权'),
            ...challenge.users.map(user=>h('div',{key:user},h('code',null,user)))),
          h('span',null,'这些权限可能导致 Windows 拒绝密钥登录。保留当前账户、SYSTEM、管理员组的授权和所有拒绝规则。'),
          challenge.inherited && hint('部分权限来自父目录。将仅对此文件关闭继承并保留其余规则，父目录权限不变。'),
          hint('检查命令已结束，插件已释放文件。请在两分钟内确认。插件会复用本次 SSH 连接，重新核对文件和权限后再修复。')),
        box('bar',button('取消',()=>decide(false),{ref:cancel}),
          button('修复权限并重新连接',()=>decide(true,false,{},'repairKeys'),{className:'primary'})))
    }

    function AdminDialog({ challenge, decide }) {
      const ref = useRef(null)
      const password = useRef(null)
      const [remaining, setRemaining] = useState(5)
      const secure = window.isSecureContext
      useEffect(() => {
        const dialog = ref.current
        dialog.showModal()
        const start = Date.now()
        const tick = setInterval(() => setRemaining(Math.max(0, 5 - Math.ceil((Date.now() - start) / 1000))), 100)
        const timer = setTimeout(() => setRemaining(0), 5100)
        return () => { clearInterval(tick); clearTimeout(timer); if (password.current) password.current.value = ''; dialog.close() }
      }, [challenge])
      function submit(e) {
        e.preventDefault()
        if (!secure || remaining > 0 || !password.current?.value) return
        const value = password.current.value
        password.current.value = ''
        decide(true, false, { user: challenge.user, windowsPassword: value }, 'adminLogin')
      }
      return h('dialog', { ref, className: 'panel trust', 'aria-label': '管理员账户警告',
        onCancel: e => { e.preventDefault(); decide(false) } },
        box('admin-warning', h('strong', null, '该账户属于管理员组'),
          '管理员账户的 SSH 公钥会写入 Windows 的共享授权文件，可能允许同一台机器上的管理员账户使用该密钥。'),
        h('p', null, '仅在确实需要管理员权限运行测试程序时继续。普通软件测试建议使用普通测试账户。'),
        h('form', { className: 'sub', onSubmit: submit, autoComplete: 'off' },
          secure && h('label', { className: 'field' }, 'Windows 账户密码',
            h('input', { ref: password, type: 'password', required: true, maxLength: 512, autoComplete: 'off',
              placeholder: 'Windows 登录密码，非 PIN 或 RustDesk 密码' })),
          !secure && h(ErrorNotice, { message: '输入 Windows 密码需要通过 HTTPS 或 localhost 打开 dsh。' }),
          h('small', null, '公钥会写入 ', h('code', null, '%ProgramData%\\ssh\\administrators_authorized_keys'),
            '。插件不会替换现有条目。'),
          box('bar', button('取消', () => decide(false)),
            secure && button(remaining ? '请等待 ' + remaining + ' 秒…' : '确认并配置管理员密钥', undefined,
              { type: 'submit', className: 'primary', disabled: remaining > 0 }))))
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

    function HostForm({ hostOS, defaults, draft, setDraft, existing, cancel, save, busy, inputRef, canConnect, connected }) {
      const update = patch => setDraft(previous => ({ ...previous, ...patch }))
      function field(label, key, placeholder, props = {}) {
        return h('label', { className: 'field' }, label, h('input', {
          value: draft[key] ?? '', placeholder, required: true, autoComplete: 'off', spellCheck: false,
          onChange: e => update({ [key]: e.target.value }), ...props
        }))
      }
      const account = field('SSH 登录账户', 'user', 'dshtest', { maxLength:63, autoFocus:!!draft.originalUser })
      const guidance = hint('SSH 负责连接主机和准备助手。桌面助手可使用同一普通账户或其他普通账户。')
      const warning = connected && hint('保存会断开本工作区的连接，结束桌面配对并清除本次授权。远端文件保留。')
      if (draft.originalUser) {
        const {originalUser, ...host} = draft
        const user = host.user.trim()
        const unchanged = !user || user.toLowerCase() === originalUser.toLowerCase()
        return h('form',{className:'sub',onSubmit:e=>{
          e.preventDefault()
          if (!busy && !unchanged) save({...host,user},false)
        }},
          h('strong',null,'更换 SSH 登录账户 · ' + draft.name),
          account, guidance,
          hint('只换桌面请在「桌面助手」中选择「更换桌面」。更换 SSH 账户后请重新连接，按提示配置登录密钥。'),
          hint('自动配置的密钥按账户分别使用。自定义私钥路径会保留，可在「编辑 → 高级设置」修改。'),
          warning,
          box('bar',button('取消',cancel,{disabled:!!busy}),
            button(connected ? '保存并断开' : '保存账户',undefined,
              {className:'push primary',type:'submit',disabled:!!busy || unchanged})))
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
      account, guidance,
      box('field', 'RustDesk 服务器', box('segment', ...Object.entries(modes).map(([key, label]) =>
        button(label, () => update({ serverMode: key }), { key, 'aria-pressed': mode === key })))),
      mode === 'custom' ? box('sub',
        field('ID 服务器（hbbs）', 'server', 'rd.example.com:21116'),
        field('服务器公钥（Key）', 'publicKey', 'id_ed25519.pub 文件内容'),
        hint('仅用于这台主机。不要填写私钥、密码或 API 令牌。'))
        : hint(mode === 'public' ? '本次通过 RustDesk 公共服务器查找设备。' : '使用运行 DSH 的主控端上 RustDesk 当前的网络配置。'),
      h('details', { open: existing || undefined }, h('summary', null, '高级设置 · SSH、运行器与文件交换'),
        box('sub', field('本地 TCP 端口', 'port', '22011', { type: 'number', min: 1024, max: 65535 }),
      field('Windows 运行器目录', 'runnerDir', '自动选择，或填写 D:\\Tools\\DshVM', { required: false, maxLength: 180 }),
      hint('留空时复用已有安装，首次部署到 %USERPROFILE%\\DshVM\\runtime。更换目录会保留原文件和测试工作区。'),
      box('field', '运行时来源', box('segment',
        button('SSH 上传', () => update({ runtimeSource: 'ssh' }), { 'aria-pressed': draft.runtimeSource !== 'windows' }),
        button('Windows 直接下载', () => update({ runtimeSource: 'windows' }), { 'aria-pressed': draft.runtimeSource === 'windows' }))),
      hint(draft.runtimeSource === 'windows'
        ? '缺少 node.exe 时，由 Windows 从 nodejs.org 下载并校验。两个脚本仍通过 SSH 传输。'
        : '主控端准备 node.exe，通过 SSH 分块上传并支持续传。测试机无需联网下载。'),
      h('label',{className:'line'},h('input',{type:'checkbox',checked:draft.desktopSetup!==false,
        onChange:e=>update({desktopSetup:e.target.checked}),style:{minHeight:0,width:'auto'}}),'连接时自动准备桌面助手'),
      hint('优先用 SFTP，传输失败时 Windows 将从 GitHub 直接下载并校验。桌面账户需已有读取权限。只使用 SSH 通道可以关闭。'),
      field('主控端 SSH 私钥路径', 'identityFile', defaults?.identityFile),
      field('主控端文件交换目录', 'exchangeDir', defaults?.exchangeDir),
      hint('请在运行 DSH 的主控端' + (hostOS ? '（' + hostOS + '）' : '') + '预先建立交换目录。首次连接可使用 Windows 账户密码自动配置登录密钥。已有密钥可在上方填写路径。'))),
      warning || hint(canConnect ? '连接后进入 Windows 的 default 目录，当前 dsh 工作区内的对话共用连接。' : '请在尚未连接主机的 dsh 工作区中打开对话。'),
      box('bar', button('取消', cancel, { className: 'plain', disabled: busy }),
        button('保存主机', undefined, { type: 'submit', value: 'save', className: canConnect ? 'push' : 'primary push', disabled: busy }),
        canConnect && button(busy === 'auto' ? '正在连接…' : '连接', undefined, { type: 'submit', value: 'auto', className: 'primary', disabled: !!busy })))
    }

    function DesktopKit({active,sessionId,workspaceId,busy,run}) {
      const [result,setResult] = useState(null)
      const [pending,setPending] = useState('')
      const desktop = active.desktop
      const version = active.kitVersion
      const beta = version?.includes('-beta.')
      const current = desktop?.connected ? desktop.helperVersion : undefined
      const previous = !desktop?.connected && (desktop?.helperVersion || active.helperSetup?.lastPaired)
      const installed = !!current && current === version
      const newer = !!current && active.kitRelation === 'newer'
      const setup = active.helperSetup
      const sshInstall = !desktop?.connected && setup?.sshInstall
      const failed = setup?.state === 'error'
      const ready = setup?.state === 'ready'
      // Old prereleases also read main. Do not infer the desktop account from
      // an SSH installation, or let a stale pairing override a live report.
      const oldFeed=v=>/^0\.(?:[01]\.\d+|2\.[0-3])(?:-beta\.\d+)?$/.test(v)
      const observed=current || [previous,sshInstall?.version].find(oldFeed) || previous || sshInstall?.version
      const devTarget=beta && !oldFeed(version) && version!=='0.2.4-beta.1'
      const legacy=devTarget && !newer && oldFeed(observed)
      const firstBeta=devTarget && observed==='0.2.4-beta.1'
      const [copied,setCopied] = useState('')
      const {scope,revision,canWorkspace,effect} = active.access
      const canSend = (!desktop || desktop.connected) && ['workspace','authorized'].includes(effect)
      const disabled = !!busy || !!pending || !canWorkspace
      if (busy === 'checkKit') return h(ConnectionProgress, {sessionId, action:busy, name:'重新检查助手'})
      const title = failed ? '未能自动准备助手' : legacy ? '旧助手升级指引' : installed ? '桌面助手已是配套版本' :
        newer ? '桌面助手版本较新' : desktop?.connected ? (current ? '桌面助手可更新' : '助手未报告版本') :
        ready ? '桌面助手安装文件已备好' : '安装或更新桌面助手'
      async function copy(value,ok) {
        try { await navigator.clipboard.writeText(value); return ok }
        catch { return '请手动复制下方内容。' }
      }
      async function prepare(kind) {
        if (disabled) return
        if (!window.isSecureContext) {
          setResult({error:true,message:'请通过 HTTPS 或 localhost 访问 dsh 后再获取安装包。'})
          return
        }
        setPending(kind)
        setResult(null)
        try {
          const send = kind === 'send'
          const info = await api(send ? 'sendKit' : 'kitLink',sessionId,{expectedWorkspaceId:workspaceId,revision,scope})
          if (send) {
            setResult({value:info.path,digest:info.sha256,
              message:info.reused ? '已核对并复用 Windows 上的安装包。' : '已发送到当前 Windows 工作区。'})
            return
          }
          const url = new URL('api/rustdesk-use',document.baseURI)
          if (url.origin !== window.location.origin) throw new Error('助手下载链接与当前 dsh 站点不一致。')
          url.searchParams.set('desktopKit',info.ticket)
          if (kind === 'link') {
            const message = await copy(url.href,'已复制下载链接。')
            setResult({message:message+' 5 分钟内有效一次，请用能访问同一 dsh Web 的 Windows 浏览器打开。',
              value:url.href,digest:info.sha256})
          } else {
            const response = await fetch(url,{credentials:'same-origin',cache:'no-store',redirect:'error'})
            if (!response.ok || !response.headers.get('content-type')?.startsWith('application/zip'))
              throw new Error('下载链接已失效，请重新下载。')
            const data = await response.arrayBuffer()
            const hash = await window.crypto.subtle.digest('SHA-256',data)
            const hex = Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')
            if (hex !== info.sha256) throw new Error('助手包校验失败，请重新下载。')
            const a = document.createElement('a')
            a.href = URL.createObjectURL(new Blob([data],{type:'application/zip'}))
            a.download = info.filename
            a.click()
            setTimeout(()=>URL.revokeObjectURL(a.href),30000)
            setResult({message:'已通过校验，正在下载 ' + info.filename,digest:info.sha256})
          }
        } catch (err) { setResult({error:true,message:err.message}) }
        finally { setPending('') }
      }
      const fallback = h('details',{className:'sub',open:legacy && failed ? true : undefined},
        h('summary',null,'手动获取 ZIP'),
        box('sub',
          hint('备用方式需要在桌面账户下解压后打开 Install-Desktop.cmd。'),
          box('line',
            button('下载到本机',()=>prepare('download'),{disabled}),
            !['localhost','127.0.0.1','[::1]'].includes(window.location.hostname) &&
              window.location.protocol === 'https:' && button('复制下载链接',()=>prepare('link'),{disabled}),
            button('发送到 Windows',()=>prepare('send'),{disabled:disabled||!canSend})),
          hint(canSend ? '发送到 ' + active.user + ' 的工作区，仅传 ZIP。桌面账户无权读取时请直接下载。'
            : '发送到工作区需要有效连接和写入权限。'),
          pending && hint(pending==='send' ? '正在发送并校验…' : '正在准备安装包…'),
          result && box('sub',
            h('small',{role:'status',className:result.error?'warn':'ok'},result.message),
            result.value && h('code',null,result.value),
            result.value && button('复制',async()=>setResult({...result,message:await copy(result.value,'已复制。')}),{disabled}),
            result.digest && h('details',null,h('summary',null,'核对 ZIP 的 SHA-256'),h('code',null,result.digest)))))
      return h('details',{className:'setup kit',open:failed || legacy || (!installed && (setup || current)) ? true : undefined},
        h('summary',null,title + ' · 目标 ' + version + (beta ? ' · 测试版 dev' : ' · 稳定版 main')),
        box('sub',
          current && hint('当前运行 ' + current + (installed ? '，与插件配套。' :
            newer ? '，高于插件配套版本。请更新插件，保留现有助手。' : '，低于插件配套版本。')),
          desktop?.connected && !current && hint('已配对，但助手没有报告版本。请核对 Windows 助手窗口标题下方的版本。'),
          previous && hint('上次配对 ' + previous + (active.kitRelation === 'older' ? '，低于目标版本。' :
            active.kitRelation === 'newer' ? '，高于目标版本，请勿降级。' : '。') + '本次配对后核实运行版本。'),
          sshInstall && hint('SSH 账户 ' + active.sshUser + ' 已安装 ' + sshInstall.version + '。其他桌面账户需配对后核实。'),
          !legacy && sshInstall && sshInstall.source !== 'same' && hint((sshInstall.source === 'manual' ?
            '该账户尚未设置更新目录。' : '该账户的更新目录与本次运行器目录不同。') + '请使用本次安装入口确认新的更新目录。'),
          failed && h('small',{className:'warn',role:'status'},setup.message),
          legacy ? box('upgrade',
            h('strong',null,current ? '首次切换到 dev 需要打开一次安装入口' : '如果桌面仍在使用 '+observed+'，请先升级'),
            hint('该版 U 只检查稳定版 main，没有 C 切换通道。请在实际登录桌面的账户下操作。'),
            h('ol',null,
              h('li',null,ready ? '复制下方安装入口。在旧助手按 Q 并回车退出。' :
                (failed?'重试准备助手或从下方获取 ZIP。':'从下方获取 ZIP。')+'备好安装文件后按 Q 退出旧助手。'),
              h('li',null,ready ? '按 Win + R，粘贴入口并运行。无法访问时请改用手动 ZIP。' :
                '将 ZIP 解压到空目录，运行 Install-Desktop.cmd。'),
              h('li',null,'确认安装 '+version+'（dev）。新助手启动后按 P 重新配对，以后按 U 更新。'))) :
          firstBeta ? hint('0.2.4-beta.1 已使用 dev。请按 D 断开，按 U 更新后再使用 C 切换通道。') :
          devTarget && !observed ? hint('先看 Windows 助手版本。0.2.3 及以前的版本无法用 U 更新到 dev，请按 Q 退出，使用本次安装入口或手动 ZIP。') :
          hint('助手更新通道在 Windows 端切换。按 D 断开，按 U 检查同通道更新，按 C 切换并确认。切换助手不会更改 DSH 插件来源。'),
          failed && !desktop?.connected && hint('已有助手仍可按 P 配对。'),
          setup?.diagnostic && h('details',{className:'log'},
            h('summary',null,failed ? '查看助手错误日志（已脱敏）' : '查看助手准备日志（已脱敏）'),
            h('pre',null,setup.diagnostic)),
          ready && !installed && !newer && box('sub',
            !legacy && hint('首次使用或旧版没有切换通道入口时，先在旧助手按 Q 退出。在桌面账户按 Win + R 打开本次入口，确认目标版本为 ' + version + '。'),
            h('code',{'aria-label':'助手安装入口'},'"'+setup.path+'"'),
            box('line',button('复制安装入口',async()=>setCopied(await copy('"'+setup.path+'"','已复制。')),{disabled:!!busy,className:legacy?'primary':undefined}),
              copied && hint(copied)),
            !legacy && observed && hint((setup.reused ? '已复用校验过的文件。' : '安装文件已准备并校验。')+'桌面解锁且空闲时助手会提示同通道新版。按 D 断开后可按 U 重试。'),
            !legacy && hint('若桌面账户看不到入口，请核对运行器目录的读取权限。')),
          setup && (failed || (!installed && !newer)) && button(failed?'重试准备助手':'重新检查助手',
            ()=>run('checkKit',{revision,scope}),{disabled}),
          fallback))
    }

    const executionModes = {lite:'SSH 通道',full:'交互桌面通道',dual:'双通道'}
    function tokenLabel(channel) {
      const label = {system:'系统完整性',high:'高完整性',medium:'中等完整性',low:'低完整性'}[channel.integrity]
      if (!label) return '完整性未知'
      return label + (channel.elevated ? ' · 管理员权限' : ' · 普通权限')
    }

    function ChannelInfo({channels}) {
      return box('setup routes', ...Object.entries(channels).map(([id,item]) =>
        h('div',{className:'line',key:id},
          h('span',{className:'dot ' + (item.connected ? 'ok' : 'warn')}),
          h('strong',null,id === 'ssh' ? 'SSH' : '交互桌面'),
          h('span',null,item.user),
          h('small',null,item.sessionId != null && 'Session ' + item.sessionId),
          h('small',{className:'push'},!item.connected ? '已断开' : item.enabled ? '已连接' : '仅传输'),
          h('small',{className:item.highPrivilege ? 'warn' : '',style:{width:'100%'}},tokenLabel(item),
            item.highPrivilege && item.enabled ? (item.access==='authorized' ? ' · 已独立授权' :
              item.access==='prompt' ? ' · 逐次确认' : ' · 未授权') : ''))))
    }

    function RuntimeMode({ active, host, busy, run, sessionId, workspaceId }) {
      const [selecting, setSelecting] = useState(false)
      const code = useRef(null)
      const { revision, scope, canWorkspace } = active.access
      const desktop = active.desktop
      const full = !!desktop
      const paired = full && desktop?.connected
      const replacing = selecting === 'replace'
      const selectedMode = replacing ? active.mode : selecting || active.mode
      const pairing = selectedMode !== 'lite' && !paired
      const reuse = paired && selectedMode !== 'lite' && selectedMode !== active.mode
      const disabled = !!busy || !canWorkspace
      function submit(event) {
        event.preventDefault()
        const value = code.current.value.trim()
        code.current.value = ''
        if (!window.isSecureContext || disabled || !value) return
        run('execution', { mode:selectedMode, scope, revision, code:value })
      }
      return box('access',
        box('line', h('strong', null, '运行模式'),
          h('small', { className:'push' }, busy === 'execution' ? '正在切换…' :
            paired ? (active.mode === 'dual' ? '当前 · 双通道' : '当前 · 桌面 · ' + desktop.user) :
            full ? '等待重新配对' : '当前 · SSH · ' + host.user)),
        box('segment execution', ...Object.entries(executionModes).map(([mode,label]) =>
          button(label, () => setSelecting(mode === active.mode ? false : mode),
            {key:mode,'aria-pressed':selectedMode === mode,
              disabled:!!busy || (mode !== 'lite' && mode !== active.mode && disabled)}))),
        active.channels && h(ChannelInfo,{channels:active.channels}),
        selectedMode === 'dual' && hint('命令和文件操作默认走桌面。需要 SSH 时用 vm_ssh_exec 或指定文件通道。桌面断开后不会自动改走 SSH。'),
        reuse && box('setup',
          h('strong',null,'切换到' + executionModes[selectedMode] + '？'),
          hint('复用当前桌面配对。本工作区的完整授权、高权限授权和 Computer Use 授权会清除。'),
          box('line',button('取消',()=>setSelecting(false),{disabled:!!busy}),
            button('确认切换',()=>run('execution',{mode:selectedMode,reuse:true,scope,revision}),{className:'primary',disabled}))),
        (selecting === 'lite' || replacing) && box('setup',
          h('strong', null, replacing ? '更换本工作区的桌面？' : '解除配对并切换到 SSH 通道？'),
          hint(replacing
            ? '将断开当前桌面，保留 SSH 连接。重新配对或明确切回 SSH 通道前，工作区内的远程操作会暂停。'
            : '本工作区内所有对话将改用 SSH 账户 ' + host.user + '。' +
              (desktop.sharedWorkspace ? '两种模式共用文件目录。' : '文件将留在各自的目录中。')),
          hint('本次完整授权、高权限授权和 Computer Use 授权将清除。'),
          box('line', button('取消', () => setSelecting(false),{disabled:!!busy}),
            button(replacing ? '断开并更换' : '确认切换',
              () => run('execution', {mode:replacing ? 'replace' : 'lite',scope,revision}),
              {className:'primary',disabled:!!busy || (replacing && disabled)}))),
        selectedMode !== 'lite' && !reuse && box('access',
          box('line',h('strong',null,'桌面助手'),
            h('small',{className:'push'},paired ? '已配对' : full ? '已断开 · 桌面暂停' : '待配对')),
          desktop && h('dl',{className:'facts'},
            h('dt',null,paired ? '当前桌面账户' : '上次桌面账户'),h('dd',null,desktop.user),
            h('dt',null,'会话编号'),h('dd',null,'Session ' + desktop.sessionId),
            paired && h('dt',null,'工作目录'),paired && h('dd',null,desktop.sharedWorkspace
              ? '与 SSH 共用文件目录' : '与 SSH 分开存放，文件不会自动复制')),
          full && !replacing && box('line account',
            paired && button('更换桌面',()=>setSelecting('replace'),{disabled}),
            button('解除配对',()=>setSelecting('lite'),{disabled:!!busy})),
          !replacing && active.kitVersion && h(DesktopKit,{key:'kit-'+revision,active,sessionId,workspaceId,busy,run})),
        pairing && (window.isSecureContext ? h('form', { key:'pair-'+revision, className:'sub', onSubmit:submit },
          hint('登录并解锁 Windows 桌面，账户可与 SSH 账户 ' + host.user + ' 相同。以普通权限打开助手，按 P 并回车，输入两分钟内有效的配对码。'),
          h('label', { className:'field' }, '一次性配对码',
            h('input', { ref:code, type:'password', autoComplete:'off', maxLength:32, pattern:'[0-9a-fA-F]{32}',
              required:true, autoFocus:true, placeholder:'仅在此处粘贴，不要发到对话里' })),
          hint('配对后默认使用桌面账户。相同目录共用文件，不同目录不自动复制。保留权限设置，清除本次授权。'),
          box('line', !full && button('取消', () => setSelecting(false), {disabled:!!busy}),
            button('配对并切换', undefined, {type:'submit',className:'primary',disabled}))) :
          hint('请使用 HTTPS 或 localhost 打开 dsh 后再配对。')),
        !selecting && paired && hint([
          active.capabilities?.workspaceSandbox ? '写入沙箱可用' : '写入沙箱不可用',
          active.capabilities?.commandsWhenLocked ? '锁屏可运行普通命令' : '运行命令需要解锁'
        ].join(' · ')),
        !selecting && paired && !active.capabilities?.workspaceSandbox && desktop.sandboxIssue && hint(desktop.sandboxIssue),
        !selecting && paired && !desktop.workspaceExec && desktop.sandboxRetry &&
          hint('在 Windows 助手按 D 断开，按 R 重试写入沙箱。校验通过后按 P 重新配对。'),
        !selecting && paired && hint(active.capabilities?.computerUse
          ? 'Computer Use 可用。应用授权包含截图和后台窗口操作。系统键鼠需在当前对话单独授权。粘贴会覆盖 Windows 剪贴板。'
          : '使用 Computer Use 需更新 Windows 桌面助手并重新配对。'),
        !selecting && active.mode !== 'dual' && hint(paired ? '命令、文件和窗口测试共用桌面账户。桌面交互需要解锁。' :
          full ? '重新配对可继续使用交互桌面。SSH 登录账户保持不变。' :
          '通过 SSH 运行命令、处理文件和查询任务，无需登录桌面。窗口测试请选择交互桌面通道或双通道。'))
    }

    function GrantDialog({ host, active, workspace, cancel, confirm }) {
      const ref = useRef(null)
      useEffect(() => {
        const dialog = ref.current
        dialog.showModal()
        return () => dialog.close()
      }, [])
      return h('dialog', { ref, className: 'panel trust', 'aria-label': '授权本次连接',
        onCancel: e => { e.preventDefault(); cancel() } },
        box('admin-warning', h('strong', null, '为整个工作区授权本次连接？'),
          '此工作区现有和新建的对话（包括侧聊）共享授权。完全权限对话可在已启用的普通权限通道执行 PowerShell 命令、传输文件及读取任务结果。高权限 SSH 还需单独授权。'),
        h('dl', { className: 'facts' },
          h('dt', null, 'dsh 工作区'), h('dd', null, workspace.title),
          h('dt', null, '主机'), h('dd', null, host.name + ' · ' + active.hostname),
          h('dt', null, active.desktop ? '桌面账户' : 'SSH 登录账户'), h('dd', null, active.desktop?.user ?? host.user),
          active.mode==='dual' && h('dt',null,'SSH 登录账户'),active.mode==='dual' && h('dd',null,host.user),
          active.mode==='dual' && h('dt',null,'SSH 工作目录'),active.mode==='dual' && h('dd',null,active.sshRoot),
          h('dt', null, '远端目录'), h('dd', null, active.root),
          h('dt', null, '本地工作区'), h('dd', null, workspace.path),
          h('dt', null, '本地交换目录'), h('dd', null, host.exchangeDir)),
        active.desktop && hint('桌面配对后，vm_cua_run_code 还可以在 dsh 本机以当前对话的沙箱权限运行 Node 代码。应用和系统键鼠仍需分别授权。'),
        hint('切换或关闭对话不会撤销授权。撤销、更换远程操作模式或断开连接后，整个工作区的授权失效。请确认此工作区中的对话和插件都可信。'),
        box('bar', button('取消', cancel, { autoFocus: true }), button('确认授权', confirm, { className: 'primary' })))
    }

    function HighAccess({active,workspace,busy,run}) {
      const ssh = active.channels.ssh
      const {revision,scope,highGranted,canGrantHigh,policy} = active.access
      const [review,setReview] = useState(null)
      const [remaining,setRemaining] = useState(5)
      const ref = useRef(null)
      const change = (setting,confirmation) => run('access',{revision,scope,setting,confirmation})
      useEffect(()=>{
        if (!review) return
        const dialog = ref.current
        dialog.showModal()
        const deadline = performance.now() + review.seconds * 1000
        const timer = setInterval(()=>{
          const seconds = Math.max(0,Math.ceil((deadline - performance.now())/1000))
          setRemaining(seconds)
          if (!seconds) clearInterval(timer)
        },100)
        return ()=>{clearInterval(timer);dialog.close()}
      },[review])
      async function begin() {
        const value = await change('reviewHigh')
        if (value) {setRemaining(value.seconds);setReview(value)}
      }
      function confirm() {
        if (!review || busy || remaining) return
        setReview(null)
        change('grantHigh',review.confirmation)
      }
      return box('access',
        box('line',h('strong',null,'高权限通道'),h('small',{className:'push warn'},'SSH · ' + tokenLabel(ssh))),
        hint(highGranted ? '已单独授权本工作区的完全权限对话。撤销后保留普通授权。' :
          policy === 'ask' ? '高权限 SSH 操作需要在对话中逐次批准，工作区内的操作也需要确认。' :
          canGrantHigh ? '普通授权不包含高权限 SSH 操作。请核对账户和测试范围后单独授权。' :
          '请在完全权限主对话中选择「跟随会话」，先授权本次连接，再单独确认高权限。'),
        highGranted ? button('撤销高权限授权',()=>change('revokeHigh'),{disabled:!!busy,className:'warn'}) :
          policy !== 'ask' && button('授权本次连接使用高权限 SSH',begin,{disabled:!!busy || !canGrantHigh || !window.isSecureContext,className:'warn'}),
        !window.isSecureContext && hint('请使用 HTTPS 或 localhost 打开面板。'),
        review && h('dialog',{ref,className:'panel trust','aria-label':'高权限 SSH 授权警告',
          onCancel:e=>{e.preventDefault();setReview(null)}},
          box('admin-warning',h('strong',null,'允许工作区使用高权限 SSH？'),
            '该账户可能修改系统文件、服务和其他用户的数据。本工作区内所有完全权限对话，包括侧聊，都可使用当前 SSH 权限执行命令和操作文件。'),
          h('dl',{className:'facts'},
            h('dt',null,'dsh 工作区'),h('dd',null,workspace.title),
            h('dt',null,'Windows 主机'),h('dd',null,active.name + ' · ' + active.hostname),
            h('dt',null,'SSH 登录账户'),h('dd',null,ssh.user + ' · Session ' + ssh.sessionId),
            h('dt',null,'令牌'),h('dd',null,tokenLabel(ssh)),
            h('dt',null,'SSH 工作目录'),h('dd',null,ssh.root)),
          hint('仅限本次连接。切换通道、桌面断开、撤销普通授权或断开主机后失效。已运行的任务可能继续。'),
          box('bar',button('取消',()=>setReview(null),{autoFocus:true}),
            button(remaining ? '请等待 ' + remaining + ' 秒' : '确认授权高权限 SSH',confirm,
              {disabled:remaining>0 || !!busy,className:'danger push'}))))
    }

    function RemoteAccess({ active, workspace, host, busy, run }) {
      const { mode, policy, preset, effect, message, revision, canGrant, canWorkspace, granted, scope } = active.access
      const [review, setReview] = useState(false)
      const label = { 'danger-full-access': '完全权限', 'workspace-write': '工作区内修改',
        'read-only': '只读', auto: '自动审核', custom: '自定义', unknown: '权限未知' }[preset] || preset
      if (scope !== 'workspace') return hint('请重启 dsh 并刷新页面以启用工作区共享授权。')
      const change = setting => run('access', { revision, setting, scope })
      return box('access',
        box('line', h('strong', null, '远程操作权限'), h('small', { className: 'push' }, '当前对话 · ' + label + ' · ' + policy)),
        hint(granted ? '本工作区已授权 · 所有对话共享，断开后失效。' : '此设置由本工作区的所有对话共享，包括侧聊。'),
        box('segment', ...[['follow', '跟随会话'], ['workspace', '工作区操作'], ['readonly', '只读'], ['ask', '逐次确认']].map(([id, text]) =>
          button(text, () => { if (mode !== id) change(id) }, { key: id, 'aria-pressed': mode === id,
            disabled: !!busy || (id === 'ask' && policy === 'never') || (id === 'workspace' && !canWorkspace),
            title: id === 'ask' && policy === 'never' ? '当前对话禁止审批弹窗'
              : id === 'workspace' && !canWorkspace ? '需使用工作区内修改或完全权限的主对话' : undefined }))),
        h('small', { className: effect === 'authorized' ? 'ok' : undefined }, message),
        effect === 'workspace' && hint(active.desktop
          ? '桌面交互按区外操作处理。切换运行模式不会自动提升权限。'
          : '首次运行命令会部署写入沙箱。文件传输可用本地 dsh 工作区，区外交换目录需审批。'),
        granted ? button('撤销授权', () => change('revoke'), { disabled: !!busy, className: 'warn' })
          : canGrant && button('授权本次连接', () => setReview(true), { disabled: !!busy, className: 'primary' }),
        active.desktop?.connected && active.desktop.computerUse && h('details',{className:'setup kit'},
          h('summary',null,'Computer Use 应用权限 · '+active.desktop.user),
          box('sub',
            hint('完全权限下选择「跟随会话」可直接在对话中授权应用。系统键鼠单独确认，不会授权命令或高权限 SSH。'),
            active.appPermissions ? hint('记住的选择只用于本工作区、远程主机和桌面账户。移除后需重新选择应用。') :
              hint('请升级助手并重新配对后使用「记住对此应用的选择」。'),
            ...(active.appPermissions ?? []).map(item=>h('div',{key:item.id,className:'line'},
              h('span',null,item.name),hint(item.allow?'允许':'拒绝'),
              button('移除',()=>run('forgetApp',{scope,revision,app:item.id}),{disabled:!!busy || !canWorkspace}))),
            active.appPermissions && button('刷新应用权限',()=>run('list',{}),{disabled:!!busy}))),
        active.channels?.ssh.enabled && active.channels.ssh.highPrivilege &&
          h(HighAccess,{active,workspace,busy,run}),
        review && h(GrantDialog, { host, active, workspace, cancel: () => setReview(false),
          confirm: () => { setReview(false); change('grant') } }))
    }

    // File names and shortcuts live in an opaque-origin frame. Keep the
    // capability in this closure, never in the page URL or a model response.
    function FilePanel({sessionId, workspaceId, revision, close}) {
      const frame=useRef(null), modal=useRef(null)
      const [error,setError]=useState('')
      const [ready,setReady]=useState(false)
      useEffect(()=>{
        const controller=new AbortController()
        const scope={expectedWorkspaceId:workspaceId,revision}
        const dialog=modal.current, view=frame.current
        let port
        dialog.showModal()
        async function open() {
          const {grant}=await api('fileAuthorize',sessionId,scope,controller.signal)
          if (controller.signal.aborted) return
          if (!grant) throw new Error('未取得文件面板凭证，请核对插件版本并刷新 DSH。')
          const {ticket,page,meta}=await api('fileOpen',sessionId,{...scope,grant},controller.signal)
          if(controller.signal.aborted)return
          const {port1,port2}=new MessageChannel()
          port=port1
          port.onmessage=async({data:{id,request}})=>{
            if(request.op==='exit'){close();return}
            try{
              if(request.op==='clipboard'){
                await navigator.clipboard.writeText(request.path)
                port.postMessage({id,value:true})
                return
              }
              const value=await api('fileRequest',sessionId,{...scope,ticket,request},controller.signal)
              port.postMessage({id,value})
            }catch(e){if(!controller.signal.aborted)port.postMessage({id,error:e.message})}
          }
          view.onload=()=>{
            view.onload=null
            view.contentWindow.postMessage({meta,dark:window.matchMedia('(prefers-color-scheme:dark)').matches},'*',[port2])
            setReady(true)
          }
          view.srcdoc=page
        }
        open().catch(e=>{if(!controller.signal.aborted)setError(e.message)})
        return ()=>{controller.abort();port?.close();view.onload=null;dialog.close()}
      },[sessionId,workspaceId,revision])
      return h('dialog',{className:'panel',ref:modal,'aria-label':'SFTP 文件传输',
        onCancel:e=>{e.preventDefault();close()},
        style:{width:'100vw',maxWidth:'100vw',height:'100dvh',maxHeight:'100dvh',border:0,borderRadius:0,background:'transparent'}},
        !ready && h('div',{className:'panel trust',style:{position:'absolute',inset:0,height:'fit-content'}},
          h('p',null,error||'正在连接 SFTP…'),button('返回连接面板',close)),
        h('iframe',{ref:frame,title:'文件传输',sandbox:'allow-scripts',style:{
          width:'100%',height:'100%',position:'absolute',inset:0,border:'none',display:'block',
          visibility:ready?'visible':'hidden'
        }}))
    }

    function Panel({ sessionId, layout, setLink }) {
      const dialog = useRef(null)
      const passwordRef = useRef(null)
      const clearPassword = () => { if (passwordRef.current) passwordRef.current.value = '' }
      const [snapshot, setSnapshot] = useState({ hosts: [], active: null })
      const [draft, setDraft] = useState(null)
      const [key, setKey] = useState('')
      const [project, setProject] = useState('default')
      const [busy, updateBusy] = useState('')
      const busyRef = useRef('')
      const setBusy = action => { busyRef.current = action; updateBusy(action) }
      const [visible, setVisible] = useState(!layout)
      const [note, setNote] = useState(null)
      const [removing, setRemoving] = useState(false)
      const [challenge, setChallenge] = useState(null)
      const [filesOpen, setFilesOpen] = useState(false)
      const waiting = useRef(null)
      function cancelPending() {
        const token = waiting.current
        waiting.current = null
        if (token) void api('cancelTrust', sessionId, { token }).catch(() => {})
      }
      useEffect(() => cancelPending, [])
      function receive(value) {
        const { trust, login, admin, repairKeys, ...next } = value
        setSnapshot(next)
        const prompt = repairKeys ? { ...repairKeys, step:'repairKeys' } : login ? { ...login, step: 'login' } : admin ? { ...admin, step: 'admin' } : trust
        if (!prompt) return
        waiting.current = prompt.token
        if (!dialog.current || (layout && !dialog.current.open)) return cancelPending()
        setChallenge(prompt)
      }
      function decide(accept, expired = false, credentials, forcedAction) {
        const token = waiting.current
        if (!token) return
        setChallenge(null)
        if (expired) {
          cancelPending()
          setNote({ error: true, text: '确认已超时，请重新连接。' })
          return
        }
        waiting.current = null
        if (accept && credentials) void run(forcedAction || 'login', Object.assign(credentials, { token }))
        else void run(accept ? 'trust' : 'cancelTrust', { token })
      }
      const { hosts, active, workspace } = snapshot
      const expectedWorkspaceId = workspace?.id
      const connecting = ['auto','connect','trust','login','adminLogin','repairKeys'].includes(busy) ? busy : snapshot.connecting ? 'watch' : ''
      const selected = hosts.find(t => t.name === key) ?? hosts.find(t => t.name === active?.name) ?? hosts[0]
      const here = selected && selected.name === active?.name
      const existing = draft && hosts.some(t => t.name === draft.name) && draft.peer != null
      const failed = active?.lastError || note?.error
      const failedMessage = note?.error ? note.text : active?.lastError
      const failedDiagnostic = note?.error ? note.diagnostic : active?.lastDiagnostic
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
            setSnapshot(await api('save', sessionId, { host: t, createOnly: !existing, expectedWorkspaceId }))
            choose(t.name)
          }
          const response = api('auto', sessionId, { name: t.name, project: saveFirst ? 'default' : project.trim(), password, expectedWorkspaceId })
          password = undefined
          receive(await response)
        } catch (err) { setNote({ error: true, text: err.message, diagnostic: err.diagnostic }) }
        finally { password = undefined; setBusy('') }
      }
      async function run(action, payload) {
        if (busyRef.current) return
        setBusy(action)
        setNote(null)
        try {
          const response = api(action, sessionId, action === 'list' ? payload : { ...payload, expectedWorkspaceId })
          if (action === 'login' || action === 'adminLogin') delete payload.windowsPassword
          if (action === 'execution') delete payload.code
          const value = await response
          const {highReview,...next} = value
          receive(next)
          if (highReview) return highReview
          if (action === 'save') {
            choose(payload.host.name)
            if (draft?.originalUser) {
              setProject(here ? active.project : project)
              setNote({text:'SSH 登录账户已保存。请重新连接主机。'})
            }
          }
          if (action === 'remove') choose('')
          if (action === 'tunnel') setNote({ text: value.tunnel.note })
          if (action === 'disconnect') setNote({ text: active.automatic ? '已断开当前工作区的连接并关闭自动隧道。Windows 文件已保留。' : '已断开当前工作区的连接。请在 RustDesk 中关闭不再使用的手动隧道。' })
          if (action === 'list' && value.active) setKey(value.active.name)
        } catch (err) {
          if (action === 'access' || action === 'execution') {
            // Another tab may have changed the shared setting. Refresh, never replay.
            try { receive(await api('list', sessionId)) } catch { /* keep the original error */ }
          }
          setNote({ error: true, text: err.message, diagnostic: err.diagnostic })
        }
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
          setVisible(true)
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
          ['dsh 工作区', workspace ? h('span', null, workspace.title, hint(workspace.path)) : '尚未选择'],
          ['文件交换目录', t.exchangeDir],
          ['运行时来源', t.runtimeSource === 'windows' ? 'Windows 直接下载' : 'SSH 上传'],
          ['Windows 运行器', here && active.runner ? active.runner.path + (active.runner.installed ? ' · 已部署' : ' · 已复用') : t.runnerDir || '自动选择']
        ]
        if (here) facts.push(['Windows', active.hostname + ' · ' + active.windows + ' · ' + active.arch],
          ['Windows 工作区', active.root], ['上次验证', new Date(active.verifiedAt).toLocaleString()])
        return h('div', { className: 'sub' },
          box('line', h('strong', null, t.name),
            here && active.access && button('文件传输', () => setFilesOpen(true), {
              disabled:!!busy||active.channels?.ssh?.connected===false,className:'primary',
              title:'使用 SSH 账户 '+active.sshUser+'，仅供你操作'
            }),
            button('复制连接 ID', copy, { className: 'push plain' }),
            button('编辑', () => { setDraft({ ...t }); setNote(null); setRemoving(false) }, { disabled: !!busy })),
          box('access',
            h('strong',null,'主机连接'),
            h('dl',{className:'facts'},
              h('dt',null,'RustDesk ID'),h('dd',null,t.rustdeskId),
              h('dt',null,'服务器'),h('dd',null,t.serverMode === 'custom' ? t.server : modes[t.serverMode]),
              h('dt',null,'SSH 登录账户'),h('dd',null,box('line account',h('strong',null,t.user),
                button('更换', () => {
                  clearPassword()
                  setDraft({...t,originalUser:t.user})
                  setNote(null)
                  setRemoving(false)
                }, {disabled:!!busy,'aria-label':'更换 SSH 登录账户'})))),
            !active && workspace && h(Password, { inputRef: passwordRef, busy, key: t.name }),
            !active && workspace && hint('连接后先使用 SSH 登录账户。需要桌面操作时，在交互桌面通道或双通道下配对同一账户或其他账户。')),
          here && visible && active.access && h(RuntimeMode, {
            key: JSON.stringify([expectedWorkspaceId,t.name,active.mode,active.desktop?.connected,active.desktop?.sessionId]),
            active, host: t, busy, run, sessionId, workspaceId:expectedWorkspaceId
          }),
          here && visible && active.access && h(RemoteAccess, {
            key: active.access.revision, active, workspace, host: t, busy, run
          }),
          h('dl', { className: 'facts' }, ...facts.flatMap(([k, v]) => [
            h('dt', { key: k }, k), h('dd', { key: k + 'Value' }, v)
          ])),
          here && box('route', hint(active.automatic ? '自动隧道 · 断开时释放端口' : '手动隧道 · 由 RustDesk 客户端管理'),
            h('code', null, '127.0.0.1:' + t.port + '  →  127.0.0.1:22')),
          !here && h('label', { className: 'field' }, 'Windows 工作区名',
            h('input', { value: project, placeholder: 'default', onChange: e => setProject(e.target.value) })),
          !workspace && hint('请先在 dsh 工作区中打开对话，再连接主机。'),
          active && !here && hint('当前工作区已连接 ' + active.name + '。请先断开再切换。'),
          active && hint('断开会影响本工作区内所有使用此连接的对话。'),
          !active && h('details', null, h('summary', null, '手动隧道'),
            box('route', h('code', null, '127.0.0.1:' + t.port + '  →  127.0.0.1:22'),
              hint('由 RustDesk 客户端授权并映射，不使用上方密码。'),
              box('line', button('打开隧道', () => { clearPassword(); run('tunnel', { name: t.name }) }, { disabled: !!busy }),
                button('连接已有隧道', () => { clearPassword(); run('connect', { name: t.name, project: project.trim() }) },
                  { disabled: !!busy || !workspace || !project.trim() })))),
          box('bar',
            button('刷新状态', () => run('list'), { className: 'plain', disabled: !!busy }),
            active ? button('断开 ' + active.name, () => run('disconnect'), { disabled: !!busy, className: 'push' })
              : button(busy === 'login' ? '正在配置密钥…' : busy === 'auto' || busy === 'trust' ? '正在连接…' : '连接', () => automatic(t),
                { className: 'push primary', disabled: !!busy || !workspace || !project.trim() })),
          removing ? box('line', hint('仅移除主机配置，保留远端文件。'),
            button('取消', () => setRemoving(false), { disabled: !!busy }),
            button('确认移除', () => run('remove', { host: { name: t.name } }), { className: 'warn', disabled: !!busy }))
            : box('line', button('移除主机', () => setRemoving(true), { className: 'plain warn', disabled: !!busy })))
      }
      return box(layout ? 'rdvm' : 'rdvm inline',
        filesOpen && visible && here && active?.access && h(FilePanel,{
          sessionId,workspaceId:expectedWorkspaceId,revision:active.access.revision,
          close:()=>{setFilesOpen(false);void run('list')}
        }),
        challenge && h(challenge.step === 'repairKeys' ? KeyAccessDialog : challenge.step === 'login' ? LoginDialog : challenge.step === 'admin' ? AdminDialog : TrustDialog, { challenge, decide }),
        h(layout ? 'dialog' : 'section', { ref: dialog, className: 'panel', 'aria-label': 'RustDesk 连接',
          onClose: () => { setVisible(false); setFilesOpen(false); cancelPending(); setChallenge(null); clearPassword(); setNote(null); setRemoving(false); setDraft(null) } },
          box('top', box('badge', monitor(21)), h('strong', null, 'RustDesk 连接'),
            box('signal push ' + signal, indicator, connecting ? '连接中' : active?.lastError ? '需检查连接' : active ? '已验证 · ' + active.name : '未连接'),
            layout && button('✕', () => dialog.current.close(), { className: 'plain', 'aria-label': '关闭' })),
          box(connecting ? 'grid in-progress' : 'grid',
            box('hosts',
              button('＋ 添加主机', create, { disabled: !!busy || !!connecting }),
              ...hosts.map(t => button(
                h('span', { className: 'label' }, t.name, hint(t.rustdeskId)),
                () => choose(t.name),
                { key: t.name, className: 'plain' + (selected === t && !draft ? ' chosen' : ''), disabled: !!busy || !!connecting }))),
            box('detail',
              connecting ? visible && h(ConnectionProgress, { sessionId, action: connecting,
                name: snapshot.connecting || draft?.name || selected?.name || '连接主机',
                onIdle: connecting === 'watch' ? () => {
                  setSnapshot(s => ({ ...s, connecting: null }))
                  void run('list')
                } : undefined })
              : draft ? h(HostForm, { hostOS:snapshot.hostOS, defaults:snapshot.defaults, draft, setDraft, existing, connected:here && active.name === draft.name, cancel: () => setDraft(null), inputRef: passwordRef, canConnect: !!workspace && !active,
                save: (host, connect) => connect ? automatic(host, true) : run('save', { host, createOnly: !existing }), busy })
              : selected ? details(selected)
              : box('sub', h('strong', null, busy ? '正在读取…' : '添加远程主机'),
                  hint('连接一次，本工作区内支持调用工具的对话即可共用同一台 Windows 测试机。'),
                  box('line', button('添加第一台主机', create, { className: 'primary', disabled: !!busy }))),
              note && !note.error && h('div', { role: 'status', className: 'message' }, note.text),
              failed && h(ErrorNotice, { message: failedMessage, diagnostic: failedDiagnostic })))))
    }

    // Adapted from dsh-cua's ApplicationApproval (MIT, see THIRD_PARTY.md).
    // Elect only our remote prompts, independently of the local CUA provider.
    function selectRemoteApproval({ pendingInteraction: pending }) {
      if (pending?.kind !== 'question' || pending.questions?.length !== 1) return null
      const item = pending.questions[0]
      const app = item?.id === 'rustdesk-cua-app-access'
      if (!app && item?.id !== 'rustdesk-cua-system-input') return null
      const intent = item.intent
      if (intent?.kind !== 'approval' || intent.approve !== 'Allow for this session' || intent.reject !== 'Deny') return null
      const labels = [intent.approve,intent.reject]
      if (intent.remember) {
        if (!app || intent.always !== undefined || intent.remember.approve !== 'Always allow' ||
            intent.remember.reject !== 'Always deny') return null
        labels.push(intent.remember.approve,intent.remember.reject)
      } else if (intent.always !== undefined) {
        if (!app || intent.always !== 'Always allow') return null
        labels.push(intent.always)
      }
      if (item.multiSelect || item.options?.length !== labels.length ||
          labels.some((label,i)=>item.options[i]?.label !== label)) return null
      return {pending,item,intent,app}
    }

    // Some Web distributions omit the approval factory along with local CUA.
    // Answer on the same pending request, never create another prompt.
    function RemoteApprovalFallback({card}) {
      const [save,setSave] = useState(false)
      const [busy,setBusy] = useState(false)
      const [error,setError] = useState(false)
      const sending = useRef(false)
      async function answer(action) {
        if (sending.current || !card.canAnswer()) return
        sending.current = true
        setBusy(true)
        setError(false)
        try { await action() }
        catch { sending.current = false; setBusy(false); setError(true) }
      }
      const actions = save && card.remember ? card.remember : card
      const disabled = busy || !card.canAnswer()
      return box('rdvm remote-approval',
        box('line', h('strong',null,'等待审批'), h('small',{className:'push'},'RustDesk · Computer Use')),
        card.subject && box('line',card.subject.icon && h('img',{src:card.subject.icon,width:40,height:40,alt:''}),
          h('strong',null,card.subject.name)),
        box('line',h('strong',null,card.title),card.warning && h('details',null,
          h('summary',null,card.warning.label),h('small',null,card.warning.detail))),
        h('div',{className:'description'},card.description),
        card.remember && h('label',{className:'line'},
          h('input',{type:'checkbox',checked:save,disabled,onChange:e=>setSave(e.target.checked)}),'记住对此应用的选择'),
        error && h('small',{role:'alert'},'未能提交，请检查当前对话后重试。'),
        box('line',button('拒绝',()=>answer(actions.onReject),{className:'push',disabled}),
          button(card.allowLabel,()=>answer(actions.onAllow),{className:'primary',disabled}),
          card.onAlways && button('始终允许',()=>answer(card.onAlways),{disabled})))
    }

    function RemoteApproval({matched:{pending,item,intent,app},renderFactorySlot,useQuestionCard,resolveText}) {
      const countdown = useQuestionCard?.(pending.key,snapshot=>snapshot?.autoReject)
      const local = text => resolveText?.(text) || text.zh || text.en
      const canAnswer = () => {
        const state = pending.snapshot()
        return !!state && state.channel !== 'none' && !state.closed
      }
      const answer = label => () => {
        if (canAnswer()) return pending.answer({answers:[{id:item.id,selected:[label]}]})
      }
      const subject = app && intent.subject
      const icon = subject?.icon
      const card = {
        requestKey:pending.key, canAnswer,
        title:intent.display?.question ? local(intent.display.question) : item.question,
        description:intent.display?.detail ? local(intent.display.detail) : item.detail,
        allowLabel:intent.display?.approve ? local(intent.display.approve) : '允许',
        ...(app && {warning:{label:'风险提示',title:'远程应用权限',
          detail:'智能体可以查看和操作该应用的窗口，包括工作区外的内容。请核对远程主机和程序路径。'}}),
        ...(subject && {subject:{name:subject.name,
          ...(typeof icon==='string' && icon.length<=65536 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(icon) && {icon})}}),
        onAllow:answer(intent.approve), onReject:answer(intent.reject),
        ...(app && intent.remember && {remember:{onAllow:answer(intent.remember.approve),onReject:answer(intent.remember.reject)}}),
        ...(app && intent.always && {onAlways:answer(intent.always)}),
        ...(countdown && {rejectCountdown:{remainingMs:countdown.remainingMs,onClear:countdown.hold}})
      }
      const fallback = h(RemoteApprovalFallback,{key:pending.key,card})
      return renderFactorySlot?.('conversation.approval.card',card,{fallback}) ?? fallback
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
      ctx.slots.inject('conversation.composer', () => ctx.slots.register({
        name:'conversation.composer',priority:-1,select:selectRemoteApproval,
        inject:sessionId=>({
          keyedHooks:{questionCard:key=>{
            const pending = ctx.get?.('uiSession',false)?.pendingInteractions?.getSnapshot()?.get(sessionId)
            return pending?.kind==='question' && pending.key===key ? pending : undefined
          }},
          resolveText:text=>ctx.get?.('locale',false)?.resolveText?.(text)
        })
      },RemoteApproval))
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

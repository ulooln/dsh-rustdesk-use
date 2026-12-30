<p align="center"><img src="icon.svg" width="72" height="72" alt="DSH RustDesk Use"></p>

# DSH RustDesk Use

[English](README.en.md) · [部署指南](docs/setup.md) · [Windows 助手](docs/windows.md) · [验证清单](docs/testing.md) · [更新记录](CHANGELOG.md)

在 Linux 上用 DeepSeek Harness 开发，把构建、程序运行和兼容性测试交给原生 Windows。连接一次后，主聊可以上传程序，侧聊可以运行测试，任一有权限的同工作区对话都能取回报告。

**当前源码版本 `0.2.3-beta.18`**。建议在专用测试机或可还原快照的虚拟机上试用。此版本通过源码分发，安装和更新助手都可以从插件面板开始。

## 手动传输文件

连接后打开 **RustDesk 连接 → 文件传输**。左栏显示运行 DSH 服务的主机，初始位置为当前工作区。右栏使用已验证的 Windows SSH 账户和该账户的工作目录，桌面配对账户可以不同。双击进入目录，点击路径空白处或按 Ctrl+L 输入绝对路径。此功能不需要桌面助手，不向模型注册工具。

- 多选后点击发送或取回，或在两栏间拖动。按住 Shift 拖动可移动，支持 Ctrl+C、Ctrl+X、Ctrl+V、F2、Delete、右键菜单和新建文件夹。同名时可选择保留两份或取消。
- 有大量小文件时，在上一级选中文件夹，点击 **压缩 → 压缩传输，完成后自动解压**。源端生成 ZIP，SFTP 只传一个包，接收端校验后解压。还可以只传 ZIP 或在当前目录生成 ZIP。每个所选项单独打包，均保留原件。普通复制会边遍历边传输。
- 跨机剪切会从接收端回读校验 SHA-256，发布后再将源项目放入源端回收站。Linux 在系统废纸篓中存放可还原的项目。Windows 使用 SSH 用户目录下的 `.dsh-file-trash`，由面板还原，独立于资源管理器回收站。跨卷或权限不足时保留原件。
- 底部队列支持暂停、继续、取消和查看错误。短暂中断最多自动重试两次。断线或 DSH 重启后，重新连接同一工作区的原主机与 SSH 账户，打开 **文件传输 → 待续传**，点击任务右侧的 **▶**。校验通过后只传剩余部分，完整的 ZIP 可以复用。取消并清理会移除已保存的进度。详见[断点续传](docs/setup.md#断点续传)。

## 选择运行模式

| 运行模式 | 默认命令和文件操作 | 桌面交互 | 适用场景 |
| --- | --- | --- | --- |
| SSH 通道 | SSH 运行器 | 无 | 无人值守的构建与命令行测试 |
| 交互桌面通道 | 已配对的桌面助手 | 支持 | 窗口、编辑控件、输入法测试 |
| 双通道 | 默认使用桌面助手，可显式选择 SSH | 支持 | 同时测试后台任务和交互程序 |

先用 SSH 账户 A 连接。需要桌面时，在同机已登录的账户 B 下以普通权限打开助手并配对。A 和 B 可以是同一账户。同一目录共用文件，不同目录不自动复制。即使用户名相同，两条通道的令牌权限也可能不同。

**双通道默认使用桌面。** 只有明确需要 SSH 环境时才使用 `vm_ssh_exec`，文件工具可指定 `channel: "ssh"`。任务按 ID 回到原通道查询。Computer Use 始终走桌面。桌面意外断开后，默认命令暂停，显式 SSH 操作仍需符合当前授权。插件不会自动换通道重试。

- **只换桌面**时，在「桌面助手」点「更换桌面」。确认后保留 SSH 连接，暂停远程操作。在目标账户下打开助手，输入新配对码即可继续。点「解除配对」并确认可切回 SSH 通道。
- **更换 SSH 账户**时，选择「主机连接 → SSH 登录账户 → 更换」。保存后重新连接。自动配置的登录密钥按账户区分，自定义私钥路径会保留。

![双通道示例，同账户使用不同完整性令牌](docs/images/accounts.png)

从交互桌面通道切换到双通道时可复用当前配对。切换会清除原有授权，请在选好通道后授权。

## 在 Linux 上安装或更新

使用运行 dsh Web 的账户、`DSH_HOME` 和 profile。需要 Node.js 22 或更新版本，建议使用 Node.js 24。首次安装可执行以下命令。

```sh
git clone https://github.com/ulooln/dsh-rustdesk-use.git
cd dsh-rustdesk-use
dsh plugin --profile web add "$PWD"
dsh plugin --profile web exec node -p "require('dsh-rustdesk-use/package.json').version"
```

已从本地源码链接安装的用户，在原仓库的 `main` 分支执行 `git pull --ff-only`，再核对版本。保留源码目录，重启相应的 dsh Web 服务并强制刷新浏览器。左侧栏的 **RustDesk 连接** 位于 **自动化任务** 下方。旧版 Release 与当前源码版本不同。其他安装方式见[安装检查](docs/setup.md#检查侧栏入口)。

## 首次连接

1. **准备测试机。** 在 Windows x64 或 ARM64 上开启 RustDesk 的 TCP 隧道权限，配置 OpenSSH Server 和 Windows PowerShell 5.1。先用普通测试账户 A。Linux 端需要 OpenSSH 客户端和用于交换文件的目录。[详细前置条件](docs/setup.md#1-准备-windows)
2. **打开一个工作区。** 选择 **RustDesk 连接 → 添加主机**。输入设备 ID、设备密码和 SSH 登录账户（Windows 用户名）。使用自建服务器时填入对应的服务器地址和公钥。点击 **连接** 自动建立映射，也可使用已有的[手动隧道](docs/setup.md#4-选择服务器与连接方式)。
3. **核对身份。** 首次连接时对照目标主机[核实 SSH 指纹](docs/setup.md#首次确认指纹)。确认后插件保存主机公钥。若出现登录配置框，输入 Windows 账户和密码。插件会检查普通账户的公钥文件。若发现额外授权，先核对列出的账户和路径，再点[修复权限并重新连接](docs/setup.md#修复公钥文件权限)。设备密码与 Windows 密码用途不同，均不要发到聊天中。
4. **等待运行器就绪。** 面板会显示隧道、SSH、检查、部署和启动进度。可在 **编辑 → 高级设置** 中指定目录或改用 Windows 直接下载 Node.js。遇到错误可点击 **查看原因** 展开脱敏日志。
5. **选择远程操作权限。** 推荐使用 dsh 的「工作区内修改」并在插件中选择「工作区操作」。先跑一条无副作用的命令确认目标。

下面是一条可以直接发给模型的测试请求。

> 用 vm_status 核对 Windows 主机、当前账户和工作区。用 vm_exec 在远端运行 Get-Date，告诉我退出码。如果没有连接就停下来，不要在本地重试。

## 安装或更新桌面助手

连接时，插件默认在 Windows 运行器目录检查配套版本。缺少时通过已验证的 SSH 连接传输、校验并解压，重连时复用。只用 SSH 通道可以在 **编辑 → 高级设置** 取消 **连接时自动准备桌面助手**。

1. **首次安装或旧助手未提示更新时。** 在旧助手中输入 `Q` 退出。打开 **RustDesk 连接 → 运行模式 → 交互桌面通道或双通道**，点 **复制安装入口**。在桌面账户 B 下按 **Win + R**，粘贴并回车，核对来源、版本和登录启动设置后点 **确定**。
2. **以后更新。** 通过上述入口安装的助手会在桌面解锁、尚未配对且空闲时提示新版。点 **确定** 后更新并重新打开。取消会保留当前版本。配对前面板显示安装文件状态和上次配对记录，配对后才能核对实际运行版本。自 `0.2.2-beta.4` 起，可在助手中按 `U` 并回车重试。等待配对或已连接时，先按 `D` 并回车。

插件优先通过现有 SSH 隧道的 **SFTP** 子系统上传助手 ZIP，按写入回执显示进度并支持校验后续传。SFTP 传输失败时，插件先检查 Windows 是否已收齐文件，仍有缺失时改由 Windows 通过 HTTPS 从 GitHub 指定提交下载文件并核对清单。两种方式都不需要额外端口。

**从 beta.4～beta.6 升级** 时，先更新 Linux 插件并重连，在 Windows 确认更新。助手从 `0.2.2-beta.7` 起支持独立更新。按 **U** 时优先检查已确认的本地目录，没有新版时联网查询本仓库并下载，无需连接 dsh。后台只检查本地目录。两种在线下载都需要 Windows 能访问 `raw.githubusercontent.com`。

准备失败时展开 **查看助手错误日志（已脱敏）**。确认问题解决后，点 **重试准备助手**，无需断开 SSH。已有助手可直接按 `P` 配对。若安装弹窗里的目标版本与当前版本相同，请取消并从面板复制本次安装入口。

分开使用账户时，B 需要已有权读取 A 的运行器目录。请只用受信账户可写的专用目录。如果默认目录无法访问，在 **高级设置 → Windows 运行器目录** 指定符合条件的本地目录，或用 **手动获取 ZIP** 作为备用。插件不会更改目录权限。

每次连接时，在 B 的助手中输入 `P` 并回车，把两分钟内有效的配对码填入面板，点击 **配对并切换**。窗口测试用 `vm_exec` 并设置 `interactive=true`，需要解锁桌面和区外操作权限。[安装、更新与退出](docs/windows.md)

## 在对话中操作 Windows 窗口

更新插件并刷新 dsh Web。断开旧配对，在 Windows 助手按 **U** 检查更新，或通过 SSH 重连并确认助手更新。重新配对后核对 `vm_status` 中的 `desktop.helperVersion` 为 `0.2.3-beta.15` 或更新版本，且 `capabilities.computerUse=true`。

用 `vm_computer_use` 的 `getCapabilities` 查看当前支持的动作。最小化窗口可用 `show` 还原，需要前台操作时再用 `activate`。助手默认支持 Win32 还原。Windows x64 可复用已校验的原生 CUA `0.3.0-rc.5`，也可以断开配对后在助手中按 **N** 安装。[安装与校验](docs/windows.md#computer-use)

**应用发现和启动** 用 `listApps` 查看正在运行的应用，用 `findApps` 搜索已安装的应用。对未运行应用调用 `app.launch`，在 dsh 确认后启动。用回执里的新 `appId` 调用 `app.show` 还原窗口。若有多个候选窗口，用 `getWindows` 选择文档，再调用 `show`。[参数、返回值和示例](docs/setup.md#查找启动和还原应用)

当 `methods` 包含 `getAccessibilityTree` 时，可以直接读取已授权窗口的控件树，再通过 `invoke`、`setValue`、`selectText`、`performAction` 操作元素。无需截图或系统键鼠授权。使用对应窗口的最新树快照，最长有效两分钟。控件内容会进入对话，部分操作可能改变焦点。[参数和示例](docs/setup.md#uia)

**多窗口观察** 两端更新并重新配对后，`getCapabilities` 返回 `multiWindowObservations: true`。切换应用或窗口后仍可使用原窗口的有效截图和控件树。代码里用 `w.lastScreenshot` 和 `w.lastTree` 读取已有结果。每次配对最多保留四组，每份观察有效两分钟。界面改变后请主动刷新。[使用示例](docs/setup.md#多窗口观察)

**按控件操作** 在同一窗口中，先读树再截图仍能使用原来的控件 ID。用 `w.listActions(id)` 查看支持的动作，`w.getActionSchema(name)` 查询参数，`w.mouseMove(id)` 悬停，`w.click(id)` 点击。单步工具同样支持这些方法。默认走后台输入，不会根据控件文字猜坐标。目标应用可能自行激活，操作后要复核结果。[控件操作示例](docs/setup.md#按控件悬停点击和查询动作)

**组合鼠标操作** 从 beta.11 起，`click` 和 `drag` 支持 `modifiers` 数组，拖拽可用 `mouseButton` 指定左、中、右键。`scroll` 可沿一轴或两轴滚动。原生 `deltaLinesX/Y` 正数向左或向上，旧 `lines` 正数向下。二者不能混用。[手势与滚动示例](docs/setup.md#修饰键拖拽和双轴滚动)

**后台输入** 适用于 `windowMessageMethods` 中的动作。默认通过窗口消息发送 `mouseMove`、`click`、`drag`、`pressKey`、`sendKeyEvent` 和 `toggleMouse`，无需激活窗口或授予系统键鼠权限。只有显式传入 `useSystemInput: true` 才请求系统键鼠授权，要求窗口已在前台。`scroll`、`typeText` 和 `paste` 必须传入该选项。旧助手或后台消息不可用时，插件会停止并提示。

**与用户协作** 激活窗口、启动应用或使用系统键鼠前，助手会等待用户暂停输入。原生 CUA 开启窗口活动监视后，用户或其他智能体刚操作过目标窗口时，助手会拦下旧操作并要求重新截图或读取控件树。用 `getCapabilities` 核对 `recentActivityWindowMs=30000`。[等待时间和处理方式](docs/setup.md#用户输入和窗口活动)

**长按和相对坐标** 调用 `click` 时用 `holdMs` 指定时长，用 `normalized: true` 按窗口千分比定位。可分别按下、释放按键和鼠标按钮。按住后请在 15 秒内释放。`paste` 支持多行文本和 HTML，会覆盖 Windows 剪贴板。[调用示例](docs/setup.md#相对坐标长按和粘贴)

在测试账户中打开一个空白记事本并最小化，使用支持图片输入的模型试试这条指令。

> 用 vm_computer_use 查询能力，找到并还原远程记事本，激活后用 typeText 和 useSystemInput: true 在空白页输入「测试通过」，再截图核对。不要保存。

在 **完全权限 → 跟随会话** 下，配对后可直接通过 dsh 对话授权应用，无需先开放远程命令。默认授权限当前对话和配对。勾选 **记住对此应用的选择** 后，允许或拒绝仅在同一工作区、主机、桌面账户和程序路径生效。可在 **RustDesk 连接 → 远程操作权限 → Computer Use 应用权限** 移除。系统键鼠仍需单独确认。只读和工作区限制继续生效。

**虚拟光标** 后台输入、系统鼠标和有可靠落点的控件操作共用发光箭头。读树、截图和键盘输入时，箭头停留在上次有效位置。其他窗口覆盖目标时也会遮住指针。助手保留 Windows 光标，系统鼠标操作会移动它。

助手会沿前台目标窗口的可见边缘绘制蓝光。状态框空闲 10 秒后变淡，继续操作时恢复亮度，当前轮次结束后淡出。点击可穿透提示层到达下方应用。按助手中的 `D` 并回车可断开。[操作步骤和限制](docs/setup.md#computer-use)

## 一次调用执行多个桌面操作

`vm_cua_run_code` 在 dsh 本机使用当前对话的 Node PTC 环境。它能保留变量和应用、窗口对象，只有逐步验证过的桌面操作会传给 Windows。先授权本次代码或在完全权限下授权本次连接，应用和系统键鼠仍分别确认。原有单步工具可以继续用。

beta.13 会复用配对内的窗口组件和当前对话的原生连接。连续操作时可用单步结果的 `timings` 或程序结果的 `actions[i].timings` 查看耗时。[计时字段](docs/setup.md#computer-use-耗时统计) · [本机性能对照](docs/testing.md#computer-use-性能对照)

从 beta.12 起，`app.getWindows()` 返回窗口标题、屏幕范围和可见状态。用 `w.getScreenshot()` 查看截图，`width/height` 是附件尺寸，`pixelWidth/pixelHeight` 对应模型看到的图片。点击时用后者，避免缩放导致偏移。[对象属性与示例](docs/setup.md#在对话中连续操作窗口)

```js
const apps = await cua.listApps()
const notes = apps.filter(a => /notepad|记事本/i.test(a.displayName))
if (notes.length === 1) {
  const app = await cua.getApp(notes[0].id)
  inspect(await app.getWindows())
}
```

用 `inspect` 选择输出，传 `{"reset":true}` 清空本对话环境。使用元素点击、悬停和动作查询，请同步更新 Windows 助手。[跨调用示例与 API](docs/setup.md#在对话中连续操作窗口)

## 权限和工具

运行模式决定使用哪个账户，远程操作权限决定该对话可以做什么。权限选项和本次连接的授权由同一工作区共享，包括支持工具调用的侧聊。每个对话仍受自身 dsh 权限限制。

- **高权限 SSH 单独授权。** 面板列出账户、会话编号和完整性。若 SSH 已具备高权限，在「完全权限 + never」主对话中先选择「跟随会话 → 授权本次连接」，再到「高权限通道」阅读警告，等待五秒并确认。支持审批的对话逐次确认高权限操作。可单独撤销高权限。插件不会主动提权。[权限说明](docs/setup.md#高权限-ssh-授权)
- **工作区操作**允许普通权限通道在工作区内直接操作。沙箱限制写入和删除，允许私有临时目录，不限制读取和联网。缺少沙箱时受限命令会停止，工作区文件工具仍可用。
- **跟随会话**和**逐次确认**按 dsh 的审批能力处理。`never` 无法弹出逐次审批。在「完全权限 + never」主对话中，可通过「跟随会话 → 授权本次连接」允许同工作区的完全权限对话以当前 Windows 账户运行命令。
- **只读**仅允许无参数 `vm_status`。切换模式或更换桌面会清除完整授权和高权限授权，即使使用同一账户。断开连接会撤销整个工作区的授权，已经启动的进程可能继续运行。[权限详情](docs/setup.md#远程操作权限)

| 工具 | 能做什么 |
| --- | --- |
| `vm_status` | 查看模式、账户、工作目录、能力和实际权限。传入任务 ID 可查询远端记录 |
| `vm_exec` | 启动独立 PowerShell，返回任务 ID、退出码和输出。默认 120 秒，最多 900 秒 |
| `vm_ssh_exec` | 仅双通道，使用已验证的 SSH 登录令牌执行非交互命令 |
| `vm_cua_run_code` | 在同一对话中保留 Node 变量，每次按顺序执行最多 64 个桌面动作，按需返回文字与截图 |
| `vm_computer_use` | 桌面配对后查询能力、选择应用和窗口、读取辅助功能树、操作元素、还原、激活、截图、点击、拖动、滚动、按键和输入文字 |
| `vm_process` | 列出本次连接当前账户最近 50 个插件任务，或按 ID 查结果 |
| `vm_read`、`vm_search` | 分页读取或在一个 UTF-8 文件内按字面搜索，最大 1 MiB |
| `vm_write`、`vm_apply_patch` | 新建、按摘要覆盖或替换唯一匹配的原文 |
| `vm_push`、`vm_pull` | 传输单个文件，最大 64 MiB。用 `localBase=workspace` 指定本地工作区 |

远端文件默认保存在各自的 `%USERPROFILE%\DshVM\work\<工作区>`。每路命令输出保留末尾 24 KiB，需要完整日志时请写入文件后取回。

## 兼容性和反馈

自动隧道面向 Linux x64 和 ARM64，首次使用会下载并校验 [rdcli](https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.2.0)。公共服务器可能需要已登录的 RustDesk 账户。dsh 版本下限为 `0.2.2-rc.5`。两种账户组合在真实 Linux 到 Windows 环境中的表现，以及各定制版的兼容性，仍需实机验证。

请在 [Issues](https://github.com/ulooln/dsh-rustdesk-use/issues) 提供脱敏后的版本、复现步骤和实际结果。安全问题请按[安全说明](SECURITY.md)私下报告。

[MIT](LICENSE) · [第三方依赖](THIRD_PARTY.md) · [本地打包](docs/releasing.md) · 独立社区插件，作者 ulooln

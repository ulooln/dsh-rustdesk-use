<p align="center"><img src="icon.svg" width="72" height="72" alt="DSH RustDesk Use"></p>

# DSH RustDesk Use

[English](README.en.md) · [部署与排错](docs/setup.md) · [Windows 助手](docs/windows.md) · [Computer Use](docs/computer-use.md) · [文件传输](docs/files.md) · [更新记录](CHANGELOG.md)

**0.2.4 正式版 · main**　[本版变化](docs/releases/v0.2.4.md) · [下载安装包和校验文件](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.4) · [测试分支 dev](https://github.com/ulooln/dsh-rustdesk-use/tree/dev)

用 DeepSeek Harness（DSH）连接 Windows 测试机或虚拟机，构建软件、运行测试、操作桌面应用并取回结果。主控端支持 Linux、Windows 和 macOS。RustDesk 提供 TCP 隧道，OpenSSH 核验主机与账户。需要界面测试时，再配对桌面助手。

同一 DSH 工作区的主聊和侧聊共享连接。你可以在主聊发送构建产物，在侧聊跑测试，再回到主聊查看退出码和日志。文件面板也能独立使用。

## 选择运行模式

| 需要做什么 | 选择 | 命令和文件默认使用 | 需要登录 Windows 桌面吗 |
| --- | --- | --- | --- |
| 编译、运行 CLI、无人值守测试 | SSH 通道 | SSH 登录账户 A | 无需登录 |
| 验证编辑器、安装向导、输入法 | 交互桌面通道 | 桌面账户 B | 配对和窗口操作需要解锁 |
| 一边准备环境，一边验证界面 | 双通道 | 默认 B，显式选择 SSH 时使用 A | 桌面操作需要解锁 |

三个模式都先连接 SSH。A 和 B 可以是同一账户，也可以分开。**同名账户在两条通道上的权限可能不同。** 先用 `vm_status` 核对账户、工作目录和完整性级别。建议使用可恢复快照的专用虚拟机和普通测试账户。

## 在主控端安装或更新

在 DSH 桌面版或 Web 版的 GitHub 插件安装入口填写 `github:ulooln/dsh-rustdesk-use`，即可安装稳定版。使用 `#dev` 的用户需要主动切换安装来源。

主控端是运行 DSH 的机器。请准备 Node.js 22 或更高版本（建议 24）和 OpenSSH 客户端。自动隧道支持三个系统的 x64、ARM64 架构。[按系统准备依赖](docs/setup.md#2-准备主控端)

从源码安装时，以下命令以 Web 服务为例。请使用对应的账户、容器和 `DSH_HOME`，将 `web` 换成实际 profile。

```sh
git clone --branch main https://github.com/ulooln/dsh-rustdesk-use.git
cd dsh-rustdesk-use
dsh plugin --profile web add "$PWD"
dsh plugin --profile web exec node -p "require('dsh-rustdesk-use/package.json').version"
```

- **从源码升级**。进入原安装目录，在 `main` 分支执行 `git pull --ff-only`。运行上面的命令核对版本。Windows 首次登录组件已随插件提供，无需批准 `ssh2` 和 `cpu-features` 的安装脚本。保留源码目录。
- **从本地 TGZ 安装**。在包所在目录运行 `dsh plugin --profile web add "$PWD/dsh-rustdesk-use-0.2.4.tgz"`。[构建和核验安装包](docs/releasing.md)
- **确认已加载**。本版应显示 `0.2.4`。桌面版请完全退出后重新打开 DSH，Web 版请重启服务并强制刷新网页，在左侧栏 **自动化任务** 下打开 **RustDesk 连接**。[找不到入口](docs/setup.md#检查侧栏入口)

**从测试版切回正式版**。将 GitHub 安装来源从 `github:ulooln/dsh-rustdesk-use#dev` 改为 `github:ulooln/dsh-rustdesk-use`。链接源码的用户请切换到 `main`。保留原工作区和 SSH 账户，未完成的文件任务可在重新连接后继续。

**升级 Windows 助手**。只用 SSH 或文件面板可跳过。在已安装的助手按 **D** 断开配对。`0.2.3` 稳定版按 **U** 更新，`0.2.4-beta.2` 至 `beta.11` 按 **C** 切到 `main`，`beta.1` 先按 **U** 更新。核对目标版本 `0.2.4` 后确认，重启助手并按 **P** 重新配对。插件和助手分别选择更新通道。[操作步骤](docs/windows.md#更新通道)

**重试写入沙箱**。新版助手显示失败阶段和原因。排查后按 **D** 断开配对，按 **R** 重试，校验通过后按 **P** 重新配对。

## 第一次连接

1. 在 Windows x64 或 ARM64 测试机启用 RustDesk TCP 隧道权限，准备好 Windows OpenSSH Server、PowerShell 5.1 和 SSH 登录账户。文件面板需要启用 SFTP 子系统。[检查 Windows](docs/setup.md#1-准备-windows)
2. 在 DSH 打开工作区，进入 **RustDesk 连接 → 添加主机**。填写 RustDesk ID、设备密码和 Windows 用户名。按需选择公共服务器、自建服务器或跟随客户端。点击 **连接** 自动建立映射。[已有隧道的用法](docs/setup.md#4-选择服务器与连接方式)
3. 首次连接时，在 Windows 控制台独立核对 SSH 主机指纹，再点 **信任并连接**。需要配置密钥时，在登录框输入 Windows 账户密码。若提示公钥文件存在额外授权，先核对路径和账户清单。[检查与修复](docs/setup.md#修复公钥文件权限)
4. 等待面板完成隧道、SSH、检查、部署和启动。运行器默认安装到 `%USERPROFILE%\DshVM\runtime`。在 **编辑 → 高级设置** 可选择目录和 Node.js 来源。看到 **已验证** 后，按需选择运行模式和权限。

可以把下面这条请求发给模型，检查第一条命令实际运行在哪里。

> 先用 vm_status 核对主机、通道、账户和工作目录，再用 vm_exec 执行 Get-Date，返回退出码和输出。如果未连接或缺少权限，请停下来。

遇到错误时，在面板点 **查看原因 → 查看具体错误日志**，先看失败阶段。设备密码、Windows 密码和配对码只在受信的本地或 HTTPS 面板中输入。[故障排查](docs/setup.md#连接失败时自查)

## 连接交互桌面

只做 SSH 测试可以跳过这一步，并在高级设置关闭 **连接时自动准备桌面助手**。

1. 用 A 连接后，插件会检查版本，优先通过 SFTP 准备助手。SFTP 未完成时，Windows 可通过 HTTPS 从指定的 GitHub 提交下载并校验配套文件。
2. 在 **运行模式** 选择交互桌面或双通道，点 **复制安装入口**。在 B 的 Windows 桌面按 **Win + R**，粘贴并回车，核对版本、位置和登录启动提示后确认。若 B 无权读取 A 的目录，使用专用共享目录或面板中的 **手动获取 ZIP**。
3. 在助手中按 **P** 并回车。两分钟内将一次性配对码填入面板，点 **配对并切换**。核对 `vm_status.desktop.helperVersion` 和 `channels`。桌面命令需要交互会话时传 `interactive: true`。

[安装、换账户、升级和移除](docs/windows.md) · [双通道权限](docs/setup.md#高权限-ssh-授权)

## 用 Computer Use 验证界面

配对后，默认在 `vm_cua_run_code` 中运行 `inspect(await cua.getCapabilities())`，检查 `methods`、`native.available` 和 `smartWait`。若只提供单步工具，用 `vm_computer_use({method:"getCapabilities"})`。Windows x64 可使用原生 CUA `0.3.0-rc.5`。缺少组件时，在助手中按 **D** 断开、**N** 安装、**P** 重新配对。可用功能以实际回执为准。

用 `vm_status({help:"cua"})` 查看目录，传 `help:"objects"` 读取对象示例，传 `help:"windows"` 查看弹窗和跨窗口验证。说明随插件安装，未连接时也可查阅。

`vm_cua_run_code` 可以在同一对话中保留对象。下面假设已用 `cua.getApp` 选定已获授权的运行中应用 `app`，标题和控件名请按实际界面替换。

```js
const win = await app.waitForWindow({title: "设置"})
const save = win.locator({role: "Button", name: "保存"})
const result = await save.invoke({verify: {text: "保存成功", timeoutMs: 8000}})
inspect(result.verification)
```

`smartWait.locator` 包含 `invoke` 时，Windows 助手在一次请求中定位唯一可用控件、执行并检查结果。[按条件定位并操作](docs/computer-use.md#按条件定位并操作)支持重复使用定位条件，验证超时也不会自动再次点击。`dispatched: true` 表示已经派发，`verification.verified` 表示是否观察到预期条件。应用和系统键鼠分别授权。窗口消息默认不请求焦点，系统输入需要显式指定 `useSystemInput: true`。

支持 `smartWait.transitions` 时，可以用 `verify: {windowOpened: {dialog: true, titleIncludes: "另存为"}}` 确认本次操作新开的弹窗。助手会排除原有的同名窗口。若要确认保存提示是本次出现的，可在上面的 `verify` 里加 `changed: true`，原本就有这条提示时助手会在点击前停止。

[完整操作示例](docs/computer-use.md) · [智能等待和结果验证](docs/computer-use.md#智能等待和结果验证) · [跨窗口验证](docs/computer-use.md#跨窗口验证)

## 手动传输文件

在 **RustDesk 连接 → 文件传输** 中，左栏是运行 DSH 的主机，右栏是 Windows 的 SSH 账户 A。即使选择了桌面账户 B，文件面板仍使用 A。该面板供用户操作，无需桌面配对。

| 场景 | 建议操作 |
| --- | --- |
| 大文件 | 选中后发送或取回，也可跨栏拖动 |
| 大量小文件 | 从上一级选中文件夹，选择 **压缩 → 压缩传输，完成后自动解压** |
| 中途断线 | 回到原工作区，用原主机配置和 SSH 账户重连，在 **待续传** 点击 **▶** |
| 误删或移动 | 在源端栏打开 **回收站**。Windows、macOS 使用插件专用的 `.dsh-file-trash`，Linux 使用系统废纸篓格式 |

普通和压缩传输都支持续传。插件按块比对 SHA-256，只补传异常块和缺失的尾部，发布前再做完整校验。点 **续传详情** 查看回退位置和复用量。模型工具 `vm_transfer` 的 64 MiB 单文件限制只适用于工具。[文件管理、空间需求和恢复](docs/files.md)

## 权限和工具

**运行模式选择通道，远程操作权限决定可执行的操作。** 每个工作区最多绑定一台主机。同一工作区的授权设置适用于工具可用的侧聊，仍受各对话的 DSH 策略约束。

- **只读**允许查看连接状态和本地工具说明。普通测试可用 **工作区操作** 配合 DSH 的工作区写入策略。写入沙箱限制写入和删除，仍可读取文件和访问网络。
- **跟随会话**按 DSH 策略处理。`never` 下无法逐次审批。完全权限主对话可在面板主动授权本次连接。已具有高权限的 SSH 通道还需独立确认。
- 断开或切换模式会清除本次完整授权和高权限授权。已启动的进程可能继续运行。记住的应用决定可在面板中移除。[权限边界和数据处理](SECURITY.md)

插件按当前工作区的连接、通道和对话权限提供工具。未连接时只提供 `vm_status`。配对后优先提供持久代码入口，无法使用 Node PTC 且允许桌面操作时提供单步入口。旧工具名兼容选项见[部署指南](docs/setup.md#选择工具和通道)。

| 工具 | 用途 |
| --- | --- |
| `vm_status` | 查看连接和权限。用 `jobs:true` 列出最近 50 个任务，`job` 查指定结果，`help` 查本地说明 |
| `vm_exec`、`vm_ssh_exec` | 执行 PowerShell，默认 120 秒，最长 900 秒。后者仅用于双通道的 SSH 命令 |
| `vm_read`、`vm_search`、`vm_write`、`vm_apply_patch` | 读取、搜索和修改工作区内的 UTF-8 文件 |
| `vm_transfer` | 用 `direction:"push"` 上传，`direction:"pull"` 下载。每次一个文件，最大 64 MiB |
| `vm_cua_run_code` 或 `vm_computer_use` | 在持久 Node 环境串联多个动作，或按单步调用 |

远端文件位于对应账户的 `%USERPROFILE%\DshVM\work\<工作区>`。两个账户的目录不自动同步。双通道默认使用桌面，文件工具可显式传 `channel: "ssh"`。通道不可用时，插件不会跨通道重试命令。

## 支持与维护

[0.2.4 版本说明](docs/releases/v0.2.4.md) · [测试清单](docs/testing.md) · [构建指南](docs/releasing.md) · [第三方组件与离线校验](THIRD_PARTY.md) · [反馈问题](https://github.com/ulooln/dsh-rustdesk-use/issues)

本项目是独立社区插件，采用 [MIT 许可](LICENSE)。反馈问题前请移除 ID、用户名、地址和凭据。安全问题请按[安全说明](SECURITY.md#报告安全问题)私下报告。

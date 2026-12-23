<p align="center"><img src="icon.svg" width="76" height="76" alt="DSH RustDesk Use"></p>

# DSH RustDesk Use

[English](README.en.md) · [旧版 0.2.0-beta.1 下载](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.0-beta.1) · [部署与连接](docs/setup.md) · [测试步骤](docs/testing.md) · [安全说明](SECURITY.md)

在 Linux 上用 DeepSeek Harness 开发，把需要原生 Windows 的构建和测试交给另一台机器。同一 dsh 工作区只需连接一次，就能在不同对话中传输程序、运行测试和取回报告。

> **开发版 0.2.1-beta.1 · 实验性插件**
>
> 适合在专用 Windows 测试机或可还原的虚拟机上试用。自动隧道还没有完成真实 Linux 到 Windows 的端到端验证。项目按需维护，暂不承诺持续更新、性能优化或长期兼容。

![dsh 左侧栏的 RustDesk 连接面板，演示自建服务器设置](docs/images/sidebar.png)

## 一轮测试如何进行

| 在对话里做什么 | 工具 | 结果 |
| --- | --- | --- |
| 核对当前主机和工作区 | `vm_status` | 上次验证的主机名、Windows 版本和工作目录 |
| 传入构建产物或源码压缩包 | `vm_push` | 远端文件路径、大小与 SHA-256 |
| 执行原生 Windows 命令 | `vm_exec` | 任务 ID、退出码、标准输出与错误输出 |
| 读写或查找单个 UTF-8 文件 | `vm_read`、`vm_write`、`vm_search`、`vm_apply_patch` | 最多 1 MiB，支持分页、字面搜索和唯一片段替换 |
| 查看最近 50 条命令或按 ID 查结果 | `vm_process`、`vm_status` 加任务 ID | 当前连接的任务列表或远程任务记录 |
| 取回日志或报告 | `vm_pull` | Linux 交换目录下的新文件 |

插件连接已有主机，保留远端工作目录。每次执行都会启动独立的 PowerShell 5.1 进程。Linux 自带工具仍在本地执行。默认通过 SSH 构建和测试。需要运行窗口或输入法测试时，可切换到已登录的 Windows 交互桌面。虚拟机、快照和屏幕查看仍由外部工具管理。

## 安装

### 从当前源码安装

在 Linux 上使用运行 dsh Web 的同一账户和 `DSH_HOME`，进入含有本项目 `package.json` 的目录。以下命令会将源码目录链接到 Web profile，请保留该目录。

```sh
dsh plugin --profile web add "$PWD"
dsh plugin --profile web exec node -p "require('dsh-rustdesk-use/package.json').version"
```

本次修订应输出 `0.2.1-beta.1`。重启对应的 dsh Web 服务，强制刷新网页。左侧栏的 **RustDesk 连接** 应在 **自动化任务** 下方。若未显示，参阅[安装检查](docs/setup.md#检查侧栏入口)。如果使用单独下载的新版 TGZ，将第一条命令中的 `"$PWD"` 换成该 TGZ 的绝对路径。

### 已发布的 0.2.0-beta.1

旧标签 `v0.2.0-beta.1` 的入口叫「Windows 主机」，位于侧栏底部。需要新位置时请使用上面的源码或新版 TGZ。已部署的 Windows 运行器可继续使用。首次部署可从 [GitHub Releases](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.0-beta.1) 下载以下附件和 `SHA256SUMS`。

| 文件 | 放在哪里 |
| --- | --- |
| `dsh-rustdesk-use-0.2.0-beta.1.tgz` | Linux 上运行 dsh Host 的机器 |
| `dsh-rustdesk-use-windows-0.2.0-beta.1.zip` | Windows 测试机。内含运行器脚本，另需 Node.js |

在准备长期保留的目录核验两个文件，然后安装到 Web profile 并重启 dsh。此安装方式会在 profile 中记录本地 TGZ 路径。请保留原文件，方便后续重装。

```sh
sha256sum -c SHA256SUMS
dsh plugin --profile web add ./dsh-rustdesk-use-0.2.0-beta.1.tgz
```

## 连接测试机

1. 按 [部署指南](docs/setup.md) 配好 Windows 测试账户、RustDesk TCP 隧道权限、OpenSSH 服务和 Linux 交换目录。Windows x64 和 ARM64 可在连接时自动部署运行器。
2. 在目标 dsh 工作区中打开对话，选择左侧栏 **RustDesk 连接 → 添加主机**。核对服务器与高级设置，输入设备 ID 和密码后点击 **连接**。
3. 首次连接时，对照目标主机[核实 SHA256 指纹](docs/setup.md#首次确认指纹)，点 **信任并连接**。插件会保存 SSH 主机公钥，后续自动校验。已登记的主机公钥发生变化时会停止连接。
4. 如果现有密钥无法登录且服务器允许密码和公钥认证，按弹窗提示输入 Windows 用户名和密码，点击[配置密钥并连接](docs/setup.md#配置-windows-登录密钥)。之后使用专用密钥登录。插件不保存 Windows 密码，管理员共享授权需要单独确认。
5. SSH 登录后，插件会检查并补齐运行器。要指定安装位置，在 **编辑 → 高级设置 → Windows 运行器目录** 填写例如 `D:\Tools\DshVM`，或留空[自动选择](docs/setup.md#运行器目录和自动部署)。默认由 Linux 准备运行时并分块上传。如果 SSH 反复停传，可以在[运行时来源](docs/setup.md#选择运行时来源)中选择「Windows 直接下载」。核对返回的主机名、运行器和工作区后再测试。遇到红色报错时可点击 **查看原因**。

> 用 vm_status 核对目标，用 vm_exec 在远端执行 `[Environment]::OSVersion.VersionString`，告诉我主机名、系统版本和退出码。如果失败就停下来，不要在本地重试。

<details>
<summary>查看公共服务器连接面板</summary>

![公共服务器连接表单，隔离测试环境使用演示数据](docs/images/quick-connect.png)

</details>

## 运行模式

在 **RustDesk 连接 → 运行模式** 选择工作环境。同一工作区中的主聊和侧聊共享选择，模型始终使用同一套工具。

| 模式 | 命令、文件和任务所在账户 | 适合的任务 |
| --- | --- | --- |
| 精简模式 `lite` | SSH 账户 A | 构建、命令行测试、无人登录时运行任务 |
| 完整模式 `full` | 配对的桌面账户 B | 上述工具，以及需要已登录桌面的窗口和输入法测试 |

先用 A 连接。完整模式还需要在同一台机器上用独立普通账户 B 登录，打开[桌面助手](docs/windows.md)。本版停用通过 A 自动准备助手安装文件。按 `P` 并回车，把两分钟内有效的一次性配对码填到面板，选择「配对并切换」。请在配对后核对 `vm_status` 的 `mode`、`user`、`root` 和 `capabilities`。权限以 `access.effect` 为准。

窗口测试使用 `vm_exec` 加 `interactive=true`，需要解锁且按区外操作授权。两种模式都不提供独立的屏幕、鼠标和键盘控制工具。完整模式配对中断会暂停操作，用户可重新配对或确认切回精简模式。切换保留权限选项，清除完整授权及最近任务列表。两个账户的文件和任务记录分别保留。

## 远程操作权限

连接后，打开 **RustDesk 连接 → 远程操作权限**。同一 dsh 工作区的现有对话、新对话和可调用工具的侧聊共享本次连接的权限设置。建议把 dsh 会话设为「工作区内修改」，再选 **工作区操作**。在支持写入沙箱的环境中，在 Windows 工作区内执行测试、查询任务、与本地工作区传输文件无需逐次审批。区外写入要单独申请。精简模式首次执行受限命令时自动部署沙箱。完整模式要求 B 预先备好[沙箱组件](docs/windows.md#完整模式下的工作区写入沙箱)，缺失时仍能用文件工具，受限命令会停止。沙箱允许私有临时目录，不隔离读取和联网。

`never` 不会弹出审批。在「完全权限」的主对话里，可以使用「工作区操作」并拒绝区外操作，或选「跟随会话 → 授权本次连接」明确允许本次连接使用登录账户的完整权限。同区只需授权一次，切换或关闭对话不会撤销。撤销、切换远程操作模式或断开连接后，旧授权立即失效。各对话仍受自身 dsh 权限约束。详见[权限与传输范围](docs/setup.md#远程操作权限)。

## 连接方式与限制

同一工作区中支持调用工具的对话和侧聊共享连接。切换到其他工作区时，原连接保留，其他工作区需要单独连接。点「断开」会影响当前工作区中的所有对话。详见[工作区和断开](docs/setup.md#5-工作区和断开)。

- **自动模式**支持 Linux x64 和 ARM64。首次使用从 GitHub 下载并校验第三方 [rdcli v0.2.0](https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.2.0)。设备密码通过子进程环境变量传入。公共服务器可能要求已登录的 RustDesk 账户。
- **手动模式**使用 RustDesk 客户端建立 TCP 隧道。只保存主机设置，展开「手动隧道」即可使用已有映射，无需给插件输入设备密码。
- **文件和任务**每次传输一个文件，最大 64 MiB。命令默认超时 120 秒，上限 900 秒。每路输出保留末尾 24 KiB。需要完整输出时，请写文件后下载。
- **适用范围**声明的 dsh 版本下限是 `0.2.2-rc.5`。使用隔离 Web 环境检查过 `0.2.2-rc.5` 和 `0.3.0-rc.3`，定制分支仍需实机确认。插件和运行器要求 Node.js 22 或更新，开发验证使用 Node.js 24。

不受沙箱限制的 PowerShell 拥有 Windows 账户的全部权限。请勿连接存有生产凭据的机器。了解 [密码和输出的处理方式](SECURITY.md) 以及 [外部依赖](THIRD_PARTY.md)。

## 反馈和许可

请在 [Issues](https://github.com/ulooln/dsh-rustdesk-use/issues) 提供脱敏后的版本、复现步骤和实际结果。安全问题请按 [安全说明](SECURITY.md) 私下报告。

[MIT](LICENSE) · ulooln · [更新记录](CHANGELOG.md) · [重新打包](docs/releasing.md)

本项目为独立社区插件。

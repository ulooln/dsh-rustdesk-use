<p align="center"><img src="icon.svg" width="76" height="76" alt="DSH RustDesk Use"></p>

# DSH RustDesk Use

[English](README.en.md) · [旧版 beta.1 下载](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.0-beta.1) · [部署与连接](docs/setup.md) · [测试步骤](docs/testing.md) · [安全说明](SECURITY.md)

在 Linux 上用 DeepSeek Harness 开发，把需要原生 Windows 的构建和测试交给另一台机器。同一 dsh 工作区只需连接一次，就能在不同对话中传输程序、运行测试和取回报告。

> **开发版 0.2.0-beta.19 · 实验性插件**
>
> 适合在专用 Windows 测试机或可还原的虚拟机上试用。自动隧道还没有完成真实 Linux 到 Windows 的端到端验证。项目按需维护，暂不承诺持续更新、性能优化或长期兼容。

![dsh 左侧栏的 RustDesk 连接面板，演示自建服务器设置](docs/images/sidebar.png)

## 一轮测试如何进行

| 在对话里做什么 | 工具 | 结果 |
| --- | --- | --- |
| 核对当前主机和工作区 | `vm_status` | 上次验证的主机名、Windows 版本和工作目录 |
| 传入构建产物或源码压缩包 | `vm_push` | 远端文件路径、大小与 SHA-256 |
| 执行原生 Windows 命令 | `vm_exec` | 任务 ID、退出码、标准输出与错误输出 |
| 查上一次执行记录 | `vm_status` 加任务 ID | 已知任务状态，便于断线后核对 |
| 取回日志或报告 | `vm_pull` | Linux 交换目录下的新文件 |

插件连接已有主机，保留远端工作目录。每次执行都会启动独立的 PowerShell 5.1 进程。Linux 自带工具仍在本地执行。默认通过 SSH 构建和测试。需要运行窗口或输入法测试时，可切换到已登录的 Windows 交互桌面。虚拟机、快照和屏幕查看仍由外部工具管理。

## 安装

### 从当前源码安装

在 Linux 上使用运行 dsh Web 的同一账户和 `DSH_HOME`，进入含有本项目 `package.json` 的目录。以下命令会将源码目录链接到 Web profile，请保留该目录。

```sh
dsh plugin --profile web add "$PWD"
dsh plugin --profile web exec node -p "require('dsh-rustdesk-use/package.json').version"
```

本次修订应输出 `0.2.0-beta.19`。重启对应的 dsh Web 服务，强制刷新网页。左侧栏的 **RustDesk 连接** 应在 **自动化任务** 下方。若未显示，参阅[安装检查](docs/setup.md#检查侧栏入口)。如果使用单独下载的新版 TGZ，将第一条命令中的 `"$PWD"` 换成该 TGZ 的绝对路径。

### 已发布的 beta.1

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

## 交互桌面测试

保留 SSH 账户 A，在同一台 Windows 上用另一个普通账户 B 登录桌面。连接成功后，插件默认通过 SSH 准备助手安装文件。首次使用，在 **RustDesk 连接 → 执行环境 → 交互桌面** 点击 **复制启动路径**。在 B 的桌面按 `Win + R`，粘贴路径并回车，核对后输入 `YES`。助手立即打开，以后随 B 登录启动。无需手动传输 ZIP 或提供 B 的密码。已经安装过助手可以直接配对。仅用 SSH 时可在主机高级设置关闭「连接时自动准备桌面助手」。

每次用 A 连接后，在 B 的助手窗口输入 `P` 并回车。在 **RustDesk 连接 → 执行环境 → 交互桌面** 填入两分钟有效的配对码，点击 **配对并切换**。核对账户和会话号，再把测试文件上传到 B 的工作目录。切换会清除完整授权。配对中断后不会改用 SSH 重试。详见[双账户配置](docs/setup.md#交互桌面测试)。

桌面命令可操作 B 的界面，按沙箱外操作处理。`ask` 下每次需要批准。使用「完全权限 + never」时需在配对后手动授权本次连接。

## 远程操作权限

连接后，打开 **RustDesk 连接 → 远程操作权限**。同一 dsh 工作区的现有对话、新对话和可调用工具的侧聊共享本次连接的权限设置。建议把 dsh 会话设为「工作区内修改」，再选 **工作区操作**。在默认 SSH 模式下，在 Windows 工作区内执行测试、查询任务、与本地工作区传输文件无需逐次审批。区外写入要单独申请。首次运行自动部署 dsh Windows 写入沙箱。它允许私有临时目录，不隔离读取和联网。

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

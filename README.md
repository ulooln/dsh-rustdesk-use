<p align="center"><img src="icon.svg" width="72" height="72" alt="DSH RustDesk Use"></p>

# DSH RustDesk Use

[English](README.en.md) · [部署指南](docs/setup.md) · [Windows 助手](docs/windows.md) · [验证清单](docs/testing.md) · [更新记录](CHANGELOG.md)

在 Linux 上用 DeepSeek Harness 开发，把构建、程序运行和兼容性测试交给原生 Windows。连接一次后，主聊可以上传程序，侧聊可以运行测试，任一有权限的同工作区对话都能取回报告。

**当前源码版本 `0.2.1-beta.2`**。建议在专用测试机或可还原快照的虚拟机上试用。此版本通过源码分发，安装和更新助手都可以从插件面板开始。

## 选择运行模式

| | 精简模式 | 完整模式 |
| --- | --- | --- |
| 适合 | 编译、命令行测试、无人值守任务 | 还需要窗口、编辑控件或输入法的测试 |
| Windows 账户 | SSH 账户 A | 同机已登录的另一个普通桌面账户 B |
| 需要准备 | SSH 运行器，首次连接自动检查并补齐 | 保留 SSH 连接，另外打开助手并配对 |
| 无人登录桌面 | 可以执行 | 需要 B 登录 |
| 锁屏 | 可以执行 | 新版助手已配对且会话仍连接时，可运行普通命令 |
| 工作区写入沙箱 | 首次受限执行时部署 | 需在 B 本地准备 [Koffi 组件](docs/windows.md#完整模式下的工作区写入沙箱) |

**两种模式共用同一套工具。** 切换时，命令、文件和任务查询一起切到账户对应的目录。文件不会迁移。完整模式断开后，新操作暂停，直到重新配对或手动确认切回精简模式。

![完整模式配对前的面板，演示账户和设备 ID](docs/images/helper.png)

蓝色按钮表示正在选择的模式，右上角「当前」显示仍在使用的账户。上图中已点选完整模式，配对成功前仍使用 SSH 账户。取消会恢复原来的高亮。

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
2. **打开一个工作区。** 选择 **RustDesk 连接 → 添加主机**。输入设备 ID、设备密码和 Windows 用户名。使用自建服务器时填入对应的服务器地址和公钥。点击 **连接** 自动建立映射，也可使用已有的[手动隧道](docs/setup.md#4-选择服务器与连接方式)。
3. **核对身份。** 首次连接时对照目标主机[核实 SSH 指纹](docs/setup.md#首次确认指纹)。确认后插件保存主机公钥。如果需要配置登录密钥，按弹窗提示输入 Windows 账户和密码。设备密码与 Windows 密码用途不同，均不要发到聊天中。
4. **等待运行器就绪。** 面板会显示隧道、SSH、检查、部署和启动进度。可在 **编辑 → 高级设置** 中指定目录或改用 Windows 直接下载 Node.js。遇到错误可点击 **查看原因** 展开脱敏日志。
5. **选择远程操作权限。** 推荐使用 dsh 的「工作区内修改」并在插件中选择「工作区操作」。先跑一条无副作用的命令确认目标。

下面是一条可以直接发给模型的测试请求。

> 用 vm_status 核对 Windows 主机、当前账户和工作区。用 vm_exec 在远端运行 Get-Date，告诉我退出码。如果没有连接就停下来，不要在本地重试。

## 安装或更新桌面助手

只跑命令行可以跳过这一步。在 **RustDesk 连接 → 运行模式 → 完整模式** 展开桌面助手。面板提供与当前插件配套的 ZIP，已配对的新版助手会报告运行版本。

| 面板操作 | 用途 |
| --- | --- |
| 下载到本机 | 浏览器校验并保存 ZIP。可在能访问 dsh 的 Windows 浏览器中直接获取 |
| 复制下载链接 | 使用非本机地址的 HTTPS 面板时可用。桌面账户可在能访问同一 dsh 站点的浏览器打开，5 分钟内限用一次 |
| 发送到 Windows | 已获工作区写入权限时，把 ZIP 发到面板显示的当前账户目录。相同内容可复用，不覆盖冲突文件 |

更新前在旧助手输入 `Q` 退出。在 B 自己的目录中核对 ZIP 的 SHA-256，完整解压后打开 `Install-Desktop.cmd`，确认版本和路径，输入 `YES`。安装器会为 B 启用可见的登录启动。若 B 无权读取 A 的目录，请使用下载链接或本机下载，无需修改账户权限。

每次连接时，在 B 的助手中输入 `P` 并回车，把两分钟内有效的配对码填入面板，点击 **配对并切换**。窗口测试用 `vm_exec` 并设置 `interactive=true`，需要解锁桌面和区外操作权限。查看屏幕或手动控制键鼠仍请使用 RustDesk 客户端。[安装、更新与退出](docs/windows.md)

## 权限和工具

运行模式决定使用哪个账户，远程操作权限决定该对话可以做什么。权限选项和本次连接的授权由同一工作区共享，包括支持工具调用的侧聊。每个对话仍受自身 dsh 权限限制。

- **工作区操作**允许在工作区内直接操作。沙箱限制写入和删除，允许私有临时目录，不限制读取和联网。缺少沙箱时受限命令会停止，工作区文件工具仍可用。
- **跟随会话**和**逐次确认**按 dsh 的审批能力处理。`never` 无法弹出逐次审批。在「完全权限 + never」主对话中，可通过「跟随会话 → 授权本次连接」允许同工作区的完全权限对话以当前 Windows 账户运行命令。
- **只读**仅允许无参数 `vm_status`。切换账户会清除完整授权和最近任务列表。断开连接会撤销整个工作区的授权，已经启动的进程可能继续运行。[权限详情](docs/setup.md#远程操作权限)

| 工具 | 能做什么 |
| --- | --- |
| `vm_status` | 查看模式、账户、工作目录、能力和实际权限。传入任务 ID 可查询远端记录 |
| `vm_exec` | 启动独立 PowerShell，返回任务 ID、退出码和输出。默认 120 秒，最多 900 秒 |
| `vm_process` | 列出本次连接当前账户最近 50 个插件任务，或按 ID 查结果 |
| `vm_read`、`vm_search` | 分页读取或在一个 UTF-8 文件内按字面搜索，最大 1 MiB |
| `vm_write`、`vm_apply_patch` | 新建、按摘要覆盖或替换唯一匹配的原文 |
| `vm_push`、`vm_pull` | 传输单个文件，最大 64 MiB。用 `localBase=workspace` 指定本地工作区 |

远端文件默认保存在各自的 `%USERPROFILE%\DshVM\work\<工作区>`。每路命令输出保留末尾 24 KiB，需要完整日志时请写入文件后取回。

## 兼容性和反馈

自动隧道面向 Linux x64 和 ARM64，首次使用会下载并校验 [rdcli](https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.2.0)。公共服务器可能需要已登录的 RustDesk 账户。dsh 版本下限为 `0.2.2-rc.5`。真实 Linux 到 Windows 的双账户连接和不同定制版仍需实机验证。

请在 [Issues](https://github.com/ulooln/dsh-rustdesk-use/issues) 提供脱敏后的版本、复现步骤和实际结果。安全问题请按[安全说明](SECURITY.md)私下报告。

[MIT](LICENSE) · [第三方依赖](THIRD_PARTY.md) · [本地打包](docs/releasing.md) · 独立社区插件，作者 ulooln

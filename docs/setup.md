# 部署与连接

[回到项目首页](../README.md) · [验证方法](testing.md) · [安全说明](../SECURITY.md)

下面用 `win11` 作为主机别名，以 `dshtest` 普通用户登录。建议先用获准的测试虚拟机。选择一个独立目录，避免将主目录、密钥目录或含有凭据的整个项目作为交换目录。

```text
Linux · DeepSeek Harness                            Windows · 测试机
vm_* → OpenSSH → 127.0.0.1:22011 ── RustDesk TCP ──→ 127.0.0.1:22
                                                     sshd → Node.js 运行器 → PowerShell
```

RustDesk 提供传输通道，SSH 核验机器和 Windows 用户身份。**设备密码、服务器公钥、SSH 登录私钥和 SSH 主机公钥各有用途**，请勿混填。

## 1. 准备 Windows

1. 安装 RustDesk，在测试机上允许 TCP 隧道，并按你的远控策略保留必要授权。若使用自建服务，核对双方的 ID 服务器和对应公钥。
2. 按 [Microsoft OpenSSH 安装指南](https://learn.microsoft.com/zh-cn/windows-server/administration/openssh/openssh_install_firstuse) 启动 SSH 服务。隧道转发至本机的 `127.0.0.1:22`，不需要把 22 暴露到公网。在专用 VM 上可以评估仅监听回环地址，调整前确认不会影响现有管理连接。
3. 建立普通测试账户。将下节生成的 Linux 用户公钥内容写入此账户的 `%USERPROFILE%\.ssh\authorized_keys`，遵循 [Windows 公钥管理说明](https://learn.microsoft.com/zh-cn/windows-server/administration/openssh/openssh_keymanagement) 配置访问权限。不要复制私钥。
4. 解压 `dsh-rustdesk-use-windows-0.2.0-beta.1.zip`。准备与 Windows 架构匹配的 [Node.js](https://nodejs.org/en/download) 22 或 24，把以下三个文件放在固定路径。由管理员维护该目录，测试账户仅需读取和执行权限。无需添加开机启动项。

```text
C:\DshVM\
├── node.exe
├── runner.mjs
└── wire.mjs
```

5. 在可信的 Windows 控制台查看 SSH 主机公钥及指纹。只取下列 `.pub` 文件的内容，交给 Linux 端核验。

```powershell
Get-Content "$env:ProgramData\ssh\ssh_host_ed25519_key.pub"
ssh-keygen -lf "$env:ProgramData\ssh\ssh_host_ed25519_key.pub"
& C:\DshVM\node.exe --version
```

## 2. 准备 Linux

使用运行 dsh Host 的系统账户。需要 OpenSSH 客户端和 Node.js 22 或更高版本。以下命令只在未准备专用密钥时使用，已有密钥请沿用或另选文件名。

```sh
mkdir -p "$HOME/.ssh" "$HOME/vm-exchange"
ssh-keygen -t ed25519 -f "$HOME/.ssh/dsh_vm" -C dsh-vm
```

- 将 `~/.ssh/dsh_vm.pub` 的内容提供给上一步 Windows 账户。若私钥有口令，请预先加载至该 dsh 进程可访问的 SSH Agent。
- 将单独核实过的 Windows 主机公钥以 **dsh-vm-加主机别名** 的形式登记到 `~/.ssh/known_hosts`。下方仅展示格式，请把示例中的公钥部分替换成真实值。不要将 SSH 指纹或 RustDesk 服务器公钥写入该行。

```text
dsh-vm-win11 ssh-ed25519 <已核验的Windows主机公钥Base64部分>
```

插件明确启用严格的 [HostKeyAlias](https://man.openbsd.org/ssh_config#HostKeyAlias) 核对，SSH 参数使用 `-F none`，不读取个人 SSH 配置文件中的别名规则。留空主机别名会生成 `win-<小写设备ID>`。例如设备 ID 为 `123456789`，对应的 SSH 主机别名是 `dsh-vm-win-123456789`。为了减少混淆，首次建议显式填 `win11`。

## 3. 安装插件

将两个 Release 附件和校验文件放在同一个目录。先验证 SHA-256，再从本地安装插件包。dsh 会在 profile 里记录 TGZ 的文件路径，建议安装前选好固定目录，安装后保留 TGZ 以便重装。

```sh
sha256sum -c SHA256SUMS
dsh plugin --profile web add ./dsh-rustdesk-use-0.2.0-beta.1.tgz
```

重启相应的 dsh 实例。在 Web 界面打开已有对话，点击左侧栏 **自动化任务** 下方的 **RustDesk 连接**。其他 profile 请替换命令中的 `web` 并先核对是否有侧栏、工具和审批服务。

若此前使用内部 `0.2.0` 包，请先停用旧插件，或使用独立的测试 profile。两个包都会注册相同的 `vm_*` 工具。新包使用独立的 `rustdesk-use` 配置目录，不会自动导入旧主机清单。可在侧栏重新添加主机，Windows 部署路径和 SSH 主机别名保持不变。

## 4. 选择服务器与连接方式

| 模式 | 自动连接 | 通过桌面客户端手动连接 |
| --- | --- | --- |
| 官方公共 | 使用 rdcli 的公共服务路径，主控端可能需要已登录的 RustDesk 账户 | `ID@public` |
| 自建服务器 | hbbs 域名或 IPv4、可选端口和服务器的 `id_ed25519.pub` 公钥。省略端口时使用 21116 | `ID@服务器?key=公钥` |
| 跟随客户端 | 读取主控端 RustDesk 的自建 ID 服务器和公钥。读取失败时请明确选择公共或自建 | 采用本机 RustDesk 的当前设置 |

**自动连接**。在 Linux x64 或 ARM64 主控端，打开「RustDesk 连接 → 添加主机」。输入 ID、别名和设备密码，在「高级设置」核对端口、Windows 用户、私钥路径、交换目录。默认尝试从 22011 起分配尚未在配置中使用的端口，实际被占用时请更换。点「连接」后要等 Windows 主机名、系统版本和工作区返回。新主机首次进入 `default` 工作区。后续可指定其他工作区名。

- 输入密码时请用 localhost 或 HTTPS，并阅读 [安全说明](../SECURITY.md)。首次连接会下载并验证 rdcli 0.2.0。若 Linux 环境无法访问 GitHub，可按 [外部组件清单](../THIRD_PARTY.md) 离线核验后，在插件数据目录下放置 `bin/rdcli-0.2.0-linux-amd64` 或 `bin/rdcli-0.2.0-linux-arm64`，仅允许 dsh 所在用户执行。
- 自动模式不收集额外账户令牌或两步验证码。需要人工批准、两步验证、单独的 Relay 或 API 配置时，请优先用桌面客户端手动处理。

**手动连接**。只点「保存主机」。在详情中展开「手动隧道」，使用「打开隧道」或「复制连接 ID」在 RustDesk 内建立本机端口到 Windows `127.0.0.1:22` 的映射。保持客户端窗口开启，再点「连接已有隧道」。此模式无需向插件提供设备密码。RustDesk 客户端与 dsh Host 必须能访问同一回环地址，容器环境尤其要注意网络命名空间。参见 [RustDesk TCP 隧道说明](https://github.com/rustdesk/rustdesk/wiki/FAQ/)。

## 5. 工作区和断开

- 主机清单默认位于 `$DSH_HOME/rustdesk-use/targets.json`，未设置时为 `~/.dsh/rustdesk-use/targets.json`。模板见 [targets.example.json](../targets.example.json)。编辑或移除主机会解除使用该配置的对话绑定。
- 主机别名和工作区名长度为 1–48 个字符，用小写字母或数字开头，其余可含短横线和下划线。不同对话要避免相互覆盖，请分配不同工作区和端口。连接只绑定当前对话，重启 dsh 后需重新连接。
- 「断开」结束自动隧道。手动隧道需在 RustDesk 关闭。任务和文件保留在登录用户的 `%USERPROFILE%\DshVM\work\<工作区>`。远端进程可能仍在运行。
- 停用时先断开对话，再执行 `dsh plugin --profile web remove dsh-rustdesk-use` 并重启该实例。卸载不会主动删除主机配置、下载缓存、用户密钥或远端文件。确认不再使用后再由管理员处理。

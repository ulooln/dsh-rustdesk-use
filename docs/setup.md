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
3. 建立有密码的普通本地测试账户。自动配置需要该账户允许 SSH 密码登录和公钥登录。管理员组默认使用共享授权文件，写入前需要[单独确认](#管理员账户确认)。若策略只允许密钥登录，请沿用已授权的私钥，或由管理员按 [Windows 公钥管理说明](https://learn.microsoft.com/zh-cn/windows-server/administration/openssh/openssh_keymanagement) 部署用户公钥。
4. 确认登录账户能运行 Windows PowerShell 5.1，并能写入选定的运行器目录。Windows x64 和 ARM64 无需预装 Node.js 或脚本。
5. 首次连接时，在可信的 Windows 控制台查看 SSH 主机指纹。以下命令适用于 ED25519。若弹窗显示 RSA 或 ECDSA，展开「如何在 Windows 上核对？」查看对应命令。

```powershell
ssh-keygen -lf "$env:ProgramData\ssh\ssh_host_ed25519_key.pub" -E sha256
```

### 运行器目录和自动部署

在 **RustDesk 连接 → 编辑 → 高级设置 → Windows 运行器目录** 设置每台主机的安装位置。新建主机时也可以展开高级设置。

- **留空**时优先使用已有的 `%USERPROFILE%\DshVM\runtime`。如果该目录不存在，且旧版 `C:\DshVM` 有完整的三个文件，插件会核验后复用。新安装使用前者，普通账户通常可写。
- **指定目录**时填写本地绝对路径，例如 `D:\测试 工具\DshVM`。请选择仅受信账户可写的专用目录，避免链接、共享网络路径和盘符根目录。不展开环境变量。修改位置后重新连接，旧文件会保留，工作区仍在 `%USERPROFILE%\DshVM\work`。
- 自动连接与「连接已有隧道」均会在 SSH 身份验证后检查 `node.exe`、`runner.mjs` 和 `wire.mjs`。只有缺少 `node.exe` 时才会使用选定的运行时来源。两个脚本始终通过 SSH 补传。文件先在同一目录核验 SHA-256，再移动到最终位置。
- 若内容冲突，插件保留原文件并停止。换一个空目录或核对原文件后再连接。中断后重连将复查已完成的文件。插件不注册开机服务，不修改系统 PATH。手动预装可使用与插件相同的脚本和对应架构的官方 Node.js 22 或 24，非固定摘要的运行时需通过 Windows 的 OpenJS 签名检查。
- **离线缓存**可在 Linux 端将[对应版本和架构](../THIRD_PARTY.md)的官方二进制文件放在插件数据目录 `bin/node-v24.22.1-win-x64.exe` 或 `bin/node-v24.22.1-win-arm64.exe`。默认目录为 `~/.dsh/rustdesk-use`。缓存仍会校验，Windows 无需下载运行时。

### 选择运行时来源

在 **RustDesk 连接 → 编辑 → 高级设置 → 运行时来源** 选择并保存，重新连接后生效。

- **SSH 上传**是默认选项。Linux 端准备已校验的运行时，每块 32 KiB，压缩后通过同一个 SSH 会话传输。Windows 逐块写入 `.dsh-node-<摘要前缀>.part`，关闭文件后确认。接收端就绪后，连续 30 秒没有新确认会中断本次上传。插件最多自动复查一次，核对已传长度和 SHA-256 后续传。如果旧版上传经短暂等待后仍占用原文件，插件改用同目录中的 `.alt.part` 备用文件。两个文件都被占用时停止写入。
- **Windows 直接下载**适合测试机能访问 nodejs.org、通过隧道上传反复停住的情况。Windows 通过 HTTPS 下载固定版本和架构的官方 `node.exe`，单独保存在 `.dsh-download-<摘要前缀>.part`，不会打开 SSH 上传文件。单次读取超时或下载中断后，插件最多自动重试三次。以后连接同一目录也能继续下载。服务器返回完整文件时会比对已有部分，期间进度可能暂时不变。安装前必须通过完整文件的 SHA-256 校验。

请保留正在使用的暂存文件。beta.13 在直下失败后会清理当次下载，升级后首次直下可能需要从头开始。插件不会自动切换来源。若提示续传范围异常或校验失败，请检查网络代理，改用 SSH 上传或指定新的空目录重试。

![主机高级设置中的运行器目录和 Windows 直接下载选项](images/runner-dir.png)

### 查看连接进度

点击「连接」或「连接已有隧道」，可以看到隧道、SSH、检查、部署和启动五个阶段，以及从发起连接起经过的时间。已有完整运行器时会跳过部署。首次连接可能还需要在弹窗中确认主机指纹或配置登录密钥。

![运行器上传进度，示例数据](images/connecting.png)

- Linux 或 Windows 下载组件时显示下载方和已下载量。只在已知总大小时显示百分比。SSH 握手和启动等没有固定总量的步骤使用等待动画。
- 上传 `node.exe` 时，进度来自 Windows 已写入的解压后字节数，包含本次续传前已校验的部分。百分比表示当前文件的进度。达到 100% 后仍需完成完整性校验、脚本部署和工作区启动，看到「已验证」后才可以开始测试。
- 连续 15 秒没有新进度时，面板显示等待时长。进度查询暂时失败会自动重试，不会重新发起连接。关闭进度面板会暂停刷新，在同一工作区的其他对话中也能查看进度。首次登录和指纹确认请在发起连接的对话中完成，期间保持面板打开。

## 2. 准备 Linux

使用运行 dsh Host 的系统账户。需要 OpenSSH 客户端（含 `ssh`、`ssh-keyscan` 和 `ssh-keygen`）及 Node.js 22 或更高版本。自动配置登录密钥需要 OpenSSH 支持 `SSH_ASKPASS_REQUIRE=force`。先创建文件交换目录。

```sh
mkdir -p "$HOME/vm-exchange"
```

已有密钥可在高级设置中填写私钥路径。若私钥有口令，请预先加载至该 dsh 进程可访问的 SSH Agent。首次自动配置可保留私钥路径默认值。

### 首次确认指纹

1. 自动连接或连接已有隧道时，如果尚未登记主机公钥，会弹出「确认 SSH 主机指纹」。核对别名、RustDesk ID 和 Windows 控制台显示的完整 SHA256 指纹。
2. 只有指纹一致时才点 **信任并连接**。插件重新核对该隧道中的公钥，将其追加到运行 dsh 的账户的 `~/.ssh/known_hosts`，然后沿用当前隧道继续连接。保存主机公钥后，SSH 仍会单独验证账户登录密钥。
3. 点击 **取消**、按 Esc 或两分钟内没有确认，插件会放弃本次信任并关闭为此启动的自动隧道。手动隧道由 RustDesk 客户端管理。
4. 同一别名下的公钥未变时，下次连接不再弹窗。若提示公钥变化，请先确认设备、系统重装或换钥情况。用 `ssh-keygen -F dsh-vm-win11 -l` 检查对应别名下的记录。插件不会替换已有公钥。

![首次连接的 SSH 指纹确认弹窗，示例数据](images/trust.png)

### 配置 Windows 登录密钥

已确认过主机指纹的用户可以直接重新连接。只要现有密钥能登录，就不会弹出密码框。

1. 若密钥登录被拒绝且 SSH 同时提供密码和公钥认证，插件会弹出「配置 Windows 登录密钥」。核对主机别名和 RustDesk ID，填入普通本地账户名和 Windows 账户密码。请勿使用 Windows Hello PIN 或 RustDesk 设备密码。
2. 点击 **配置密钥并连接**。Linux 主控端会为该主机和账户创建或复用一对专用 Ed25519 密钥。通过当前隧道进行一次密码登录，仅在该用户的 `%USERPROFILE%\.ssh\authorized_keys` 中追加公钥。已有条目会保留。
3. 插件改用密钥验证登录并打开 Windows 工作区。验证通过后保存用户名和专用私钥路径。再次连接仍需建立 RustDesk 隧道，无需重复填写 Windows 密码。
4. 如果公钥已写入而后续验证失败，远端授权可能已生效。检查 Windows 运行器、OpenSSH 日志和该账户的文件权限。取消或超时后需重新发起连接。

![首次配置普通测试账户的登录密钥](images/login.png)

### 管理员账户确认

测试程序确实需要管理员权限时，可以使用管理员账户。检测到 Windows 账户属于管理员组后，插件会先显示红色警告。确认按钮会锁定五秒，期间可以填写 Windows 账户密码。五秒结束后点击 **确认并配置管理员密钥**，公钥会写入 `%ProgramData%\ssh\administrators_authorized_keys`，这是 Windows OpenSSH 对管理员账户使用的共享授权文件。

这条密钥可能让该机器上的其他管理员账户也能使用 SSH 登录。只有在专用测试机上确实需要管理员权限时才继续。取消、按 Esc 或连接中断都不会写入公钥。普通软件测试应使用普通测试账户。

![管理员账户的红色五秒确认警告](images/admin-warning.png)

### 连接失败时自查

点击红色错误消息或「查看原因」，可以看到摘要、可能原因和排查步骤。展开「查看具体错误日志（已脱敏）」可以查看 dsh Host 收到的 rdcli、SSH 和隧道退出日志。日志最多保留最近 6000 个字符，不包含连接密码。按 Esc 或点击「知道了」返回连接设置。若主机指纹已确认但账户登录失败，请核对账户和登录方式，无需删除主机指纹记录。若没有原始日志，说明错误可能发生在隧道进程启动前。

**SSH 退出码 255** 可能来自客户端，也可能是远端命令返回的状态。请先看日志的「阶段」和认证信息。[OpenSSH 密钥交换警告](https://www.openssh.org/pq.html)本身没有说明连接为什么退出。

| 日志 | 如何判断 |
| --- | --- |
| 未收到远端退出状态 | SSH 客户端未获得命令退出码。若提示已通过 SSH 身份验证，优先核对报错阶段和同时段的 Windows OpenSSH 事件 |
| 远端退出码 255 | Windows 命令明确返回了 255。检查该阶段的 PowerShell 错误输出和运行器权限 |
| 上传 node.exe | 进度按 Windows 报告的解压后字节数计算。实际续传位置以重新检查的结果为准 |
| 启动运行器或执行 vm_* | 不会自动重发工作区请求。若命令已经提交，用 `vm_status` 和任务 ID 核对结果，防止重复执行 |

若出现运行器错误，请先检查高级设置中指定的目录和当前账户权限。也可在 **RustDesk 被控的 Windows 电脑** 上用实际测试账户打开 PowerShell 核对。以下示例使用默认用户目录，旧版或自定义安装请替换第一行。

```powershell
$dir = Join-Path $env:USERPROFILE 'DshVM\runtime'
Get-Item -LiteralPath "$dir\node.exe","$dir\runner.mjs","$dir\wire.mjs"
& "$dir\node.exe" --version
```

部署后应看到三个文件和 Node.js 版本号。缺失时重新点「连接」即可补传。连接失败时插件会释放自动隧道的本地端口，事后端口未监听不能用来判断失败原因。

![Windows 找不到运行器路径时的自查弹窗和示例日志](images/diagnosis.png)

插件明确启用严格的 [HostKeyAlias](https://man.openbsd.org/ssh_config#HostKeyAlias) 核对，SSH 参数使用 `-F none`，不读取个人 SSH 配置文件中的别名规则。留空主机别名会生成 `win-<小写设备ID>`。例如设备 ID 为 `123456789`，对应的 SSH 主机别名是 `dsh-vm-win-123456789`。为了减少混淆，首次建议显式填 `win11`。

## 3. 安装插件

在运行 Web 服务的 Linux 账户、容器及 `DSH_HOME` 下操作。使用自定义 profile 时，请把下文的 `web` 换成启动时的名称。选一种方法安装。

- 源码目录安装时，进入本项目中包含 `package.json` 的目录，运行 `dsh plugin --profile web add "$PWD"`。保留此目录。
- 本地安装包可运行下面的命令。建议使用绝对路径，并保留 TGZ 便于重装。使用带校验文件的发布包时，先把两个附件与 `SHA256SUMS` 放在同一个目录，运行 `sha256sum -c SHA256SUMS`。

```sh
dsh plugin --profile web add "$PWD/dsh-rustdesk-use-0.2.0-beta.15.tgz"
```

### 检查侧栏入口

```sh
dsh plugin --profile web list --depth 0 | grep -i rustdesk
dsh plugin --profile web exec node -p "require('dsh-rustdesk-use/package.json').version"
```

第一条命令应列出 `dsh-rustdesk-use`，第二条应输出本次版本 `0.2.0-beta.15`。旧 GitHub 标签 `v0.2.0-beta.1` 仍是底部的「Windows 主机」。如果缺少包或版本不符，请核对 Web 服务实际使用的账户和 profile，再安装指定的源码或 TGZ。

重启对应 Web 服务，强制刷新页面。展开侧栏，在 **自动化任务** 下方点击 **RustDesk 连接**。如果装有 **上下文洞察**，RustDesk 入口应在两者之间。支持布局服务时会在对话上打开弹窗，缺少该服务时在主区域打开。

若版本正确但没有入口，可在浏览器开发者工具的网络面板筛选 `rustdesk-use` 并刷新，检查客户端脚本是否成功加载。提供反馈时只需版本号、请求状态和脱敏的报错，切勿发送完整地址、认证信息或密码。

若此前使用内部 `0.2.0` 包，请先停用旧插件，或使用独立的测试 profile。两个包都会注册相同的 `vm_*` 工具。新包使用独立的 `rustdesk-use` 配置目录，不会自动导入旧主机清单。可在侧栏重新添加主机，核对 Windows 运行器目录和 SSH 主机别名。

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

- **dsh 工作区**决定连接归属。侧栏显示工作区名称和本机目录。每个工作区最多绑定一台主机，切换对话或工作区保留原连接。重启 dsh 后需重新连接。
- **主聊和侧聊**在同一工作区共享连接、进度、最后验证时间及最近任务 ID。可以在主聊用 `vm_push` 上传，再在另一个允许使用工具的对话里用 `vm_exec` 测试。并行测试请分别记录任务 ID。只读侧聊无法执行工具。
- 插件优先采用 dsh 登记的工作区 ID。未登记的侧聊通过 dsh 会话创建目录匹配工作区。没有独立目录的 dsh 子代理可沿父会话查找。无法确定归属时，请在已注册的工作区内打开对话。同名工作区不会合并。
- **Windows 工作区名**决定远端文件位置，默认是 `default`。任务和文件保留在登录用户的 `%USERPROFILE%\DshVM\work\<工作区>`。如需隔离文件，请指定不同的 Windows 工作区名和本地交换目录。主机别名和 Windows 工作区名均为 1–48 个字符，用小写字母或数字开头，其余可含短横线和下划线。
- **主机清单**由同一个 dsh 实例共享，默认位于 `$DSH_HOME/rustdesk-use/targets.json`，未设置时为 `~/.dsh/rustdesk-use/targets.json`。模板见 [targets.example.json](../targets.example.json)。编辑或移除主机会解除本工作区的相应绑定。若其他工作区正在使用该主机，需先在相应工作区断开。并行自动连接需要不同的本地端口。
- **断开**会解除本工作区所有对话的绑定并结束自动隧道。手动隧道需在 RustDesk 中关闭。远端进程可能仍在运行。停用时先断开连接，再执行 `dsh plugin --profile web remove dsh-rustdesk-use` 并重启该实例。卸载会保留主机配置、下载缓存、用户密钥和远端文件。

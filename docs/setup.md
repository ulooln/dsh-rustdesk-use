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
2. 点击 **配置密钥并连接**。Linux 主控端会为该主机和账户创建或复用一对专用 Ed25519 密钥。通过当前隧道进行一次密码登录。插件检查该用户 `%USERPROFILE%\.ssh\authorized_keys` 的访问权限，保留原有条目并按需追加公钥。遇到额外授权会先等待确认。
3. 插件改用密钥验证登录并打开 Windows 工作区。验证通过后保存用户名和专用私钥路径。再次连接仍需建立 RustDesk 隧道，无需重复填写 Windows 密码。
4. 如果公钥已写入而后续验证失败，远端授权可能已生效。检查 Windows 运行器、OpenSSH 日志和该账户的文件权限。取消或超时后需重新发起连接。

![首次配置普通测试账户的登录密钥](images/login.png)

### 修复公钥文件权限

连接时如果普通账户的公钥登录被拒绝，按上面的步骤用 Windows 账户密码登录一次。若已连接后在查询任务时才收到 SSH 认证失败提示，先断开再连接。插件不会重放原来的测试命令。

![SSH 公钥文件权限冲突确认框，示例主机及账户](images/repair-keys.png)

- 核对主机、SSH 账户、公钥文件和将移除的账户或组。仅当这些账户确实不应访问该文件时，点击 **修复权限并重新连接**。如果需要保留其中的授权，请取消并联系管理员。
- 修复仅影响当前普通账户的 `authorized_keys`。保留当前用户、SYSTEM 和本机管理员组的授权以及所有拒绝规则。如果冲突权限来自父目录，只对这个文件停止继承，保留其余规则。父目录、运行器和桌面账户的其他文件不变。
- 插件首先只读打开已有文件。普通账户的权限正确且公钥已存在时，直接用密钥验证登录。缺少文件时只新建，不覆盖同时创建的文件。缺少公钥时先复核文件和权限，再追加一次。
- **检查**。插件通过 SSH 运行只读检查。Windows 进程关闭文件并退出后，dsh 才会显示权限清单。若文件不存在，插件用独立命令新建空文件，检查继承的权限后再决定是否需要确认。
- **修复**。请在两分钟内点「修复权限并重新连接」。dsh 复用本次 SSH 登录，另起一条命令核对账户、路径、公钥、文件标识、内容、所有者和权限。任何一项变化都会使本次确认失效。
- 只读检查允许其他进程持有写入句柄。实际修改时需要独占写入权。打开已有文件遇到共享或锁定冲突时，每次最多重试 5 次，累计等待最多 4.2 秒。若仍被占用，请在 Windows 资源监视器的「CPU → 关联的句柄」中搜索 `authorized_keys`，核对所属账户、文件路径和进程。升级不会结束旧版本启动的进程。
- Linux 主控端需要支持连接复用的 OpenSSH 和可写的 `/tmp`。若出现「SSH 登录连接已失效」，请核对主控端和隧道后重新连接。插件不会另建密码连接来重试修复。
- 每条 Windows 命令仍有三分钟的独立退出时限。若日志显示退出码 124，请核对最后执行的阶段和已完成的修改，再重新连接。
- 原始密码不会保存或再次提交。只有发起连接的对话可以确认，取消或两分钟未确认会关闭本次连接。确认期间权限发生变化、文件是链接、所有者异常或无权修改时，请在 Windows 核对后再连接。
- 若遇到「SSH 公钥权限修复未确认」，展开「查看具体错误日志（已脱敏）」。先读「阶段」和「原因」，再看 SSH 退出码和完成回执。若已显示「权限写入后已回读核对成功」，但后续步骤断开，可先重新连接验证密钥。缺少完成回执时请先核对 Windows 文件权限，不要反复修改。
- 确认后重新检查权限并使用公钥重新登录。登录验证失败时不会绑定工作区。已完成的权限修改和公钥写入会保留。SSH 服务器禁用密码认证时，需由管理员在目标机上核对权限。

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
dsh plugin --profile web add "$PWD/dsh-rustdesk-use-0.2.2-beta.3.tgz"
```

### 检查侧栏入口

```sh
dsh plugin --profile web list --depth 0 | grep -i rustdesk
dsh plugin --profile web exec node -p "require('dsh-rustdesk-use/package.json').version"
```

第一条命令应列出 `dsh-rustdesk-use`，第二条应输出本次版本 `0.2.2-beta.3`。旧 GitHub 标签 `v0.2.0-beta.1` 仍是底部的「Windows 主机」。如果缺少包或版本不符，请核对 Web 服务实际使用的账户和 profile，再安装指定的源码或 TGZ。

重启对应 Web 服务，强制刷新页面。展开侧栏，在 **自动化任务** 下方点击 **RustDesk 连接**。如果装有 **上下文洞察**，RustDesk 入口应在两者之间。支持布局服务时会在对话上打开弹窗，缺少该服务时在主区域打开。

若版本正确但没有入口，可在浏览器开发者工具的网络面板筛选 `rustdesk-use` 并刷新，检查客户端脚本是否成功加载。提供反馈时只需版本号、请求状态和脱敏的报错，切勿发送完整地址、认证信息或密码。

若此前使用内部 `0.2.0` 包，请先停用旧插件，或使用独立的测试 profile。两个包都会注册相同的 `vm_*` 工具。新包使用独立的 `rustdesk-use` 配置目录，不会自动导入旧主机清单。可在侧栏重新添加主机，核对 Windows 运行器目录和 SSH 主机别名。

## 4. 选择服务器与连接方式

| 模式 | 自动连接 | 通过桌面客户端手动连接 |
| --- | --- | --- |
| 官方公共 | 使用 rdcli 的公共服务路径，主控端可能需要已登录的 RustDesk 账户 | `ID@public` |
| 自建服务器 | hbbs 域名或 IPv4、可选端口和服务器的 `id_ed25519.pub` 公钥。省略端口时使用 21116 | `ID@服务器?key=公钥` |
| 跟随客户端 | 读取主控端 RustDesk 的自建 ID 服务器和公钥。读取失败时请明确选择公共或自建 | 采用本机 RustDesk 的当前设置 |

**自动连接**。在 Linux x64 或 ARM64 主控端，打开「RustDesk 连接 → 添加主机」。输入 ID、别名、设备密码和 SSH 登录账户，在「高级设置」核对端口、私钥路径、交换目录。默认尝试从 22011 起分配尚未在配置中使用的端口，实际被占用时请更换。点「连接」后要等 Windows 主机名、系统版本和工作区返回。新主机首次进入 `default` 工作区。后续可指定其他工作区名。

- 输入密码时请用 localhost 或 HTTPS，并阅读 [安全说明](../SECURITY.md)。首次连接会下载并验证 rdcli 0.2.0。若 Linux 环境无法访问 GitHub，可按 [外部组件清单](../THIRD_PARTY.md) 离线核验后，在插件数据目录下放置 `bin/rdcli-0.2.0-linux-amd64` 或 `bin/rdcli-0.2.0-linux-arm64`，仅允许 dsh 所在用户执行。
- 自动模式不收集额外账户令牌或两步验证码。需要人工批准、两步验证、单独的 Relay 或 API 配置时，请优先用桌面客户端手动处理。

**手动连接**。只点「保存主机」。在详情中展开「手动隧道」，使用「打开隧道」或「复制连接 ID」在 RustDesk 内建立本机端口到 Windows `127.0.0.1:22` 的映射。保持客户端窗口开启，再点「连接已有隧道」。此模式无需向插件提供设备密码。RustDesk 客户端与 dsh Host 必须能访问同一回环地址，容器环境尤其要注意网络命名空间。参见 [RustDesk TCP 隧道说明](https://github.com/rustdesk/rustdesk/wiki/FAQ/)。

### 运行模式

**SSH 通道**是每次连接的起点。SSH 账户 A 可以在没有用户登录桌面的情况下构建、读写文件和运行命令。**交互桌面通道**保留 SSH 连接并使用账户 B 的桌面助手运行命令、读写文件和测试窗口。**双通道**允许显式使用两条通道。三个选项的 `mode` 分别是 `lite`、`full` 和 `dual`。

1. **选择桌面账户。** A 是 SSH 登录账户，B 是运行桌面助手的账户。两者可以是同一普通账户，也可以分开。用 B 登录同一台测试机的桌面并保持解锁。确认 A 获准使用 [OpenSSH 转发](https://man.openbsd.org/ssh#W) 到该机的 `127.0.0.1:49579`。如果组织限制了 `AllowTcpForwarding` 或 `PermitOpen`，请让管理员核对这一目标。无需对外开放端口，分开使用时无需为 B 配置 SSH。
2. **安装或更新助手。** 连接时默认检查并补齐运行器目录中的助手安装文件。首次使用或旧助手未提示更新时，退出旧助手，选择「交互桌面通道 → 复制安装入口」。在 B 的桌面按 Win + R，粘贴并回车，核对提示后点「确定」。以后助手在解锁且未配对时提示更新。优先通过 Windows OpenSSH 的 SFTP 子系统续传助手 ZIP。SFTP 未完成时由 Windows 从 GitHub 固定提交下载并校验。失败时可查看助手错误日志并点「重试准备助手」。助手从 0.2.2-beta.7 起可在空闲时按 U 并回车独立检查并下载更新。旧版 U 只检查本地目录。默认路径在 A 的个人目录下。分开使用账户时，B 需已有读取权限。可在「高级设置 → Windows 运行器目录」选择 A 可写、B 可读且仅受信用户可写的专用本地目录。只用 SSH 通道可关闭「连接时自动准备桌面助手」。详见 [Windows 安装与更新](windows.md)。
3. **每次连接配对一次。** 用 A 连接。从 HTTPS 或 localhost 打开的 dsh 主对话进入「RustDesk 连接 → 运行模式 → 交互桌面通道」或「双通道」。在 B 的可见助手中输入 `P` 并回车，在两分钟内把一次性配对码填入面板，选择「配对并切换」。请勿把配对码发到聊天中。
4. **核对账户。** 「桌面助手」显示实际桌面账户、会话编号和目录关系。无参数 `vm_status` 的 `sshUser`、`sshRoot` 表示 SSH 登录账户和目录，`user`、`root` 表示当前工具使用的账户和目录。配对后 `desktop.sharedWorkspace` 为真表示两条通道共用文件目录。不同目录之间不会自动复制文件。
5. **只换桌面。** 点击「桌面助手 → 更换桌面 → 断开并更换」。原 SSH 登录保持不变。用目标账户登录桌面并按第 3 步重新配对。断开期间所有对话暂停远程操作。选择「解除配对」并确认可返回 SSH 通道。每次切换都会清除本次完整授权、桌面应用与系统键鼠授权以及最近任务列表。
6. **更换 SSH 登录账户。** 在「主机连接 → SSH 登录账户」点击「更换」。保存时会断开本工作区的主机连接和桌面配对。重新连接时插件会选择新账户对应的专用密钥，按需提示配置。更换账户会保留自定义私钥路径，可在「编辑 → 高级设置」调整。原账户的文件、密钥和公钥授权会保留。

![选择双通道并等待配对，示例数据](images/helper.png)

在「交互桌面通道」与「双通道」之间切换可复用配对。切换时清除授权，保留本次配对的任务列表。双通道意外丢失桌面后，`vm_exec`、默认文件操作和窗口操作暂停。显式 SSH 操作仍可在权限允许时使用。主动更换桌面期间两条通道都暂停。

![同一账户配对后可以看到不同的完整性级别，示例数据](images/accounts.png)

窗口测试使用 `vm_exec` 加 `interactive=true`。它需要已解锁的输入桌面，按区外操作处理。锁屏后，支持 `commandsWhenLocked` 的助手在账户和会话仍相同且连接有效时可运行普通命令。锁屏、会话断开和注销是不同状态。旧助手可能要求每次执行前解锁。已启动的进程可能继续运行。窗口截图和键鼠操作见下文。

## Computer Use

要使用统一虚拟光标，请将插件和 Windows 助手都更新到 `0.2.3-beta.15` 或更新版本。断开旧配对，在 Windows 桌面保持助手运行且解锁。用新版插件重新连接 SSH，等待助手提示更新并确认。重新配对后先检查 `desktop.helperVersion`。如果仍是旧版，请退出旧助手并使用面板提供的安装入口更新。仅刷新 Web 页面无法更新正在运行的 Windows 窗口组件。

1. 更新插件和桌面助手，重新加载 dsh Web，配对后确认 `vm_status` 返回 `mode=full` 或 `mode=dual`，且 `capabilities.computerUse=true`。请使用已解锁的普通测试账户。窗口组件依赖 Windows PowerShell 5.1、.NET Framework 和支持每显示器 DPI 的 Windows 10/11。
2. 在 **完全权限 → 跟随会话** 下，配对后可直接通过 dsh 对话授权应用，无需先开放远程命令。默认授权限当前对话和配对。勾选 **记住对此应用的选择** 后，允许或拒绝仅在同一工作区、主机、桌面账户和程序路径生效。可在 **RustDesk 连接 → 远程操作权限 → Computer Use 应用权限** 移除。系统键鼠仍需单独确认。只读和工作区限制继续生效。工作区模式下需要区外审批，`never` 无法逐次批准。
3. `getCapabilities` 不需要参数。`methods` 为插件实际动作，`native.available` 表示原生通道是否通过握手，`native.permissions` 仅反映组件报告的权限。旧助手返回原有动作并提示更新。`getApps` 列出运行中的普通应用和 `appId`。`getWindows` 带上选定的 `appId`，批准后返回标题和 `windowId`。窗口级操作带这两个 ID。窗口最小化时先用 `show` 还原，查看 `restored`、`foreground` 和实际使用的 `provider`。已还原的窗口返回 `restored=false`。若还需要前台操作，可尝试 `activate`。Windows 可能拒绝切换前台。
4. `screenshot` 只请求目标窗口的图像。从 `0.2.2-beta.5` 起，助手会沿前台目标窗口的可见边缘绘制蓝光。状态框空闲十秒后降低亮度，当前轮次结束后与边框一起淡出。未收到轮次开始事件时，最后一次操作后最多保持 60 秒再淡出。图片作为 dsh 附件发送，模型需支持图片输入。硬件加速或受保护内容可能显示黑屏。窗口截图上限为 16777216 像素和 16 MiB。
5. 默认使用返回图片的像素坐标，左上角为原点。使用像素坐标时，`mouseMove`、`click`、`drag`、`scroll` 均需最近一次截图的 `snapshotId` 和 `x`、`y`。`drag` 还要指定 `toX`、`toY`。`scroll` 的 `lines` 正数向下。截图两分钟后失效。点击、拖动、滚动或输入后重新观察。键盘使用 `pressKey`（如 `ctrl+a`）或 `typeText`（单次最多 1000 个字符）。焦点、窗口大小或遮挡变化时应重新观察，勿直接重放操作。

### 查找、启动和还原应用

先检查 `getCapabilities.methods`。Windows x64 的原生 CUA 可提供前三个动作。没有原生组件时，仍可使用 `getApps`、`getWindows`、`app.show` 和 `show`。

| 目标 | 传给 `vm_computer_use` 的参数 | 如何判断结果 |
| --- | --- | --- |
| 查运行中的应用 | `{"method":"listApps"}` | 返回当前桌面可核验的普通权限应用 |
| 搜索已安装应用 | `{"method":"findApps","query":"WindowsNotepad"}` | 查看名称、`appId` 和 `isRunning`。省略 `query` 可浏览目录 |
| 启动所选应用 | `{"method":"app.launch","appId":"<发现结果中的 ID>"}` | `dispatched` 表示已发出启动请求。识别到应用已运行时返回 `alreadyRunning=true` |
| 还原应用窗口 | `{"method":"app.show","appId":"<运行中的 ID>"}` | 查看 `windowId` 和 `restored`。比较 `wasForeground` 与 `foreground` 可核对还原前后目标是否在前台。已经可见时无需再次还原 |

两个发现动作都支持 `limit`（默认 50，上限 100）和 `offset`。将响应的 `nextOffset` 用作下一次的 `offset`，返回 `null` 时结束。只使用当前配对和对话里发现的条目。页面只包含可用条目，网址、网络路径和无法核验的运行窗口会被过滤。

启动未运行的应用时，请在 dsh 确认启动目标。助手仅按 Windows 的应用目录启动，不能附带参数。程序启动可能改变焦点。若 `windowReady=true`，后续使用回执里的 **新 `appId`**。若为 `false` 或启动结果不确定，稍后调用 `listApps` 核对，避免重发。访问窗口时会按实际程序检查已有授权。

`app.show` 优先选择该应用的前台窗口，其次选择唯一未最小化的窗口或唯一窗口。若返回 `ambiguous_window`，请使用 `getWindows` 选中具体窗口，再通过 `show` 指定 `appId` 和 `windowId`。要恢复某个特定文档时，请直接使用此方式。还原后重新截图或读取控件树。

### 后台消息和系统键鼠

先查 `getCapabilities`。支持后台消息时，`inputDelivery` 为 `window-message`，`windowMessageMethods` 列出可用动作。`systemInputMethods` 列出可选系统输入的动作。`requiresSystemInput` 列出只能使用系统输入的动作。若 `inputDelivery` 为 `explicit-system-only`，请检查助手版本及 `native.reason`。

| 动作 | 省略 `useSystemInput` 或传 `false` | 传 `true` |
| --- | --- | --- |
| `mouseMove`、`click`、`drag`、`pressKey`、`sendKeyEvent`、`toggleMouse` | 向已授权的窗口投递后台消息，需要原生组件 | 系统键鼠，需要单独授权和前台窗口 |
| `scroll`、`typeText`、`paste` | 拒绝执行并提示 `system_input_required` | 系统键鼠，需要单独授权和前台窗口 |

后台点击示例。窗口可以留在后台，最小化时先用 `show` 还原。操作后用新截图或控件树核对结果。

```json
{"method":"click","appId":"<应用 ID>","windowId":"<窗口 ID>","snapshotId":"<最新截图 ID>","x":78,"y":52}
```

后台消息不会申请切换前台，应用自身可能弹窗或改变焦点。部分 UWP、WPF、WinUI 控件会忽略窗口消息，组合键也可能因窗口框架而异。`dispatched=true` 仅表示已派发。失败后不会自动重发或切换到系统输入。已经允许系统键鼠时，省略该字段仍走后台。

### 相对坐标、长按和粘贴

插件和助手都更新到 `0.2.3-beta.6` 后，检查 `getCapabilities` 的 `normalizedCoordinates`、`maxClickHoldMs`、`holdTimeoutMs` 与 `pasteReplacesClipboard`。分开的按下和释放、长按、粘贴需要已校验的原生 CUA 0.3.0-rc.5。

**相对定位** 使用 `normalized: true`，兼容 `relative: true`。每个坐标是 0 到 999 的整数，表示相对窗口宽高的千分比。拖动的起点和终点使用同一单位。传最近一次 `screenshot` 或 `getAccessibilityTree` 的 `snapshotId`。像素坐标仍需截图。窗口尺寸改变或坐标落在不可见边框时请重新观察。下面的请求在窗口中心按住左键 600 毫秒再松开。

```json
{"method":"click","appId":"<应用 ID>","windowId":"<窗口 ID>","snapshotId":"<观察 ID>","normalized":true,"x":500,"y":500,"holdMs":600}
```

**分步按键** 使用 `sendKeyEvent`，每次传一个 `key` 和 `direction`。例如按下 F8 后发送同一按键的 `up`。简单组合键可继续用 `pressKey`。

```json
{"method":"sendKeyEvent","appId":"<应用 ID>","windowId":"<窗口 ID>","key":"f8","direction":"down"}
```

```json
{"method":"sendKeyEvent","appId":"<应用 ID>","windowId":"<窗口 ID>","key":"f8","direction":"up"}
```

**分步鼠标** 先用 `mouseMove` 定位，再调用 `toggleMouse`，传 `button`（`left`、`middle` 或 `right`）和 `direction: "down"`。需要拖动时重新截图并用 `mouseMove` 移动到终点，随后对同一按键发 `up`。后台鼠标只使用当前窗口最近的虚拟指针位置。系统鼠标使用实际位置，需要前台窗口命中检查。

- 单次 `click` 的 `holdMs` 为 0–5000 毫秒，双击每次最多 2500 毫秒。固定时长优先用 `click`，常规拖动优先用 `drag`。
- `heldInputs` 和 `releaseWithinMs` 提醒当前仍有按键未松开。按下、移动和释放应使用相同对话、窗口和输入方式。释放时省略 `useSystemInput` 会沿用按下时的方式。最多同时按住五个键或按钮，首个按下后最多保留 15 秒。超时、切换目标、任务结束或断开时助手会尝试释放。异常后先检查状态，不要重发按下事件。

**粘贴** 使用 `paste` 并显式传 `useSystemInput: true`，需要前台窗口和独立系统输入授权。`text` 最长 16384 个 UTF-16 代码单元，允许换行。`format` 默认 `text`，也可传 `html`。目标程序需要支持对应的格式。粘贴会覆盖 Windows 剪贴板且不恢复原内容，即使目标程序未接收粘贴也可能发生。请勿传入敏感资料。

```json
{"method":"paste","appId":"<应用 ID>","windowId":"<窗口 ID>","useSystemInput":true,"format":"text","text":"第一行\n第二行"}
```

<a id="uia"></a>
### 用户输入和窗口活动

先用 `getCapabilities` 核对 `inputGap`。等待超时后本次输入停止，不会自动重发或切换通道。

| 操作 | 要求的连续空闲时间 | 最长等待 |
| --- | --- | --- |
| 原生 `activate`、实际启动应用的 `app.launch` | 键盘 1 秒 | 4 秒 |
| Win32 激活窗口 | 键盘和鼠标 1 秒 | 4 秒 |
| 系统键鼠，含粘贴、滚动和输入文字 | 键盘和鼠标 500 毫秒 | 1 秒 |
| 截图、读树、后台消息、还原、释放按键或按钮 | 无全局等待 | — |

`recentActivityWindowMs=30000` 表示支持原生窗口监视。助手在已选窗口上建立短期观察，操作后续期。用户按键、按下鼠标、滚轮输入或另一智能体操作同一窗口时，下一次操作前会检查活动。返回的 `recentActivity` 只含 `external-input` 或 `agent`。若另一个窗口发生变化，助手不会把它的活动发给当前窗口。

- `window_activity` 表示已停止本次动作。等用户操作完成，重新 `screenshot` 或 `getAccessibilityTree`，再依据新结果决定下一步。释放已按住的键鼠无需等待。
- `user_active`、`input_gap_timeout` 或 `desktop_queue_timeout` 表示未获准派发。暂停后重新观察，不要循环重试。
- `activity_unavailable` 表示无法核对监视状态。若成功结果附带 `activityUnavailable: true` 或 `recentActivity`，请先检查窗口现状，已派发的动作可能已生效。
- 活动监视有时间范围，无法阻止已开始的输入，也无法覆盖所有程序自行改变的界面。重要操作前仍应核对目标和内容。

### 按控件操作 Windows 窗口

先用 `getCapabilities` 确认 `methods` 包含 `getAccessibilityTree`。元素操作需要 Windows x64 的原生 CUA 0.3.0-rc.5。若未安装，按[助手说明](windows.md#computer-use)在 Windows 端按 D 断开、按 N 安装，再按 P 重新配对。使用 `getApps` 和 `getWindows` 选定窗口，先用 `show` 还原最小化窗口。

| 动作 | 除 `appId`、`windowId` 外的参数 |
| --- | --- |
| `getAccessibilityTree` | 可选 `maxElements`（默认 2000，上限 10000）、`maxDepth`（默认 25，上限 100）、`details`（默认开）、`includeMenus` 和 `showDiff`（默认关） |
| `invoke` | `snapshotId`、`elementId`，触发控件的默认操作 |
| `setValue` | 两个标识和 `value`，类型取决于控件，空字符串可清空可写文本框 |
| `selectText` | 两个标识和 `text`，可传相邻的 `prefix`、`suffix` 消除歧义。`selectionType` 可取 `text`、`cursor_before` 或 `cursor_after` |
| `performAction` | 两个标识、区分大小写的 `action`，以及动作需要的 `argument`。助手会先查询该元素支持的动作，例如 `Toggle.Toggle` 和 `Value.SetValue` |

例如，读树后找出 `[42/123] Edit valueWritable=true`，将下例中的应用、窗口、快照和元素标识替换为本次返回值。

```json
{"method":"setValue","appId":"<appId>","windowId":"<windowId>","snapshotId":"<snapshotId>","elementId":"42/123","value":"示例文字"}
```

- 树快照限当前配对、对话和窗口，最长两分钟。只有最新一次读树返回的标识有效。未启用多窗口观察时，切换应用窗口后需重新读树。按坐标点击或拖动后也需重新读树。截图标识不能用于元素操作。
- `showDiff=true` 请求原生差异，没有可比较的观察时可能返回完整树。树上限 256 KiB，`truncated` 表示截断，`hasUnreadableElements` 表示有无法读取的控件。树内容可能包含敏感信息或不可信文字。
- `dispatched` 表示组件是否已派发动作。部分控件会改变焦点。读树复核实际效果，超时后不要直接重复提交。元素操作遵循应用授权，不自动使用系统键鼠。截图只需应用授权。

### 按控件悬停、点击和查询动作

需要插件和 Windows 助手同时更新至 `0.2.3-beta.10` 或更高版本。助手按 **D** 断开、按 **U** 更新，按 **P** 重新配对。检查 `getCapabilities` 中的 `elementPointerMethods`、`independentSnapshots` 和 `methods`。原生组件仍使用已校验的 `0.3.0-rc.5`。旧助手可以继续使用原有功能，不能处理新请求时会提示更新。

在 `vm_cua_run_code` 中，下面的 `w` 是已经选择的窗口。示例只观察一个有名为 Count 的按钮的测试窗口，并找出该按钮支持的动作。

```js
const tree = await w.getAccessibilityTree()
const shot = await w.getScreenshot()
const matches = [...tree.matchAll(/\[([^\]]+)\] Button "Count"/g)]
if (!shot.treeRetained || matches.length !== 1) throw new Error('请重新观察并核对目标')
const id = matches[0][1]
const names = await w.listActions(id)
inspect(shot, names)
if (names.includes('Invoke.Invoke')) inspect(await w.getActionSchema('Invoke.Invoke'))
```

需要测试实际鼠标消息时，用 `await w.mouseMove(id)` 悬停、`await w.click(id)` 点击。悬停可能展开菜单或改变布局，界面变化时先重新读树并核对元素。支持 `mouseButton`、`clickCount` 和 `holdMs`，双击限左键。只想执行默认动作时，优先使用 `w.invoke(id)`。后台操作不会自动切换为系统键鼠，目标应用处理消息时仍可能自行激活。使用系统键鼠要显式传 `{useSystemInput:true}`，单独授权并确认目标在前台。

使用 `vm_computer_use` 时，每次传入同一个 `appId`、`windowId`，再加上表中参数。

| 方法 | 额外参数 | 返回内容 |
| --- | --- | --- |
| `listActions` | 树的 `snapshotId`、`elementId` | `actions` 列出该控件声明的动作，可能为空 |
| `getActionSchema` | 区分大小写的 `action`，例如 `Value.SetValue` | `schema` 描述 `argument` 的类型和必填要求，查询本身不执行动作 |
| `mouseMove` | 树的 `snapshotId`、`elementId`，不传坐标 | `hoverRoute` 和 `systemPointerMoved` 表示悬停途径及系统指针是否移动 |
| `click` | 树的 `snapshotId`、`elementId`，可传 `button`、`count`、`holdMs` | `dispatched` 是派发回执，需重新观察确认应用响应 |

同窗截图与读树可以按任意顺序进行。新截图替换旧截图，新树替换旧树。截图返回 `treeRetained:true` 时原树仍可用。应用身份变化、检测到外部活动或快照过期时，重新观察再操作。元素定位失败不会改点估计坐标。

### 修饰键、拖拽和双轴滚动

将插件更新至 `0.2.3-beta.14` 后，在 Windows 助手按 **D** 断开、按 **U** 更新到同版，再按 **P** 重新配对。运行 `getCapabilities` 检查 `pointerModifiers`、`dragButtons` 和 `scrollDeltas`。需要已校验的 Windows x64 原生 CUA `0.3.0-rc.5`。缺少支持时新操作会停止，不会改发普通单击或左键拖拽。

- `click`（元素或坐标）和 `drag` 支持 `modifiers` 数组。可选 `ctrl`（别名 `control`）、`shift`、`alt`、`win`。每项只传一次，修饰键只用于本次操作。不同应用对后台组合键的响应可能不同，请重新观察验证。
- 拖拽和点击用 `mouseButton`（别名 `button`）指定 `left`、`right`、`middle`，默认左键。仅左键支持 `clickCount:2`（别名 `count`）。不要给同一选项传入不同值。
- `scroll` 必须显式传 `useSystemInput:true`，需要前台窗口和独立授权。原生 `deltaLinesX` 正数向左，`deltaLinesY` 正数向上，各为 −10 到 10 的整数。省略的轴按 0 处理，两轴不能同时为 0。旧版 `lines` 仍为正数向下，不与原生参数混用。旧脚本如果曾用 `deltaLinesY` 表示向下，从本版起请改用负值或 `lines`。

以下为三个独立的 `vm_cua_run_code` 示例。先从所选窗口的新树取得 `id`，或用新截图确认坐标。不要连续运行这些示例，每步之后先复查实际效果。

```js
await w.click(id, {modifiers:['ctrl']})
await w.getScreenshot()
await w.drag([40,60], [160,90], {mouseButton:'right', modifiers:['shift']})
await w.getScreenshot()
await w.scroll({x:120, y:140, deltaLinesX:-3, deltaLinesY:2, useSystemInput:true})
```

单步工具同样支持这些字段。例如在当前窗口向右横向滚动三列：

```json
{"method":"scroll","appId":"<应用 ID>","windowId":"<窗口 ID>","snapshotId":"<最新截图 ID>","x":230,"y":160,"deltaLinesX":-3,"useSystemInput":true}
```

### 按截图坐标滚动

滚动时请把坐标放在要滚动的列表或面板中。下面的示例用旧参数 `lines` 向下滚动三行，调用时替换标识和坐标。该参数向上用负数，单次可滚动 1 至 20 行。

```json
{"method":"scroll","appId":"<应用 ID>","windowId":"<窗口 ID>","snapshotId":"<最新截图 ID>","x":230,"y":160,"lines":3,"useSystemInput":true}
```

### 查看 Agent 光标

在 Windows 桌面或 RustDesk 远程画面观察目标窗口。系统鼠标、后台消息和有可靠位置的控件操作共用一个带蓝色光晕的箭头。同一轮任务内沿用最近的有效落点，截图或读树时仍可看见。指针随窗口移动，遇到遮挡也会被遮住。窗口关闭、最小化、尺寸改变或操作受阻时可能清理落点。动作提示只说明目标位置，请核对实际结果。

状态框优先放在前台目标窗口内，遇到指针落点会让开。后台操作或窗口太小时使用屏幕工作区。空闲 10 秒后，状态框在 1 秒内降至 55% 不透明度，下一次操作时恢复。轮次结束后提示在 1 秒内淡出。断开连接或检测到锁屏时清理。

`invoke`、`setValue`、`performAction` 优先使用原生组件返回的控件落点。`selectText` 等操作缺少原生落点时，助手尝试从对应控件快照提取控件中心。若需要显示定位，请保留 `details: true` 并读取完整树。无法核实坐标时跳过指针动画。键盘输入和截图不会生成新的落点。

助手不会隐藏或替换 Windows 光标。后台输入保留真实指针位置，系统鼠标操作会移动它。真实指针可能与 Agent 箭头重叠。蓝框、状态框和虚拟指针均允许点击穿透。操作期间用户直接点击仍可能触发应用响应，并使后续 Agent 操作因输入冲突而暂停。

工具结果中的 `authorization.application` 和 `authorization.systemInput` 分别说明本次调用如何获得应用访问和系统键鼠权限。

| 返回值 | 含义 |
| --- | --- |
| `approved_now` | 本次向 dsh 发起询问并收到允许答复 |
| `reused` | 本次复用了当前对话和配对的已有授权 |
| `saved_now` | 本次通过 dsh 授权卡记住了应用授权 |
| `remembered` | 复用了已记住的应用授权 |
| `not_required` | 此操作无需这项授权 |

这些字段记录 dsh 返回的授权结果。要确认卡片在具体客户端的显示效果，请在对话中查看。未记住的应用和键鼠决定仅保留在当前调用方和本次配对内。需要重新选择时可断开后重新配对。插件通过现有桌面通道调用 Windows 窗口接口，操作范围为选定的窗口，支持窗口截图和辅助功能树，暂未提供全屏截图。

### 多窗口观察

插件和助手都更新至 `0.2.3-beta.14` 后重新配对。调用 `getCapabilities`，核对 `multiWindowObservations: true`、`observationLimit: 4` 和 `observationLifetimeMs: 120000`。未返回该能力时，切换窗口后请重新观察。

同一配对最多保留四组观察，按对话、应用、窗口区分。每组可同时保留一张截图与一棵控件树，两者分别从采集时起计时，复用不会延长有效期。超出容量时先回收最久未使用的一组。刷新应用或窗口列表时，仍有效的目标可继续使用。单步工具只需保存各自的 `appId`、`windowId` 和对应的 `snapshotId`，不要跨窗口或跨对话混用。

在 `vm_cua_run_code` 中，假定已通过各自应用的 `getWindow` 选好窗口 `a` 和 `b`。以下代码只请求一次截图和一次读树。

```js
await a.getScreenshot()
await b.getAccessibilityTree()
if (a.lastScreenshot) inspect(a.lastScreenshot)
if (b.lastTree) inspect(b.lastTree.tree)
```

- `lastScreenshot` 和 `lastTree` 只读当前代码环境上次已知的观察，可能为空。显式调用 `getScreenshot()` 或 `getAccessibilityTree()` 始终重新采集。程序以外的操作、异步刷新或弹窗可能改变画面，不能靠旧图确认当前状态。
- 普通后台悬停后，界面未改变时可直接用同一截图点击。若悬停打开菜单、移动了控件或改变了布局，先重新观察。使用系统鼠标、按住键鼠移动、点击、拖动、滚动和输入后，请用新观察核对结果。
- 重新枚举发现窗口关闭、最小化或尺寸改变时会移除对应观察。助手检测到锁屏或配对结束后清理观察。应用权限、近期活动检查和系统输入授权仍逐步执行。出现冲突先暂停，勿自动重放。

### 智能等待和结果验证

两端更新到 `0.2.3-beta.19`，在 Windows 助手中按 **D** 断开旧配对，按 **U** 更新，再按 **P** 重新配对。查看 `getCapabilities` 返回的 `smartWait.methods` 和 `smartWait.verify`。只有等窗口可以单用 Win32，其余功能需要 Windows x64 原生 CUA 和辅助功能权限。旧助手会在派发带验证条件的操作前停止。

在 `vm_cua_run_code` 中，先通过 `cua.getApp` 选定已运行的测试应用。假设 `app` 是该应用，标题和控件名请按实测替换。

```js
const win = await app.waitForWindow({title:"设置", timeoutMs:10000})
const save = await win.waitForElement({role:"Button", name:"保存", enabled:true})
const receipt = await save.invoke({verify:{text:"保存成功", timeoutMs:8000}})
inspect(receipt.verification)
```

以上三步分别发送一次请求。最后一步只派发一次，随后在 Windows 本机轮询同一窗口。中间的控件树不传回 DSH。条件满足时返回 `verified:true`、`polls`（检查次数）和 `elapsedMs`（核对耗时）。结果仅证明观察到了指定条件。如果旧的成功提示还在，建议先等待它消失，或检查本次输入的具体值。

| 对象 API | 检查条件 |
|---|---|
| `app.waitForWindow({titleIncludes:"设置"})` | 已授权应用内的唯一可见、未最小化窗口。用 `title` 精确匹配，两项只选一项 |
| `win.waitForElement({role:"Edit",automationId:"path"})` | 唯一控件。至少指定 `role`、`name`、`automationId` 之一，可附加字符串 `value` 和布尔值 `enabled`。文字区分大小写，按属性精确匹配 |
| `win.waitForElementGone({name:"加载中"})` | 完整控件树中已无匹配项。树被截断或存在不可读项时不确认消失 |
| `win.waitForText("完成")` | 控件名称或值中包含指定文字。不会对图片做 OCR |
| `win.waitForChange()` | 本次等待期间，完整的控件树相对首次采样发生变化 |
| `win.waitForIdle({stableMs:500})` | 连续采样的完整控件树保持一致。进度条动画、时钟或焦点变化可能使它持续等待，不能据此判断后台任务已经结束 |

每次等待默认最多 5000 毫秒，`timeoutMs` 允许 100–30000。两次采样间隔 `intervalMs` 默认 250 毫秒，范围 100–2000。可用 `stableMs` 要求连续满足一段时间，范围 0–10000 且小于时限，等待稳定时必须大于 0。原生组件正在进行的读取可能延长实际返回时间。每次等待或带验证的操作计入程序的一步，程序总时限仍然有效。

`waitForElement` 返回的对象可直接调用 `click`、`invoke`、`setValue`、`selectText` 和 `performAction`。对象绑定当次快照，重新读树或验证后需要重新定位。单步工具 `vm_computer_use` 将查询字段放在顶层，使用返回的 `elementId` 和 `snapshotId` 配对操作。例如先查找输入框，再验证赋值。

```json
{"method":"waitForElement","appId":"<应用 ID>","windowId":"<窗口 ID>","role":"Edit","name":"备注"}
```

```json
{"method":"setValue","appId":"<应用 ID>","windowId":"<窗口 ID>","snapshotId":"<快照 ID>","elementId":"<控件 ID>","value":"样例","verify":{"role":"Edit","name":"备注","value":"样例"}}
```

`verify` 可使用 `{text:"完成"}`、控件属性或带 `gone:true` 的控件条件。可用操作见 `smartWait.verify`。验证沿用应用授权，系统输入仍要单独授权。多项匹配、目标失效、锁屏或用户活动冲突时先重新观察。收到 `verification_failed` 时查看 `dispatched` 和 `verification.reason`。若已派发，操作可能已经生效，切勿直接重发。代码工具的 `actions` 会保留这些字段。

### Computer Use 耗时统计

两端更新至 `0.2.3-beta.13` 并重新配对后，`getCapabilities` 返回 `stageTimings: true`。`vm_computer_use` 的结果中查看 `timings`，`vm_cua_run_code` 的每步查看 `actions[i].timings`。旧助手可能没有这些字段。单位为毫秒，次数除外。

| 字段 | 如何理解 |
| --- | --- |
| `totalMs` | 插件执行这一步的总耗时，包括应用和系统输入授权，不含模型推理、程序启动和整段代码审批 |
| `approvalMs`、`imageMs` | DSH 端的权限检查及等待、图片附件处理 |
| `roundTripMs`、`helperMs` | 发起桌面请求至收到响应的时间，以及 Windows 端处理时间。差值也包括编码、排队及工作区检查 |
| `workerStartMs`、`desktopMs`、`windowMs` | 窗口组件启动及编译、桌面状态核验、窗口适配调用 |
| `nativeVerifyMs`、`nativeStartMs`、`nativeRpcMs` | 原生文件校验、连接及握手、原生调用 |
| `nativeResolveMs`、`nativeObserveMs`、`nativeActionMs` | 原生调用中用于定位应用及窗口、读状态及活动、其他动作的时间 |
| `workerStarts`、`nativeStarts`、`nativeReuses` | 常驻窗口进程启动次数、各原生连接启动次数、通用控制连接复用次数 |

计时存在包含关系，不要把各列相加。首次使用和空闲回收后的第一次请求包含初始化开销。辅助功能树、活动监视及跨调用按住的输入有独立连接，复用这些专用连接时不增加 `nativeReuses`。所有指针动画由配对内的同一个绘制进程处理。凭据、输入内容、路径和窗口标题均不写入计时字段。

### 在对话中连续操作窗口

从 `0.2.3-beta.9` 开始，在交互桌面或双通道中可用 `vm_cua_run_code`。插件复用 dsh 的 Node PTC 运行时。它需要宿主提供持久进程、当前对话的本地沙箱策略和工作目录。Windows 沿用已配对助手的能力，旧助手可运行已有方法，按元素点击、悬停和查询动作需 beta.10。若运行时不可用，单步 `vm_computer_use` 仍可用。

代码在 **dsh 所在机器** 运行。当前对话选择完全权限时，代码也有相应的本机权限。请仅在可信工作区使用。按需审批时，dsh 会先显示本次代码。完全权限加 `never` 时先在面板中授权本次连接。第一次访问应用和首次请求系统键鼠仍各自需要授权。代码环境按对话和桌面配对隔离，侧聊可以共享连接，但不能读取其他对话的变量。

下面每段分别作为一次工具调用的 `code`。示例先列出运行中的应用，选中唯一的记事本窗口后读取控件树和截图。按实际返回的应用名称调整筛选条件。

```js
const apps = await cua.listApps()
inspect(apps.map(a => [a.id, a.displayName]))
```

```js
const matches = apps.filter(a => /notepad|记事本/i.test(a.displayName))
if (matches.length !== 1) throw new Error('请按应用 ID 选择')
const app = await cua.getApp(matches[0].id)
const wins = await app.getWindows()
inspect(wins)
```

```js
if (wins.length !== 1) throw new Error('请按 windowId 选择')
const w = await app.getWindow(wins[0].windowId)
await w.show()
const tree = await w.getAccessibilityTree({maxElements: 120})
inspect(tree.slice(0, 1200), await w.getScreenshot())
```

从 `0.2.3-beta.12` 起，`cua.getCapabilities()` 同时提供 `permissions`、`keyboard`、`systemInput`、`sessionLocked` 等原生字段。系统键鼠能力可用时，操作仍需显式请求并获得独立授权。无法确认锁屏状态时返回 `null`。

- `app.appHandle` 是插件范围内的应用 ID。应用条目含 `id`、`displayName`、`isRunning` 和 `identity: null`。应用路径和原生句柄不会传入程序。Windows 的辅助功能读写与键盘输入需要先选窗口。支持 `appActionSchema` 时可直接用 `await app.getActionSchema('Invoke.Invoke')` 查询参数定义。
- `app.getWindows()` 返回 `windowId`、`appName`、`title`、`bounds`、`isOnScreen`、`onCurrentSpace`、`foreground` 和 `minimized`。Windows 的 `onCurrentSpace` 为 `null`。可见不保证无遮挡。传窗口记录或其 ID 给 `app.getWindow()`，可复用窗口对象。对象属性来自上次枚举，`show()` 后会更新可见状态与范围。移动窗口后请重新列举，再截图或读树。
- 支持 `windowBounds` 时，窗口的 `bounds` 是可见边框范围，截图的 `bounds` 是捕获的外框范围，均用屏幕像素表示。多显示器的原点可能为负，旧助手没有范围时返回 `null`。
- `shot.attachmentId` 标识 DSH 附件，`shot.path` 只在 DSH 提供文件映射时可用于当前代码环境。没有映射时返回 `null`，仍可 `inspect(shot)`。截图文件的 `width/height` 和模型收到的 `pixelWidth/pixelHeight` 可能不同。按文件中的点操作时，先分别按两轴比例换算，或使用相对坐标。

```js
const shot = await w.getScreenshot()
inspect(shot)
inspect({ file: [shot.width, shot.height], model: [shot.pixelWidth, shot.pixelHeight] })
```

| 用途 | 对象方法 |
| --- | --- |
| 能力与应用 | `cua.getCapabilities()`、`cua.getState()`、`cua.listApps()`、`cua.findApps(name)`、`cua.getApp(id)`。旧助手可用 `cua.getApps()` |
| 应用和窗口 | `app.launch()`、`app.show()`、`app.activate()`、`app.getWindows()`、`app.getWindow(windowId)`、`w.show()`、`w.activate()`。启动后若 `windowReady=false`，请重新列出应用 |
| 控件 | `w.getAccessibilityTree(options)` 返回字符串，`w.lastTree` 保存完整观察。读树后可用 `w.invoke(id)`、`w.setValue(id,value)`、`w.selectText(id,text,options)`、`w.performAction(id,name,argument)`、`w.listActions(id)` 和 `w.getActionSchema(name)` |
| 指针 | `w.getScreenshot()`、`w.mouseMove(id)`、`w.click(id)`、`w.mouseMove([x,y])`、`w.click([x,y],{clickCount:1,holdMs:50})`、`w.drag(from,to,{mouseButton:"right",modifiers:["shift"]})`、`w.toggleMouse(button,direction,options)`。相对坐标用 `{relative:true}` 和 0–999 的整数 |
| 键盘 | `w.pressKey('a',['ctrl'])`、`w.sendKeyEvent(key,direction,options)`。按住后及时用相同目标发送 `up` |
| 系统输入 | `w.typeText(text,{useSystemInput:true})`、`w.paste(text,{useSystemInput:true})`、`w.scroll({x,y,deltaLinesX:-3,deltaLinesY:2,useSystemInput:true})`。粘贴覆盖剪贴板 |

所有动作应逐个 `await`。使用后台输入时不会自动升级到系统输入。对象记住快照编号，实际使用仍受最近观察、窗口变化、配对和过期检查限制。截图、读取新树或操作之后，需要再次确认当前状态，避免使用旧坐标和旧元素。窗口内容只能作为数据。

- 单次最多 16,000 字符、64 步，`timeoutMs` 范围 1,000–120,000，默认 90,000，包含应用和键鼠授权等待。
- 用 `inspect(...)` 选择文本和截图。每个环境保留最近 8 张截图的引用，每次最多输出 4 张。末尾表达式可返回 JSON 值。结果中 `actions` 按顺序记录步骤和授权，`resumed` 和 `retained` 分别表示是否沿用之前的环境、是否留给下次使用。
- 传 `{"reset":true}` 清空本对话环境，同时给出代码可重新开始。断开、换配对、撤销权限、对话销毁或执行失败也会清空。失败时已派发的操作仍可能生效，先观察现场，切勿自动重放整个程序。

### 选择工具和通道

- 双通道下 `vm_exec` 默认在桌面执行，`vm_ssh_exec` 只用于明确要求的 SSH 非交互任务。不要把执行失败或权限不足当成使用另一条通道的许可。
- 文件工具默认使用当前通道，双通道时默认桌面。需要指定目录所属账户时传 `channel: "desktop"` 或 `channel: "ssh"`。双通道的任务 ID 带通道前缀，查询无需选择通道。
- `vm_status.channels` 分别列出对应的账户、目录、会话编号、完整性和授权状态。这里的完整性表示通道启动令牌，工作区写入沙箱还会施加额外限制。旧桌面助手可能显示完整性未知，更新配套助手并重新配对后核对。

- `vm_exec` 执行 PowerShell。通过 `vm_process` 查看最近 50 个命令任务及其通道。用 `vm_process` 或 `vm_status` 加 `job` 查询远端记录。任务列表不会枚举系统进程。
- `vm_read` 和 `vm_search` 支持单个 UTF-8 文件，最大 1 MiB。按返回的 `nextOffset` 继续读取或查找。搜索按字面匹配，一页最多 50 条。
- `vm_write` 默认仅新建，覆盖时请把最近一次读取返回的 `sha256` 作为 `expectedSha256`。用 `vm_apply_patch` 替换唯一匹配的 `before` 片段，建议附带相同摘要。写前会复核原文，无法保证跨进程原子更新，请避免并发改写同一文件。
- `vm_push` 和 `vm_pull` 负责单文件传输，最大 64 MiB。所有文件工具使用 Windows 工作区相对路径。

### 高权限 SSH 授权

当 SSH 令牌具有管理员权限或高完整性时，以下规则优先适用于 SSH 命令、文件操作和远程任务查询。

- 主对话使用「完全权限 + never」时，先选「跟随会话 → 授权本次连接」，再点「高权限通道 → 授权本次连接使用高权限 SSH」。核对主机、账户和目录，等待五秒后确认。确认窗口两分钟内有效。只撤销高权限时普通授权继续有效。
- `ask` 对话逐次确认，包括工作区内的高权限 SSH 操作。工作区限制与只读限制仍然生效。手动授权仅适用于同工作区符合条件的完全权限对话。
- 切换运行模式、断开配对、修改权限设置或断开主机都会清除高权限授权。发现 SSH 登录令牌变化时停止本次操作并断开连接。已提交的命令可能继续运行。
- 桌面助手应以普通权限运行。记住的应用授权可以跨配对复用。系统键鼠只在当前对话和配对内授权。

![单独授权高权限 SSH 的确认框，示例数据](images/high-access.png)

### 远程操作权限

连接后在 **RustDesk 连接 → 远程操作权限** 中选择。权限设置仅保留在当前 dsh 工作区的本次连接中，断开或重启后回到「跟随会话」。无参数 `vm_status` 只看本地状态。`access.scope` 为 `workspace`，`granted` 表示是否已为本次连接明确授权，`effect` 表示实际调用者当前能做什么。只读会话、宿主的工具限制和审批拒绝始终有效。

| 面板选项 | 当前对话能做什么 |
| --- | --- |
| 跟随会话（默认） | 支持审批时通过 dsh 审批每次操作。在「完全权限 + never」主对话中点击「授权本次连接」，核对工作区、主机和账户后确认。该工作区内的完全权限对话可直接使用普通权限通道。 |
| 工作区操作 | 选择 dsh「工作区内修改 + ask」时，区内操作免逐次审批，区外操作按次申请。完全权限主对话也可以选择此项，`never` 下区外操作会被拒绝。 |
| 只读 | 仅允许无参数 `vm_status`，不查询远端任务。 |
| 逐次确认 | 命令、传输和远端任务查询都交给 dsh 审批。`never` 会直接拒绝审批请求，因此该选项禁用。 |

**推荐的测试方式**是先把当前 dsh 对话设为「工作区内修改」，在这里选「工作区操作」。上传、下载时用 `localBase: "workspace"`，本地路径相对于当前 dsh 项目，远端路径相对于面板中的 Windows 工作区。省略时仍使用预设的交换目录。如果该目录位于本地工作区或会话写入范围以外，传输需要批准。文件工具始终拒绝绝对路径和 `..`。

选择「工作区操作」且写入沙箱可用时，`vm_exec` 启动的 PowerShell 和子进程使用 dsh 的 Windows 写入沙箱，可写 Windows 工作区和私有临时目录。它不隔离文件读取和网络。确需在区外写入时，将这部分命令单独提交，设置 `sandbox_permissions: "require_escalated"` 并用 `justification` 说明目的和范围。批准允许整条命令使用 Windows 登录账户的完整权限。不会自动以更高权限重跑失败的脚本。此操作不会将普通用户提升为管理员。

通过 SSH 首次执行受限命令时，插件自动通过 SSH 部署并校验沙箱组件，无需安装 Windows Sandbox、dsh 或系统服务。Linux 主控端首次下载 Koffi 需要 `tar` 和访问 `registry.npmjs.org` 的能力，也可[提前准备缓存](../THIRD_PARTY.md)。已核验的旧版运行器会保留，必要时并排补充新版脚本。运行器目录应位于 Windows 工作区之外。交互桌面通道下，安装版助手启动时自动检查[写入沙箱组件](windows.md#交互桌面通道下的工作区写入沙箱)，缺失时由 Windows 通过 HTTPS 下载并校验。失败原因显示在面板和桌面助手中。缺少组件时，文件工具仍可用，受限命令返回 `sandbox_unavailable`。

**授权范围**包括同一 dsh 工作区的现有对话、新对话和支持工具调用的侧聊。无需在侧聊中再打开面板。完全权限对话可以执行任意 Windows PowerShell 命令、传输文件和查询任务。工作区写入受限的对话继续使用写入沙箱，交互测试和区外操作按调用者的审批策略处理。单次批准只用于发起申请的那次操作。只读对话保持只读。无法确认写入权限时不自动放行。

**撤销授权**对整个工作区生效。从其他同区对话点击「撤销授权」、切换远程操作模式或断开连接都会清除旧授权。切换对话、关闭发起授权的对话或更改某个对话的 dsh 权限不会清除其他对话的授权。重连同一主机也需重新授权。已提交的远端进程仍可能继续运行。

## 5. 工作区和断开

- **dsh 工作区**决定连接归属。侧栏显示工作区名称和本机目录。每个工作区最多绑定一台主机，切换对话或工作区保留原连接。重启 dsh 后需重新连接。
- **主聊和侧聊**在同一工作区共享连接、进度、最后验证时间及最近任务 ID。可以在主聊用 `vm_push` 上传，再在另一个允许使用工具的对话里用 `vm_exec` 测试。并行测试请分别记录任务 ID。只读侧聊无法执行工具。
- 插件优先采用 dsh 登记的工作区 ID。未登记的侧聊通过 dsh 会话创建目录匹配工作区。没有独立目录的 dsh 子代理可沿父会话查找。无法确定归属时，请在已注册的工作区内打开对话。同名工作区不会合并。
- **Windows 工作区名**决定远端文件位置，默认是 `default`。任务和文件保留在登录用户的 `%USERPROFILE%\DshVM\work\<工作区>`。如需隔离文件，请指定不同的 Windows 工作区名和本地交换目录。主机别名和 Windows 工作区名均为 1–48 个字符，用小写字母或数字开头，其余可含短横线和下划线。
- **主机清单**由同一个 dsh 实例共享，默认位于 `$DSH_HOME/rustdesk-use/targets.json`，未设置时为 `~/.dsh/rustdesk-use/targets.json`。模板见 [targets.example.json](../targets.example.json)。编辑或移除主机会解除本工作区的相应绑定。若其他工作区正在使用该主机，需先在相应工作区断开。并行自动连接需要不同的本地端口。
- **断开**会解除本工作区所有对话的绑定并结束自动隧道。手动隧道需在 RustDesk 中关闭。远端进程可能仍在运行。停用时先断开连接，再执行 `dsh plugin --profile web remove dsh-rustdesk-use` 并重启该实例。卸载会保留主机配置、下载缓存、用户密钥和远端文件。

## 手动文件传输

完成 SSH 登录后，在 **RustDesk 连接** 中选中已连接的主机，点击 **文件传输**。远端 OpenSSH 必须启用 SFTP 子系统。文件连接与助手上传使用相同的回环转发、主机别名、严格主机校验和登录私钥。文件内容直接在 DSH 进程与 SFTP 子系统间分块传递，网页只收发目录、操作和进度。浏览器所在的电脑可能与 DSH 主机不同。

用两侧的路径栏、前进后退和上一级浏览目录。Windows 可在地址栏直接输入其他盘符的绝对路径。按 Ctrl+F 筛选当前目录，Ctrl 或 Shift 多选，蓝色顶线标出当前操作栏。每批最多选择 500 个顶层项目。面板可列出单个目录内的 100,000 项，更多时请从上一级选中整个文件夹。普通传输按批读取目录，边传边统计已处理项数和字节数，取消整棵目录树的 20,000 项限制，最多 512 层。传输普通文件内容和目录结构，不复制 ACL、扩展属性或备用数据流。任务遇到链接、特殊文件或目标平台无法识别的文件名会停止，原件保留。

**大量小文件建议使用压缩传输。** 从上级目录选中文件夹，点击工具栏或右键菜单的 **压缩**。多选时每项单独生成 ZIP，三种方式均保留原件。

- **压缩传输，完成后自动解压** 在源端打包，通过 SFTP 传送单个文件，在接收端校验 SHA-256，并在暂存目录解压、校验 CRC 后发布。文件夹名称只保留一层。需要在源账户主目录和目标目录各预留一个 ZIP 的空间，目标目录还要能容纳解压后的内容。
- **传送 ZIP 压缩包** 在接收端校验后保留 ZIP，适合准备归档或稍后再解压。
- **在当前目录生成 ZIP** 只在所选一侧操作。双向压缩使用现有 Windows SSH 账户和运行器，无需额外安装压缩软件。

压缩阶段实时显示已处理项数和原始字节数，传送阶段按 ZIP 大小显示百分比。ZIP64 支持超过 4 GiB 的文件。每个包最多 100 万项、512 层、192 MiB 中央目录索引，仍受两端系统路径和磁盘空间限制。JPEG、PNG、MP4 等已压缩格式直接装包，主要节省逐文件往返。单个大视频通常直接发送更快。面板只自动解压本次生成并校验过的包。

删除只尝试移入原机器的回收站。在对应栏点击 **回收站**，选中后点 **还原**。原目录必须存在且原名未被占用。Linux 项目采用 [freedesktop.org 废纸篓格式](https://specifications.freedesktop.org/trash/latest/)，使用 `$XDG_DATA_HOME/Trash`，默认位于 `~/.local/share/Trash`。面板只列出其中由插件放入的项目。在系统中清空废纸篓也会清掉这些文件。Windows 在 SFTP 登录目录下使用 `.dsh-file-trash` 保存文件和还原位置，仅从面板还原，不调用资源管理器。回收站跨磁盘或无法写入时操作会失败，原件保留。

### 断点续传

从 `0.2.3-beta.18` 新建的任务开始，普通文件、目录和压缩传输均可双向续传。旧版的临时文件缺少对应记录，无法接续。此功能仅限用户操作的文件面板。

1. 暂停后点 **▶** 继续。关闭面板时传输仍会运行。SFTP 短暂中断时最多自动重试两次，不会替用户重新登录 RustDesk。
2. 断开或重启 DSH 后，用原工作区、主机配置和 SSH 账户连接同一项目。重新打开 **文件传输**，在底部 **待续传** 任务右侧点 **▶** 或选择 **全部继续**。点任务状态可查看目标、原因和移动提示。
3. 校验断点时，DSH 主机和 Windows 运行器分别读取本地数据并比较 SHA-256。大文件和大目录仍需要磁盘读取时间。已确认的前缀不会重新传送，最后一批未确认的写入可能重传。普通目录会重新遍历，发布前校验整棵目录树。
4. 完整的 ZIP 会在核对源内容和压缩包后复用。若打包中途退出，需要重新打包。解压中断后会重新解压，已传完并校验通过的 ZIP 无需再传。
5. 遇到源文件变化、校验不一致或目标重名，先核对两端文件。放弃任务时点右侧 **× → 取消并清理**，删除该任务的临时数据，保留原件。取消后不能再续传。移动任务发布并校验后才回收源文件。如果最后一次改名或回收的回执丢失，先检查两端文件，避免重复操作。

进度记录位于插件数据目录的 `file-transfers` 下，包含文件路径和校验信息，不保存密码、私钥或会话票据。面板空闲十分钟且无活动传输时释放连接，未完成的记录保留在磁盘上。请保留两端的 `.dsh-*.part` 暂存文件。空间不足、文件被占用或异常退出时，未能确认归属的暂存文件可能需要手动核对。

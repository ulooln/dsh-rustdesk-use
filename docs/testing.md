# Beta 验证清单

[部署指南](setup.md) · [报告问题](https://github.com/ulooln/dsh-rustdesk-use/issues)

## 当前验证范围

| 项目 | 本版证据 |
| --- | --- |
| Windows PowerShell、中文和二进制文件、退出码、超时、重新读取任务 | 本机真实 Windows 子进程 |
| Windows 运行器启动 | 本机回环 OpenSSH 客户端与隔离测试服务，通过 cmd.exe 在临时目录分别测试缺少运行器和文件齐全两种情况，核对退出码 1、中文路径错误及成功时的 ready 响应 |
| 运行器自动部署 | 本机回环 SSH 测试首次传输三个文件、重连复用、缺失单文件时补传和二进制文件往返。Windows PowerShell 测试自定义中文和空格目录、传输校验失败后的恢复和冲突保护。x64 下载与缓存已验证，ARM64 仅模拟架构选择 |
| 主机配置、端口占用、错误密码、进程关闭、会话隔离及审批拒绝 | 本地测试。隧道和远程网络使用模拟对象 |
| SSH 主机指纹 | 本机回环 SSH 服务和隔离 known_hosts 验证指纹、保留旧记录、哈希别名和换钥拒绝。浏览器用模拟连接验证确认、取消、再次连接和窄屏布局 |
| Windows 登录配置 | 本机 Git OpenSSH 与回环测试服务验证一次密码登录和密钥重连。隔离 PowerShell 用户目录与模拟组成员验证公钥追加、去重和管理员保护。尚未使用真实 Windows 测试账户跨主机登录 |
| 错误自查 | 浏览器检查十类示例报错、键盘操作和窄屏显示。自动隧道测试覆盖监听后收到 SSH 警告和 CP936 路径错误、保留远端退出码和失败后释放端口 |
| 管理员警告 | 浏览器检查管理员提示、五秒确认锁定、重新输入密码和管理员密钥配置。真实管理员账户仍需在专用测试机验证 |
| dsh Web 0.2.2-rc.5 | Windows 上隔离 profile 离线安装 TGZ。检查工具注册、左侧栏、主机表单和配置接口。保存主机后检查测试密码未写入 `targets.json` |
| 侧栏集成 | 0.2.2-rc.5 和 0.3.0-rc.3 独立 Web 环境与 dsh-context 共存。检查自动化任务、RustDesk 连接、上下文洞察的顺序、折叠图标和弹窗。缺少布局服务时的主区域表单使用模拟客户端验证。未在用户的 Linux 定制环境实测 |
| Linux x64 和 ARM64 自动模式 | 下载文件摘要已核对。未在两种 Linux 主机上实际运行上游程序 |
| 真实跨主机路径 | **待验证**。包括 RustDesk 授权、SSH 登录、自建中继、断线后重新连接和长时间运行 |

## 首次实机测试

找一台获准使用的专用 Windows 虚拟机，按 [部署指南](setup.md) 绑定。不要把设备密码发到对话里。先核对主机名、系统版本和路径，确认是正确目标。以下每一项都可作为对话指令交给 dsh。

1. 使用 `vm_status` 查看绑定。使用 `vm_exec` 执行 `[Environment]::OSVersion.VersionString`。预期返回 Windows 版本、`finished` 和退出码 0。
2. 使用 `vm_exec` 执行 `cmd.exe /d /c exit 7`。预期退出码为 7。记录返回的 `job`，这个命令专门用于确认失败码不会被当作成功。
3. 在 Linux 交换目录准备一个无敏感信息的小文件 `input.txt`。用 `vm_push` 上传同名文件，核对字节数和 SHA-256。用 `vm_exec` 执行 `Copy-Item -LiteralPath .\input.txt -Destination .\copy.txt`。用 `vm_pull` 把 `copy.txt` 下载为新的 `roundtrip.txt`。两端文件摘要应一致。
4. 对一次无副作用的命令拒绝授权，确认插件未发起远端执行。在另一个未绑定的对话调用 `vm_status`，应提示没有绑定。
5. 断开并重新连接同一账户和工作区。给 `vm_status` 传入第 2 步的任务 ID，应仍能看到退出码 7。断开自动隧道后确认端口已释放。
6. 分别对公共服务和自建服务器记录结果。没有对应环境的用例请标为未测。

## 实际项目验证

要比较 Windows 10、Windows 11 或不同运行库版本，用同一份构建产物和不同工作区。先记录输入摘要，完成后再核对系统、架构、输出和日志。以下示例假设已经通过 `vm_push` 上传 `app.zip`，压缩包根目录包含支持 `--version` 的 `app.exe`，且该工作区尚无 run 目录。

```powershell
Expand-Archive -LiteralPath .\app.zip -DestinationPath .\run
& .\run\app.exe --version | Out-File -Encoding utf8 .\version.txt
exit $LASTEXITCODE
```

随后用 `vm_pull` 取回 `version.txt`。每次调用都是新 PowerShell 进程，多步命令要显式核对每个原生程序的退出码。不要假设上次执行中的环境变量或当前路径会延续。

## 常见失败

| 现象 | 建议动作 |
| --- | --- |
| 无法绑定端口 | 核对本机是否已有映射。使用新端口，或选择手动连接已有隧道 |
| 自建服务无法连接 | 检查 hbbs 地址、公钥、设备在线状态和隧道授权。需要额外交互时试用手动模式 |
| SSH 主机密钥不符 | 通过 Windows 控制台核对主机、别名和公钥。不要关闭严格主机验证 |
| 连接后运行器无响应 | 检查主机设置中的运行器目录、读写和执行权限、系统架构及测试账户的登录环境 |
| `started`、超时或断线 | 通过 `vm_status` 加任务 ID 读取记录。无法确认时先检查远端进程，避免重复执行安装或构建 |
| 输出截断 | 每路只保留末尾 24 KiB。完整日志写入文件后下载，单文件不超过 64 MiB |

## 从源码复查

Node.js 24 下在仓库根目录运行下列命令。Windows 子进程测试只在 Windows 上运行。设置 `DSH_TOOLS_ENTRY` 为本地开发环境的 `@deepseek-ai/dsh-tools/lib/index.js` 绝对路径，才会运行真实 dsh 工具定义测试。测试临时目录可用 `VM_TEST_DIR` 指向一个已创建的专用目录。

```sh
npm test
```

测试不需要真实 RustDesk 密码，也不主动连接任何测试主机。

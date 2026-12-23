# DSH RustDesk Use · Windows 测试端

精简模式只需 SSH 账户 A。完整模式还需在同一测试机上用独立的普通账户 B 打开桌面助手。已安装的助手可以直接配对。配对时面板会显示助手报告的版本，旧版可能无法报告。

## 获取安装或更新包

连接后打开「RustDesk 连接 → 运行模式 → 完整模式」，展开桌面助手。下载到本机，或在非本机 HTTPS 面板上复制一次性链接，用能访问此 dsh Web 的 Windows 浏览器在五分钟内打开。重新生成、切换权限或断开连接后原链接失效。

有工作区写入权限时还可以点「发送到 Windows」。面板显示当前账户的目标路径。配对前文件在 A 的目录，配对后文件在 B 的目录。B 无权读取时请改用浏览器下载。面板不会远程启动安装器。

将 ZIP 保存到 B 的私有目录，解压前在 PowerShell 中用 `Get-FileHash -Algorithm SHA256 -LiteralPath 'ZIP 的完整路径'` 与面板中的值核对。更新前输入 `Q` 退出旧助手，解压到新的空目录，运行同一个 `Install-Desktop.cmd`。确认版本、安装位置和登录启动设置后输入 `YES`，再重新配对。

以下为手动安装方法。此包用于专用的 Windows x64 或 ARM64 测试机。脚本来自同一版本，请完整解压到只有测试用户及受信管理员能写入的位置。包内不含 Node.js 可执行文件。

## SSH 账户 A

RustDesk TCP 隧道的目标仍为 `127.0.0.1:22`。用普通测试账户配置 Windows OpenSSH Server，首次连接时通过可信控制台核对主机指纹。保留 Windows PowerShell 5.1。插件会在 SSH 连接时自动检查并部署运行器，默认目录为 `%USERPROFILE%\DshVM\runtime`。若要手动预装，请把 `runner.mjs`、`wire.mjs` 和对应架构的官方 Node.js 22 或更新版 `node.exe` 放入面板指定的专用目录。只跑命令行任务，无需安装助手。

## 桌面账户 B（可选）

1. 用另一个普通测试账户登录同一台 Windows 的桌面。B 无需 SSH 密钥或管理员权限。让 SSH 账户 A 通过已获准的转发访问本机 `127.0.0.1:49579` 即可。请勿对外开放该端口。
2. 在 B 下运行 `Install-Desktop.cmd`，核对提示后输入 `YES`。脚本将助手安装到 `%LOCALAPPDATA%\DshDesktop`，为 B 创建登录启动快捷方式 `DSH Desktop Tests.lnk`，并立即打开助手终端。更新前请在旧助手里输入 `Q` 并回车。
3. 安装优先使用 `%ProgramFiles%\nodejs\node.exe`（22 或更新）。缺少时从 nodejs.org 下载固定的 Node.js 24.22.1 并校验 SHA-256。离线时，可将同版本同架构的官方 `node.exe` 放到 `Install-Desktop.cmd` 同目录。若组织策略限制 PowerShell 脚本，请联系管理员，也可在已安装 Node.js 的受信目录中手动运行 `node .\desktop-helper.mjs`，手动方式不配置登录启动。
4. 用 A 连接后，在 B 的助手窗口输入 `P` 并回车。把两分钟内有效的一次性配对码填到 dsh 的「RustDesk 连接 → 运行模式 → 完整模式」，点击「配对并切换」。仅使用受信的 HTTPS 或 localhost 页面。不要把配对码发到对话里。
5. 核对面板中显示的 B 账户和会话号，按需重新授权。窗口测试需要解锁。新版助手已配对且同一会话仍连通时，锁屏后可执行普通命令。不要在该账户存放凭据。两个账户各自使用自己的 `%USERPROFILE%\DshVM\work\<工作区>`，文件需分别上传。任务保存在 `_dsh_results`。
6. 输入 `D` 并回车断开配对，输入 `Q` 并回车退出。运行 `Remove-Desktop.cmd` 可取消本账户的登录启动。程序和测试数据会保留。断开不保证已经启动的程序终止。

## 完整模式下的工作区写入沙箱

要在 B 下执行工作区受限命令，先退出助手。在 B 自己的助手目录中放置下列两个文件，使用安装器时目录为 `%LOCALAPPDATA%\DshDesktop`，手动运行时为 `desktop-helper.mjs` 所在目录。

- 本 Windows 包中的 `windows-acl-ed8a775ed6f36afb.mjs`，安装器会自动复制此文件。
- [依赖说明](https://github.com/ulooln/dsh-rustdesk-use/blob/main/THIRD_PARTY.md)列出的官方 Koffi 3.1.1 原生文件（离线说明见 ZIP 中的 `THIRD_PARTY.md`），按架构命名为 `koffi-3.1.1-x64.node` 或 `koffi-3.1.1-arm64.node`。本包不含此二进制文件，请先核对 SHA-256。

重新打开助手并配对。确认面板显示「写入沙箱可用」。助手会在配对和受限命令执行前核验文件。旧助手、文件缺失或校验失败时，工作区文件工具仍可用，受限命令会停止。沙箱限制写入，不隔离读取或联网。需要操作窗口时请显式选择交互测试并按区外操作授权。

[完整部署指南](https://github.com/ulooln/dsh-rustdesk-use/blob/main/docs/setup.md) · [安全说明](https://github.com/ulooln/dsh-rustdesk-use/blob/main/SECURITY.md)

MIT · ulooln

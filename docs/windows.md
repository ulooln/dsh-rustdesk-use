# DSH RustDesk Use · Windows 测试端

使用 beta.19 或更新的主控端时，首次连接会自动准备助手安装文件。可以直接在「交互桌面」复制启动路径，在桌面账户按 `Win + R`，粘贴路径并回车，核对后输入 `YES`。已安装的助手可以直接配对。

以下为手动安装方法。此包用于专用的 Windows x64 或 ARM64 测试机。脚本来自同一版本，请完整解压到只有测试用户及受信管理员能写入的位置。包内不含 Node.js 可执行文件。

## SSH 账户 A

RustDesk TCP 隧道的目标仍为 `127.0.0.1:22`。用普通测试账户配置 Windows OpenSSH Server，首次连接时通过可信控制台核对主机指纹。保留 Windows PowerShell 5.1。插件会在 SSH 连接时自动检查并部署运行器，默认目录为 `%USERPROFILE%\DshVM\runtime`。若要手动预装，请把 `runner.mjs`、`wire.mjs` 和对应架构的官方 Node.js 22 或更新版 `node.exe` 放入面板指定的专用目录。只跑命令行任务，无需安装助手。

## 桌面账户 B（可选）

1. 用另一个普通测试账户登录同一台 Windows 的桌面。B 无需 SSH 密钥或管理员权限。让 SSH 账户 A 通过已获准的转发访问本机 `127.0.0.1:49579` 即可。请勿对外开放该端口。
2. 在 B 下运行 `Install-Desktop.cmd`，核对提示后输入 `YES`。脚本将助手安装到 `%LOCALAPPDATA%\DshDesktop`，为 B 创建登录启动快捷方式 `DSH Desktop Tests.lnk`，并立即打开助手终端。更新前请在旧助手里输入 `Q` 并回车。
3. 安装优先使用 `%ProgramFiles%\nodejs\node.exe`（22 或更新）。缺少时从 nodejs.org 下载固定的 Node.js 24.22.1 并校验 SHA-256。离线时，可将同版本同架构的官方 `node.exe` 放到 `Install-Desktop.cmd` 同目录。若组织策略限制 PowerShell 脚本，请联系管理员，也可在已安装 Node.js 的受信目录中手动运行 `node .\desktop-helper.mjs`，手动方式不配置登录启动。
4. 用 A 连接后，在 B 的助手窗口输入 `P` 并回车。把两分钟内有效的一次性配对码填到 dsh 的「RustDesk 连接 → 执行环境 → 交互桌面」，点击「配对并切换」。仅使用受信的 HTTPS 或 localhost 页面。不要把配对码发到对话里。
5. 核对面板中显示的 B 账户和会话号，按需重新授权。桌面命令可操作 B 的界面和文件，请保持桌面解锁，不要在该账户存放凭据。两个账户各自使用自己的 `%USERPROFILE%\DshVM\work\<工作区>`，文件需分别上传。任务保存在 `_dsh_results`。
6. 输入 `D` 并回车断开配对，输入 `Q` 并回车退出。运行 `Remove-Desktop.cmd` 可取消本账户的登录启动。程序和测试数据会保留。断开不保证已经启动的程序终止。

[完整部署指南](https://github.com/ulooln/dsh-rustdesk-use/blob/main/docs/setup.md) · [安全说明](https://github.com/ulooln/dsh-rustdesk-use/blob/main/SECURITY.md)

MIT · ulooln

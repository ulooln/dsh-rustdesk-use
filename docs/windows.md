# DSH RustDesk Use · Windows 测试端

这是 DSH RustDesk Use 的 Windows 端脚本。请仅在已获授权的测试机上部署。项目按需维护，尚未完成真实跨主机联调。

1. 准备一台运行 RustDesk 的 Windows 测试机，允许获准的 TCP 隧道连接。为普通本地测试账户配置 OpenSSH Server。自动配置登录密钥需要允许该用户使用密码和公钥登录。若只允许密钥登录，请使用已授权的密钥。管理员账户只在确实需要时使用，确认后公钥会进入 Windows 的共享管理员授权文件。主控端隧道目标为 `127.0.0.1:22`。
2. 解压此包，将 `runner.mjs`、`wire.mjs` 放入 `C:\DshVM\`。从 [Node.js 官方网站](https://nodejs.org/en/download) 取得适合当前 Windows 架构的 22 或 24 版本，把 `node.exe` 放到同一目录。脚本包不含 Node.js 可执行文件。
3. 让管理员维护该目录。测试账户对这三个文件仅需读取和执行权限。运行器由 SSH 按次调用，不需要单独启动服务或添加入站端口。
4. 在 Linux 的 dsh 对话里连接。首次连接时，在可信的 Windows 控制台运行指纹弹窗中显示的命令。两边 SHA256 指纹完全一致后点击「信任并连接」，再核对实际主机名和 Windows 版本。
5. 工作目录位于 `%USERPROFILE%\DshVM\work\<工作区>`，任务记录位于其下的 `_dsh_results`。断开不会清理文件或保证远端程序终止。请勿在命令和输出中放入密码或密钥。

[完整部署指南](https://github.com/ulooln/dsh-rustdesk-use/blob/main/docs/setup.md) · [安全说明](https://github.com/ulooln/dsh-rustdesk-use/blob/main/SECURITY.md)

MIT · ulooln

# DSH RustDesk Use

[中文](README.md) · [Older beta.1 release](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.0-beta.1)

Run Windows builds and tests on a dedicated PC or VM from DeepSeek Harness on Linux. Connect once per DSH workspace to upload files, run native PowerShell and retrieve results across chats.

**Development version 0.2.0-beta.19 is experimental.** The Linux-to-Windows network path has not been verified end to end. Maintenance is best effort, with no promised update schedule. The sidebar and tool descriptions are in Chinese.

![RustDesk connection settings in DSH, with example values](docs/images/sidebar.png)

## Setup

1. Run the commands below in the current source directory under the same Linux account, `DSH_HOME` and profile as the Web service. Expect `0.2.0-beta.19`. Restart the Web service and hard-refresh the page. Keep the linked directory. For a packaged install, replace `"$PWD"` with the full path to the new TGZ. The old beta.1 plugin has a footer button labelled “Windows 主机”. Its [Windows runner](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.0-beta.1) still works with this version.
2. On Windows x64 or ARM64, enable authorized RustDesk TCP tunneling and set up OpenSSH Server and PowerShell for a dedicated test user. After authentication, DSH checks the runner, sends missing files in blocks over SSH and verifies their integrity. For slow connections, choose **Windows 直接下载** under **运行时来源** to let Windows download the pinned Node.js binary from nodejs.org. Set **Windows 运行器目录** to a dedicated writable directory, or leave it blank to use `%USERPROFILE%\DshVM\runtime` or a complete existing `C:\DshVM`. Conflicting files are preserved.
3. On Linux, create a private exchange directory and install OpenSSH with `ssh-keyscan`, `ssh-keygen` and support for `SSH_ASKPASS_REQUIRE=force`. Existing SSH keys still work.
4. Open an existing chat and select **RustDesk 连接 → 添加主机**. Check the host alias, server, SSH user, key path and exchange directory. Use **连接** for automatic mode or **保存主机 → 手动隧道** for an existing RustDesk mapping.
5. On first use, compare the complete SHA256 fingerprint with the one on the trusted Windows console. Click **信任并连接** only if they match. The plugin saves the host key in `~/.ssh/known_hosts` and continues over the same tunnel. Changed keys block the connection.
6. If the server rejects the login key and offers both password and public key authentication, enter the standard local Windows account and password in **配置 Windows 登录密钥**. The plugin uses the password once to append a dedicated public key to that user's authorized keys. It then verifies key-only login. Writing to the shared administrators file requires a separate confirmation. Click a red error message for troubleshooting steps.

```sh
dsh plugin --profile web add "$PWD"
dsh plugin --profile web exec node -p "require('dsh-rustdesk-use/package.json').version"
```

## Optional desktop tests

Keep account A for SSH. Sign in to the same test machine with a separate standard Windows account B and leave its desktop unlocked. After verifying the SSH runner, DSH stages a versioned installer under A's profile. Under **执行环境 → 交互桌面** click **复制启动路径**. On B's desktop press `Win + R`, paste the path and press Enter. Review the installer and enter `YES` once to open the visible helper and enable logon startup for B. Trust both accounts before opening the file. Reconnects reuse verified files. Turn off automatic staging under **高级设置** for SSH-only use. If the staging directory is inaccessible, use the Windows ZIP on B and run `Install-Desktop.cmd`. Use `Remove-Desktop.cmd` to remove the startup shortcut. No desktop password is sent to the plugin. A needs permission to forward to `127.0.0.1:49579` on the Windows host.

After each SSH connection, type `P` and press Enter in the helper. Enter its two-minute, one-use code in **RustDesk 连接 → 执行环境 → 交互桌面** on a trusted HTTPS or localhost page. Select **配对并切换**. Verify `vm_status` shows `execution: "desktop"`, a connected desktop, B's account and a positive session ID. Upload files to B's separate project folder. The whole DSH workspace shares this pairing.

Desktop commands can interact with B's desktop and run outside the write sandbox. Each requires approval under `ask`. Full-access chats under `never` require an explicit connection grant after pairing. Switching accounts clears the grant. Type `D` and press Enter in the helper to disconnect, or `Q` to quit. New commands are blocked if the desktop is unavailable. There is no automatic SSH fallback. Programs already running may continue.

## What to expect

Tool-enabled conversations in one DSH workspace share the connection, progress and latest job. Other workspaces connect independently. Disconnecting affects the entire current workspace. Authentication prompts stay with the initiating chat. Remote access settings and explicit grants belong to this live workspace connection. Existing and new tool-enabled chats, including side chats, share them. Read-only side chats retain their existing restrictions.

- In SSH mode, choose **工作区操作** in the connection panel with the DSH workspace-write preset to use the Windows ACL write sandbox. It permits writes to the remote project and a private temporary directory. Reads and network access remain unrestricted by this sandbox. The first confined command automatically provisions the components over SSH. With `ask`, an explicit `sandbox_permissions: "require_escalated"` request and justification require one-time approval for a command outside the workspace. Failed commands are never replayed automatically.
- Use `localBase: "workspace"` to transfer files relative to the local DSH project. The default is the configured exchange directory. If it lies outside the local workspace it requires approval in workspace mode.
- `never` disables approval prompts and blocks out-of-scope operations in workspace mode. In a full-access main chat you may explicitly authorize this connection under **跟随会话**. Full-access chats in the workspace may then run arbitrary PowerShell commands with the Windows account's permissions. In SSH mode, workspace-limited chats keep their write sandbox and request their own one-time approvals outside it. Closing the original chat leaves the grant intact. Revoking, changing the remote mode or disconnecting clears it for the whole workspace. Reconnecting starts without a grant.
- `vm_status` reports the last verified workspace or reads a saved job result. `vm_push` and `vm_pull` transfer one file of up to 64 MiB. `vm_exec` starts a new Windows PowerShell 5.1 process for each call. The remote directory persists.
- Run `[Environment]::OSVersion.VersionString` through `vm_exec` as a first check. Review the target and command before approving. If a connection drops, check the job ID before retrying. A disconnect cannot guarantee that a remote process stopped.
- The sidebar was tested with isolated DSH Web profiles on 0.2.2-rc.5 and 0.3.0-rc.3. Custom builds still require verification. VM provisioning and screen viewing require separate tools.
- Automatic mode on Linux x64 or ARM64 downloads and verifies [rdcli v0.2.0](https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.2.0). The device password goes to that process via `RDC_PASSWORD`. Other processes under the same OS account or administrators may read it. Public servers may require an existing RustDesk login. Use HTTPS or localhost on a trusted machine. Manual mode avoids supplying the device password to the plugin.
- A Windows account's permissions apply to all remote commands. Use disposable test environments. Do not send credentials in chat or share raw logs. For a security report, use GitHub private reporting if enabled, or request a private contact without publishing details.

[Chinese setup guide](docs/setup.md) · [Test checklist](docs/testing.md) · [Third-party notices](THIRD_PARTY.md) · [MIT](LICENSE)

Independent community project by ulooln.

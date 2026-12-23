# DSH RustDesk Use

[中文](README.md) · [Older 0.2.0-beta.1 release](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.0-beta.1)

Run Windows builds and tests on a dedicated PC or VM from DeepSeek Harness on Linux. Connect once per DSH workspace to upload files, run native PowerShell and retrieve results across chats.

**Development version 0.2.1-beta.1 is experimental.** The Linux-to-Windows network path has not been verified end to end. Maintenance is best effort, with no promised update schedule. The sidebar and tool descriptions are in Chinese.

![RustDesk connection settings in DSH, with example values](docs/images/sidebar.png)

## Setup

1. Run the commands below in the current source directory under the same Linux account, `DSH_HOME` and profile as the Web service. Expect `0.2.1-beta.1`. Restart the Web service and hard-refresh the page. Keep the linked directory. For a packaged install, replace `"$PWD"` with the full path to the new TGZ. The old 0.2.0-beta.1 plugin has a footer button labelled “Windows 主机”. Its [Windows runner](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.0-beta.1) still works with this version.
2. On Windows x64 or ARM64, enable authorized RustDesk TCP tunneling and set up OpenSSH Server and PowerShell for a dedicated test user. After authentication, DSH checks the runner, sends missing files in blocks over SSH and verifies their integrity. For slow connections, choose **Windows 直接下载** under **运行时来源** to let Windows download the pinned Node.js binary from nodejs.org. Set **Windows 运行器目录** to a dedicated writable directory, or leave it blank to use `%USERPROFILE%\DshVM\runtime` or a complete existing `C:\DshVM`. Conflicting files are preserved.
3. On Linux, create a private exchange directory and install OpenSSH with `ssh-keyscan`, `ssh-keygen` and support for `SSH_ASKPASS_REQUIRE=force`. Existing SSH keys still work.
4. Open an existing chat and select **RustDesk 连接 → 添加主机**. Check the host alias, server, SSH user, key path and exchange directory. Use **连接** for automatic mode or **保存主机 → 手动隧道** for an existing RustDesk mapping.
5. On first use, compare the complete SHA256 fingerprint with the one on the trusted Windows console. Click **信任并连接** only if they match. The plugin saves the host key in `~/.ssh/known_hosts` and continues over the same tunnel. Changed keys block the connection.
6. If the server rejects the login key and offers both password and public key authentication, enter the standard local Windows account and password in **配置 Windows 登录密钥**. The plugin uses the password once to append a dedicated public key to that user's authorized keys. It then verifies key-only login. Writing to the shared administrators file requires a separate confirmation. Click a red error message for troubleshooting steps.

```sh
dsh plugin --profile web add "$PWD"
dsh plugin --profile web exec node -p "require('dsh-rustdesk-use/package.json').version"
```

## Runtime modes

Choose **精简模式** (lite) for SSH-only builds and unattended tests as account A. Choose **完整模式** (full) for the same tools plus tests that need the signed-in Windows desktop of a separate standard account B. The SSH tunnel stays connected. Commands, files and jobs all use one account at a time. Both modes share the workspace's access setting. Switching clears the full access grant and recent job list. Files stay with each account.

This build disables automatic helper staging. Use a trusted local [Windows kit](docs/windows.md) for B. A needs permission to forward to `127.0.0.1:49579` on that host. With B's desktop unlocked, type `P` and press Enter in the helper. Enter the one-use code within two minutes in **RustDesk 连接 → 运行模式 → 完整模式** on a trusted HTTPS or localhost page. Check `mode`, `user`, `root`, `capabilities` and `access.effect` in `vm_status`. If pairing drops, operations stop until you pair again or explicitly select lite mode.

Use `vm_exec` with `interactive=true` for window tests. It requires an unlocked desktop and permission to run outside the write sandbox. It does not provide a screen viewer or mouse and keyboard tools. New helpers can accept ordinary commands on a locked, still-connected session. Confined commands require locally verified sandbox components in B's helper directory. Missing components block confined commands while workspace file tools remain available.

## What to expect

Tool-enabled conversations in one DSH workspace share the connection, progress and latest job. Other workspaces connect independently. Disconnecting affects the entire current workspace. Authentication prompts stay with the initiating chat. Remote access settings and explicit grants belong to this live workspace connection. Existing and new tool-enabled chats, including side chats, share them. Read-only side chats retain their existing restrictions.

- In lite mode, choose **工作区操作** in the connection panel with the DSH workspace-write preset to use the Windows ACL write sandbox. It permits writes to the remote project and a private temporary directory. Reads and network access remain unrestricted by this sandbox. The first confined command automatically provisions the components over SSH. With `ask`, an explicit `sandbox_permissions: "require_escalated"` request and justification require one-time approval for a command outside the workspace. Failed commands are never replayed automatically.
- Use `localBase: "workspace"` to transfer files relative to the local DSH project. The default is the configured exchange directory. If it lies outside the local workspace it requires approval in workspace mode.
- `never` disables approval prompts and blocks out-of-scope operations in workspace mode. In a full-access main chat you may explicitly authorize this connection under **跟随会话**. Full-access chats in the workspace may then run arbitrary PowerShell commands with the Windows account's permissions. Workspace-limited chats keep their write restrictions and request their own one-time approvals outside it. Closing the original chat leaves the grant intact. Revoking, changing the remote mode or disconnecting clears it for the whole workspace. Reconnecting starts without a grant.
- `vm_status` reports the last verified workspace or reads a saved job result. `vm_push` and `vm_pull` transfer one file of up to 64 MiB. `vm_exec` starts a new Windows PowerShell 5.1 process for each call. The remote directory persists. `vm_process` lists the 50 most recent plugin jobs or checks a job ID. `vm_read`, `vm_search`, `vm_write` and `vm_apply_patch` handle a single UTF-8 file up to 1 MiB. A full overwrite requires the last read's SHA-256 digest. A patch must match exactly once.
- Run `[Environment]::OSVersion.VersionString` through `vm_exec` as a first check. Review the target and command before approving. If a connection drops, check the job ID before retrying. A disconnect cannot guarantee that a remote process stopped.
- The sidebar was tested with isolated DSH Web profiles on 0.2.2-rc.5 and 0.3.0-rc.3. Custom builds still require verification. VM provisioning and screen viewing require separate tools.
- Automatic mode on Linux x64 or ARM64 downloads and verifies [rdcli v0.2.0](https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.2.0). The device password goes to that process via `RDC_PASSWORD`. Other processes under the same OS account or administrators may read it. Public servers may require an existing RustDesk login. Use HTTPS or localhost on a trusted machine. Manual mode avoids supplying the device password to the plugin.
- A Windows account's permissions apply to all remote commands. Use disposable test environments. Do not send credentials in chat or share raw logs. For a security report, use GitHub private reporting if enabled, or request a private contact without publishing details.

[Chinese setup guide](docs/setup.md) · [Test checklist](docs/testing.md) · [Third-party notices](THIRD_PARTY.md) · [MIT](LICENSE)

Independent community project by ulooln.

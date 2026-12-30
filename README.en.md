# DSH RustDesk Use

[中文](README.md) · [Setup guide](docs/setup.md) · [Windows helper](docs/windows.md) · [Changes](CHANGELOG.md)

Build on Linux and run software tests on a dedicated Windows PC or VM from DeepSeek Harness. Chats in the same DSH workspace share a connection, including tool-enabled side chats. **Source version `0.2.3-beta.19`** is experimental. Install this version from source. The older GitHub Release has a different interface.

## Manual file transfers

Open **RustDesk 连接 → 文件传输** on a connected host. The left pane browses the machine running DSH, starting at the workspace. The right pane uses the pinned SSH account on Windows, even when the desktop helper runs under another account. This operator-only interface adds no model tools and requires no desktop pairing.

For many small files, select the containing folder and choose **压缩 → 压缩传输，完成后自动解压**. The source builds one ZIP per selection. SFTP transfers each archive, then the destination verifies it and extracts the contents. The other options keep the ZIP at the destination or create it in the current folder. All three preserve the originals. Allow temporary space for the ZIP on both hosts. Direct copies start as the directory is enumerated.

Drag files or directories to copy them. Shift-drag or cut and paste to move. Cross-machine moves reread the destination and verify SHA-256 before recycling the source. Linux uses the home trash. Windows uses a dedicated per-account `.dsh-file-trash` folder with restore in the panel, separate from Explorer's Recycle Bin. Cross-volume failures preserve the source. Reopen the panel in the same chat to manage transfers. Disconnecting or changing access or channels invalidates the panel.

Brief SFTP interruptions retry up to twice. After disconnecting or restarting DSH, open **文件传输** in the original workspace on the same host and SSH account. Select **▶** beside the pending transfer. Both endpoints verify the prefix before continuing. Completed ZIPs can be reused after rechecking the contents. Cancelling and cleaning up removes the saved progress.

## Choose a runtime

| Mode | Default command and file route | Computer Use |
| --- | --- | --- |
| SSH 通道 (`lite`) | SSH runner, no desktop login required | Unavailable |
| 交互桌面通道 (`full`) | Paired desktop helper | Unlocked desktop |
| 双通道 (`dual`) | Desktop, with explicit SSH operations | Unlocked desktop |

![Dual mode with different token levels for one Windows account](docs/images/accounts.png)

Connect as SSH user A, then pair the desktop of user B. A and B can be the same account. Both routes share files if they use the same Windows directory. In dual mode use `vm_exec` for desktop commands and `vm_ssh_exec` for noninteractive SSH commands. File tools default to the desktop and accept `channel: "ssh"`. Job IDs determine the route for result queries. Losing the desktop never silently redirects a command to SSH. Switching between desktop and dual reuses the pairing and clears grants.

- To change only the desktop, choose **桌面助手 → 更换桌面**. SSH stays connected. Operations pause until you pair with a new code from the target desktop or confirm **解除配对** to return to SSH.
- To change the SSH login, choose **主机连接 → SSH 登录账户 → 更换**, save and reconnect. Managed keys follow the account. A custom private key path stays as configured.

## Install and connect

Use the Linux account, `DSH_HOME` and profile of the DSH Web service. Use Node.js 22 or newer. Keep the linked source directory.

```sh
git clone https://github.com/ulooln/dsh-rustdesk-use.git
cd dsh-rustdesk-use
dsh plugin --profile web add "$PWD"
dsh plugin --profile web exec node -p "require('dsh-rustdesk-use/package.json').version"
```

For a linked checkout on `main`, use `git pull --ff-only`, verify the version, restart DSH Web and hard-refresh the page.

1. On Windows x64 or ARM64, enable authorized RustDesk TCP tunneling and set up OpenSSH Server and PowerShell for a dedicated test user. After authentication, DSH checks the runner, sends missing files in blocks over SSH and verifies their integrity. For slow connections, choose **Windows 直接下载** under **运行时来源** to let Windows download the pinned Node.js binary from nodejs.org. Set **Windows 运行器目录** to a dedicated writable directory, or leave it blank to use `%USERPROFILE%\DshVM\runtime` or a complete existing `C:\DshVM`. Conflicting files are preserved.
2. On Linux, create a private exchange directory and install OpenSSH with `ssh-keyscan`, `ssh-keygen` and support for `SSH_ASKPASS_REQUIRE=force`. Existing SSH keys still work.
3. Open an existing chat and select **RustDesk 连接 → 添加主机**. Check the host alias, server, SSH user, key path and exchange directory. Use **连接** for automatic mode or **保存主机 → 手动隧道** for an existing RustDesk mapping.
4. On first use, compare the complete SHA256 fingerprint with the one on the trusted Windows console. Click **信任并连接** only if they match. The plugin saves the host key in `~/.ssh/known_hosts` and continues over the same tunnel. Changed keys block the connection.
5. If the server rejects the login key and offers both password and public key authentication, enter the standard local Windows account and password in **配置 Windows 登录密钥**. The plugin uses the password once to check the user's `authorized_keys`. If additional accounts have access, review the file and accounts, then select **修复权限并重新连接** to remove the listed grants from this file. The plugin preserves existing keys, adds its key if missing and verifies key-only login. Writing to the shared administrators file requires a separate confirmation. Click a red error message for troubleshooting steps.

## Install or update the helper

After SSH authentication, DSH checks for the matching kit in the Windows runner directory. It transfers, verifies and extracts missing kits, then verifies and reuses them on reconnect. For an SSH-only setup, turn off **连接时自动准备桌面助手** under **编辑 → 高级设置**.

1. For the first install or if an older helper does not prompt, quit any old helper with `Q`. Open **RustDesk 连接 → 运行模式 → 交互桌面通道 / 双通道** and select **复制安装入口**. As desktop user B, press **Win + R**, paste the path, press Enter and check the source, version and visible logon startup setting before clicking **OK**.
2. Helpers installed this way check for updates while unlocked, idle and unpaired. Confirm to update and reopen, or cancel to keep the current version. Before pairing, DSH can show the prepared files and last paired version. Pair to verify the running version. Starting with helper `0.2.2-beta.4`, type `U` and press Enter to check again. End any active or pending pairing with `D` first.

DSH uploads the helper ZIP through the SFTP subsystem over the same SSH tunnel. It shows confirmed bytes and resumes after checking the remote prefix. If SFTP fails, DSH checks for a completed upload first. Otherwise Windows downloads the source files over HTTPS from a pinned GitHub commit and verifies them against the local manifest digest.

To upgrade an older helper, update the Linux plugin and reconnect first. Starting with `0.2.2-beta.7`, press **U** on the Windows desktop to check for an update without a DSH connection. If the local update directory has no newer version, the helper checks this repository and downloads the files. Background checks stay local. Both download paths need access to `raw.githubusercontent.com`. Review the version before confirming installation.

If preparation fails, expand **查看助手错误日志（已脱敏）** for the stage and error code. Select **重试准备助手** to retry over the existing SSH connection. An installed helper can still pair. Cancel any reinstall prompt that offers the same version and copy the new installer path from the panel.

Use a dedicated local runner directory writable only by trusted accounts and already readable by B. DSH leaves permissions unchanged. If B cannot open the entry, choose an appropriate **Windows 运行器目录** in advanced settings or use **手动获取 ZIP**. Use `Remove-Desktop.cmd` to disable logon startup.

A needs SSH forwarding to `127.0.0.1:49579` on the same machine. Type `P` and press Enter in the unlocked helper. Enter the code in the panel within two minutes and select **配对并切换**. Check `mode`, `user`, `root`, `capabilities` and `access.effect` in `vm_status`. For window tests, use `vm_exec` with `interactive=true`. These require an unlocked desktop and permission to operate outside the write sandbox. To get the new effects, disconnect the previous pairing, reconnect via SSH and accept the helper update on the Windows desktop before pairing again. The installed helper checks Koffi 3.1.1 at startup and downloads missing components from registry.npmjs.org. If verification fails, the panel explains why confined commands remain unavailable. For window interaction check `capabilities.computerUse` and use `vm_computer_use`. Update the desktop helper to `0.2.3-beta.19` or later and pair again. Use `getCapabilities` to see supported methods. Select a window with `getApps` and `getWindows`. Use `show` to restore a minimized window without requesting focus. On Windows x64, the helper can reuse a verified DSH native CUA 0.3.0-rc.5 installation. To install it separately, disconnect and type **N** in the installed helper. The optional download comes from registry.npmjs.org. The built-in Win32 restore path works offline. App approval cards are separate from system input consent.

With native CUA, call `listApps` for running apps or `findApps` with an optional `query` for installed apps. Both accept `limit` and `offset`. Pass the selected ID to `app.launch` to start an app without arguments. Confirm the launch in DSH. If `windowReady` is true, use the returned `appId` with `app.show`. Otherwise check `listApps` before retrying. Window access follows the actual executable's permission. If the choice is ambiguous, select a specific window with `getWindows` and `show`. Both restore methods work with Win32 when native CUA is unavailable.

When `getCapabilities.methods` includes `getAccessibilityTree`, read the selected window and use its latest tree `snapshotId` plus an `elementId` for `invoke`, `setValue`, `selectText` or `performAction`. These actions use native Windows UI Automation with application consent. They can change focus. Tree text is visible to the model. Tree references expire after two minutes and are separate from screenshot references. Unsupported actions never fall back to simulated input.

With beta.14 on both ends, check `multiWindowObservations` in `getCapabilities`. Each pairing retains up to four sets of observations, isolated by caller, app and window. You can switch windows and inspect `w.lastScreenshot` or `w.lastTree` without another capture. Each observation expires after two minutes. Refresh with `w.getScreenshot()` or `w.getAccessibilityTree()` whenever the UI changes.

With beta.10 on both ends, check `elementPointerMethods` and `independentSnapshots`. Use `w.listActions(id)` and `w.getActionSchema(name)` to inspect native actions. Use `w.mouseMove(id)` or `w.click(id)` to target the control directly. The single-step tool takes the latest tree's `snapshotId` and `elementId` in place of coordinates. The same window can retain one screenshot and one accessibility observation in either order. Check `treeRetained` on the screenshot before using an earlier element. An application can bring itself to the foreground while handling a background click. Verify the effect before taking another action.

With beta.11 on both ends and the verified native provider, `click` and `drag` accept `modifiers` (`ctrl`, `shift`, `alt`, `win`). Use `mouseButton` for left, middle or right drags. Native `scroll` takes `deltaLinesX` and/or `deltaLinesY` from −10 to 10. Positive values reveal content to the left or above. Legacy `lines` remains positive down. Choose one format per call. Older helpers reject new gestures before dispatch.

Check `windowMessageMethods` in `getCapabilities`. With the verified native provider, `mouseMove`, `click`, `drag`, `pressKey`, `sendKeyEvent` and `toggleMouse` default to window messages without requesting focus. The app may react by changing focus. Check the result before continuing. System input requires an explicit `useSystemInput: true`, a foreground window and separate consent. This is mandatory for `scroll`, `typeText` and `paste`. Unsupported background input stops without switching routes.

Check `getCapabilities.inputGap` for the idle intervals before activating or launching apps and sending system input. A verified native provider enables 30-second activity watches on selected windows. If `window_activity` blocks an action, wait for the user and take a new screenshot or read the accessibility tree before proceeding. Explicit key and button releases skip the wait.

Use `normalized: true` for window coordinates in thousandths (0–999) from a recent screenshot or accessibility tree. `relative` is an alias. Pass `holdMs` to `click` for up to 5000 ms total. For split events, use `direction: "down"` and then `"up"` on the same key or mouse button within 15 seconds. Position the virtual pointer with `mouseMove` before a background button press. The helper attempts cleanup on timeout, turn completion and disconnect. Native `paste` accepts plain text or HTML and replaces the Windows clipboard without restoring it.

Use `screenshot` with an image-capable model. Use the latest snapshot ID and its pixel coordinates for each pointer action. A blue border follows the foreground window across calls and fades at the end of the turn. Background input, system mouse actions and element operations with a verified location share one glowing arrow. It stays at the last valid position during screenshots, keyboard input and tree reads. Windows covering the target also cover its pointer.

The helper leaves the Windows cursor visible. System mouse input can move it and still requires separate consent. The status banner dims after ten idle seconds, brightens on the next action and fades out when the turn ends. Clicks pass through all overlays to the application underneath.

DSH asks in the conversation for access to each application, then separately for system input. In full access with **跟随会话**, a paired desktop can request application consent without a shell grant. A remembered app choice is bound to this workspace, remote host, desktop account and executable path. Remove it in **远程操作权限 → Computer Use 应用权限**. Input consent remains session-only. The desktop user can disconnect with D and Enter. Screenshots become model attachments and can include sensitive content.

## Persistent desktop programs

Check `smartWait` in `getCapabilities` after pairing. The Windows helper polls for a window, an element, text, or changes to the accessibility tree. For example, a button from `waitForElement` supports `await button.invoke({verify:{text:"Saved"}})`. The helper sends one action and checks the same window locally. A failed check preserves the dispatch status. Inspect the window before deciding what to do next.

Use `vm_cua_run_code` in desktop or dual mode. DSH runs the program in its local Node PTC process under the caller's sandbox policy. With full access the program also has full local access. Authorize the code or grant the connection in a trusted workspace. Application and system input approvals still apply to individual actions. Earlier helpers support only their existing actions.

```js
const apps = await cua.listApps()
inspect(apps.map(a => [a.id, a.displayName]))
```

In the same chat, use `const app = await cua.getApp(id)`, then `inspect(await app.getWindows())`. Select a window with `const w = await app.getWindow(windowId)`. Use `inspect(await w.getAccessibilityTree())` or `inspect(await w.getScreenshot())`. Await each step in order. A program can run up to 64 steps with a default 90-second deadline. Send `{"reset":true}` to release the environment. Revocation, disconnection and execution failures discard state. Already dispatched actions can still take effect. [Object API and examples in Chinese](docs/setup.md#在对话中连续操作窗口)

With beta.13 on both ends, the paired Windows adapter and the current caller's native connection stay warm for up to two idle minutes. Each action still checks the desktop and target. See `timings` on single actions and `actions[i].timings` on programs. [Benchmark and setup](docs/testing.md#computer-use-性能对照)

With beta.12 on both ends, `app.getWindows()` includes screen bounds and visibility. Check `windowBounds` and `appActionSchema` in `cua.getCapabilities()`. A screenshot exposes its DSH `attachmentId`, mapped read-only `path` when available, and file `width` and `height`. Use `pixelWidth` and `pixelHeight` for clicks on the model image. If `path` is null, `inspect(shot)` still works.

## Permissions and tools

Tool-enabled conversations in one DSH workspace share the connection, progress and latest job. Other workspaces connect independently. Disconnecting affects the entire current workspace. Authentication prompts stay with the initiating chat. Remote access settings and explicit grants belong to this live workspace connection. Existing and new tool-enabled chats, including side chats, share them. Read-only side chats retain their existing restrictions.

- Check `vm_status.channels` for each account, session, integrity level and effective access. A high-privilege SSH token requires separate consent, even for the same account. With full access and `never`, authorize the connection under **跟随会话**, then open **高权限通道** and review the five-second warning. Revoke this grant separately at any time. Chats with `ask` require one-time approval for each high-privilege SSH operation. The plugin does not elevate the desktop helper.
- In SSH mode, choose **工作区操作** in the connection panel with the DSH workspace-write preset to use the Windows ACL write sandbox. It permits writes to the remote project and a private temporary directory. Reads and network access remain unrestricted by this sandbox. The first confined command automatically provisions the components over SSH. With `ask`, an explicit `sandbox_permissions: "require_escalated"` request and justification require one-time approval for a command outside the workspace. Failed commands are never replayed automatically.
- Use `localBase: "workspace"` to transfer files relative to the local DSH project. The default is the configured exchange directory. If it lies outside the local workspace it requires approval in workspace mode.
- `never` disables approval prompts and blocks out-of-scope operations in workspace mode. In a full-access main chat you may explicitly authorize this connection under **跟随会话**. Full-access chats in the workspace may then run arbitrary PowerShell commands with the Windows account's permissions. Workspace-limited chats keep their write restrictions and request their own one-time approvals outside it. Closing the original chat leaves the grant intact. Revoking, changing the remote mode or disconnecting clears it for the whole workspace. Reconnecting starts without a grant.
- `vm_status` reports the last verified workspace or reads a saved job result. `vm_push` and `vm_pull` transfer one file of up to 64 MiB. `vm_exec` starts a new Windows PowerShell 5.1 process for each call. The remote directory persists. `vm_process` lists the 50 most recent plugin jobs or checks a job ID. `vm_read`, `vm_search`, `vm_write` and `vm_apply_patch` handle a single UTF-8 file up to 1 MiB. A full overwrite requires the last read's SHA-256 digest. A patch must match exactly once.
- Run `[Environment]::OSVersion.VersionString` through `vm_exec` as a first check. Review the target and command before approving. If a connection drops, check the job ID before retrying. A disconnect cannot guarantee that a remote process stopped.
- The Linux-to-Windows path with either account setup still requires live verification. The sidebar was tested with isolated DSH Web profiles on 0.2.2-rc.5 and 0.3.0-rc.3. Custom builds still require verification. VM provisioning and screen viewing require separate tools.
- Automatic mode on Linux x64 or ARM64 downloads and verifies [rdcli v0.2.0](https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.2.0). The device password goes to that process via `RDC_PASSWORD`. Other processes under the same OS account or administrators may read it. Public servers may require an existing RustDesk login. Use HTTPS or localhost on a trusted machine. Manual mode avoids supplying the device password to the plugin.
- A Windows account's permissions apply to all remote commands. Use disposable test environments. Do not send credentials in chat or share raw logs. For a security report, use GitHub private reporting if enabled, or request a private contact without publishing details.

[Chinese setup guide](docs/setup.md) · [Test checklist](docs/testing.md) · [Third-party notices](THIRD_PARTY.md) · [MIT](LICENSE)

Independent community project by ulooln.

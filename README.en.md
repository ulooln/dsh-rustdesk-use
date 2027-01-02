<p align="center"><img src="icon.svg" width="72" height="72" alt="DSH RustDesk Use"></p>

# DSH RustDesk Use

[中文](README.md) · [Setup and troubleshooting](docs/setup.md) · [Windows helper](docs/windows.md) · [Computer Use](docs/computer-use.md) · [File transfers](docs/files.md) · [Changes](CHANGELOG.md)

**0.2.4 stable · main** · [Release notes](docs/releases/v0.2.4.md) · [Packages and checksums](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.4) · [Development branch](https://github.com/ulooln/dsh-rustdesk-use/tree/dev)

Use DeepSeek Harness (DSH) on Linux, Windows or macOS to build and test software on a Windows PC or VM. RustDesk supplies the TCP tunnel. OpenSSH authenticates the host and login account. Pair an optional helper for tests that require an interactive desktop.

Chats in the same DSH workspace share a connection. You can send a build from the main chat, run tests in a tool-enabled side chat, then retrieve the exit code and logs in either chat.

## Choose a channel

| Mode | Default execution account | Best for |
| --- | --- | --- |
| SSH 通道 · SSH | SSH login A | Unattended builds, CLI tools and test suites |
| 交互桌面通道 · Desktop | Signed-in desktop user B | Windows UI, editors, installers and input methods |
| 双通道 · Dual | B by default, A when explicitly selected | Preparing the test environment over SSH and testing the desktop in the same workspace |

All three start with an SSH connection. A and B may be the same user or different users. Even a single Windows account may have different access tokens on the two channels. Check `vm_status` for the actual accounts, integrity levels and working directories. Use a dedicated, recoverable test VM with standard accounts where possible.

## Install or upgrade on the DSH host

In the DSH desktop or Web plugin installer, enter `github:ulooln/dsh-rustdesk-use` to install the stable version. Switching from a beta requires changing the plugin source.

The host needs Node.js 22 or later (24 recommended) and the OpenSSH client including `ssh-keygen` and `ssh-keyscan`. Automatic tunneling supports x64 and ARM64 on Linux, Windows and macOS. For a source install, the example below uses the Web profile. Use the same service account, container, `DSH_HOME` and profile as your Web service. Replace `web` as needed.

On Windows, use PowerShell and the Windows OpenSSH Client optional feature. The plugin bundles `ssh2` for Windows password enrollment. No dependency build approvals are required. Linux and macOS use OpenSSH for enrollment. See the [host setup guide](docs/setup.md#2-准备主控端).

```sh
git clone --branch main https://github.com/ulooln/dsh-rustdesk-use.git
cd dsh-rustdesk-use
dsh plugin --profile web add "$PWD"
dsh plugin --profile web exec node -p "require('dsh-rustdesk-use/package.json').version"
```

- For a linked checkout, run `git pull --ff-only` on `main` in the original installation directory. Keep the directory in place.
- For a local archive, run `dsh plugin --profile web add "$PWD/dsh-rustdesk-use-0.2.4.tgz"` from the directory containing the TGZ. See the [build guide](docs/releasing.md).
- Confirm the version prints `0.2.4`. Restart the desktop app, or restart the Web service and hard-refresh your browser. Open **RustDesk 连接** below **自动化任务** in the sidebar.
- In the DSH GitHub installer, use `github:ulooln/dsh-rustdesk-use#dev` to opt into development builds. The default branch `main` tracks stable releases.
- SSH and the file panel work without the desktop helper. To upgrade the helper, disconnect with **D**. On stable `0.2.3`, press **U**. On `0.2.4-beta.2` through `beta.11`, press **C** to switch to `main`. On `beta.1`, update with **U** first. Confirm `0.2.4` on Windows and pair again with **P**. The plugin and helper have separate update channels.
- If workspace sandbox initialization fails, check the stage and reason in the Windows helper. Press **D** to disconnect, **R** to retry and **P** to pair again after verification.

## First connection

1. On Windows x64 or ARM64, enable RustDesk TCP tunneling, start OpenSSH Server and prepare a Windows login with access to PowerShell 5.1. The file panel needs the SFTP subsystem.
2. Open a DSH workspace. In **RustDesk 连接 → 添加主机**, enter the device ID, RustDesk password and Windows SSH username. Choose the public service, your own ID server and key, or the local client configuration. Select **连接** to start the tunnel. To use an existing tunnel, map a DSH host loopback port to Windows `127.0.0.1:22` and choose **连接已有隧道**.
3. Check the SSH host fingerprint from a trusted Windows console before accepting it. For an ED25519 host key, use `ssh-keygen -lf "$env:ProgramData\ssh\ssh_host_ed25519_key.pub" -E sha256` in PowerShell. If prompted to provision a login key, enter the Windows account password in the trusted panel. Review any proposed changes to `authorized_keys` permissions before confirming.
4. Wait for the panel to confirm the host and workspace. The default runner location is `%USERPROFILE%\DshVM\runtime`. Advanced settings can change its location or let Windows fetch the pinned Node.js executable directly.
5. Choose an access policy. For a first check, ask the model to run `vm_status`, report the selected host and user, then run `Get-Date` with `vm_exec`. Check the exit code.

Keep device passwords, Windows passwords and pairing codes out of chat. Use localhost or a trusted HTTPS connection. For failures, click **查看原因** and review the redacted log by stage.

## Install and pair the desktop helper

For SSH-only use you can disable **连接时自动准备桌面助手**. Desktop and dual modes require SSH forwarding to Windows loopback `127.0.0.1:49579` on the same machine.

1. With A connected, DSH checks the helper package and uploads missing files using SFTP. If the transfer is incomplete, Windows can fetch the pinned source over HTTPS and verify the manifest.
2. Under **运行模式**, choose desktop or dual mode and select **复制安装入口**. On B's unlocked, standard-privilege desktop, press **Win + R**, paste the entry and review the source, version and login-startup settings. B must be able to read the prepared package. If needed, use **手动获取 ZIP** instead.
3. In the helper, press **P** and Enter. Type the one-time code into **配对并切换** within two minutes. For desktop commands that need an unlocked session, use `vm_exec` with `interactive: true`.

**D** disconnects and **Q** exits. The helper installs under `%LOCALAPPDATA%\DshDesktop`. `Remove-Desktop.cmd` removes the current user's startup shortcut and leaves the files in place. Changing the desktop account preserves the SSH login. Changing the SSH account requires reconnecting.

## Computer Use

Run `inspect(await cua.getCapabilities())` in `vm_cua_run_code`. If only the single-action tool is available, call `vm_computer_use({method:"getCapabilities"})`. Check `methods`, `native.available` and `smartWait`. For native accessibility on Windows x64, the verified provider is `0.3.0-rc.5`. If missing, disconnect with **D**, install with **N** in the helper, and pair again with **P**.

Use `vm_status({help:"cua"})` for the local index, `help:"objects"` for examples and `help:"windows"` for cross-window checks. These sections are loaded on demand, even offline.

With the DSH Node PTC runtime, `vm_cua_run_code` keeps objects across calls in the same chat and pairing. Assuming `app` is an authorized, running app selected with `cua.getApp`, adapt the labels to the actual window.

```js
const win = await app.waitForWindow({title: "Settings"})
const save = win.locator({role: "Button", name: "Save"})
const result = await save.invoke({verify: {text: "Saved", timeoutMs: 8000}})
inspect(result.verification)
```

When `smartWait.locator` includes `invoke`, the helper finds the unique enabled control, invokes it once and checks the same window in a single request. A saved locator resolves again on each call. If verification fails, inspect the actual result before attempting another action. `dispatched` reports delivery and `verification.verified` reports whether the condition was observed.

With `smartWait.transitions`, use `verify: {windowOpened: {dialog: true, titleIncludes: "Save As"}}` to wait for a new dialog owned by the selected window. The helper excludes existing windows with the same title. When `smartWait.changed` is available, add `changed: true` to the example above to stop before clicking if “Saved” is already present.

Background window messages are the default on supported applications. System input requires `useSystemInput: true` and separate consent. `scroll`, `typeText` and `paste` require system input. Paste replaces the Windows clipboard. App consent and system input consent are separate from command access.

## Manual file transfers

Select **RustDesk 连接 → 文件传输**. The left pane shows the DSH service host, which may be different from the machine running the browser. The right pane always uses the verified Windows SSH account A. This user-operated interface works without desktop pairing.

- Send or retrieve files directly. Drag between panes to copy, or hold Shift to move. Use the address bar, multi-select, rename and clipboard shortcuts as in a file manager.
- For many small files, select the folder and choose **压缩 → 压缩传输，完成后自动解压**. Each top-level item becomes a separate ZIP. Allow space for both the archive and extracted data.
- After a disconnect, reconnect the same workspace, host and SSH account. Click **▶** on the pending transfer. The plugin compares SHA-256 hashes, resends only damaged blocks and missing data, then verifies the complete file, directory or ZIP before publishing it. Click **续传详情** to see the repair offsets and bytes reused.
- Restore deleted items in the source pane. Linux uses the desktop trash format. Windows and macOS use `.dsh-file-trash` under the respective account’s home directory. Cross-machine moves verify the destination before recycling the source.

## Permissions and tools

Connection-level access is shared by chats in the workspace. Each caller remains subject to its DSH policy. Read-only mode permits local status and help only. Workspace mode restricts writes and deletion for supported commands, while reads and network access remain possible. A missing write sandbox blocks restricted commands.

The `never` policy cannot present per-action approvals. A full-access main chat can explicitly authorize the current connection under **跟随会话**. Elevated SSH requires an additional grant. Switching modes or disconnecting clears the current full and elevated grants. Previously started processes may continue running.

Tool availability follows each workspace's connection, channels and caller permissions. Only `vm_status` is offered offline. A paired desktop prefers the object API and offers the single-action tool when code execution is unavailable and desktop access is allowed. Hosts without scoped tools or with `legacyTools: true` in the plugin settings retain the original 12 tools and names.

| Tools | Purpose |
| --- | --- |
| `vm_status` | Inspect the connection, list recent jobs with `jobs:true`, query one `job`, or request local `help` |
| `vm_exec`, `vm_ssh_exec` | Run PowerShell with a 120-second default timeout, up to 900 seconds. The explicit SSH tool is for dual mode |
| `vm_read`, `vm_search`, `vm_write`, `vm_apply_patch` | Read, search and edit UTF-8 workspace files |
| `vm_transfer` | Upload with `direction:"push"` or download with `direction:"pull"`, up to 64 MiB per file |
| `vm_cua_run_code` or `vm_computer_use` | Run a persistent program of up to 64 sequential steps or perform one desktop action |

Windows workspaces are under `%USERPROFILE%\DshVM\work\<project>`. Different user directories do not sync automatically. Dual-mode file tools accept `channel: "ssh"`. The plugin never retries a failed command on the other channel.

[0.2.4 release notes](docs/releases/v0.2.4.md) · [Testing](docs/testing.md) · [Security](SECURITY.md) · [Dependencies](THIRD_PARTY.md) · [Issues](https://github.com/ulooln/dsh-rustdesk-use/issues)

An independent community plugin, distributed under the [MIT license](LICENSE). Report sensitive issues privately and redact identifiers, account names, paths and credentials.

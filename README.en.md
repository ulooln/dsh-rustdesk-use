# DSH RustDesk Use

[中文](README.md) · [GitHub pre-release](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.0-beta.1)

Move a Windows build or test to a dedicated Windows PC or VM while staying in the same DeepSeek Harness conversation on Linux. Upload a file, run native PowerShell, inspect the exit code and bring the report back.

**v0.2.0-beta.1 is experimental.** The Linux-to-Windows network path has not been verified end to end. Maintenance is best effort, with no promised update schedule. The sidebar and tool descriptions are in Chinese.

![RustDesk connection settings in DSH, with example values](docs/images/sidebar.png)

## Setup

1. Download the TGZ, Windows ZIP and `SHA256SUMS` from the [release page](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.0-beta.1). In the same directory on Linux run the commands below. Restart your Web profile. Keep the TGZ at its original path for future reinstalls.
2. On the Windows test machine, enable authorized RustDesk TCP tunneling and set up Windows OpenSSH Server for a dedicated standard user. Place `runner.mjs`, `wire.mjs` and an independently obtained Node.js 22 or 24 `node.exe` in `C:\DshVM` with read and execute access. Only the two scripts ship in the Windows ZIP.
3. On Linux, create a private exchange directory. Install the account's SSH public key on Windows and pin the verified server host key in the Linux user's `~/.ssh/known_hosts` using the alias `dsh-vm-win11` if the host is named `win11`. Keep the login private key on Linux.
4. Open an existing chat and select **RustDesk 连接 → 添加主机**. Check the host alias, server, SSH user, key path and exchange directory. Use **连接** for automatic mode or **保存主机 → 手动隧道** for an existing RustDesk mapping.

```sh
sha256sum -c SHA256SUMS
dsh plugin --profile web add ./dsh-rustdesk-use-0.2.0-beta.1.tgz
```

## What to expect

- `vm_status` reports the last verified workspace or reads a saved job result. `vm_push` and `vm_pull` transfer one file of up to 64 MiB. `vm_exec` starts a new Windows PowerShell 5.1 process for each call. The remote directory persists.
- Run `[Environment]::OSVersion.VersionString` through `vm_exec` as a first check. Review the target and command before approving. If a connection drops, check the job ID before retrying. A disconnect cannot guarantee that a remote process stopped.
- Only DSH Web 0.2.2-rc.5 has been checked for UI integration. The plugin does not provision VMs or automate interactive desktops.
- Automatic mode on Linux x64 or ARM64 downloads and verifies [rdcli v0.2.0](https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.2.0). The device password goes to that process via `RDC_PASSWORD`. Other processes under the same OS account or administrators may read it. Public servers may require an existing RustDesk login. Use HTTPS or localhost on a trusted machine. Manual mode avoids supplying the device password to the plugin.
- A Windows account's permissions apply to all remote commands. Use disposable test environments. Do not send credentials in chat or share raw logs. For a security report, use GitHub private reporting if enabled, or request a private contact without publishing details.

[Chinese setup guide](docs/setup.md) · [Test checklist](docs/testing.md) · [Third-party notices](THIRD_PARTY.md) · [MIT](LICENSE)

Independent community project by ulooln.

# 更新记录

## v0.2.0-beta.3

- 「RustDesk 连接」的导航项单独注册。缺少布局服务或弹窗插槽时，可从「自动化任务」下方进入主面板管理连接。
- 补充源码目录安装、检查 Web 实际加载版本和旧版升级说明。

## v0.2.0-beta.2

- 左侧栏的「RustDesk 连接」位于「自动化任务」下方，收起侧栏时显示图标。点击后仍打开原有连接弹窗。

## [v0.2.0-beta.1](https://github.com/ulooln/dsh-rustdesk-use/releases/tag/v0.2.0-beta.1)

本次为 GitHub 测试版。项目按需维护，没有固定更新周期。

- dsh Web 左侧栏可添加和移除 Windows 测试主机，选择公共、自建或本机 RustDesk 服务器设置。
- Linux 主控端可通过 rdcli 管理 TCP 隧道，或接入手动建立的本机映射。通过 SSH 核对 Windows 主机和用户身份。
- 当前对话可以调用 `vm_status`、`vm_push`、`vm_exec`、`vm_pull`。支持查询任务记录、传输文件、执行 PowerShell 命令并读取退出码。
- 提供独立的 dsh 插件包、Windows 脚本包和 SHA-256 校验文件。增加中英文介绍、部署说明和[实机测试清单](docs/testing.md)。

**已知限制**　真实的 Linux 到 Windows 自动隧道仍待验证。每次处理一个文件，最大 64 MiB。每次执行使用独立的 PowerShell 进程，不支持交互式桌面测试。

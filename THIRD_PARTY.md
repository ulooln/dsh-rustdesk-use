# 外部组件与来源

本项目为独立社区插件，与 DeepSeek、RustDesk 及 rdcli 项目没有官方隶属关系。名称和图标属于各自权利人。截图中的宿主界面来自 DeepSeek Harness，连接数据为演示值。

| 组件 | 用途与分发方式 |
| --- | --- |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | 宿主提供工具注册、连接、审批和 React 环境。插件不捆绑宿主。 |
| [RustDesk](https://github.com/rustdesk/rustdesk) | 用户另行安装客户端，负责被控端授权和手动隧道。插件不分发客户端。 |
| [rdcli v0.2.0](https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.2.0) | 自动模式在 Linux 主控端按需从上游获取独立进程。上游采用 [AGPL-3.0](https://github.com/4nkitd/rustdesk-cli/blob/v0.2.0/LICENSE)，见[对应源码](https://github.com/4nkitd/rustdesk-cli/tree/v0.2.0)。未随此仓库、插件包或 Windows 包分发。 |
| [OpenSSH](https://www.openssh.com/) 和 [Node.js](https://nodejs.org/) | 由用户在各自系统上提供。Windows 包不包含 node.exe。 |

## 自动下载核对

以下值对应 rdcli 的 [v0.2.0 发布清单](https://github.com/4nkitd/rustdesk-cli/releases/download/v0.2.0/checksums.txt)，与插件的 `managed.mjs` 一致。这里的版本号属于第三方组件。

| Linux 文件 | SHA-256 |
| --- | --- |
| `rdcli-linux-amd64` | `bb7378807a7dc120ce62ddc8c6363c7f99acf16d98f4b721e3c2d9f1180e66eb` |
| `rdcli-linux-arm64` | `4549eb26eec98895a140763a8222b7ee2dd6f26af6e68ac5f84f6eef2f221878` |

每次启动前都会校验文件。下载被阻止时可按 [部署指南](docs/setup.md) 离线放置上游文件，或使用 RustDesk 桌面客户端的手动隧道。

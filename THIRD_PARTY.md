# 外部组件与来源

本项目为独立社区插件，与 DeepSeek、RustDesk 及 rdcli 项目没有官方隶属关系。名称和图标属于各自权利人。截图中的宿主界面来自 DeepSeek Harness，连接数据为演示值。

| 组件 | 用途与分发方式 |
| --- | --- |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | 宿主提供工具注册、连接、审批和 React 环境。插件不捆绑宿主。 |
| [RustDesk](https://github.com/rustdesk/rustdesk) | 用户另行安装客户端，负责被控端授权和手动隧道。插件不分发客户端。 |
| [rdcli v0.2.0](https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.2.0) | 自动模式在 Linux 主控端按需从上游获取独立进程。上游采用 [AGPL-3.0](https://github.com/4nkitd/rustdesk-cli/blob/v0.2.0/LICENSE)，见[对应源码](https://github.com/4nkitd/rustdesk-cli/tree/v0.2.0)。未随此仓库、插件包或 Windows 包分发。 |
| [rdcli v0.5.0](https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.5.0) | Windows 和 macOS 主控端按需下载上游程序用于回环端口映射。[对应源码](https://github.com/4nkitd/rustdesk-cli/tree/v0.5.0)及[许可证](https://github.com/4nkitd/rustdesk-cli/blob/v0.5.0/LICENSE)由上游提供。安装包不包含该程序。 |
| [ssh2 2.0.0](https://www.npmjs.com/package/ssh2/v/2.0.0) | Windows 主控端首次用密码配置登录密钥时加载。采用上游的非原生扩展路径，使用 [MIT 许可](https://github.com/mscdex/ssh2/blob/master/LICENSE)。[插件内置文件](vendor/ssh2.cjs)与[依赖许可](vendor/ssh2.NOTICES.txt)由仓库的 `scripts/build-ssh2.mjs` [独立构建](docs/releasing.md)，不随 Windows 助手分发。 |
| [OpenSSH](https://www.openssh.com/) 和 [Node.js](https://nodejs.org/) | 主控端需有 OpenSSH 和 Node.js。Windows 测试机缺少 node.exe 时默认由主控端通过 SSH 部署，也可选择让测试机直接下载并校验。仓库及标准脚本包不含二进制文件。 |

## DeepSeek Harness Node PTC

`vm_cua_run_code` 通过宿主的 `@deepseek-ai/dsh-ptc-runtime-node` 或兼容的持久 Node PTC 服务运行。[原生 CUA 工具注册与对象 API](https://github.com/deepseek-ai/deepseek-harness/tree/main/packages/computer-use/cua/src) 用作接口参考。插件自行实现远程对象适配，不捆绑运行时，也不会把运行时安装到 Windows 助手目录。

## DeepSeek Harness Computer Use

Windows 助手可复用 [@deepseek-ai/dsh-cua-windows 0.3.0-rc.5](https://www.npmjs.com/package/@deepseek-ai/dsh-cua-windows/v/0.3.0-rc.5) 的原生组件（MIT）。本插件根据其 `native-runtime.ts` 和 `native-transport.ts` 实现了限定操作的协议适配。组件及依赖由桌面用户选择从 npm 获取或使用已有安装，未打入插件与助手安装包。

本插件复用并改编 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/computer-use) 的 MIT 许可源码，基准提交为 `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`。

- [cua](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/computer-use/cua/src) 的 `application-access.ts`、`system-input.ts`、`locales.ts` 和 `client/ApplicationApproval.tsx` 提供授权问题、记住选择及系统输入的交互约定。插件使用宿主现有的审批卡，远程应用权限独立保存。
- [cua-windows 的 Input.cs](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/computer-use/cua-windows/native/entry/Input.cs) 提供窗口按键投递和修饰键处理逻辑。助手适配了已有窗口的接收控件校验，省略会改变焦点的 `SetFocus`。
- [cua-animations](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/computer-use/cua-animations) 的 `src/index.ts`、`Presence.cs`、`Win32.cs`、`WindowFeedback.cs`、`PointerMotion.cs` 提供轮次清理、持有者、淡出、窗口层级和指针移动曲线。动画握手参照 `cua/src/native-client.ts` 和 `cua-windows/native/entry/OperationPrepare.cs`。Windows 端适配为 PowerShell 5.1 可编译的 C#，使用现有的透明图层和光标保护，不分发上游桌面程序。

```text
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 自动下载核对

Windows 运行时采用 [Node.js v24.22.1](https://nodejs.org/dist/v24.22.1/)，摘要来自[官方清单](https://nodejs.org/dist/v24.22.1/SHASUMS256.txt)。下载与缓存命中均在上传前校验。参见 [Node.js 许可](https://github.com/nodejs/node/blob/v24.22.1/LICENSE)。

| Windows 文件 | SHA-256 |
| --- | --- |
| `win-x64/node.exe` | `d702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5` |
| `win-arm64/node.exe` | `8bea91dc437fe01e7d92ef0efc6c9eaf654369aaba9b2d3e9841552ea7b95a00` |

以下值对应 rdcli 的 [v0.2.0 发布清单](https://github.com/4nkitd/rustdesk-cli/releases/download/v0.2.0/checksums.txt)，与插件的 `managed.mjs` 一致。这里的版本号属于第三方组件。

| Linux 文件 | SHA-256 |
| --- | --- |
| `rdcli-linux-amd64` | `bb7378807a7dc120ce62ddc8c6363c7f99acf16d98f4b721e3c2d9f1180e66eb` |
| `rdcli-linux-arm64` | `4549eb26eec98895a140763a8222b7ee2dd6f26af6e68ac5f84f6eef2f221878` |

Windows 和 macOS 对应 [rdcli v0.5.0 发布文件](https://github.com/4nkitd/rustdesk-cli/releases/tag/v0.5.0)。

| 主控端文件 | SHA-256 |
| --- | --- |
| `rdcli-windows-amd64.exe` | `288d36b24e4a2ba8659656e38f0bc3f0d911896b8cf22f1872bcb114f622cb05` |
| `rdcli-windows-arm64.exe` | `6ba29a3aed2319bad32864572962161029af8cd63aef3e3d32f6a1ced65ec8b0` |
| `rdcli-darwin-amd64` | `dacde969f42f42288b6b4818d39bae08dce543960ae63424614ff26fe2d39af2` |
| `rdcli-darwin-arm64` | `077caf0b0e2c6a0c06e9fd8044e7e4bbfc719193adff85a36d81255a9015f58b` |

每次启动前都会校验文件。下载被阻止时可按 [部署指南](docs/setup.md) 离线放置上游文件，或使用 RustDesk 桌面客户端的手动隧道。

## 工作区写入沙箱

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 Windows ACL 命令行运行器和相关 Win32 进程模块采用 MIT 许可。插件包含由 `@deepseek-ai/dsh-sandbox-windows-acl/runner` 0.2.2-rc.5 打包的 [JavaScript 文件](vendor/windows-acl.mjs)，文件头保留上游版权和许可。构建时移除未使用的技能注册依赖，改为从运行器同目录加载固定架构的 Koffi 原生库。使用对应版本的 dsh 依赖和 esbuild 0.28.2 时，可执行 `node scripts/build-acl.mjs <dsh 的 node_modules> <esbuild 的 node_modules>` 重新生成。

[Koffi](https://github.com/Koromix/koffi) 3.1.1 的原生库在精简模式下由 dsh 主机按需下载，完整模式下由安装版桌面助手启动时按需下载。插件校验整个 npm 压缩包，从中解出单个文件并核对 SHA-256。不会执行 npm 安装脚本。精简模式的被控端通过 SSH 接收并校验。精简模式离线使用时，将对应包中的 `package/win32_<架构>/koffi.node` 按下表重命名并放入 `$DSH_HOME/rustdesk-use/bin/`。默认 `DSH_HOME` 为 `~/.dsh`。完整模式离线使用时，将同名文件放到桌面账户的 `%LOCALAPPDATA%\DshDesktop` 目录，重新启动助手并配对。

| 官方包 | 本地缓存文件 | 原生文件 SHA-256 |
| --- | --- | --- |
| [Windows x64](https://registry.npmjs.org/@koromix/koffi-win32-x64/-/koffi-win32-x64-3.1.1.tgz) | `koffi-3.1.1-x64.node` | `eb0587c804bb76262968bf83028528da4dc2d4322f558845cce205c709e2ba20` |
| [Windows ARM64](https://registry.npmjs.org/@koromix/koffi-win32-arm64/-/koffi-win32-arm64-3.1.1.tgz) | `koffi-3.1.1-arm64.node` | `06d55ea790a472878a99eb33d50e15a90527d3db7c22e83acc4e0784b41a7720` |

```
MIT License

Copyright (C) 2026  Niels Martignène <niels.martignene@protonmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the “Software”), to deal in
the Software without restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the
Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.
```

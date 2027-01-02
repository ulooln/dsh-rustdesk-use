# 构建与核验

[版本说明](releases/v0.2.3.md) · [验证清单](testing.md) · [安装指南](setup.md#3-安装插件)

从仓库根目录运行以下命令。建议使用 Node.js 24 和 Python 3.9 或更高版本。Windows 上可将 `python3` 换成 `python`。构建只使用标准库和仓库文件，无需发布到 npm。

## 直接从已提交的源码打包

插件 TGZ 已包含 `vendor/ssh2.cjs` 和 `vendor/ssh2.NOTICES.txt`。Windows 助手 ZIP 无需这两个主控端文件。

使用仓库已有的 `windows-update.json`，正常构建无需重写更新清单。

仅维护者更新 Windows 登录库时才需重新生成内置组件。在仓库根目录执行 `npm ci --prefix scripts/ssh2-build --ignore-scripts` 和 `node scripts/build-ssh2.mjs`，再运行 `node --test test/platform.test.mjs`。独立锁文件固定构建依赖和校验值。打包时排除两个可选原生扩展，沿用 ssh2 自带的回退实现。构建目录不会随插件安装。

构建并核验两个安装包。

```sh
python3 -B scripts/package.py
cd dist
sha256sum -c SHA256SUMS
```

在 Windows PowerShell 的仓库根目录也可以核对两个文件。

```powershell
Get-Content -LiteralPath .\dist\SHA256SUMS | ForEach-Object {
    $expected, $file = $_ -split '  ', 2
    $actual = (Get-FileHash -LiteralPath (Join-Path .\dist $file) -Algorithm SHA256).Hash
    if ($actual -ne $expected) { throw "文件校验失败 $file" }
    Write-Output "通过 $file"
}
```

| 文件 | 用途 |
| --- | --- |
| `dsh-rustdesk-use-0.2.4-beta.11.tgz` | 安装在 DSH 服务端。内容由 `package.json` 的 `files` 字段决定，归档前缀是 `package/` |
| `dsh-rustdesk-use-windows-0.2.4-beta.11.zip` | 需要交互桌面时可在目标机手动安装。内含助手、运行器脚本、安装和移除入口、清单与离线说明 |
| `SHA256SUMS` | 校验同批构建的两个文件。请从可信来源取得校验清单 |

可以把输出目录作为第一个参数，例如 `python3 -B scripts/package.py ./dist-local`。脚本回读安装包并核对文件和版本。ZIP 与面板使用同一份 Windows 组件清单。安装脚本可以在解压后的目录运行 `.\desktop-setup.ps1 -VerifyOnly` 做只读检查。

## 维护者升级版本

1. 以 `package.json` 为版本来源，核对两份 README、部署指南、Windows 离线说明、版本说明和更新记录。插件包需要包含文档引用的相对路径文件。历史记录保留原版本。
2. 在本地提交 Windows 组件及其依赖、文档和版本号。执行 `node scripts/pin-desktop.mjs`，从这个提交重建 Windows 清单，核对工作树并写出 `windows-update.json`。它包含版本、来源提交和清单摘要。
3. 检查两次提交之间的差异。若又改动了 Windows 包中的内容，包括 `docs/windows.md`、`THIRD_PARTY.md` 和嵌入的 `desktop-window.cs`，先提交变更，再生成一次清单。保留被引用的源码提交，避免合并压缩后导致下载来源失效。
4. 在配好[测试环境](testing.md#从源码复查)的主机运行 `npm test`，检查失败、取消和跳过项。使用上面的打包命令生成并核验 TGZ、ZIP 和 SHA-256 校验文件。复查测试版升级、已安装同版、拒绝降级和清单不匹配。
5. 提交更新清单。推送时保证来源提交和包含清单的提交都可从目标分支访问。稳定版助手读取 `main/windows-update.json`，测试版助手读取 `dev/windows-update.json`。两个通道都按固定提交获取文件，不依赖 GitHub Release。

### 分支与版本

- 日常开发和测试版推送至 `dev`，使用 `x.y.z-beta.N`，定向运行受影响的测试。Beta 不创建正式发布。
- 发布稳定版时，从已验证的开发提交准备 `x.y.z`、正式版文档和对应清单，完成完整回归后再更新 `main`。避免把 Beta 版本或仅修改版本号但缺少配套清单的分支头推到 `main`。
- 切换到下一轮开发前，重新核对 `dev` 的版本和更新清单。不要把一个通道的清单复制到另一个通道。
- 复查手动切换。用 **C** 验证测试版到 `main` 当前稳定版的回退、取消与清单校验失败。确认 **U** 和定时检查仍拒绝跨通道更新及降级。

## 分发检查

- 源码安装用户先确认实际 Web profile 和插件版本。手动更新助手时在 Windows 确认目标版本，再配对检查运行中的版本。
- 如需发布 GitHub Release，标签应指向包含最终更新清单的提交。使用同一提交生成的两个包和 `SHA256SUMS`，附上对应版本说明。正式版不要勾选预发布。
- 核对变更中没有真实主机配置、凭据、测试结果、未脱敏截图和本地构建目录。不要将本机回环验证描述为双机网络实测。

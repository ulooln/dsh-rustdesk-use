# 从源码构建 GitHub 测试版

在完整源码仓库根目录操作。构建使用 Python 标准库和 Node.js 22 或更新版本，测试使用 Node.js。安装插件时无需 Python。打包脚本只写本地文件，不访问仓库，也不发布到 npm。

## 1. 核对版本

版本以 `package.json` 为准。核对中英文 README、更新记录和部署教程中的版本与文件名。检查截图仅含示例值。

## 2. 准备在线更新信息

从 `0.2.2-beta.7` 起，先把版本号和本版 Windows 助手所需的全部源码提交到本地 Git，再在仓库根目录运行 `node scripts/pin-desktop.mjs`。脚本从该提交重建文件清单并与工作树比较，生成 `windows-update.json`。把它随下一次提交推送到 main。保留清单引用的提交，避免压缩或改写该提交。若变更了 Windows 包内容，需要重新提交来源并刷新清单。检查、下载与验证都不依赖 GitHub Release。

## 3. 测试和打包

建议使用 Node.js 24 及 Python 3.9 或以上。按[测试清单](testing.md)配置本地开发环境。在 Windows 上可将 `python3` 换成 `python`。

```sh
npm test
python3 -B scripts/package.py
cd dist
sha256sum -c SHA256SUMS
```

脚本按照 `package.json` 的 `files` 字段制作带有 `package/` 前缀的 TGZ。Windows ZIP 与面板共用 `desktop-kit.mjs`，包含助手、运行器、安装与移除脚本、版本、校验清单和说明。脚本会重新读取压缩包并逐项对比，最后生成 `SHA256SUMS`。输出目录可用第一个参数指定。只使用本次生成的三个文件。

在隔离的 dsh Web profile 里加载新 TGZ，核对左侧栏及保存主机功能。在 Windows 端使用同版本 ZIP，按[部署指南](setup.md)和测试清单记录实机结果。在发布正文注明尚未验证的场景。

## 4. 可选的 GitHub 预发布

1. 只提交仓库源码。确认根目录包含 `package.json`、`LICENSE` 和 `.github/`，不包含本机凭据、主机清单、测试目录和安装包。
2. 在 GitHub 仓库的 About 中添加 `dsh-plugin` 主题。版本标签应指向打包所用源码的提交，避免重新使用已发布的标签。
3. 进入 Releases，建立新草稿。选择与本次版本相符的标签和说明。上传 TGZ、Windows ZIP 及 `SHA256SUMS`。
4. 勾选 **Set as a pre-release**。检查草稿中的仓库、标签、附件和链接，再由维护者决定何时发布。此仓库没有自动推送或发布流程。

参考 [dsh 插件发布指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md) 和 [GitHub Release 管理指南](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)。

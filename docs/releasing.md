# 从源码构建 GitHub 测试版

在完整源码仓库根目录操作。构建仅使用 Python 标准库，测试使用 Node.js。安装插件时无需 Python。打包脚本只写本地文件，不访问仓库，也不发布到 npm。

## 1. 核对版本

以本版为例，`package.json` 的版本是 `0.2.0-beta.1`，Git 标签是 `v0.2.0-beta.1`。核对 README、更新记录、部署教程、Windows 说明和 `docs/releases/v0.2.0-beta.1.md` 中的版本与下载文件名。检查截图仅含示例值。

## 2. 测试和打包

建议使用 Node.js 24 及 Python 3.9 或以上。按[测试清单](testing.md)配置本地开发环境。在 Windows 上可将 `python3` 换成 `python`。

```sh
node --test test/managed.test.mjs test/vm.test.mjs
python3 -B scripts/package.py
cd dist
sha256sum -c SHA256SUMS
```

脚本按照 `package.json` 的 `files` 字段制作带有 `package/` 前缀的 TGZ。Windows ZIP 的根目录只包含两个运行脚本、说明和许可证。脚本会重新读取压缩包并逐项对比，最后生成 `SHA256SUMS`。输出目录可用第一个参数指定。只使用本次生成的三个文件。

在隔离的 dsh Web profile 里加载新 TGZ，核对左侧栏及保存主机功能。在 Windows 端使用同版本 ZIP，按[部署指南](setup.md)和测试清单记录实机结果。在发布正文注明尚未验证的场景。

## 3. GitHub 预发布

1. 只提交仓库源码。确认根目录包含 `package.json`、`LICENSE` 和 `.github/`，不包含本机凭据、主机清单、测试目录和安装包。
2. 在 GitHub 仓库的 About 中添加 `dsh-plugin` 主题。版本标签应指向打包所用源码的提交，避免重新使用已发布的标签。
3. 进入 Releases，建立新草稿。选择 `v0.2.0-beta.1`，正文使用 `docs/releases/v0.2.0-beta.1.md`。上传 TGZ、Windows ZIP 及 `SHA256SUMS`。
4. 勾选 **Set as a pre-release**。检查草稿中的仓库、标签、附件和链接，再由维护者决定何时发布。此仓库没有自动推送或发布流程。

参考 [dsh 插件发布指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md) 和 [GitHub Release 管理指南](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)。

# 构建发布包

在 Windows x64 使用 PowerShell 7.2 或更高版本、Git 和 Node.js。构建脚本从当前 Git 提交读取文件，忽略本地编辑和未跟踪文件。请先确认 `git status` 和 `git log -1` 对应待发布的版本。

```powershell
node --test
node scripts/review-bank.js
./scripts/package-release.ps1
```

脚本从 `package.json` 读取版本号，在 `dist` 生成 Windows x64 免安装包、跨平台包和 `SHA256SUMS.txt`。两份 ZIP 都只包含启动器、运行代码、网页、说明文件以及已合并的题库 JSON。不会收录本地数据库、配置、测试、Git 元数据或构建目录。

Windows 包额外包含 [Node.js v24.19.0 x64](https://nodejs.org/dist/v24.19.0/win-x64/node.exe) 和对应的[完整许可声明](https://raw.githubusercontent.com/nodejs/node/v24.19.0/LICENSE)。默认使用 PATH 中的 `node.exe`，在线读取 LICENSE。也可通过 `-NodePath` 和 `-NodeLicensePath` 指定本地文件进行离线打包。脚本核对两者的 SHA-256。升级内置运行时时，请同步核对[官方校验清单](https://nodejs.org/dist/v24.19.0/SHASUMS256.txt)和对应版本的许可文件，更新脚本中的版本、链接和校验值。

发布前在独立目录完整解压每个 ZIP，核对校验值，分别用内置和系统 Node.js 启动，确认首次设置、离线示例和 MCP 可用。发布标签应指向打包的同一提交。

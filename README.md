# 题栈 · OCS Local AI

[![题库自动审核](https://github.com/XueNianOfficial/OCS_LocalAI/actions/workflows/question-bank.yml/badge.svg)](https://github.com/XueNianOfficial/OCS_LocalAI/actions/workflows/question-bank.yml)

题栈是给 [OCS Desktop](https://github.com/ocsjs/ocs-desktop) 和 AI 客户端使用的本地题库。它先查 SQLite，未命中时可调用本机或云端模型，并按需检索网页。浏览器控制台、OCS 和 MCP 共用题库、供应商设置与搜题记录。

## 下载与启动

从 [GitHub Releases](https://github.com/XueNianOfficial/OCS_LocalAI/releases/latest) 下载并完整解压到有写入权限的目录。

| 文件 | 使用方式 |
| --- | --- |
| `*-win-x64.zip` | Windows x64 免安装版，内置 Node.js，双击 `start.cmd` |
| `*-portable.zip` | Windows、macOS 或 Linux，需 [Node.js](https://nodejs.org/zh-cn/download) 24.2.0 或更高版本，在解压目录执行 `node src/server.js` |
| `SHA256SUMS.txt` | 压缩包校验值，Windows 可用 `Get-FileHash 文件名.zip` 核对 |

项目只使用 Node.js 内置模块。也可以从源码启动，无需安装依赖或构建前端。

```sh
git clone https://github.com/XueNianOfficial/OCS_LocalAI.git
cd OCS_LocalAI
npm start
```

**升级时**先停止服务并退出相关 MCP 进程，备份整个 `data` 目录。把新版解压到新目录，复制原来的 `data` 到新版程序目录，再启动。如果设置了 `OCS_DATA_DIR`，请继续使用原路径。更换安装路径后，请在「接入管理」重新复制 MCP 配置。

## 首次启动

1. 打开[本地控制台](http://127.0.0.1:3721)。向导首先询问是否自动拉取社区题目。全新安装预选每天检查，保存后才会联网，无需 GitHub 登录。
2. 单独选择投稿范围。新安装默认关闭，也可仅投稿手动维护的题目，或额外包含 AI 新题。开启前请阅读下方[投稿说明](#自动投稿与-github-审核)。跳过或按 `Esc` 会保留现有设置，新库跳过后不拉取、不投稿。以后可在「题库更新」或「使用指南」重新打开向导。
3. 在[搜题工作台](http://127.0.0.1:3721/#home)试试下方单选题。新题库预置了四道示例，这道题应从本地返回 **队列**，无需配置模型或联网。

```text
下列哪种数据结构遵循“先进先出”原则？
A. 栈
B. 队列
C. 二叉树
D. 图
```

使用控制台或 OCS 时保持终端运行，按 `Ctrl+C` 停止服务。关闭浏览器标签页不会停止服务。

## 配置模型和搜索

在[模型服务](http://127.0.0.1:3721/#model)选择供应商，核对基础地址，按需填写 API Key。获取模型列表并选择对话模型，也可以手填模型 ID。测试通过后保存。新库默认选择 LM Studio，尚未指定模型。

| 使用方式 | 配置要点 |
| --- | --- |
| LM Studio | 先在本机启动模型服务，默认基础地址为 `http://127.0.0.1:1234/v1` |
| Ollama | 先启动 Ollama 并准备好模型，原生接口默认使用 `http://127.0.0.1:11434` |
| 云端模型 | 可选 DeepSeek、通义千问、硅基流动、Kimi、OpenAI、Gemini、Claude、OpenRouter |
| 自定义 OpenAI 兼容服务 | 填写基础地址，如 `https://example.org/v1`。题栈会追加 `/models` 和 `/chat/completions` |

在[联网搜索](http://127.0.0.1:3721/#web)测试搜索源并保存。自动联网默认关闭。默认搜索源为中文维基百科，和 DuckDuckGo 一样免密钥。Tavily 和 Brave Search 需要各自的密钥，也可接入自建 SearXNG。检索失败或没有结果时，题栈会提示原因，继续由模型作答。

- **普通搜题**优先复用本地答案。题干和选项内容相同，选项换序也能命中。
- **联网搜题**仍优先使用人工录入和示例答案。遇到 AI 缓存时会重新检索并请求模型，可能再次计费。
- **重新生成**会跳过本地命中。新答案会更新 AI 缓存，保留人工录入和示例答案。

## 接入 OCS Desktop

1. 在同一台电脑打开[接入管理](http://127.0.0.1:3721/#integrations)，选择 **OCS Desktop**，复制完整的 JSON 数组，保留开头和结尾的方括号。
2. 在 OCS Desktop 打开 **设置 → 脚本配置 → 通用 → 全局设置 → 题库配置 → 点击进入配置**，选择默认解析器，粘贴并保存。若只配置单个浏览器，也可在该浏览器的 OCS 脚本浮窗中设置题库。
3. 重启 OCS 管理的浏览器。若脚本管理器请求联网权限，核对目标是本机 `127.0.0.1` 后再允许。运行一次搜题，在[搜题记录](http://127.0.0.1:3721/#history)核对结果。

**配置包含本机访问令牌 `X-OCS-Token`。** 持有者能通过本机接口搜题并消耗模型和搜索额度。只把配置交给受信任的脚本，避免公开截图。令牌泄露后在接入管理中重置，并重新配置每个使用它的浏览器。供应商密钥不会写入这份配置。

题栈返回选项文字、判断结果或按空排列的答案。页面识别、选项匹配和自动填答由 OCS 处理，搜到答案也可能需要手动核对。题栈只处理文本，无法识别图片里的题干、公式或选项。使用时请遵守课程规则。详见 [OCS 题库配置](https://docs.ocsjs.com/docs/work)和[接口说明](https://docs.ocsjs.com/docs/other/api)。

## 作为 MCP 工具使用

在[接入管理](http://127.0.0.1:3721/#integrations)切换到 **MCP**，复制按本机路径生成的配置。如果 AI 客户端已有 `mcpServers`，只需把 `ocs-local-ai` 这一项加入其中，保留其他服务。保存后重新加载客户端。

客户端通过 [stdio](https://modelcontextprotocol.io/specification/latest/basic/transports) 启动 `node src/mcp.js`，无需保持 HTTP 服务运行。移动项目或更换 Node.js 路径后请重新复制配置。

| 工具 | 参数及用途 |
| --- | --- |
| `search_bank` | `{"q":"先进先出","limit":5}` 只查本地。两个参数均可省略，默认返回最近 10 道，最多 20 道 |
| `answer_question` | 必填 `title`，可选 `type`、字符串数组 `options`、布尔值 `web` 和 `refresh`。默认沿用联网设置，`refresh: true` 强制重新生成 |
| `web_search` | `{"query":"地球的天然卫星"}` 显式调用搜索服务，即使自动联网关闭也会发送查询 |
| `list_models` | `{}` 实时获取当前供应商的模型列表 |

首次连接可以让 AI 执行“用 search_bank 查找先进先出”。只授权受信任的客户端访问题库。`web: false` 仅关闭本次答题的网页检索，未命中时仍会调用已配置的模型。

## 社区题库更新

在[题库更新](http://127.0.0.1:3721/#updates)选择每 6 小时、每天、每 3 天或每周检查。启用后先检查一次，之后由运行中的 HTTP 服务按计划执行。错过检查会在下次启动时补查。网络失败后约一小时重试，也可随时点击「立即检查」。只运行 MCP 不会启动定时更新。

程序匿名读取本项目 `main` 分支的 `question-bank` 目录，仅下载有变动的题目文件，校验文件大小、Git 对象哈希和题目格式。未合并的 PR 不会出现在更新里。更新可能替换 AI 缓存和旧社区答案，保留人工修订、示例和待投稿的题目。下载不会上传数据、触发投稿或升级程序。

## 自动投稿与 GitHub 审核

新安装默认关闭投稿。若要分享自己有权发布的题目，请安装 [GitHub CLI](https://cli.github.com/)，在终端执行 `gh auth login` 登录 github.com。没有上游写入权限时，先把本项目 [Fork 到个人账号](https://github.com/XueNianOfficial/OCS_LocalAI/fork)，保留同名仓库。

1. 打开[题库投稿](http://127.0.0.1:3721/#submissions)，核对目标仓库。向本项目投稿时保留 `XueNianOfficial/OCS_LocalAI`。
2. 按需开启「同时提交 AI 生成的题目」，点击「检查仓库并开启」。确认仓库可见性、Fork 和范围。**公开仓库中，创建分支后内容就可能被任何人读取，审核发生在发布之后。** 请勿分享隐私、无权分发的试题或保密资料。
3. 启用后，手动新增、编辑的题目进入队列。AI 选项还会收录工作台、OCS 与 MCP 新生成并写入题库的结果。原有题目、批量导入、社区同步、缓存命中不触发投稿。仅上传题干、题型、选项、答案和解析。不会附加配置、检索来源、模型名称、令牌或历史记录。
4. HTTP 服务每 15 秒检查队列。每题默认至少等 60 秒，每批最多 20 道，成功后间隔 5 分钟。可提前「立即提交」或移出队列。失败约 5 分钟后重试，连续 5 次失败暂停。仅运行 MCP 时，投稿在下次运行 HTTP 服务后发送。关闭投稿会清空未发送的队列，保留本地题目和已提交的分支。

提交走独立分支和 PR，GitHub Actions 会在 [Checks](https://github.com/XueNianOfficial/OCS_LocalAI/actions/workflows/question-bank.yml) 显示审核结果。规则检查文件名、JSON、题型、选项、答案以及常见敏感信息，无法保证所有隐私都被识别，也不验证事实真伪。合并由维护者决定。相同批次复用已有 PR，已关闭的 PR 不会自动重开。

合并后可在「题库更新」立即拉取。详情见[投稿指南](CONTRIBUTING.md)。

## 导入与备份

在[本地题库](http://127.0.0.1:3721/#bank)录入、修订或批量导入。可将下面的内容保存为 UTF-8 编码的 `questions.json`。

```json
[
  {
    "title": "地球的天然卫星是什么？",
    "type": "single",
    "options": ["木星", "月球"],
    "answers": ["月球"],
    "explanation": "月球绕地球公转。"
  }
]
```

题型支持 `single` 单选、`multiple` 多选、`judgement` 判断、`completion` 填空、`short` 简答和 `unknown` 未知。多选每项一个答案，填空按顺序给出，判断题用“正确”或“错误”。单次导入上限为 5,000 道，请求体不超过 8 MiB。同题型、同题干与相同选项的记录会更新，任何一条出错都会回滚整批操作。

- 题库、最近 1,000 条成功搜题记录、令牌和供应商密钥保存在项目的 `data/local.sqlite`。**密钥在本机数据库中未加密**，请保护数据目录和备份。清空搜题记录后，题库中的 AI 缓存仍保留。
- 备份前停止 HTTP 服务并退出相关 MCP 进程，再复制整个 `data` 目录。可用环境变量 `OCS_DATA_DIR` 指定其他目录，建议使用绝对路径。切换后请同步更新 MCP 配置。
- HTTP 服务仅监听 `127.0.0.1`，请勿转发到公网。云端模型会收到题干、选项和检索到的参考摘要。自动检索发送最多 300 字的题干作为查询，测试搜索也会发出请求。要让答题过程留在本机，请使用本机模型、关闭联网并避免显式搜索。

## 排查问题

| 现象 | 处理 |
| --- | --- |
| 控制台打不开 | 执行 `node --version` 并查看启动日志，访问[健康检查](http://127.0.0.1:3721/health)。端口被占用时可在 PowerShell 依次执行 `$env:PORT = '3722'` 和 `npm start`，再按新地址复制 OCS 配置 |
| OCS 显示连接成功但没有答案 | 连接检测仅发送 `HEAD` 请求。请在工作台先试同一道题，确认模型可用。出现 401 时重新复制配置 |
| 获取模型失败 | 检查本机服务是否启动、密钥权限和基础地址。改地址后需要重新输入密钥。若供应商不提供模型列表，可直接填写其支持的对话模型 ID |
| 联网检索失败 | DuckDuckGo 可能要求验证码，可切换搜索源。SearXNG 返回 403 时检查 [`search.formats` 是否启用 `json`](https://docs.searxng.org/dev/search_api.html) |
| MCP 搜不到已有题目 | 检查客户端的脚本绝对路径和 `OCS_DATA_DIR`，确认控制台与 MCP 使用同一个数据库 |

在源码目录运行 `npm test` 可检查题型处理、OCS 适配、供应商和搜索接口、HTTP 服务、MCP、首次设置及题库同步。测试使用本地模拟服务及隔离数据库，无需真实 API Key。发布包构建方式见[打包说明](https://github.com/XueNianOfficial/OCS_LocalAI/blob/main/docs/packaging.md)。

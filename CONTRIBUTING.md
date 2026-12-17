# 题库投稿指南

建议用[控制台自动投稿](README.md#自动投稿与-github-审核)。提交者应有权公开分发题目、答案和解析。不要提交试卷截图、个人信息、账户信息、链接或保密材料。公开分支在审核之前就能被访问。

## 手动准备 PR

每道题用一个 `question-bank/<指纹>.json` 文件保存。指纹由题型、题干和选项内容计算，选项顺序不影响文件名。修正答案时使用原文件。请勿在同一个 PR 中混入程序代码、删除、链接或可执行文件。

下面的 Node.js 示例在项目根目录运行，生成一份规范文件。保存为临时 `example.mjs`，仅提交生成的 JSON。把示例内容换成自己的题目。

```js
import { mkdirSync, writeFileSync } from 'node:fs'
import { entryKey, serializeEntry } from './src/bank-review.js'

const entry = {
  title: '十进制数 10 的二进制表示是什么？',
  type: 'single',
  options: ['1001', '1010', '1100', '1110'],
  answers: ['1010'],
  explanation: '10 等于 8 加 2，对应二进制的第 3 位和第 1 位为 1，从第 0 位开始计数。'
}

const text = serializeEntry(entry)
mkdirSync('question-bank', {recursive:true})
writeFileSync('question-bank/' + entryKey(entry) + '.json', text, {flag:'wx'})
```

- 只接受 `title`、`type`、`options`、`answers`、`explanation`。无选项填空数组，解析可用空串。
- 选择题的答案必须是选项原文。多选每个答案一项，判断题用「正确」或「错误」，多空按顺序排列。
- 单题最大 64 KiB，UTF-8、LF 换行，两空格缩进。每个 PR 最多 20 题。
- 本地提交后，可在项目根目录执行 `node scripts/review-bank.js` 检查 HEAD 中的完整题库，`npm test` 运行离线测试。

## 审核与合并

GitHub Actions 在 PR 打开、更新和重新打开时使用目标分支的审核代码检查合并结果，以数据形式读取 Git 对象。工作流只申请只读权限，不执行题库 PR 中的程序。首次外部贡献可能需要维护者批准运行。审核失败可在 Checks 输出中查看对应文件的原因。

维护者请确认题目有分享授权、不包含隐私，答案和解析确实正确，修订没有覆盖无关题目。合并后，使用者可在「题库更新」立即检查，或等待下次定时拉取。若同一道题存在本地人工修订，优先保留人工版本。

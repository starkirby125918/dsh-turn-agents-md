# dsh-turn-agents-md

[English](README.md) | 简体中文

DeepSeek Harness（DSH）Host-only 插件：**在每个新对话轮次开始时，重新从磁盘读取当前用户自己的 `AGENTS.md`**，并把它作为一条 sourced `user` 角色的 `<system-reminder>` 追加到本轮用户消息之后。

仓库不包含任何人的 AGENTS.md 内容、本机账号目录或本机路径（公开 GitHub 仓库命名空间除外）。每位用户默认读取自己的 `$DSH_HOME/AGENTS.md`（未设置 `DSH_HOME` 时为 `~/.dsh/AGENTS.md`）；也可以用配置替成任意文件。文件每轮重读，改完后下一轮就生效。

## 为什么需要它

DSH 的 `systemPrompt.section()` 只在**新增或变化**时提交 system 文本：回调每步都会执行，但同样的文本不会再次写成新的 `system/message`。内置 `dsh-agent-instructions` 也只在会话第一次请求发一次基线。本插件补充的是**每轮一次的提醒**。

## 行为

- 监听 `agent/pre-step`（`prepend: true`），先 `await next()`，只在 `decision.kind === 'enter'`、`step === 1`、未 abort、`decision.messages.length > 0` 时：
  1. 重新读取文件（有 `maxBytes` 字节上限，回退到合法 UTF-8 字符边界，超限时附一行截断说明）；
  2. 检查**本步这一批消息**里是否已有内置 `agent-instructions` 发来的、针对同一全局 `AGENTS.md` 且包含当前完整正文的消息（首轮 baseline、压缩后重发、改文件后的更新都算；正文里字面 `</system-reminder>` 被内置转义成 `<\/system-reminder>` 的形式也算）。有就让它作为本轮的 1 份全文，本插件不再追加；同一 step 绝不会出现第二份重复。
  3. 转义正文里任何 `</system-reminder>`，避免提前关闭框架；
  4. 构造一条消息：`role: "user"`、UUID `id`、`content: [{type:"text", text:"<system-reminder>…</system-reminder>"}]`、`source: {kind:"turn-agents-md", form:"instructions"}`；
  5. 插在 `payload.messages` 最后一条 claimed 消息之后，runtime-context 之前。
- 同一 turn 的后续 step、请求 retry、steer、reject、abort、空输入批次都不会注入（不会把原本 no-op 的步骤变成一次请求）。
- 对本进程的所有 agent 生效，包括子代理。
- **这是 user 角色的提醒，不是 system 权限的提示词。** `<system-reminder>` 只是文本框架，不改变角色；它和内置 baseline 一样留在会话历史里，直到压缩。

## 配置

```yaml
- insert:
    - id: turn-agents-md
      name: dsh-turn-agents-md
      config:
        maxBytes: 65536
```

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `file` | `$DSH_HOME/AGENTS.md`，否则 `~/.dsh/AGENTS.md` | 每轮读取的文件。`~`/`~/` 展开到家目录；其它相对路径按进程 cwd 解析。 |
| `maxBytes` | `65536` | 原始正文的 UTF-8 字节上限。 |

文件缺失、为空、不可读或不是文件时直接跳过；读取错误只记一条 warn，不会让 turn 失败。

## 单份 / 共存 / 成本

- 内置 `dsh-agent-instructions`（`standard` 预设里）继续负责项目 `AGENTS.md` 链与变化更新。会话首轮，以及压缩后、改文件后它重发全局文件时，它自己就在本步消息里带了完整正文；本插件检测到就让位，因此这一轮只有内置的那一份。其它轮次本插件每次只加 1 条 `turn-agents-md`，同一步不会出现第二份全文。
- `dsh-model-agents-md` 是另一个来源：它把一份放进 system prompt。想只有一个提醒来源就禁用/移除它；作者的 profile 已禁用它。否则 system prompt 里还会多一份。
- 每条提醒都会留在持久历史直到压缩。文件 `S` 字节，`N` 轮会累计约 `N × S` 的历史体积（首轮可能是内置 baseline）。压缩后旧副本可消失，下一轮再注入。「每轮 1 份」指**每轮新增** 1 份全文，不是整个上下文永远只有 1 份——以前轮次的提醒仍在历史里。
- 想让本插件连首轮都是唯一来源，需要从 agent preset 里移除 `agent-instructions`（会一并失去内置项目 AGENTS 链）。推荐做法是保留 preset、只禁用 `dsh-model-agents-md`。
- 本插件只重读配置的全局文件，不修改用户的 AGENTS.md。

## 安装 / 卸载

在 DSH 插件管理器里添加本仓库或本地目录（`Plugins → Add plugin`），或使用 `plugin_manager install_bundle` 指向本目录。卸载/禁用 `turn-agents-md` 行或 `dsh-turn-agents-md` bundle 即可立即停止注入；插件无自有文件或状态。

## 测试与兼容

- `node --test`：`test/core.test.js` 用假 `next()` 与假消息工厂测试纯逻辑（19 个用例，含同批内置 baseline 让位的窄条件与闭合标签转义边界）。
- DSH `0.3.0-rc.4`，`engines.dsh: ^0.3.0-rc.4`；Node.js 22+。
- 零运行时依赖，不导入 `@deepseek-ai/*` 包；Host-only，无 UI。

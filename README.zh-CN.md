# dsh-turn-agents-md

[English](README.md) | 简体中文

DeepSeek Harness（DSH）Host-only 插件：**在每个新对话轮次开始时，重新从磁盘读取当前用户自己的 `AGENTS.md`**，并把它作为一条 sourced `user` 角色的 `<system-reminder>` 追加到本轮用户消息之后。

仓库不包含任何人的 AGENTS.md 内容、本机账号目录或本机路径（公开 GitHub 仓库命名空间除外）。每位用户默认读取自己的 `$DSH_HOME/AGENTS.md`（未设置 `DSH_HOME` 时为 `~/.dsh/AGENTS.md`）；也可以用配置替成任意文件。文件每轮重读，改完后下一轮就生效。

## 为什么需要它

DSH 的 `systemPrompt.section()` 只在**新增或变化**时提交 system 文本：回调每步都会执行，但同样的文本不会再次写成新的 `system/message`。内置 `dsh-agent-instructions` 也只在会话第一次请求发一次基线。本插件补充的是**每轮一次的提醒**。

## 行为

- 监听 `agent/pre-step`（`prepend: true`），先 `await next()`，只在 `decision.kind === 'enter'`、`step === 1`、未 abort、`decision.messages.length > 0` 时：
  1. 重新读取文件（有 `maxBytes` 字节上限，回退到合法 UTF-8 字符边界，超限时附一行截断说明）；
  2. 转义正文里任何 `</system-reminder>`，避免提前关闭框架；
  3. 构造一条消息：`role: "user"`、UUID `id`、`content: [{type:"text", text:"<system-reminder>…</system-reminder>"}]`、`source: {kind:"turn-agents-md", form:"instructions"}`；
  4. 插在 `payload.messages` 最后一条 claimed 消息之后，runtime-context 之前。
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

## 共存与成本

- 内置 `dsh-agent-instructions`（`standard` 预设）仍会在首轮发一次 baseline，并继续负责项目 `AGENTS.md` 链与变化更新。
- 如果 `dsh-model-agents-md` 也启用，它会继续在 system prompt 中放一份（文本变化时）。三者都开时新会话会有系统副本 + baseline + 每轮副本；想要更少重复可自行禁用旧插件。
- 每轮副本都会留在历史里直到压缩。文件 `S` 字节，`N` 个 turn 会为之后每次请求增加约 `N × S` 的历史体积。压缩后旧副本可能消失，下一轮会重新注入。
- 本插件只重读配置的全局文件，不替代内置项目指令链，也不修改用户的 AGENTS.md。

## 安装 / 卸载

在 DSH 插件管理器里添加本仓库或本地目录（`Plugins → Add plugin`），或使用 `plugin_manager install_bundle` 指向本目录。卸载/禁用 `turn-agents-md` 行或 `dsh-turn-agents-md` bundle 即可立即停止注入；插件无自有文件或状态。

## 测试与兼容

- `node --test`：`test/core.test.js` 用假 `next()` 与假消息工厂测试纯逻辑（15 个用例）。
- DSH `0.3.0-rc.4`，`engines.dsh: ^0.3.0-rc.4`；Node.js 22+。
- 零运行时依赖，不导入 `@deepseek-ai/*` 包；Host-only，无 UI。

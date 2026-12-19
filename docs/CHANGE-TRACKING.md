# CHANGE-TRACKING — dsh-turn-agents-md

每次改动对应一条 CHG；commit message 带编号。本仓库不是任何个人全局配置的一部分。

## CHG-001 — 2026-12-19 — 初始公开版本：每轮重读并注入 AGENTS.md

- **触发来源**：用户「研究一下做个插件，每轮开始时需要注入agents.md」；完成后追加「用gh建一个公开repo把插件传上去。要求是不能暴露我自己的agents.md，要能根据每个人不同的agents.md适配。」
- **范围**：`index.js`、`lib/core.js`、`test/core.test.js`、`package.json`、`cordis.patch.yml`、`locale/{en,zh}.json`、`icon.svg`、`README.md`、`README.zh-CN.md`、`LICENSE`、`.gitignore`、本台账。
- **根因**：DSH 的 `systemPrompt.section()` 回调虽每步求值，但 `systemPrompt` 只把新/变化的文本提交成 `system/message`；内置 `dsh-agent-instructions` 只在会话首请求发一次 baseline。所以已有插件不会每轮重新注入。
- **做法**：Host-only 插件在 `agent/pre-step` 上（`prepend: true`）先 `await next()`，只在 `decision.kind === 'enter' && step === 1 && !signal.aborted && decision.messages.length > 0` 时热读 `AGENTS.md`，转义 `</system-reminder>`、按 UTF-8 边界截断到 `maxBytes`，生成 `role: "user"`、UUID `id`、`source: {kind:"turn-agents-md", form:"instructions"}` 的消息并插在 claimed 消息之后。默认文件按 `$DSH_HOME/AGENTS.md` 否则 `~/.dsh/AGENTS.md`；可用 `config.file` 覆盖，无任何硬编码内容或路径。仅用 Node 内建模块（不以 DSH 内部包为依赖）。
- **验证（命令与实际输出要点）**：
  - `node --test`：15 个用例全部通过（`tests 15 / pass 15 / fail 0`）。覆盖默认路径解析（`$DSH_HOME` 优先）、utf-8 截断、闭合标签转义、`step===1` 判定、claimed 后插入、多 turn 每轮一次、同 turn 第二步不注入、空批次/reject/abort/缺文件 no-op、改文件后下一轮新内容、`apply()` 入口与消息形状/冻结。
  - 在 DSH `0.3.0-rc.4` 上经 `plugin_manager install_bundle` 安装：首次因 linked bundle 不能解析 `@deepseek-ai/dsh-llm`（`ERR_MODULE_NOT_FOUND`）激活失败；改为零依赖的等价 `user` 消息构造后，`set_plugin`（`include:turn-agents-md`）返回 `application: applied`，`list_plugins` 显示 `enabled: true, fiberPhase: active`。
  - 真实子代理会话：3 个 turn、4 个 step（1/1、1/2、2/1、3/1）。`turn-agents-md` 的 `user/message` 恰好 3 条（seq 14、41、57），均在该轮 claimed input 之后；同 step 若产生 `agent-instructions` 或 `runtime-context` 则位于其前（seq14 < 15 < 16；seq57 < 58；第 2 轮没有新 baseline）；同 turn 的第二步（1/2）没有注入。每条正文去掉框架后与当时 `~/.dsh/AGENTS.md` 的 `trim()` 逐字相等（第 1、2 轮 4427 字符；修改测试后 4493 字符含标记；sha256 随之变化），证明每轮重读。
  - 热读临时验证：在文件末尾追加一行 HTML 注释（66 B），下一轮注入即包含该标记（body 4493 字符）；随后还原为原始 9254 B，sha256 回到 `56af001043b69b42453b76cb4c78f16a95eaf47be432587e017b13c99ebd584f`，确认未残留。
- **隐私**：仓库不含任何 AGENTS.md 正文、个人路径、账号目录、会话 ID、凭据或本机台账；测试只用自造样例文本；中英文 README 仅约定每用户从自己的 `$DSH_HOME/AGENTS.md`/`~/.dsh/AGENTS.md` 或自定义 `file` 读取。
- **未覆盖 / 未决**：未在冷重启后的 DSH 再验证；未在其他 DSH 版本、其他 OS 上实测；未量化对真实模型遵循度的影响；未截图验证 Plugin Manager 的图标/详情渲染；只处理全局 AGENTS.md，不替代内置项目指令链；同 turn 内的压缩不会立刻重新注入下一次（下一轮会再注入）。
- **commit**：`d57de3282ddb1937b404cc5dbe24eb12f52d1d35`（功能与文档初始提交）；本条哈希回填另见后续 `docs: CHG-001` 提交。

## CHG-002 — 2026-12-19 — 同批内置 baseline 让位，避免同轮多份 AGENTS.md

- **触发来源**：用户「每轮提醒三份不可以接受，1份可以，修，有问题问astrra」。
- **范围**：`lib/core.js`（新增 `messageText`、`isDefaultGlobalAgentsFile`、`coveredByBuiltinInstructions`；handler 增加 `dedupeBuiltin`）、`index.js`（传 `dedupeBuiltin`）、`test/core.test.js`（15→19 个用例）、`README.md`、`README.zh-CN.md`、本台账。不改任何内置 preset。
- **根因**：开启本插件后，同轮上下文有 3 个来源的 AGENTS 全文：`dsh-model-agents-md` 的 system section（local:model-agents-md）、内置 `dsh-agent-instructions` 的 baseline、本插件每轮 message。用户只接受每轮 1 份新提醒。若本轮 batch 已有内置 baseline 全文而插件仍注入就重复；直接停用内置又会丢掉项目链。
- **做法**：① 本机 profile 禁用 `dsh-model-agents-md`（宿主级重复来源；不在仓库里写死）。② 插件读到 body 后、构造消息前检查：`decision.messages` 中若有 `source.kind === 'agent-instructions'`、`changes` 含 `scope === 'user-global\u0000AGENTS.md'` 且 action 非 remove、且该消息文本完整包含当前 trim 后的 body（也匹配内置把字面 `</system-reminder>` 转义为 `<\/system-reminder>` 后的完整正文），则本轮不再注入（让内置 baseline/update 承担本轮那一份）。仅在默认 `$DSH_HOME/AGENTS.md`（或 `~/.dsh/AGENTS.md`）时启用；custom file、项目链、部分/截断文本、remove 记录都不误让；只看本步 batch，不扫历史、不改内置消息、不依赖 turn===1。
- **验证**：`node --test` → `tests 19 / pass 19 / fail 0`（新增：同批 baseline 让位、只对同一全局文件的窄条件、isDefaultGlobalAgentsFile、闭合标签被内置转义后仍让位）。DSH 0.3.0-rc.4 新子代理会话（本机 session，UUID 不写入公开库）：turns[1,2,3]、steps[1/1,1/2,2/1,3/1]；system sections 无 `local:model-agents-md`；T1 只有 1 条 `agent-instructions` baseline（无 turn-agents-md）；T2 1 条 turn-agents-md（seq 40）；T3 1 条（seq 53）；没有新的 baseline；body 与 `~/.dsh/AGENTS.md` trim 相同（4427 chars，sha256 前 16 位 `450b034d9a2e775e`）；step 1/2 不注入。每轮**新增**恰 1 份；旧轮次提醒仍在历史里累计，不承诺上下文总量恒为 1。闭合标签边界真实 E2E：临时在 `~/.dsh/AGENTS.md` 尾部加含字面 `</system-reminder>` 的 59B 探针（9254→9313 B），新子代理首轮只有 1 条 `agent-instructions` baseline（文本含 `<\/system-reminder>`，没有 turn-agents-md）；随后原字节还原（9254 B、sha256 56af…）。
- **未覆盖 / 未决**：公开仓库的本次修复提交**已按用户「推吧」授权推送到 origin/main**（`git push origin main`：`a0e74a5..77692b3`；本条状态更新随后再推一次 docs 提交）；未冷重启验证；未在其他 DSH 版本/OS 实测；改文件 update 与 compaction 后 baseline 重发只在单测/内置文档层面覆盖，未做真实会话；当前已有会话历史里旧的提醒/baseline 不会被删，需新建会话；项目 AGENTS 链保留。
- **commit**：`ccdf431703119b2be36d7d75cfb9c47396d489d2`（fix: CHG-002 同批让位内置 baseline，每轮新增一份提醒）、31a8e884dfa8098edb5a9f65edf7e6324f3bd102（fix: CHG-002 兼容内置转义的闭合标签并补 E2E）；后续 docs: CHG-002 回填提交见 git log。

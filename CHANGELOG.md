# Changelog

> ⚠️ **补丁快照说明（2026-11-21 补）**：文中提到的 `维护/补丁快照/` 目录**已于 2026-11-21 按主人要求删除**，
> `repair-qqbot-patches.mjs --fix` 不再能自动恢复 dist 补丁。本文正文保持原貌。


> ⚠️ **归档说明（2026-11-21 补）**：文中提到的 `维护/99-归档/`、`维护/归档/` 等归档路径**已于 2026-11-21 整体删除**，
> 相关文件不可再找回。本文正文保持写作当时的原貌（历史记录，改了会失真）。


本扩展的所有重要变更记录在此。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.0.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

---

## [2.29.0] - 2026-12-10

### 一句话：梗百科（dsh-memewiki）整链条下线

主人 2026-12-10 定：「梗百科的调用接入也去掉，因为没啥用」。

### 删了什么（六处，全链路）

| # | 位置 | 内容 |
|---|---|---|
| 1 | DSH 插件 | `dsh-memewiki` 从 `package.json` 的 dependencies 与 `dsh.profile.bundles` 移除（插件本体不再加载） |
| 2 | 扩展包 | `hooks/memewiki-adapter.mjs`（14,127 B，工具门禁适配层） |
| 3 | 任务中心 | `ext-memewiki-adapter` 任务（原每 5 分钟跑一次，4 天 4961 次空转） |
| 4 | 人格规则 | `30-工具能力.md`「看不懂的梗 → search_meme_wiki」行；`10-群聊规则.md` §4.4.4 整段重写（三套梗库 → 两套） |
| 5 | 工具描述 | `tools/her-slang.mjs` 里「全网梗请用 search_meme_wiki」的引导句 |
| 6 | 数据 | `~/.dsh/memewiki.json`、`{EXT_DATA}/memewiki-adapter.json` |

顺带清了两处指向已删文件的注释（`zz-central-scheduler` 的历史举例、`svc.mjs` 的参照路径）。

### 人格规则改写要点

原来 §4.4.4「接梗与查梗」讲三套梗库（本群黑话 / search_meme_wiki / her_slang），
现在只剩两套，且**去掉了「没把握的新词先查」这条指令**——没有查梗工具了，
再这么写等于教她去调不存在的工具。

新增了「**不装懂**」：没听过就是没听过，用「这个我不太懂」接，别反问也别猜。
这条比原来的「查不到就说不知道」更严格——原来还能靠查，现在只能靠诚实。

### 验证

- `composePrompt` 21,832 → 21,690 字，**不含 search_meme_wiki / 梗百科**
- preflight 0 错误 0 警告
- 代码零残留（全仓 grep 无 memewiki）
- `node --check` 全过

### 需要重启

插件与扩展代码改动 → 需重启 DSH 生效。

---

## [2.28.0] - 2026-12-10

### 一句话：清掉 12 个死代码文件（历史改动留下的孤儿）

### 判定方法（不是"看着没用"）

从入口出发做**可达性分析**（hooks/commands/tools/botplay/inbound/outbound/scripts/test），
解析所有相对 import 与 `${EXT_ROOT}/lib/xxx.mjs` 模板路径，BFS 后不可达即死。
再对每个候选做**全仓 + 测试目录 + 运维工具**的精确引用复核。

### 删除（12 个，均无任何活引用）

| 文件 | 原用途 | 为什么死 |
|---|---|---|
| `lib/curiosity.mjs` | 好奇队列 R9 | 无任何 import |
| `lib/io/botplay-events.mjs` | botplay 事件模板 | 已被 `botplay-sync` + 运行时 json 取代 |
| `lib/io/pairing.mjs` | 结缘旧 IO 层 | 被 card-kit 取代 |
| `lib/io/random-image.mjs` | 来张图旧 IO 层 | 被 card-kit 取代 |
| `lib/memo-freshness.mjs` | 备忘时效 | 零消费者（其逻辑已并入 people-memo/store） |
| `lib/paths-manager.mjs` | 路径管理旧版 | 无引用 |
| `lib/paths-snapshot.mjs` | 路径快照 | 无引用 |
| `lib/pure/deps.mjs` | silk-wasm 依赖解析 | 语音归档后成孤儿 |
| `lib/pure/sub-session.mjs` | 子会话 | 无引用 |
| `lib/pure/survival-bridge.mjs` | 生存桥 | 无引用 |
| `lib/group-badge/coincidence.mjs` | 巧合/小规矩 | 徽章命令只用 compute.mjs |
| `lib/memoir/narrate.mjs` | 回忆录模板改写 | 已被 LLM 生成方案取代 |

### 特意保留

`lib/slang/extract.mjs` —— 运行时零引用，但**运维工具 `维护/05-工具/gen-slang-candidates.mjs` 依赖它**（离线生成黑话候选）。不是死代码。

### 测试同步

- `mock-group-badge`：删 coincidence 用例（B7~B12），保留徽章 B2~B6
- `mock-memoir-narrate`：整删（只测已删的 memoir/narrate）

### 验证

- preflight 0 错误、无 import 断链
- 全量回归 12/12

---

## [2.27.0] - 2026-12-10

### 一句话：删掉唯一一个「结构上不可能有数据」的指令 —— `/翻收藏`

### 判定依据（不是"没人用"，是"永远用不了"）

`lib/group-badge/collection.mjs` 导出了 `addToCollection` / `shouldCollect`，
但**全仓库没有任何地方调用它们**（唯一引用它的 `commands/翻收藏.mjs` 只读了 `readCollection`）。
⇒ 收藏夹永远不会写入 ⇒ `/翻收藏` 永远输出「还没有收藏」。

- 数据目录 `{EXT_DATA}/collection` **从未创建**
- 消息档案 24 天内没有任何收藏痕迹
- 单元测试测的是「库函数」，不是「功能被接上」

### 删了什么

- `commands/翻收藏.mjs`
- `lib/group-badge/collection.mjs`
- 测试同步：`mock-group-badge` 去掉 B13 收藏夹块、`mock-r7-e2e-commands` 去掉翻收藏用例、
  `mock-r8-logrotate` 去掉 collection 数据文件条目

### 盘点中确认**不是死功能**的（都保留）

| 指令 | 证据 |
|---|---|
| `/群友生日查询` | 21 份生日档 |
| `/徽章` | msg-archive 622 条消息（> MIN_SAMPLES 50） |
| `/成长` | persona-evolution metrics 15 期 |
| `/群史` | group-chronicle 有 chronicle.md + events.jsonl |
| `/黑话` | 两组已确认黑话 + 候选 |
| `/抽签` `/签到` `/骰子` `/猜拳` `/结缘` | 24 天积分账本：fortune 27 / checkin 9 / dice 32 / rps 11 / pairing 4 |
| `/抽奖` | 功能可用但**零使用**（账本无 spend 记录）——保留，属设计内的积分出口 |
| `/去年今天` | 存档只到 12-01，近一年内必然为空 —— 保留，属长线功能 |

### 验证

- 全量回归 12/12、mock 119/119
- 需重启 DSH 生效

---
## [2.26.0] - 2026-12-10

### 一句话：唤醒抽奖 / 人格观察 / 无聊自主 三条任务链整体删除

主人 2026-12-10 定：**关掉的任务不留残留代码**。

### 删了什么

**唤醒抽奖（wake-lottery）** —— 一个多月从未触发（默认 enabled:false、无 config.json、
数据目录从未创建、抽奖记录 0）：
- `hooks/wake-lottery.mjs`
- `lib/wake-lottery/`（整个目录：core/store/config/atlas/narrate/index/prizes）
- `botplay/wake-lottery.mjs`（卡片）
- `commands/唤醒抽奖.mjs`、`commands/抽.mjs`
- `tools/wake_lottery_card.mjs`
- `lib/io/botplay-events.mjs` 里的事件登记
- `botplay/playground.mjs` 里的玩法入口
- `人格/规则/30-工具能力.md` 里「发抽奖卡片 → wake_lottery_card」一行
  （规则每轮全文注入，不删她会调用不存在的工具）

**人格观察（persona-observation）**：
- `hooks/persona-observation-task.mjs`、`lib/persona-observation/`

**无聊自主（self-bored）**：
- `hooks/self-bored-task.mjs`

### 没动的

- `commands/抽奖.mjs`（积分抽奖 30 分，R5.1）—— 独立功能，走 `lib/points/outlets`，
  与被删的唤醒抽奖无关
- `commands/抽签.mjs`（抽签卡片）—— 独立
- `lib/peer-id.mjs` 的 `wake-log.jsonl` —— **跨 hook 共用**（roam/birthday/heartbeat 都写），
  不是 self-bored 私有

### 测试同步

删除 6 个测已删模块的测试（mock-wakelottery-* ×5、mock-persona-observation）；
修 `mock-roam-safemod`（模块数 11→10）、`mock-card-theme`（卡片清单去掉 wake-lottery）。

### 验证

- preflight 0 错误（任务中心 29 → 25 条）
- 全量回归 12/12、mock 全过
- 需重启 DSH 生效

---

## [2.25.0] - 2026-12-10

### 一句话：日记的 llm 路由补兜底 + 探针降噪

### ① 补 `routeFromModelDefault()` 兜底路由

`diary-diag.log` 里 `no-route` 出现 **46 次**：有 llm 服务，但
`resolveDefaultRoute()` 返回空（它走远程 typert 调用，实测会返回空或抛错）。

编年史那边（`lib/pure/llm-call.mjs`）**早有这层兜底**，日记这边漏了 ——
所以同一个进程里会出现「编年史写得出、日记写不出」的怪现象。

现在对齐：`resolveDefaultRoute()` 为空时回落读 `model-default.json`
（主人在那儿配的 provider/model 本来就是生效的默认模型）。

### ② 环境探针改成调试开关控制

`hooks/diary-task.mjs` 里那段 `diary-env-probe.log` 探针是 2026-11-26 排查用的，
每 5 分钟无条件落一行。根因已定位（bnnbotbox 的 llm 桥挂载时机太早），
改到 `DSH_BNNBOTBOX_DEBUG=1` 后面。

### 根因不在本包

真正让日记一个月写不出的是 **bnnbotbox 3.24.0** 的 llm 全局桥问题：
它 apply 时 llm 还没就绪，于是永久性没挂桥。已改为惰性 getter。
本包这两处是「即使桥好了也不该踩的坑」。

### 验证

- `node --check` 全过
- 需重启 DSH 生效

---

## [2.24.0] - 2026-12-09

### 一句话：把「群友小传」拉回来，但这次带着开关和时效

### 背景

小传在 2.18.0 被整个关掉（`people_memo` 进 `ALWAYS_DENY_TOOLS`，连读都不给）。
关的理由写在当时的 CHANGELOG 里：**会话已带完整历史，小传反而是过时信息，
实测有 43 天前的条目被当成「现状」注入**。

主人 2026-12-09 要求拉回来。所以这次不是「把开关打回 true」——
**不解决时效问题就恢复，等于把一个已知会犯错的机制重新装上**。

### ① 时效：真正解决「43 天前被当成现状」

上游 `recallLines()` 的取行逻辑是「有 embedder 就语义 topN，没有就**取最后两条**」——
**完全不看条目日期**。而它写在 `node_modules` 里，改了会被升级冲掉。

新增 `lib/people-memo/store.mjs`：

| 函数 | 作用 |
|---|---|
| `layeredLines()` | 按条目日期分层：超 `maxAgeDays`（默认 14）丢弃；超 `stalePrefixDays`（默认 7）加「（N 天前）」前缀；解析不出日期的一律保留（不猜不丢真事） |
| `parseDate()` | 认 `2026-12-09` / `2026/12/09` / `12-09`（补当年，比现在晚一天以上算去年） |
| `resolveWho()` | 昵称 → openid，走群成员台账；解析不到原样返回 |

### ② 注入：默认不注入，改成"她要查才查"

新增 `hooks/people-memo-inject.mjs`：

- 只在 `enabled && autoInject` 时工作（**默认两个都关**）
- 工作时有三个动作：
  1. **摘掉上游那条不看时间的注入**（`qqbot:people-memo`）——留着它等于时效过滤白做
  2. 按本会话当前发话人取小传，只带 `topN`（默认 2）条
  3. 逐行指纹判重：已在上下文里的行不再带（避免每轮重复）
- 注入块 source.kind = `qqbot:people-memo-ext`（与上游区分，便于排查）

### ③ 权限：从"整个禁用"改成"按身份细粒度"

`hooks/zz-tool-security-guard.mjs` 里 `people_memo` 从 `ALWAYS_DENY_TOOLS` 移出，
改为专门分支：

| 操作 | 主人 | 群友 |
|---|---|---|
| 读（不传 line / del） | ✅ | ✅ |
| 写（传 line） | ✅ 任何人 | ⚠️ **只能记当前发话人自己** |
| 删（del=true） | ✅ 任何人 | ⚠️ 只能删自己 |

为什么群友只能写自己：小传是「她顺手记下的、旁人也复述得出来的事实」。
允许群友替别人立传 = 允许往她的人格记忆里塞别人的黑料。

⚠️ 判断"是不是自己"不能只做字符串相等 —— 模型传来的 `who` 可能是昵称的一部分，
而 `senderName` 是完整群名片，直接比会**误拒自己人**。所以先过 `resolveWho()` 解析。

### ④ 开关：主人不用去翻 JSON

配置文件 `{EXT_DATA}/people-memo-config.json`（改完 ≤10 秒生效，不用重启）：

```json
{
  "enabled": true,
  "autoInject": false,
  "maxAgeDays": 14,
  "stalePrefixDays": 7,
  "topN": 2,
  "maxPerDay": 3,
  "guestCanWriteSelf": true,
  "guestCanDeleteSelf": true,
  "injectInWeb": false
}
```

配套命令 `/小传`（仅主人）：

| 命令 | 作用 |
|---|---|
| `/小传` | 列表：开了没、记了几人、谁最久没更新、几人超龄 |
| `/小传 <昵称>` | 看某人的小传（超龄的不带出来，并说明丢了几条） |
| `/小传 开关 [开\|关]` | 总开关 |
| `/小传 注入 [开\|关]` | 自动注入 |
| `/小传 删 <昵称>` | 删掉某人 |

### ⑤ 规则层

`人格/规则/30-工具能力.md` 的记忆表补了两行（每轮注入，共约 120 字）：
群友说到自己的事 → `people_memo` 顺手记；被问「你记得我什么」→ 不传 line 只看。
**没有往规则里塞功能说明** —— 规则目录每轮全文注入，不替死功能付费。

### 验证

- 新增 `mock-people-memo.mjs`：**34 通过 / 0 失败**
  （时效分层 / topN / 日期解析 / 配置开关 / resolveWho / 守卫真跑一遍）
- 守卫用例覆盖：开关关→主人写也拒；开→主人可写任何人；群友记别人→拒；
  群友用 openid 或昵称记自己→放行；群友删别人→拒；群友只读→放行
- `node --check` 全过

### 需要重启

新增 hook 与 tools 声明要在插件启动时加载 ⇒ **需重启 DSH 才生效**。
命令 `/小传` 走命令热加载，重启后可用。

---

## [2.23.1] - 2026-12-09

### 一句话：重启备份加保留上限 —— 原来只生不删，攒了 164 份 / 635 MB

### 问题

`tools/self_restart.mjs` 的 `backup()` 每次重启 tar 一份
（`Bot/人格` + `Bot/自我` + `bnnbotbox/lib`，单份 4.4 MB），**从不清理**。

实测 2026-12-01 ~ 12-09 共重启 **164 次** ⇒
`~/.dsh/data/dsh-self-restart/` 累积 **164 个 tar / 635.4 MB**（`/data` 主分区）。

它不直接计入启动耗时，但吃主分区、加剧本就吃紧的 I/O。

### 改了什么

新增 `pruneBackups(keep)`，在 `backup()` 成功后调用：

- 按文件名排（ISO 时间戳前缀 ⇒ 字典序即时间序），**只留最新 10 份**；
- 只碰 `restart-*.tar`，`last-intent.json` 等一律不动；
- 任何一步失败都静默 —— 清理绝不影响重启主链；
- 可用环境变量 `BNN_RESTART_BACKUP_KEEP` 覆盖（默认 10，设 0 表示不留）。

清理结果写进工具返回值：`stages.backup.pruned` 与 `note`
（如「已清理 154 份旧备份（释放 597 MB），现存 10 份」）。

### 顺带

`export const __test = { pruneBackups, backup, stateDir, BACKUP_KEEP }` ——
工具本体仍是 default 导出、对外契约不变；`__test` 只给回归用。
（它删真文件，光靠"重启一次看看"验证不了边界。）

### 验证

- 新增 `mock-self-restart-prune.mjs`：**10/10 通过**
  （少于上限不删 / 超限只留最新 N / 不碰非 tar 文件 / 目录不存在不抛错）
- 全量回归：**12/12 全绿**（mock 124/124）

---

## [2.23.0] - 2026-12-09

### 一句话：适配上游 1.13.49 / 1.13.50 —— 主人身份真值、官方 runDetached 契约、示例同步防覆盖

### 为什么

上游 1.13.49 把 `env.user.isOwner` / `env.owners` / `env.qq.owners` **修成真值**，
并明确在 CHANGELOG 里写「依赖过'恒 false'的扩展要跟着改」；1.13.50 又立了官方
`caps.runDetached` 契约（同版只立契约、未接真实现）。本包两个都沾，必须适配。

### ① 主人身份：上游布尔值优先

`tools/lib/owner.mjs` 与 `tools/self_restart.mjs` 的内联门禁，判据顺序改为：

```
env.isOwner === true / env.user.isOwner === true / env.caps.user.isOwner === true → 放行
否则 → 自己比白名单（groupAdmin.owners ∩ 发送者 openid）
```

**为什么 false 不硬否决**：

- 1.13.50 里上游的 `turnIsOwner` 与我们自己的比对**同源**（都是 groupAdmin.owners ∩ turnSenderId）
  ⇒ 上游给 false 时我们再比一遍是等价无操作；
- 1.13.48 上 `env.isOwner` 恒 false（读的是 schema 里不存在的 `config.owners`）
  ⇒ 硬否决会把主人锁在门外。

保留 self-比对 ＝ 同时兼容两版。

### ② 后台任务：先探官方 `caps.runDetached`

`lib/pure/sub-session.mjs` 的 `runDetached()` 改成：

1. 有 `env.caps.runDetached` → 先调官方的；
2. 官方返回 `{ok:false, reason:'unsupported'}`（1.13.50 就是这种）→ **识别出来并回落**到我们自己的
   `sessionController` 桥；
3. 官方真接上实现后 → 自动切过去，我们这层桥自然退休。

`canRunDetached(env)` 现在返回 `{ok, via:'official'|'bridge'}`，方便排查走的是哪条。

### ③ 示例扩展一键同步：加防覆盖检查

上游 1.13.50 新增 `applyExampleOverrides()`，会往
`{dataRoot}/.qqbot-extensions/{tools,commands,hooks,inbound,outbound,botplay}/` 覆写官方示例
—— **那正是本包所有自研代码所在的目录**。

`qqbot-preflight.mjs` 加第 ⑦ 项：同步未启用 → 报 ✓；已启用且有项落在上述目录 → **报错**。

### ④ 兼容声明

```json
"testedWithPlugin": "1.13.50",
"maxPluginVersion": "1.13.50"
```

（原来是 1.13.47，装 1.13.48 时 version-guard 一直报 `too-new` 警告。）

### ⑤ 顺带修的

- `mock-session-cmd.mjs`：上游把 `/bot-new` 超时文案从「开新会话超时」改成
  「开新会话等待超时（宿主可能卡住…）」，断言改成 `/开新会话.{0,4}超时/` ——
  锁语义不锁整句。
- 仓库侧与线上对齐：补进 `lib/pure/sub-session.mjs`、`lib/paths-snapshot.mjs` 等
  已上线但未入仓的文件；删掉 2.21.0 就该删的 6 个自主类命令
  （`自我` `好奇` `技能` `评审` `锚点` `刹车`，它们依赖的 `Bot/自我/` 已不存在）。

### 验证

- `scripts/check-syntax.mjs`：262 个 .mjs **全部通过**
- `test/smoke.mjs`：**57 通过 / 0 失败**
- `qqbot-preflight.mjs`：**0 错误 0 警告**（含新增的示例同步检查）
- 全量回归：**12/12 全绿**

---

## [Unreleased]

## [2.22.0] - 2026-12-09

### 一句话：任务扫描后删掉 2 个确认无产出的任务

## 扫描依据

对 31 个任务做了完整链路扫描（执行次数 + 数据产物 + 内容时间戳），
发现两个任务**既没执行也没产出**：

| 任务 | 今日执行 | 判定 |
|---|---|---|
| `ext-group-insight` | **0 次** | 消费方（bnnrealme 的 runGroupInsight）已随插件删除 |
| `ext-slang-harvest` | 0 次 | 只写「候选词」，需**人工确认**才进黑话本 —— 没人确认 = 无实际作用 |

## 删了什么

```
hooks/group-insight-task.mjs
hooks/slang-harvest-task.mjs
lib/group-insight/           4 个文件
lib/slang/harvest.mjs        294 行
```

## 评估过但不合并的

**人格同步三件套**（persona-from-file / persona-lint / version-guard）：

- 合并需改 3 个已验证文件、把内部函数导出
- 三者总耗时 **不到 10 秒/天**（18-23ms/次）
- **收益太小，风险不对等** → 保持原样

**两套生活流**（ext-life-stream / plugin-life-stream）：

- 一个「记录她此刻在做什么」，一个「判定要不要开口」
- **职责不同，不该合并**

## 评估后降频的

无 —— 所有高频任务的 `note` 都写了「保持 X 分钟不降频」的理由
（日界精度 / 新 agent 补装 / mtime 契约校验），保持原样。

## 验证

- 267 个 `.mjs` 语法全过（原 274，减 7 个文件）
- `test/smoke.mjs` **57/57 通过**

---

## [2.21.0] - 2026-12-09

### 一句话：砍掉整条空转的自主链路，代码量减 2000+ 行

> 主人：「砍掉」「方向相关的也去掉」。

## 盘查结论

拿真实数据统计了 6 个自主任务的产出，**全部为零**：

| 任务 | 执行次数 | 实际产出 |
|---|---|---|
| `self-create`（造物） | 82 | **0**（`reason` 全是 `"T"`，文件 mtime 停在 12-07） |
| `self-think`（反思） | 8 | **0**（全部 `source:"template"`、`wrote:false`） |
| `self-evolve`（演化） | 47 | **0**（全部 `no-change` / `feedback-rejected`） |
| `autonomy-maintain`（维护） | 58 | **0**（只报 `healthy:true`） |
| `autonomy-create`（造物） | 184 | **0**（55 次 `no-route`、48 次 `no-plan`） |
| `autonomy-inbox`（收件箱） | 13 | **0**（最后 `scanned:1, ran:0, skipped:1`） |

**损耗**：1057 条日志 / 约 100KB，每轮都调 LLM 却拿不到路由。

## 删了什么

### hook（6 个）
```
self-create-task.mjs
self-think-task.mjs
self-evolve-task.mjs
autonomy-maintain.mjs
autonomy-create-task.mjs
autonomy-inbox.mjs
```

### 命令（2 个）
```
commands/造物.mjs    （依赖已删的 findWork）
commands/方向.mjs    （方向卡系统）
```

### 方向系统（整条）
```
lib/io/autonomy-directions.mjs   683 行
lib/io/autonomy-create.mjs       282 行
lib/io/autonomy-engine.mjs       330 行
lib/io/autonomy-verify.mjs
scripts/init-directions.mjs
test/directions.mjs
templates/自主方向/
```

**合计约 2000 行。**

## 保留了什么

| 项 | 理由 |
|---|---|
| `self-bored-task`（无聊） | 本质是「找人聊天」，属于主动社交不是自主动手 |
| 日记 | 用户能看到的实际产物（按主人要求不动） |
| 群史 | 同上 |

## 顺带修的

`commands/造物.mjs` 被删后，`check-release.mjs` 自检报「造物.mjs 加载失败」——
这次一起清掉了。

## 迁移去向

有产出的部分（日报/自检/上游/重启）已迁到 **dsh-bnnbotbox 3.20.0** 的 `lib/autopilot/`。

## 验证

- 274 个 `.mjs` 语法全过（原 288 → 减 14 个文件）
- `test/smoke.mjs` **57/57 通过**

---

## [2.20.0] - 2026-12-09

### 一句话：找到「自主系统一直不开子会话」的真根因 —— 调度器传参传错了

> 主人：「自主系统好像还是不开子智能体，然后我发现自主维护的提示词路径不对」。

---

### ① ★ 真根因：调度器给任务传的是**字符串**，不是 env

**实测证据**（`self-create.log`）：

```json
{
  "event": "wake-skip",
  "reason": "no-wakeTo",
  "envKeys": [],
  "capsKeys": [],
  "hasCapsObj": false,
  "capsWakeToType": "undefined",
  "envWakeToType": "undefined"
}
```

`envKeys: []` —— **env 根本不是对象**。

**追代码发现**：`zz-central-scheduler.mjs:554`

```js
const ret = await entry.fn(dueInfo.reason);   // ← 传的是字符串 "到间隔"
```

而所有 hook 的任务执行器签名是 `run(env)` —— 期望拿到 hook env（含 caps/logger/dataRoot）。

**⇒ `env` 实际是 `"到间隔"` 这个字符串**：

- `caps.wakeTo` 拿不到 → 记 `wake-skip reason:"no-wakeTo"`
- `runDetached` 也拿不到桥 → **永远不开子会话**
- 所有依赖 env 的能力（caps / logger / dataRoot）**全部失效**

`registerExecutor()` 存的是原始 fn（`reg.set(key, { fn, meta })`），
没有任何地方做参数转换 —— 所以这个 bug 从调度器上线起就存在。

**修复**：新增 `bindEnv(fn, env)`，在 `registerWithFallback` 注册时把 env 绑进闭包：

```js
const boundFn = bindEnv(fn, opts.env);
registerExecutor(runKey, boundFn, opts.meta ?? {});
```

**验证**（对照实验）：

```
调度器传 "到间隔"，fn 实际收到: ✅ hook env
wakeTo 可用: ✅
对照（未绑定）fn 收到: string — 这正是修复前的状态
```

> ⚠️ 这个修复影响**所有**用 `registerWithFallback` 的扩展任务
> （self-create / self-bored / diary / chronicle / roam / autonomy-* 等 20+ 个），
> 不只是造物。

---

### ② 提示词路径错了（主人指出）

**实测**：`docs/自主造物手册.md` **不存在**
（`01-运行时/docs` 整个目录都没有）。

真正的手册在 `Bot/自我/我的造物手册.md`。

**同一个仓库里两份提示词用了两种路径，只有一份是对的**：

| 文件 | 原路径 | 状态 |
|---|---|---|
| `self-create-task.mjs` | `Bot/自我/我的造物手册.md` | ✅ 对的 |
| `self-bored-task.mjs` | `Bot/自我/我的造物手册.md` | ✅ 对的 |
| `autonomy-create-task.mjs` | `docs/自主造物手册.md` | ❌ **不存在** |
| `autonomy-inbox.mjs` | `docs/自主造物手册.md` | ❌ **不存在** |

已统一改成 `Bot/自我/我的造物手册.md`。

---

### ③ 自主任务的提示词没提子会话

排查发现 4 个自主任务里，只有 2 个提了：

| 任务 | 有子会话指引 |
|---|---|
| `self-create`（造物） | ✅ 2 处 |
| `self-bored`（无聊） | ✅ 2 处 |
| `autonomy-create`（自主造物） | ❌ **0 处** |
| `autonomy-inbox`（收件箱） | ❌ **0 处** |

**但现在有了 ① 的修复，这条其实不那么关键了** ——
因为 env 修好后 `runDetached` 能正常工作，
`self-create` 会**代码层面**走独立会话，不依赖提示词。

仍然给 `autonomy-inbox` 补了一段说明（它是纯提示词驱动的：
唤醒后由她在会话里自己判断做什么）。

---

### 验证

- 288 个 `.mjs` 语法全过
- `test/smoke.mjs` **57/57 通过**
- 环境绑定对照实验：修复前收到 `string`，修复后收到 hook env

---

## [2.19.0] - 2026-12-09

### 一句话：拿真实运行数据做了一次全链路体检，修掉四处「看着在跑、其实没通」

> 主人要求：「不要光凭那个代码，拿真实环境数据来测」。
> 以下每一条都是**实测证据**，不是读代码推断。

---

### ① 记忆功能：全部正常（体检结论，无需修改）

用真实群数据逐个调用，8 个接口全部返回有效内容：

| 接口 | 实测结果 |
|---|---|
| `readSlang` | 7 条黑话 |
| `readChronicle` | 6 段群史 |
| `readChronicleText` | 真实散文：「十二月刚开始那几天，群里断断续续有人聚着聊过几阵…」 |
| `readRelations` | 10 对关系（最高 37 次互动，亲密度 0.788） |
| `readBirthdays` | 21 人 |
| `readEvolution` | 10 个快照 |
| `readPerson` | 21 张人物卡 |
| `memory_query` | 8 个 action 全部可用 |

数据规模：21 张人物卡 / 502 条消息归档 / 6 段群史 / 7 条黑话 / 10 对关系。

---

### ② 心跳失败时完全看不到原因 → 加落盘日志 + 链路探针

**实测**：主群 `heartbeat-wake-ledger` 记着 `dailyCount: 0`，
receipt 写的是 `status: "wake-failed"` —— 心跳生成了，**但一次都没送达**。

**根因之二是不可观测**：`log()` 只走 `console.log`，
实测日志文件里**一条都没有**，失败时完全不知道断在哪一环。

**修复**：

- 日志同时写 `{data}/heartbeat-bridge.log`
- 失败时跑 `probeWakeChainSafe()`，记录四个可能的断点：
  - `registered` —— 这群在注册表里吗（false = 幽灵群）
  - `managerCount` —— qqbot 实例数（0 = 没起来；>1 = 多实例）
  - `findManager` —— 群归属能命中吗
  - `recordInMemory` —— 会话在内存表里吗（false = 被 IdleEvictor 回收）

下次失败可以直接定位，不用再猜。

---

### ③ 联想引擎：命中率过低 → 扩覆盖面 + 修关键词提取

**实测**（真实群数据）：

```
"莫西莫西" → 命中 4 条  ✅
"签到"     → 0 条      ❌
"老样子"   → 0 条      ❌
"Bnnforce 今天没来" → 0 条  ❌
```

**两个根因**：

**a. 关键词提取把有用信息切掉了**

`"Bnnforce 今天没来"` 产出 `["今天没来","今天没","天没来","今天","天没","没来"]`
—— 前 6 个全是「今天/没来」的碎片，**"Bnnforce" 这个真人名根本没进候选**
（提取正则 `/[\u4e00-\u9fa5]+/` 只收中文，英文被整段丢掉）。

修复：先按整词切（英文/数字/完整词组权重最高），再补中文 n-gram，最后去重叠。

**b. 匹配范围只有黑话/生日/群史日期**

修复：加两路——
- **人物卡**（新增 `listPersonNames(gid)`，按名字匹配，不需要 openid）
- **群史正文**（`readChronicleText` 的散文逐句匹配）

修复后：
```
"Bnnforce" → 2 条  ✅（生日 07-28）
"三月的肥鱼" → 1 条  ✅（群成员卡）
```

> 「签到」「老样子」仍 0 条 —— 这两个词在现有记忆库里**确实没有对应内容**，
> 不是 bug。要让它们有结果，得靠记忆沉淀去记录。

---

### ④ 生活流数据被污染 + 日期停在 12-07

**实测** `life-stream.json`：

```json
{
  "date": "2026-12-07",
  "usedMaterials": [
    "洗完脸整个人都清醒了，元气满满！",
    "> 要求：**每条必须带明确情绪倾向**，可被标签系统识别",   ← 提示词原文
    "## 心情偏冷（低落、烦闷、疲惫）",                        ← markdown 标题
    "# 爱莉希雅 · 早晨生活素材"                                ← 文件标题
  ]
}
```

**两个问题**：

- **素材污染**：30 条里有 6 条是提示词/markdown 标题被当成生活素材
- **日期停在 12-07**：今天是 12-09，状态没滚动 ⇒ 配额判断会错

**说明**：`parseEventLines()` 的清洗逻辑本身是**对的**
（实测 `# 爱莉希雅 · 早晨生活素材` 这类会被正确丢弃），
所以这 6 条是**清洗逻辑上线之前**留下的历史脏数据。

**修复**：清理历史脏数据（30 → 24 条），日期滚到今天，计数归零。

---

### 验证

- 288 个 `.mjs` 语法全过
- `test/smoke.mjs` **57/57 通过**
- 记忆工具链实测 **8 通过 / 0 失败**
- 联想引擎：人名类查询从 0 命中 → 能命中

---

## [2.18.0] - 2026-12-08

### 一句话：把「过度硬约束」松绑 —— 权限放开、静默丢弃改成可见、提示里说清该开子会话

### ① 写操作权限：主人不再需要「意图词」

**原来**：只有当前消息里出现「写进文件 / 新建文档 / 保存到备忘录」这类词，
才允许 write / edit / bash / read。

**问题**：多轮任务第二轮、记忆沉淀、自主维护时，消息里没有那些词 ⇒ 全被拒。

**现在**：**主人发言 / 非 QQ 会话 → 直接放行**，让模型自己判断该不该写。
群友仍然只认意图词（安全底线不变），危险操作由 risk-review / ALWAYS_DENY_TOOLS 兜底。

### ② 读图权限：主人、私聊、被叫到的人全部放开

**原来**：只能读「本次注入 / 引用 / 最近 120 秒」的图。

**现在**：主人 + 私聊 + 被 @/叫名字 → 全放开，不再卡时间窗口。
（当年加窗口是因为读图慢且贵，这两个前提现在都不成立。）

### ③ 群友小传（people-memo）与上下文备忘（context-memo）：整个去掉

**原因**：小传是「补上下文」用的，但会话已带完整历史，它反而是**过时信息**
（实测有 43 天前的条目被当成「现状」注入）；备忘同理。

- 数据已删（备份在 `.backup/20261208-people-memo-removed/` 与 `context-memo-removed/`）
- `people_memo` / `context_memo` 两个工具加入 `ALWAYS_DENY_TOOLS`，防止重新写回来
- 注入侧由插件过滤（见下）

### ④ 出站软约束：去重不再丢弃、反模板不再改写

**原来**：
- 8 秒内正文完全相同 → `annihilate` **整条丢弃**
- 2 分钟内长回复重复 → 整条丢弃
- 最近 3 条同开头 → **削掉开头**
- 最近 3 条都以问号结尾 → **删掉末尾追问**

**问题**：群友连问两次，她第二次被静默丢弃，群友看到的是「她不回」；
削开头会把句子削断（「好的，我这就去」→「，我这就去」）。

**现在**：两条去重都改成**只写 `dedupe-style.jsonl` 留痕，正文照发**；
反模板只告警不改写。真正的复读由人格纪律自己管。

### ⑤ 无聊时刻：提示里说清「该开子会话」

**原来** `buildPrompt()` 只说「你能读写文件、跑命令」，没说在哪种会话里跑 ——
实测她就在**群聊会话**里做完了整件事（读手册 → 分析八天群数据 → 写结论，30 秒），
这 30 秒里群友发消息要排队。

**现在**明确分两类：
- 要产出东西的活（分析/改代码/整理文件）→ `session_create` 开独立会话
- 只是想说话（发呆/聊两句）→ 就在群里

### ⑥ 顺带修复：几处早该同步的卡片渲染问题

- `commands/状态.mjs`：八维进度条 `██████░░░░` → 纯数字百分比（QQ 把 █ 渲染成白块）
- `lib/pure/game-core.mjs`：抽签卡 `★★★★☆` → `**运气 N / 10**`
- `lib/pure/card-theme.mjs`：`stars()` / `bar()` 标 `@deprecated`
- `lib/io/pairing.mjs`：结缘卡连线 `━━━━💞━━━━` → `💞`
- `inbound/aac-image-to-path.mjs`：补「有个这个/有这个/刚才那」等提问词

### 验证

- 288 个 `.mjs` 语法全过
- `test/smoke.mjs` **57/57 通过**

---

## [2.17.0] - 2026-12-08

### 新增 — 自主造物走**独立会话**，不再占用群聊

**问题**：「会话自主维护时会占用聊天会话导致聊天暂时失效」

**根因**：`self-create-task` 的唤醒是 `caps.wakeTo()` =
`record.agent.followup(message)` —— 让 agent 在**群聊会话**里跑一个新回合。
会话同一时刻只能跑一个回合，于是造物一跑，群友发消息就要排队。

### ★ 关键发现：不需要改上游，只是插件没声明 inject

之前探针显示 `ctx.get('sessionController')` 恒为 `undefined`，
一度以为「hooks 拿不到建会话能力，必须改上游」。

**读 DSH 源码才发现真相**（`dsh-cordis-host-runner/lib/index.js:627`）：

```js
const denyRead = (prop) => {
  if (ctx.get(prop) !== void 0)
    return rejectGuard(reportFailure,
      \`service "\${prop}" is not injected. Declare it: inject: ['\${prop}', …]\`);
  ...
}
```

**沙箱 ctx 只暴露声明过 `inject` 的服务。** 这是 cordis 的依赖契约，不是权限问题。

给插件加上声明后，探针立刻翻转：

| 服务 | 加 inject 前 | 加之后 |
|---|---|---|
| `sessionController` | undefined | **OK + createSession** |
| `workspaceRegistry` | undefined | **OK** |
| `agents` | undefined | **OK** |

### 实现（两层）

**插件侧**（`dsh-bnnbotbox/lib/index.js`）：

```js
export const inject = ['systemPrompt', 'llm', 'tools', 'sessionController'];
// 挂桥（与 llm 桥同款）
globalThis[Symbol.for('bnnbotbox.sessionController.v1')] = { sc, at };
```

**扩展侧**（新建 `lib/pure/sub-session.mjs`）：

```js
runDetached(env, { task, label, timeoutMs })
```

链路（读源码逐步确认）：

1. `sc.createSession({ cwd })` → 返回 `{ agent, agentPreset }`
2. `agent.session.snapshotEvents()` 记起点
3. `agent.followup(createUserMessage({...}))` 投喂任务
4. 轮询等 `turn/end`
5. `finalAssistantOutput(events)` 收正文

### 改了哪个任务（重要：只改了 1 个）

排查发现**大部分 hook 本来就该用 `wakeTo`**：

| hook | 性质 | 是否改 |
|---|---|---|
| **self-create（造物）** | 后台任务，产出物才重要 | ✅ **改了** |
| chronicle（群史） | 已改为直调 LLM | 本来就不占 |
| diary（日记） | 已改为直调 LLM | 本来就不占 |
| self-bored（无聊） | 本质是聊天 | ❌ 不改 |
| roam / birthday / autonomy-inbox / r4-heartbeat / wake-lottery | 要发言/发卡 | ❌ 不改 |

**只有造物是「后台任务 + 走 wakeTo」的组合**，所以只改它。

### 降级

任何一环失败都回落 `wakeTo`（行为退化成现状，不崩）：

| 事件 | 含义 |
|---|---|
| `detached-unavailable` | 桥不存在（插件没挂上） |
| `detached-skip` | 建会话/投喂失败 |
| `detached-error` | 抛异常 |
| `detached-ok` | 成功（附 sessionId / ms / chars） |

### 验证

- 288 个 `.mjs` 语法全过
- `test/smoke.mjs` **57/57 通过**
- `sub-session.mjs` 可加载，`canRunDetached()` 正确返回 `no-sessionController-bridge`（隔离进程无桥，符合预期）

---

## [2.16.3] - 2026-12-08

### 诊断 — 日记拿不到 LLM，加细粒度取证

**症状**：`diary-diag.log` 今天有 **8 条** `no-llm`，
日记文件最新只到 `2026-12-06.md`。

```
2026-12-08T07:33:17Z [diary] no-llm ctx 存在但拿不到 llm 服务
2026-12-08T07:35:27Z 同上
... 共 8 次（每 5 分钟重试一次，一直失败）
```

**排查结论**：

| 项 | 结果 |
|---|---|
| 调度正常 | ✅ `interval everyMs=300000`，5 分钟一轮 |
| 失败不记 `state.last` | ✅ 所以会一直重试，不是永久跳过 |
| 失败时间分布 | 15:33 / 15:35 / 15:38 / 15:41 —— **都在 15:28 重启之后** |
| 插件侧桥 | ❌ **没挂上**（否则 `svcOf` 能拿到） |

**根因方向**：重启后 `dsh-bnnbotbox` 的 `apply()` 里
`ctx.llm ?? ctx.get?.('llm')` 拿不到服务 ⇒ 跳过挂桥 ⇒
`svcOf` 的 globalThis 兜底也空了。

### 改动：失败原因拆成三段

原来只说「ctx 存在但拿不到 llm 服务」，三种可能混在一起：

```js
diag('no-llm', [
  ctx === undefined ? 'ctx=undefined' : 'ctx存在',
  'hasGet=' + (typeof ctx?.get),
  'bridge=' + bridge,          // 全局桥在不在
].join(' '));
```

这样下次失败能直接看出断在哪：
- `bridge=absent` → 插件没挂桥（查插件的 `ctx.get('llm')`）
- `bridge=exists:undefined` → 桥在但没 stream（服务异常）
- `hasGet=undefined` → ctx 形状不对

### 配套：插件侧也加了三段探针

`dsh-bnnbotbox/lib/index.js` 里 `ctx.llm` 与 `ctx.get?.('llm')`
**拆开各自记录**（原来一个 `??` 表达式看不出哪边空），写入
`~/.dsh/bnnbotbox-probe.log`。

> ⚠️ 这两处探针都要**重启**才生效。
> 重启后看两个文件就能定位：`bnnbotbox-probe.log`（插件侧）
> 和 `diary-diag.log`（扩展侧）。

### 验证

- 287 个 `.mjs` 语法全过
- `test/smoke.mjs` **56/56 通过**

---

## [2.16.2] - 2026-12-08

### 修复 — `ext-autonomy-create` 持续 fail（`no-route`）

状态中心「流水」页报 fail；journal 里 `reason:"到间隔"`、`error:""`。
任务自己的日志是 `{"event":"no-route"}`。

**`no-route` 说明 `llm` 拿到了**（否则会先报 `no-llm`），断在 `resolveRoute()`。
而它里面**全是裸 catch**，看不出断在哪个环节。

**修复**：每步留痕。

| 事件 | 含义 |
|---|---|
| `route-ok` | 成功（附 src / provider / model） |
| `route-import-fail` | distiller.js import 失败 |
| `route-null` | resolveDefaultRoute 返回 undefined |
| `route-list-empty` | `llm.list()` 返回非数组或空 |
| `route-list-fail` | `llm.list()` 抛错 |

**背景**：这是 2.12.1 修复后的**问题前移**。
2.12.1 修的是「拿不到 llm」；现在 llm 拿到了，暴露出「路由解析」。

---

## [2.16.1] - 2026-12-08

### 修复 — prompt 与 system 打架

`self-think-task.mjs` 的 prompt 开头写「你是一个 QQ 群里的 AI」，
而 system 里刚注入「你是爱莉希雅」——**两句直接矛盾**，
模型会服从更具体的 user message ⇒ 又变回 AI 腔。

改成中性的「这次的任务：写今天的一句反思。」

### 新增 — 全流程 LLM 诊断

`reflectWithLLM()` 里所有失败都被 `catch { return null }` 吞掉，
日志只能看到「降级成 template」。

**实测**：`self-think.log` 里 `source:"llm"` 出现 **0 次** ——
LLM 从来没成功过，一直没人发现。

现在每个失败点都留痕：`llm-no-service` / `llm-route-import-fail` /
`llm-route-fallback` / `llm-no-route` / `llm-raw` / `llm-empty` /
`llm-too-long` / `llm-throw`。

`llm-raw` 记录**模型原始输出** —— 这是验证「人格有没有生效」的唯一可靠证据。

---

## [2.16.0] - 2026-12-08

### 修复 — 自主任务没有人格，说出来的话「过于 AI」

**主人口述**：「自主心跳唤醒 / 自主造物 / 调度器调度起来的任务似乎没有人格机制，
导致说出来的话过于的 AI 了」

**实测**：全包自己写 system prompt 的地方**全部是通用助手口吻**：

```js
self-create:     '你是一个会自我反省的人'
self-think:      '你是一个诚实的自我反思者'
chronicle:       '你是一个温柔、细腻、记性很好的角色…'
diary:           '你是一个温柔、细腻、会写日记的角色。'
autonomy-create: （连 system 都没传）
```

**没有一处加载「人格/角色卡/爱莉希雅.md」。**

**为什么群聊正常**：群聊的人格来自 qqbot 的 `session-manager` 挂
`groupPrompt` / `systemPrompt`；自主任务走 hook 直调 `llm.stream()`，绕过了那条路。

### 新增 `lib/pure/persona-prompt.mjs` —— 分层注入

角色卡 4.2KB，整卡塞进去太贵。自动抽取两层：

- **核心画像**（380 字）：一句话定位 + 说话铁律 + 句长标准 + 防 AI 腔
- **完整卡片**：按需，带 `maxChars` 截断

### 关键设计：不是所有任务都该有人格语气

| 任务 | 注入什么 | 为什么 |
|---|---|---|
| 自我反思 / 群史 / 日记 | **完整人格** | 输出是文字，语气就是内容 |
| 自主造物 | **只注入价值观** | 输出是 **JSON**，语气会污染格式 |

群史把**硬约束放在最后** —— 模型对靠后指令服从度更高（尤其「绝不虚构」这种红线）。

覆盖 5 个调用点。注意 `self-create` 和 `autonomy-create` 是**两套独立实现**，两处都得改。

---

## [2.15.1] - 2026-12-08

### 修复 — 白条还有（抽签 / 结缘 / 状态）

主人第二次指出：「排行榜的白条还有啊，然后我记得结缘里面也有一个白条」。

**上次只修了 `bar()`，漏了另外三处同类问题。** 根因都一样：
**QQ 卡片把「实心字符」渲染成白色块**，连续几个就是一根白条。

| 位置 | 之前 | 现在 |
|---|---|---|
| 抽签卡 | `★★★★☆`（`stars()`） | `**运气 8 / 10**` |
| 结缘配对卡 | `━━━━💞━━━━`（连线） | `💞` |
| `/状态` 八维 | `██████░░░░` | `72%` |

**为什么这次才找全**：上次只搜了 `bar(` 和 `█░`，
没意识到 `★☆` 和 `━` 在 QQ 里也是白块。

这次改成**按字符排查**：把「可能渲染成块」的字符列成清单
（`█░▓▒▰▱━▬■□★☆●○◆◇`）逐个扫全包，才抓出剩下三处。

### `stars()` 与 `bar()` 都标记 `@deprecated`

保留函数本体不破坏外部引用，但注释里写清楚**为什么不能用**。

### 抽签卡的排版改进

原来是：

```
**运气 8 / 10**
★★★★☆
```

现在：

```
**运气 8 / 10**
```

数字本身比五个星星更精确 —— 星星只能表达 1/5 的粒度，而运气是 1/10 的。

### 结缘卡的连线

`**A**　━━━━💞━━━━　**B**` → `**A**　💞　**B**`

连线字符 `━` 在 QQ 里是一条粗白杠，反而看起来像分隔线断了。

### 验证

三张卡实测输出无任何块字符：

```
✅ 抽签卡   ✅ 排行榜   ✅ 结缘卡
```

- 286 个 `.mjs` 语法全过
- `test/smoke.mjs` **55/55 通过**

### 教训

**「渲染成块」的字符不止 `█`。** 下次遇到类似问题，
按「字符类别」排查（方块/几何图形/星形），不要只搜已知的那一个。

---

## [2.15.0] - 2026-12-08

### 改进 — `/签到` 打命令即完成，不再需要点按钮

**主人口述**：「签到命令能不能直接就是签到啊，不要加一个按钮点了」

**旧行为**（两步）：

```
/签到  →  发一张「每日签到」卡片（带一个「✅ 签到」按钮）
       →  用户再点按钮
       →  才真的签到
```

对新用户来说是**两步**，而且第二步要等卡片先渲染出来。

**新行为**（一步）：

```
/签到  →  直接结算  →  返回「签到成功」卡片（带积分玩法互跳按钮）
```

**为什么仍然是卡片而不是纯文本**：
结算结果还要能一键跳到抽签/猜拳/骰子/结缘 —— 纯文本没有按钮。
所以是「**一张卡，一次到位**」：既结算了，又给了下一步入口。

**两条路径的分工**（改完后的完整图景）：

| 入口 | 行为 |
|---|---|
| `/签到` 命令 | **直接结算**，返回结果卡 |
| 从别的卡片点「📅 签到」 | 打开状态页（可查看今日是否已签） |
| 状态页里点「✅ 签到」按钮 | 仍然能签到（保留，不影响） |

三条路径共用同一套积分逻辑（`lib/points`），状态不会打架。

### 实现细节

- `commands/签到.mjs` 重写：不再调 `fireCard`，改直接 `pts.checkin()`
- 成功时优先用 `writeCard` 发卡片（带 `go:*` 按钮），卡片不可用则回落 markdown 文本
- 「今天已签过」也保留下一步按钮 —— 不要只写一句"明天再来"就断了
- `botplay/daily-checkin.mjs` 补注释说明它现在的定位（状态查看页）

### 验证

- 286 个 `.mjs` 语法全过
- `test/smoke.mjs` **55/55 通过**
- 命令模块可加载，无 openid 时正确回落提示

---

## [2.14.1] - 2026-12-08

> 主人截图指出：排行榜的进度条「好难看」+ 「emoji 收敛成一套」。

---

## 一、去掉进度条（QQ 里渲染成了白块）

**症状**（主人截图）：排行榜里每个名字下面一根粗白条 + 一串斜线。

**根因**：`card-theme.mjs` 的 `bar()`：

```js
return '█'.repeat(n) + '░'.repeat(10 - n);
```

QQ 卡片把 `█` 渲染成**实心白块**、`░` 在深色背景上几乎不可见
⇒ 变成「一根粗白条 + 一串斜线」。

**修复**：排行榜与结缘都改纯文字排版：

```
🥇 Bnnforce（你）　**56**
🥈 Bnn 听歌备用号　**4**
```

分数用 `**` 加粗，靠右的视觉重心自然形成，比假进度条清爽。

`bar()` 已标记 `@deprecated`（保留函数不破坏外部引用，但新代码别用）。

同理不要用：`▓ ▒ ▰ ▱ ━ ═`（在 QQ 卡片里都有渲染问题）。

---

## 二、emoji 收敛成一套

**改之前实测：非注释代码里有 70 种 emoji，语义重复严重：**

| 重复 | 分布 |
|---|---|
| 🔄 / 🔁 | 都是「再来一次」 |
| 💰 / 💎 | 都是「积分」 |
| 🎴 / 🌟 | 都是「抽签」 |
| 📊 / 🏅 | 都是「排行」 |
| 📅 / 🗓 | 都是「日期」 |

### 新增唯一真源 `lib/pure/emoji.mjs`

32 个条目，每个语义一个 emoji：

```js
import { E } from '../lib/pure/emoji.mjs';
title(E.checkin, '每日签到');
```

**收敛对照**：

| 语义 | 统一用 | 已废弃 |
|---|---|---|
| 再来一次 / 刷新 / 重试 | 🔄 | ~~🔁~~ |
| 积分 / 余额 | 💰 | ~~💎~~ |
| 抽签 | 🎴 | ~~🌟~~ |
| 排行榜 | 📊 | ~~🏅~~ |
| 日历（纯工具） | 🗓️ | ~~📅~~（签到仍 📅） |

### 但保留各玩法的专属图标

不是为了越少越好 —— 玩法之间要有辨识度：

📅 签到 · 🎴 抽签 · ✊ 猜拳 · 🎲 骰子 · 🎁 抽奖 · 💞 结缘 · 📊 排行榜
· 🗓️ 日历 · 🖼️ 来张图 · 🎭 人格切换 · 🎮 玩法总览

前三名也保留 🥇🥈🥉（这是有价值的信息）。

### 实际改的地方

| 文件 | 改动 |
|---|---|
| `botplay/random-image.mjs` | 主按钮 🔁 → 🔄 |
| `lib/pure/game-core.mjs` | 「再来一次」🔁 → 🔄 |
| `lib/points/format.mjs` | ICONS 改为引用词表（🌟→🎴、🎯→✊、💎→💰） |
| `commands/签到.mjs` | 🌟 → 🎴、💎 → 💰 |

**注意：猜拳的 ✌️ / 🖐 / ✋ 保留** —— 那是**输入解析别名**
（群友可以打字「剪刀」「布」或直接发手势），不是展示用图标。

---

## 三、文档

`docs/卡片规范.md` 新增两节：
- §五 emoji 统一（唯一真源 + 收敛对照表 + 保留专属图标的理由）
- §五-b 不要用方块字符画进度条（含 QQ 渲染问题的解释）

---

## 验证

- 286 个 `.mjs` 语法全过
- `test/smoke.mjs` **55/55 通过**
- 排行榜渲染实测：无 `█`/`░` 残留

---

## [2.14.0] - 2026-12-08

> 主人实测提了 4 个问题，全部修完 + 一套卡片规范。

---

## 一、结缘：永远提示「还能拿 3 次」（真 bug）

**症状**：命令触发积分上限后，点「再来一次」仍提示「还能拿 3 次」，但总积分不涨。

**根因**：`botplay/pairing.mjs` 读的是**结缘自己的 store**：

```js
const stNow = S2.readState(gid);
const p = stNow?.players?.[uid]?.pairing;   // ← 恒 undefined
```

而那个 store 的结构是 `{ version, gid, days, history }` —— **根本没有 `players`**。
⇒ `used` 恒 0、`left` 恒 3 ⇒ 提示与真实次数完全脱节。

真实次数在**积分账本**（`人格/积分/<openid>.json` 的 `pairing.awardedToday`）。

**修复**：改走 `pts.status()` —— 新建的**今日玩法状态唯一入口**。

---

## 二、抽签：没有任何积分提示

**症状**：抽签后卡片上没有积分信息。

**根因**：只处理了 `r.ok`，**没有 else**：

```js
if (r.ok) { awardLine = ... }   // ALREADY 时不进这里，awardLine 保持空串
```

而抽签的 seed = `${dateKey}|${openid}` ⇒ **同一天同一人永远同签**（刻意防刷）
⇒ 同一天第 2、3 次全是 `ALREADY` ⇒ 全部静默。

**修复**：三种情况都说清楚 —— 拿到分 / 今天已领过 / 服务异常。

---

## 三、结缘返回口径失真（排查中发现的第二个 bug）

原来 `fromPairing` **无条件**返回 `{ ok:true, points }`，即使 `canAward=false`
也报 `points=10` ⇒ 调用方以为"发了 10 分"，实际余额没动。

**修复**：返回真实结果：

```js
{ ok: true, awarded: false, points: 0, reason: 'DAILY_CAP', balance, pairingLeft }
```

⚠️ 修复时踩到一个坑（写进注释了）：
`store.update()` 会把 mutator 的返回值**原样写进档案**，
所以 mutator **必须返回 data 本身**，结果信息要用闭包外变量带出去。
第一版直接返回包装对象，把用户档案写成了 `{data: {...}}`（已修正并清理测试数据）。

---

## 四、新增：今日玩法状态唯一入口 `todayStatus()`

**原来**：`lib/points/earn.mjs` 的 `todayStatus` 只覆盖签到/抽签/猜拳/骰子，
**结缘完全没进来** —— 所以 pairing.mjs 只能自己猜，猜错了。

**现在**：把所有会每日重置的玩法统一聚在一处：

| 玩法 | 落库字段 | 每日上限 |
|---|---|---|
| 签到 | `checkin.lastDate` | 1 次 |
| 抽签 | `fortune.lastDateKey` | 1 次 |
| 结缘 | `pairing.lastDateKey` + `awardedToday` | 3 次 |
| 猜拳 | `dailyPlay.byGame.rps` | perGameDailyCap |
| 骰子 | `dailyPlay.byGame.dice` | perGameDailyCap |

同时把结缘上限从**魔法数字**挪进配置：`pairingDailyAwardMax: 3`。

---

## 五、关于「每日 0 点重置」（主人问的）

**结论：积分系统没有重置定时任务，也不需要。**

全部是**惰性判定**：每次读写时把「档案里的 dateKey」与「当前时区的 dateKey」比一次，
不等就当新的一天算。

**好处**：
- 不用在零点跑东西，省一次唤醒
- 重启/休眠/错过零点都不会漏重置
- 测试可以直接拨 `nowMs` 验证（已实测跨天）

**已实测**（`__test_crossday__`）：

```
今日 23:59：用完 3 次 → pairingLeft=0
次日 00:01：pairingLeft=3 自动恢复
            剩余 rps/dice 恢复 5/5
            checkin/fortune 均变 false
            次日第 1 次结缘正常发分
```

这套机制的说明已写进 `lib/points/config.mjs` 的 `timezone` 字段注释里。

---

## 六、签到卡：补上指向其它积分玩法的按钮

原来签到完就止步于本卡，用户不知道还有抽签/猜拳/骰子/结缘能拿分。

现在：主操作 + 一排 `go:*` 互跳按钮（抽签/猜拳/骰子/结缘/排行榜），
统一走 `card-nav` 的 `runNav`，与其它卡片同一套点击分发。

---

## 七、玩法总览卡：强化分类

文本层面本来就有分类，问题是**信息量不够** —— 分不清「哪些能拿分」。

现在：

```
**积分** ── 能赚积分
📅 签到　每天 1 次，+5 分　＋
🎴 抽签　每天 1 次，按星级 +0~5 分　＋
💞 结缘　每天前 3 次给分，最多 +20　＋
📊 排行榜　看本群谁分最多

**工具** ── 不涉及积分
🗓 日历　公历、农历、节气
```

能拿分的行尾带「＋」，一眼能扫出来。

---

## 八、新增：卡片规范（轻度）+ 统一写盘层

**问题**：11 个 botplay 模块**每个都自己写了一份 `setCard`**，签名和行为都不同：

- `wake-lottery` / `pairing` 自己设 `buttonsPerRow = 2`，别的卡是默认
- `random-image` 根本没有 buttons 参数
- 有的默认 `buttons = []`（**空数组 QQ 会拒发**），有的默认一组兜底按钮

**修复**：新增 `lib/pure/card-write.mjs`：

```js
import { writeCard } from '../lib/pure/card-write.mjs';
writeCard(ctx, '正文', buttons, { buttonsPerRow: 2 });
```

统一四件事：
- contentText 赋值（数组自动拼行、过滤空行）
- buttons 赋值 + **空按钮自动兜底**
- buttonsPerRow 钳制在 1–5
- 返回 `ctx.card()` 便于链式 `.dirty = true`

11 个模块全部改为委托，只保留各自需要的 `buttonsPerRow`。

配套文档：`docs/卡片规范.md`（126 行）——
按钮契约、id 命名前缀、emoji 不撞车、结构模板、改动自查清单。

**规范故意不管**：文案风格、数据排版细节、配色。要升级到中度规范（强制工厂 + linter）时再说。

---

## [2.13.0] - 2026-12-08

### 新增 — 主动逛的**群白名单**（`onlyGroups`）

**主人要求**：「能不能指定一下群，还是自动寻找群的」→ 加白名单，两种都支持。

**做法**

配置项 `roam-config.json`：

```json
{
  "onlyGroups": ["688E3805510AD91D9276932A301A9747"]
}
```

| 值 | 行为 |
|---|---|
| **空数组**（默认） | 保持原来的**自动发现**（扫心跳目录 + 多道筛选） |
| **填了群号** | **只逛这些群**，其余一律跳过 |

环境变量覆盖（最高优先级）：

```bash
BNN_ROAM_ONLY_GROUPS=A,B,C
```

群号就是 `.qqbot/groups.json` 里的 key（32 位大写十六进制）。

---

### 设计细节（四条，每条都验过）

**① 白名单优先于一切启发式筛选**

放在 `listGroups()` 最前面。白名单是**显式意图**，应该压过自动判断。

**② 但注册表校验仍然保留**

```js
const real = allow.filter((g) => isRegisteredGroup(g));
return real;
```

填了幽灵群 → 逛 **0 个**，而不是偷偷回落到自动发现。
（主人显式指定了范围，就不该扩大范围。这条和「全非法值回落自动」不同 —— 一个是配置写错，一个是意图明确。）

**③ 输入归一化**

```
小写 + 前后空格  →  自动 UPPER + trim
非法项（群名/空串）→  静默丢弃，不影响其它合法项
全部非法         →  回落空数组 = 自动发现（绝不"一个都不逛"）
```

**④ 白名单里的幽灵群会记日志**

```
[挑群] 白名单里有 1 个群不在 qqbot 注册表，已忽略: CDBCAE49A0BE
```

---

### 验证

**配置解析 6/6**：

| 情形 | 结果 |
|---|---|
| 默认（无配置） | `[]` → 自动发现 ✅ |
| 配置白名单 | 正确读入 ✅ |
| 小写 + 空格 | 归一化为大写 ✅ |
| 含非法项 | 只留合法项 ✅ |
| 全非法 | 回落自动发现 ✅ |
| 环境变量 | 覆盖成功 ✅ |

**白名单 × 注册表组合 4/4**：

| 情形 | 逛几个 |
|---|---|
| 填 1 个真实群 | 1 ✅ |
| 填 2 个真实群 | 2 ✅ |
| 填 1 个幽灵群 | 0 ✅ |
| 真实 + 幽灵混合 | 1 ✅ |

**回归**：284 个 `.mjs` 语法全过，smoke **53/53**。

---

### 本机已配置

`roam-config.json` 已写入主群：

```json
"onlyGroups": ["688E3805510AD91D9276932A301A9747"]
```

（Bnn的猫群喵。另一群 TEST 暂不逛 —— 想加就把它追加进数组。）

---

## [2.12.2] - 2026-12-08

### 修复 — B 站自动唤醒一直在新建会话（幽灵群）

**症状**（主人截图）：侧栏不断冒出「B站找单机游戏推荐并分享」这类**新会话**，
而不是在该群的既有会话里继续。

**实测证据**（`wake-log.jsonl`）：

```json
{"tag":"roam","peerId":"CDBCAE49A0BE1149618217F028564634",
 "stage":"retry-after-create","created":"26ad50e8-7491-1277-985e-a798418c0be7"}
```

而 `.qqbot/groups.json` 里**只有两个群**：

```
688E3805510AD91D9276932A301A9747  (Bnn的猫群喵)
D227D378030BB321215B8526BE90F513  (TEST)
```

用 `sha256("qqbot:1905796406:group:<gid>")` 前 8-4-4-4-12 验证：

| 群 | 派生会话 id | 结论 |
|---|---|---|
| 688E...（猫群喵） | `ba069130-...` | ✅ 磁盘上有 |
| D227...（TEST） | `962b8da7-...` | ✅ 磁盘上有 |
| CDBCAE49... | `26ad50e8-...` | ❌ **幽灵群，本不该存在** |
| 1847C39C... | — | ❌ 幽灵群 |

**根因链**（三层）

1. `roam-scheduler.mjs` 的 `listGroups()` 从 **`dsh-anti-ai-persona` 的心跳目录**取群列表
   `~/.dsh/data/dsh-anti-ai-persona/state/heartbeat/*.json`
2. 那个目录里有 **4 个**群，其中 2 个是换账号/退群后留下的**残影**（心跳没人清）
3. 唤醒幽灵群 → `wakeTo` 必然失败（注册表里查不到归属）→
   走 `ensureSession()` 兜底 → `getOrCreateByPeerWeb()` **无条件建会话**
4. 会话 id 由 `sessionKey` 确定性派生 ⇒ **每个幽灵群 = 侧栏一个崭新空会话**

**修复（两层防护）**

**① `lib/peer-id.mjs` — 建会话前必须校验群真实存在**

新增 `isRegisteredGroup(pid)`：查 `{.qqbot}/groups.json` 有没有这个 key。

```js
if (String(sc) === 'group' && !isRegisteredGroup(pid)) {
  return { ok: false, error: 'peer-not-registered' };
}
```

- **fail-open**：注册表推不出位置 / 文件还不存在 / 任何异常 → **放行**
  （宁可让它建，也不能因为文件暂时读不到就完全不建会话）
- `c2c` 私聊不查 —— 私聊 peer 本来就不在群表里

**② `hooks/roam-scheduler.mjs` — 挑群时先过滤幽灵群**

心跳目录是别的插件的数据，**不清它**；但挑群必须以 qqbot 注册表为准：

```js
const real = picked.filter((g) => isRegisteredGroup(g));
return real.length ? real : picked;   // 夹逼 + fail-open
```

顺带加日志去重（同样的幽灵群只报一次，不刷屏）。

**验证**

幽灵识别 4/4 正确：

```
✅ Bnn的猫群喵      注册=true（期望 true）
✅ TEST            注册=true（期望 true）
✅ 幽灵群1          注册=false（期望 false）
✅ 幽灵群2          注册=false（期望 false）
```

回归：284 个 `.mjs` 语法全过，smoke **53/53**。

**遗留**

磁盘上已有的那个空会话 `26ad50e8-...` 不会自动消失 ——
它已经是历史数据。可在 DSH 侧栏直接删除，删掉后不会再生成。

---

## [2.12.1] - 2026-12-07

### 修复 — 三个自主任务永远拿不到 LLM（每次都 no-route）

**症状**（状态中心「流水」页截图）：

```
ext-autonomy-create   fail
ext-self-bored        fail
```

`autonomy-create-task.log` 里：

```
{"event":"no-route"}
{"event":"no-plan","ms":16}
{"event":"boot","ok":false,"changed":0,"outcome":"fail"}
```

**根因**：三个 `self-*` 任务都直接写

```js
const llm = kernel?.get?.('llm');
```

但扩展 hook 的 ctx 属于 **qqbot 插件的子 fiber**，而 `dsh-llm` 在另一条 fiber 分支上 ——
`ctx.get('llm')` 拿不到，于是恒 `undefined` ⇒ 每次 `no-route`。

对比：日记早就改用 `svcOf(env.ctx, 'llm')`（它会依次试
`caps.kernel` → `caps` → `kernel` → `ctx`，最后回落到插件的 `globalThis` 桥），
所以日记能工作而这三个不能。

**修复**：三个文件全部改用统一入口 `svcOf()`：

| 文件 | 改动 |
|---|---|
| `hooks/autonomy-create-task.mjs` | 导入 `svcOf`，`askForPlan()` 增加 `env` 参数 |
| `hooks/self-create-task.mjs` | 导入 `svcOf`，`proposeWithLLM()` 改用 svcOf |
| `hooks/self-think-task.mjs` | 导入 `svcOf`，`reflectWithLLM()` 改用 svcOf |

**验证**（隔离测试）：

```
svcOf(qqbotCtx, 'llm')  → ✅ 拿到桥接的 llm
svcOf(kernel, 'llm')    → ✅ 拿到桥接的 llm
清桥后 svcOf            → ✅ 正确返回 undefined
```

---

### 附带发现：`resolveDefaultRoute()` 本身是好的

实测四种 llm 形状都能正确解析：

| 形状 | 结果 |
|---|---|
| `listProviders` 返回 `['deepseek']` | ✅ `{provider, model}` |
| `listProviders` 返回 `[{id}]` | ✅ `{provider, model}` |
| 有 `currentModel()` | ✅ `{provider, model}` |
| 空实现 | 正确返回 `undefined` |

所以问题**只在「拿不到 llm」这一步**，不在路由解析。

---

## [2.12.0] - 2026-12-07

### Added
- `lib/pure/llm-call.mjs`：扩展 hook 直调宿主 LLM 的统一入口
  （此前日记/编年史够不到 llm 服务，只能退化成写占位）。

### Fixed
- **日记**：`diary-task.mjs` 补上 `EXT_DATA` / `dirname` 导入 —— 未定义标识符让
  `diagDiary()` 每次调用都抛 ReferenceError 且被静默吞掉，导致「唤醒诊断 0 条日志」，
  让上一轮误判成「wakeTo 没被调用」。同时删掉占位日记分支：拿不到内容时不再写假日记、
  不再打 `state.last` 标记（原来会永久跳过当天）。
- **编年史**：`generateNarrative()` 原来唤醒成功后**无条件 return null**，
  正文永远落不了地（`rewritten` 恒为 0）；改直调 LLM 生成后落盘。
- **编年史清洗**：新增 `stripMetaInstruction()` —— 模型偶尔会先复述一遍写作要求
  再写正文，那段元指令会原样进群史。
- **收流**：`llm-call` / `llm-host` / `diary/llm` 三处收流把 `reasoning-delta`
  （思考过程）当成正文拼了进去。官方 `joinAssistantStreamText()` 明确只取 text-delta。
- **任务调度**：`sweepStaleLeases()` 现在也清理进程被杀时留下的
  `<task>.json.tmp-<pid>-<ts>` 中间文件（原来只认 `.json`，这些永久残留）。
- **B 站分享**：删掉「无被动回复窗口就不发卡」的前置门禁 —— 它会退化成让模型
  念出一整条裸链接。改为无条件发卡，失败由底层降级成 markdown + 封面。
- **出站清洗**：裸 URL 现在也纳入脏特征并剥离（此前只认 markdown 链接形态）。

### Docs
- README 与 `docs/扩展包开发规范.md` 清掉已下线的小店描述
  （小店 2026-12-06 删除，但文档里还写着「积分经济、小店」和 `BNN_SHOP_ROOT`
  环境变量 —— 那些变量早已无人读取）。
- 代码里的 `shopErr` 保留：那是 `pure/errors.mjs` 的历史函数名，
  被积分系统广泛引用，改名没有收益只有风险。

### Changed
- `tasks.json` 里 `ext-chronicle` 从 `interval 24h` 改为 `daily 23:10`
  （原配置在「启动播种基准 → 等 24 小时」之间被频繁重启打断，journal 里记录数一直是 0）。


## [2.11.0] - 2026-12-05

### Added — 任务中心三层总闸（开关终于真的能开关）

**主人原话**：「关掉了所有的插件开关之后，任务中心的任务依旧在正常执行，任务中心是不是不归任何管理」

**问题确认**：确实没有任何总开关。

| 层 | 管辖 | 修复前 |
|---|---|---|
| `tasks.json` | 每条任务自己的 `enabled` | 37 个全 `true` |
| **ext 任务（28 个）** | 各自 hook 的 `registerWithFallback` | ❌ **完全没有总闸** |
| plugin 任务（9 个） | 插件 L1 开关 | ✅ 2026-12-03 已修 |

关掉所有插件开关后，`memewiki-adapter` / `persona-from-file` / `trim-agent-tools` /
`version-guard` / `autonomy-maintain` / `diary-task` 等**全都在正常跑**。

### 三层开关（从粗到细）

```json
{
  "masterEnabled": true,          // ① 总闸：false = 整个任务中心停摆
  "disabledOwners": ["ext"],      // ② 来源闸：按 owner 停
  "tasks": [
    { "id": "...", "enabled": true }  // ③ 单任务开关（原有）
  ]
}
```

任一命中：**不执行、不写 journal**（关掉是正常状态，不是异常，不刷盘）。
字段全部可省略，默认等价于「全开」—— 老配置零迁移。

### 实现

- `lib/central-core.mjs`：新增 `gateOf(config, task)` 裁决函数（三层优先级：总闸 > 来源 > 单任务）；
  `validateConfig` 解析并校验两个新字段（非法来源会 warn 并忽略）
- `hooks/zz-central-scheduler.mjs`：`tick()` 入口过闸；启动自检也过闸（总闸关掉时不再报「缺执行器」）；
  启动日志显示当前闸门状态

### 实机验证

| 操作 | 结果 |
|---|---|
| 关总闸（`masterEnabled=false`） | 近 120 秒 journal **0 条** |
| 恢复总闸 | 60 秒内恢复 **20 条** |
| 只关 ext（`disabledOwners=['ext']`） | 最后一条后**再无新记录** |
| 全部恢复 | 任务正常跑 |

**都不需要重启**（tasks.json 1 秒热生效）。

### 测试

新增 `test/master-switch.mjs`（15 条断言：三层裁决 + 优先级 + 字段解析 + 非法来源忽略），
已接入统一回归（`维护/04-测试/mock-master-switch.mjs`）。

### 文档

`Bot/文档/开发手册/插件开关规范.md` 已补充「任务中心不归插件管」一节。
## [2.10.0] - 2026-12-02

> 本轮是**自主方向系统**：把「该创造点什么了」从一句话变成十张可照着做的方向卡。

### 新增

- **自主方向卡系统**（`lib/io/autonomy-directions.mjs`）：
  一批 Markdown 方向卡（YAML frontmatter + 五段正文），放在
  `{WORKSPACE_ROOT}/自主/方向/`，她可以自己改、主人也可以改，**改卡不用改代码、不用重启**。
  三层来源：用户区 > 出厂卡（`templates/自主方向/`）> 内置常量兜底，永不为空。

- **十张出厂方向卡**：日常维护 / 代码健康 / 测试补强 / 性能优化 / 清理归档 /
  自主创新 / 借鉴开源 / 群聊洞察 / 人格自省 / 自定方向。
  每张卡都写清「什么时候该选」「具体做什么」「不做什么」「验收标准」「做完记什么」，
  以及「什么时候**不该**选它」——防止被方向卡绑架、为了做事而做事。

- **确定性挑选算法**（`pickDirection`）：只看 `autoPick`、排除冷却期、
  按 priority 降序 + 最久没做优先；建议类型（create/maintain/reflect）优先匹配同 kind 的卡，
  匹配不到自动放宽。**全被冷却挡住就返回空，不硬挑。**

- **`/方向` 命令**（仅主人）：列表 / 看全文 / 选（pin 下次优先）/ 做（立刻唤醒）/
  加（建骨架卡）/ 停（`autoPick: false`）/ 恢复。

- **`scripts/init-directions.mjs`**：把出厂卡幂等铺到工作区（已存在的不覆盖，
  `--force` 才覆盖，`--prune` 可选清孤儿）。

- **`docs/自主造物手册.md`**：评估（五维打分 + 否决条件）、测试（T0-T5 六级 + 假测试识别）、
  稳定性 / 性能 / 安全红线、交付与回滚。动手前读它。

- **`test/directions.mjs`**：74 条真断言，覆盖 frontmatter 解析、元数据校验、
  三层合并、挑选算法（含冷却/kinds 放宽/exclude）、记账（原子写/历史裁剪/坏 JSON）、
  渲染（空池/建议优先/超长截断）。已接入统一回归（`维护/04-测试/mock-directions.mjs`）。

### 修复（真 bug，本轮顺手发现）

- **botplay 自愈从来没跑过**：`autonomy-maintain.mjs` 的 `runOnce()` 里写了
  `env?.dataRoot`，但函数签名根本没有 `env` 参数 ⇒ `ReferenceError: env is not defined`
  ⇒ 被下面的 `catch` 吞掉 ⇒ 日志里只有一行 `botplay-heal-fail`，
  而「每 4 小时检查一次 botplay-events.json，丢了自动重建」这个**关键自愈一直没生效**。
  这正好是开发手册 9.6 说的「catch 里 return 默认值让失败伪装成正常」的又一次现场。
  修法：`runOnce` 接 `opts.env`，`run()` 和兜底定时器都传进去。已实测：
  修复前 steps 里没有「botplay 自愈」，修复后有（total 11）。

### 改动

- **`hooks/autonomy-inbox.mjs`**：唤醒时把方向卡简报一起交给她（一张完整正文 + 其余标题）。
  建议类型会映射到方向 kind。**叫醒了才记冷却** —— 叫不醒不记，否则冷却被白白消耗。
- **`hooks/autonomy-create-task.mjs`**：`askForPlan` 的 prompt 里带上方向卡；
  她判定「今天不做」也记一次（`skipped`），免得每 12 小时重复挑同一张卡。

### 设计取舍（为什么这样做）

- **方向卡是数据不是代码**：卡写错了不会报错、只会静默失效 —— 这正是本项目最贵的坑。
  所以 `loadDirections()` 把解析失败的卡进 `errors` 而不是静默丢弃，并有 74 条测试兜着。
- **挑选是算法不是模型**：模型在「没什么想做的」时会乱挑；算法至少保证按规矩轮转、可复现、可审计。
  建议只是建议，她可以不同意。
- **冷却记在唤醒成功之后**：失败也叫醒不了却消耗冷却，等于这张卡永远轮不到。

## [2.9.0] - 2026-12-02

> 本轮是**性能大修 + 玩法修复 + 全自主维护**。

### 修复（严重）

- **玩法按钮全部失效**：`botplay-events.json` 丢失 ⇒ 事件注册表为空 ⇒
  `findEvent('playground')` 找不到 ⇒ 所有按钮点击返回「事件不存在」。
  影响玩法 10 个按钮、结缘、骰子、签到全部功能。
  已从备份恢复 11 个事件，跳过已下线的 shop/song，把「随心配」改名「结缘」。

- **签到报「事件没有可用按钮」**：`status.signedToday ? [] : [btn(...)]` ——
  已签到时传空数组，QQ 要求卡片必须有按钮 ⇒ 被拒。
  改为给「📊 看排行榜」按钮并接跳转。

- **B站分享不再显示卡片**：日志连续 6 次「官方 card 返回 false」。
  根因是 QQ 群聊发图文卡片必须有「被动回复窗口」（群友 5 分钟内说过话），
  而主动逛多在凌晨 03:57/04:06 跑 ⇒ 必然失败。

- **图片被注入两次**：上游给 `- Image: ... → url`，我们又加 `[图片本地路径:]`，
  格式不同导致模型误判「两张图」。改为【本地副本】并显式声明「同一张图」。

- **附近图捞错上一张**：发第二张图时误判「本条无图」去捞 120 秒前的图。
  收紧判据：必须「本条无附件 + 引用也无图 + 文字在问图」才捞。

- **情绪自强化负反馈**：扩展包副本里还留着「生活流 > 3 条就扣 energy」，
  而插件侧早已删除 ⇒ 她把自己拖到「没力气」。已对齐。

- **日志永不轮转**（9 个文件）：`appendLogRotating(file, line, 'utf8')` ——
  第三参是 maxBytes，`size >= 'utf8'` 恒 false。改为 `256 * 1024`。

- **配置全是废纸**：扩展包只读了 4 个键的「结构配置」，
  而生活流限制在 botbox 的 25 键「运行时配置」里。新增 `lib/io/runtime-config.mjs` 桥接。

- **跨天死锁**：`todayCount()` 超限后永不滚动 ⇒ 次日起永久停写。计数前先滚一次。

- **hint 注入链路整条失效**：只认 32 位 hex，真实 session id 是 UUID。9 天 49 次 BOOT、0 次 INJECT。

### 性能

- **任务中心状态挪到 f2fs**：`state/` 原本在 `/sdcard`（FUSE），
  实测单次执行收尾 **94.1ms**，4.4 万次/天 ≈ **69 分钟/天阻塞**。
  挪到 `~/.dsh/state/task-center` 后 **59.9ms → 0.2ms（提速 251x）**。
  `Bot/任务中心/` 从 135M 降到 86K。

- **session-map 加短路**：99.9% 调用 sid→gid 未变却每次都读整份 4.7KB 再原子写。
  加短路后 **73.7ms → 0.01ms（提速 1265x）**。

- **unknown-run 流水节流**：告警已节流但 journal 每 tick 照写（1642 行/7.7h）。改为只记首次。

- **Intl.DateTimeFormat 缓存**：`zonedParts()` 每 tick 重建 formatter（87.9µs）。
  加缓存后 35 任务总耗时 **3.08ms → 0.47ms**。

### 新增

- **全自主维护**：`lib/io/autonomy-engine.mjs` + `autonomy-verify.mjs` + `autonomy-create.mjs`
  - 自己体检、自己修、自己改代码、自己验证、**改坏了自己回滚**
  - 范围：整个工作区 + `~/.dsh`（含插件、人格、仓库）
  - 风险分级：high（自治系统自身）→ full 验证；medium（代码）→ normal；low → quick
  - 自举保护：高风险改动额外存一份独立快照（防「回滚逻辑自己被改坏」）
  - 连续失败 3 次自动降级只读

- **事件注册表自愈**：`lib/io/botplay-events.mjs` 的 `ensureBotplayEvents()`
  文件丢失/缺事件/缺按钮自动补回，已接入 `autonomy-maintain`。

- **群活跃判定**：`lib/io/group-activity.mjs`
  `hasReplyWindow()` 判 4 分钟内有没有人说话、`isGroupActive()` 判 30 分钟活跃度。

- **跨链共享配额**：`lib/io/send-ledger.mjs`，四条主动链总上限 8 条/群/天。

- **只重启引擎的脚本**：`Bot/维护/05-工具/restart-engine.sh`
  只 TERM node 进程，不重启安卓壳（壳重启会闪白屏、丢对话位置）。

- **测试**：`test/smoke.mjs` —— 52 个断言，模块可加载 + 纯函数 + 错误码契约。

### 改进

- **结缘改成「可重复 + 积分每天前 3 次」**
  - 旧：一天只能结一次，第二次直接抛 `ALREADY_DONE`
  - 新：想结几次结几次，但每天只有前 3 次发分
  - 卡片底部显示「今天还能拿 N 次结缘积分」
  - 理由：结缘是社交玩笑，锁次数扫兴；积分是经济系统，必须防刷

- **没窗口就不硬发卡片**：主动逛前先查被动回复窗口，没有就改用推荐语带标题链接

- **凌晨不乱逛**：`shouldRoam` 新增群活跃门，默认回看 30 分钟

- **状态命令显示完整数据**：八维数值 + 进度条 + 偏离中性告警（原来只有一句人话）

- **情绪恢复机制**：日级恢复（跨天把体力拉回基准）+ 时间驱动回归（按小时数，不依赖对话信号）

### 开源

- 去掉 `hooks/self-think-task.mjs:148` 写死的绝对路径（换机必挂，连环境变量兜底都没有）
- 13 个文件的 `/data/user/0/...` 兜底改为 `homedir()` 推导
- 补 `PRIVACY.md` / `SECURITY.md` / `THIRD-PARTY.md`，CHANGELOG 从 1.0.61 对齐到 2.9.0
- `package.json files[]` 指向的不存在文件已补齐

### 验证

语法 273/273 · 预检 0 错 0 警 · 发版检查 22/22 · 测试 52/52

---
## [2.8.1] - 2026-12-02

### 修复（严重）

- **玩法按钮全部失效**：`botplay-events.json` 丢失 ⇒ 事件注册表为空 ⇒
  `findEvent('playground')` 找不到 ⇒ 所有 button 点击返回「事件不存在」。
  影响玩法 10 个按钮、结缘、骰子、抽签、签到等全部功能。
  已从备份恢复 11 个事件，并跳过已下线的 shop/song、把「随心配」改名「结缘」。

- **B站分享不再显示卡片**：日志连续 6 次「官方 card 返回 false」。
  根因是 QQ 群聊发图文卡片必须有「被动回复窗口」（群友 5 分钟内说过话），
  而主动逛多在凌晨 03:57/04:06 跑，那时群里没人 ⇒ 卡片必然失败 ⇒ 降级成丑文本。

### 改进

- **结缘改成「可重复 + 积分每天前 3 次」**（主人要求）
  - 旧：一天只能结一次，第二次直接抛 `ALREADY_DONE`
  - 新：想结几次结几次，但**每天只有前 3 次发分**
  - 卡片底部显示「今天还能拿 N 次结缘积分」
  - 理由：结缘是社交玩笑，锁次数扫兴；积分是经济系统，必须防刷

- **没窗口就不硬发卡片**：新增 `lib/io/group-activity.mjs`
  - `hasReplyWindow()` 判 4 分钟内有没有人说话
  - 没窗口 → 不发卡片，改用推荐语带标题和链接
  - 不再硬发（硬发只会得到降级文本，更难看还浪费配额）

- **凌晨不乱逛**：`shouldRoam` 新增群活跃门
  - 默认 `requireActiveGroup: true`，回看 30 分钟
  - 群静悄悄就不逛（省 token，也避免对着空气说话）

### 验证

语法 272/272 · 预检 0 错 0 警 · 发版检查 22/22 · mock 133/135（2 个依赖清库前的群数据）

---
## [2.8.0] - 2026-12-01

### 修复（严重）

- **配置从不生效**：项目有两套人格配置，扩展包只读了「结构配置」（4 个键），
  而生活流全部限制在 botbox 的「运行时配置」里（25 个键）。
  新增 `lib/io/runtime-config.mjs` 桥接：现在 `lifeStreamDailyMax:3` / `minGapMin:90` / `hoursFrom/To` 真正生效。
  实测后果修正：以前配置写「每天 3 条」，实际发了 16 条。
- **跨天死锁**：`todayCount()` 是写入前的上限检查，而跨天滚动只在 `appendLifeLog()` 内部调用
  ⇒ 一旦超限就永不滚动 ⇒ 次日起永久停写且无日志。修：计数前先滚（幂等）。
- **全库日志永不轮转**（9 个文件）：`appendLogRotating(file, line, 'utf8')` 把编码传成了 maxBytes，
  `size >= 'utf8'` 恒 false，实测 558KB 未轮转。
- **hint 注入链路整条失效**：`groupOf()` 只认 32 位 hex，真实 session id 是 UUID ⇒ gid 恒空 ⇒ 提前 return。
  证据：`inject.log` 9 天 49 次 BOOT、**0 次 INJECT**。新增 `lookupGroupBySession()` 查映射表。

### 新增

- `lib/io/send-ledger.mjs` —— **跨链共享发送配额**。四条主动链（心跳/own-time/生活流/roam）
  以前各记各的账，合计单群 10 条/天（真人只有 6 条）。现在总上限 8 条/群/天，各链取小。

### 修复

- `check_time` 分支是死代码（判 `minute===0`，实际 tick 落在 :10~:26）→ 放宽到 `minute < 15`
- 图片无条件重复下载 → 内容 sha1 已是文件名，加「已存在就复用」
- 取不到图时 `annihilate` 消灭整条消息 → 改为保留消息 + 明确告知「图没取到」
- `MAX_IMAGES` 与规则不符（代码 6 / 规则 3）→ 统一为 6

### 验证

全量回归 **135/135** · 插件测试 **21/21** · 时段边界含跨零点 7 个用例全过

---
## [2.7.0] - 2026-12-01

### 新增

- **自主性执行端** `hooks/autonomy-inbox.mjs`：消费 realme 插件写的建议，用 `caps.wakeTo` 唤醒她。**可选组件** —— 没装 realme 时零动作。
- `docs/自主性组件.md`：面向安装者的完整说明（含那个极易踩的 sessionIdleTimeout 坑）。

### 修复（安全）

- **敏感路径保护失效**（`lib/risk-review.mjs`）：
  - `SENSITIVE_WRITE_ROOTS` 用 `/sdcard/...` 而实际 `WORKSPACE_ROOT` 是 `/storage/emulated/0/...`，同一位置但字符串不等 ⇒ `startsWith` 恒 false，保护**永不命中**
  - `isSensitivePath()` **从未被调用**（死代码），而 `zone==='workspace'` 直接返回 SAFE ⇒ 改 `tasks.json` 被判成 SAFE
  - 修：新增 `canonPath()` 归一两个前缀；敏感路径检查移到区域判定之前

### 变更

- `lib/pure/cycle.mjs` 删除（132 行，生产与测试均无引用）
- 删除 6 个被测对象已不存在的失效测试（行程 4 个 + interject 2 个）
- 修复 14 个失效测试断言（卡片美化导致格式变化、卡片计数 9→11、energy 负反馈已删）

---
## [2.5.2] - 2026-11-30

### 主动性修复（主人要求「完善主动这一块」）

查日志找出四处真实断点，全部有实测证据：

**1. 无聊线被造物线彻底压死**

`self-bored-task` 有 `if (createdToday(today)) return already-created-today`，
而 `createdToday` 读的是 self-create 的 `lastDay`。造物每天一次且**每次 tick 都先写 lastDay**
（哪怕只是 skip/frozen）⇒ 造物跑完，无聊整天失效。

实测：`self-bored.log` 28 行**全是 boot，woken 恒为 0** —— 上线至今一次没工作过。

无聊有自己的 dailyCap(2) + minGap(4h) + idleNeed(2h) 三重限制，跨线耦合属过度约束。
已删除该耦合，并清理 `createdToday` / `createStateFile` 死代码。

**2. 选群按文件系统顺序（冷群优先）**

`readdirSync` 原始顺序导致首选 `group_268F79A5…`（11-24 后无消息）。改按最新消息日期降序。

**3. 唤醒失败无重试**

`woken` 日志有 `ret:"false", ok:false, workCount:3` —— 发现 3 件事却叫不醒。
加三层韧性：同群重试一次 → 换群再试 → 记 `wake-fail` 并带体检结果。

**4. 刹车一次，全天停摆**

`canActNow` 不通过时也写 `lastDay: today` ⇒ 当天再不会重试造物，哪怕刹车两分钟就解除。
已改为刹车分支**不写 lastDay**（刹车是瞬时状态）。

**5. wakeTo 缺失诊断增强**

`no-wakeTo` 实测命中 74 次，日志只有一个字符串。现在把 env/caps 键名与类型一起落盘。

### 同时修复（本轮全量审查产出）

- **气泡拆分生产从未生效**：上游 1.13.29 改 `isLastChunk` 默认值，而 transport 不传该字段 ⇒ 扩展每条都退出。改判 `phase === 'turnEnd'`
- **人格切换生产不可用**：`overlayHookFile()` 用 `EXT_ROOT/hooks`，而 botplay 只从镜像加载 ⇒ `overlayReady()` 恒 false。加候选路径回落
- **生活流跨天从不滚动 + GC 空转**：`rolloverIfNeeded` 零调用方；GC 正则匹配不到 `today.jsonl` 且不扫 `archive/`
- **rollover 按首条记录命名**：积压时会把多天全塞进一个归档文件。改按记录日期分组
- **weekly-report CLI 顶层副作用**：任何 import 都会生成周报。包进 `main()` + main-guard
- **risk-review 硬编码 `/sdcard/DSH`** + **Android 挂载别名导致工作区内写入被判高危**
- `/随心配` `/取消配对` 指向已归档模块 → 下线；`botplay-events` 4 条孤儿登记 → 清理

### 测试

- `check-syntax` 257/257
- `mock-life-stream` 108/108（**新增积压拆分用例**）
- `mock-split-bubbles` 通过（用例改为验证新语义）
- `mock-r9-risk` 39/39
- 实跑：bored 首次真正触发（`woken:1`）、createOnce 正常唤醒（`ret:true`）

## [2.5.1] - 2026-11-30

### 适配上游 @zaofan/dsh-qqbot 1.13.39

- 版本钉死：min/max/testedWithPlugin 与 peerDependencies 全部 → 1.13.39
- 上游 1.13.30-1.13.39 主要变化：turnEnd 的 ctx.rewrite() 从「静默失效」变为「真正生效」；QQ 专属提示不再注入非 QQ 会话（省约 2000 字/轮）；图片下载上限从 3 张放开
- 排查结论：本包 8 个出站扩展使用 ctx.rewrite()，其中 55-sulk-prefix / 56-roam-clean 带幂等保护（开头已「哼」跳过 / 清洗后不脏跳过），60-split-bubbles 在 turnEnd 明确放行 ⇒ 无重复发送风险
- 验证：preflight 6 项上游修复全在；全量回归通过


## [2.5.0] - 2026-11-29

### 性能修复 + 稳定性（R10）

- 详见仓库提交记录


## [1.3.0] - 2026-11-26

### Added — R8 记忆统一与长期健康

#### 统一记忆读取层（只读，零风险）
- `lib/memory/read.mjs` — 把 6 套存储聚合成一个只读接口：readPerson / readGroup / readChronicle / readRelations / readEvolution / readLifeStream / readSlang / overview
- 铁律：只读，零写操作，最坏情况是读不到绝不破坏数据

#### 发散联想 + 查询工具
- `lib/memory/associate.mjs` — 三跳联想（关键词→命中→关联）
- `tools/memory_query.mjs` — 7 种 scope 查询（group/person/relations/growth/life/slang/overview）
- `hooks/memory-assoc-hint.mjs` — pre-step 自动联想注入

#### 梗自动发现
- `lib/slang/harvest.mjs` — 从群聊提取候选梗（阈值：2-6字、≥3次、≥2人）
- `hooks/slang-harvest-task.mjs` — 每天跑一次，只写候选.md 绝不碰黑话.md

#### 日志轮转 + GC
- 17 个日志文件接入 `appendLogRotating`（防无限增长）
- `lib/memory/gc.mjs` + `hooks/memory-gc-task.mjs` — 每周 GC（归档冷数据、只移不删）

#### 人物卡去重（dry-run 安全）
- `scripts/analyze-person-duplicates.mjs` — 只读分析（实测 58 张卡 → 46 张，9 人重复）
- `scripts/migrate-person-dedupe.mjs` — 默认 dry-run，`--apply` 才执行，隐私红线宁可不合并
- `scripts/memory-rollback.mjs` — 一键回滚

## [1.0.73] - 2026-11-25

> 汇总 R6.5~R6.8 的修复：**代码写完 ≠ 真能跑**，本版全是「之前就有但没跑起来」的功能。

### 修复
- **日记永远写占位**（R6.5 上线后从没成功写过一篇）：`svcOf` 漏了把 ctx 自身
  当候选句柄 —— hook 拿到的 `env.ctx` 通常**本身就是 cordis Context**（自带 `.get()`），
  旧实现只查 caps.kernel/kernel/ctx.ctx ⇒ 恒取不到 llm ⇒ 永远走占位分支。
  参照 `hooks/memewiki-adapter.mjs:255` 的正确写法补上。
  诊断日志实证：`diary-diag.log` 全是「no-llm ctx 存在但拿不到 llm 服务」。
- **人格观察报告人格名硬编码**：`persona: '当前人格'` → `personaNameOfGroup(gid)`。
- **人格观察报告情绪数据读取不全**：`readMoodRange` 只 pick 首尾两文件、
  samples 用目录总数 ⇒ 区间内 1-2 天时首尾同文件 ⇒ 所有维度恒「平稳」。
  改为按日期字符串筛区间、samples 是区间内真实天数。

### 更早同日（1.0.70~1.0.72 已发）
- 关闭气泡拆分（主动说话两段只发最后一段）
- 关系可见（缺口3）+ 人格观察报告（缺口6）
- 路径来源统一 + svcOf 两套收敛 + diary 硬编码清除

## [1.0.72] - 2026-11-25

### 架构收敛（审计驱动）
- **路径来源统一**：`pack-paths.mjs` 优先读插件写入的 `globalThis[Symbol.for('bnnbotbox.paths.v1')]`，
  读不到才回退自身推导。终结扩展包与插件两套路径推导并存、可能算出不同根的数据分裂。
  优先级：环境变量 > 插件桥 > 自身推导；新增 `DATA_ROOT_SOURCE` 导出便于诊断。
- **svcOf 收敛**：新增 `lib/pure/svc.mjs` 作为唯一实现（覆盖 caps.kernel/kernel/caps/ctx
  多层兜底，逐属性 try 防 cordis getter 抛错）；`llm-host.mjs` 改为 re-export 保持兼容，
  会话列表改为复用（保留其 KERNEL 缓存语义）。原 2 套等价实现收敛为 1 套。
- **删除空残留目录** `lib/persona/r4/`（无代码引用）。

### 修复
- `lib/diary/store.mjs` 移除硬编码 `/storage/emulated/0/DSH/01-运行时/Bot/人格`，改走 dirs.mjs。

## [1.0.71] - 2026-11-25

### 新增
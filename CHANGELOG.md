# Changelog

> ⚠️ **补丁快照说明（2026-11-21 补）**：文中提到的 `维护/补丁快照/` 目录**已于 2026-11-21 按主人要求删除**，
> `repair-qqbot-patches.mjs --fix` 不再能自动恢复 dist 补丁。本文正文保持原貌。


> ⚠️ **归档说明（2026-11-21 补）**：文中提到的 `维护/99-归档/`、`维护/归档/` 等归档路径**已于 2026-11-21 整体删除**，
> 相关文件不可再找回。本文正文保持写作当时的原貌（历史记录，改了会失真）。


本扩展的所有重要变更记录在此。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.0.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

---

## [Unreleased]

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
- **关系可见（缺口 3）**：新增 `lib/pair-relation/`（`infer.mjs` 纯推断 + `store.mjs` 原子存储）
  + `inbound/pair-relation-track.mjs` 入站钩子。从「谁 @ 了谁」「相邻发言」累计群内
  「人与人」的 close 关系（≥10 次互动），与现有「她→人」单向好感度分开存。
  铁律：只从互动推断，不从情绪（不做 friction）。数据落 `{EXT_DATA}/pair-relations/<gid>.json`。
- **人格观察报告（缺口 6）**：新增 `lib/persona-observation/build.mjs`（纯函数：情绪走势/主动程度/
  关系变化 → Markdown）+ `hooks/persona-observation-task.mjs`（每 2 周一份只读报告）。
  报告只读、不自动改角色卡；脱敏铁律（不出现 openid/真名）；零 LLM 调用（纯统计汇总）。

### 决策
- 召回措辞挂点**本版降级**：先让关系数据落盘并在观察报告里可见，等 close 关系稳定产出
  再考虑措辞注入（侵入 system prompt 风险大、收益延后）。

## [1.0.70] - 2026-11-25

### 修复
- **主动心跳吞话**：拆分气泡后在心跳回合只发出最后一段，第一段凭空消失。
  现象：模型输出两段 → 群里只有第二段；`msg-history` 无第一段记录，
  但 dedupe 台账（`recent-replies.json`）记的是**拆分前完整原文**。
  - 已排除：拆段逻辑本身正确（真实文本可正确拆 2 条）；出站链
    `45/47/50/55/56/99` 六个 hook 对第一段均放行；`ctx.rewrite(first)` 返回 true。
  - 未定位：第一段未到达 QQ 的环节。
  - 处置：**关闭气泡拆分**（`DEFAULT_CONFIG.enabled = false`），整段作为单条发出。
    恢复方法：`split-bubbles-config.json` 写 `"enabled": true`。

### 变更（开源上架准备）
- 真实群号 `688E3805` → `AAAA0001`、openid 片段 `8648A8EF` → `XXXXXXXX`（注释脱敏）
- 删除调试残留 `.c.json`（65KB GitHub API 快照）
- `package.json` 版本滞后修正（1.0.57 → 1.0.69）+ 补 `author` 字段
- `qqbot-pack.json` 展示名「爱莉希雅自定义扩展」→「群聊玩法扩展」
- 新增 `SECURITY.md` / `PRIVACY.md`；`PORTING.md` 补「比安安」历史兼容说明
- `lib/diary/store.mjs` 移除硬编码绝对路径，复用 `dirs.mjs` 的 `PERSONA_ROOT`
- README 补 4 张效果截图（`docs/screenshots/`）

## [1.0.61] - 2026-11-24

### Changed（架构统一：人格解析只有一条链）

以前「取当前人格」有三套入口，各写各的：

| 入口 | 归一化 | 分群 |
|---|---|---|
| `persona-path.currentPersonaOf(env)` | ✅ | ✅ |
| `botplay/shop.mjs` 直接读 `groupState().persona` | ❌ | ✅ |
| `hooks/birthday-auto.mjs` 用 `defaultPersona()` | ✅ | ❌ |

现在 `lib/io/persona-store.mjs` 提供**唯一解析入口**：
- `resolvePersonaName(raw)` —— 位号(1/2) → 精确名 → **别名** → 空串（显式「解析不到」）
- `normalizePersonaName(raw)` —— 在其上保留历史契约（解析不到回落默认）
- `aliasIndex()` / `readAliases()` —— 读 `人格/persona-aliases.json`

### Fixed

1. **别名指向非默认人格时静默变成默认**（P1）
   `normalizePersonaName` 只认精确名，别名一律走最后一行 `return def`；
   而 `persona-switch` 的 refresh 分支还会把结果**写回状态** ⇒ 该群的选择被永久覆盖。
   实测：`normalize("阿乙")` → `"甲人格"`（默认），应为 `"乙人格"`。
   → 别名已并入解析链；refresh 改用 `resolvePersonaName`，解析不到时**保留原值不写回**。

2. **生日祝福用全局默认人格，不分群**（P1）
   `selfName` 在遍历所有群的循环外只取一次 `defaultPersona()`。
   群切到 X 后，自身生日判定与文案仍按默认人格 ⇒ 判不出「她自己生日」。
   → 改为 `personaNameOfGroup(gid)` 按群取。

3. **overlay 把默认人格名写回状态**（P2，已在生产发生）
   `persona-group-overlay.mjs` 无条件 `gs.persona = selected || def.name`，
   使「persona 为空 = 未显式设置、跟随默认」的语义失效。
   实测生产 8 个群全被钉成 `爱莉希雅`，其中 3 个群从没切换过。
   → 只由用户显式切换写入 `gs.persona`；overlay 只记录 `injectedPersona/injectedSessionId`。
   改默认人格后，未显式切换的群会**自动跟随**（实测验证）。

4. **事实库回落跨人格**（P2）
   `resolveDataDir` 找不到 `事实库/<人格>/` 就无条件回落 `事实库/`，
   正好复现了本模块文件头注释里说要修的那个 bug。
   → 回落前检查全局目录是否真有内容（只剩人格子目录则不算），并打一次 warn。

5. **小店读人格不归一化**（P3）
   `botplay/shop.mjs` 是全仓唯一直接用原文人格名的路径。
   → 过 `normalizePersonaName`。

### 说明

- 人格切换**有意保持开放**（任何群友都能切）——这是最初的设计，不是权限漏洞，未加 isOwner 校验。
- 数据迁移：清掉 3 个「从没切换过却被自动钉死」的群的 persona 字段，使其恢复「跟随默认」。

## [1.0.60] - 2026-11-24

### Fixed

- **人格切换在全新环境下失效**：`lib/io/persona-store.mjs` 的 `readConfig()` 把兜底默认人格写死成 `‘爱莉希雅’`
  （2026-11-02 的历史默认值）。后果有两层：
  ① 全新环境没有 `persona-config.json` 时，它返回一个**并不存在**的人格名，
     使 `botplay/persona-switch.mjs` 的「角色卡目录里没有可用人格」保护**永远不触发**，
     点刷新会走到 `composePrompt` 再用失败原因误导用户；
  ② 把使用者的角色名硬编码进了开源代码。

  现在改为 `配置 → 空串`，由 `defaultPersona()` / `scanPersonaFolder()` 的调用方显式降级。
  实测：空环境 `readConfig().defaultPersona === ‘’`、`defaultPersona() === null`、
  点刷新正确返回「刷新失败：角色卡目录里没有可用人格」。

## [1.0.59] - 2026-11-23

### Added

- **插件版本兼容上限检查**。上游只声明 `minPluginVersion`（下限）且加载器不校验，本包补上 `testedWithPlugin` / `maxPluginVersion` 两条自定声明
- `lib/pure/version.mjs`：`parseVersion` / `compareVersion` / `versionAtLeast` / `checkPluginCompat`（五档：ok / untested / too-new / too-old / unknown）
- `hooks/zz-version-guard.mjs` 接入检查，超范围**只告警不阻断**（阻断会让用户升级上游后起不来），`compat` 写入 `version-guard.json`
- `scripts/doctor.mjs` 输出插件版本 + 兼容结论 + 声明范围 + 文件位置

### 为什么（实测 diff 1.13.20 → 1.13.23）

| 上游改动 | 对本包的影响 |
|---|---|
| 改了本包打过补丁的 4 个 dist 文件 | 补丁冲突，功能静默失效 |
| `outboundLastCtxFallback` 默认改为 false（拒发） | `outbound/60-split-bubbles` 里不传 target 的 `ctx.send()` 全部失败 ⇒ 多段回复只有第一段能发出去 |

好消息：契约文件（ext-inbound / ext-hooks / ext-capabilities / extension-store / ext-tool-interaction / middleware-setup）全部未变。

### Changed

- 1.0.58 → 1.0.59

## [1.0.58] - 2026-11-23

### Added

- **首次开源上架**：仓库 <https://github.com/Bnnforce/dsh-qqbot-bnn-custom>（MIT）
- `docs/` 三篇文档：`架构说明.md`（消息链路 + 六个扩展点位置）、`扩展点速查.md`（各自导出形态与真实坑）、`排障手册.md`（症状→查哪里 + 日志位置表）
- `THIRD-PARTY-NOTICES.md`：内置组件许可汇总（MIT / Apache-2.0 / **zlib**——`puff` 是 Mark Adler 的 zlib 许可，不是 MIT）
- `scripts/doctor.mjs`：环境自检（路径解析 / 目录缺什么 / 缺了会怎样），支持 `--fix` 与 `--json`
- `scripts/sync-botplay.mjs`：botplay 运行时副本同步 CLI（薄封装 `lib/pure/botplay-sync.mjs`）
- `scripts/check-syntax.mjs`：全部 `.mjs` 语法自检（克隆即可跑）
- `package.json` 补 repository / homepage / bugs，scripts 增加 doctor / doctor:fix / sync:botplay

### Fixed

- **`.gitignore` 误排除了点歌解码器的必需文件**：`node_modules/` 与 `dist/` 规则把
  `lib/song/vendor/mp3dec/mpg123-decoder/dist/`（WASM 解码器主文件）和
  `lib/song/vendor/mp3dec/node_modules/`（28 个运行时依赖）一起忽略了 ⇒
  别人克隆下来 MP3 解码直接不可用。已加例外段 `!lib/song/vendor/**`。
- 补 `mpg123-decoder` / `@wasm-audio-decoders/common` 的 LICENSE 原文（上游包未带）

### Changed

- 开源脱敏（**只改注释/示例，代码逻辑零改动**，已逐文件 sha256 对比确认）：
  真实群名/群友昵称/openid/群号 → 占位符；作者环境绝对路径 → `{WORKSPACE_ROOT}` / `{DSH_HOME}`
- README 开头声明「这是扩展包，不是插件本体，需先装 `@zaofan/dsh-qqbot`」
- README 重写 botplay 章节：删掉已废弃的「dist 补丁」说法，改为启动时自动复制同步
- README 文件计数更正（21 命令 / 22 hooks / 15 inbound / 10 outbound / 17 tools / 116 lib）

### 说明

- 本轮**没有行为变更**：13 卡片、15 inbound、7 suites 448 条断言全部照旧通过
- 冷知识：上游 `ext-packs.js` 的 `EXT_KINDS` 数组里**写了** `botplay`，但没有任何代码拿它去扫 botplay —— 看数组里有名字 ≠ 真被支持


## [1.0.57] - 2026-11-23

### 修复（6 项 P0/P1，全部有实测证据）

- **botplay 13 张卡片全部加载失败**（P0）
  - 现象：`ERR_MODULE_NOT_FOUND`，点卡报「模块加载失败」
  - 根因：2026-11-23 把 `extension-store.js` 的扩展包回退补丁删掉改「复制同步」，
    但同步只搬顶层 `*.mjs`，不搬 `lib/` 依赖树
  - 修法：`lib/pure/botplay-sync.mjs` 增加两棵子树的递归复制
    （包内 `lib/` → `.qqbot-extensions/lib/`；`botplay/lib/` → `.qqbot-extensions/botplay/lib/`）
  - 连带修：vendored 依赖（`lib/song/vendor/mp3dec/node_modules/`）必须整包搬，
    否则 Node 解析 bare specifier 报 `Cannot find package`；`.wasm` / `package.json` 也在白名单内

- **主动逛（R5.7）今日 8/8 群全部 daily-cap**（P0）
  - 根因：13:48 一次会话内为测试写的 `jj.dailyProactive = 99`（不是脚本，工作区搜不到）
  - 修法：按日志实测真实次数修正（7 群今天各真逛过 1 次 → 写 1，不是 0）；清 12 个测试群残留

- **`inbound/bilibili-link.mjs` 从未生效**（P1）
  - 根因：只导出 `run(msg, env)`，而插件 `normalizeInbound` 只认
    `onInbound` / `onDecide` / `default(函数)` / `default.onDecide` / `default.middleware`
  - 修法：改成官方早挂点 `onInbound(ctx, next)`；**`ctx.rewrite` 收的是对象**
    `{ text, reason }` 不是字符串（传字符串会被静默拒绝）
  - 性能：`resolveConfig()` 原本每条消息 `readFileSync`，加 5 秒 TTL 缓存（实测 30×）

- **`tools/wake_lottery_card.mjs` 点击恒回「拿不到你的身份」**（P1）
  - 根因：`gidOf` 读 `ctx.peerId`，而真实回调 ctx 顶层**没有** `peerId`（群号在 `peer.groupId`）
  - 修法：取值链补 `peer.peerId`；用 `firstStr()` 而非 `??`（`??` 遇空串不跳过）
  - **防回归**：补 `scope === 'c2c'` 早退 —— 单聊时 `peer.peerId` 是对方 openid，
    不加会让它拿去拼 `/v2/groups/<openid>/messages`，比改前更糟

- **`outbound/56-roam-clean.mjs` 误伤正常消息**（P1）
  - 现象：`**注意**：明天两点` → `明天两点`；`https://...` → `//...`；换行被压平；
    `10-ensure-at-back` 刚补的 `<@openid>` 被剥掉
  - 根因：`sanitizeOutput` 本来只服务 R5.7，被挂到全局出站链后规则过激
  - 修法：`sanitizeOutput` 加三个开关（**默认 = 旧行为**，保住 444 条既有断言）；
    出站场景传 `{ stripNamePrefix:false, stripMentions:false, keepLines:true }`；
    并 pre-mask 保护合法 `<@openid>` / `[rf:]` / `[MEDIA:]`，只剥不合法的 `<@...>`

- **删掉注定被拒的兜底发信**（P1）
  - `hooks/roam-scheduler.mjs` 里 `wakeTo` 失败后用 `caps.api` 直发
    「（她本来想刷会儿 B站，但会话掉线了）」
  - 两个问题：① 无 msg_id 走主动消息，实测被平台拒（`主动消息失败, 无权限`）
    ② 系统报错文案顶着她的身份发群
  - 改为失败静默 + 记诊断日志

### 修复（执行过程中自己改出来又自己修掉的）

- **主动逛空烧当日额度**（P0）
  - 原顺序「先 `proactiveRoam`（内部已 bumpProactive）→ 再 `trySpeak`」
    ⇒ 被预算拦下时计数已被吃掉。实测 19:11:49 一次 tick 空烧 7 个群、0 条消息
  - 修法：`trySpeak` 提到 `proactiveRoam` 之前
  - 已回滚 7 个群的计数，并加 4 条断言固化（T7.2 预算顺序契约）

- **入站热路径无谓写盘**（P1）
  - `inbound/aab-file-to-attachment.mjs` 每条消息都 `Object.keys(ctx)` 反射 + 同步写盘
  - 修法：只在真带文件线索时才 trace；`QQBOT_FILE_TRACE=1` 可应急全开
  - 实测：30 条普通消息日志增长 **0 字节**

### 加固（给维护者）

- **`scripts/qqbot-preflight.mjs`**：botplay 判据从「字节相等」改成「**能真实 import**」；
  新增 inbound 导出形态检查（按插件 `normalizeInbound` 同一套候选集）
- **`维护/05-工具/check-card-commands.mjs`**：删掉「扩展包回退」（基于错误前提：
  以为 `EXT_KINDS` 含 botplay 就会被扫描，实际没有任何代码扫它）；
  `existsSync` 之后补真实 `import()`，并计入 `allOk`
- **`维护/05-工具/check-ext-imports.mjs`**：默认根改为「真源 + 运行时目录」都扫
- **`维护/04-测试/mock-central-load-order.mjs`**：硬编码 9 个 hook 改为按目录全量加载
- **`维护/04-测试/mock-roam-integration.mjs`**：新增 T7.2 预算顺序契约（4 条断言）

### 测试

- roam 7 套：**448 断言**（原 444 + 4 顺序契约）
- wakelottery 5 套：273 断言
- memoir 5 套：167 断言
- 全量回归：**8/8 通过**（历史首次，改前 7/8）
- 预检：**0 错 1 警**（唯一警告是 settings `.bak` 轮转，与本次无关）

### 已知遗留

- `〔B站:BVxxx〕` 标记能写进消息了，但**消费端未接线** ——
  全工作区只有这一处生成点，没有任何地方解析它去触发 `handleLink`。
  R5.7「群友发链接 → 被动响应」还差最后一段。
- `inbound/aac-image-to-path.mjs` 入站 `fetch`+落盘仍是热路径 IO，但它被 @ 才触发且是识图唯一入口，留观察。


## [1.0.56] - 2026-11-22

### 新增
- **R5.6 唤醒抽奖**：她「刚睡醒」时抽一次奖（A 自抽 / B 邀请群友），全量一次交付
  - `lib/wake-lottery/`（config / core / store / atlas / index / narrate + 9 个出口，约 2600 行）
  - `hooks/wake-lottery.mjs`（挂中央调度器，每 10 分钟检查）
  - `commands/抽.mjs`（`/抽` + `/抽奖图鉴`）
  - `botplay/wake-lottery.mjs`（邀请卡片）
  - 九种奖项：一句话 / 图片 / 积分 / 表情包 / 语音 / 歌 / 专属称呼 / 加倍券 / 隐藏款
  - 三层保底：永不空奖 / 连 5 次普通必出稀有 / 出口失败换奖
  - 八维情绪驱动权重（精力低→少语音，亲近度高→多语音）
  - 图鉴系统（按用户哈希，不跨群）

### 架构决策
- **先问可用池再抽**（`availableOutlets()` + `restrictToAvailable()`）：
  不是「抽到再降级」，而是「只在能兑现的奖项里抽」—— 用户永远拿到真实可兑现的东西
- **B 模式用 `ctx.emit` 不用 `appendWake`**：遵循全项目既有约定（避免多发一条消息）
- **A 模式 wake prompt 按官方三要点写**：自报家门 / 说清要做什么 / 禁止项
- **限频**：每群每天 7 次 / 同群 2 小时间隔 / 每人每天 3 次 / 全局每小时 5 群 / 装死窗 02-06

### 修复（开发过程中发现的两个真实缺陷）
- `voice.available()` 原先只判模块能否导入 → 误报可用，导致「抽到语音再换奖」，
  退化了架构承诺。改为**同时要求语音配置存在**
- `atlas.recordDraw()` 原先允许空 gid → 会写进 `unknown` 群，造成跨群污染。
  改为**空 gid 直接拒绝**

### 测试
- 277 条断言：core 75 / store 60 / prizes 54 / atlas 39 / integration 49
- 覆盖：10 条前置判定边界、权重归一化、八维调整、保底、换奖链、
  损坏自愈、时钟回拨、跨天重置、隐私哈希、测试隔离

### 配置
- `{EXT_DATA}/wake-lottery/config.json`，19 个字段全外置
- **默认 `enabled: false`**，灰度开启
- 环境变量 `BNN_WAKELOTTERY_*` 可覆盖（测试隔离）


## [1.0.55] - 2026-11-21

### 新增
- **R5.5 群回忆录**：`/回忆录 [天数]` 让机器人讲这个群最近发生了什么
  - `lib/memoir/`（clean / stats / narrate / index / config，约 1070 行）
  - `commands/回忆录.mjs`（204 行）
  - 两层流水线：读历史 → 清洗 → 统计 → 生成素材简报 → `wake` 交给 AI 用自己语气讲
  - 默认 7 天，上限 90；`minMessages=30` 以下提示「记录太少」
  - 配置：`{EXT_DATA}/memoir-config.json`，可用 `BNN_MEMOIR_*` 环境变量覆盖
  - 红线：只读历史 / 不写记忆 / 不含 openid / 不复述原话 / 失败不抛

### 变更
- **放弃「命令里自己调 LLM」的旧方案**：实测 `kernel.get('llm')` 在命令 handler 里
  探测路由不稳定（`NO_ROUTE` / `NARRATE_HARD_TIMEOUT 23000ms`），改为官方 `wake` 机制
  —— 扩展只算事实简报，人格/上下文/注入全部交给宿主
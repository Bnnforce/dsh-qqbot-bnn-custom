# 自主方向卡

> 这批卡**不是任务单**。是「可以往哪走」的候选池，她（爱莉希雅）自己挑。
> 选不选、做不做、做多少，都由她定。

---

## 这是什么

每天/每 12 小时，系统会唤醒她一次，让她自己决定改点什么。
以前她面对的是空白页 —— 只收到一句「该创造点什么了」，然后要么发呆，要么随手挑个无关小事。

现在给她一批**方向卡**：每张卡说清楚「什么时候该选这个方向」「具体做什么」「不做什么」「怎么算做完」。
系统按优先级和冷却算出一个**建议**，其余的列标题给她挑。

```
系统算出的建议（不是命令）
        ↓
   她自己看卡、自己判断
        ↓
   做 / 换一张 / 今天不做
```

---

## 卡在哪

| 位置 | 谁能改 | 说明 |
|---|---|---|
| `{工作区}/自主/方向/*.md` | **她 + 主人** | 生效的那份。改这里 |
| `{扩展包}/templates/自主方向/*.md` | 只有发版时 | 出厂卡，升级会覆盖，**别手改** |
| 内置常量 `DIRECTION_SEEDS` | 改代码 | 兜底：连模板都读不到时用，保证永不为空 |

同名 `id` 时**用户区优先**，出厂卡不会覆盖她改过的卡。

铺出厂卡（幂等，不覆盖已有的）：

```bash
cd /sdcard/DSH/01-运行时/Bot/dshqqbot/extension-packs/bnn-custom
node scripts/init-directions.mjs              # 铺
node scripts/init-directions.mjs --dry-run    # 只看
node scripts/init-directions.mjs --force      # 覆盖（会冲掉她的修改，慎用）
```

---

## 字段速查

frontmatter 固定这些字段，**全部必填**（写错这张卡会被跳过并记一条 warn，不会让系统崩）：

| 字段 | 类型 | 取值 | 说明 |
|---|---|---|---|
| `id` | string | 小写字母/数字/连字符，2-41 位 | 唯一标识 |
| `title` | string | ≤20 字 | 中文短标题 |
| `kind` | enum | `maintain` `create` `reflect` `self` | 维护 / 造新 / 观察自省 / 元方向 |
| `priority` | int | 0-10 | 越大越优先 |
| `cooldownHours` | int | 1-720 | 做完后多久内不再自动挑它 |
| `risk` | enum | `low` `medium` `high` | 这张卡**预期**触碰的最高风险 |
| `verifyLevel` | enum | `quick` `normal` `full` | 做完建议跑哪级验证 |
| `autoPick` | bool | `true` / `false` | `false` = 只能手动选 |
| `tags` | array | 2-5 个短词 | 只用于展示，不参与算法 |

---

## 挑选规则（纯算法，不调模型）

1. 只看 `autoPick: true` 的卡
2. 排除冷却期内的（按 `{工作区}/自主/方向/.ledger.json` 的 `lastAt` + `cooldownHours`）
3. 剩下的按 `priority` 降序；同 priority 按 `lastAt` 升序（**最久没做的先**）
4. 如果全被冷却挡住 → **不硬挑**，返回空；此时允许用 `/方向 选 <id>`（或 `/方向 做 <id>`）**手动强制**执行任意一张卡（含冷却中的、含 `autoPick: false` 的）—— 这是唯一绕过冷却的通道
5. 连续失败 3 次 → 整个方向系统跟着现有的 autonomy 降级机制进只读（只报不挑）
6. 建议类型（create/maintain/reflect）会**优先匹配同 kind 的卡**；匹配不到就放宽 —— 宁可给个不完美方向，也不给空白页

**为什么是算法不是模型**：挑选要可复现、可审计。模型在「没什么想做的」时会乱挑，
算法至少能保证「按规矩轮转」。她可以不同意这个建议 —— 建议只是建议。

---

## 怎么新增一张卡

**方式一：让她自己加**（推荐，她会顺手写内容）

```
/方向 加 meme-harvest 梗库收割
```

会在用户区建一张带五段骨架的卡，然后把内容填实即可。

**方式二：手写**

1. 在 `{工作区}/自主/方向/` 新建 `<id>.md`
2. 按下面模板改字段
3. 写完跑一次校验（见下）

```markdown
---
id: meme-harvest
title: 梗库收割
kind: create
priority: 4
cooldownHours: 72
risk: low
verifyLevel: quick
autoPick: true
tags: [梗, 群聊]
---

# 方向：梗库收割

> 一句话说明这个方向要解决什么。

## 一、什么时候该选这个方向
- （3-5 条可观测的触发信号）

## 二、具体做什么
1. （做什么、动哪里、做完怎么算完成）

## 三、边界：这个方向不做什么
- （明确的禁止项）

## 四、验收标准
- （能用命令或文件检查验证的客观条件）

## 五、做完记什么
- （在 /sdcard/DSH/自主/工作记录/ 里留下什么）
```

---

## 怎么停用一张卡

**不要删文件** —— 删了就找不回来，而且她可能只是暂时不想做。

```
/方向 停 <id>       # 改成 autoPick: false
/方向 恢复 <id>     # 改回 true
```

只有**用户区**的卡能这样改。出厂卡要先 `/方向 加` 一份自己的覆盖它。

---

## 校验

写完一张卡，用这条确认它能被解析（解析不出来的卡**不会报错，只会静默失效** —— 本项目最贵的坑）：

```bash
cd /sdcard/DSH/01-运行时/Bot/dshqqbot/extension-packs/bnn-custom
node test/directions.mjs          # 单元测试（74 条断言）
node scripts/init-directions.mjs --dry-run   # 看铺卡会做什么
```

或者直接在群里发：

```
/方向
```

看到新卡就说明解析成功了。

---

## 现有的十张卡

| id | 方向 | kind | 什么时候想它 |
|---|---|---|---|
| `daily-maintenance` | 日常维护 | maintain | 上游更新、回归、日记、仓库 |
| `code-health` | 代码健康 | maintain | TODO、死代码、吞异常、日志 |
| `test-coverage` | 测试补强 | maintain | 零测试模块、假绿测试 |
| `performance` | 性能优化 | maintain | 热路径、FUSE 写盘、重复 IO |
| `cleanup-archive` | 清理归档 | maintain | 临时文件、旧快照、过期日志 |
| `invention` | 自主创新 | create | 给自己加新功能/新玩法 |
| `open-source-reference` | 借鉴开源 | create | 看别人仓库，构思可移植的点子 |
| `chat-insight` | 群聊洞察 | create | 从群聊/提议/灵感里提炼需求 |
| `self-reflection` | 人格自省 | reflect | 自我文件、反思、技能沉淀 |
| `self-directed` | 自定方向 | self | 自己写新卡、改旧卡、淘汰过时卡 |

---

## 一句话

**方向是候选，不是命令。挑一张，或者今天不做。**

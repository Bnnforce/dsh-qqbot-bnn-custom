# 贡献指南

感谢你愿意参与改进这个扩展。

---

## 开发环境

| 项 | 要求 |
|---|---|
| DSH | >= 0.2.2 |
| dsh-qqbot | >= 1.13.16 |
| Node.js | >= 20 |

---

## 快速开始

```bash
# 1. 克隆到扩展包目录
cd {dataRoot}/extension-packs

# 2. 确认目录结构
ls bnn-custom/
# 应该看到：commands/ hooks/ inbound/ outbound/ tools/ botplay/ lib/

# 3. 重载扩展（不重启 DSH）
# 在 QQ 里发：/tools-reload
```

---

## 提交前检查

**必须全部通过**：

```bash
cd {dataRoot}/extension-packs/bnn-custom

# ① 语法（必须 0 错误）
for f in $(find . -name '*.mjs'); do
  node --check "$f" 2>&1 | head -2
done

# ② 零硬编码路径
grep -rnE "'(/Users/|/home/|/storage/|/data/)" --include='*.mjs' . | grep -v 'process\.env'
# 期望：无输出（注释里举例说明时也建议用占位符）

# ③ 无真实群号/openid
grep -rnE '[0-9A-F]{32}' --include='*.mjs' .
# 期望：无输出

# ④ 全量测试
cd {dataRoot}/../test
P=0;F=0
for t in mock-*.mjs; do
  node "$t" >/dev/null 2>&1 && P=$((P+1)) || { F=$((F+1)); echo "❌ $t"; }
done
echo "通过 $P / 失败 $F"

# ⑤ preflight
node scripts/qqbot-preflight.mjs | tail -3
# 期望：0 个错误
```

---

## 代码规范

### 路径

```js
// ✅ 唯一入口
import { EXT_ROOT, DATA_ROOT, WORKSPACE_ROOT, EXT_DATA } from '../lib/pack-paths.mjs';

// ✅ 包内模块
`${EXT_ROOT}/lib/pure/game-core.mjs`

// ✅ 数据目录（Bot/ 下）
`${WORKSPACE_ROOT}/Bot/人格/积分`

// ❌ 绝对禁止
'/home/you/project/Bot/人格/积分'
```

### 错误处理

```js
// ✅ 所有 IO 必须 try-catch
try {
  const data = JSON.parse(readFileSync(p, 'utf8'));
} catch {
  return DEFAULT;   // 降级，不抛
}
```

### 状态文件

```js
// ✅ 原子写
const tmp = target + '.tmp';
writeFileSync(tmp, JSON.stringify(data));
renameSync(tmp, target);
```

### 日志

```js
// ✅ 用 env.log
env.log('[myext] 信息');

// ❌ 不用 console.log
console.log('debug');
```

### 注释

```js
/**
 * 为什么需要这个函数（不是做了什么）。
 *
 * 历史背景：2026-11-20 发现 xxx bug，根因是 yyy。
 * 官方契约依据：docs/extension-contract.md:123
 */
```

---

## 优先复用官方实现（铁律）

> 在写任何「判断/评分/记忆/关系/情绪」类功能之前，**必须先读官方 `dist/features/`**。
> 这不是建议，是本项目踩过坑之后定下的铁律。

### 为什么

我们曾经手写了一套「群聊接话评分」（`inbound/aac-interject-score.mjs`），
用 `ASK_HINTS` 关键词规则判断「这句话值不值得回」。后来发现：

| | 官方 `value-score` | 我们手写的 |
|---|---|---|
| 算法 | KNN 样例近邻投票 | 硬编码关键词规则 |
| 实测准确率 | **90~100%** | 未测 |
| 官方对同类关键词法的评价 | —— | 「实测仅 65%，分数全挤在 0.5 附近」 |

**我们那套正是官方试过并放弃的方案。** 它不是「优化」，是退步。
（该模块从未启用，已于 2026-11-30 删除。）

### 判断标准

读官方实现后，按这张表决定该怎么做：

| 官方的情况 | 我们该做什么 | 例子 |
|---|---|---|
| 有算法、有数据、**有消费方** | **不要重复**，直接用 | 价值门（宿主 `transport/inbound.js` 驱动） |
| 有算法、有数据、**没有消费方** | **做映射/注入**（补缺口，不重造） | `mood-official.js` 把 `attitude.json` 映射成对话可用的状态 |
| **完全没有** | 自己做 | 场景、生活流、日记、群史、徽章、抽奖 |

### 正确示范：`mood-official.js`

插件里的这个文件是**唯一写对了的范本**，它开篇就写：

> **只做映射，不重算算法。** 这是本文件唯一的设计原则：
> ✅ 读官方 `attitude.json` 的 `a` 值 → 用官方同一个 `R(F)=1+2F` 归一化 → closeness
> ❌ 不看 `a`，自己从 `messageCount` 重新推一个「亲近度」（那是重复造轮子）

它还记录了一个关键发现：

> 官方这些产出**没有任何 prompt 注入消费方**（只记账不用）
> ⇒ 官方是「只记账不用」，**把状态注入对话是真实缺口，我们补它不违反铁律**

### 同名不等于同物

**只按模块名判断重叠是错的。** 审计时逐项读过实现，结论是：

| 看起来像 | 实际是 |
|---|---|
| `people-memo` vs 我们的群成员名单 | 小传（记这个人）vs 名单（有哪些人） |
| `history-store` vs `msg-archive` | 内存会话历史 vs 长期存档（官方 7 天就删） |
| `schedule-store` vs 任务中心 | 用户定时提醒 vs 系统后台调度 |
| `attitude` vs `pair-relation` | 她对某人的好感 vs 人和人之间的互动 |

**结论：238 个文件里，真正与官方重叠的只有 1 个。**

### 自查清单

动手写之前，逐条回答：

1. 官方 `dist/features/` 里有没有名字相近的模块？
2. 如果有，**读它的实现**（不是只读注释），确认语义是否真的一样？
3. 如果语义一样，官方**有没有消费方**？有 → 直接用；没有 → 只做映射
4. 如果语义不同，把「不同在哪」写进新文件的头注释，避免后人重复审计

---
## 新增功能流程

```
1. 查官方实现（**不只是文档**）
   ├─ 读 dist/features/ 里同名/近名模块的**实现**（见上节「优先复用官方实现」）
   ├─ 语义相同 + 有消费方 → 直接用，不要写
   ├─ 语义相同 + 无消费方 → 只做映射/注入，不重算算法
   └─ 语义不同或没有 → 继续

2. 判断归属
   ├─ 斜杠命令 → commands/
   ├─ 定时任务 → hooks/
   ├─ 消息预处理 → inbound/
   ├─ 回复装饰 → outbound/
   ├─ AI 工具 → tools/
   └─ 卡片交互 → botplay/（必须！）

3. 写 lib 纯函数（可单测）

4. 写扩展点（薄壳）

5. 写测试（临时目录隔离）

6. 跑四步检查

7. 更新 CHANGELOG
```

---

## 测试要求

```js
// 标准模板
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TMP = mkdtempSync(join(tmpdir(), 'mytest-'));

// ★ 必须隔离，不碰生产数据
process.env.QQBOT_DATA_ROOT = TMP;

try {
  // 测试
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
```

**必须覆盖**：正常路径 / 边界 / 异常 / 降级。

---

## PR 要求

| # | 要求 |
|---|---|
| 1 | 一个 PR 只做一件事 |
| 2 | 必须通过全部检查 |
| 3 | 必须更新 CHANGELOG |
| 4 | 新增功能必须带测试 |
| 5 | 不引入新依赖（除非充分理由）|

---

## 禁止事项

| # | 禁止 | 原因 |
|---|---|---|
| 1 | 硬编码绝对路径 | 无法移植 |
| 2 | 提交真实群号/openid | 隐私泄露 |
| 3 | 提交 API Key | 安全事故 |
| 4 | 提交素材（音乐/图片/模型）| 版权 |
| 5 | 命令里直接发按钮卡片 | 点了没人认 |
| 6 | 用 `ctx.target.peerId` | 该字段不存在 |
| 7 | ESM 里用 `require` | 运行时错误 |
| 8 | 测试写生产目录 | 污染数据 |
| 9 | **不读官方实现就自己造**判断/评分/记忆类功能 | 重复造轮子，且多半是官方淘汰的旧方案（见上节） |

---

## 报告问题

提交 issue 时请附：

- DSH 版本
- dsh-qqbot 版本
- 复现步骤
- 相关日志（**先脱敏群号/openid**）

---

## 许可证

贡献的代码默认以 MIT 许可证发布，见 [LICENSE](LICENSE)。
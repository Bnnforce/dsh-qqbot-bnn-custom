/**
 * roam-scheduler — 定时主动逛 B站（R5.7）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ⚠️ 关键约束：hook 拿不到 agent
 *
 *   实测（2026-11-22，官方契约 extension-contract.md:40）：
 *     hooks/*.mjs 的 env 只有 caps/api/send/card/...，**没有 agent**
 *   而 tools.execute(input) 的实现是 selectExecutor(input.agent) —— 必须传 agent。
 *
 *   ⇒ 所以 hook **不能直接调 bili_watch**。
 *   ⇒ 正确做法：caps.wakeTo(prompt) 让她自己决定搜什么、看什么。
 *     这与 birthday-auto / r4-heartbeat-bridge / wake-lottery 完全同款。
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { proactiveRoam, resolveConfig } from '../lib/roam/index.mjs';
import { diag } from '../lib/roam/store.mjs';

/**
 * 诊断（同步写，失败静默）。
 *
 * ⚠️ 2026-11-23 踩坑记录：
 *   ① 最初写成 `async function diagRoam` + 调用处不 await
 *      → 日志**偶尔缺失**（Promise 排着队，函数已返回）
 *   ② 改成同步时把定义删了、调用没删
 *      → 重启后**直接 ReferenceError**，整个 hook 崩
 *   现在：同步函数 + 静态 import 的 diag()，一次到位。
 */
function diagRoam(line) {
  try { diag(line); } catch { /* 诊断写不进去绝不影响主流程 */ }
}
import { registerWithFallback } from './zz-central-scheduler.mjs';
import { EXT_DATA } from '../lib/pack-paths.mjs';
import { barePeerId, wakeSafely, isRegisteredGroup } from '../lib/peer-id.mjs';

export const name = 'roam-scheduler';

/** 每小时 tick 一次（真正的触发由 shouldRoam 判定）。 */
const TICK_MS = 60 * 60 * 1000;

/** 已处理的群（避免同一群重复唤醒）。 */
const lastWokeAt = new Map();

/** 测试定时器（dispose 时清）。 */
const testTimers = [];

/** 僵尸群判定阈值：多久没人在群里说话就算僵尸（毫秒）。 */
const ZOMBIE_AFTER_MS = 14 * 24 * 3600_000;   // 14 天

/** 连续失败多少次开始冷却。 */
const WAKE_FAIL_THRESHOLD = 3;

/** 冷却时长（毫秒）。 */
const WAKE_COOLDOWN_MS = 6 * 3600_000;   // 6 小时

/**
 * 记一次唤醒结果，连续失败达阈值就给该群打冷却。
 *
 * ★ 2026-12-01 新增。为什么需要：
 *   `wakeTo=true` 只代表「已入队」，不代表她说的能发出去。
 *   僵尸群 / 被踢的群会出现「唤醒成功但永远发不出」的假象，
 *   而心跳文件永不过期 ⇒ 每轮都白烧一次搜索 + LLM。
 *
 *   策略：**只降权不封禁** —— 冷却期内跳过，过期自动恢复。
 *
 * @param {string} gid
 * @param {boolean} ok
 */
function noteWakeResult(gid, ok) {
  try {
    const dir = join(EXT_DATA, 'roam');
    const file = join(dir, 'wake-fails.json');
    let db = {};
    try { if (existsSync(file)) db = JSON.parse(readFileSync(file, 'utf8')) || {} } catch { db = {} }
    const cur = db[gid] && typeof db[gid] === 'object' ? db[gid] : {};
    if (ok) {
      // ⚠️ 2026-12-01 修：原来写的是 `if (!cur.fails) return` ——
      //   冷却开始后 fails 已经归零，于是「冷却期内唤醒成功」永远清不掉冷却，
      //   等于冷却 6 小时后就变成**永久**跳过。必须同时看 cooldownUntil。
      const hadFail = Boolean(cur.fails) || Boolean(cur.cooldownUntil);
      if (!hadFail) return;   // 本来就没失败过，不写盘
      delete db[gid];
    } else {
      cur.fails = (Number(cur.fails) || 0) + 1;
      if (cur.fails >= WAKE_FAIL_THRESHOLD) {
        cur.cooldownUntil = Date.now() + WAKE_COOLDOWN_MS;
        cur.fails = 0;
        diagRoam('[主动逛] ' + gid.slice(0, 12) + ' 连续失败 ' + WAKE_FAIL_THRESHOLD + ' 次 -> 冷却 6 小时');
      }
      db[gid] = cur;
    }
    mkdirSync(dir, { recursive: true });
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify(db, null, 2) + '\n', 'utf8');
    renameSync(tmp, file);
  } catch { /* 降权失败不影响主流程 */ }
}

/**
 * 这个群是否在冷却中。
 * @param {string} gid
 * @param {number} [now]
 * @returns {boolean}
 */
function isCoolingDown(gid, now) {
  try {
    const file = join(EXT_DATA, 'roam', 'wake-fails.json');
    if (!existsSync(file)) return false;
    const db = JSON.parse(readFileSync(file, 'utf8')) || {};
    const cur = db[gid];
    if (!cur) return false;
    const until = Number(cur.cooldownUntil) || 0;
    return until > (Number(now) || Date.now());
  } catch { return false; }
}

/**
 * 取群列表 —— **只返回活着的群**。
 *
 * ⚠️ 2026-11-23 真机踩坑：`caps.store.listGroups` / `caps.listGroups` **都不存在**
 *   （查过 ext-capabilities.js，没有这个能力）⇒ 群列表永远为空 ⇒ 主动逛从未触发。
 *
 * 正解：跟 R5.6 唤醒抽奖同款 —— 从**心跳状态目录**读
 * （每个在群里说过话的群都会有一份心跳状态，等价于「活跃群列表」）。
 *
 * ★★ 2026-12-01 修（僵尸群白烧算力，主人实测发现）：
 *
 *   原来只看「心跳文件存不存在」⇒ 机器人早就被踢出去、或几个月没人说话的群
 *   也会一直躺在候选池里。实测：heartbeat 有 8 个群，而 msg-archive 只有 6 个 ——
 *   `55EA6B0C` / `33A6DE3F` 两个僵尸群让 roam 白跑，
 *   2026-11-30 22:26 那次就把「游戏音乐」投给了 55EA6B0C，
 *   她搜完 B站、看完视频、写好感受，**一条都发不出去**（那个群根本没人）。
 *
 *   现在用心跳里的 `lastNonBotMessageAt` 做判据（比看目录准得多）：
 *     · 只有群友说话才更新它 ⇒ 它旧 = 群里没人 = 僵尸
 *     · 阈值 ZOMBIE_AFTER_MS（14 天），双保险再加「有过消息归档」
 *
 *   为什么保留心跳文件本身：主人要「心跳功能」，那是**另一套**冷却/记忆状态，
 *   不清它；只是 roam 挑群时不再把僵尸算进来。
 *
 * @param {{includeZombie?: boolean, now?: number}} [opts] includeZombie=true 时退回旧行为（排查用）
 * @returns {string[]}
 */
function listGroups(opts = {}) {
  try {
    // ═══════════════════════════════════════════════════════════════════════
    // ★★ 2026-12-08（主人要求）：**群白名单优先**。
    //
    //   配置里 `onlyGroups` 非空时，只逛这些群 —— 不再自动扫描心跳目录。
    //   空的（默认）= 保持原来的自动发现行为，零影响。
    //
    //   为什么优先级放在最前：白名单是**显式意图**，应该压过一切启发式筛选。
    //   但两条安全检查仍然保留（下面的注册表校验和僵尸过滤都要走）。
    // ═══════════════════════════════════════════════════════════════════════
    const allow = Array.isArray(opts.onlyGroups) ? opts.onlyGroups : null;
    if (allow && allow.length > 0) {
      const real = allow.filter((g) => isRegisteredGroup(g));
      if (real.length !== allow.length) {
        diagRoam('[挑群] 白名单里有 ' + (allow.length - real.length)
          + ' 个群不在 qqbot 注册表，已忽略: '
          + allow.filter((g) => !isRegisteredGroup(g)).map((g) => g.slice(0, 12)).join(', '));
      }
      // 白名单全是不存在的群 → 宁可不逛，也不回落自动发现
      // （主人显式指定了，就尊重意图，不偷偷扩大范围）
      return real;
    }

    const override = String(process.env.PERSONA_DATA_ROOT ?? '').trim();
    const home = process.env.DSH_HOME
      || join(process.env.HOME || '/data/data/com.dsharnessmobile.shell/files/home', '.dsh');
    const dir = join(override || join(home, 'data', 'dsh-anti-ai-persona'), 'state', 'heartbeat');
    if (!existsSync(dir)) return [];
    const all = readdirSync(dir)
      .filter((n) => n.endsWith('.json'))
      .map((n) => n.replace(/\.json$/, ''))
      .filter((n) => /^[A-Za-z0-9_-]+$/.test(n));

    if (opts.includeZombie === true) return all;

    const now = Number(opts.now) || Date.now();
    const alive = [];
    let zombie = 0;
    for (const gid of all) {
      if (isAliveGroup(dir, gid, now)) alive.push(gid);
      else zombie += 1;
    }
    if (zombie > 0) {
      // 只在数量变化时打一条，避免每小时刷屏
      const sig = 'zombie:' + zombie + '/' + all.length;
      if (lastZombieSig !== sig) {
        lastZombieSig = sig;
        diagRoam('[挑群] 跳过 ' + zombie + ' 个僵尸群（' + (all.length - zombie) + ' 个可用）');
      }
    }
    // 兜底：全被判僵尸时不能一个都不逛（可能是刚重启/心跳没写全）
    const picked = alive.length ? alive : all;

    // ═══════════════════════════════════════════════════════════════════════
    // ★★ 2026-12-08 核心修复：**再按 qqbot 注册表过滤一遍幽灵群**。
    //
    //   症状（主人截图）：侧栏不断冒出「B站找单机游戏推荐并分享」这类新会话。
    //
    //   实测：心跳目录有 4 个群，而 .qqbot/groups.json 只有 2 个：
    //     心跳里有、注册表没有 → CDBCAE49A0BE... / 1847C39CFD4A...
    //   这两个是**早就不存在的群**（换账号/退群后心跳没人清）。
    //
    //   唤醒它们时 wakeTo 一定失败（注册表里找不到归属），于是走
    //   ensureSession → 用 sessionKey 确定性派生出一个**全新会话 id**
    //   ⇒ 侧栏每出现一个幽灵群，就多一个空会话。
    //
    //   心跳目录是 dsh-anti-ai-persona 的数据，我们不清它（那是别人的数据）；
    //   但挑群时必须以 qqbot 注册表为准 —— 只有真在的群才值得唤醒。
    // ═══════════════════════════════════════════════════════════════════════
    const real = picked.filter((g) => isRegisteredGroup(g));
    if (real.length !== picked.length) {
      const sig = 'ghost:' + (picked.length - real.length);
      if (lastGhostSig !== sig) {
        const ghosts = picked.filter((g) => !isRegisteredGroup(g));
        diagRoam('[挑群] 跳过 ' + ghosts.length + ' 个幽灵群（不在 qqbot 注册表）: '
          + ghosts.map((g) => g.slice(0, 12)).join(', '));
        lastGhostSig = sig;
      }
    }
    // 夹逼：有真实群就用真实的；一个都没有时退回原列表（fail-open，
    // 免得注册表暂时读不到就完全不逛了）
    return real.length ? real : picked;
  } catch {
    return [];
  }
}

/** 上次记录的僵尸群签名（用于日志去重）。 */
let lastZombieSig = '';

/** 上次记录的幽灵群签名（用于日志去重）。 */
let lastGhostSig = '';

/**
 * 判断一个群还活着吗。
 *
 * 两道判据（任一满足即算活）：
 *   ① 心跳里的 `lastNonBotMessageAt` 在阈值内（群友最近说过话）
 *   ② 存在 `msg-archive/group_<gid>/` 下的归档文件（有过真实消息记录）
 *
 * 为什么②也要看：新群第一次被 @ 时，心跳可能刚创建、时间戳是 0，
 * 但消息归档已经有了 —— 这种情况不该被误判成僵尸。
 *
 * @param {string} dir 心跳目录
 * @param {string} gid
 * @param {number} now
 * @returns {boolean}
 */
function isAliveGroup(dir, gid, now) {
  // ① 心跳里的最后群友发言时间
  try {
    const j = JSON.parse(readFileSync(join(dir, gid + '.json'), 'utf8'));
    const last = Number(j?.lastNonBotMessageAt) || 0;
    if (last > 0 && now - last <= ZOMBIE_AFTER_MS) return true;
  } catch { /* 读不了就看② */ }
  // ② 有没有真实消息归档
  try {
    const arch = join(EXT_DATA, 'msg-archive', 'group_' + gid);
    if (existsSync(arch)) {
      const files = readdirSync(arch).filter((f) => f.endsWith('.jsonl'));
      if (files.length > 0) return true;
    }
  } catch { /* ignore */ }
  return false;
}

/**
 * tick 一次：对每个群判断是否该主动逛。
 *
 * @param {object} env
 */
async function tick(env) {
  const caps = env?.caps || env;
  const cfg = resolveConfig();
  if (!cfg.enabled) return;

  // ⚠️ 2026-11-23 真机踩坑：原来一次 tick 会把**所有群**都唤醒
  //   （实测 00:54 一次触发 5 个群，全部同时开始搜 B站 → 疯狂请求 + 群里刷屏）
  //   ⇒ 一次 tick **最多唤醒 1 个群**，且全局两次唤醒间隔 ≥ 30 分钟。
  const GLOBAL_GAP_MS = 30 * 60 * 1000;
  if (lastWokeAt.get('__global__') && Date.now() - lastWokeAt.get('__global__') < GLOBAL_GAP_MS) {
    return;
  }

  // 打乱顺序，避免永远只宠幸第一个群
  // ★ 2026-12-08：把白名单传进去（cfg.onlyGroups 空数组 = 自动发现）
  const groups = listGroups({ onlyGroups: cfg?.onlyGroups });
  for (let i = groups.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [groups[i], groups[j]] = [groups[j], groups[i]];
  }

  for (const gid of groups) {
    try {
      // 同一群 1 小时内只唤醒一次（proactiveRoam 内部还有日上限）
      const last = lastWokeAt.get(gid) || 0;
      if (Date.now() - last < 60 * 60 * 1000) continue;

      // ★ 2026-12-01 新增：连续唤醒失败过的群，冷却期内直接跳过。
      //   「唤醒成功但发不出去」的群每轮都在白烧搜索 + LLM，冷却 6 小时让它喘口气。
      if (isCoolingDown(gid)) {
        diagRoam('[主动逛] ' + gid.slice(0, 12) + ' 冷却中，跳过');
        continue;
      }

      // ★★ 2026-11-23 修：全局发言预算必须**在 proactiveRoam 之前**检查。
      //
      //   原顺序是「先 proactiveRoam（内部 bumpProactive 已把当日计数 +1）→ 再 trySpeak」，
      //   于是被预算拦下时，**日计数已经被吃掉了**。实测后果（19:11:49 那次 tick）：
      //     7 个群同时 roamed=true 并各自 dailyProactive +1，
      //     然后 7 个群全部「全局预算不足，本轮让路」
      //   ⇒ 一次 tick 空烧掉 7 个群的当日额度，却一条消息都没发出去。
      //
      //   现在：先申请预算，拿到了才真去逛。没拿到就 continue，**不碰任何计数**。
      const { trySpeak } = await import('../lib/roam/speak-budget.mjs');
      if (!trySpeak(gid, 'roam', cfg)) continue;

      // ★ 2026-12-02（B）：把 dataRoot 传进去，用于判断群活跃度
      const r = await proactiveRoam({ gid, cfg, dataRoot: String(env?.dataRoot ?? '') });
      if (!r.roamed) continue;


      // ⚠️ 2026-11-23 真机踩坑 + 根因定位：
      //   wakeTo 走 session-registry.findManagerByPeer → manager.injectToPeer。
      //   **会话闲置一段时间会被回收**（实测 105 分钟没动静就回收了）。
      //   插件内部虽有 getOrCreateByPeerWeb 重建，但它只在 if (!m) 分支里 ——
      //   而 findManagerByPeer 按「群注册表归属」仍能返回 manager（进程活着），
      //   ⇒ 重建逻辑**永远进不去** ⇒ injectToPeer 查不到 record ⇒ 返回 false。
      //   这是插件层的逻辑缺陷，我们改不了 node_modules。
      //   （配置层已用 `sessionIdleTimeout: 4h` 覆盖 3h 间隔，见 profile cordis.patch.yml）
      //
      //   ★ 2026-11-23：原来的「caps.api 兜底直发」已删除，理由见下方注释。
      let ok = false;
      let ret = null;
      try {
        // ★ 2026-12-07 修：统一走 wakeSafely（剥前缀 + 兜底 + 统一诊断日志）
        const w = await wakeSafely(env, 'group', gid, r.prompt, { tag: 'roam' });
        ret = w.ret;
        ok = w.ok;
        diagRoam('[主动逛] ' + gid.slice(0, 12) + ' wakeTo=' + String(ret) + ' ok=' + ok);
      } catch (e) {
        diagRoam('[主动逛] ' + gid.slice(0, 12) + ' wakeTo 抛错: ' + String(e?.message || e));
      }

      // ★★ 2026-12-01 新增：连续唤醒失败 → 给这个群**降权冷却**。
      //
      //   为什么：`wakeTo=true` 只代表「已入队」，不代表她说的能发出去。
      //   僵尸群/被踢的群会出现「唤醒成功但永远发不出」的假象，
      //   而心跳文件永不过期 ⇒ 每轮都白烧一次搜索 + LLM。
      //
      //   实测证据：2026-11-30 22:26 投给 55EA6B0C，她搜完 B站、看完视频、写好感受，
      //   一条都发不出去（那个群压根没人）。
      //
      //   策略：**只降权不封禁** —— 冷却期内跳过，过期自动恢复，
      //   这样「群临时安静」不会永久失去主动逛能力。
      noteWakeResult(gid, ok);
      if (!ok) continue;

      // ★ 2026-11-23 修：删掉「兜底直发一句话」这套。
      //
      //   原实现：wakeTo 失败 → caps.api 直发「（她本来想刷会儿 B站，但会话掉线了）」。
      //   两个致命问题（都有实测证据，别再改回去）：
      //
      //   ① **发不出去**。`caps.api` 是裸 fetch，不带 msg_id ⇒ 走主动消息通道，
      //      而主动消息有频次/权限限制。实测 `.qqbot/ext-deliver.log`：
      //        bili_watch card ok=false err=API Error [.../messages]: 主动消息失败, 无权限
      //      三个群连发全灭 —— 这条兜底从来没成功过，只是在刷日志。
      //
      //   ② **语义错了**。「她本来想刷会儿 B站，但会话掉线了」是**系统报错文案**，
      //      却顶着她的身份发到群里。群友看到的是"爱莉希雅说了一句莫名其妙的话"。
      //      宁可不说，也不要替她说这种话。
      //
      //   正确行为：**失败就静默**（记诊断日志即可）。会话被回收本来就是常态
      //   （`sessionIdleTimeout` 已调 4h 覆盖 3h 间隔，仍可能有边界情况），
      //   下一轮 tick 自然会重试，不需要惊动群友。
      if (!ok) {
        diagRoam('[主动逛] ' + gid.slice(0, 12) + ' wakeTo 失败 → 本轮静默（不发兜底文案）');
      }
      if (ok) {
        lastWokeAt.set(gid, Date.now());
        lastWokeAt.set('__global__', Date.now());
        // ★ 一次 tick 只叫一个群，立即跳出
        break;
      }
    } catch { /* 全部吞掉，不阻塞主链 */ }
  }
}

/**
 * hook 入口。
 *
 * @param {object} env
 */
export async function run(env) {
  const logger = env?.logger ?? console;
  const cfg = resolveConfig();

  if (!cfg.enabled) {
    logger?.info?.('[roam-scheduler] 已禁用（配置 enabled:false）');
    return;
  }

  // ★ 2026-11-23 恢复发言预算计数（重启后不重置当日额度）
  try {
    const { loadBudget } = await import('../lib/roam/speak-budget.mjs');
    loadBudget();
  } catch { /* ignore */ }

  logger?.info?.('[roam-scheduler] 启动：每小时检查一次是否该主动逛');

  // ★★ 2026-11-30 整合：测试通道**改为按需挂载**，不再无条件每 60 秒空转。
  //
  //   原来无论用不用，都会建一个 60 秒 setInterval 去轮询 config.testNow。
  //   生产上这个标志几乎永远是 false ⇒ 一天 1440 次纯空转，且不属于任务中心管辖。
  //
  //   现在：**只有 config.testChannel === true 时才挂**（默认不挂）。
  //   要用测试通道：在 roam 配置里加一行 "testChannel": true，重启生效；
  //   用完删掉即可。这样既保留调试能力，又不留常驻空转。
  const testTimer = (typeof resolveConfig === 'function' && resolveConfig().testChannel === true)
    ? setInterval(async () => {
    try {
      const c = resolveConfig();
      if (c.testNow !== true) return;

      let wroteBack = false;
      // 先写回 false，防止重复触发
      // ⚠️ 2026-11-23 真机踩坑：原来手拼路径依赖 QQBOT_DATA_ROOT，
      //   而生产环境**没有这个环境变量** ⇒ 写到错误位置 ⇒ testNow 永远是 true。
      //   正解：用 config.mjs 的 configFile()（它内部走 dataRoot() 兜底）。
      try {
        const fs = await import('node:fs');
        const { configFile } = await import('../lib/roam/config.mjs');
        const file = configFile();
        if (fs.existsSync(file)) {
          const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
          raw.testNow = false;
          fs.writeFileSync(file, JSON.stringify(raw, null, 2) + String.fromCharCode(10));
        } else {
          wroteBack = true;   // 文件都不存在了，等于不用再触发
        }
        wroteBack = true;
      } catch (e) {
        try { diagRoam('[测试] testNow 写回失败: ' + String(e?.message || e)); } catch { /* ignore */ }
      }

      // ⚠️ 2026-11-23 加固：写回失败就**不触发** —— 否则每 60 秒都跑一次
      if (!wroteBack) {
        try { diagRoam('[测试] 写回失败，本轮跳过（防无限触发）'); } catch { /* ignore */ }
        return;
      }

      logger?.info?.('[roam-scheduler] testNow=true → 立即触发一次');
      await tick(env);
    } catch { /* ignore */ }
  }, 60 * 1000)
    : null;
  if (testTimer) {
    if (typeof testTimer.unref === 'function') testTimer.unref();
    testTimers.push(testTimer);
  }

  registerWithFallback('roam-scheduler', () => tick(env), {
    env,
    fallbackMs: TICK_MS,
    label: 'roam-scheduler',
    meta: { id: 'ext-roam-scheduler' },
  });
}

export function dispose() {
  lastWokeAt.clear();
  for (const t of testTimers) {
    try { clearInterval(t); } catch { /* ignore */ }
  }
  testTimers.length = 0;
}

export default { name, run, dispose };

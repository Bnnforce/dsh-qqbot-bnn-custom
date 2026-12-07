import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { EXT_DATA } from './pack-paths.mjs';

const fsSync = { appendFileSync, existsSync, mkdirSync, readFileSync };

/**
 * peer-id — QQ 会话 peerId 的规范化（2026-12-07）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么需要这个模块
 *
 *   扩展包内部有**两套**群 id 写法：
 *
 *     ① 目录名：`msg-archive/group_688E3805.../`
 *        带 group_ 前缀（6 个字符），用于区分 group / c2c 两种 peer
 *
 *     ② 上游 sessionKey：`qqbot:{appId}:group:{peerId}`
 *        peerId 是**纯群号** `688E3805...`，不带任何前缀
 *
 *   上游 `findManagerByPeer(scope, peerId)` / `groups.json` 的 key 都是纯群号。
 *
 *   ⇒ 谁把 ① 直接喂给 `caps.wakeTo('group', gid, text)`，谁就**永远拿到 false**：
 *      sessionKey 变成 `qqbot:app:group:group_688E...`，会话表里查不到，
 *      再退到 groups.json 也查不到（key 是纯号），最后返回 false。
 *
 *   这不是理论风险 —— 2026-12-07 实测：self-bored 12 次、roam 5 次 wakeTo，
 *   **成功率 0**，全部静默失败（只写 diag，不动 journal，任务中心看着 0 失败）。
 *
 * ── 规矩 ───────────────────────────────────────────────────────────────────
 *
 *   凡是把 gid 交给**上游**（caps.wakeTo / caps.api / sessionKey 相关）之前，
 *   一律先过 `barePeerId()`。
 *
 *   凡是拼**扩展包自己的目录**（msg-archive / 日记 / 黑话本）时，
 *   继续用带前缀的，或按各处既有约定 —— 那是内部格式，不用改。
 * ═══════════════════════════════════════════════════════════════════════════
 */

/** 已知的 peer 种类前缀。目前只有 group 与 c2c。 */
const PEER_PREFIXES = ['group_', 'c2c_', 'channel_'];

/**
 * 去掉 peer 种类前缀，得到上游认的纯 peerId。
 *
 * 幂等：已经是纯号时原样返回（不会把 `group` 中间的字符误删）。
 *
 * @param {unknown} value 任意 gid / peerId 形态
 * @returns {string} 纯 peerId；非法输入返回空串
 *
 * @example
 *   barePeerId('group_688E3805510AD91D9276932A301A9747')
 *     → '688E3805510AD91D9276932A301A9747'
 *   barePeerId('688E3805510AD91D9276932A301A9747')
 *     → '688E3805510AD91D9276932A301A9747'
 */
export function barePeerId(value) {
  let s = String(value ?? '').trim();
  if (!s) return '';
  for (const p of PEER_PREFIXES) {
    if (s.startsWith(p)) { s = s.slice(p.length); break; }
  }
  return s;
}

/**
 * 反向：给纯 peerId 补上种类前缀，得到扩展包内部目录用的名字。
 *
 * 幂等：已经带前缀时原样返回。
 *
 * @param {unknown} value
 * @param {string} [kind='group']
 * @returns {string}
 */
export function prefixedPeerId(value, kind = 'group') {
  const s = String(value ?? '').trim();
  if (!s) return '';
  if (PEER_PREFIXES.some((p) => s.startsWith(p))) return s;
  return kind + '_' + s;
}

/**
 * 判断一个字符串是否带 peer 种类前缀。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function hasPeerPrefix(value) {
  const s = String(value ?? '').trim();
  return PEER_PREFIXES.some((p) => s.startsWith(p));
}


/**
 * 安全唤醒：`caps.wakeTo` 的唯一推荐入口。
 *
 * 一次做三件事，避免各处重复踩坑：
 *   ① **剥掉 peer 前缀**（group_xxx → xxx）。这是 2026-12-07 实测的静默失败根因：
 *      直接把 msg-archive 的目录名当 peerId 传给 wakeTo，sessionKey 会拼成
 *      `qqbot:app:group:group_xxx`，会话表与 groups.json 都查不到 → 恒 false。
 *   ② 包一层 try/catch —— 唤醒抛错不该炸掉整个 tick。
 *   ③ 统一写一条诊断（ext-data/wake-log.jsonl），**成功失败都记**。
 *      以前只有各 hook 自己零散 diag，导致「12 次全失败」要靠翻多个文件才能发现。
 *
 * @param {object} envOrCaps  hook 的 env，或 env.caps
 * @param {string} scope      'group' | 'c2c'
 * @param {string} peerId     任意形态的 peerId（带不带前缀都行）
 * @param {string} text       唤醒文案
 * @param {{tag?:string, logFile?:string}} [opts]
 * @returns {Promise<{ok:boolean, ret:unknown, peerId:string, error?:string}>}
 *   永不抛出。
 */
export async function wakeSafely(envOrCaps, scope, peerId, text, opts = {}) {
  const env = envOrCaps ?? {};
  const caps = env.caps ?? env;
  const wakeTo = caps?.wakeTo ?? env?.wakeTo;
  const pid = barePeerId(peerId);
  const t = String(text ?? '').trim();
  const sc = String(scope ?? 'group').trim() || 'group';
  const tag = String(opts.tag ?? '').trim();

  const done = (ok, ret, error) => {
    writeWakeLog({ tag, scope: sc, peerId: pid, ok, ret: String(ret), error: error ?? '' });
    return { ok, ret, peerId: pid, ...(error ? { error } : {}) };
  };

  if (typeof wakeTo !== 'function') {
    return done(false, undefined, 'no-wakeTo');
  }
  if (!pid || !t) {
    return done(false, undefined, !pid ? 'empty-peerId' : 'empty-text');
  }
  try {
    const ret = await wakeTo(sc, pid, t);
    return done(ret !== false, ret);
  } catch (e) {
    return done(false, undefined, String(e?.message ?? e).slice(0, 160));
  }
}

/**
 * 写一条唤醒诊断。失败静默（诊断绝不能影响主链）。
 *
 * 落在 `{EXT_DATA}/wake-log.jsonl`，跨 hook 共用一份，方便一条命令看全部成功率。
 *
 * @param {object} row
 */
function writeWakeLog(row) {
  try {
    // 延迟 import：本模块被 hook 顶层引入，不能拖慢启动；写日志是低频操作。
    // 用同步 fs 直写（调用方本来就在异步上下文里，且这是小 append）。
    const { appendFileSync, mkdirSync } = fsSync;
    const dir = EXT_DATA_DIR();
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      joinPath(dir, 'wake-log.jsonl'),
      JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n',
      'utf8',
    );
  } catch { /* 诊断失败绝不影响主链 */ }
}

/**
 * EXT_DATA 的解析。
 *
 * ★ 2026-12-07 修（自查发现的自造 bug）：
 *   初版自己按 BNN_WORKSPACE_ROOT 拼路径，先把 `01-运行时` 漏了写到
 *   `/sdcard/DSH/Bot/...`（不存在的旧布局），补丁版又写了一整套双布局探测 ——
 *   等于在本模块里**重抄了第二份路径逻辑**，与 pack-paths 必然漂移。
 *
 *   现在直接复用 pack-paths 的 EXT_DATA（它已是本包的路径唯一入口），
 *   连 env 覆盖（QQBOT_DATA_ROOT）都天然继承，不再自己拼。
 */
function EXT_DATA_DIR() {
  try {
    return String(EXT_DATA ?? '').trim();
  } catch { /* ignore */ }
  return '';
}

/**
 * 读唤醒成功率（给自检/命令用）。
 *
 * @param {{limit?:number}} [opts]
 * @returns {{total:number, ok:number, rate:number, lastFail:string}}
 */
export function wakeStats(opts = {}) {
  try {
    const dir = EXT_DATA_DIR();
    if (!dir) return { total: 0, ok: 0, rate: 0, lastFail: '' };
    const f = joinPath(dir, 'wake-log.jsonl');
    if (!fsSync.existsSync(f)) return { total: 0, ok: 0, rate: 0, lastFail: '' };
    const lines = fsSync.readFileSync(f, 'utf8').split('\n').filter(Boolean);
    const limit = Math.max(1, Number(opts.limit) || 200);
    const tail = lines.slice(-limit);
    let ok = 0;
    let lastFail = '';
    for (const l of tail) {
      try {
        const o = JSON.parse(l);
        if (o.ok) ok += 1;
        else lastFail = String(o.error ?? 'false');
      } catch { /* ignore */ }
    }
    return { total: tail.length, ok, rate: tail.length ? ok / tail.length : 0, lastFail };
  } catch {
    return { total: 0, ok: 0, rate: 0, lastFail: '' };
  }
}

export default { barePeerId, prefixedPeerId, hasPeerPrefix, PEER_PREFIXES, wakeSafely, wakeStats };
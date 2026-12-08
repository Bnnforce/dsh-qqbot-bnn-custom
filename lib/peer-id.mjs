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
  // ★ 2026-12-07：唤醒前刷新 groups.json 镜像（上游按 {cwd}/.qqbot/ 找会话归属）。
  //   这一步失败会导致 wakeTo 静默退化 —— 所以**失败要留痕**，不能默默吞掉。
  try {
    const sync = syncGroupsRegistry();
    // ⚠️ sync 现在是对象（{ok, reason, src, dst}），不能写 `if (!sync)`
    if (!sync?.ok) {
      // ★ 2026-12-07：带上真实原因（原来是写死的 'groups-mirror-failed'，
      //   排查时完全不知道错在哪一步）
      writeWakeLog({
        tag, stage: 'mirror-sync', ok: false,
        error: sync?.reason || 'unknown',
        ...(sync?.src ? { src: sync.src } : {}),
        ...(sync?.dst ? { dst: sync.dst } : {}),
        ...(sync?.error ? { detail: sync.error } : {}),
      });
    }
  } catch (e) {
    writeWakeLog({ tag, stage: 'mirror-sync', ok: false, error: String(e?.message ?? e).slice(0, 120) });
  }
  if (!pid || !t) {
    return done(false, undefined, !pid ? 'empty-peerId' : 'empty-text');
  }
  try {
    const ret = await wakeTo(sc, pid, t);
    if (ret !== false) return done(true, ret);

    // ═══════════════════════════════════════════════════════════════════════
    // ★★ 2026-12-07 核心修复：wakeTo=false 时**主动重建会话**再试一次。
    //
    // 实测证据（waketo-probe.json，重启后 11:10:45）：
    //   mirror: exists / managerCount: 1 / cwd 正确 / hasGroups: true
    //   findManager: **true**    ← 群归属能找到
    //   但 wakeTo: **false**
    //
    // 读上游代码后根因清楚：
    //   caps.wakeTo 的兜底只在 findManagerByPeer() **返回 null** 时才建会话。
    //   而这里 findManagerByPeer 命中了（靠 groups.json 归属），于是跳过重建，
    //   直接 injectToPeer →
    //       const record = this.sessions.get(key);   // 内存会话表
    //       if (!record) return false;               // ← 就是这里
    //   会话文件还在盘上，但内存表里被 IdleEvictor 回收了 → 恒 false。
    //
    // 上游这个兜底条件写窄了（会话被回收但群归属仍在，是最常见的情形）。
    // 我们改不了 node_modules，所以在这一层补：显式建一次会话，再注入。
    // ═══════════════════════════════════════════════════════════════════════
    const created = await ensureSession(sc, pid);
    if (created.ok) {
      try {
        const retry = await wakeTo(sc, pid, t);
        if (retry !== false) {
          writeWakeLog({ tag, scope: sc, peerId: pid, ok: true, ret: String(retry), stage: 'retry-after-create', created: created.sessionId });
          return { ok: true, ret: retry, peerId: pid, created: created.sessionId };
        }
      } catch (e) {
        writeWakeLog({ tag, stage: 'retry-throw', error: String(e?.message ?? e).slice(0, 120) });
      }
    }

    // 还是不行 → 落完整诊断，留下真相
    const diag = await probeWakeChain(sc, pid);
    writeWakeLog({
      tag, scope: sc, peerId: pid, ok: false, ret: 'false',
      stage: 'wakeTo-false', created: created.ok ? created.sessionId : created.error, diag,
    });
    return { ok: false, ret, peerId: pid, error: 'wakeTo-false', diag };
  } catch (e) {
    return done(false, undefined, String(e?.message ?? e).slice(0, 160));
  }
}

/**
 * 这个群 id 在 qqbot 注册表里真实存在吗？
 *
 * ★ 2026-12-08 新增：防止给「幽灵群」（心跳目录里的残影）建会话。
 *   wakeTo 的兜底逻辑对找不到的 peer 会直接建会话，于是每个幽灵群
 *   都在侧栏留下一个空会话 —— 这就是「B站自动唤醒老是新建会话」的真因。
 *
 * 判据：{.qqbot}/groups.json 里有没有这个 key。
 * 读不到注册表时**放行**（宁可让它建，也不能因为文件暂时读不到就完全不建会话）。
 *
 * @param {string} pid 裸 peerId（群号）
 * @returns {boolean}
 */
export function isRegisteredGroup(pid) {
  try {
    const dir = groupsMirrorDir();
    if (!dir) return true;                       // 推不出位置 → 放行
    const f = joinPath(dir, 'groups.json');
    if (!fsSync.existsSync(f)) return true;      // 还没建镜像 → 放行
    const j = JSON.parse(fsSync.readFileSync(f, 'utf8'));
    if (!j || typeof j !== 'object') return true;
    return Object.prototype.hasOwnProperty.call(j, String(pid));
  } catch {
    return true;                                 // 任何异常 → 放行（fail-open）
  }
}

/**
 * 确保会话存在（内存表里有记录）。
 *
 * 上游 getOrCreateByPeerWeb 的语义是「不开回合、只保证 session log 存在」，
 * 正是这里要的。只在**唯一 manager 实例**时调用（多实例会建到错号上）。
 *
 * @param {string} sc
 * @param {string} pid
 * @returns {Promise<{ok:boolean, sessionId?:string, error?:string}>}
 */
async function ensureSession(sc, pid) {
  try {
    // ═══════════════════════════════════════════════════════════════════════
    // ★★ 2026-12-08 核心修复：**群必须先真实存在于注册表，才允许建会话**。
    //
    //   症状（主人 12-08 截图）：侧栏不断冒出「B站找单机游戏推荐并分享」
    //   之类的新会话，而不是在群会话里继续。
    //
    //   实测证据（wake-log.jsonl）：
    //     {"tag":"roam","peerId":"CDBCAE49A0BE1149618217F028564634",
    //      "stage":"retry-after-create","created":"26ad50e8-..."}
    //   而 .qqbot/groups.json 里**只有** 688E...（Bnn的猫群喵）和 D227...（TEST）。
    //   CDBCAE49... / 1847C39C... 是**早就不存在的群**（心跳目录里还留着残影）。
    //
    //   原来这里无条件 getOrCreateByPeerWeb ⇒ 给幽灵群也建了一个会话，
    //   而 sessionId 由 sessionKey 确定性派生 ⇒ 每个幽灵群 = 一个崭新的侧栏会话。
    //
    //   现在：scope=group 时先查注册表，查不到就**拒绝建会话**并如实报原因。
    //   （c2c 私聊不查注册表 —— 私聊 peer 本来就不在群表里。）
    // ═══════════════════════════════════════════════════════════════════════
    if (String(sc) === 'group' && !isRegisteredGroup(pid)) {
      return { ok: false, error: 'peer-not-registered' };
    }

    const home = String(process.env.DSH_HOME ?? '').trim()
      || joinPath(String(process.env.HOME ?? '').trim(), '.dsh');
    const url = 'file://' + joinPath(home, 'profiles', 'web', 'node_modules',
      '@zaofan', 'dsh-qqbot', 'dist', 'features', 'session-registry.js');
    const reg = await import(url);

    const nss = reg.listManagerNs?.() ?? [];
    if (nss.length !== 1) return { ok: false, error: 'manager-count=' + nss.length };
    const ns = nss[0];
    if (!ns) return { ok: false, error: 'no-ns' };

    const r = await reg.getOrCreateByPeerWeb(ns, sc, pid, pid);
    if (!r) return { ok: false, error: 'getOrCreate-null' };
    return { ok: true, sessionId: String(r.sessionId ?? '') };
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 100) };
  }
}

/**
 * 探测 wake 链路各环节状态（只在失败时调用，用于定位）。
 *
 * 逐环节查：镜像在不在 → 注册表读得到吗 → managers 有几个 → 
 * 每个 manager 的 cwd 是什么 → 该 cwd 下有注册表吗 → 注册表里有这个群吗。
 *
 * @param {object} env
 * @param {string} sc
 * @param {string} pid
 * @returns {object}
 */
async function probeWakeChain(sc, pid) {
  const out = {};
  try {
    // ① 镜像
    const mirror = joinPath(groupsMirrorDir(), 'groups.json');
    out.mirror = fsSync.existsSync(mirror) ? 'exists' : 'MISSING';

    // ② 拿 session-registry（与上游同一个 ESM 实例 —— 同进程同 URL 会复用）
    const reg = await import('file://' + qqbotDistPath() + '/features/session-registry.js');
    const nss = reg.listManagerNs?.() ?? [];
    out.managerCount = nss.length;

    const all = reg.managersOf?.() ?? [];
    out.managers = all.map((m) => {
      let cwd = '(unknown)';
      try { cwd = String(m?.cwd ?? ''); } catch { /* getter 可能抛 */ }
      return {
        cwd,
        hasGroups: cwd ? fsSync.existsSync(joinPath(cwd, '.qqbot', 'groups.json')) : false,
      };
    });

    out.findManager = Boolean(reg.findManagerByPeer?.(sc, pid));
  } catch (e) {
    out.error = String(e?.message ?? e).slice(0, 100);
  }
  return out;
}

/** qqbot 上游 dist 路径（从 DSH_HOME 推）。 */
function qqbotDistPath() {
  try {
    const home = String(process.env.DSH_HOME ?? '').trim()
      || joinPath(String(process.env.HOME ?? '').trim(), '.dsh');
    return joinPath(home, 'profiles', 'web', 'node_modules',
      '@zaofan', 'dsh-qqbot', 'dist');
  } catch { return ''; }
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
 * 从 qqbot 设置文件读真实 cwd。
 *
 * 与 qqbot 插件同源：`{DSH_HOME}/qqbot-settings/web/im-qqbot-*.json` 的 `cwd` 字段。
 * 读不到返回空串（调用方退回层级推导）。
 *
 * @returns {string}
 */
function readQqbotCwd() {
  /**
   * ★★ 2026-12-07 修（真 bug，导致每次唤醒都先记一条 mirror-sync 失败）：
   *
   *   原实现只认 `DSH_HOME` / `HOME + .dsh`。但 hook 跑在 qqbot 宿主进程里，
   *   那两个变量**未必是 DSH 认为的那个**（实测 HOME 可能为空或指向 /root）。
   *   ⇒ readQqbotCwd() 返回 '' ⇒ dstDir='' ⇒ syncGroupsRegistry() 失败
   *   ⇒ 日志里每次唤醒都先冒一条 "groups-mirror-failed"。
   *
   *   修法：**多候选目录**，找到第一个真实存在含 cwd 配置的。
   *   候选顺序（从最可信到兜底）：
   *     ① DSH_HOME 环境变量（用户显式指定）
   *     ② HOME/.dsh
   *     ③ DSH 的 Android 固定家目录（本机真实位置）
   *     ④ 从 EXT_DATA 反向推导（.../files/home/.dsh 的兄弟路径）
   */
  const candidates = [];

  const envHome = String(process.env.DSH_HOME ?? '').trim();
  if (envHome) candidates.push(envHome);

  const homeEnv = String(process.env.HOME ?? '').trim();
  if (homeEnv) candidates.push(joinPath(homeEnv, '.dsh'));

  // ③ Android 上 DSH 的家目录（写死但仅在真实存在时才用）
  candidates.push('/data/user/0/com.dsharnessmobile.shell/files/home/.dsh');

  // ④ 从 EXT_DATA 反向推：.../files/home/.dsh 不在 EXT_DATA 树上，
  //    所以这里再试一个常见的 qqbot 配置相对位置
  try {
    const packHome = String(process.env.BNN_PACK_HOME ?? '').trim();
    if (packHome) candidates.push(joinPath(packHome, '.dsh'));
  } catch { /* ignore */ }

  for (const home of candidates) {
    if (!home) continue;
    try {
      const dir = joinPath(home, 'qqbot-settings', 'web');
      if (!fsSync.existsSync(dir)) continue;
      const files = fsSync.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.includes('writer'));
      for (const f of files) {
        try {
          const j = JSON.parse(fsSync.readFileSync(joinPath(dir, f), 'utf8'));
          const c = String(j?.cwd ?? '').trim();
          if (c) return c;
        } catch { /* 单个文件坏了跳过 */ }
      }
    } catch { /* 这个候选不可用，试下一个 */ }
  }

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


/**
 * 同步 groups.json 到 `{cwd}/.qqbot/`。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么需要
 *
 *   上游 `findManagerByPeer(scope, peerId)` 第 ② 步（会话未创建时按群注册表定归属）
 *   读的是 `{manager.cwd}/.qqbot/groups.json`。
 *
 *   而本机 qqbot 配置：
 *     cwd      = {WORKSPACE}/Bot              ← manager.cwd
 *     dataRoot = {WORKSPACE}/Bot/dshqqbot     ← 真实数据根，groups.json 在这
 *
 *   ⇒ `{cwd}/.qqbot/groups.json` 不存在 ⇒ 第 ② 步永远 miss ⇒ 会话未建立时
 *     wakeTo 恒返回 false（2026-12-07 重启后实测：peerId 已正确剥离但仍 false）。
 *
 *   试过 symlink / hardlink —— /sdcard 是 FUSE，两者都 Permission denied。
 *   所以只能放**真实副本**，并在每次唤醒前刷新（groups.json 很小，187 字节）。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * @returns {boolean} 是否同步成功（失败不影响主链）
 */
export function syncGroupsRegistry() {
  /**
   * ★★ 2026-12-07 改造：从「返回 boolean」改成「返回结果对象」。
   *
   *   原来的 `catch { return false; }` 把**真实错误吞掉了**——
   *   日志里只看到 "groups-mirror-failed"，不知道是路径不存在、权限不够、
   *   还是 FUSE 写失败。排查时只能猜。
   *
   *   现在每条失败分支都带 reason，日志能直接定位。
   *
   *   返回值：{ ok: boolean, reason?: string, src?: string, dst?: string }
   *   ⚠️ 保持向后兼容：调用方写 `if (!syncGroupsRegistry())` 仍然有效，
   *      因为对象是真值，失败时 ok=false 需要显式判断 ——
   *      所以下方 wakeSafely 里已改成读 .ok。
   */
  const fail = (reason, extra) => ({ ok: false, reason, ...(extra || {}) });

  try {
    const extData = EXT_DATA_DIR();
    if (!extData) return fail('empty-ext-data');

    const src = joinPath(extData, '..', '..', '.qqbot', 'groups.json');
    if (!fsSync.existsSync(src)) return fail('src-not-found', { src });

    const dstDir = groupsMirrorDir();
    if (!dstDir) return fail('empty-dst-dir', { src });

    const dst = joinPath(dstDir, 'groups.json');

    try {
      fsSync.mkdirSync(dstDir, { recursive: true });
    } catch (e) {
      return fail('mkdir-failed', { src, dst, error: String(e?.code ?? e?.message ?? e).slice(0, 80) });
    }

    // 内容相同就不写（避免无意义的 FUSE 写）
    try {
      if (fsSync.existsSync(dst) && fsSync.readFileSync(dst, 'utf8') === fsSync.readFileSync(src, 'utf8')) {
        return { ok: true, reason: 'already-synced', src, dst };
      }
    } catch { /* 读失败就走写入 */ }

    try {
      fsSync.copyFileSync(src, dst);
    } catch (e) {
      return fail('copy-failed', { src, dst, error: String(e?.code ?? e?.message ?? e).slice(0, 80) });
    }

    return { ok: true, reason: 'copied', src, dst };
  } catch (e) {
    return fail('unexpected', { error: String(e?.message ?? e).slice(0, 80) });
  }
}

/**
 * groups.json 镜像目录 = `{manager.cwd}/.qqbot`。
 *
 * manager.cwd 来自 qqbot 的 **config.cwd** —— 必须读真实配置，不能靠目录层级猜：
 *   ① 猜错会让镜像落到别的目录 → 静默无效（等于没修）
 *   ② 工作区再重构一次，硬编码层级就会失准
 *
 * 配置来源与 qqbot 一致：{DSH_HOME}/qqbot-settings/web/im-qqbot-*.json 的 cwd 字段。
 * 读不到时才退回按 EXT_DATA 层级推导（保底不崩）。
 *
 * @returns {string}
 */
function groupsMirrorDir() {
  try {
    // ① 首选：读 qqbot 设置里的真实 cwd
    const fromConfig = readQqbotCwd();
    if (fromConfig) return joinPath(fromConfig, '.qqbot');

    // ② 保底：按 EXT_DATA 层级推导
    const ext = EXT_DATA_DIR();
    if (!ext) return '';
    const botRoot = joinPath(ext, '..', '..');        // .../Bot/dshqqbot
    const cwd = joinPath(botRoot, '..');              // .../Bot
    return joinPath(cwd, '.qqbot');
  } catch {
    return '';
  }
}

export default { barePeerId, prefixedPeerId, hasPeerPrefix, PEER_PREFIXES, wakeSafely, wakeStats, syncGroupsRegistry };
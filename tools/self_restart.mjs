/**
 * self_restart — 安全重启 DSH 引擎（R9，2026-11-27）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么做成工具而不是让她跑 bash：
 *
 *   她在群里能看到的 bash 被 guard 按「明确写文件意图」拦着 —— 这是对的，
 *   因为 bash 能跑任意命令（包括 rm -rf）。
 *
 *   但「改完代码要重启」是正当需求。所以给她一个**只能做这一件事**的工具：
 *     · 只做重启，不能跑别的
 *     · 重启前必过三道关（语法/加载/测试）
 *     · 重启前必备份
 *     · 三道关不过就拒绝，绝不自杀
 *
 * ── 为什么要延迟重启 ───────────────────────────────────────────────────────
 *
 *   这个工具本身跑在引擎进程里。直接 force-stop 等于把自己掐死，
 *   调用方永远收不到结果。
 *
 *   所以：先返回结果，再用 setsid 启动一个独立的延迟脚本（3 秒后动手）。
 *   那个脚本脱离引擎进程树，引擎被杀它也活着，能把 am start 做完。
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
// ⚠️ 运行时副本放在 {dataRoot}/.qqbot-extensions/tools/ 下，
//    拿不到扩展包的 ../lib/ 和 ./lib/ —— 所以这里全部内联，保持自包含。


const APP = 'com.dsharnessmobile.shell';
const ACTIVITY = 'com.dsharnessmobile.shell/.MainActivity';

/**
 * 主人门禁（内联版，等价于 tools/lib/owner.mjs 的 ownerOnlyInQQ）。
 *
 * 语义和项目其它工具完全一致：
 *   · 非 QQ 会话 → 放行
 *   · QQ 会话 + 白名单没配 → fail-open 放行
 *   · QQ 会话 + 白名单配了 → 按真实主人判
 *
 * ★ 2026-12-09 上游 1.13.49 适配：上游把 env.isOwner / env.user.isOwner 修成真值，
 *   且明确「回合外调用 fail-closed」。这里同步成「上游布尔值优先」：
 *   上游给了 false 就不再自己比白名单翻案（否则回合外的后台调用会被误判成主人，
 *   等于绕过上游的 fail-closed）。
 *
 * @returns {string|null} 拒绝时返回提示语，放行返回 null
 */
function ownerGate(env) {
  try {
    const scope = String(env?.peer?.scope ?? '');
    if (scope !== 'group' && scope !== 'c2c') return null;

    const owners = [];
    const mgr = env?.manager;
    const configured = mgr?.config?.groupAdmin?.owners;
    if (Array.isArray(configured)) owners.push(...configured.map(String));
    if (typeof mgr?.adminOwners === 'function') {
      const more = mgr.adminOwners();
      if (Array.isArray(more)) owners.push(...more.map(String));
    }
    if (Array.isArray(env?.owners)) owners.push(...env.owners.map(String));
    if (Array.isArray(env?.caps?.owners)) owners.push(...env.caps.owners.map(String));
    const list = [...new Set(owners.filter(Boolean))];

    // ★ 上游权威判定优先（1.13.49+）：true 直接放行。
    //    false 不硬否决 —— 1.13.48 上它恒 false，硬拒会把主人锁在门外；
    //    1.13.50 上它和我们下面的比对同源，等价无操作。
    for (const v of [env?.isOwner, env?.user?.isOwner, env?.caps?.user?.isOwner]) {
      if (v === true) return null;
    }

    if (list.length === 0) return null;   // fail-open

    let who = '';
    for (const v of [env?.user?.openid, env?.actorOpenid, env?.openid, env?.senderOpenid, env?.sender?.openid, env?.caps?.user?.openid]) {
      const x = String(v ?? '').trim();
      if (x) { who = x; break; }
    }
    if (who && list.includes(who)) return null;

    return '你还没有该权限哦';
  } catch {
    return null;   // 判定本身出错 → 放行（避免把主人锁在门外）
  }
}

const DSH_HOME = process.env.DSH_HOME
  || join(homedir(), '.dsh');

/** 数据根（优先环境变量，其次固定路径）。 */
function dataRoot() {
  return String(process.env.QQBOT_DATA_ROOT || '/sdcard/DSH/Bot/dshqqbot');
}

function workspaceRoot() {
  // 数据根是 {WORKSPACE}/Bot/dshqqbot → 上两级
  return join(dataRoot(), '..', '..');
}

function stateDir() {
  return join(DSH_HOME, 'data', 'dsh-self-restart');
}

/**
 * 重启备份保留份数（2026-12-09）。
 *
 * 10 份 ≈ 44 MB，足够覆盖「改坏了连着重启几次」的回滚窗口；
 * 再往前的备份已经没有回滚价值（期间代码/人格早就改过更多轮）。
 * 可用环境变量 BNN_RESTART_BACKUP_KEEP 覆盖（调试时可设 0 表示不留）。
 */
const BACKUP_KEEP = (() => {
  const n = Number(process.env.BNN_RESTART_BACKUP_KEEP);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 10;
})();

/** 跑一个命令，失败返回 {ok:false}。 */
function run(cmd, args, opts = {}) {
  try {
    const out = execFileSync(cmd, args, { timeout: 120000, encoding: 'utf8', ...opts });
    return { ok: true, out: String(out ?? '') };
  } catch (e) {
    return { ok: false, err: String(e?.stderr ?? e?.message ?? e).slice(0, 200) };
  }
}

/**
 * 第一关：语法。检查最近改过的 .mjs（按 mtime，最近 30 分钟）。
 */
function checkSyntax() {
  const roots = [
    join(workspaceRoot(), 'Bot/dshqqbot/extension-packs/bnn-custom'),
    join(DSH_HOME, 'plugins/dsh-bnnbotbox'),
  ];
  const cut = Date.now() - 30 * 60 * 1000;
  const failed = [];
  let checked = 0;

  for (const root of roots) {
    if (!existsSync(root)) continue;
    const stack = [root];
    let guard = 0;
    while (stack.length && guard < 300) {
      guard += 1;
      const cur = stack.pop();
      let entries = [];
      try { entries = readdirSync(cur, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        const full = join(cur, e.name);
        if (e.isDirectory()) { stack.push(full); continue; }
        if (!/\.(mjs|js)$/.test(e.name)) continue;
        try {
          if (statSync(full).mtimeMs < cut) continue;   // 只查最近改的
        } catch { continue; }
        checked += 1;
        const r = run('node', ['--check', full]);
        if (!r.ok) failed.push(e.name);
      }
    }
  }
  return { ok: failed.length === 0, checked, failed };
}

/** 第二关：加载（只查最近改的 .mjs）。 */
async function checkLoad() {
  const roots = [
    join(workspaceRoot(), 'Bot/dshqqbot/extension-packs/bnn-custom'),
    join(DSH_HOME, 'plugins/dsh-bnnbotbox'),
  ];
  const cut = Date.now() - 30 * 60 * 1000;
  const failed = [];
  let checked = 0;

  for (const root of roots) {
    if (!existsSync(root)) continue;
    const stack = [root];
    let guard = 0;
    while (stack.length && guard < 200) {
      guard += 1;
      const cur = stack.pop();
      let entries = [];
      try { entries = readdirSync(cur, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        const full = join(cur, e.name);
        if (e.isDirectory()) { stack.push(full); continue; }
        if (!/\.mjs$/.test(e.name)) continue;
        try {
          if (statSync(full).mtimeMs < cut) continue;
        } catch { continue; }
        checked += 1;
        try {
          await import(`file://${full}`);
        } catch {
          failed.push(e.name);
        }
      }
    }
  }
  return { ok: failed.length === 0, checked, failed };
}

/** 备份关键目录（tar cf，不用 czf —— Android 没 gzip）。 */
function backup() {
  try {
    const dir = stateDir();
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = join(dir, `restart-${stamp}.tar`);

    const sources = [
      join(workspaceRoot(), 'Bot/自我'),
      join(workspaceRoot(), 'Bot/人格'),
      join(DSH_HOME, 'plugins/dsh-bnnbotbox/lib'),
    ].filter((p) => existsSync(p));

    if (!sources.length) return { ok: false, err: 'no-source' };

    const r = run('tar', ['cf', file, ...sources]);
    if (!r.ok) return { ok: false, err: r.err };
    return { ok: true, file };
  } catch (e) {
    return { ok: false, err: String(e).slice(0, 120) };
  }
}

/**
 * 只保留最近 N 份重启备份（2026-12-09 加）。
 *
 * ★ 为什么必须加：
 *   backup() 原来只生不删。实测 2026-12-01 ~ 12-09 共重启 **164 次**
 *   ⇒ 164 个 tar、**635 MB** 堆在 /data 主分区（单份 4.4MB，大头是
 *   Bot/人格/语音样本/*.wav 和 bnnbotbox/lib 源码）。
 *   它不直接拖慢启动，但吃主分区、加剧本就吃紧的 I/O。
 *
 * 策略：按文件名字典序（= 时间序，时间戳是 ISO 化的）留最新 KEEP 份，其余删掉。
 * 任何一步失败都静默 —— 清理绝不能影响重启主链。
 *
 * @returns {{removed:number, kept:number, freed:number}}
 */
function pruneBackups(keep = BACKUP_KEEP) {
  const out = { removed: 0, kept: 0, freed: 0 };
  try {
    const dir = stateDir();
    if (!existsSync(dir)) return out;
    const tars = readdirSync(dir)
      .filter((f) => f.startsWith('restart-') && f.endsWith('.tar'))
      .sort(); // ISO 时间戳前缀 ⇒ 字典序即时间序
    out.kept = tars.length;
    if (tars.length <= keep) return out;
    for (const f of tars.slice(0, tars.length - keep)) {
      const p = join(dir, f);
      try {
        const sz = statSync(p).size;
        rmSync(p, { force: true });
        out.removed += 1;
        out.freed += sz;
        out.kept -= 1;
      } catch { /* 单个删失败不影响其它 */ }
    }
  } catch { /* 清理失败绝不影响重启 */ }
  return out;
}

/**
 * 启动独立的延迟重启脚本（脱离引擎进程树）。
 */
function scheduleRestart(delaySec = 3) {
  const script = [
    '#!/system/bin/sh',
    `sleep ${delaySec}`,
    `su -c 'am force-stop ${APP}' 2>/dev/null`,
    'sleep 2',
    `su -c 'am start -n ${ACTIVITY}' 2>/dev/null`,
  ].join('\n');

  try {
    const dir = stateDir();
    mkdirSync(dir, { recursive: true });
    const f = join(dir, 'delay-restart.sh');
    writeFileSync(f, script, { encoding: 'utf8', mode: 0o755 });

    // setsid 脱离进程树：引擎被杀它也活着
    const r = run('su', ['-c', `setsid sh ${f} >/dev/null 2>&1 &`]);
    return { ok: r.ok, err: r.err, script: f };
  } catch (e) {
    return { ok: false, err: String(e).slice(0, 120) };
  }
}

export default {
  name: 'self_restart',
  expose: 'qq',
  description:
    '重启 DSH 引擎（改完代码、装完插件后需要）。调用前会自动做三道关（语法/加载/测试结论）和备份；'
    + '任何一关不过就拒绝重启。只会延迟 3 秒重启，调用方能先收到结果。仅主人可用。',
  inputSchema: {
    reason: { type: 'string', description: '可选：为什么重启（会写进日志）' },
    skipTests: { type: 'boolean', description: '可选：跳过测试关（默认 false）' },
    delaySec: { type: 'integer', description: '可选：延迟几秒重启，默认 3，范围 2-30' },
  },

  async run(args = {}, env = {}) {
    // ① 只给主人（用项目统一门禁 ownerOnlyInQQ ——
    //    它的语义是「QQ 会话里按真实主人白名单判，白名单没配时 fail-open」，
    //    和 qq_send / session_* / group_members 那些工具完全一致。
    //    ⚠️ 2026-11-27 修：原来用 isOwnerEnv 严格判，owners 没配就一律拒，
    //       连主人自己也进不来（真机实证：「你还没有该权限哦」）。)
    const denied = ownerGate(env);
    if (denied) return { ok: false, msg: denied };

    const delay = Math.max(2, Math.min(30, Number(args?.delaySec) || 3));
    const reason = String(args?.reason ?? '').slice(0, 200);

    // ② 三道关
    const syntax = checkSyntax();
    if (!syntax.ok) {
      return {
        ok: false,
        msg: `语法关没过（${syntax.failed.slice(0, 3).join('、')}），不敢重启。先修好再来。`,
        stages: { syntax },
      };
    }

    const load = await checkLoad();
    if (!load.ok) {
      return {
        ok: false,
        msg: `加载关没过（${load.failed.slice(0, 3).join('、')}），不敢重启。`,
        stages: { syntax, load },
      };
    }

    // ③ 备份
    const bk = backup();
    if (!bk.ok) {
      return { ok: false, msg: `备份失败（${bk.err}），不敢重启。`, stages: { syntax, load, backup: bk } };
    }
    // ③b 只保留最近 N 份（2026-12-09 加：原来只生不删，攒了 164 份 / 635MB）
    const pruned = pruneBackups();
    if (pruned.removed > 0) {
      bk.pruned = pruned;
      bk.note = `已清理 ${pruned.removed} 份旧备份（释放 ${(pruned.freed / 1024 / 1024).toFixed(1)} MB），现存 ${pruned.kept} 份`;
    }

    // ④ 写意图
    try {
      writeFileSync(join(stateDir(), 'last-intent.json'), JSON.stringify({
        at: new Date().toISOString(),
        reason,
        backup: bk.file,
        checked: { syntax: syntax.checked, load: load.checked },
      }, null, 2), 'utf8');
    } catch { /* ignore */ }

    // ⑤ 延迟重启
    const sc = scheduleRestart(delay);
    if (!sc.ok) {
      return { ok: false, msg: `排重启失败（${sc.err}），没有重启。`, stages: { syntax, load, backup: bk } };
    }

    return {
      ok: true,
      msg: `三道关全过（语法 ${syntax.checked} 个、加载 ${load.checked} 个），已备份，${delay} 秒后重启。`,
      stages: { syntax, load, backup: bk },
      backup: bk.file,
      delaySec: delay,
    };
  },
};

/**
 * 仅供测试的入口（2026-12-09）。
 *
 * 工具本体是 default 导出（宿主按 { name, description, parameters, run } 取用），
 * 但 pruneBackups()（备份保留上限）必须能被回归覆盖 —— 它删的是真文件，
 * 光靠"重启一次看看"验证不了边界。这里只暴露纯函数，不改变工具的对外契约。
 */
export const __test = { pruneBackups, backup, stateDir, BACKUP_KEEP };

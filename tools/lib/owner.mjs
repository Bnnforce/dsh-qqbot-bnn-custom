/**
 * owner.mjs — 扩展工具侧的主人判定（共享实现）
 *
 * ★ 2026-12-09 上游 1.13.49/1.13.50 适配：
 *   上游把「主人身份」修成了真的 —— `env.user.isOwner` / `env.isOwner` / `env.owners`
 *   现在由 `record.turnSenderId`（当前回合归属者）算出来，且报文里明确要求：
 *   「依赖过'恒 false'的扩展要跟着改」。
 *
 *   所以判据顺序必须是：**上游给的布尔值优先** → 其次自己比白名单 → 最后才看旧兜底。
 *   原来这里是「先自己比白名单」，在 1.13.50 上虽然结果大多相同，但两套口径
 *   一旦分叉（例如上游 fail-closed 而自己比到旧 senderId）就会互相打架。
 *   另外上游回合外调用是 fail-closed（拿不到发起人就按非主人），我们也跟着同步：
 *   上游明确判了 false 时，不再用「读 manager 配置自己算」翻案。
 *
 * 2026-11-01 审查 P1-1：上游 `dist/channel-tools.js` 组装扩展工具 env 时，`isOwner`/`owners`
 * 取的是 `mgr.config.owners`（QQBot 设置里根本没有这个顶层字段），而真实白名单在
 * `mgr.config.groupAdmin.owners`（settings 文件 `groupAdmin.owners`）。结果：
 * QQ 会话里扩展工具拿到的 `env.user.isOwner` 恒为 false、`env.owners` 恒为空数组，
 * 于是 `ownerOnlyInQQ()` 在「owners 非空但 isOwner=false」分支上把**主人自己**也拒了
 * （qq_send / session_* / sessions_list / sticker_auto / group_members）。
 *
 * 这里统一按**真实位置**取白名单，并补几个可靠判据：
 *   ① `env.manager.groupAdmin.owners`（settings 里的真实配置）；
 *   ② `env.manager.adminOwners()`（session-manager 提供的兼容方法）；
 *   ③ 最后才回落 `env.owners`（上游字段，正常为空）。
 * 发送者 openid 从 `env.user.openid / env.actorOpenid / env.openid / env.senderOpenid` 里取。
 * 白名单确实未加载时保持 fail-open（避免把主人锁在门外，与各工具原注释一致）。
 */

/** 取当前配置里的主人 openid 列表（尽力而为，异常返回空数组）。 */
export function ownersOf(env) {
  const out = [];
  try {
    const mgr = env?.manager;
    const configured = mgr?.config?.groupAdmin?.owners;
    if (Array.isArray(configured)) out.push(...configured.map(String));
    if (typeof mgr?.adminOwners === 'function') {
      const more = mgr.adminOwners();
      if (Array.isArray(more)) out.push(...more.map(String));
    }
    if (Array.isArray(env?.owners)) out.push(...env.owners.map(String));
    if (Array.isArray(env?.caps?.owners)) out.push(...env.caps.owners.map(String));
  } catch { /* 配置读不到就按未加载处理 */ }
  return [...new Set(out.filter(Boolean))];
}

/** 当前调用者 openid（多路兜底）。 */
export function senderOpenidOf(env) {
  try {
    for (const v of [env?.user?.openid, env?.actorOpenid, env?.openid, env?.senderOpenid, env?.sender?.openid, env?.caps?.user?.openid]) {
      const s = String(v ?? '').trim();
      if (s) return s;
    }
  } catch { /* ignore */ }
  return '';
}

/** 当前调用者是不是主人（白名单未加载时返回 false，由调用方决定 fail-open/closed）。 */
export function isOwnerEnv(env) {
  // ① 上游权威判定（1.13.49+）：true 直接放行。
  //    ⚠️ 上游给 false 时**不硬否决**，而是继续走 ② 自己比白名单 ——
  //    原因：1.13.50 里 turnIsOwner 与我们的比对是同源（groupAdmin.owners ∩ turnSenderId），
  //    两者不可能分叉 ⇒ ②在 1.13.50 上是等价无操作；
  //    而在 1.13.48 上 env.isOwner 恒 false（读的是不存在的 config.owners），
  //    硬否决会把主人锁在门外。保留 ② 等于同时兼容两版。
  for (const v of [env?.isOwner, env?.user?.isOwner, env?.caps?.user?.isOwner]) {
    if (v === true) return true;
  }

  // ② 自己比白名单（真实位置 groupAdmin.owners）。
  const owners = ownersOf(env);
  if (owners.length === 0) return false;
  const who = senderOpenidOf(env);
  return who !== '' && owners.includes(who);
}

/**
 * 「QQ 会话里只有主人能调用」的统一门禁：
 *   - 非 QQ 会话（无 peer.scope，例如 web/终端）放行；
 *   - 白名单未加载时 fail-open（保持原行为，避免连锁锁死）；
 *   - 其余按真实主人白名单判定。
 * @returns {null | {ok:false, msg:string}} null = 放行
 */
export function ownerOnlyInQQ(env) {
  const scope = String(env?.peer?.scope ?? '');
  if (scope !== 'group' && scope !== 'c2c') return null;
  if (ownersOf(env).length === 0) return null;
  if (isOwnerEnv(env)) return null;
  return { ok: false, msg: '你还没有该权限哦' };
}

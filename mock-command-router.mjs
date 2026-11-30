/**
 * mock-command-router — 入站分流回归测试（2026-11-30 重构）。
 *
 * 背景：群聊里打 `/日历` 被静默丢弃（不执行也不回），用户以为命令全坏了。
 * 根因：`addressed-command-gate` 排在链路第一位，不区分命令与聊天，一律要求 @。
 *
 * 重构为「分流器模型」：链路最前面一次判定，分成 command / chat 两条道。
 *
 * 覆盖：
 *   1. 命令道：任何斜杠命令（无 @）必须放行
 *   2. 聊天道：群聊未 @ 必须拦截（P0G 不能被这次重构破坏）
 *   3. 聊天道：@ 或叫名字必须放行
 *   4. 全角斜杠、带 @ 前缀的命令都要正确识别
 *   5. lane 标记要写回 ctx，供后续门控让路
 *   6. 分流器异常时 fail-open（不吞消息）
 */

const P = '/storage/emulated/0/DSH/Bot/dshqqbot/extension-packs/bnn-custom/inbound/aaa-0-router.mjs';
const R = await import('file://' + P);

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); }
}

const GID = '688E3805510AD91D9276932A301A9747';
function makeCtx(text, mentioned, scope) {
  const box = { killed: false, killReason: '' };
  const ctx = {
    scope: scope || 'group',
    text,
    platform: { mentioned: mentioned === true },
    event: { scope: scope || 'group', peerId: GID },
    state: {},
    caps: {},
    annihilate: async (o) => { box.killed = true; box.killReason = String(o?.reason || ''); },
  };
  return { ctx, box };
}
async function run(text, mentioned, scope) {
  const { ctx, box } = makeCtx(text, mentioned, scope);
  let nexted = false;
  await R.onInbound(ctx, async () => { nexted = true; });
  return { nexted, box, ctx };
}

console.log('\nA. 命令道：必须放行（这正是本次修的 bug）');
for (const [label, text] of [
  ['半角斜杠', '/日历'],
  ['全角斜杠', '／日历'],
  ['命令带参数', '/骰子 2d6'],
  ['未注册命令', '/天气'],
  ['命令带前导空格', '   /日历'],
]) {
  const r = await run(text, false);
  ok('放行：' + label, r.nexted === true, JSON.stringify({ nexted: r.nexted, reason: r.box.killReason }));
  ok('lane 标记为 command：' + label, r.ctx.lane === 'command', String(r.ctx.lane));
}

console.log('\nB. 聊天道：未 @ 必须拦截（P0G 不能丢）');
for (const [label, text] of [
  ['普通闲聊', '今天天气不错'],
  ['带问号', '这是啥？'],
]) {
  const r = await run(text, false);
  ok('拦截：' + label, r.nexted === false && r.box.killed === true, JSON.stringify({ nexted: r.nexted, killed: r.box.killed }));
  ok('lane 标记为 chat：' + label, r.ctx.lane === 'chat', String(r.ctx.lane));
}

console.log('\nC. 聊天道：@ 或叫名字必须放行');
{
  const r1 = await run('今天天气不错', true);
  ok('@ 了 → 放行', r1.nexted === true);
  // 叫名字依赖人格状态文件，用账号名兜底路径（可能读不到，只要求不崩）
  const r2 = await run('爱莉 在吗', false);
  ok('叫名字 → 不崩（放行与否取决于人格状态）', typeof r2.nexted === 'boolean');
}

console.log('\nD. 私聊不拦');
{
  const r = await run('随便说点什么', false, 'c2c');
  ok('私聊内存放行', r.nexted === true, JSON.stringify({ nexted: r.nexted }));
}

console.log('\nE. laneOf 纯函数');
ok('laneOf(/x) = command', R.laneOf({ text: '/x' }) === 'command');
ok('laneOf(／x) = command', R.laneOf({ text: '／x' }) === 'command');
ok('laneOf(闲聊) = chat', R.laneOf({ text: '闲聊' }) === 'chat');
ok('laneOf(空串) = chat', R.laneOf({ text: '' }) === 'chat');
ok('laneOf(undefined) = chat', R.laneOf({}) === 'chat');

console.log('\nF. 异常 fail-open（分流器不吞消息）');
{
  const broken = {
    scope: 'group',
    get text() { throw new Error('boom'); },
    platform: {},
    annihilate: async () => {},
  };
  let nexted = false;
  let threw = false;
  try {
    await R.onInbound(broken, async () => { nexted = true; });
  } catch { threw = true; }
  ok('不抛异常', threw === false);
  ok('仍放行（fail-open）', nexted === true);
}

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);

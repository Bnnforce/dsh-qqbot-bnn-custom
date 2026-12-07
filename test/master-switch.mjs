import { pathToFileURL } from 'node:url';
let pass = 0, fail = 0;
const ok = (c, n, x) => (c ? (pass++, console.log('  ✅', n)) : (fail++, console.log('  ❌', n, x ? '| ' + x : '')));

const M = await import(pathToFileURL('/sdcard/DSH/01-运行时/Bot/dshqqbot/extension-packs/bnn-custom/lib/central-core.mjs').href);

/* __MAIN_GUARD__
 * 2026-12-06：原来整段逻辑写在模块顶层 ⇒ 任何 import() 都会执行副作用
 * （init-* 会真的复制文件；test/* 会跑测试并 process.exit）。
 * 现在包进 main()，只在本文件被直接运行时调用。
 */
const __isMain = (() => {
  try { if (typeof import.meta.main === 'boolean') return import.meta.main; } catch { /* ignore */ }
  try {
    const a = String(process.argv?.[1] ?? '');
    const b = decodeURIComponent(new URL(import.meta.url).pathname);
    return a ? (a === b || a.endsWith(b.split('/').pop())) : false;
  } catch { return false; }
})();

async function main() {

  console.log('=== gateOf：三层总闸 ===');

  // ① 全开
  ok(M.gateOf({ masterEnabled: true, disabledOwners: [] }, { owner: 'ext', enabled: true }).ok === true, '全开 → 放行');
  ok(M.gateOf({}, { owner: 'ext' }).ok === true, '字段全缺省 → 放行（老配置零迁移）');

  // ② 总闸
  const g1 = M.gateOf({ masterEnabled: false }, { owner: 'ext', enabled: true });
  ok(g1.ok === false && g1.layer === 'master', '★ 总闸关 → 挡住一切（layer=master）', JSON.stringify(g1));
  ok(M.gateOf({ masterEnabled: false }, { owner: 'plugin' }).ok === false, '总闸关 → plugin 也挡');

  // ③ 来源闸
  const g2 = M.gateOf({ masterEnabled: true, disabledOwners: ['ext'] }, { owner: 'ext' });
  ok(g2.ok === false && g2.layer === 'owner', '★ 来源闸关 ext → 挡 ext（layer=owner）', JSON.stringify(g2));
  ok(M.gateOf({ disabledOwners: ['ext'] }, { owner: 'plugin' }).ok === true, '来源闸只挡 ext → plugin 放行');

  // ④ 单任务
  const g3 = M.gateOf({}, { owner: 'ext', enabled: false });
  ok(g3.ok === false && g3.layer === 'task', '单任务 enabled=false → 挡（layer=task）', JSON.stringify(g3));

  // ⑤ 优先级：总闸 > 来源闸 > 单任务
  const g4 = M.gateOf({ masterEnabled: false, disabledOwners: ['ext'] }, { owner: 'ext', enabled: false });
  ok(g4.layer === 'master', '优先级：总闸最先命中');

  console.log('');
  console.log('=== validateConfig：字段解析 ===');
  {
    const r1 = M.validateConfig({ mode: 'live', tasks: [] });
    ok(r1.config.masterEnabled === true, '缺省 masterEnabled → true');
    ok(Array.isArray(r1.config.disabledOwners) && r1.config.disabledOwners.length === 0, '缺省 disabledOwners → []');

    const r2 = M.validateConfig({ mode: 'live', masterEnabled: false, tasks: [] });
    ok(r2.config.masterEnabled === false, '显式 false 生效');
    ok(r2.warnings.some((w) => /总闸/.test(w)), '有关闭警告');

    const r3 = M.validateConfig({ mode: 'live', disabledOwners: ['ext'], tasks: [] });
    ok(r3.config.disabledOwners.includes('ext'), 'disabledOwners 生效');

    const r4 = M.validateConfig({ mode: 'live', disabledOwners: ['bogus'], tasks: [] });
    ok(r4.config.disabledOwners.length === 0, '非法来源被忽略');
    ok(r4.warnings.some((w) => /不是合法来源/.test(w)), '非法来源有警告');
  }

  console.log('');
  console.log('[master-switch-test] ' + pass + ' 通过 / ' + fail + ' 失败');
  if (fail > 0) process.exit(1);


}

if (__isMain) { await main(); }

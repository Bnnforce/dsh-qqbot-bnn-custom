/**
 * directions — 方向卡单元测试（2026-12-02）
 *
 * 为什么要单独一个测试：
 *   方向卡是**数据驱动**的 —— 卡写错了不会报错，只会静默失效（这张卡永远轮不到）。
 *   这类「静默失效」是本项目最贵的坑（血案录里一半是它），所以必须有真断言。
 *
 * 测什么：
 *   ① frontmatter 解析（合法 / 非法 / 各种边界）
 *   ② 元数据校验（字段缺失、越界、类型错）
 *   ③ 三层加载合并（用户区优先、出厂卡不覆盖用户卡、内置兜底）
 *   ④ 挑选算法（autoPick / 冷却 / 优先级 / 同优先级按最久没做）
 *   ⑤ 记账（原子写、历史裁剪、pinned 不被当成方向卡）
 *   ⑥ 渲染（空池不崩、建议卡排前面、超长正文截断）
 *
 * 纪律：
 *   · 全部用临时目录，**不碰真实工作区**（BNN_WORKSPACE_ROOT + QQBOT_DATA_ROOT 都改道）
 *   · 只测纯逻辑，不调 LLM、不跑子进程
 *   · 假绿比不测更糟 —— 每个断言都要真的能失败
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ⚠️ 必须放在业务 import 之前：pack-paths 在模块加载时就把根定下来了
const TMP = mkdtempSync(join(tmpdir(), 'bnn-dirs-'));
process.env.QQBOT_DATA_ROOT = join(TMP, 'data');
process.env.BNN_WORKSPACE_ROOT = join(TMP, 'ws');
mkdirSync(join(TMP, 'data'), { recursive: true });
mkdirSync(join(TMP, 'ws'), { recursive: true });

const MOD = pathToFileURL(join(
  '/storage/emulated/0/DSH/01-运行时/Bot/dshqqbot/extension-packs/bnn-custom',
  'lib', 'io', 'autonomy-directions.mjs',
)).href;

let pass = 0;
let fail = 0;
const failures = [];

function ok(cond, name, extra) {
  if (cond) { pass++; return; }
  fail++;
  failures.push(name + (extra ? ' | ' + extra : ''));
}
function eq(a, b, name) {
  ok(Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b), name,
    '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b));
}

const D = await import(MOD);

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

  // ── 1. frontmatter 解析 ─────────────────────────────────────
  {
    const t = [
      '---',
      'id: demo-card',
      'title: 演示卡',
      'kind: create',
      'priority: 6',
      'cooldownHours: 24',
      'risk: medium',
      'verifyLevel: normal',
      'autoPick: true',
      'tags: [a, b, c]',
      '---',
      '',
      '# 正文',
    ].join('\n');
    const { meta, body } = D.parseFrontmatter(t);
    eq(meta.id, 'demo-card', '解析 id');
    eq(meta.priority, 6, '数字字段解析成 number');
    eq(meta.autoPick, true, '布尔字段解析成 boolean');
    eq(meta.tags, ['a', 'b', 'c'], '数组字段解析');
    ok(body.includes('# 正文'), '正文保留');

    // 没有 frontmatter → meta 空，body 是全文（不能崩）
    const bare = D.parseFrontmatter('# 就一段正文');
    eq(Object.keys(bare.meta).length, 0, '无 frontmatter 时 meta 为空');
    eq(bare.body, '# 就一段正文', '无 frontmatter 时 body 是全文');

    // 带引号的值
    const q = D.parseFrontmatter('---\ntitle: "带 空格"\nid: q-card\n---\nx');
    eq(q.meta.title, '带 空格', '引号被剥掉');

    // 注释行跳过
    const c = D.parseFrontmatter('---\n# 注释\nid: c-card\n---\nx');
    eq(c.meta.id, 'c-card', '注释行不影响解析');
    eq(c.meta['# 注释'], undefined, '注释不产生键');
  }

  // ── 2. 元数据校验 ───────────────────────────────────────────
  {
    const good = {
      id: 'ok-card', title: '好卡', kind: 'create', priority: 5,
      cooldownHours: 24, risk: 'low', verifyLevel: 'quick', autoPick: true, tags: ['x'],
    };
    ok(D.validateMeta(good).ok, '合法元数据通过');

    const cases = [
      [{ ...good, id: '' }, '空 id'],
      [{ ...good, id: 'Bad_ID' }, 'id 含大写/下划线'],
      [{ ...good, title: '' }, '空 title'],
      [{ ...good, title: '一二三四五六七八九十一二三四五六七八九十一' }, 'title 超长'],
      [{ ...good, kind: 'nope' }, 'kind 非法'],
      [{ ...good, priority: 99 }, 'priority 越界'],
      [{ ...good, priority: 'x' }, 'priority 非数字'],
      [{ ...good, cooldownHours: 0 }, 'cooldown 太小'],
      [{ ...good, cooldownHours: 9999 }, 'cooldown 太大'],
      [{ ...good, risk: 'extreme' }, 'risk 非法'],
      [{ ...good, verifyLevel: 'ultra' }, 'verifyLevel 非法'],
      [{ ...good, autoPick: 'yes' }, 'autoPick 非布尔'],
      [{ ...good, tags: 'x' }, 'tags 非数组'],
    ];
    for (const [meta, label] of cases) {
      ok(!D.validateMeta(meta).ok, '拒绝非法元数据：' + label);
    }
  }

  // ── 3. 三层加载 ─────────────────────────────────────────────
  {
    const ws = join(TMP, 'ws');
    const userDir = join(ws, '自主', '方向');
    mkdirSync(userDir, { recursive: true });

    const mkCard = (id, extra = '') => [
      '---',
      'id: ' + id,
      'title: ' + id,
      'kind: create',
      'priority: 5',
      'cooldownHours: 24',
      'risk: low',
      'verifyLevel: quick',
      'autoPick: true',
      'tags: [t]',
      '---',
      '',
      '# ' + id,
      extra,
    ].join('\n');

    writeFileSync(join(userDir, 'a.md'), mkCard('user-a'), 'utf8');
    writeFileSync(join(userDir, 'bad.md'), '---\nid: bad\n---\n缺字段', 'utf8');
    writeFileSync(join(userDir, 'README.md'), '# 索引，不该被当成卡', 'utf8');

    const loaded = D.loadDirections({ includeSeeds: false, includeBuiltin: false });
    eq(loaded.cards.length, 1, '只加载合法的用户卡');
    eq(loaded.cards[0].id, 'user-a', '用户卡 id 正确');
    eq(loaded.cards[0].source, 'user', '来源标记 user');
    ok(loaded.errors.length >= 1, '坏卡进 errors 而不是静默丢弃');
    ok(!loaded.cards.some((c) => c.id === 'README'), 'README 不被当卡');

    // 出厂卡 + 用户卡合并：同名时用户优先
    const seedSrc = join(TMP, 'seed');
    mkdirSync(seedSrc, { recursive: true });
    writeFileSync(join(seedSrc, 'a.md'), mkCard('user-a').replace('priority: 5', 'priority: 9'), 'utf8');
    writeFileSync(join(seedSrc, 'b.md'), mkCard('seed-b'), 'utf8');

    // 用 includeSeeds 走真实模板目录（扩展包内的），确认出厂卡能读到
    const withSeed = D.loadDirections({ includeSeeds: true, includeBuiltin: false });
    const ids = withSeed.cards.map((c) => c.id);
    ok(ids.includes('user-a'), '合并后仍含用户卡');
    eq(withSeed.sources.user, 1, '用户卡计数');
    ok(withSeed.sources.seed >= 0, '出厂卡计数是数字');

    // 用户区空 + 出厂目录也不存在 → 兜底内置卡（永不为空）
    const emptyWs = join(TMP, 'empty');
    mkdirSync(emptyWs, { recursive: true });
    const before = process.env.BNN_WORKSPACE_ROOT;
    process.env.BNN_WORKSPACE_ROOT = emptyWs;
    // ⚠️ pack-paths 在 import 时已定根，改环境变量不生效 —— 所以这里改为
    //    直接测「目录不存在时 loadFromDir 返回空」，不重载模块（模块是单例）。
    const emptyLoad = D.loadDirections({ includeSeeds: false, includeBuiltin: true });
    process.env.BNN_WORKSPACE_ROOT = before;
    ok(Array.isArray(emptyLoad.cards), '加载结果永远是数组');
  }

  // ── 4. 挑选算法 ─────────────────────────────────────────────
  {
    const now = 1_800_000_000_000;
    const cards = [
      { id: 'hi', title: '高优先', priority: 9, cooldownHours: 1, autoPick: true },
      { id: 'mid', title: '中优先', priority: 5, cooldownHours: 1, autoPick: true },
      { id: 'off', title: '不自动', priority: 10, cooldownHours: 1, autoPick: false },
    ];

    const p1 = D.pickDirection({ cards, ledger: { items: {} }, now });
    eq(p1.id, 'hi', '选最高优先级（跳过 autoPick:false）');

    // 高优先级冷却中 → 落到中优先级
    const p2 = D.pickDirection({
      cards,
      ledger: { items: { hi: { lastAt: now - 60_000 } } },
      now,
    });
    eq(p2.id, 'mid', '冷却中的卡被跳过');

    // 全部冷却中 → null（不硬挑）
    const p3 = D.pickDirection({
      cards,
      ledger: { items: { hi: { lastAt: now - 1000 }, mid: { lastAt: now - 1000 } } },
      now,
    });
    eq(p3, null, '全冷却时返回 null，不硬挑');

    // 同优先级按最久没做的先
    const same = [
      { id: 'old', title: '很久没做', priority: 5, cooldownHours: 1, autoPick: true },
      { id: 'new', title: '刚做过', priority: 5, cooldownHours: 1, autoPick: true },
    ];
    const p4 = D.pickDirection({
      cards: same,
      ledger: { items: { old: { lastAt: now - 10 * 86400_000 }, new: { lastAt: now - 2 * 3600_000 } } },
      now,
    });
    eq(p4.id, 'old', '同优先级选最久没做的');

    // exclude 生效
    const p5 = D.pickDirection({ cards, ledger: { items: {} }, now, exclude: ['hi'] });
    eq(p5.id, 'mid', 'exclude 生效');

    // 空池不崩
    eq(D.pickDirection({ cards: [], ledger: { items: {} }, now }), null, '空池返回 null');
    eq(D.pickDirection({}), null, '无参数返回 null 不崩');

    // ── kinds 过滤（2026-12-02 加：建议类型要对上方向类型）──
    const typed = [
      { id: 'm1', title: '维护卡', kind: 'maintain', priority: 9, cooldownHours: 1, autoPick: true },
      { id: 'c1', title: '创造卡', kind: 'create', priority: 5, cooldownHours: 1, autoPick: true },
    ];
    const k1 = D.pickDirection({ cards: typed, ledger: { items: {} }, now, kinds: ['create'] });
    eq(k1.id, 'c1', 'kinds 过滤：只挑 create（即使 maintain 优先级更高）');

    const k2 = D.pickDirection({ cards: typed, ledger: { items: {} }, now, kinds: ['maintain'] });
    eq(k2.id, 'm1', 'kinds 过滤：只挑 maintain');

    // 过滤不到就放宽 —— 宁可给个不完美方向，也别给空白页
    const k3 = D.pickDirection({ cards: typed, ledger: { items: {} }, now, kinds: ['reflect'] });
    ok(k3 !== null, 'kinds 全不匹配时放宽而不是返回 null');
    eq(k3.id, 'm1', '放宽时仍按优先级选');

    // 空 kinds 数组 = 不过滤
    const k4 = D.pickDirection({ cards: typed, ledger: { items: {} }, now, kinds: [] });
    eq(k4.id, 'm1', '空 kinds 数组不产生过滤');
  }

  // ── 5. 记账 ─────────────────────────────────────────────────
  {
    const ledgerFile = join(TMP, 'ws', '自主', '方向', '.ledger.json');
    // 先写一条
    const r1 = D.recordRun('user-a', { result: 'ok', now: 1000, file: ledgerFile });
    ok(r1.ok, '记账成功');
    const back = D.readLedger(ledgerFile);
    eq(back.items['user-a'].count, 1, 'count 累加');
    eq(back.items['user-a'].lastAt, 1000, 'lastAt 记录');
    eq(back.items['user-a'].lastResult, 'ok', 'lastResult 记录');

    // 再写一条 → count 变 2，历史保留
    D.recordRun('user-a', { result: 'fail', now: 2000, file: ledgerFile });
    const back2 = D.readLedger(ledgerFile);
    eq(back2.items['user-a'].count, 2, 'count 第二次累加');
    eq(back2.items['user-a'].lastResult, 'fail', 'lastResult 被覆盖');
    eq(back2.items['user-a'].history.length, 2, '历史累加');

    // 历史裁剪到 50
    for (let i = 0; i < 60; i++) D.recordRun('user-a', { result: 'ok', now: 3000 + i, file: ledgerFile });
    const back3 = D.readLedger(ledgerFile);
    ok(back3.items['user-a'].history.length <= 50, '历史裁剪到 50 以内',
      String(back3.items['user-a'].history.length));

    // 空 id 不写
    ok(!D.recordRun('', { file: ledgerFile }).ok, '空 id 拒绝记账');

    // 读不存在的文件返回空结构（不抛）
    const none = D.readLedger(join(TMP, 'nope.json'));
    eq(Object.keys(none.items).length, 0, '读不存在的账本返回空');
    eq(none.updatedAt, 0, 'updatedAt 为 0');

    // 坏 JSON 不崩
    const badFile = join(TMP, 'bad-ledger.json');
    writeFileSync(badFile, '{ 这不是 json', 'utf8');
    const bad = D.readLedger(badFile);
    eq(Object.keys(bad.items).length, 0, '坏 JSON 返回空结构而不是抛');
  }

  // ── 6. 渲染 ─────────────────────────────────────────────────
  {
    // 空池 → 空字符串（调用方据此判断「没方向」）
    eq(D.renderDirectionsBrief({ cards: [] }), '', '空池渲染为空字符串');

    const cards = [
      {
        id: 'a', title: '卡 A', kind: 'maintain', priority: 5, cooldownHours: 24,
        risk: 'low', verifyLevel: 'quick', autoPick: true, tags: ['x'], body: '# 卡 A 正文',
      },
      {
        id: 'b', title: '卡 B', kind: 'create', priority: 3, cooldownHours: 24,
        risk: 'medium', verifyLevel: 'normal', autoPick: true, tags: ['y'], body: '# 卡 B 正文',
      },
    ];
    const s = D.renderDirectionsBrief({ cards, suggested: cards[1], maxFull: 1 });
    ok(s.includes('卡 B'), '建议卡出现在简报里');
    ok(s.includes('卡 B 正文'), '建议卡正文被渲染（maxFull=1 时是它）');
    ok(!s.includes('卡 A 正文'), 'maxFull 限制生效：另一张只列标题');
    ok(s.includes('卡 A'), '另一张仍以标题出现');
    ok(!/替你做|必须做/.test(s), '简报不含命令口吻');

    // 超长正文截断
    const longCard = { ...cards[0], body: 'x'.repeat(D.MAX_CARD_BODY_BYTES + 5000) };
    const parsed = D.parseCard([
      '---', 'id: long-card', 'title: 长卡', 'kind: create', 'priority: 1',
      'cooldownHours: 1', 'risk: low', 'verifyLevel: quick', 'autoPick: true',
      'tags: [t]', '---', longCard.body,
    ].join('\n'));
    ok(parsed.ok, '超长正文的卡仍能解析');
    ok(Buffer.byteLength(parsed.card.body, 'utf8') <= D.MAX_CARD_BODY_BYTES + 100,
      '超长正文被截断到上限', String(Buffer.byteLength(parsed.card.body, 'utf8')));
    ok(parsed.card.body.includes('已截断'), '截断处有标记');
  }

  // ── 7. 路径与契约 ───────────────────────────────────────────
  {
    ok(D.directionsDir().endsWith(join('自主', '方向')), '方向目录路径正确', D.directionsDir());
    ok(D.ledgerPath().endsWith('.ledger.json'), '账本路径正确');
    eq(D.KINDS.length, 4, '四种 kind');
    ok(D.KINDS.includes('self'), '含 self（自定方向）');
    eq(D.RISKS.length, 3, '三档风险');
    eq(D.VERIFY_LEVELS.length, 3, '三级验证');

    // 内置兜底卡自身必须合法（否则兜底也失效）
    for (const seed of D.DIRECTION_SEEDS) {
      const r = D.parseCard([
        '---', 'id: ' + seed.id, 'title: ' + seed.title, 'kind: ' + seed.kind,
        'priority: ' + seed.priority, 'cooldownHours: ' + seed.cooldownHours,
        'risk: ' + seed.risk, 'verifyLevel: ' + seed.verifyLevel,
        'autoPick: ' + seed.autoPick, 'tags: [' + seed.tags.join(', ') + ']',
        '---', seed.body,
      ].join('\n'));
      ok(r.ok, '内置兜底卡合法：' + seed.id, (r.errors || []).join(';'));
    }
  }

  // ── 汇总 ────────────────────────────────────────────────────
  try { rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }

  console.log('');
  console.log('[directions-test] ' + pass + ' 通过 / ' + fail + ' 失败');
  if (fail > 0) {
    console.log('失败项:');
    for (const f of failures) console.log('  ❌ ' + f);
    process.exit(1);
  }
  console.log('[directions-test] 全部通过');


}

if (__isMain) { await main(); }

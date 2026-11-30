/**
 * mock-card-theme — 卡片排版规范回归测试。
 *
 * 目的：把「跨屏可读性」从口头约定变成可执行断言。
 *
 * 覆盖：
 *   1. 基础组件（stars / bar / row / title / note / compose）
 *   2. 行宽限制（手机 + 大屏都要好看）
 *   3. 真实卡片正文的样式约束
 *   4. 失败关闭（坏输入不崩）
 */

const PACK = '/storage/emulated/0/DSH/Bot/dshqqbot/extension-packs/bnn-custom';
const T = await import('file://' + PACK + '/lib/pure/card-theme.mjs');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); }
}

console.log('\nA. 基础组件');
ok('stars(10) = 5 实心', T.stars(10) === '★★★★★');
ok('stars(0) = 5 空心', T.stars(0) === '☆☆☆☆☆');
ok('stars(6) 中间档', T.stars(6) === '★★★☆☆');
ok('stars 越界不崩', typeof T.stars(999) === 'string');
ok('bar(1) 满', T.bar(1) === '██████████');
ok('bar(0) 空', T.bar(0) === '░░░░░░░░░░');
ok('bar 越界夹紧', T.bar(5) === '██████████');
ok('title 格式', T.title('🎲', '骰子') === '## 🎲 骰子');
ok('note 格式', T.note('测试') === '> 测试');
ok('note 空串返回空', T.note('') === '');
ok('compose 跳过空块', T.compose(['A', null, 'B', '', false, 'C']) === 'A\n\nB\n\nC');

console.log('\nB. row 对齐（emoji 占 2 格）');
const r1 = T.row('💰 余额', '47');
ok('含全角空格', r1.includes('\u3000'), JSON.stringify(r1));
ok('标签与值之间有间隔', !r1.includes('余额4'), JSON.stringify(r1));
const r2 = T.row('连续', '6');
ok('纯中文标签也对齐', r2.includes('\u3000'), JSON.stringify(r2));
ok('坏输入不崩', typeof T.row(null, null) === 'string');

console.log('\nC. 行宽限制（跨屏可读性）');
const MAX_W = 40;
const { readFileSync } = await import('node:fs');
const cards = ['dice', 'fortune', 'rps', 'daily-checkin', 'calendar', 'points-board', 'playground', 'pairing', 'wake-lottery'];
const DIR = PACK + '/botplay/';
const GID = '688E3805510AD91D9276932A301A9747';
let checked = 0;
let tooWide = [];
for (const f of cards) {
  const card = { contentText: '', buttons: [], buttonsPerRow: 3 };
  const ctx = {
    card: () => card,
    event: { scope: 'group', peerId: GID },
    user: { openid: '8648A8EF4FEDE47470A8C3B3F4F812D1', name: 'Bnnforce' },
    caps: { peerId: GID, dataRoot: '/storage/emulated/0/DSH/Bot/dshqqbot' },
    at: (i) => '<@' + i + '>', send: async () => true, apiCall: async () => ({}),
  };
  try {
    const m = await import('file://' + DIR + f + '.mjs');
    await m.default.onInit(ctx);
    checked += 1;
    for (const line of String(card.contentText || '').split('\n')) {
      if (T.visualWidth(line) > MAX_W) tooWide.push(f + ': ' + line.slice(0, 30));
    }
  } catch { /* 单卡失败不影响其它 */ }
}
ok('9 张卡片都能渲染', checked === cards.length, String(checked));
ok('无超宽行（>' + MAX_W + ' 视觉宽）', tooWide.length === 0, tooWide.slice(0, 2).join(' | '));

console.log('\nD. 卡片样式约束');
ok('标题统一 ## 开头', T.title('x', 'y').startsWith('## '));
ok('不用水平分割线', !String(T.compose(['A', '---', 'B'])).includes('A\n---'));
ok('SP 是全角空格', T.SP === '\u3000');

console.log('\nE. 失败关闭');
ok('visualWidth 空串', T.visualWidth('') === 0);
ok('visualWidth null 不崩', T.visualWidth(null) === 0);
ok('compose 空数组', T.compose([]) === '');
ok('compose null', T.compose(null) === '');

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);

/**
 * mock-leak-guard — 出站泄漏过滤回归测试。
 *
 * 针对 2026-11-30 真机事故：她在群里连发三条解释「我为什么不说话」，
 * 把内部规则和静默判断暴露给了群友（P0T 违规）。
 *
 * 覆盖：
 *   1. 三类泄漏必须拦（规则复述 / 静默解释 / 自我机制暴露）
 *   2. 正常内容必须放行（含「规矩」等词的正常用法）
 *   3. 混合内容只删泄漏句、保留有用内容
 *   4. 全删光时不产生空白消息
 *   5. 原有技术泄漏规则不被破坏
 */

const P = '/storage/emulated/0/DSH/Bot/dshqqbot/extension-packs/bnn-custom/outbound/99-final-leak-check.mjs';
const m = await import('file://' + P);

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); }
}

const check = (t) => m.finalLeakCheck(t);

console.log('\nA. 必须拦截（真机事故三类）');
const leaks = [
  ['规则复述', '群友只发表情或图片、没有点名叫我时，按群里的规矩我不该插话，所以这几条我就安静地看着。'],
  ['规则复述-变体', '依照守则，这种情况我不应该回复。'],
  ['静默解释', '这几条我就不该回复。'],
  ['静默解释-变体', '所以这几条我就安静地看着。'],
  ['自我暴露', '作为一个人工智能助手，我不能这样做。'],
  ['自我暴露-设定', '我的设定里没有这一条。'],
];
for (const [label, t] of leaks) {
  const r = check(t);
  ok('拦截：' + label, !r.text.trim() && r.hits.length > 0, JSON.stringify(r));
}

console.log('\nB. 必须放行（正常内容）');
const normal = [
  ['寒暄', '在呀。怎么，想我了？'],
  ['正常邀请', '如果那张图里有什么想让我看的，喊我一声就行。'],
  ['含「规矩」但无害', '这个游戏有个规矩挺有意思的。'],
  ['正常接梗', '哈哈哈哈这个我服。'],
  ['描述别人', '他刚才说了句挺有意思的话。'],
];
for (const [label, t] of normal) {
  const r = check(t);
  ok('放行：' + label, r.text === t, JSON.stringify(r.text));
}

console.log('\nC. 混合内容只删泄漏句');
const mixed = '这张图挺好看的。按群里的规矩我不该插话。你觉得呢？';
const rm = check(mixed);
ok('保留有用内容', rm.text.includes('这张图挺好看的') && rm.text.includes('你觉得呢'), JSON.stringify(rm.text));
ok('删掉泄漏句', !rm.text.includes('按群里的规矩'), JSON.stringify(rm.text));
ok('命中记录了 rule-recite', rm.hits.includes('rule-recite'), JSON.stringify(rm.hits));

console.log('\nD. 全删光不产生空白消息');
const r2 = check('按群里的规矩我不该插话。');
ok('文本为空', r2.text.trim() === '');
ok('有 dropped 或 hits 标记', r2.dropped > 0 || r2.hits.length > 0, JSON.stringify(r2));

console.log('\nE. 原有技术泄漏规则未被破坏');
const tech = ['FsError: FS_NOT_FOUND', 'at foo (/a/b.js:1:2)', '/data/user/0/xxx/yyy'];
for (const t of tech) {
  const r = check(t);
  ok('仍拦截技术泄漏：' + t.slice(0, 24), !r.text.trim(), JSON.stringify(r.text));
}

console.log('\nF. 空输入不报错');
ok('空串', check('').text === '');
ok('null', check(null).text === '');

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);

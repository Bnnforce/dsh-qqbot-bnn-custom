/**
 * 99-final-leak-check — 出站最后一道闸：统一拦截「不该给群友看的东西」
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么要有这一层（而不是继续加专用 hook）
 *
 *   出站链已经有 11 个 hook，其中两个是"专门清某类泄漏"：
 *     · 40-strip-tool-leaks   → 清「使用 text_break」这类工具名残渣
 *     · 42-strip-error-leaks  → 清 FsError / 错误码 / 堆栈
 *
 *   问题是：**每出现一种新泄漏，就要新建一个 hook**。而泄漏形态是长尾的：
 *     · 绝对路径泄漏   /data/user/0/.../profiles/web/node_modules/...
 *     · 内部文件名     outbound/42-strip-error-leaks.mjs
 *     · 工具原始报错   ❌ 工具 web_fetch 执行失败 ToolTimeoutError: TOOL_TIMEOUT
 *     · 内部标识符     im-qqbot-2 / caps.appendWake / ctx.rewrite
 *
 *   所以加这**最后一道**：清单集中在一个地方，以后发现新形态就加一条规则，
 *   不再散着加 hook。
 *
 * ── 设计原则（重要，别改成激进过滤）────────────────────────────────────────
 *
 *   ① **只删"整行/整块明显是内部信息"的**，不删正文里正常提到相关词的句子
 *   ② **不确定就留**：宁可漏一条，也不要把正常回复砍掉
 *   ③ 清理后为空 → annihilate（不发空白消息）
 *   ④ 本 hook 自己出错 → 一律放行（绝不因为过滤逻辑 bug 导致所有消息发不出）
 *
 * ── 出口位置 ──────────────────────────────────────────────────────────────
 *
 *   文件名 `99-` 保证**最后执行**（上游按文件名升序装载）。
 *   前面的 hook 可以随意改写正文，这里是最终检查。
 * ═══════════════════════════════════════════════════════════════════════════
 */
export const name = 'final-leak-check';

/**
 * 规则表：每条 { id, test, kind, why }
 *
 * kind = 'line'  → 只删命中的那一行
 * kind = 'inline' → 只删命中的片段（用于行内路径）
 *
 * ⚠️ 加规则前先问：会不会误杀正常句子？拿不准就加 kind='line'（更保守）。
 */
const RULES = [
  // ── 错误与异常 ──────────────────────────────────────────────────────────
  {
    id: 'error-class',
    kind: 'line',
    // FsError: / TypeError: / XXXException:
    test: (l) => /^[A-Z][A-Za-z0-9_]*(?:Error|Exception)\s*:/.test(l),
    why: '异常类名 + 冒号',
  },
  {
    id: 'error-code',
    kind: 'line',
    test: (l) =>
      /\b(?:FS_NOT_FOUND|ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|ENOSPC|EMFILE|ERR_MODULE_NOT_FOUND|TOOL_TIMEOUT|ABORT_ERR)\b/.test(l),
    why: '裸系统错误码',
  },
  {
    id: 'stack-line',
    kind: 'line',
    test: (l) => /^\s*at\s+.+\(.+:\d+:\d+\)\s*$/.test(l) || /^node:internal\//.test(l),
    why: '堆栈行 / node 内部路径',
  },
  {
    id: 'tool-fail-banner',
    kind: 'line',
    // ❌ 工具 web_fetch 执行失败 ToolTimeoutError: TOOL_TIMEOUT
    test: (l) => /^❌?\s*工具\s+\S+\s+执行失败/.test(l),
    why: '工具失败横幅',
  },

  // ── 内部路径与标识 ──────────────────────────────────────────────────────
  {
    id: 'abs-path',
    kind: 'line',
    // 整行就是一个 /data/... 或 /storage/... 路径（正文里提到"看那个文件"不算）
    test: (l) => /^(?:\/data|\/storage|\/sdcard|\/system|\/apex)\/\S+$/.test(l),
    why: '绝对路径独占一行',
  },
  {
    id: 'node-modules-path',
    kind: 'inline',
    test: (s) => s.replace(/\/[^\s]*node_modules\/[^\s]*/g, ''),
    why: '行内 node_modules 路径',
  },
  {
    id: 'ext-file-path',
    kind: 'line',
    // outbound/42-strip-error-leaks.mjs 这种内部文件名独占一行
    test: (l) =>
      /^(?:outbound|inbound|hooks|tools|commands|botplay|lib)\/[\w.-]+\.(?:mjs|js|json)$/.test(l),
    why: '内部扩展文件名',
  },
  {
    id: 'internal-ident',
    kind: 'line',
    // im-qqbot-2 / caps.appendWake / ctx.rewrite / ctx.send
    test: (l) => /^(?:im-qqbot[\w-]*|caps\.[a-zA-Z]+|ctx\.[a-zA-Z]+)$/.test(l),
    why: '内部标识符独占一行',
  },

  // ── 2026-11-30 新增：规则复述与静默判断外泄（P0T 违规）──────────────
  //
  //   真机事故：群友连发几张图没点名，她在群里连发三条：
  //     「群友只发表情或图片、没有点名叫我时，按群里的规矩我不该插话，
  //       所以这几条我就安静地看着。」
  //     「如果那张图里有什么想让我看的，喊我一声就行。」
  //
  //   把内心判断流程说了出来，群友一眼看出"她被规则管着"，人格当场破掉。
  //   P0T 明文禁止（不输出思考过程/静默判断），但那是软约束，模型偶尔会飘，
  //   所以出站必须有硬闸兜底。
  //
  //   kind='sentence'：按句切分后逐句判，命中只删那一句，保留其余内容。
  //   （不能整条丢——那句话可能和有用信息混在一个气泡里。）
  {
    id: 'rule-recite',
    kind: 'sentence',
    test: (s) =>
      /按.{0,8}(规矩|规则|守则|设定|要求|指示)/.test(s) ||
      /(依照|根据|按照).{0,8}(规矩|规则|守则|设定)/.test(s),
    why: '复述内部规则',
  },
  {
    id: 'silence-explain',
    kind: 'sentence',
    test: (s) =>
      /我(就)?(不该|不应该|不能|不便|不好)(插话|说话|回复|开口|接话|出现|打扰)/.test(s) ||
      /我(就)?不该(回复|说话|出声)/.test(s) ||
      /所以(这|那)?(几)?(条|句)?我就(安静|默默|静静)/.test(s) ||
      /我就(安静|默默|静静)地?(看着|待着|旁观)/.test(s),
    why: '解释自己为何沉默',
  },
  // ★★ 2026-12-07 新增（真机事故）：上面的 silence-explain 只认「我不该说话 / 我就安静看着」
  //   这类**自述式**说法。但实测她在群里发的是：
  //     「没 @ 我，没叫我名字，是他自己在气头上的话。不动，也不记。」
  //   —— 一句都不匹配：没有「我不该」，也没有「我就安静」，
  //   用的是「不动」「也不记」这种**决策结论式**说法。
  //   本质一样：把「我要不要说话」的判断过程直接说给群里听，人格当场破掉。
  //   补一条覆盖「判定条件 + 决策动作」的组合式表达。
  {
    id: 'silence-decision',
    // ⚠️ 必须 kind='line' 不能用 'sentence'：
    //   真机原句是「没 @ 我，…是他自己在气头上的话。不动，也不记。」
    //   —— 依据在前一句、动作在后一句，按句切开后两边各自都不完整，
    //   组合判据永远不成立（实测踩到）。整行判才能同时看到两半。
    kind: 'line',
    test: (s) => {
      const str = String(s).trim();
      // ① 出现「判定依据」类措辞。注意真机原句是「没 @ 我，没叫我名字」
      //    —— @ 两侧有空格、「叫」后面还跟了「我名字」，所以不能写死相邻关系。
      const hasReason =
        /(没|没有|未)\s*[@＠]\s*我?/.test(str) ||
        /(没|没有|未)(叫|点|提|找)我/.test(str) ||
        /(没|没有|未)(叫|喊|点)\S{0,4}(我|名字)/.test(str) ||
        /不是(在)?(对|跟|和)我说/.test(str) ||
        /(他|她|人家)(自己)?\S{0,3}(气头上|嘀咕|吐槽|自言自语)/.test(str);
      // ② 出现「决策动作」类措辞。放宽分隔符：原句是「…的话。不动，也不记。」
      //    句号后直接接「不动」，且「也不记」中间有逗号。
      const hasAction =
        /(^|[，,。；;！!？?\s])(不动|不接|不回|不理|不插|不记|不吭声|先看着|先不|这轮先不)/.test(str) ||
        /(也|就|先)\s*(不动|不接|不回|不理|不记|不出声|看着)/.test(str);
      return hasReason && hasAction;
    },
    why: '把「要不要说话」的判断结论说出来',
  },
  {
    id: 'meta-obedience',
    kind: 'sentence',
    test: (s) =>
      /(我的|按我的)(设定|配置|规则|人格卡)/.test(s) ||
      /^(作为|身为)(一个)?(bot|机器人|助手|AI|人工智能|语言模型)/i.test(String(s).trim()),
    why: '自我机制暴露',
  },
  // ★★ 2026-12-07 新增（真机事故，主人连发三张截图）：
  //   她把自己的**内部机制**直接说给群里听。三种实测形态：
  //     ①「它有个上下文被压缩了，不知道上下文停到这里的东西了」
  //        —— 无上下文模式每轮压缩历史，她把这件基础设施的事说出来了
  //     ②「关于「群聊」：这段话是上一位群友说的，跟你自己无关。你正在群聊里…」
  //        —— 把 system-reminder 的注入文案当成自己的话复述
  //     ③「回复流程」だった / 「(^_^)…(^_^) 没绷住」
  //        —— 思维链残片混进正文
  //
  //   本质都是「把不该给群友看的东西说出来」，跟 silence-explain 同类，
  //   但**内容域不同**（那些是"要不要说话"，这些是"我的内部状态"），
  //   所以单独一条规则，别往 silence-explain 里塞（否则两个域的判据互相污染）。
  {
    id: 'internal-mechanism',
    kind: 'line',
    test: (s) => {
      const str = String(s).trim();
      // ① 上下文/历史压缩类自述
      if (/上下文(已经|被|已)?(压缩|丢失|截断|截掉)/.test(str)) return true;
      if (/(历史|记录)(已经|被|已)?(压缩|清空|丢掉|省略)/.test(str)) return true;
      if (/不知道.{0,6}(上下文|历史).{0,6}(停|断|到哪)/.test(str)) return true;
      if (/已省略\s*\d+\s*条/.test(str)) return true;
      // ② 把注入指令当正文复述（system-reminder 的措辞）
      if (/这段话是(上一位|前面|刚才|别人)/.test(str)) return true;
      if (/跟你自己无关/.test(str)) return true;
      if (/你(现在)?正在群聊里/.test(str)) return true;
      if (/^(关于|有关于)\s*[「『"]/.test(str) && /[:：]/.test(str)) return true;
      // ③ 思维链残片
      if (/回复流程/.test(str)) return true;
      if (/^(思考|推理|分析)(过程)?\s*[:：]/.test(str)) return true;
      return false;
    },
    why: '把内部机制/注入文案/思维链说给群友',
  },
];

/**
 * 对一行应用所有规则。
 * @returns {{ drop: boolean, replaced: string, hits: string[] }}
 */
export function processLine(line) {
  const raw = String(line ?? '');
  let t = raw.trim();
  if (!t) return { drop: false, replaced: raw, hits: [] };

  // 去掉 markdown 包装再判（真机踩过：`FsError: FS_NOT_FOUND` 带反引号）
  const unwrapped = t
    .replace(/^`{1,3}\s*/, '')
    .replace(/\s*`{1,3}$/, '')
    .replace(/^\*\*\s*/, '')
    .replace(/\s*\*\*$/, '')
    .replace(/^>\s*/, '')
    .trim();

  const hits = [];
  for (const rule of RULES) {
    if (rule.kind === 'line' && rule.test(unwrapped)) {
      hits.push(rule.id);
    }
  }
  if (hits.length) return { drop: true, replaced: '', hits };

  // inline 规则：不删整行，只替换片段
  let out = raw;
  for (const rule of RULES) {
    if (rule.kind !== 'inline') continue;
    const next = rule.test(out);
    if (typeof next === 'string' && next !== out) {
      out = next;
      hits.push(rule.id);
    }
  }
  // sentence 规则（2026-11-30）：按句切，命中只删该句，保留其余
  if (out) {
    const parts = out.split(/(?<=[。！？!?])/).filter((x) => x.length >= 0);
    // ⚠️ 不能要求 parts.length > 1：整行就是一句泄漏时（最常见的情况）
    //    parts.length === 1，那样永远不会被检查 —— 真机事故就是这种单句形态。
    if (parts.length >= 1) {
      const kept = [];
      let sentenceDropped = false;
      for (const seg of parts) {
        let kill = false;
        for (const rule of RULES) {
          if (rule.kind !== 'sentence') continue;
          try {
            if (rule.test(seg)) { kill = true; hits.push(rule.id); break; }
          } catch { /* 单条规则异常不影响其它 */ }
        }
        if (kill) sentenceDropped = true;
        else kept.push(seg);
      }
      if (sentenceDropped) {
        const rebuilt = kept.join('').trim();
        // 删完只剩空白/标点 → 整行丢弃（避免发出去一个空气泡）
        if (!/[\u4e00-\u9fa5A-Za-z0-9]/.test(rebuilt)) return { drop: true, replaced: '', hits };
        out = rebuilt;
      }
    }
  }

  return { drop: false, replaced: out, hits };
}

/**
 * 清理整段正文。
 * @returns {{ text: string, dropped: number, hits: string[] }}
 */
export function finalLeakCheck(text) {
  const raw = String(text ?? '');
  if (!raw) return { text: raw, dropped: 0, hits: [] };

  const out = [];
  let dropped = 0;
  const allHits = new Set();

  for (const line of raw.split('\n')) {
    const r = processLine(line);
    if (r.drop) {
      dropped += 1;
      r.hits.forEach((h) => allHits.add(h));
      continue;
    }
    if (r.hits.length) r.hits.forEach((h) => allHits.add(h));
    out.push(r.replaced);
  }

  const cleaned = out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\s+|\s+$/g, '');
  return { text: cleaned, dropped, hits: [...allHits] };
}

export default async function onOutbound(ctx, next) {
  try {
    const rawIn = String(ctx?.text ?? '');
    if (!rawIn) return next();

    const { text, dropped, hits } = finalLeakCheck(rawIn);
    if (!dropped && !hits.length) return next();

    // 全删光 ⇒ 不发（避免群里收到空白）
    if (!text.trim()) {
      try { ctx.annihilate?.(`正文全是内部信息（${hits.join(',')}），已拦截`); } catch { /* ignore */ }
      return;
    }

    try { ctx.rewrite?.(text); } catch { /* ignore */ }
    try { ctx.note?.(`final-leak-check: 拦截 ${hits.join(',')}`); } catch { /* ignore */ }
    return next();
  } catch {
    // 过滤逻辑自己出错 ⇒ 一律放行，绝不让所有消息发不出去
    return next();
  }
}

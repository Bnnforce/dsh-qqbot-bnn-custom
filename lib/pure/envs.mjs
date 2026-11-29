/**
 * pure/envs — 从 ctx / env 里取常用字段的小工具（2026-11-26）
 *
 * 为什么单独一个文件：
 *   原来 dataRootOf 在 14 个文件里各写一遍（2026-11-26 审查实测）。
 *   其中 8 处语义完全相同（dataRoot || caps.dataRoot || ''），合并到这里。
 *   剩下语义不同的（回落 cwd 的、还查 caps.paths 的）保留原样。
 */

/**
 * 从 ctx 或 env 里取 QQ 数据根（拿不到返回空串）。
 *
 * 优先级与原各处实现完全一致：
 *   env.dataRoot > env.caps.dataRoot > ''
 *
 * @param {any} x ctx 或 env（hook 拿 env、命令拿 ctx，两者都认）
 * @returns {string}
 */
export function dataRootOf(x) {
  return String(x?.dataRoot || x?.caps?.dataRoot || '').trim();
}

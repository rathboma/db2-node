/**
 * `execute(sql, options)` and `execute(sql, values, options)`: split the
 * optional arguments.
 */
export function executeArgs<O extends object>(
  second: readonly unknown[] | O | undefined,
  third: O | undefined,
): [readonly unknown[], O] {
  if (Array.isArray(second)) return [second, third ?? ({} as O)]
  if (third !== undefined) throw new TypeError('parameter values must be an array')
  return [[], (second as O | undefined) ?? ({} as O)]
}

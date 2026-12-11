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

/** The arguments after `sql`: optional parameter values, then options. */
export type QueryArgs<O> = [options?: O] | [values: readonly unknown[], options?: O]

/** QueryArgs where the options must be given (to pick a row mode). */
export type QueryArgsWith<O> = [options: O] | [values: readonly unknown[], options: O]

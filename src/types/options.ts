/**
 * How column values map to JavaScript. Defaults keep every value exact:
 * BIGINT, DECIMAL and DECFLOAT come back as strings, dates and times as
 * strings (Db2 timestamps have up to 12 fractional digits, `Date` has 3).
 */
export interface TypeOptions {
  /** BIGINT as a decimal `string` (default), a `bigint`, or a `number` (may lose precision). */
  bigint: 'string' | 'bigint' | 'number'
  /** DECIMAL, NUMERIC and DECFLOAT as an exact `string` (default) or a `number`. */
  decimal: 'string' | 'number'
  /**
   * DATE, TIME and TIMESTAMP as `string` (default) or `date`. Strings use the
   * SQL form (`2024-02-29`, `13:45:30`, `2024-02-29 13:45:30.123456`).
   * With `date`, DATE and TIMESTAMP become a `Date` in the process's local
   * time zone (Db2 values carry no zone) and TIME stays a string.
   */
  dates: 'string' | 'date'
}

export const DEFAULT_TYPE_OPTIONS: Readonly<TypeOptions> = Object.freeze({
  bigint: 'string',
  decimal: 'string',
  dates: 'string',
})

const ALLOWED: { readonly [K in keyof TypeOptions]: readonly TypeOptions[K][] } = {
  bigint: ['string', 'bigint', 'number'],
  decimal: ['string', 'number'],
  dates: ['string', 'date'],
}

/**
 * Check type options given by a caller: an object whose fields, when set,
 * are allowed values. Unknown fields are refused, so a typo is not silently
 * ignored. Returns the options without unset fields.
 */
export function checkTypeOptions(
  options: Partial<TypeOptions> | undefined,
  name = 'types',
): Partial<TypeOptions> {
  if (options === undefined) return {}
  if (options === null || typeof options !== 'object')
    throw new TypeError(`${name} must be an object`)
  const out: Partial<Record<keyof TypeOptions, string>> = {}
  for (const [key, value] of Object.entries(options)) {
    if (!Object.hasOwn(ALLOWED, key)) throw new TypeError(`${name}.${key} is not a type option`)
    if (value === undefined) continue
    const allowed = ALLOWED[key as keyof TypeOptions] as readonly unknown[]
    if (!allowed.includes(value))
      throw new RangeError(`${name}.${key} must be one of ${allowed.join(', ')}`)
    out[key as keyof TypeOptions] = value as string
  }
  return out as Partial<TypeOptions>
}

/**
 * Fill in defaults for any option left out. Later layers win: connection
 * options, then per-query options.
 */
export function typeOptions(...layers: (Partial<TypeOptions> | undefined)[]): TypeOptions {
  let out: TypeOptions = { ...DEFAULT_TYPE_OPTIONS }
  for (const layer of layers) out = { ...out, ...checkTypeOptions(layer) }
  return out
}

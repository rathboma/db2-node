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

/** Fill in defaults for any option left out. */
export function typeOptions(options: Partial<TypeOptions> = {}): TypeOptions {
  return { ...DEFAULT_TYPE_OPTIONS, ...options }
}

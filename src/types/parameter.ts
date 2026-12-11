/** Db2 types a parameter can be given explicitly with `typed()`. */
export type ParameterTypeName =
  | 'SMALLINT'
  | 'INTEGER'
  | 'BIGINT'
  | 'REAL'
  | 'DOUBLE'
  | 'DECIMAL'
  | 'DECFLOAT'
  | 'VARCHAR'
  | 'CLOB'
  | 'VARBINARY'
  | 'BLOB'
  | 'DATE'
  | 'TIME'
  | 'TIMESTAMP'
  | 'BOOLEAN'
  | 'XML'

export interface TypedOptions {
  /** DECIMAL: total digits (default 31). */
  precision?: number
  /** DECIMAL: fraction digits (default: those of the value). TIMESTAMP: 0-12 (default 6). */
  scale?: number
  /** DECFLOAT: 16 or 34 digits (default 34). */
  digits?: 16 | 34
}

/**
 * A parameter value with an explicit Db2 type, for when the statement's
 * described type is not known or not what is wanted (for example a
 * `DECIMAL` from a JS number, or `NULL` of a given type).
 */
export class TypedParameter {
  constructor(
    readonly type: ParameterTypeName,
    readonly value: unknown,
    readonly options: TypedOptions = {},
  ) {}
}

/** Give a parameter an explicit type: `typed('DECIMAL', '12.50', { precision: 9, scale: 2 })`. */
export function typed(type: ParameterTypeName, value: unknown, options?: TypedOptions) {
  return new TypedParameter(type, value, options)
}

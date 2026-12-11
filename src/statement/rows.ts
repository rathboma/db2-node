import type { ColumnDescriptor, Row } from '../protocol/sql'
import type { RowMode } from './options'

/** A row as returned to callers: an object keyed by column name, or an array. */
export type ResultRow = ObjectRow | unknown[]

/** A row with `rowMode: 'object'` (the default): values keyed by column name. */
export type ObjectRow = Record<string, unknown>

/**
 * Turns decoded rows (arrays in column order) into what the caller asked
 * for. With objects, a name used by two columns keeps the later value, as
 * in most Node drivers; use `rowMode: 'array'` to see both.
 */
export function rowShaper(columns: readonly ColumnDescriptor[], mode: RowMode = 'object') {
  if (mode === 'array') return (row: Row): ResultRow => row
  const names = columns.map((c) => c.name)
  return (row: Row): ResultRow => {
    const out: Record<string, unknown> = {}
    for (let i = 0; i < names.length; i++) out[names[i]!] = row[i]
    return out
  }
}

import type { TypeOptions } from '../types'
import type { RequestOptions } from '../session'

/** How rows come back: objects keyed by column name (default) or arrays in column order. */
export type RowMode = 'object' | 'array'

export interface QueryOptions extends RequestOptions {
  rowMode?: RowMode
  /** How values map to JavaScript (BIGINT, DECIMAL, dates). */
  types?: Partial<TypeOptions>
  /** Bytes per query block (QRYBLKSZ), 512 to 10 MiB. Default 256 KiB. */
  blockSize?: number
  /** Extra blocks the server may send per fetch (MAXBLKEXT), -1 for no limit. Default 0. */
  prefetchBlocks?: number
}

export const DEFAULT_BLOCK_SIZE = 256 * 1024

/** Block options for OPNQRY/CNTQRY from query options. */
export function blockOptions(options: QueryOptions): { blockSize: number; extraBlocks: number } {
  return {
    blockSize: options.blockSize ?? DEFAULT_BLOCK_SIZE,
    extraBlocks: options.prefetchBlocks ?? 0,
  }
}

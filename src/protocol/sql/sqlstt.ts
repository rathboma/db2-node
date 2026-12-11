import type { Codec } from '../../encoding'

/**
 * DRDA SQLSTT data: the SQL statement text as SQLSTTGRP, a nullable mixed
 * string with a 4-byte length (SQLSTT_m) followed by a null single-byte
 * string (SQLSTT_s). `codec` is the mixed-byte CCSID's codec (UTF-8 when
 * the session asked for CCSIDMBC 1208). Lengths are big-endian.
 */
export function encodeSqlstt(sql: string, codec: Codec): Buffer {
  const text = codec.encode(sql)
  const out = Buffer.alloc(1 + 4 + text.length + 1)
  out[0] = 0x00
  out.writeUInt32BE(text.length, 1)
  out.set(text, 5)
  out[out.length - 1] = 0xff
  return out
}

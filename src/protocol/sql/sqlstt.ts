import type { Codec } from '../../encoding'

/**
 * DRDA SQLSTT data: the SQL statement text as SQLSTTGRP, a nullable mixed
 * string (SQLSTT_m) then a nullable single-byte string (SQLSTT_s), each a
 * null indicator and a 4-byte big-endian length. The text goes in the mixed
 * part when the server has a mixed-byte CCSID (UTF-8 when the session asked
 * for CCSIDMBC 1208), otherwise in the single-byte part. `codec` is that
 * part's codec.
 */
export function encodeSqlstt(sql: string, codec: Codec, mixed = true): Buffer {
  const text = codec.encode(sql)
  const part = Buffer.alloc(1 + 4 + text.length)
  part[0] = 0x00
  part.writeUInt32BE(text.length, 1)
  part.set(text, 5)
  const nullPart = Buffer.from([0xff])
  return mixed ? Buffer.concat([part, nullPart]) : Buffer.concat([nullPart, part])
}

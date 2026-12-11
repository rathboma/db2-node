import crypto from 'node:crypto'
import type { Codec } from '../encoding'

/**
 * A correlation token (DDM CRRTKN) for ACCRDB, naming this connection's
 * units of work in server diagnostics. DRDA's format is a network id, a
 * period, a logical unit name and a 6-byte instance number:
 * `<8 chars>.<up to 8 chars><6 bytes>`. Db2 clients put the client IP in
 * hex there; this uses random hex, which is just as unique and does not
 * reveal the address. The first character must be a letter, so the leading
 * hex digit is mapped to G-V as IBM's clients do.
 */
export function newCorrelationToken(codec: Codec): Buffer {
  const random = crypto.randomBytes(12)
  const hex = random.subarray(0, 6).toString('hex').toUpperCase()
  const network = String.fromCharCode(0x47 + parseInt(hex[0]!, 16)) + hex.slice(1, 8)
  const lu = hex.slice(8, 12)
  return Buffer.concat([codec.encode(`${network}.${lu}`), random.subarray(6, 12)])
}

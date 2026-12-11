import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { readDdmObjects } from '../../../../src/protocol/ddm'
import { encodeSqldta } from '../../../../src/protocol/sql'
import type { ColumnDescriptor } from '../../../../src/protocol/sql'
import { typed } from '../../../../src/types'

const le = { littleEndian: true }
const described = (typeName: string, sqlType: number) =>
  ({ typeName, sqlType, length: 0, ccsid: 1208 }) as unknown as ColumnDescriptor

describe('encodeSqldta with LOB streams', () => {
  it('sends a stream as a LOB of unknown length with a streamed EXTDTA', async () => {
    const { sqldta, extdta, fields } = encodeSqldta(
      [1, Readable.from(['ab', Buffer.of(1)])],
      undefined,
      le,
    )
    expect(fields[1]!.drdaType).toBe(0xc9) // nullable BLOB (LOBBYTES)
    const fdodta = readDdmObjects(readDdmObjects(sqldta)[0]!.data)[1]!.data
    // SQLDTAGRP indicator, INTEGER, then the LOB placeholder: X'02' and a length of all ones.
    expect(Buffer.from(fdodta.subarray(6)).toString('hex')).toBe('0002ffffffffffffffff')
    expect(extdta).toHaveLength(1)
    const part = extdta[0]!
    if (Buffer.isBuffer(part)) throw new Error('expected a streamed EXTDTA')
    expect(part.prefix.toString('hex')).toBe('8004146c00')
    const chunks: Uint8Array[] = []
    for await (const c of part.stream) chunks.push(c)
    expect(Buffer.concat(chunks)).toEqual(Buffer.from([0x61, 0x62, 1]))
  })

  it('takes a stream for a described or typed CLOB, BLOB or XML only', () => {
    const stream = () => Readable.from([])
    expect(() => encodeSqldta([stream()], [described('CLOB', 408)], le)).not.toThrow()
    expect(() => encodeSqldta([stream()], [described('VARCHAR', 448)], le)).toThrow(
      /only be sent to a LOB parameter, not VARCHAR/,
    )
    expect(encodeSqldta([typed('CLOB', stream())], undefined, le).fields[0]!.drdaType).toBe(0xcf)
    expect(() => encodeSqldta([typed('VARCHAR', stream())], undefined, le)).toThrow(
      /BLOB, CLOB or XML, not VARCHAR/,
    )
  })
})

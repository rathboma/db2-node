import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import { Db2ProtocolError } from '../../../../src/errors'
import { parseRowDescriptor } from '../../../../src/protocol/fdoca'
import { RowDecoder, readSqlcaGroup } from '../../../../src/protocol/sql'
import type { RowDecoderOptions } from '../../../../src/protocol/sql'
import { ALL_TYPES_ROWS } from '../../../helpers/seed-values'
import { CP, recordedObjects } from '../../../helpers/recorded-objects'
import type { RecordedObject } from '../../../helpers/recorded-objects'

const options: RowDecoderOptions = {
  littleEndian: true,
  ccsids: { sbc: 1208, dbc: 1200, mbc: 1208 },
  sqlcaCodec: getCodec(1208),
}

/** Feed a recorded query's replies to a decoder, as the statement layer will. */
function decodeRecorded(objects: RecordedObject[], opts = options) {
  const recv = objects.filter((o) => o.direction === 'recv')
  const decoder = new RowDecoder(
    parseRowDescriptor(recv.filter((o) => o.codePoint === CP.QRYDSC).map((o) => o.data)),
    opts,
  )
  const rows: unknown[][] = []
  const sqlcodes: number[] = []
  for (const o of recv) {
    if (o.codePoint === CP.QRYDTA)
      sqlcodes.push(...decoder.pushQrydta(o.data).map((c) => c.sqlca.sqlcode))
    if (o.codePoint === CP.EXTDTA) decoder.pushExtdta(o.data)
    rows.push(...decoder.takeRows())
  }
  decoder.finish()
  return { rows, sqlcodes, decoder }
}

describe('RowDecoder', () => {
  it('decodes every seed type, LOBs from EXTDTA included (recorded)', () => {
    const { rows, sqlcodes } = decodeRecorded(recordedObjects('driver-all-types'))
    expect(rows).toEqual(ALL_TYPES_ROWS)
    // With LOB columns Db2 sends one row per CNTQRY and ends with ENDQRYRM, not a row SQLCA.
    expect(sqlcodes).toEqual([])
  })

  it('decodes NOT NULL columns, whose EXTDTA has no null indicator (recorded)', () => {
    const { rows } = decodeRecorded(recordedObjects('driver-all-types-nn'))
    expect(rows).toEqual(ALL_TYPES_ROWS.slice(1))
  })

  it('keeps rows that span query blocks (recorded, 512-byte blocks)', () => {
    const objects = recordedObjects('driver-split-rows')
    const blocks = objects.filter((o) => o.direction === 'recv' && o.codePoint === CP.QRYDTA)
    expect(blocks.length).toBeGreaterThan(5)
    const { rows } = decodeRecorded(objects)
    expect(rows).toHaveLength(150)
    expect(rows[4]).toEqual([2, 'héllo wörld €', '2024-02-29 13:45:30.123456789012', 1])
    expect(rows.map((r) => r[3])).toEqual(Array.from({ length: 150 }, (_, i) => Math.floor(i / 3)))
  })

  it('gives the same rows however the data is cut into blocks', () => {
    const objects = recordedObjects('driver-split-rows')
    const data = Buffer.concat(
      objects.filter((o) => o.direction === 'recv' && o.codePoint === CP.QRYDTA).map((o) => o.data),
    )
    const expected = decodeRecorded(objects).rows
    for (const size of [1, 2, 3, 7, 64, 1000]) {
      const recv = objects.filter((o) => o.codePoint !== CP.QRYDTA)
      for (let i = 0; i < data.length; i += size) {
        recv.push({ direction: 'recv', codePoint: CP.QRYDTA, data: data.subarray(i, i + size) })
      }
      expect(decodeRecorded(recv).rows).toEqual(expected)
    }
  })

  it('returns the SQLCODE 100 row SQLCA that ends the data (recorded, IBM CLP)', () => {
    const { rows, sqlcodes } = decodeRecorded(recordedObjects('simple-query'))
    expect(rows).toEqual([
      [1, null, null],
      [2, 123456, 'héllo wörld €'],
      [3, -2147483648, ''],
    ])
    expect(sqlcodes).toEqual([100])
  })

  it('applies type options', () => {
    const { rows } = decodeRecorded(recordedObjects('driver-all-types'), {
      ...options,
      types: { bigint: 'bigint', decimal: 'number', dates: 'date' },
    })
    const row = rows[1]!
    expect(row[3]).toBe(1234567890123n)
    expect(row[6]).toBe(12345.6789)
    expect(row[8]).toBe(1.1)
    expect(row[18]).toEqual(new Date(2024, 1, 29))
    expect(row[19]).toBe('13:45:30')
    expect(row[20]).toEqual(new Date(2024, 1, 29, 13, 45, 30, 123))
  })

  it('holds a row back until its LOB values arrive, and keeps order', () => {
    const objects = recordedObjects('driver-all-types').filter((o) => o.direction === 'recv')
    const layout = parseRowDescriptor(
      objects.filter((o) => o.codePoint === CP.QRYDSC).map((o) => o.data),
    )
    const decoder = new RowDecoder(layout, options)
    const blocks = objects.filter((o) => o.codePoint === CP.QRYDTA)
    const lobs = objects.filter((o) => o.codePoint === CP.EXTDTA)
    for (const b of blocks) decoder.pushQrydta(b.data)
    expect(decoder.takeRows()).toEqual([ALL_TYPES_ROWS[0]])
    expect(decoder.pendingLobs).toBe(lobs.length)
    expect(() => decoder.finish()).toThrow(/LOB values missing/)
    for (const l of lobs) decoder.pushExtdta(l.data)
    expect(decoder.takeRows()).toEqual(ALL_TYPES_ROWS.slice(1))
    expect(() => decoder.pushExtdta(Buffer.of(0))).toThrow(Db2ProtocolError)
  })

  it('reports a row cut short at the end of the data', () => {
    const objects = recordedObjects('driver-split-rows').filter((o) => o.direction === 'recv')
    const layout = parseRowDescriptor(
      objects.filter((o) => o.codePoint === CP.QRYDSC).map((o) => o.data),
    )
    const decoder = new RowDecoder(layout, options)
    const first = objects.find((o) => o.codePoint === CP.QRYDTA)!
    decoder.pushQrydta(first.data.subarray(0, first.data.length - 1))
    expect(decoder.hasPartialRow).toBe(true)
    expect(() => decoder.finish()).toThrow(/inside a row/)
  })
})

describe('RowDecoder row SQLCAs and failures', () => {
  const objects = recordedObjects('simple-query').filter((o) => o.direction === 'recv')
  const layout = parseRowDescriptor(
    objects.filter((o) => o.codePoint === CP.QRYDSC).map((o) => o.data),
  )
  const data = Buffer.concat(objects.filter((o) => o.codePoint === CP.QRYDTA).map((o) => o.data))
  // The data ends with an SQLCA-only row: the SQLCODE 100 SQLCAGRP, then X'FF'.
  const sqlcaStart = (() => {
    for (let i = 0; i < data.length; i++) {
      try {
        const { sqlca, end } = readSqlcaGroup(data, i, {
          littleEndian: true,
          codec: getCodec(1208),
        })
        if (sqlca?.sqlcode === 100 && end === data.length - 1) return i
      } catch {
        // not an SQLCAGRP here
      }
    }
    throw new Error('no SQLCODE 100 row found')
  })()
  const rowsOnly = data.subarray(0, sqlcaStart)
  const sqlca100 = data.subarray(sqlcaStart, data.length - 1)
  // A row with that SQLCA and values (7, NULL, NULL): as a warning would come.
  const id = Buffer.alloc(4)
  id.writeInt32LE(7)
  const cells = layout.fields[0]!.nullable ? [Buffer.of(0), id] : [id]
  const rowWithSqlca = Buffer.concat([sqlca100, Buffer.of(0), ...cells, Buffer.of(0xff, 0xff)])

  it('reports the SQLCA of a row split across blocks once, with its row index', () => {
    const decoder = new RowDecoder(layout, options)
    expect(decoder.pushQrydta(rowsOnly)).toEqual([])
    const all = [
      ...decoder.pushQrydta(rowWithSqlca.subarray(0, rowWithSqlca.length - 2)),
      ...decoder.pushQrydta(rowWithSqlca.subarray(rowWithSqlca.length - 2)),
    ]
    expect(all.map((s) => [s.sqlca.sqlcode, s.row])).toEqual([[100, 3]])
    expect(decoder.takeRows().at(-1)).toEqual([7, null, null])
  })

  it('stays failed after a protocol error, so rows cannot shift', () => {
    const decoder = new RowDecoder(layout, options)
    expect(() => decoder.pushExtdta(Buffer.of(0))).toThrow(Db2ProtocolError)
    expect(() => decoder.pushQrydta(rowsOnly)).toThrow(/EXTDTA with no LOB/)
  })
})

describe('RowDecoder EXTDTA checks', () => {
  const blob = parseRowDescriptor(
    Buffer.from('0676d0c98009' + '06 71 e0 54 00 01'.replace(/ /g, ''), 'hex'),
  )
  // Row: null row SQLCA, data group present, BLOB present, status 02, length 3.
  const row = Buffer.from('ff 00 00 02 0000000000000003'.replace(/ /g, ''), 'hex')

  it('checks the EXTDTA size against the length in the row', () => {
    const decoder = new RowDecoder(blob, options)
    decoder.pushQrydta(row)
    expect(() => decoder.pushExtdta(Buffer.of(0, 1, 2))).toThrow(/2 bytes, the row said 3/)
  })

  it('checks the null indicator of a nullable LOB', () => {
    const decoder = new RowDecoder(blob, options)
    decoder.pushQrydta(row)
    expect(() => decoder.pushExtdta(Buffer.of(0xff, 1, 2, 3))).toThrow(/null indicator/)
  })

  it('fills the LOB when the EXTDTA matches', () => {
    const decoder = new RowDecoder(blob, options)
    decoder.pushQrydta(row)
    decoder.pushExtdta(Buffer.of(0, 1, 2, 3))
    expect(decoder.takeRows()).toEqual([[Buffer.of(1, 2, 3)]])
  })
})

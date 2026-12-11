import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import { Db2ProtocolError } from '../../../../src/errors'
import { parseSqldard } from '../../../../src/protocol/sql'
import { ALL_TYPES_COLUMNS } from '../../../helpers/seed-values'
import { CP, received, recordedObjects } from '../../../helpers/recorded-objects'

const options = { littleEndian: true, codec: getCodec(1208) }
const sqldard = (name: string) => received(recordedObjects(name), CP.SQLDARD)

describe('parseSqldard', () => {
  it('reads every seed column from an extended describe (recorded)', () => {
    const [output, input] = sqldard('driver-all-types')
    const { sqlca, columns } = parseSqldard(output!, options)
    expect(sqlca?.sqlcode).toBe(0)
    expect(columns.map((c) => [c.name, c.typeName])).toEqual(ALL_TYPES_COLUMNS)
    const byName = Object.fromEntries(columns.map((c) => [c.name, c]))
    expect(byName.ID).toMatchObject({
      sqlType: 496,
      nullable: false,
      length: 4,
      keyMember: true,
      schema: 'DB2NODE',
      table: 'ALL_TYPES',
      baseColumn: 'ID',
      unnamed: false,
    })
    expect(byName.C_DECIMAL).toMatchObject({ precision: 31, scale: 8, nullable: true })
    expect(byName.C_VARCHAR).toMatchObject({ length: 200, ccsid: 1208 })
    expect(byName.C_VARGRAPHIC).toMatchObject({ length: 100, ccsid: 1200 })
    expect(byName.C_TIMESTAMP12).toMatchObject({ length: 32, scale: 12 })
    expect(byName.C_CHAR_BIT).toMatchObject({ ccsid: 0, typeName: 'CHARACTER FOR BIT DATA' })
    expect(byName.C_BLOB).toMatchObject({ length: 1048576 })
    // A SELECT without parameter markers describes no input.
    expect(input).toBeUndefined()
  })

  it('names unnamed expressions by position (recorded)', () => {
    const { columns } = parseSqldard(sqldard('driver-wide')[0]!, options)
    expect(columns).toHaveLength(100)
    expect(columns[99]).toMatchObject({ name: 'C99', typeName: 'INTEGER', unnamed: false })
  })

  it('reads described parameters (recorded DSCSQLSTT)', () => {
    const [, input] = sqldard('driver-parameters')
    const { columns } = parseSqldard(input!, options)
    expect(columns.map((c) => c.typeName)).toEqual([
      'INTEGER',
      'VARCHAR',
      'DECIMAL',
      'DECFLOAT',
      'TIMESTAMP',
      'VARBINARY',
      'DOUBLE',
      'CLOB',
    ])
    expect(columns[2]).toMatchObject({ precision: 15, scale: 3 })
    // Parameter markers are nullable and get generated names; the mode is for CALL.
    expect(columns.every((c) => c.nullable && c.parameterMode === 0)).toBe(true)
  })

  it('returns only the SQLCA when there are no columns', () => {
    const data = Buffer.from('ff', 'hex')
    expect(parseSqldard(data, options)).toEqual({ sqlca: undefined, columns: [] })
  })

  it('fails on trailing or missing bytes', () => {
    const data = sqldard('driver-all-types')[0]!
    expect(() => parseSqldard(Buffer.concat([data, Buffer.of(0)]), options)).toThrow(
      Db2ProtocolError,
    )
    expect(() => parseSqldard(data.subarray(0, data.length - 3), options)).toThrow(Db2ProtocolError)
  })

  it('reads the DRDA 4 layout a server below SQLAM 10 sends', () => {
    const be = { littleEndian: false, codec: getCodec(1208) }
    const str = (t: string) => {
      const b = Buffer.from(t, 'utf8')
      const n = Buffer.alloc(2)
      n.writeUInt16BE(b.length)
      return Buffer.concat([n, b])
    }
    const name = (t: string) => Buffer.concat([str(t), str('')])
    const head = Buffer.alloc(16)
    head.writeInt16BE(0, 0) // precision
    head.writeInt16BE(0, 2) // scale
    head.writeBigInt64BE(10n, 4) // length
    head.writeInt16BE(449, 12) // nullable VARCHAR
    head.writeUInt16BE(1208, 14)
    const column = Buffer.concat([
      head,
      Buffer.of(0x00, 0, 0), // SQLDOPTGRP present, named
      name('NAME'),
      name(''),
      name(''),
      Buffer.of(0xff), // no SQLUDTGRP
      Buffer.of(0x00, 0, 1, 0, 1, 0, 0, 0, 0), // SQLDXGRP: key, updatable, gen, mode
      str(''), // SQLXRDBNAM
      name(''),
      name('T1'),
      name('IBMUSER'),
      name('NAME'),
    ])
    const data = Buffer.concat([Buffer.of(0xff, 0xff, 0, 1), column])
    const { columns } = parseSqldard(data, { ...be, sqlam: 7 })
    expect(columns[0]).toMatchObject({
      name: 'NAME',
      typeName: 'VARCHAR',
      length: 10,
      ccsid: 1208,
      nullable: true,
      keyMember: true,
      table: 'T1',
      schema: 'IBMUSER',
    })
    // Read as SQLAM 10 the same bytes run short.
    expect(() => parseSqldard(data, be)).toThrow(Db2ProtocolError)
  })
})

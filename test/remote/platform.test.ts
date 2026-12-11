import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connect } from '../../src'
import type { Connection } from '../../src'
import { rawExecute, rawQuery } from '../integration/helpers/raw-query'

/**
 * A reduced suite for servers without a Docker image (Db2 for z/OS, Db2 for
 * IBM i, or any LUW server): connect, DDL, DML with and without parameters,
 * and a query over the common types, in one table that is dropped at the end.
 *
 *   DB2_REMOTE         CLI-style connection string, e.g.
 *                      HOSTNAME=pub400.com;PORT=446;DATABASE=PUB400;UID=me;PWD=...
 *                      (CURRENTPACKAGESET=... if the packages are not in NULLID)
 *   DB2_REMOTE_SCHEMA  schema (IBM i library) to create the table in; it must
 *                      be journaled on IBM i. Default: the user's own schema.
 *
 * Skipped when DB2_REMOTE is unset. See README.md#other-platforms-zos-and-ibm-i.
 */
const target = process.env.DB2_REMOTE
const schema = process.env.DB2_REMOTE_SCHEMA

describe.skipIf(!target)('remote server', () => {
  let conn: Connection
  const table = `${schema ? `${schema}.` : ''}DB2NODE_${process.pid}`

  beforeAll(async () => {
    conn = await connect(target!)
    const s = conn.server
    console.log(
      `connected to ${s.productId} (${s.product} ${s.version}), ${s.typdefnam}, ` +
        `CCSIDs sbc=${s.ccsids.sbc} dbc=${s.ccsids.dbc} mbc=${s.ccsids.mbc}, ` +
        `server class ${s.serverClass}`,
    )
    await conn.execute(
      `CREATE TABLE ${table} (ID INTEGER NOT NULL, S SMALLINT, B BIGINT, D DECIMAL(9,2), ` +
        `F DOUBLE, R REAL, C CHAR(10), V VARCHAR(40), DT DATE, TM TIME, TS TIMESTAMP, ` +
        `BIN VARCHAR(8) FOR BIT DATA)`,
    )
  })

  afterAll(async () => {
    if (!conn) return
    await conn.execute(`DROP TABLE ${table}`).catch(() => {})
    await conn.close()
  })

  it('names a known product and byte order', () => {
    expect(['LUW', 'ZOS', 'IBMI']).toContain(conn.server.product)
    expect(conn.server.hexFloat).toBe(conn.server.typdefnam === 'QTDSQL370')
  })

  it('inserts with literals and reads the values back', async () => {
    await conn.execute(
      `INSERT INTO ${table} VALUES (1, -2, 9007199254740993, 1234567.89, 0.1, 1.5, 'abc', ` +
        `'Hello é', '2024-02-29', '13:45:30', '2024-02-29-13.45.30.123456', X'0102FF')`,
    )
    const { rows } = await rawQuery(conn, `SELECT * FROM ${table} WHERE ID = 1`)
    expect(rows).toEqual([
      [
        1,
        -2,
        '9007199254740993',
        '1234567.89',
        0.1,
        1.5,
        'abc       ',
        'Hello é',
        '2024-02-29',
        '13:45:30',
        '2024-02-29 13:45:30.123456',
        Buffer.from([1, 2, 0xff]),
      ],
    ])
  })

  it('inserts with parameters and reads them back', async () => {
    await rawExecute(conn, `INSERT INTO ${table} (ID, S, D, F, V, TS) VALUES (?, ?, ?, ?, ?, ?)`, [
      2,
      7,
      '-0.5',
      -118.625,
      'grüße',
      '2000-01-01 00:00:00.5',
    ])
    const { rows } = await rawQuery(
      conn,
      `SELECT ID, S, D, F, V, TS FROM ${table} WHERE ID = ?`,
      [2],
    )
    expect(rows).toEqual([[2, 7, '-0.50', -118.625, 'grüße', '2000-01-01 00:00:00.500000']])
  })

  it('reports SQL errors with SQLSTATE', async () => {
    await expect(conn.execute('DELETE FROM NO_SUCH_TABLE_DB2NODE')).rejects.toMatchObject({
      sqlstate: '42704',
    })
  })
})

import { expect, it } from 'vitest'
import { clpQuery, runClp } from './harness/clp'
import { probeDrda, uint16Params } from './harness/drda-probe'
import {
  describeWithClp,
  findDb2Server,
  describeWithProfile,
  getDb2Server,
  useSuiteSchema,
} from './harness/server'

// Proves the harness works without the driver: a hand-built EXCSAT gets a
// real EXCSATRD back over plain TCP and TLS, the seed is in place, and suite
// schemas are created and dropped. Driver suites replace the probe later.

const EXCSATRD = 0x1443
const ACCSECRD = 0x14ac
const SECMEC = 0x11a2
const SECMEC_USRIDPWD = 3
const SECMEC_EUSRIDPWD = 9

describeWithProfile('default')('default profile', () => {
  const server = () => getDb2Server()

  it('answers EXCSAT with EXCSATRD', async () => {
    const reply = await probeDrda(server())
    expect(reply.objects.map((o) => o.codePoint)).toContain(EXCSATRD)
  })

  it.skipIf(!findDb2Server()?.tls)('answers EXCSAT over TLS', async () => {
    const reply = await probeDrda(server(), { tls: true })
    expect(reply.tlsProtocol).toMatch(/^TLSv1\.[23]$/)
    expect(reply.objects.map((o) => o.codePoint)).toContain(EXCSATRD)
  })

  it('accepts user id and password (USRIDPWD)', async () => {
    const reply = await probeDrda(server(), { secmec: SECMEC_USRIDPWD })
    const accsecrd = reply.objects.find((o) => o.codePoint === ACCSECRD)
    expect(accsecrd, 'ACCSECRD').toBeDefined()
    expect(uint16Params(accsecrd!, SECMEC)).toEqual([SECMEC_USRIDPWD])
  })
})

describeWithClp('default')('seed and suite schemas', () => {
  const server = () => getDb2Server()
  const schema = useSuiteSchema('harness')

  it('has the seed tables and procedures', async () => {
    const out = await clpQuery(
      server(),
      `SELECT 'T:' || TABNAME FROM SYSCAT.TABLES WHERE TABSCHEMA = 'DB2NODE'
       UNION ALL SELECT 'P:' || PROCNAME FROM SYSCAT.PROCEDURES WHERE PROCSCHEMA = 'DB2NODE'`,
    )
    for (const name of [
      'T:ALL_TYPES',
      'T:ALL_TYPES_NN',
      'T:LOBS',
      'P:P_PARAMS',
      'P:P_TWO_RESULT_SETS',
    ]) {
      expect(out).toContain(name)
    }
  })

  it('has a 100,000 byte LOB row', async () => {
    const out = await clpQuery(
      server(),
      `SELECT 'LEN=' || LENGTH(C_BLOB) || ',' || LENGTH(C_CLOB) FROM DB2NODE.LOBS WHERE LABEL = 'large'`,
    )
    expect(out).toContain('LEN=100000,100000')
  })

  it('creates a schema for the suite', async () => {
    await runClp(
      server(),
      `CREATE TABLE ${schema()}.T (ID INT)@\nINSERT INTO ${schema()}.T VALUES (1)@`,
    )
    const out = await clpQuery(server(), `SELECT 'N=' || COUNT(*) FROM ${schema()}.T`)
    expect(out).toContain('N=1')
  })
})

describeWithProfile('encrypt')('encrypt profile', () => {
  it('refuses plain USRIDPWD and offers encrypted mechanisms', async () => {
    const reply = await probeDrda(getDb2Server('encrypt'), { secmec: SECMEC_USRIDPWD })
    const accsecrd = reply.objects.find((o) => o.codePoint === ACCSECRD)
    expect(accsecrd, 'ACCSECRD').toBeDefined()
    const offered = uint16Params(accsecrd!, SECMEC)
    expect(offered).not.toContain(SECMEC_USRIDPWD)
    expect(offered).toContain(SECMEC_EUSRIDPWD)
  })

  it.skipIf(!findDb2Server('encrypt')?.tls)('answers EXCSAT over TLS', async () => {
    const reply = await probeDrda(getDb2Server('encrypt'), { tls: true })
    expect(reply.objects.map((o) => o.codePoint)).toContain(EXCSATRD)
  })
})

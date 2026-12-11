import { afterAll, beforeAll, describe, inject } from 'vitest'
import { runClp } from './clp'
import { urlVariable } from './config'
import type { Db2Profile, Db2TestServer } from './config'

export type { Db2Profile, Db2TestServer } from './config'

/** The shared server for a profile. Throws if globalSetup did not provide it. */
export function getDb2Server(profile: Db2Profile = 'default'): Db2TestServer {
  const server = inject('db2Servers')[profile]
  if (!server) {
    throw new Error(
      `no ${profile} Db2 server: add "${profile}" to DB2_TEST_PROFILES or set ${urlVariable(profile)}`,
    )
  }
  return server
}

/** True when the profile's server is available in this run. */
export const hasDb2Server = (profile: Db2Profile): boolean =>
  inject('db2Servers')[profile] !== undefined

/** `describe` that is skipped when the profile's server was not requested. */
export const describeWithProfile = (profile: Db2Profile): ReturnType<typeof describe.skipIf> =>
  describe.skipIf(!hasDb2Server(profile))

/**
 * A schema that belongs to one suite, so suites can run in parallel on the
 * shared server. Created in beforeAll, dropped with its objects in afterAll.
 * Returns a getter, because the name is only known once beforeAll ran.
 */
export function useSuiteSchema(prefix: string, profile: Db2Profile = 'default'): () => string {
  let schema: string | undefined
  beforeAll(async () => {
    const server = getDb2Server(profile)
    const name = suiteSchemaName(prefix)
    await runClp(server, `CREATE SCHEMA ${name}@`)
    schema = name
  })
  afterAll(async () => {
    if (!schema) return
    await dropSchema(getDb2Server(profile), schema)
  })
  return () => {
    if (!schema) throw new Error('suite schema is only available inside tests')
    return schema
  }
}

let schemaCounter = 0

/** `T_<PREFIX>_<unique>`, upper case, at most 40 chars. */
export function suiteSchemaName(prefix: string): string {
  const clean = prefix
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '_')
    .slice(0, 16)
  const unique = [process.pid, Date.now() % 1e8, schemaCounter++]
    .map((n) => n.toString(36))
    .join('')
    .toUpperCase()
  return `T_${clean}_${unique}`
}

/** Drop a schema and everything in it with SYSPROC.ADMIN_DROP_SCHEMA. */
export async function dropSchema(server: Db2TestServer, schema: string): Promise<void> {
  if (!/^[A-Z0-9_]+$/.test(schema)) throw new Error(`unsafe schema name ${schema}`)
  await runClp(
    server,
    `BEGIN
  DECLARE errschema VARCHAR(128);
  DECLARE errtab VARCHAR(128) DEFAULT 'DB2NODE_DROP_ERRORS';
  SET errschema = CURRENT USER;
  CALL SYSPROC.ADMIN_DROP_SCHEMA('${schema}', NULL, errschema, errtab);
  -- The procedure reports failures by creating the error table, not by raising.
  IF errtab IS NOT NULL THEN
    SIGNAL SQLSTATE '75001' SET MESSAGE_TEXT = 'ADMIN_DROP_SCHEMA failed; see error table';
  END IF;
END@`,
  )
}

import { getContainerRuntimeClient } from 'testcontainers'
import { TEST_USER } from './config'
import type { Db2TestServer } from './config'

/**
 * Run SQL with the Db2 command line processor (CLP) inside the test
 * container. Until the driver can execute SQL (#53) this is how the harness
 * seeds data and creates schemas. It needs a container the harness started.
 */

export interface ClpResult {
  exitCode: number
  output: string
}

/** CLP exit codes: 0 ok, 1 no rows (SQL0100W), 2 warning, 4 SQL error, 8 system error. */
const CLP_ERROR = 4

/** Run a bash script as the instance owner, with the Db2 environment loaded. */
export async function execAsInstanceOwner(
  server: Db2TestServer,
  script: string,
): Promise<ClpResult> {
  if (!server.containerId) {
    throw new Error(
      `the ${server.profile} server was not started by the harness, so CLP is not available; ` +
        'seed it by hand (see test/integration/seed/)',
    )
  }
  const client = await getContainerRuntimeClient()
  const container = client.container.getById(server.containerId)
  const result = await client.container.exec(container, ['su', '-', TEST_USER, '-c', script])
  return { exitCode: result.exitCode, output: result.output }
}

/**
 * Run a script of statements ended by `terminator` (default `@`, so
 * procedure bodies can contain `;`). Stops at the first failing statement
 * and throws with CLP's output.
 */
export async function runClp(
  server: Db2TestServer,
  sql: string,
  { terminator = '@' }: { terminator?: string } = {},
): Promise<ClpResult> {
  if (!/^[@;!#$%]$/.test(terminator)) throw new Error(`unsupported terminator ${terminator}`)
  if (!/^[A-Za-z0-9_]+$/.test(server.database)) throw new Error(`unsafe database name`)
  // Base64 keeps the SQL out of shell quoting.
  const encoded = Buffer.from(sql, 'utf8').toString('base64')
  const file = `/tmp/db2node-clp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sql`
  const script = [
    `echo '${encoded}' | base64 -d > ${file}`,
    `db2 connect to ${server.database} > /dev/null || exit 8`,
    `db2 -td${terminator} -s -v -f ${file}`,
    'rc=$?',
    'db2 terminate > /dev/null',
    `rm -f ${file}`,
    'exit $rc',
  ].join('\n')

  const result = await execAsInstanceOwner(server, script)
  if (result.exitCode >= CLP_ERROR) {
    throw new Error(`CLP failed with exit code ${result.exitCode}:\n${result.output}`)
  }
  return result
}

/** Run one query and return CLP's text output. */
export async function clpQuery(server: Db2TestServer, sql: string): Promise<string> {
  return (await runClp(server, `${sql}@`)).output
}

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
  { terminator = '@', echo = true }: { terminator?: string; echo?: boolean } = {},
): Promise<ClpResult> {
  if (!/^[@;!#$%]$/.test(terminator)) throw new Error(`unsupported terminator ${terminator}`)
  if (!/^[A-Za-z0-9_]+$/.test(server.database)) throw new Error(`unsafe database name`)
  const file = `/tmp/db2node-clp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sql`
  await writeContainerFile(server, file, sql)
  const script = [
    `db2 connect to ${server.database} > /dev/null || exit 8`,
    `db2 -td${terminator} -s ${echo ? '-v ' : ''}-f ${file}`,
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

/** Run one query and return CLP's text output, without the SQL echoed. */
export async function clpQuery(server: Db2TestServer, sql: string): Promise<string> {
  return (await runClp(server, `${sql}@`, { echo: false })).output
}

/** Linux caps one exec argument at 128 KB, so large files go in pieces. */
const ARG_CHUNK = 64 * 1024

/** Write text to a file in the container. Base64 keeps it out of shell quoting. */
async function writeContainerFile(server: Db2TestServer, file: string, text: string) {
  const encoded = Buffer.from(text, 'utf8').toString('base64')
  for (let i = 0; i < encoded.length || i === 0; i += ARG_CHUNK) {
    const part = encoded.slice(i, i + ARG_CHUNK)
    const result = await execAsInstanceOwner(server, `printf %s '${part}' >> ${file}.b64`)
    if (result.exitCode !== 0) throw new Error(`could not write ${file}: ${result.output}`)
  }
  const decoded = await execAsInstanceOwner(
    server,
    `base64 -d ${file}.b64 > ${file} && rm ${file}.b64`,
  )
  if (decoded.exitCode !== 0) throw new Error(`could not decode ${file}: ${decoded.output}`)
}

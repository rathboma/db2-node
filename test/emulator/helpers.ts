import { afterAll, beforeAll } from 'vitest'
import { startEmulator } from 'db2-zos-emulator'
import type { Emulator, EmulatorOptions } from 'db2-zos-emulator'
import { connect } from '../../src'
import type { ConnectOptions, Connection } from '../../src'

/**
 * Start a Db2 for z/OS emulator (rathboma/DB2-IBM-zos-dev-emulator) for the
 * tests in a describe block, and give connections to it. Each block gets its
 * own emulator, so options such as the date format or the SQLAM level can
 * differ between blocks.
 */
export function useEmulator(options: EmulatorOptions = {}) {
  let emulator: Emulator | undefined
  const open: Connection[] = []
  beforeAll(async () => {
    emulator = await startEmulator(options)
  })
  afterAll(async () => {
    await Promise.all(open.map((c) => c.close().catch(() => {})))
    await emulator?.close()
  })
  return {
    get emulator(): Emulator {
      if (!emulator) throw new Error('emulator not started')
      return emulator
    },
    /** Connect as IBMUSER to the emulator's location. */
    async connect(extra: Partial<ConnectOptions> = {}): Promise<Connection> {
      const e = this.emulator
      const conn = await connect({
        host: e.host,
        port: e.port,
        database: e.config.location,
        user: 'IBMUSER',
        password: 'SYS1',
        ...extra,
      } as ConnectOptions)
      open.push(conn)
      return conn
    },
  }
}

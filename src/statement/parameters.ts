import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import { encodeSqldta } from '../protocol/sql'
import type { ColumnDescriptor } from '../protocol/sql'
import type { Session } from '../session'
import { LobStream } from './lob-stream'

/** SQLPARMMODE of a described parameter: how a CALL uses it. */
export const ParameterMode = { IN: 1, INOUT: 2, OUT: 4 } as const

/** True when the procedure sets the parameter (OUT or INOUT). */
export function isOutput(parameter: ColumnDescriptor): boolean {
  return (
    parameter.parameterMode === ParameterMode.OUT || parameter.parameterMode === ParameterMode.INOUT
  )
}

/**
 * SQLDTA (and EXTDTA) chain entries for parameter values. There must be one
 * value per marker; OUT parameters are sent as null, whatever value is given.
 */
export function parameterData(
  session: Session,
  parameters: readonly ColumnDescriptor[],
  values: readonly unknown[],
): ChainEntry[] {
  if (!Array.isArray(values)) throw new TypeError('parameter values must be an array')
  if (values.length !== parameters.length) {
    throw new RangeError(
      `the statement has ${parameters.length} parameters, ${values.length} values given`,
    )
  }
  if (values.length === 0) return []
  refuseOwnLobStreams(session, values)
  const sent = values.map((v, i) => (parameters[i]!.parameterMode === ParameterMode.OUT ? null : v))
  // The driver's own byte order (ACCRDB TYPDEFNAM), not the server's.
  const { sqldta, extdta } = encodeSqldta(sent, parameters, session.sql.parameters)
  return [sqldta, ...extdta].map((part) =>
    Buffer.isBuffer(part)
      ? { type: DssType.OBJECT, payload: part, sameCorrelator: true }
      : { type: DssType.OBJECT, payload: part.prefix, stream: part.stream, sameCorrelator: true },
  )
}

/**
 * A LOB stream from a cursor on this same connection can't be sent on it:
 * its chunks are read with requests that would queue behind this one.
 */
function refuseOwnLobStreams(session: Session, values: readonly unknown[]): void {
  for (const value of values) {
    if (value instanceof LobStream && value.owner === session && !value.finished) {
      throw new TypeError(
        'a LOB stream from a cursor on this connection cannot be sent on the same connection: use another connection, or read it into a Buffer or string first',
      )
    }
  }
}

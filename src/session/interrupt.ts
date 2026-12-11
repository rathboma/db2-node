import { DDM_DEFAULT_CCSID, getCodec } from '../encoding'
import { Db2Error } from '../errors'
import { buildExcsat, buildIntrdbrqs, expectReply } from '../protocol/commands'
import { CP } from '../protocol/ddm'
import { DssType, buildRequestChain, collectReplies } from '../protocol/dss'
import type { Transport } from '../transport'
import { excsatRequest } from './handshake'
import type { NormalizedOptions } from './options'
import { replyGroups } from './replies'
import type { ServerProfile } from './server-profile'

/** Opens another connection to the same server, for INTRDBRQS. */
export type Connector = (signal: AbortSignal) => Promise<Transport>

/**
 * Ask the server to interrupt the request running on the session that got
 * `server.interruptToken`: open a second connection, send EXCSAT and
 * INTRDBRQS in one chain, and wait for CMDCMPRM. No authentication is
 * needed: the token names the connection. Rejects if the server has no
 * token, cannot be reached, or does not confirm within `signal`.
 */
export async function sendInterrupt(
  connector: Connector,
  server: ServerProfile,
  options: Pick<NormalizedOptions, 'applicationName'>,
  signal: AbortSignal,
): Promise<void> {
  const token = server.interruptToken
  if (!token || token.length === 0) throw new Db2Error('the server does not support interrupts')
  const ebcdic = getCodec(DDM_DEFAULT_CCSID)
  const transport = await connector(signal)
  try {
    const chain = buildRequestChain(
      [
        { type: DssType.REQUEST, payload: buildExcsat(excsatRequest(options), ebcdic) },
        { type: DssType.REQUEST, payload: buildIntrdbrqs(server.database, token, ebcdic) },
      ],
      1,
    )
    await transport.write(chain.bytes)
    const collector = await collectReplies(
      () => transport.readFrame({ signal }),
      chain.expectedReplies,
    )
    const [, replies] = replyGroups(collector)
    expectReply(replies!, CP.CMDCMPRM, {
      context: 'interrupting a request',
      codec: ebcdic,
      sqlcard: { littleEndian: server.littleEndian, codec: getCodec(1208) },
    })
  } finally {
    transport.destroy()
  }
}

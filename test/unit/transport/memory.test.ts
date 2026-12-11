import { describe, expect, it } from 'vitest'
import { Db2ProtocolError } from '../../../src/errors'
import { createReplayTransport } from '../../../src/transport'
import { ddm, dss, hex } from '../../helpers/ddm-build'
import { loadConversation } from '../../helpers/hex-fixtures'

const request = dss(ddm(0x1041, ddm(0x115e, hex('84 82'))), { correlationId: 1 })
const reply = dss(ddm(0x1443, ddm(0x116d, hex('e2 e5'))), { type: 2, correlationId: 1 })

describe('createReplayTransport', () => {
  it('answers each expected send with the recv steps after it', async () => {
    const { transport, done } = createReplayTransport(
      [
        { direction: 'send', bytes: request },
        { direction: 'recv', bytes: reply },
      ],
      { trace: false },
    )
    expect(done()).toBe(false)
    await transport.write(request)
    expect(await transport.readFrame()).toEqual(reply)
    expect(done()).toBe(true)
  })

  it('accepts a send step written in several pieces', async () => {
    const two = Buffer.concat([request, request])
    const { transport, done } = createReplayTransport([{ direction: 'send', bytes: two }], {
      trace: false,
    })
    await transport.write(request)
    expect(done()).toBe(false)
    await transport.write(request)
    expect(done()).toBe(true)
  })

  it('fails the transport when the driver sends different bytes', async () => {
    const { transport } = createReplayTransport([{ direction: 'send', bytes: request }], {
      trace: false,
    })
    const read = transport.readFrame()
    const other = Buffer.from(request)
    other[request.length - 1] = 0
    await transport.write(other)
    await expect(read).rejects.toThrow(Db2ProtocolError)
    await expect(read).rejects.toThrow(/step 0 at offset 15/)
  })

  it('fails on a write past the end of the script', async () => {
    const { transport } = createReplayTransport([], { trace: false })
    const read = transport.readFrame()
    await transport.write(request)
    await expect(read).rejects.toThrow(/end of the script/)
  })

  it('replays a hex fixture conversation', async () => {
    const steps = loadConversation('examples/excsat.hex').map((c) => ({
      direction: c.direction!,
      bytes: c.bytes,
    }))
    const { transport, done } = createReplayTransport(steps, { trace: false })
    await transport.write(steps[0]!.bytes)
    expect(done()).toBe(true)
  })
})

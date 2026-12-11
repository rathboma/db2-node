import { describe, expect, it } from 'vitest'
import { Db2ConnectionError, Db2Error, Db2ProtocolError } from '../../../src/errors'

describe('errors', () => {
  it('share the Db2Error base and keep their own names', () => {
    const protocol = new Db2ProtocolError('bad DSS', { offset: 12 })
    const conn = new Db2ConnectionError('CONNECT_TIMEOUT', 'timed out')
    for (const err of [protocol, conn]) {
      expect(err).toBeInstanceOf(Db2Error)
      expect(err).toBeInstanceOf(Error)
    }
    expect(protocol.name).toBe('Db2ProtocolError')
    expect(conn.name).toBe('Db2ConnectionError')
  })

  it('put the offset in protocol error messages', () => {
    expect(new Db2ProtocolError('bad DSS', { offset: 12 }).message).toBe('bad DSS at offset 12')
    expect(new Db2ProtocolError('bad DSS').offset).toBeUndefined()
  })

  it('carry the cause and socket error code', () => {
    const cause = new Error('connect ECONNREFUSED')
    const err = new Db2ConnectionError('CONNECT_FAILED', 'refused', {
      cause,
      syscallCode: 'ECONNREFUSED',
    })
    expect(err.cause).toBe(cause)
    expect(err.code).toBe('CONNECT_FAILED')
    expect(err.syscallCode).toBe('ECONNREFUSED')
    expect(new Db2Error('x').cause).toBeUndefined()
  })
})

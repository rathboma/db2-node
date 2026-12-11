import { describe, expect, it } from 'vitest'
import { Db2Error, Db2SqlError, sqlErrorCode, sqlMessageId } from '../../../src/errors'

describe('Db2SqlError', () => {
  it('builds a message from the SQLCODE, SQLSTATE and tokens', () => {
    const err = new Db2SqlError({
      sqlcode: -104,
      sqlstate: '42601',
      tokens: ['SELEC', 'BEGIN-OF-STATEMENT', 'SELECT'],
    })
    expect(err).toBeInstanceOf(Db2Error)
    expect(err.name).toBe('Db2SqlError')
    expect(err.message).toBe(
      'SQL0104N SQLCODE=-104, SQLSTATE=42601. Tokens: "SELEC", "BEGIN-OF-STATEMENT", "SELECT".',
    )
    expect(err.code).toBe('SYNTAX_ERROR')
    expect(err.messageId).toBe('SQL0104N')
  })

  it('uses message text when it has some', () => {
    const err = new Db2SqlError({
      sqlcode: -204,
      sqlstate: '42704',
      text: 'SQL0204N "X" is an undefined name.',
    })
    expect(err.message).toBe('SQL0204N "X" is an undefined name.')
    expect(err.tokens).toEqual([])
  })

  it('groups common SQLSTATEs', () => {
    expect(sqlErrorCode('42704')).toBe('UNDEFINED_OBJECT')
    expect(sqlErrorCode('23505')).toBe('DUPLICATE_KEY')
    expect(sqlErrorCode('23502')).toBe('CONSTRAINT_VIOLATION')
    expect(sqlErrorCode('22001')).toBe('DATA_ERROR')
    expect(sqlErrorCode('40001')).toBe('ROLLED_BACK')
    expect(sqlErrorCode('58004')).toBe('SQL_ERROR')
  })

  it('formats message ids like the Db2 tools', () => {
    expect(sqlMessageId(-104)).toBe('SQL0104N')
    expect(sqlMessageId(100)).toBe('SQL0100W')
    expect(sqlMessageId(-20237)).toBe('SQL20237N')
  })
})

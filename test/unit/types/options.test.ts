import { describe, expect, it } from 'vitest'
import { DEFAULT_TYPE_OPTIONS, checkTypeOptions, typeOptions } from '../../../src/types'
import type { TypeOptions } from '../../../src/types'

describe('type options', () => {
  it('fills in defaults', () => {
    expect(typeOptions()).toEqual(DEFAULT_TYPE_OPTIONS)
    expect(typeOptions({ bigint: 'bigint' })).toEqual({ ...DEFAULT_TYPE_OPTIONS, bigint: 'bigint' })
  })

  it('lets later layers win field by field, skipping unset fields', () => {
    const connection: Partial<TypeOptions> = { bigint: 'number', dates: 'date' }
    expect(typeOptions(connection, { bigint: 'bigint', dates: undefined })).toEqual({
      bigint: 'bigint',
      decimal: 'string',
      dates: 'date',
    })
    expect(typeOptions(connection, undefined)).toMatchObject(connection)
  })

  it('refuses unknown fields and values', () => {
    expect(() => checkTypeOptions({ bigint: 'int' as never })).toThrow(
      /types.bigint must be one of string, bigint, number/,
    )
    expect(() => checkTypeOptions({ decimals: 'number' } as never)).toThrow(
      /types.decimals is not a type option/,
    )
    expect(() => checkTypeOptions({ toString: 'x' } as never)).toThrow(/not a type option/)
    expect(() => checkTypeOptions({ constructor: undefined } as never)).toThrow(/not a type option/)
    expect(() => checkTypeOptions('string' as never)).toThrow(TypeError)
    expect(() => checkTypeOptions(null as never)).toThrow(TypeError)
    expect(checkTypeOptions(undefined)).toEqual({})
  })
})

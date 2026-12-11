import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../src/encoding'
import { CODE_PAGE_TABLES } from '../../../src/encoding/tables/index.generated'
import { loadHexFixture } from '../../helpers/hex-fixtures'

const ALL_BYTES = Uint8Array.from({ length: 256 }, (_, b) => b)

describe('generated code page tables', () => {
  it.each(CODE_PAGE_TABLES.map((t) => [t.ccsid, t] as const))(
    'CCSID %i is a 256-entry bijection that round-trips every byte',
    (ccsid, page) => {
      expect(page.table).toHaveLength(256)
      expect(new Set(page.table).size).toBe(256)
      const codec = getCodec(ccsid)
      expect(codec.encode(codec.decode(ALL_BYTES))).toEqualBytes(Buffer.from(ALL_BYTES))
    },
  )

  // Golden data from glibc iconv, independent of the Python generator.
  it.each([
    [37, 'codepages/ibm037-iconv.hex'],
    [500, 'codepages/ibm500-iconv.hex'],
    [1047, 'codepages/ibm1047-iconv.hex'],
  ])('CCSID %i matches glibc iconv for all 256 bytes', (ccsid, fixture) => {
    const expected = getCodec(1200).decode(loadHexFixture(fixture))
    expect(getCodec(ccsid).decode(ALL_BYTES)).toBe(expected)
  })

  // Spot checks against the published code pages.
  it.each([
    [850, [0x81, 0x82, 0x9c, 0xd5], 'üé£ı'],
    [912, [0xa1, 0xb1, 0xa9], 'ĄąŠ'],
    [915, [0xb0, 0xd0, 0xa1], 'АаЁ'],
    [923, [0xa4, 0xa6, 0xbc], '€ŠŒ'],
    [1250, [0x8a, 0x9a, 0xa5], 'ŠšĄ'],
    [1251, [0xc0, 0xe0, 0x88], 'Аа€'],
    // National EBCDIC code pages (z/OS, IBM i), from IBM's published charts.
    [273, [0x4a, 0x5a, 0xa1, 0xd0], 'ÄÜßü'],
    [278, [0x5b, 0x7b, 0x7c], 'ÅÄÖ'],
    [280, [0x4a, 0x5a, 0x7b], '°é£'],
    [284, [0x4a, 0x5a, 0x7b], '[]Ñ'],
    [285, [0x4a, 0x5b, 0xb1], '$£['],
    [1140, [0x9f, 0xc1], '€A'],
    [1141, [0x9f, 0x4a], '€Ä'],
    [1142, [0x5a, 0x5b], '€Å'],
    [1143, [0x5a, 0x5b], '€Å'],
    [1144, [0x9f, 0x7b], '€£'],
    [1145, [0x9f, 0x7b], '€Ñ'],
    [1146, [0x9f, 0x5b], '€£'],
    [1147, [0x9f, 0x7b], '€£'],
    [1148, [0x9f, 0x4a], '€['],
    [1149, [0x9f, 0x5f], '€Ö'],
  ])('CCSID %i decodes %j as %s and back', (ccsid, bytes, text) => {
    const codec = getCodec(ccsid)
    expect(codec.decode(Buffer.from(bytes))).toBe(text)
    expect(codec.encode(text)).toEqualBytes(Buffer.from(bytes))
  })
})

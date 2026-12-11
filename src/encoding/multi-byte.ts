import { TextDecoder } from 'node:util'
import { textStream } from './unicode'
import { UnsupportedCcsidError } from '../errors/encoding-error'
import type { Codec } from './codec'
import { clampRange } from './codec'

/**
 * CCSIDs of non-Unicode Db2 databases in East Asian locales, decoded with the
 * WHATWG decoders built into Node and Electron (`TextDecoder`, which needs
 * ICU). A database reports three CCSIDs (single-byte, double-byte and mixed,
 * e.g. 1114/1385/1386 for GBK); all three decode with the mixed decoder,
 * because the double-byte ranges are the same and the single-byte part is
 * ASCII-compatible.
 *
 * The WHATWG decoders are the Windows/web flavours: `shift_jis` is Windows-31J
 * (so IBM-943 0x8160 decodes to U+FF5E, not IBM's U+301C wave dash) and `big5`
 * is Big5-HKSCS. Close enough for reading data; exact IBM tables can replace
 * them later if needed.
 *
 * These codecs are decode-only: Node has no encoders for them, and the driver
 * sends its own data as UTF-8 / UTF-16 with CCSIDs the server converts from.
 */
const MULTI_BYTE: ReadonlyArray<readonly [ccsid: number, label: string, name: string]> = [
  // Japanese
  [943, 'shift_jis', 'Japanese Shift-JIS (IBM-943)'],
  [941, 'shift_jis', 'Japanese DBCS for IBM-943'],
  [897, 'shift_jis', 'Japanese SBCS (JIS X 0201)'],
  [1041, 'shift_jis', 'Japanese SBCS (JIS X 0201, extended)'],
  [954, 'euc-jp', 'Japanese EUC'],
  [895, 'euc-jp', 'Japanese SBCS for EUC (JIS X 0201 Roman)'],
  // Simplified Chinese
  [1386, 'gbk', 'Simplified Chinese GBK'],
  [1385, 'gbk', 'Simplified Chinese DBCS for GBK'],
  [1114, 'gbk', 'Simplified Chinese SBCS for GBK'],
  [1383, 'gbk', 'Simplified Chinese EUC (GB 2312)'],
  [1382, 'gbk', 'Simplified Chinese DBCS for EUC'],
  [1115, 'gbk', 'Simplified Chinese SBCS'],
  [5488, 'gb18030', 'Simplified Chinese GB 18030'],
  [1392, 'gb18030', 'Simplified Chinese GB 18030'],
  // Korean
  [970, 'euc-kr', 'Korean EUC'],
  [971, 'euc-kr', 'Korean DBCS for EUC'],
  [1363, 'euc-kr', 'Korean Windows (UHC)'],
  [1362, 'euc-kr', 'Korean DBCS for UHC'],
  [1088, 'euc-kr', 'Korean SBCS'],
  // Traditional Chinese
  [950, 'big5', 'Traditional Chinese Big5'],
  [947, 'big5', 'Traditional Chinese DBCS for Big5'],
  [1370, 'big5', 'Traditional Chinese Big5 with euro'],
]

export const MULTI_BYTE_CCSIDS: readonly number[] = MULTI_BYTE.map(([ccsid]) => ccsid)

/** Codec for a multi-byte CCSID, or undefined if unknown or this runtime lacks the decoder. */
export function createMultiByteCodec(ccsid: number): Codec | undefined {
  const entry = MULTI_BYTE.find(([c]) => c === ccsid)
  if (!entry) return undefined
  const [, label, name] = entry
  const decoder = tryDecoder(label)
  if (!decoder) return undefined
  return {
    ccsid,
    name,
    canEncode: false,
    decode: (bytes, start, end) => {
      const [s, e] = clampRange(bytes.length, start, end)
      return decoder.decode(bytes.subarray(s, e))
    },
    encode: () => {
      throw new UnsupportedCcsidError(ccsid, 'encode', `${name} is decode-only; send UTF-8`)
    },
    streamDecoder: () => textStream(new TextDecoder(label)),
  }
}

function tryDecoder(label: string): TextDecoder | undefined {
  try {
    // Non-fatal: invalid sequences decode to U+FFFD, like every other codec.
    return new TextDecoder(label)
  } catch {
    return undefined // Node built without full ICU
  }
}

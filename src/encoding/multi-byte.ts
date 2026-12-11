import { TextDecoder } from 'node:util'
import { UnsupportedCcsidError } from '../errors/encoding-error'
import type { Codec } from './codec'

/**
 * Mixed (SBCS + DBCS) and double-byte CCSIDs used by non-Unicode Db2
 * databases, decoded with the WHATWG decoders built into Node and Electron
 * (`TextDecoder`, which needs ICU). Each CCSID maps to the standard encoding
 * IBM documents as its equivalent. These codecs are decode-only: Node has no
 * encoders for them, and the driver sends its own data as UTF-8 / UTF-16 with
 * CCSIDs the server converts from.
 */
const MULTI_BYTE: ReadonlyArray<readonly [ccsid: number, label: string, name: string]> = [
  [943, 'shift_jis', 'Japanese Shift-JIS (IBM-943)'],
  [941, 'shift_jis', 'Japanese DBCS for IBM-943'],
  [954, 'euc-jp', 'Japanese EUC'],
  [1386, 'gbk', 'Simplified Chinese GBK'],
  [1383, 'gbk', 'Simplified Chinese EUC (GB 2312)'],
  [5488, 'gb18030', 'Simplified Chinese GB 18030'],
  [1392, 'gb18030', 'Simplified Chinese GB 18030'],
  [970, 'euc-kr', 'Korean EUC'],
  [1363, 'euc-kr', 'Korean Windows (UHC)'],
  [950, 'big5', 'Traditional Chinese Big5'],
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
    decode: (bytes) => decoder.decode(bytes),
    encode: () => {
      throw new UnsupportedCcsidError(ccsid, 'encode', `${name} is decode-only; send UTF-8`)
    },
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

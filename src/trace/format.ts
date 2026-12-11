import { describeCodePoint } from './codepoint-names'
import { toAscii, toHex } from './hex'
import { SECRET_CONTAINERS, SECRET_PARAMS, findSecretCodePoint } from './secrets'
import { walkDss } from './walk'
import type { TraceDss, TraceObject } from './walk'

// DRDA DSS types. 4 is the encrypted object DSS (Derby GDSFMT_ENCOBJDSS;
// Wireshark calls it CMNDSS).
const DSS_TYPES: Record<number, string> = {
  1: 'RQSDSS',
  2: 'RPYDSS',
  3: 'OBJDSS',
  4: 'ENCOBJDSS',
  5: 'NORPYDSS',
}

export interface FormatOptions {
  /** Leaf data bytes shown before eliding. Default 64. */
  maxDataBytes?: number
}

/**
 * Annotated, secret-masked description of the DSS frames in `buf`:
 *
 *     RQSDSS corr=1 chained len=60 @0000
 *       EXCSAT (X'1041') len=54 @0006
 *         EXTNAM (X'115E') len=10 @000a  87 a4 ... |....|
 *
 * `buf` should hold whole DSS frames. Bytes that do not start with a DSS
 * header are never shown, because they may be the middle of a password.
 */
export function formatDss(buf: Uint8Array, options: FormatOptions = {}): string[] {
  const max = options.maxDataBytes ?? 64
  const lines: string[] = []
  for (const frame of walkDss(buf)) {
    lines.push(frameLine(frame))
    for (const obj of frame.objects) formatObject(obj, 1, false, max, lines)
    if (frame.rest && frame.rest.length > 0) lines.push(`  ${restLine(frame, frame.rest, max)}`)
  }
  return lines
}

function frameLine(f: TraceDss): string {
  const parts = [DSS_TYPES[f.type] ?? `DSS type=${f.type}`, `corr=${f.correlationId}`]
  if (f.chained) parts.push('chained')
  if (f.sameCorrelator) parts.push('same-corr')
  if (f.continueOnError) parts.push('continue-on-error')
  if (f.segmented) parts.push('segmented')
  parts.push(`len=${f.length}`, `@${offset(f.offset)}`)
  if (f.error) parts.push(`!! ${f.error}`)
  return parts.join(' ')
}

function restLine(f: TraceDss, rest: Uint8Array, max: number): string {
  if (f.encrypted) return `encrypted ${rest.length} bytes`
  if (f.error === 'not a DSS header') return `raw ${rest.length} bytes [not shown]`
  return `raw ${rest.length} bytes  ${maskedPreview(rest, max)}`
}

function formatObject(
  obj: TraceObject,
  depth: number,
  inSecret: boolean,
  max: number,
  out: string[],
) {
  const indent = '  '.repeat(depth)
  const head = `${indent}${describeCodePoint(obj.codePoint)} len=${obj.length} @${offset(obj.offset)}`
  const container = SECRET_CONTAINERS.has(obj.codePoint)
  // A security object whose payload did not parse into parameters is masked whole.
  if (SECRET_PARAMS.has(obj.codePoint) || (container && !obj.children && obj.data.length > 0)) {
    out.push(`${head}  [masked ${obj.data.length} bytes]`)
    return
  }
  if (obj.children) {
    out.push(head)
    for (const child of obj.children)
      formatObject(child, depth + 1, inSecret || container, max, out)
    return
  }
  if (!obj.data.length) out.push(head)
  else if (inSecret) out.push(`${head}  ${maskedPreview(obj.data, max)}`)
  else out.push(`${head}  ${dataPreview(obj.data, max)}`)
}

/** Preview that hides everything from the first secret-bearing code point on. */
function maskedPreview(data: Uint8Array, max: number): string {
  const at = findSecretCodePoint(data)
  if (at === undefined) return dataPreview(data, max)
  const masked = `[masked ${data.length - at} bytes]`
  return at === 0 ? masked : `${dataPreview(data.subarray(0, at), max)}  ${masked}`
}

function dataPreview(data: Uint8Array, max: number): string {
  const shown = data.subarray(0, max)
  const more = data.length > max ? ` ... +${data.length - max} bytes` : ''
  return `${toHex(shown)}${more}  |${toAscii(shown)}|`
}

function offset(n: number): string {
  return n.toString(16).padStart(4, '0')
}

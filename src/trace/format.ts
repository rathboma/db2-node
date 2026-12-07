import { describeCodePoint } from './codepoint-names'
import { toAscii, toHex } from './hex'
import { SECRET_CONTAINERS, SECRET_PARAMS } from './secrets'
import { walkDss } from './walk'
import type { TraceDss, TraceObject } from './walk'

const DSS_TYPES: Record<number, string> = {
  1: 'RQSDSS',
  2: 'RPYDSS',
  3: 'OBJDSS',
  4: 'CMNDSS',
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
 */
export function formatDss(buf: Uint8Array, options: FormatOptions = {}): string[] {
  const max = options.maxDataBytes ?? 64
  const lines: string[] = []
  for (const frame of walkDss(buf)) {
    lines.push(frameLine(frame))
    for (const obj of frame.objects) formatObject(obj, 1, max, lines)
    if (frame.rest && frame.rest.length > 0) {
      lines.push(`  raw ${frame.rest.length} bytes  ${dataPreview(frame.rest, max)}`)
    }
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

function formatObject(obj: TraceObject, depth: number, max: number, out: string[]) {
  const indent = '  '.repeat(depth)
  const head = `${indent}${describeCodePoint(obj.codePoint)} len=${obj.length} @${offset(obj.offset)}`
  // A security object whose payload did not parse into parameters is masked whole.
  const unparsedSecret = SECRET_CONTAINERS.has(obj.codePoint) && !obj.children
  if (SECRET_PARAMS.has(obj.codePoint) || (unparsedSecret && obj.data.length > 0)) {
    out.push(`${head}  [masked ${obj.data.length} bytes]`)
    return
  }
  if (obj.children) {
    out.push(head)
    for (const child of obj.children) formatObject(child, depth + 1, max, out)
    return
  }
  out.push(obj.data.length ? `${head}  ${dataPreview(obj.data, max)}` : head)
}

function dataPreview(data: Uint8Array, max: number): string {
  const shown = data.subarray(0, max)
  const more = data.length > max ? ` ... +${data.length - max} bytes` : ''
  return `${toHex(shown)}${more}  |${toAscii(shown)}|`
}

function offset(n: number): string {
  return n.toString(16).padStart(4, '0')
}

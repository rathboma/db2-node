/** Hex formatting helpers shared by trace output and test fixtures. */

/** `d0 01 00 01` style hex for a buffer. */
export function toHex(buf: Uint8Array): string {
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join(' ')
}

/** Printable ASCII view of a buffer, with `.` for anything else. */
export function toAscii(buf: Uint8Array): string {
  return Array.from(buf, (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('')
}

/** 4-digit uppercase code point notation used by the DDM spec, e.g. `X'1041'`. */
export function formatCodePoint(cp: number): string {
  return `X'${cp.toString(16).toUpperCase().padStart(4, '0')}'`
}

export interface HexDumpOptions {
  /** Bytes per line. Default 16. */
  width?: number
  /** Offset added to the printed addresses. Default 0. */
  baseOffset?: number
}

/** Classic hex dump: `0000  d0 41 00 01 ...  |.A..|`, one line per `width` bytes. */
export function hexDump(buf: Uint8Array, options: HexDumpOptions = {}): string[] {
  const width = options.width ?? 16
  const base = options.baseOffset ?? 0
  const lines: string[] = []
  for (let i = 0; i < buf.length; i += width) {
    const chunk = buf.subarray(i, i + width)
    const addr = (base + i).toString(16).padStart(4, '0')
    const hex = toHex(chunk).padEnd(width * 3 - 1, ' ')
    lines.push(`${addr}  ${hex}  |${toAscii(chunk)}|`)
  }
  return lines
}

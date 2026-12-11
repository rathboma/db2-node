import { formatDss } from './format'

/** Receives one line of trace output. */
export type TraceSink = (line: string) => void

/**
 * `true` logs to stderr, a function receives each line, `false` turns tracing
 * off even when `BETTER_DB2_TRACE` is set. Unset follows `BETTER_DB2_TRACE=1`.
 */
export type TraceOption = boolean | TraceSink

export type Direction = 'send' | 'recv'

export interface Tracer {
  readonly enabled: boolean
  /**
   * Log whole DSS frames written to or read from the socket. Pass frames from
   * the framer, not raw socket chunks: bytes that do not start at a DSS
   * header are not shown, so a split frame would be hidden from the trace.
   */
  bytes(direction: Direction, buf: Uint8Array): void
  /** Log a free-form event, such as connect or close. */
  event(message: string): void
}

const disabled: Tracer = { enabled: false, bytes: () => {}, event: () => {} }

const stderrSink: TraceSink = (line) => {
  process.stderr.write(`${line}\n`)
}

/** Whether `BETTER_DB2_TRACE` asks for tracing. */
export function traceFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.BETTER_DB2_TRACE?.trim().toLowerCase()
  return v !== undefined && v !== '' && v !== '0' && v !== 'false' && v !== 'off'
}

/** Build a tracer from a connection's `trace` option and the environment. */
export function createTracer(option?: TraceOption, env: NodeJS.ProcessEnv = process.env): Tracer {
  const sink = resolveSink(option, env)
  if (!sink) return disabled
  let seq = 0
  return {
    enabled: true,
    bytes(direction, buf) {
      const arrow = direction === 'send' ? '>>' : '<<'
      sink(`better-db2 #${++seq} ${arrow} ${direction} ${buf.length} bytes`)
      for (const line of formatDss(buf)) sink(`  ${line}`)
    },
    event(message) {
      sink(`better-db2 #${++seq} -- ${message}`)
    },
  }
}

function resolveSink(
  option: TraceOption | undefined,
  env: NodeJS.ProcessEnv,
): TraceSink | undefined {
  if (typeof option === 'function') return option
  if (option === false) return undefined
  if (option === true || traceFromEnv(env)) return stderrSink
  return undefined
}

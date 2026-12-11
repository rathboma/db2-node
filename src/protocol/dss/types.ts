// DDM: DSS format byte, Open Group C116. The low nibble is the DSS type and
// the high nibble holds the chaining flags.

/** DSS types (low nibble of the format byte). */
export const DssType = {
  /** RQSDSS: a command. */
  REQUEST: 1,
  /** RPYDSS: a reply message (`*RM`) or reply data. */
  REPLY: 2,
  /** OBJDSS: command or reply data objects (SQLSTT, SQLDTA, QRYDTA, ...). */
  OBJECT: 3,
  /** Encrypted object DSS: the payload is ciphertext (Derby GDSFMT_ENCOBJDSS). */
  ENCRYPTED: 4,
  /** RQSDSS that wants no reply. */
  REQUEST_NO_REPLY: 5,
} as const

export type DssType = (typeof DssType)[keyof typeof DssType]

/** Chaining flags (high nibble of the format byte). */
export const DssFlag = {
  /** Another DSS follows in this chain. */
  CHAINED: 0x40,
  /** Keep running the chain after an error in this request. Needs CHAINED. */
  CONTINUE_ON_ERROR: 0x20,
  /** The next DSS in the chain has the same correlation id. Needs CHAINED. */
  SAME_CORRELATOR: 0x10,
} as const

/** Header fields of one DSS. */
export interface DssHeader {
  type: DssType
  correlationId: number
  chained: boolean
  continueOnError: boolean
  sameCorrelator: boolean
}

/** A decoded DSS: its header and its payload with continuation headers removed. */
export interface Dss extends DssHeader {
  /** The DDM objects carried by the DSS (or ciphertext for ENCRYPTED). */
  payload: Uint8Array
  /** Offset of the DSS in the decoded buffer. */
  offset: number
  /** Bytes on the wire, continuation headers included. */
  wireLength: number
  /** True when the payload was split across continuation segments. */
  segmented: boolean
}

export function isDssType(n: number): n is DssType {
  return n >= DssType.REQUEST && n <= DssType.REQUEST_NO_REPLY
}

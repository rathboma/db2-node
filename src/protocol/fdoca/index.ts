// FD:OCA: row descriptors (QRYDSC, FDODSC) and the rows they describe
// (QRYDTA, FDODTA). See README.md#2-codecs-srcprotocol-srctypes-srcencoding.
export { DRDA_TYPES, drdaTypeName } from './drda-types'
export type { CharSet, DrdaType, FieldKind } from './drda-types'
export { fieldDescriptor } from './layout'
export type { FieldDescriptor, RowLayout } from './layout'
export { parseRowDescriptor } from './descriptor'
export { RowDecoder } from './row-decoder'
export type { Row, RowDecoderOptions } from './row-decoder'
export type { SessionCcsids } from './cells'
export { EXTDTA_FOLLOWS, LOB_PLACEHOLDER, encodeCell } from './encode'

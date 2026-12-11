// FD:OCA: row descriptors (QRYDSC, FDODSC) and the cells of the rows they
// describe; protocol/sql/row-decoder.ts reads whole QRYDTA rows. See README.md#2-codecs-srcprotocol-srctypes-srcencoding.
export { DRDA_TYPES, drdaTypeName } from './drda-types'
export type { CharSet, DrdaType, FieldKind } from './drda-types'
export { fieldDescriptor } from './layout'
export type { FieldDescriptor, RowLayout } from './layout'
export { parseRowDescriptor } from './descriptor'
export { Cursor, LobReference, charCodec, decodeCell } from './cells'
export type { CellContext, PendingLob, SessionCcsids } from './cells'
export { EXTDTA_FOLLOWS, LOB_PLACEHOLDER, encodeCell } from './encode'

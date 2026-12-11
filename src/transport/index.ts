// Transport: sockets, TLS and cutting the byte stream into DSS frames.
export type { ReadFrameOptions, Transport } from './types'
export { StreamTransport } from './stream-transport'
export type { StreamTransportOptions } from './stream-transport'
export { connectSocket } from './socket'
export type { SocketTransportOptions, TlsOptions } from './socket'
export { createMemoryTransport, createReplayTransport, MemoryPeer } from './memory'
export type { ReplayStep } from './memory'
export { DssFrameSplitter, DEFAULT_MAX_FRAME_BYTES } from './frame-splitter'
export type { FrameSplitterOptions } from './frame-splitter'
export {
  DSS_CONTINUATION_HEADER_LENGTH,
  DSS_CONTINUES,
  DSS_HEADER_LENGTH,
  DSS_MAGIC,
  DSS_MAX_SEGMENT,
  newFrameScanState,
  scanFrame,
} from './frame-scan'
export type { FrameScanState } from './frame-scan'

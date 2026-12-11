// DSS codec: the 6-byte Data Stream Structure header, continuation and chains.
export { DssFlag, DssType, isDssType } from './types'
export type { Dss, DssHeader } from './types'
export { encodeDss } from './encode'
export type { DssFields } from './encode'
export { decodeDss, decodeDssFrames } from './decode'
export { buildRequestChain } from './chain'
export type { ChainEntry, RequestChain } from './chain'
export { ReplyCollector, collectReplies } from './reply-collector'

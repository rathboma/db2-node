import { CP, readDdmObjects } from '../../src/protocol/ddm'
import { decodeDss } from '../../src/protocol/dss'
import { DssFrameSplitter } from '../../src/transport/frame-splitter'
import type { Direction } from './hex-fixtures'
import { loadConversation } from './hex-fixtures'

export interface RecordedObject {
  direction: Direction
  codePoint: number
  data: Uint8Array
}

/** Every DDM object of a recorded conversation, in order, with continued DSSs joined. */
export function recordedObjects(name: string): RecordedObject[] {
  return fixtureObjects(`recorded/${name}.hex`)
}

/** Every DDM object of a conversation fixture (`zos/query-ebcdic.hex`), in order. */
export function fixtureObjects(file: string): RecordedObject[] {
  const splitters = { send: new DssFrameSplitter(), recv: new DssFrameSplitter() }
  const out: RecordedObject[] = []
  for (const chunk of loadConversation(file)) {
    const direction = chunk.direction!
    for (const frame of splitters[direction].push(chunk.bytes)) {
      for (const obj of readDdmObjects(decodeDss(frame).payload)) {
        out.push({ direction, codePoint: obj.codePoint, data: obj.data })
      }
    }
  }
  return out
}

/** Data of every received object with this code point. */
export const received = (objects: RecordedObject[], codePoint: number) =>
  objects.filter((o) => o.direction === 'recv' && o.codePoint === codePoint).map((o) => o.data)

/** Data of every sent object with this code point. */
export const sent = (objects: RecordedObject[], codePoint: number) =>
  objects.filter((o) => o.direction === 'send' && o.codePoint === codePoint).map((o) => o.data)

export { CP }

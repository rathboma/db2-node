import { getCodec, guessDdmCcsid } from '../../encoding'
import type { Codec } from '../../encoding'
import { Db2ProtocolError } from '../../errors'
import { CP, DdmWriter, parameterMap } from '../ddm'
import type { DdmObject } from '../ddm'
import { writeString } from './ddm-strings'

/** A DDM manager and the level the client asks for or the server supports. */
export type ManagerLevels = ReadonlyMap<number, number>

export interface ExcsatRequest {
  /** External name of this client process (EXTNAM). */
  extnam: string
  /** Name of the client machine (SRVNAM). */
  srvnam: string
  /** Client product class (SRVCLSNM). */
  srvclsnm: string
  /** Client product release level (SRVRLSLV). */
  srvrlslv: string
  /** Managers and levels to negotiate (MGRLVLLS), in the order sent. */
  managers: ManagerLevels
}

/** DDM: EXCSAT (X'1041'), exchange server attributes. Strings use `codec` (CCSID 500). */
export function buildExcsat(req: ExcsatRequest, codec: Codec): Buffer {
  const w = new DdmWriter().begin(CP.EXCSAT)
  writeString(w, CP.EXTNAM, req.extnam, codec)
  writeString(w, CP.SRVNAM, req.srvnam, codec)
  writeString(w, CP.SRVRLSLV, req.srvrlslv, codec)
  w.begin(CP.MGRLVLLS)
  for (const [manager, level] of req.managers) w.u16(manager).u16(level)
  w.end()
  writeString(w, CP.SRVCLSNM, req.srvclsnm, codec)
  return w.end().finish()
}

/** What the server says about itself in EXCSATRD. */
export interface ServerAttributes {
  extnam: string | undefined
  srvnam: string | undefined
  /** Server product class, e.g. `QDB2/LINUXX8664`. */
  srvclsnm: string | undefined
  /** Server product release level, e.g. `SQL11058`. */
  srvrlslv: string | undefined
  /** Manager levels the server agreed to. */
  managers: ManagerLevels
}

/**
 * DDM: EXCSATRD (X'1443'). Its strings are decoded with guessDdmCcsid(),
 * because whether the server already uses the negotiated Unicode CCSID in
 * this reply differs between servers.
 */
export function parseExcsatrd(obj: DdmObject): ServerAttributes {
  if (obj.codePoint !== CP.EXCSATRD) {
    throw new Db2ProtocolError('expected EXCSATRD', { offset: obj.offset })
  }
  const params = parameterMap(obj)
  const text = (cp: number) => {
    const p = params.get(cp)
    return p ? decodeGuessed(p.data) : undefined
  }
  const mgr = params.get(CP.MGRLVLLS)
  return {
    extnam: text(CP.EXTNAM),
    srvnam: text(CP.SRVNAM),
    srvclsnm: text(CP.SRVCLSNM),
    srvrlslv: text(CP.SRVRLSLV),
    managers: mgr ? parseManagerLevels(mgr) : new Map(),
  }
}

function decodeGuessed(data: Uint8Array): string {
  return getCodec(guessDdmCcsid(data)).decode(data).trimEnd()
}

/** MGRLVLLS: pairs of 2-byte manager code point and 2-byte level. */
export function parseManagerLevels(obj: DdmObject): Map<number, number> {
  const { data } = obj
  if (data.length % 4 !== 0) {
    throw new Db2ProtocolError(`MGRLVLLS length ${data.length} is not a multiple of 4`, {
      offset: obj.offset,
    })
  }
  const levels = new Map<number, number>()
  for (let i = 0; i < data.length; i += 4) {
    levels.set((data[i]! << 8) | data[i + 1]!, (data[i + 2]! << 8) | data[i + 3]!)
  }
  return levels
}

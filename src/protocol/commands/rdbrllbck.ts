import { CP, DdmWriter } from '../ddm'

/**
 * DDM: RDBRLLBCK (X'200F'), roll back the unit of work. No parameters; the
 * reply is ENDUOWRM (see parseEnduowrm in rdbcmm.ts) with UOWDSP 2.
 */
export function buildRdbrllbck(): Buffer {
  return new DdmWriter().begin(CP.RDBRLLBCK).end().finish()
}

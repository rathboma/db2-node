// Statements: running SQL on a session. See README.md#5-statements-srcstatement.
export { executeImmediate } from './execute-immediate'
export { commit, rollback } from './unit-of-work'
export { executeResult, warningsOf } from './result'
export type { ExecuteResult, SqlWarning } from './result'
export { setSpecialRegisters, specialRegisterStatements } from './special-registers'
export type { SpecialRegisters } from './special-registers'

/**
 * Recording scenarios. Each runs IBM's CLP inside the test container against
 * a database alias catalogued at the recording proxy, so the fixture holds
 * what IBM's own client sends and what the server answers. `connect`,
 * `user` and `password` are filled in by the recorder.
 */

export interface Scenario {
  /** Fixture file name under test/fixtures/recorded/, without `.hex`. */
  name: string
  description: string
  /** CLP commands to run after connecting. */
  commands: string[]
  /** Connect with a wrong password instead (the connection then fails). */
  badPassword?: boolean
}

export const SCENARIOS: Scenario[] = [
  {
    name: 'connect',
    description: 'Connect with USRIDPWD and disconnect.',
    commands: [],
  },
  {
    name: 'connect-bad-password',
    description: 'Connect with a wrong password: SECCHKRM reports the failure.',
    commands: [],
    badPassword: true,
  },
  {
    name: 'simple-query',
    description: 'SELECT with integer and string columns, three rows including NULLs.',
    commands: ['SELECT ID, C_INTEGER, C_VARCHAR FROM DB2NODE.ALL_TYPES ORDER BY ID'],
  },
  {
    name: 'values-one',
    description: 'The smallest query: VALUES 1.',
    commands: ['VALUES 1'],
  },
  {
    name: 'execute-immediate',
    description: 'DDL and DML without results: CREATE, INSERT, DROP.',
    commands: [
      'CREATE TABLE DB2NODE.RECORDER_TMP (ID INTEGER, NAME VARCHAR(20))',
      "INSERT INTO DB2NODE.RECORDER_TMP VALUES (1, 'one'), (2, 'two')",
      'DROP TABLE DB2NODE.RECORDER_TMP',
    ],
  },
  {
    name: 'error-undefined-table',
    description: 'Query of a missing table: SQLCODE -204, SQLSTATE 42704.',
    commands: ['SELECT * FROM DB2NODE.NO_SUCH_TABLE'],
  },
  {
    name: 'error-syntax',
    description: 'Statement with a syntax error: SQLCODE -104, SQLSTATE 42601.',
    commands: ['SELEC 1 FROM SYSIBM.SYSDUMMY1'],
  },
]

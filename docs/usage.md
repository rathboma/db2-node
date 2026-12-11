# Using better-db2

A guide to the public API, with examples. Every type and method is also in the
API reference (`pnpm docs:api` writes it to `docs/api/`).

- [Connecting](#connecting)
- [Running SQL](#running-sql)
- [Rows, columns and types](#rows-columns-and-types)
- [Streaming large results](#streaming-large-results)
- [Large objects (LOBs)](#large-objects-lobs)
- [Prepared statements](#prepared-statements)
- [Stored procedures and batches](#stored-procedures-and-batches)
- [Transactions](#transactions)
- [Connection pool](#connection-pool)
- [Session settings](#session-settings)
- [Errors](#errors)
- [Closing](#closing)
- [Db2 for z/OS and IBM i](#db2-for-zos-and-ibm-i)

## Connecting

```ts
import { connect } from 'better-db2'

const conn = await connect({
  host: 'db.example.com',
  port: 50000, // default
  database: 'SAMPLE',
  user: 'db2inst1',
  password: process.env.DB2_PASSWORD!,
})
console.log(conn.server.product, conn.server.version) // 'LUW', '11.5.8'
```

Or with a CLI-style connection string:

```ts
const conn = await connect(
  'DATABASE=SAMPLE;HOSTNAME=db.example.com;PORT=50000;UID=db2inst1;PWD=secret',
)
```

Useful options (see `ConnectOptions` for all of them):

| Option                                       | Default            |                                                                                                                                                |
| -------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `ssl`                                        | `false`            | `true`, or Node TLS options (`ca`, `servername`, ...). String key `SECURITY=SSL`.                                                              |
| `securityMechanism`                          | `'auto'`           | `'USRIDPWD'` (clear text, use with TLS) or `'EUSRIDPWD'` (encrypted). `auto` encrypts on plain TCP when the server allows it, else clear text. |
| `encryptionAlgorithm`                        | `'auto'`           | Cipher for `EUSRIDPWD`: `'AES'` or `'DES'`. `auto` tries AES, then DES. String key `AUTHENTICATION=SERVER_ENCRYPT_AES`.                        |
| `connectTimeout`                             | `30000`            | ms for the TCP/TLS connect, and again for the handshake.                                                                                       |
| `signal`                                     |                    | An `AbortSignal` that cancels the connect.                                                                                                     |
| `autocommit`                                 | `true`             | Commit after every statement.                                                                                                                  |
| `isolation`                                  | `'CS'`             | `'UR'`, `'CS'`, `'RS'` or `'RR'`.                                                                                                              |
| `currentSchema`, `currentPath`, `clientInfo` |                    | Applied right after connecting.                                                                                                                |
| `types`                                      |                    | Type mapping for every query, see [below](#rows-columns-and-types).                                                                            |
| `trace`                                      | `BETTER_DB2_TRACE` | Protocol trace: `true` (stderr) or a function that gets each line. Never shows the password.                                                   |

## Running SQL

`execute()` runs a statement that returns no rows. `?` markers take values from an
array.

```ts
await conn.execute('CREATE TABLE app.items (id INT NOT NULL PRIMARY KEY, name VARCHAR(40))')
const { rowCount } = await conn.execute('INSERT INTO app.items VALUES (?, ?)', [1, 'apple'])
```

`query()` runs a statement and reads every row:

```ts
const { rows, columns, rowCount, warnings } = await conn.query(
  'SELECT id, name FROM app.items WHERE id > ?',
  [0],
)
rows[0] // { ID: 1, NAME: 'apple' }
```

`query()` also runs statements without rows (then `rows` is empty and `rowCount` is the
number of rows changed), so a SQL editor can send whatever the user typed to it.

Parameter types come from the statement's description. To force one, use `typed()`:

```ts
import { typed } from 'better-db2'
await conn.execute('UPDATE app.prices SET amount = ?', [
  typed('DECIMAL', '1.50', { precision: 9, scale: 2 }),
])
```

Statement methods (`query`, `execute`, `prepare`, `cursor`, `stream`, `commit`, ...)
take `signal` (an `AbortSignal`) and `timeout` (ms) options, and `conn.cancel()`
cancels whatever is running. A cancelled statement fails with `code: 'CANCELLED'`
and the connection stays usable where the server can interrupt it.

## Rows, columns and types

Rows are objects keyed by column name (Db2 folds unquoted names to upper case). With
`{ rowMode: 'array' }` they are arrays in column order, which keeps columns with the
same name apart. The row type follows the option:

```ts
const a = await conn.query('SELECT 1 AS N FROM SYSIBM.SYSDUMMY1')
a.rows[0].N // rows: Record<string, unknown>[]
const b = await conn.query('VALUES (1, 2)', [], { rowMode: 'array' })
b.rows[0][1] // rows: unknown[][]

interface Item {
  ID: number
  NAME: string | null
}
const c = await conn.query<Item>('SELECT id, name FROM app.items')
c.rows[0].NAME // rows: Item[] (your claim; the driver does not check it)
```

`cursor()`, `stream()` and `PreparedStatement.open()` take the same type argument.

`columns` describes each result column: `name`, `typeName` (SYSCAT spelling, e.g.
`VARCHAR`, `TIMESTAMP`, `CHAR FOR BIT DATA`), `nullable`, `length`, `precision`,
`scale`, `ccsid`, and where known `schema`, `table` and `baseColumn`.

Values keep their exact meaning by default:

| Db2 type                                  | JavaScript                                            | Option                              |
| ----------------------------------------- | ----------------------------------------------------- | ----------------------------------- |
| SMALLINT, INTEGER, REAL, DOUBLE           | `number`                                              |                                     |
| BIGINT                                    | `string`                                              | `bigint: 'bigint' \| 'number'`      |
| DECIMAL, NUMERIC, DECFLOAT                | `string`                                              | `decimal: 'number'`                 |
| DATE, TIMESTAMP                           | `string` (`2024-02-29`, `2024-02-29 13:45:30.123456`) | `dates: 'date'` (local time `Date`) |
| TIME                                      | `string` (`13:45:30`)                                 |                                     |
| CHAR, VARCHAR, GRAPHIC, CLOB, DBCLOB, XML | `string`                                              |                                     |
| BINARY, VARBINARY, FOR BIT DATA, BLOB     | `Buffer`                                              |                                     |
| BOOLEAN                                   | `number` `0` / `1`                                    |                                     |
| NULL                                      | `null`                                                |                                     |

Set the options for a connection, a query, or both; the query's win field by field:

```ts
const conn = await connect({ ...options, types: { bigint: 'bigint', dates: 'date' } })
await conn.query('SELECT total FROM app.orders', [], { types: { decimal: 'number' } })
```

BLOB, CLOB, DBCLOB and XML values are read whole by default, however large; they can
also be streamed. See [Large objects](#large-objects-lobs).

## Streaming large results

`stream()` returns a Node `Readable` in object mode. It is also an async iterable:

```ts
for await (const row of conn.stream('SELECT * FROM app.big_table')) {
  if (done(row)) break // closes the cursor on the server before the loop ends
}
```

Rows are fetched one query block at a time (`blockSize`, default 256 KiB) as the
reader asks for them, so memory stays bounded and a slow consumer slows the fetch.
It works with `pipeline()`:

```ts
import { pipeline } from 'node:stream/promises'
await pipeline(conn.stream('SELECT * FROM app.items'), toCsv(), createWriteStream('items.csv'))
```

The query starts on the first read. Every error, bad arguments included, arrives as
the stream's `'error'` (or the loop's exception), after the rows fetched before it.
To stop a stream, `break` or `stream.destroy()`: the cursor is closed and the
connection stays in step. A `signal` or `timeout` cancels the query on the server
instead, which suits a GUI's Cancel button for a query still running. `stream.columns` is set and a
`'columns'` event emitted before the first row.

`cursor()` gives the same rows without Node streams, with `columns` known as soon as
it resolves. A result grid can take a page at a time:

```ts
const cursor = await conn.cursor('SELECT * FROM app.big_table', { blockSize: 64 * 1024 })
try {
  showColumns(cursor.columns)
  showRows(await cursor.nextRows()) // the next block of rows; [] at the end
} finally {
  await cursor.close()
}
```

`cursor.next()` reads one row; `for await (const row of cursor)` reads them all. A
cursor read to its end closes itself. Close cursors you leave open: each holds a
server cursor and a package section, and the default packages give a connection
about 190 sections in all.

`stream()` and `cursor()` refuse statements that return no rows, before running
them.

## Large objects (LOBs)

By default a LOB or XML value comes back whole, as a `Buffer` (BLOB) or a `string`
(CLOB, DBCLOB, XML). Values past 1 MiB are fetched in chunks, so any size works
that fits in memory (a JS string tops out around 512 MiB).

To read a LOB without holding it in memory, open a cursor or stream with
`lobs: 'stream'`. Every non-null LOB cell is then a `LobStream`, a Node `Readable`
of `Buffer` chunks (BLOB) or string chunks (CLOB, DBCLOB, XML), fetched from the
server as you read it. `length` is the size the server reported (bytes, or
characters for DBCLOB); it is `undefined` for small character values, which
arrive already decoded with the row.

```ts
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { LobStream } from 'better-db2'

for await (const row of conn.stream('SELECT id, photo FROM app.photos', { lobs: 'stream' })) {
  if (row.PHOTO instanceof LobStream) {
    await pipeline(row.PHOTO, createWriteStream(`${row.ID}.jpg`))
  }
}
```

Db2 keeps a large value on the server only until the cursor fetches its next block
of rows, so:

- Read (or `destroy()`) a row's LOB streams before asking for more rows. Before it
  fetches, the cursor waits for the streams you started reading to finish, so a
  stream you stop reading part way (say `pipe()` to a client that went away) must
  be destroyed, or the next fetch waits for it.
- A stream you never started reading cannot be read after that; reading it then
  fails with "the LOB stream can no longer be read". Ignoring a LOB column costs
  nothing: its value is not fetched.
- Closing the cursor waits for streams being read; `close({ force: true })`,
  destroying a `stream()` (or leaving its loop) and releasing a pooled connection
  destroy them instead.
- A LOB stream can't be sent as a parameter on the connection that is reading it
  (its chunks would queue behind the statement): use another connection, or read
  it into a `Buffer` first.

`lobs: 'stream'` works with `cursor()`, `stream()` and `PreparedStatement.open()`.
`query()` and `call()` refuse it, since they read every row before returning.

To insert or update from a stream, pass a `Readable` (or any async iterable of
`Buffer`s or strings) as the parameter. It is sent as it is read, without
knowing its length first; strings are sent as UTF-8.

```ts
import { createReadStream } from 'node:fs'

await conn.execute('INSERT INTO app.photos (id, photo) VALUES (?, ?)', [
  7,
  createReadStream('photo.jpg'),
])
await conn.execute('INSERT INTO app.notes (id, body) VALUES (?, ?)', [
  8,
  createReadStream('notes.txt', 'utf8'),
])
```

A stream can only go to a BLOB, CLOB, DBCLOB or XML parameter. Where the server
does not describe the parameter, a stream goes as BLOB: use `typed('CLOB', stream)`
for text. The first chunk is read before anything is sent, so a stream that fails
at once (a missing file) only fails the statement. If it fails part way, or the
request is cancelled or times out while it is being sent, the statement is half
sent and the connection is closed with that error. A stream the driver never
started reading (the statement failed before it got there) is left as it was:
destroy it yourself.

## Prepared statements

```ts
const insert = await conn.prepare('INSERT INTO app.items VALUES (?, ?)')
try {
  insert.parameters // described parameter types
  for (const [id, name] of items) await insert.execute([id, name])
} finally {
  await insert.close()
}

const byId = await conn.prepare('SELECT name FROM app.items WHERE id = ?')
const cursor = await byId.open([42]) // one open cursor per statement at a time
```

## Stored procedures and batches

`call()` runs a `CALL`. Pass one value per parameter marker; values for OUT
markers are ignored. OUT and INOUT values come back by name, and every result set
is read whole:

```ts
const { outParameters, resultSets } = await conn.call('CALL app.order_totals(?, ?)', [42, null])
outParameters.TOTAL // the OUT parameter
resultSets[0].rows // the first result set, with resultSets[0].columns
```

`query()` also takes a `CALL`: its `rows` and `columns` are the first result set's,
with `outParameters` and `resultSets` alongside. `execute()` runs it for the OUT
values alone. `{ resultSets: false }` asks the server for no result sets. A `CALL`
cannot be opened with `cursor()` or `stream()`.

`executeBatch()` runs one statement for many rows of values, up to 1000 rows per
round trip (`rowsPerRequest`):

```ts
import { Db2BatchError } from 'better-db2'
try {
  const { rowCounts } = await conn.executeBatch('INSERT INTO app.items VALUES (?, ?)', [
    [1, 'apple'],
    [2, 'pear'],
  ])
} catch (err) {
  if (err instanceof Db2BatchError) err.errors // [{ index, error }] for each failed row
}
```

With autocommit on, each round trip is committed as it goes; run the batch in a
transaction to make it all or nothing. `PreparedStatement`
has `call()` and `executeBatch()` too, and `Transaction` has both methods.

## Transactions

`transaction()` commits when the callback resolves and rolls back when it throws:

```ts
const orderId = await conn.transaction(
  async (tx) => {
    await tx.execute('UPDATE app.stock SET qty = qty - 1 WHERE id = ?', [itemId])
    const { rows } = await tx.query(
      'SELECT NEXT VALUE FOR app.order_seq AS ID FROM SYSIBM.SYSDUMMY1',
    )
    await tx.execute('INSERT INTO app.orders (id, item) VALUES (?, ?)', [rows[0].ID, itemId])
    return rows[0].ID
  },
  { isolation: 'RS' },
)
```

If the server rolls the unit of work back itself (a deadlock or lock timeout,
SQLSTATE class 40), `tx` refuses further statements and the whole transaction is
rolled back, even if the callback caught the error.

For manual control, turn autocommit off:

```ts
await conn.setAutocommit(false)
await conn.execute('DELETE FROM app.items WHERE id = ?', [1])
await conn.rollback() // or conn.commit()
```

## Connection pool

`createPool()` takes the same options as `connect()`, plus pool settings:

```ts
import { createPool } from 'better-db2'

const pool = createPool(
  { host: 'localhost', database: 'SAMPLE', user: 'db2inst1', password: 'secret' },
  { max: 10 }, // also min, idleTimeout, acquireTimeout, validateAfter
)

// one-off statements borrow a connection and give it back
const { rows } = await pool.query('SELECT * FROM app.items')
await pool.execute('DELETE FROM app.items WHERE id = ?', [1])
await pool.transaction(async (tx) => {
  /* ... */
})

// or hold one connection for several statements
await pool.use(async (conn) => {
  const { rows } = await conn.query('SELECT id FROM app.items')
  return conn.query('SELECT * FROM app.prices WHERE item_id = ?', [rows[0]?.ID])
})

await pool.close()
```

`acquire()` and `release(conn)` do the same by hand. Connections open on demand up to
`max`. When a connection goes back to the pool it is reset: open cursors are closed,
uncommitted work is rolled back, and autocommit, isolation and settings made through
the driver are restored. A schema or path set with no value at connect time can't be put back, so that connection is closed instead (set `currentSchema` in the connect options if you need one). `SET` statements run as SQL text aren't tracked. A connection handle can't be used after it's released.

## Session settings

```ts
conn.isolation = 'UR'
await conn.setSchema('APP') // exact, case-sensitive name
await conn.setPath(['APP', 'SYSIBM', 'SYSFUN', 'SYSPROC'])
await conn.setClientInfo({ application: 'billing', user: 'alice' })
```

## Errors

Errors from the server and the connection are `Db2Error`s; bad arguments and options
throw `TypeError` or `RangeError` before anything is sent. SQL failures are
`Db2SqlError`:

```ts
import { Db2SqlError } from 'better-db2'
try {
  await conn.execute('INSERT INTO app.items VALUES (1, ?)', ['dup'])
} catch (err) {
  if (err instanceof Db2SqlError && err.code === 'DUPLICATE_KEY') {
    err.sqlcode // -803
    err.sqlstate // '23505'
    err.messageId // 'SQL0803N'
    err.tokens // message tokens
  }
}
```

`code` is a category: `SYNTAX_ERROR`, `UNDEFINED_OBJECT`, `UNDEFINED_COLUMN`,
`DUPLICATE_OBJECT`, `NOT_AUTHORIZED`, `DUPLICATE_KEY`, `CONSTRAINT_VIOLATION`,
`DATA_ERROR`, `ROLLED_BACK`, `LOCK_TIMEOUT`, `CANCELLED` or `SQL_ERROR`. DRDA sends no message text,
so the message is built from the SQLCODE, SQLSTATE and tokens; with the connect
option `serverMessages: true` (Db2 LUW) the driver asks the server for its text, at
one extra round trip per error.

Other errors: `Db2ConnectionError` (network, TLS, timeouts; `code` such as
`CONNECT_TIMEOUT`), `Db2AuthenticationError` (bad credentials, expired password),
`Db2ReplyError` and `Db2ProtocolError` (the server refused or sent something
unexpected), `Db2CancelledError` (cancelled before the server saw the statement, or
timed out; `code: 'CANCELLED'`). Positive SQLCODEs are not errors: they are in `warnings`.

## Closing

```ts
conn.onClose((error) => console.log('connection closed', error))
await conn.close() // waits for running requests, then closes
conn.closed // true
```

## Db2 for z/OS and IBM i

Connect the same way as to Db2 LUW. The port is usually 446, and `database` is the
location name (z/OS) or relational database name (IBM i). No Db2 Connect licence is
needed.

The driver runs dynamic SQL in IBM's default CLI packages, which z/OS and IBM i don't
ship. Someone with BIND authority binds them once from a Db2 client (`db2 bind
@ddcsmvs.lst` for z/OS, `@ddcs400.lst` for IBM i). Without them the first statement
fails with SQLCODE -805. If your site binds them into its own collection, set
`packageCollection` (or `CURRENTPACKAGESET=...` in a connection string). On z/OS the
driver uses the large packages (`SYSLH2xx`); set `largePackages: false` if only the
small ones are bound.

Differences to know about:

- Columns in double-byte or mixed EBCDIC code pages (Japanese, Chinese, Korean host
  CCSIDs) can't be read yet. Other columns in the same query are fine.
- z/OS has no interrupt token, so `cancel()` closes the connection instead of just
  stopping the statement.
- On IBM i, tables in a library that isn't journaled refuse changes (SQL7008).
  Schemas made with `CREATE SCHEMA` are journaled.
- `serverMessages` works on Db2 LUW only.

z/OS and IBM i support is tested against
[db2-ibm-zos-dev-emulator](https://github.com/rathboma/db2-ibm-zos-dev-emulator), not
yet against a real server.

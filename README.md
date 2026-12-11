# better-db2

A Db2 driver for Node.js, written in pure TypeScript. No native code, no IBM client download, no compiler.

It talks to Db2 directly over the network using DRDA, the same protocol IBM's own drivers use. That means it installs anywhere Node runs, and bundles cleanly into Electron apps like [Beekeeper Studio](https://github.com/beekeeper-studio/beekeeper-studio).

Maintained by the [Beekeeper Studio](https://www.beekeeperstudio.io) team.

> **Status:** not on npm yet. For now, [install it from GitHub](#install).

## Features

- Pure TypeScript, no runtime dependencies beyond Node itself
- Db2 for Linux, UNIX and Windows (LUW), plus Db2 for z/OS and Db2 for IBM i
- TLS, and encrypted password logins (AES or DES)
- Every Db2 LUW data type, including DECFLOAT, XML and LOBs
- Parameters with `?` markers, and prepared statements
- Cursors and Node streams for big result sets, with backpressure
- Stream LOBs in and out without holding them in memory
- Transactions, autocommit control and isolation levels
- Stored procedures with OUT parameters and multiple result sets
- Batch inserts and updates (10,000 rows in about half a second)
- Cancel a running query, or give it a timeout
- Connection pool
- Rich column metadata (types, lengths, nullability, base table) for GUIs
- Typed errors with SQLCODE, SQLSTATE and a simple error category
- No native code, so it bundles into Electron apps with esbuild or Vite
- ESM and CommonJS, with TypeScript types

## Install

Node 22 or newer.

Until it's published to npm, install it from GitHub, pinned to a commit:

```json
"dependencies": {
  "better-db2": "git+https://github.com/rathboma/db2-node.git#<commit-sha>"
}
```

It builds itself on install. With pnpm, allow it to run build scripts.

## Quick start

```ts
import { connect } from 'better-db2'

const conn = await connect({
  host: 'localhost',
  port: 50000,
  database: 'SAMPLE',
  user: 'db2inst1',
  password: 'secret',
})

const { rows } = await conn.query('SELECT id, name FROM app.items WHERE id > ?', [10])
console.log(rows) // [{ ID: 11, NAME: 'pear' }, ...]

await conn.execute('UPDATE app.items SET name = ? WHERE id = ?', ['plum', 11])

await conn.close()
```

You can also connect with a CLI-style connection string:

```ts
const conn = await connect('DATABASE=SAMPLE;HOSTNAME=localhost;PORT=50000;UID=db2inst1;PWD=secret')
```

### TLS

```ts
import { readFileSync } from 'node:fs'

const conn = await connect({
  host: 'db.example.com',
  port: 50001,
  database: 'SAMPLE',
  user: 'app',
  password: process.env.DB2_PASSWORD!,
  ssl: { ca: readFileSync('db2-ca.pem') },
})
```

Without TLS, the driver encrypts the password with AES (or DES) if the server accepts encrypted logins. Db2's default setting (`AUTHENTICATION=SERVER`) doesn't, and then the password is sent in clear text, just like IBM's own drivers do. Use TLS, or set `securityMechanism: 'EUSRIDPWD'` to refuse a clear-text login.

### Streaming big results

```ts
for await (const row of conn.stream('SELECT * FROM app.big_table')) {
  // one block of rows in memory at a time; `break` closes the cursor
}
```

### Transactions

```ts
await conn.transaction(async (tx) => {
  await tx.execute('UPDATE app.stock SET qty = qty - 1 WHERE id = ?', [7])
  await tx.execute('INSERT INTO app.orders (item) VALUES (?)', [7])
}) // commits, or rolls back if anything throws
```

### Stored procedures

```ts
const { outParameters, resultSets } = await conn.call('CALL app.order_totals(?, ?)', [2026, null])
```

### Connection pool

```ts
import { createPool } from 'better-db2'

const pool = createPool(
  { host: 'localhost', database: 'SAMPLE', user: 'db2inst1', password: 'secret' },
  { max: 10 },
)
const { rows } = await pool.query('SELECT COUNT(*) AS N FROM app.items')
await pool.close()
```

### Cancelling

```ts
// give a query 5 seconds
await conn.query('SELECT * FROM app.huge_report', [], { timeout: 5000 })

// or cancel it from elsewhere, e.g. a Stop button
const controller = new AbortController()
stopButton.onclick = () => controller.abort()
await conn.query('SELECT * FROM app.huge_report', [], { signal: controller.signal })
```

A cancelled query fails with `code: 'CANCELLED'`. On Db2 LUW the server stops the statement and the connection stays usable (on z/OS the connection is closed). `conn.cancel()` cancels whatever is running right now.

### Errors

```ts
import { Db2SqlError } from 'better-db2'

try {
  await conn.query('SELECT * FROM nope')
} catch (err) {
  if (err instanceof Db2SqlError) {
    console.log(err.code, err.sqlcode, err.sqlstate) // 'UNDEFINED_OBJECT' -204 '42704'
  }
}
```

## Documentation

👉 [Usage guide](docs/usage.md) covers connecting, queries, data types, streaming, LOBs, prepared statements, procedures, batches, transactions, the pool, errors, and z/OS and IBM i.

Every type and method is in the API reference. Build it with `pnpm docs:api` (it goes in `docs/api/`).

## Compared to IBM's driver

IBM's official Node driver is [`ibm_db`](https://github.com/ibmdb/node-ibm_db). It's a native addon that wraps IBM's CLI/ODBC driver. It's mature and covers more ground, but it needs IBM's native client on every machine.

|                                                                | better-db2                                             | ibm_db                                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------- |
| Native code                                                    | ✅ None, pure TypeScript                               | Native addon plus IBM's CLI driver                                     |
| Install                                                        | Plain JS package                                       | Downloads IBM's clidriver during `npm install`                         |
| Platforms                                                      | Anywhere Node 22+ runs, including Alpine and ARM Linux | Prebuilt for Windows x64, macOS, Linux x64, AIX, Linux on Z. No Alpine |
| Bundling into Electron                                         | ✅ Bundles like any JS dependency                      | Works, but the clidriver has to ship next to the app                   |
| Db2 LUW                                                        | ✅ Tested against Db2 11.5                             | ✅                                                                     |
| Db2 for z/OS and IBM i                                         | 🧪 Supported, not yet tested on a real server          | ✅                                                                     |
| Db2 Connect licence for z/OS / IBM i                           | ✅ Not needed                                          | Needed (otherwise SQL1598N)                                            |
| Informix                                                       | ❌                                                     | ✅                                                                     |
| TLS                                                            | ✅                                                     | ✅                                                                     |
| Encrypted password (AES / DES)                                 | ✅                                                     | ✅                                                                     |
| Kerberos                                                       | ❌                                                     | ✅ Through IBM's CLI driver                                            |
| Async / promises                                               | ✅                                                     | ✅                                                                     |
| Synchronous API                                                | ❌                                                     | ✅                                                                     |
| Streams and cursors                                            | ✅                                                     | ✅                                                                     |
| LOB streaming                                                  | ✅                                                     | ✅                                                                     |
| Stored procedures, multiple result sets                        | ✅                                                     | ✅                                                                     |
| Batch execution                                                | ✅                                                     | ✅ (array insert)                                                      |
| Cancel and timeouts                                            | ✅                                                     | ✅                                                                     |
| Connection pool                                                | ✅                                                     | ✅                                                                     |
| Catalog helpers (primary keys, etc.)                           | ❌ Query `SYSCAT` yourself                             | ✅                                                                     |
| Double-byte EBCDIC (Japanese, Chinese, Korean host code pages) | ❌                                                     | ✅                                                                     |
| TypeScript types                                               | ✅                                                     | ✅                                                                     |
| Licence                                                        | Apache 2.0                                             | MIT (the clidriver has IBM's own terms)                                |

The `ibm_db` column comes from its [README](https://github.com/ibmdb/node-ibm_db) and [API docs](https://github.com/ibmdb/node-ibm_db/blob/master/APIDocumentation.md) as of version 4.1.

## How it's tested

- **Db2 LUW:** integration tests run against real Db2 11.5 in Docker in CI, including TLS and encrypted login.
- **Db2 for z/OS and IBM i:** there is no Docker image for these, so we test against [our open source Db2 for z/OS emulator](https://github.com/rathboma/db2-ibm-zos-dev-emulator), a DRDA server that answers the way Db2 for z/OS and IBM i do (EBCDIC, big-endian numbers, hexadecimal floats). It runs in CI too. We haven't run against a real z/OS or IBM i server yet. If you have one and can help, please open an issue.
- **Unit tests** use byte-level fixtures recorded from a real Db2 server.

## Limitations

- No Kerberos or other plugin-based logins.
- No double-byte or mixed EBCDIC code pages yet. Columns using them fail to read; everything else works.
- z/OS and IBM i support is tested against the emulator only.
- Not on npm yet.

## Contributing

See [DEVELOPMENT.md](DEVELOPMENT.md) for how the code is laid out, how to run the tests, and the code rules.

## Built with AI

This driver was built with the help of AI tools. It's tested against real Db2 servers, but please [report anything odd](https://github.com/rathboma/db2-node/issues).

## License

[Apache License 2.0](LICENSE)

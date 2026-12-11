# db2-node

Pure TypeScript Db2 driver. No native deps or downloads required.

The driver speaks the DRDA wire protocol directly over TCP/TLS, the same protocol
IBM's own CLI/ODBC and JCC drivers use. There is no `libdb2`, no `node-gyp`, and
no clidriver download, so it installs anywhere Node runs and bundles cleanly into
Electron apps such as [Beekeeper Studio](https://github.com/beekeeper-studio/beekeeper-studio).

> **Status:** early development, not yet on npm. The driver connects and
> authenticates (plain, TLS, clear-text or encrypted password), runs queries and
> statements with parameters, streams rows through cursors and Node streams, and
> runs transactions, stored procedures and batches, with cancellation and a
> connection pool. The work is tracked as GitHub issues: one parent issue per work area
> (labelled `epic`) with a sub-issue for each task. See [Roadmap](#roadmap).

## Usage

```ts
import { connect, Db2SqlError } from 'db2-node'

const conn = await connect({
  host: 'localhost', database: 'SAMPLE', user: 'db2inst1', password: 'secret',
})
const { rows, columns } = await conn.query('SELECT id, name FROM app.items WHERE id > ?', [10])
await conn.execute('UPDATE app.items SET name = ? WHERE id = ?', ['pear', 2])
for await (const row of conn.stream('SELECT * FROM app.big_table')) {
  /* one query block in memory at a time; break closes the cursor */
}
await conn.transaction(async (tx) => {
  await tx.execute('DELETE FROM app.items WHERE id = ?', [3])
})
await conn.close()
```

The [usage guide](docs/usage.md) covers connecting, queries, types, streaming,
prepared statements, transactions and errors. `pnpm docs:api` builds the API reference
(TypeDoc) into `docs/api/`.

## Contents

- [Usage](#usage)
- [Goals and non-goals](#goals-and-non-goals)
- [Architecture](#architecture)
- [Protocol flows](#protocol-flows)
- [Data types](#data-types)
- [Other platforms (z/OS and IBM i)](#other-platforms-zos-and-ibm-i)
- [Development](#development)
- [Testing](#testing)
- [Code guidelines and file sizes](#code-guidelines-and-file-sizes)
- [Roadmap](#roadmap)
- [References](#references)

## Goals and non-goals

**Goals**

- Connect to Db2 for Linux, UNIX and Windows (LUW) 11.5+ with user/password auth,
  plain or TLS, with zero runtime dependencies beyond Node's `net`, `tls` and `crypto`.
- Run queries and DML/DDL, prepared statements with parameters, stored procedures
  (including OUT parameters and multiple result sets), and transactions.
- Stream large result sets with backpressure, and cancel running queries.
- Return rich column metadata (name, type, length, precision, scale, nullability)
  that a database GUI needs.
- Work inside Electron's main and utility processes and bundle with esbuild/Vite.

**Later**

- Db2 for z/OS and Db2 for IBM i: the codecs handle their data (EBCDIC,
  big-endian numbers, hexadecimal floats, per-column CCSIDs), but no test
  server is available yet. See [Other platforms](#other-platforms-zos-and-ibm-i).
- Additional security mechanisms (Kerberos, plugins), XA, connection failover.

**Non-goals**

- ODBC/CLI API compatibility. The public API is idiomatic TypeScript, not a CLI shim.
- Browser support. The driver needs raw TCP sockets.

## Architecture

The driver is a stack of layers. Imports only go down the stack; a layer may use
any layer below it. Only the top layer is public.

```
┌──────────────────────────────────────────────────────────────┐
│ 6. Public API     Client, Pool, query/stream/prepare/tx       │  src/client/
├──────────────────────────────────────────────────────────────┤
│ 5. Statements     Statement, Cursor, ResultSet, Procedure     │  src/statement/
├──────────────────────────────────────────────────────────────┤
│ 4. Session        handshake, auth, tx state, sections, queue  │  src/session/
├──────────────────────────────────────────────────────────────┤
│ 3. Commands       one builder/parser per DDM command & reply  │  src/protocol/commands/
├──────────────────────────────────────────────────────────────┤
│ 2. Codecs         DSS, DDM objects, FD:OCA, SQLCA/SQLDA,      │  src/protocol/{dss,ddm,fdoca}/
│                   data types, CCSID/EBCDIC                    │  src/types/, src/encoding/
├──────────────────────────────────────────────────────────────┤
│ 1. Transport      socket / TLS, framing, timeouts             │  src/transport/
└──────────────────────────────────────────────────────────────┘
Shared (layer 0, used by every layer, imports none of them):
  src/errors/   Db2Error and its subclasses (Db2ProtocolError, Db2ConnectionError,
                Db2AuthenticationError, Db2ReplyError, Db2SqlError, Db2CancelledError,
                EncodingError, ...)
  src/trace/    protocol trace logging
```

### 1. Transport (`src/transport/`)

- Wraps `net.Socket` / `tls.TLSSocket` behind a small `Transport` interface:
  `write(frames)`, `readFrame()` (also an async iterator of frames), `close()` and
  `destroy()`. Higher layers are unit tested with `createMemoryTransport()` or
  `createReplayTransport(steps)`, which replays a recorded conversation and fails
  if the driver sends different bytes.
- `connectSocket()` owns connect timeout (TCP plus TLS handshake), keepalive,
  `setNoDelay`, TLS options (CA, client cert, `rejectUnauthorized`, SNI) and
  socket error propagation. Failures are `Db2ConnectionError` with a `code`
  (`CONNECT_FAILED`, `CONNECT_TIMEOUT`, `SOCKET_ERROR`, `CLOSED_BY_SERVER`, `CLOSED`).
- It knows nothing about DDM beyond the 6-byte DSS header needed to cut the byte
  stream into frames. That frame splitter (`frame-scan.ts`, `frame-splitter.ts`)
  lives here, and `protocol/dss/` imports it rather than parsing the header a
  second time. A frame is one whole DSS with its continuation segments, capped by
  `maxFrameBytes` (default 256 MiB). Reading pauses the socket while more than
  `highWaterMark` bytes (default 4 MiB) of frames wait unread.
- Every frame sent and received goes to the tracer whole; `write()` refuses bytes
  that are not whole frames, so trace masking always sees DSS boundaries. The
  one exception is `writeStream(segments)`, which sends one DSS a segment at a
  time as a LOB parameter stream is read (its length is not known up front);
  the trace notes that DSS instead of dumping it.

### 2. Codecs (`src/protocol/`, `src/types/`, `src/encoding/`)

Pure functions over `Buffer`s with no I/O. This is where most of the unit tests live.

- **DSS** (`protocol/dss/`): the 6-byte Data Stream Structure header (length, `0xD0`
  magic, format/type flags, correlation id), request/reply/object DSS types, chaining
  flags (`chained`, `same correlator`, `continue on error`) and continuation of
  objects larger than 32 KB (`encodeDss`, `decodeDss`). `buildRequestChain()` numbers
  the DSSs of one round trip and sets their chaining flags; `ReplyCollector` /
  `collectReplies()` read the reply chain and group reply DSSs by correlation id.
  The session decides when to send a chain; these only encode and route. A
  chain entry with a `stream` becomes a `StreamedDss` in `parts`, which
  `encodeStreamedDss()` encodes a segment at a time as the stream is read
  (each segment is only written once the next byte is known, so the last one
  can clear the continuation bit).
- **DDM** (`protocol/ddm/`): `LL CP` encoded objects and parameters, extended-length
  objects, a typed reader/writer (`DdmReader`, `DdmWriter`, `parameterMap`,
  `readU16`, ...), and the code point registry (`codepoints/`, split by area:
  `commands.ts`, `replies.ts`, `objects.ts`, `params.ts`, `managers.ts`). Code
  points are used as `CP.EXCSAT`; `CODE_POINT_NAMES` is what the session passes to
  `registerCodePointNames()` for trace output.
- **FD:OCA** (`protocol/fdoca/`): `parseRowDescriptor()` turns a `QRYDSC`
  (NGDA `0x76 D0` triplets, `0x7F` continuations for more than 84 columns, RLO
  `0x71` E0/F0) into a `RowLayout` of `FieldDescriptor`s. Late environmental
  descriptors (an MDD `0x78` + SDA `0x70` pair defining a local id) give the
  fields that name that id their own CCSID (`FieldDescriptor.ccsid`; 65535
  makes SBCS/mixed text bytes), as Db2 for z/OS sends for a Unicode column in
  an EBCDIC subsystem. Lengths a type cannot have are refused with
  `Db2ProtocolError`. `decodeCell()` reads one cell and `encodeCell()` writes one. This folder
  does not import `protocol/sql/`; the dependency goes one way.
- **SQL structures** (`protocol/sql/`): `SQLCARD` (sqlcode, sqlstate, tokens,
  diagnostics), `SQLDARD` (`parseSqldard()`: column descriptors with names,
  labels, UDT and base table/column), `SQLDTA` (`encodeSqldta()`: FDODSC + FDODTA
  + `EXTDTA` objects for LOBs; the parameter types come from `DSCSQLSTT`, from
  `typed()`, or from the JS value), `SQLSTT`. `RowDecoder` decodes `QRYDTA`
  (each row is a row SQLCA, then the `SQLDTAGRP` null indicator, then cells),
  keeps a row cut across two blocks until the rest arrives, fills LOB cells from
  `EXTDTA` in column order (checking each size against the row), and returns
  row SQLCAs with the index of their row. After any other error it stays failed,
  because the stream position is lost.
- **Types** (`types/`): one codec per Db2 type family (integer, float, System/370
  hexadecimal float (`hex-float.ts`), packed and zoned decimal, decfloat (DPD),
  datetime, binary) plus `options.ts` (how BIGINT,
  DECIMAL and dates map to JS) and `parameter.ts` (`typed()`). Numerics take a
  `littleEndian` flag, because the server's `TYPDEFNAM` (`QTDSQLX86` little-endian
  vs `QTDSQL370` big-endian) decides how integers and floats are sent; decimals,
  DECFLOAT and length prefixes are always big-endian.
- **Encoding** (`encoding/`): CCSID registry mapping CCSIDs to codecs. Node has
  UTF-8/UTF-16/latin1 built in; EBCDIC (CCSID 37, 500, 1047) is implemented as
  lookup tables because DDM character parameters (`EXTNAM`, `SRVNAM`, `RDBNAM`,
  user id, ...) are EBCDIC until Unicode is negotiated with `UNICODEMGR`/`CCSIDMGR`.
  - `getCodec(ccsid)` returns a `Codec` (`decode(bytes, start?, end?)`, `encode`,
    `canEncode`) or throws `UnsupportedCcsidError` (`src/errors/encoding-error.ts`).
    The decode range lets row decoders read cells in place. CCSID 65535 is binary
    (`FOR BIT DATA`) and has no codec. Look codecs up per column, when data is read,
    so an unknown CCSID only fails the columns that use it.
  - Unicode: 1208 (UTF-8), 1200/13488 (UTF-16/UCS-2 big-endian), 1202 (UTF-16LE).
    Single-byte: 37, 500, 1047 (EBCDIC), the national EBCDIC pages Db2 for
    z/OS and IBM i use (273, 277, 278, 280, 284, 285, 297, 871, 1025, 1026 and
    the euro pages 1140-1149), 819, 850, 912, 915, 923, 1250, 1251, 1252.
    Double-byte and mixed EBCDIC (930, 939, 933, 935, 937, 1390, 1399: shift
    codes SO/SI) have no codec yet, so such columns fail when read.
    Unknown characters encode to the code page's substitution byte; decoding never
    throws (invalid input, including lone surrogates, is U+FFFD).
  - East Asian CCSIDs of non-Unicode databases (single-byte, double-byte and mixed,
    e.g. 1114/1385/1386 for GBK, 943/941 for Shift-JIS) are decode-only, via ICU's
    `TextDecoder` in Node and Electron (Windows-31J/WHATWG mappings, not exact IBM
    tables). The driver sends its own character data as UTF-8/UTF-16 and lets the
    server convert.
  - `ddm-ccsid.ts`: DDM strings default to CCSID 500; the session sends
    `UNICODEMGR` level 1208 in `EXCSAT` and switches to UTF-8 if the server echoes it.
  - Code page tables are `tables/ccsid-*.generated.ts`, written by
    `scripts/generate-codepage-tables.py` from Python's standard codecs, and tested
    against glibc iconv output.

### 3. Commands (`src/protocol/commands/`)

One file per DDM command and its reply, each exporting a `build*` and a `parse*`
function: `excsat.ts`, `accsec.ts`, `secchk.ts`, `accrdb.ts`, `excsqlimm.ts`,
`prpsqlstt.ts`, `dscsqlstt.ts`, `opnqry.ts`, `cntqry.ts`, `clsqry.ts`, `excsqlstt.ts`,
`excsqlset.ts`, `rdbcmm.ts`, `rdbrllbck.ts`, `intrdbrqs.ts`, `getnxtchk.ts`. Reply messages
(`*RM` codes such as `SQLERRRM`, `RDBNACRM`, `PRCCNVRM`) are parsed into typed
objects and turned into `Db2Error`s in one place
(`protocol/commands/reply-errors.ts`), using the error classes from `src/errors/`.

- `parseReplyMessage()` reads the parameters every `*RM` shares (SVRCOD, RDBNAM,
  SRVDGN, CODPNT, PRCCNVCD, SYNERRCD, SECCHKCD). `expectReply(replies, cp, ...)`
  returns the reply a command wants, or throws what the server reported: the
  first reply message with severity 8 (ERROR) or more, with its SQLCARD.
- `expectSqlcard(replies, ...)` is `expectReply` for SQL commands: it returns
  the SQLCA (or undefined when it is null) and throws `Db2SqlError`
  (`sqlError()`) for a negative SQLCODE. `ENDUOWRM` (commit/rollback) is
  read in `rdbcmm.ts`; `writePkgnamcsn()` (`pkgnamcsn.ts`) is shared by every
  command that names a package section.
- `replyError()` makes a `Db2ReplyError` (`reply`, `codePoint`, `severity`,
  `sqlcode`, `sqlstate`, `diagnostic`), or a `Db2AuthenticationError` for a
  SECCHKRM. SECCHKCD values map to codes such as `PASSWORD_INVALID`,
  `PASSWORD_EXPIRED` and `USER_REVOKED`.
- DDM character parameters are encoded with the session's DDM codec;
  `RDBNAM` is padded to 18 bytes.

### 4. Session (`src/session/`)

A `Session` is one authenticated DRDA conversation on one socket.

- **Opening**: `openSession(options)` checks the options (`normalizeOptions`),
  opens the socket and runs `handshake()`; `Session.open(transport, options)`
  does the same on a transport the caller made (tests use in-memory ones).
  `connectTimeout` bounds the socket connect and, separately, the handshake.
  Any failure destroys the transport.
- **State machine**: `connecting → ready ⇄ busy → closed`, or `failed` when the
  connection breaks or a reply chain is abandoned midway (a read error, or a
  request aborted after it was sent), because the position in the stream is
  then unknown. `onClose(listener)` reports both endings.
- **Request queue**: DRDA allows one outstanding request chain per conversation.
  `session.request(entries, { signal })` serialises calls in order, assigns
  correlation ids (wrapping at 65535), and returns the `ReplyCollector`, so the
  command layer can chain several DSSs (for example `PRPSQLSTT + OPNQRY`) into
  one round trip. A request aborted before it starts just rejects. Request
  bytes are zeroed after they are written, as they may hold credentials.
  `close({ timeout })` waits up to 30 s for queued requests, then closes the
  socket, or drops it if they are still running (DRDA has no logout command;
  the server rolls back an open unit of work). The transport's `onClosed()`
  hook fails an idle session as soon as the server drops it. `onClose`
  listeners run asynchronously, so one that throws cannot hide the error.
- **Options** (`options.ts`, `connection-string.ts`): `host`, `port` (50000),
  `database`, `user`, `password`, `ssl` (`true` or TLS settings),
  `securityMechanism`, `encryptionAlgorithm`, `connectTimeout`, `keepAlive`, `applicationName`
  (EXTNAM), `trace`, `signal`, plus `autocommit`, `isolation`,
  `currentSchema`, `currentPath`, `clientInfo` (`user`, `workstation`,
  `application`) and `packageCollection`. The normalised password is not enumerable and
  `toString()` hides it. CLI-style strings use the keywords `DATABASE`,
  `HOSTNAME`, `PORT`, `UID`, `PWD`, `PROTOCOL=TCPIP`, `SECURITY=SSL`,
  `SSLServerCertificate` (a CA file), `AUTHENTICATION=SERVER|SERVER_ENCRYPT|SERVER_ENCRYPT_AES`,
  `CONNECTTIMEOUT` (seconds), `APPNAME`, `AUTOCOMMIT` (0/1), `TXNISOLATION`
  (1 UR, 2 CS, 4 RS, 8 RR), `CURRENTSCHEMA`, `CURRENTFUNCTIONPATH` (schema
  names read as SQL does: upper case unless in double quotes),
  `CURRENTPACKAGESET` (package collection, read the same way),
  `CLIENTUSERID`, `CLIENTWRKSTNNAME` and `CLIENTAPPLNAME` (client info:
  `CLIENTAPPLNAME` sets CLIENT_APPLNAME, while `APPNAME` sets EXTNAM); a
  quoted path name cannot hold a comma. `{...}` quotes a value holding `;`,
  and an unknown keyword throws.
- **Authentication** (`auth/`): `auto` (the default) proposes EUSRIDPWD on plain
  TCP (or TLS with `rejectUnauthorized: false`) and USRIDPWD inside verified
  TLS, then follows the mechanism list the server sends back when it refuses.
  EUSRIDPWD tries AES before DES (`encryptionAlgorithm: 'auto'`) and moves to
  DES only when the server refuses AES; `'AES'` or `'DES'` pins the cipher,
  and then `auto` never falls back to clear text outside TLS. A server that
  answers an ACCSEC carrying `ENCALG` with a parameter error (one that does
  not know it) is asked again without it, with DES. A server that ignores
  `ENCALG` and answers with a 32-byte DES key also gets a second ACCSEC, since
  the driver's AES key pair cannot be reused; this is not checked against
  such a server.
  Db2's default `AUTHENTICATION=SERVER` refuses EUSRIDPWD, so `auto` on plain
  TCP then sends the password in clear text, as IBM's own clients do; the
  trace says so. Use TLS to protect it. An explicitly chosen mechanism is
  never swapped.
- **Server profile**: manager levels from `EXCSATRD`, product id (`PRDID`, e.g.
  `SQL11059` for LUW 11.5.9; `product` is `LUW`, `ZOS` (`DSN`) or `IBMI`
  (`QSQ`)), server class, `TYPDEFNAM` and CCSIDs from `ACCRDBRM`, and from
  them `littleEndian` and `hexFloat` (`QTDSQL370`). Codecs read these
  instead of guessing. They describe only what the server sends: DRDA has the
  receiver convert, so the driver's own data follows `REQUESTER_DATA`
  (`requester.ts`: `QTDSQLX86`, UTF-8/UTF-16), the representation it
  declares in `ACCRDB`, on every platform.
- **Packages and sections** (`sections.ts`): dynamic SQL on Db2 runs in
  sections of a bound package. Like the CLI driver, the session uses the
  default dynamic packages in collection `NULLID` (or `packageCollection`,
  CLI keyword `CURRENTPACKAGESET`; `packagesIn(collection)`) (`SYSSH200`-`SYSSH202`:
  small, cursors held over commit, cursor stability, consistency token
  `SYSLVL01`, 65 sections each). On Db2 for z/OS it uses the large ones,
  `SYSLH200`-`SYSLH202` with 385 sections each, as IBM's JDBC driver does
  (`packagesFor(product, collection)` picks, after the handshake). `session.sections` is a `SectionPool` that
  hands a section to each prepared statement or open cursor and reuses the
  lowest released one; `inUse` and `capacity` (194, or 1154 on z/OS) are observable, and
  running out is a `Db2Error` that says to close statements, not a server
  failure. The last section (`SYSSH202` 65, `SYSLH202` 385) is kept out of the pool for
  `EXCSQLIMM`, which holds nothing once answered: requests run one at a time,
  so every queued immediate statement shares it. Isolation is chosen by
  package: Db2 binds the same packages per level (`SYSSH1xx` UR, `SYSSH2xx`
  CS, `SYSSH3xx` RS, `SYSSH4xx` RR), so `session.isolation` (the pool's
  `isolation`) only changes the digit in the package id of sections handed
  out afterwards; it costs no round trip, and a prepared statement keeps the
  level it was prepared at. `CURRENT ISOLATION` stays blank, because the
  driver never sets it. Section numbers are shared across levels. The consistency token is a
  DDM byte string, sent as ASCII whatever the DDM CCSID (EBCDIC gets
  SQL0818N). The database name is upper-cased and limited to 18 bytes, the
  fixed `PKGNAMCSN` form.
- **SQL context** (`sql-context.ts`): `session.sql` holds what SQL commands
  need: the database name, the DDM codec (for `PKGNAMCSN`), the codec for
  statement text (UTF-8, the driver's own mixed CCSID, whatever the
  server's), `parameters` for `encodeSqldta()` (the driver's byte order,
  little-endian), `rows` for `RowDecoder` (the server's byte order, float
  format and CCSIDs) and how to read SQLCARDs (the server's byte order and
  single-byte CCSID). `replyGroups(collector)` splits a
  reply chain into one list of DDM objects per command.
- **Transaction state** (`transaction-state.ts`): `session.transaction`
  holds `autocommit` (on by default: each statement sends `RDBCMM` in the
  same request chain, so a statement plus its commit is one round trip),
  `sqlCommitAllowed` (`RDBCMTOK`: may SQL text `COMMIT` or `ROLLBACK`; off
  inside the transaction helper, where Db2 then refuses them with
  `CMMRQSRM`, SQLCODE -426/-427) and `uncommittedUpdates`. The session
  follows every reply chain: `RDBUPDRM` (sent with the first change in a
  unit of work) sets it; `ENDUOWRM` (commit, rollback, or a `COMMIT`
  statement) and `ABNUOWRM` (the server rolled back, e.g. -911 on a
  deadlock or lock timeout) clear it and count in `endedUnitsOfWork`.
  `whenIdle()` resolves once the requests queued so far have finished.
  `session.registers` holds the special registers last set through the
  driver, and `session.openStatements` the prepared statements and cursors
  still open (they add and remove themselves), for a pool to restore and
  close. Reads open a unit of work without either, so it
  says whether a rollback would lose changes, not whether locks are held.
  Statements read `autocommit` when they are called, so changing it affects
  later calls, not ones already queued.
- **Cancellation** (`cancel.ts`, `interrupt.ts`): a request aborted after
  it was sent (its `signal`, or `session.cancel()` for the one in flight) is
  interrupted, not abandoned. The session opens a short-lived second
  connection and sends `EXCSAT` + `INTRDBRQS` with the `RDBINTTKN` from
  `ACCRDBRM` (no authentication; Db2 answers `CMDCMPRM`), and keeps reading
  the original replies: the statement fails with SQLCODE -952 (SQLSTATE
  57014), or completes if it finished first, and the session stays usable.
  The next queued request waits until the interrupt is answered, so a late
  interrupt cannot hit it (an interrupt with nothing running is ignored).
  `cancel()` works from the moment the request starts being written.
  Without a token or a connector (in-memory tests), when the interrupt
  fails, or when the server takes longer than `session.cancelGrace` (10 s)
  to confirm the interrupt, or again to send the replies after it, the read
  is abandoned and the session fails. If the replies came but the interrupt
  failed, the session fails after returning them, since the interrupt could
  still reach the next request.

### 5. Statements (`src/statement/`)

- `executeImmediate(session, sql)` runs a statement without parameters or
  rows with `EXCSQLIMM` (+ `SQLSTT`), plus `RDBCMM` when autocommit is on, in
  one round trip, and returns `{ rowCount, warnings }`: `rowCount` is
  SQLERRD3, warnings are SQLCAs with a positive SQLCODE other than +100. The
  statement's error wins over one from the commit after it.
- `commit(session)` / `rollback(session)` send `RDBCMM` / `RDBRLLBCK` and
  check `ENDUOWRM` (which Db2 sends with SVRCOD 4) and its SQLCARD. A
  commit the server answers with UOWDSP "rolled back" throws.
- `setSpecialRegisters(session, { schema, path, clientInfo })` sends one
  `EXCSQLSET` per `SET` statement (`SET SCHEMA 'x'`, `SET PATH = 'A', 'B'`,
  `SET CLIENT USERID|WRKSTNNAME|APPLNAME 'x'`), all in one round trip, so an
  error names its statement. Values are string constants, so names are
  exact (case-sensitive). Db2 answers a `SET` it cannot apply with +799
  (ignored) instead of an error; the driver throws `Db2SqlError` for it.

- `PreparedStatement` (`prepared-statement.ts`): `prepare()` takes a section
  and sends `PRPSQLSTT + SQLSTT + DSCSQLSTT` in one round trip, asking for
  extended SQLDAs (TYPSQLDA 4 and 5), so `columns` and `parameters` carry
  schema, table and base column. `execute(values)` sends `EXCSQLSTT + SQLDTA
  (+ EXTDTA)`, `open(values)` sends `OPNQRY + SQLDTA` and returns a `Cursor`;
  with autocommit on, `RDBCMM` goes in the same chain (the NULLID `SYSSH`
  packages hold cursors over commits, so the cursor stays open). One open
  cursor per statement; `close()` closes it and gives the section back.
  Values are encoded against the described parameter types.
- `Cursor` (`cursor.ts`): reads `OPNQRYRM`, `QRYDSC`, `QRYDTA`, `EXTDTA`,
  `ENDQRYRM` and SQLCARDs through the data types' `RowDecoder`. It fetches
  (`CNTQRY` with `RTNEXTALL`) only when the rows already fetched are read,
  so memory is bounded by the block size (`blockSize`, QRYBLKSZ, default 256
  KiB; `prefetchBlocks`, MAXBLKEXT, default 0). `next()`, `nextRows()` (a
  block at a time) and `for await`; leaving a loop or `close()` sends
  `CLSQRY` (plus `RDBCMM` under autocommit) unless the server already
  closed it (`ENDQRYRM` with QRYCLSIMP, `ABNUOWRM`). A row SQLCA +100 ends
  the rows but leaves the cursor open on the server, as IBM clients see when
  they do not ask for implicit close. A fetch that fails comes back as
  `ENDQRYRM` with SVRCOD 8 and the SQLCA (e.g. -801) after the good rows:
  those rows are returned first, then `Db2SqlError` is thrown and the cursor
  closed. Calls on one cursor are serialised. `CLSQRY` never takes the
  caller's abort signal, so a section is only reused once its cursor is
  closed. Under autocommit the open is committed with `OPNQRY`; if `CNTQRY`
  ran after that, closing commits again (chained with `CLSQRY`, or alone
  when the server already closed the cursor), so reads hold no locks after
  the query. Rows are objects by column name (`rowMode: 'object'`, later
  duplicate names win) or arrays (`rowMode: 'array'`).
- `query(session, sql, values)` (`query.ts`) reads every row into a
  `QueryResult` (`rows`, `columns`, `rowCount`, `warnings`). Without values,
  a statement that starts with `SELECT`, `WITH` or `VALUES` goes as
  `PRPSQLSTT + SQLSTT + OPNQRY (+ RDBCMM)`: one round trip. Anything else is
  prepared first, so `OPNQRY` is never sent for a non-query; a statement
  without result columns is then executed and `rowCount` is its row count.
  `execute(session, sql, values)` uses `EXCSQLIMM` without values and a
  prepared statement with them.
- Procedure calls (`call.ts`): a prepared `CALL` runs as `EXCSQLSTT + SQLDTA`
  with `OUTEXP` when a parameter is OUT or INOUT (SQLPARMMODE 4 or 2; IN is
  1) and `MAXRSLCNT` X'FFFF' plus block options to get its result sets. The
  reply is `RSLSETRM` (its `PKGSNLST` names each result set's package
  section), then `SQLDTARD` (an `FDODSC` and an `FDODTA` row: SQLCA plus the
  OUT values, decoded by `RowDecoder`) or an `SQLCARD`, then `SQLRSLRD`, then
  for each result set `OPNQRYRM`, `SQLCINRD` (its columns: SQLDARD without
  the SQLCA), `QRYDSC` and `QRYDTA`. Each result set is read through a
  `Cursor` on its own section, then closed. Result-set cursors are not held
  over a commit, so under autocommit `RDBCMM` is sent after they are read
  (chained with the call when no result sets are asked for, as `execute()`
  does). OUT values come back by parameter name. Result sets are read in
  full into memory. Db2 closes them on any commit, so a statement that
  commits while a call's result sets are being read (another statement run
  concurrently on the same connection under autocommit) makes the call fail.
  If the call fails, result sets no `Cursor` took over get `CLSQRY`.
  Db2 describes a `CALL`'s parameters as result columns in `PRPSQLSTT`, so a
  prepared `CALL` has no `columns`. A procedure's result sets live in its own
  package, named after its schema: past 18 bytes `PKGNAMCSN` takes the SQLAM 7
  variable form (a 2-byte length before each name), which both
  `parsePkgnamcsn` and `writePkgnamcsn` handle.
- Batches (`batch.ts`): `runBatch` chains `EXCSQLSTT + SQLDTA` once per row
  (1000 rows or 4 MiB per round trip, plus `RDBCMM` under autocommit), and
  reads each row's SQLCARD, with continue-on-error set on each row's DSS. A
  failed row does not stop the rest of its round trip; after it,
  `Db2BatchError` carries each row's count and the errors. A class 40 error
  (a -911 deadlock) rolled back the rows before it in the unit of work, so
  their counts are dropped. 10,000 inserts take about 0.5 s against about
  27 s one at a time (CI, local Db2).
- Server message text (`server-message.ts`): with the `serverMessages`
  connect option, a `Db2SqlError` from the public API gets the server's text
  from `VALUES SYSPROC.SQLERRM('SQL204', tokens, delimiter, 'en_US', 1)`, the
  same text the CLP prints, at one more round trip per error. Db2 LUW only;
  errors thrown by a `PreparedStatement` or `Cursor` directly keep the built
  message.
- LOBs (`lobs.ts`, `lob-stream.ts`): `OPNQRY` asks for the dynamic data
  format (`DYNDTAFMT`, from SQLAM 7) with IBM JDBC's thresholds: a LOB or XML
  value up to 12 KiB comes inside the row, one up to 1 MiB as `EXTDTA` after
  it, and a larger one stays on the server as an 8-byte progressive reference
  that `GETNXTCHK` reads a chunk at a time. Db2 then packs LOB rows into query
  blocks instead of sending one row per fetch. `BlockLobs` turns the LOB cells
  of each block into whole values (`lobs: 'buffer'`, the default: 8 MiB
  chunks, before the rows are returned) or `LobStream`s (`lobs: 'stream'`:
  every LOB past 12 KiB by reference, 1 MiB chunks, read as the stream is
  read). Db2 drops a block's references with the next `CNTQRY` (and a stale
  reference ends the query with -423), so before fetching or closing, the
  cursor expires the streams no one has started reading and waits for the
  ones being read; `close({ force: true })` (the pool's reset) destroys them.
  A reference is never read past its length (Db2 answers that with -901).
  LOB parameters can be streams (`isLobSource()`: a `Readable` or any async
  iterable of bytes or strings): the placeholder has an unknown length and
  the `EXTDTA` is a DDM object of length X'8004', sent with `writeStream()`.
  The session reads each source's first chunk before writing anything
  (`session/streamed-send.ts`), so a source that fails at once only fails
  the statement; one that fails part way, or a cancel while it is sent,
  leaves the request half sent, so the session fails. A `LobStream` of the
  same session is refused as a parameter: its GETNXTCHK would queue behind
  the request waiting for it.

### 6. Public API (`src/client/`, `src/index.ts`)

```ts
import { connect, createPool } from 'db2-node'

const conn = await connect({
  host: 'localhost', port: 50000, database: 'TESTDB',
  user: 'db2inst1', password: 'secret', ssl: false,
})
conn.server.version // '11.5.8'

const { rows, columns } = await conn.query('SELECT * FROM t WHERE id = ?', [1])
for await (const row of conn.stream('SELECT * FROM big_table')) { /* ... */ }
await conn.transaction(async (tx) => { await tx.execute('UPDATE ...') })
await conn.close()
```

`src/index.ts` is the only public entry point; everything else is internal. The
session never leaks: `Connection` reaches it through `sessionOf(conn)`, which is
not exported.

- Options can also be given as a CLI-style connection string
  (`DATABASE=...;HOSTNAME=...;PORT=...;UID=...;PWD=...;SECURITY=SSL`).
- Type mapping is configurable: `BIGINT` and `DECIMAL`/`DECFLOAT` default to
  `string` to avoid precision loss, with options for `bigint`/`number`; dates and
  timestamps default to strings (Db2 timestamps have up to 12 fractional digits),
  with an option for `Date`. `types` can be set in `ConnectOptions` (kept on the
  session) and per query; the query's options win field by field. Unknown
  `types` fields and values, and a bad `rowMode`, throw before anything is sent.
- `conn.execute(sql, values?)` runs a statement that returns no rows and
  commits it; `conn.query(sql, values?, { rowMode, types, blockSize })` reads
  every row; `conn.prepare(sql)` returns a `PreparedStatement` to run many
  times (`execute`, `open` for a `Cursor`, `call`, `executeBatch`, `close`).
  `conn.call(sql, values?)` calls a procedure and returns `outParameters`
  (OUT and INOUT values by name), `resultSets` (each with `rows` and
  `columns`), `rowCount` and `warnings`; `query()` on a `CALL` gives the
  first result set as `rows` plus the same fields, and `execute()` gives the
  OUT values without result sets. Values have one entry per marker; OUT
  ones are ignored. `conn.executeBatch(sql, rows)` runs a statement once per
  row of values and returns `rowCounts`. `Transaction` has the same
  `execute`, `query`, `call` and `executeBatch`.
- `conn.cursor(sql, values?, opts)` opens a `Cursor` (`statement/query.ts`
  `openQuery`); `conn.stream(sql, values?, opts)` returns a `RowStream`
  (`client/stream.ts`), an object-mode `Readable` over the same cursor. Both
  refuse a statement without result columns before running it (it is
  prepared, found to have no columns, and released). The stream opens the
  cursor on its first `_read`, so an unread stream sends nothing and cannot
  emit an unhandled `'error'`; argument errors also come as `'error'`. Each
  `_read` pushes one `nextRows()` block, so `blockSize` bounds memory and the
  fetch follows the reader. `_destroy` (also on `break`) waits for an open in
  flight and closes the cursor; the stream's async iterator returns only
  after that. A fetch error is held until the rows before it are read (Node
  drops buffered rows on destroy). `signal`/`timeout` cover the open and every
  fetch.
- Row types follow `rowMode`: `query`, `cursor`, `stream` and
  `PreparedStatement.open` have an overload for object rows (`rowMode`
  `'object'` or unset; `R extends object`, default `ObjectRow`), one for
  `rowMode: 'array'` (`R extends unknown[]`), and one for a mode only known at
  run time (`ResultRow`). `R` lets callers name their row type
  (`conn.query<Item>(...)`) without a cast; option objects are checked for
  unknown properties. `QueryResult<T>`, `Cursor<T>` and `RowStream<T>` carry
  it. `Cursor`, `PreparedStatement` and `RowStream` are exported as types
  only: they are made by the connection, never constructed by callers.
- Transactions (`client/transaction.ts`): `conn.transaction(fn, { isolation })`
  turns autocommit off, runs `fn(tx)`, commits when it resolves and rolls
  back when it throws, then restores autocommit and isolation. Statements run
  with `conn.execute()` meanwhile join the transaction (one connection is one
  conversation). It first waits for statements queued before it. Inside it,
  `COMMIT`/`ROLLBACK` statements are refused (`Db2SqlError` with `reply`
  `CMMRQSRM`). If the server ends the unit of work itself (`ABNUOWRM`, a
  class 40 error such as -911, even one the callback caught), `tx` refuses
  further statements and the helper rolls back instead of committing, so
  part of a transaction is never committed. It also waits for statements
  the callback started without awaiting before it commits. One transaction
  per connection at a time; with autocommit off it refuses to start over
  uncommitted changes. `conn.setAutocommit(on)` (turning it on commits, as
  in JDBC; autocommit stays on even if that commit fails), `conn.commit()`,
  `conn.rollback()` and `conn.isolation` throw while a transaction runs.
- Session settings: `conn.isolation` (`UR`, `CS`, `RS`, `RR`),
  `conn.setSchema(name)`, `conn.setPath(names)` and
  `conn.setClientInfo({ user, workstation, application })`; the same as
  connect options are applied right after connecting.
- SQL failures are `Db2SqlError` (a `Db2Error`) with `sqlcode`, `sqlstate`,
  `tokens`, `sqlerrproc`, `sqlerrd`, `messageId` (`SQL0104N`) and `code`, a
  category from the SQLSTATE: `SYNTAX_ERROR` (42601), `UNDEFINED_OBJECT`
  (42704), `UNDEFINED_COLUMN` (42703), `DUPLICATE_OBJECT` (42710),
  `NOT_AUTHORIZED` (42501/42502), `DUPLICATE_KEY` (23505),
  `CONSTRAINT_VIOLATION` (other class 23), `DATA_ERROR` (class 22),
  `ROLLED_BACK` (40001), `LOCK_TIMEOUT` (57033), else `SQL_ERROR`. DRDA sends
  no message text, so the message is `SQL0204N SQLCODE=-204, SQLSTATE=42704.
  Tokens: "S.T".`; with `serverMessages: true` the driver asks the server
  for the text (`SYSPROC.SQLERRM`), which becomes the message and
  `serverMessage`. DDM-level failures
  (`PRCCNVRM`, `SYNTAXRM`, `RDBNACRM`, ...) stay `Db2ReplyError`; an `SQLERRRM`,
  `ABNUOWRM` or `CMMRQSRM` that carries a negative SQLCODE becomes
  `Db2SqlError` with `reply` set.
- Cancel and timeouts: `conn.cancel()` interrupts the statement running now
  (queued ones are untouched); `{ signal }` and `{ timeout }` (ms from the
  call, queue time included) on every statement method do the same for
  that statement. Every cancel has `code: 'CANCELLED'`: a statement the
  server interrupted is a `Db2SqlError` (SQLCODE -952); one still queued,
  or given up on, is a `Db2CancelledError` (`timedOut`, `cause` is the abort
  reason). Without interrupt support the connection is closed as well.
- `createPool(connectOptions, { max, min, idleTimeout, acquireTimeout,
  validateAfter })` (`client/pool.ts`, `client/pool-reset.ts`):
  `acquire()`/`release(conn)`, `use(fn)`, `execute()`, `query()`,
  `transaction()` (their `signal`/`timeout` cover the wait for a connection),
  `stats`, `close()`. Each lease is a new `Connection` handle on a pooled
  session; `release()` revokes it, so a late call from the old holder
  throws instead of running in the next caller's session. Connections open
  on demand up to `max` (nothing is opened ahead of time); idle ones beyond
  `min` idle close after `idleTimeout`; one idle for `validateAfter` ms is
  checked with an empty commit before it is handed out (no answer in 5 s
  drops it). Callers already
  waiting go first; when an open fails, its caller gets the error and the
  next waiter gets a try of its own. `close()` rejects waiters
  and resolves once idle connections and ones being opened or reset are
  closed. Release resets the connection in the background (at most 30 s,
  then it is dropped): it cancels the request in flight and waits for the
  queued ones, closes the prepared
  statements and cursors left open (dropping the connection if a section
  is still in use), rolls back an
  open unit of work, and restores autocommit, isolation and the special
  registers the driver set (`session.registers`) to their state at connect;
  a schema or path set without a connect-time value, a running
  `transaction()`, or a failed reset closes it instead. Connections the
  server drops are forgotten at once, and a waiter gets a replacement.
  Registers changed with SQL text (`SET SCHEMA` via `execute`) are not
  tracked.

### Beekeeper Studio fit

Beekeeper's clients extend `BasicDatabaseClient`
(`apps/studio/src/lib/db/clients/BasicDatabaseClient.ts`). To back a Db2 client the
driver must provide: column metadata for result grids, update counts, streaming for
`queryStream`/`selectTopStream`, cancellable queries, version/server detection for
`versionString`, multiple result sets, transactions for `executeApplyChanges`, and
TLS. SSH tunnels are handled by Beekeeper, so the driver only needs host and port.
Catalog queries (`SYSCAT.*` on LUW) belong in the Beekeeper client, not here.

## Protocol flows

Connect:

```
EXCSAT  ─────────────▶  EXCSATRD      manager levels, server name/class
ACCSEC  ─────────────▶  ACCSECRD      security mechanism (+ DH token for encrypted)
SECCHK  ─────────────▶  SECCHKRM      user id / password
ACCRDB  ─────────────▶  ACCRDBRM      database, PRDID, TYPDEFNAM, CCSIDs
```

Query without results (DDL/DML): `EXCSQLIMM + SQLSTT → (RDBUPDRM) SQLCARD`,
chained with `RDBCMM → ENDUOWRM, SQLCARD` under autocommit. `SQLSTT` is a
nullable mixed string with a 4-byte big-endian length followed by a null
single-byte string; `PKGNAMCSN` is RDBNAM, collection and package id (18
bytes each, in the DDM CCSID), the 8-byte consistency token and a 2-byte
section number. Db2 reports an SQL error with just an SQLCARD (negative
SQLCODE), not a reply message.

SQLCA (`protocol/sql/sqlcard.ts`): `readSqlcaGroup(data, offset)` reads an
SQLCAGRP wherever it appears (SQLCARD, SQLDARD, each QRYDTA row) and returns
where it ends; integers follow TYPDEFNAM, string lengths are big-endian,
SQLERRMC tokens are separated by X'FF'. The SQLDIAGGRP after it is null
unless the client asks for diagnostics (DIAGLVL), which the driver does not;
its statement part is read, condition rows are refused.

Query with results: `PRPSQLSTT + SQLSTT → SQLDARD`, `OPNQRY → OPNQRYRM, QRYDSC,
QRYDTA...` (or `OPNQFLRM, SQLCARD` when it fails), then `CNTQRY → QRYDTA` until
`ENDQRYRM`, then `CLSQRY` if not already closed. All of the first part goes in
one request chain. `CLSQRY` is byte for byte what IBM's CLP sends.

Parameterised: `PRPSQLSTT`, `DSCSQLSTT` for input layout, then `EXCSQLSTT + SQLDTA`
or `OPNQRY + SQLDTA`.

Procedure: `PRPSQLSTT + SQLSTT + DSCSQLSTT`, then `EXCSQLSTT (OUTEXP,
MAXRSLCNT) + SQLDTA → RSLSETRM, SQLDTARD | SQLCARD, SQLRSLRD, then per
result set OPNQRYRM, SQLCINRD, QRYDSC, QRYDTA`; `CNTQRY` and `CLSQRY` for a
result set name the section from `PKGSNLST`.

Batch: `(EXCSQLSTT + SQLDTA) × n (+ RDBCMM)` in one chain, one SQLCARD per row.

LOB by reference: `GETNXTCHK → EXTDTA, ENDDTARM`, once per chunk, between the
`OPNQRY`/`CNTQRY` that returned the row and the next `CNTQRY`. LOB parameter
from a stream: `EXCSQLSTT + SQLDTA + EXTDTA (X'8004', streamed)`.

EXCSAT and ACCSEC go in one request chain, as do SECCHK and ACCRDB, so a
connect is two round trips (three if the server refuses the first security
mechanism). What Db2 LUW 11.5 does, from recorded traffic:

- It answers `UNICODEMGR` 1208 with level 0, so DDM strings stay EBCDIC
  (CCSID 500) on LUW, EXCSATRD included. Asking for `CCSIDMGR` 1208 as well
  makes it reply with MGRLVLRM on correlation id 0, so the driver does not.
- With `AUTHENTICATION=SERVER` it accepts USRIDPWD (3) and lists 3 and 5 when
  refusing EUSRIDPWD; with `SERVER_ENCRYPT` it lists 7, 9 and 10 and offers
  `ENCALG` (X'1909') 1 (DES) and 2 (AES).
- With `SERVER_ENCRYPT` it takes EUSRIDPWD with AES whatever
  `ALTERNATE_AUTH_ENC` says. With `ALTERNATE_AUTH_ENC` `AES_ONLY` or `AES_CMP`
  it refuses DES with SECCHKCD X'1B', listing 7, 9 and 10 and `ENCALG` 2.
- A wrong password is SECCHKCD X'0F', an unknown user X'0A', and a missing
  database RDBNFNRM in reply to ACCSEC.
- ACCRDBRM carries `TYPDEFNAM QTDSQLX86`, the CCSIDs asked for in `TYPDEFOVR`
  (plus `CCSIDXML`), and a 2-byte `RDBINTTKN`; an SQLCARD with SQLCODE 0 and
  connect tokens follows it.

Security mechanisms: `USRIDPWD` (3) sends the password in clear text, so use it
with TLS. `EUSRIDPWD` (9) agrees a key with anonymous Diffie-Hellman and sends
the user id and password encrypted in CBC mode. `ACCSEC`'s `ENCALG` picks the
cipher; a server assumes DES without one, so the driver sends it only for AES.

| | DES (`ENCALG` 1) | AES (`ENCALG` 2) |
| --- | --- | --- |
| DH group | DRDA's fixed 256-bit prime | a fixed 512-bit prime (`auth/eusridpwd.ts`) |
| `SECTKN` | 32 bytes | 64 bytes |
| Key | middle 8 bytes of the shared secret | SHA-1 of each 32-byte half of the secret, the two digests overlapped by 8 bytes (XORed there) |
| IV | middle 8 bytes of the server's token | middle 16 bytes of the server's token |
| Cipher | DES-CBC, PKCS#5 | AES-256-CBC, PKCS#7 |

Both groups are computed with BigInt, as OpenSSL 3 refuses the 256-bit one.
OpenSSL 3 only has DES in its legacy provider, so the driver runs 3DES-EDE with
the key repeated, which is single DES. The AES group, key and IV derivation
were found by watching IBM's JDBC driver (`encryptionAlgorithm=2`) through the
Java crypto API, with no decompiling, and checked against Db2 11.5.8; a unit
test holds that connect's values as a known answer. The Diffie-Hellman
exchange is anonymous, so neither cipher stops an active attacker: TLS is the
real protection.

Not implemented (#38): Kerberos (`KERSEC`, 11) and security plugins (`PLGIN`,
15) need tickets or tokens from the operating system (GSS-API, SSPI) or a
KDC, which a dependency-free driver cannot get by itself; a hook that takes a
token from the caller is the likely route. The mechanisms that also encrypt
data (`EUSRIDDTA`, `EUSRPWDDTA`, 12 and 13) use DES only, which TLS replaces,
and the strong password substitute (`USRSSBPWD`, 8) is an Apache Derby
mechanism that Db2 does not offer.

## Data types

| Db2 type | Wire form | JS default |
| --- | --- | --- |
| SMALLINT, INTEGER | 2/4-byte int | `number` |
| BIGINT | 8-byte int | `string` (`bigint: 'bigint' \| 'number'`) |
| REAL, DOUBLE | IEEE 754 | `number` |
| DECIMAL, NUMERIC | packed decimal | `string` (`decimal: 'number'`) |
| DECFLOAT(16/34) | IEEE 754 decimal (DPD) | `string`, e.g. `'1.5E-100'`, `'NaN'`, `'-Infinity'` |
| CHAR, VARCHAR, LONG VARCHAR | SBCS/mixed in the column's CCSID | `string` |
| GRAPHIC, VARGRAPHIC | DBCS (UTF-16 in Unicode databases) | `string` |
| BINARY, VARBINARY, CHAR FOR BIT DATA | bytes | `Buffer` |
| DATE | `yyyy-mm-dd` | `string` (`dates: 'date'` gives a local `Date`) |
| TIME | `hh.mm.ss` on the wire | `string` `'hh:mm:ss'` (or `Date`) |
| TIMESTAMP(0-12) | `yyyy-mm-dd-hh.mm.ss.ffffff` | `string` `'yyyy-mm-dd hh:mm:ss.ffffff'` (or `Date`, ms precision) |
| BLOB, CLOB, DBCLOB, XML | in the row, `EXTDTA`, or by reference (`GETNXTCHK`) | `Buffer` / `string`, read whole; `LobStream` with `lobs: 'stream'` |
| BOOLEAN | SMALLINT at SQLAM 10 | `number` `0`/`1` |

`TypeOptions` (`bigint`, `decimal`, `dates`) picks the alternatives. Parameters
are typed from the statement's input descriptor when the server sends one;
otherwise from the value (`number` as INTEGER/DOUBLE, `bigint` as BIGINT,
`string` as VARCHAR or CLOB past 32 KB, `Buffer` as VARBINARY or BLOB, a stream as BLOB, `Date`
as TIMESTAMP, `boolean` as 0/1). `typed('DECIMAL', '1.50', { precision: 9,
scale: 2 })` forces a type. DECIMAL parameters truncate extra fraction digits
like Db2's CAST does; out-of-range values throw `RangeError`.

Facts from Db2 11.5 (SQLAM 10) that the codecs rely on:

- Even DRDA type codes are NOT NULL, odd ones nullable (a 1-byte indicator,
  `0x00` present, `0xFF` null, before the cell).
- LOB and XML columns are described with length `0x8009`: the row holds `0x02`
  plus an 8-byte length (all `ff` when unknown), and the data follows as one
  `EXTDTA` per non-empty value, with its own null indicator when nullable. Any
  LOB column makes the server send one row per `CNTQRY` (`FIXROWPRC`). Parameter
  LOBs must use the same form, with a `0x00` indicator in each `EXTDTA`.
- With `DYNDTAFMT` the status byte says where the value is: `0x01` inside the
  row (the 8-byte length, then the bytes), `0x02` in `EXTDTA`, `0x03` on the
  server (the length, then an 8-byte progressive reference). Rows are then
  packed in blocks (`LMTBLKPRC`), and a block with references never ends the
  query: `ENDQRYRM` comes on the next `CNTQRY`, with no rows.
- `GETNXTCHK` (X'2015', as IBM JDBC sends it): `PKGNAMCSN`, `QRYINSID`,
  X'214D' = 3, the reference (X'214F'), the most bytes to return (X'214E'),
  and X'2162' = TRUE to start at the value's first byte. The reply is an
  `EXTDTA` of length X'8004' (a null indicator for a nullable column, then
  the chunk) and `ENDDTARM` (X'2214'), with X'2164' = TRUE after the last
  chunk. A reference stays valid across commits (cursors are held) until the
  next `CNTQRY` or `CLSQRY`.
- A LOB parameter of unknown length (placeholder length all ones, `EXTDTA`
  of length X'8004' continued over as many DSS segments as it needs) is
  accepted, as IBM JDBC sends one.
- Queries end with `ENDQRYRM`; Db2 does not send an SQLCA-100 row to this driver
  (it does to IBM's CLP).
- `SQLDARD` at `TYPSQLDA` 4/5 (extended): SQLDHGRP has three extra VCs after the
  six shorts; each column is precision, scale, 8-byte length, type, CCSID and
  8 more bytes, then SQLDOPTGRP (name, label, comment), SQLUDTGRP and SQLDXGRP
  (base table, schema and column), each ending in an extra VC pair. Names are in
  the mixed (`_m`) slot. TIMESTAMP scale comes from the length.
- `PRPSQLSTT` of a statement without result columns, and `DSCSQLSTT` without
  parameter markers, answer `SQLCARD` instead of `SQLDARD`.
- Db2 rejects subnormal REAL/DOUBLE values (SQL0302) and stores `-0` as `0`.

Values past 1 MiB are read in chunks, so `maxFrameBytes` no longer limits a
LOB read whole (a 300 MB BLOB reads either way); a JS string holds at most
about 512 MiB, so read larger character LOBs as streams. LOB locators (SQL
`FREE LOCATOR`, `SUBSTR` on a locator) are not used: progressive references
cover reading, and streams cover writing. A `CALL`'s LOB OUT values and result
sets still come as `EXTDTA`, read whole.

Every type has nullable and non-null variants and round-trip tests against a real
server (`types-seed.test.ts`, `types-roundtrip.test.ts`).

DATE and TIME are read in any Db2 format, in case a z/OS or IBM i server sends
its installation default instead of ISO (not yet seen on a live server): USA (`mm/dd/yyyy`, `hh:mm AM`), EUR
(`dd.mm.yyyy`, `hh.mm.ss`) and JIS come back as `yyyy-mm-dd` and `hh:mm:ss`.

## Other platforms (z/OS and IBM i)

Db2 for z/OS and Db2 for IBM i speak the same DRDA protocol, so the driver
connects to them the same way (`port` is usually 446 on both). What differs,
and the code path for each:

| | Db2 LUW (x86) | Db2 for z/OS | Db2 for IBM i |
| --- | --- | --- | --- |
| `PRDID` / `server.product` | `SQL` / `LUW` | `DSN` / `ZOS` | `QSQ` / `IBMI` |
| `TYPDEFNAM` | `QTDSQLX86` | `QTDSQL370` | `QTDSQL400` |
| Integers | little-endian | big-endian | big-endian |
| REAL, DOUBLE | IEEE 754 | System/370 hexadecimal (`hexFloat`) | IEEE 754 |
| Character data | Unicode (1208/1200) | EBCDIC subsystem CCSIDs, or per column with MDD/SDA | job CCSID (often 37), 65535 for untagged columns |
| NUMERIC | packed | packed | zoned decimal possible |
| DATE/TIME format | ISO | install default (`DSNHDECP`) | job/connection default |
| Dynamic SQL packages | `NULLID.SYSSHxyy`, bound at install | `SYSLHxyy` (385 sections), must be bound from a client (`db2 bind @ddcsmvs.lst` or JCC `DB2Binder`), often into a site collection | must be bound the same way (`@ddcs400.lst`), into library `NULLID` |
| Database name | the database (8 chars) | location name (up to 16) | relational database name (up to 18, `WRKRDBDIRE`) |
| Catalog | `SYSCAT` | `SYSIBM` | `QSYS2` |

- **Byte order and floats** come from `ACCRDBRM` (`server.littleEndian`,
  `server.hexFloat`) and only affect data the server sends: rows and
  SQLCAs. HFP is decoded in `types/hex-float.ts`; the driver itself always
  sends `QTDSQLX86` data (little-endian, IEEE) and the server converts.
  IBM's JDBC and CLI drivers both read `QTDSQL370` floats as hexadecimal
  (checked black-box against a fake server), so the driver does too.
- **SQLCA text** uses the server's single-byte CCSID; one without a codec
  falls back to EBCDIC 37 on a big-endian server and UTF-8 otherwise
  (`session/sqlca-codec.ts`), so SQLSTATEs stay readable and statements still
  run. The SQLCA of a failed connect comes before the server names its
  CCSIDs, so it is read as UTF-8 for LUW (`QDB2/...` server classes) and
  EBCDIC 37 otherwise.
- **Character data**: the server's CCSIDs from `ACCRDBRM` decode most
  columns; an MDD/SDA pair in `QRYDSC` overrides one column's CCSID. The
  driver sends its own text in UTF-8 everywhere. Single-byte EBCDIC is
  covered (see Encoding); double-byte and mixed EBCDIC (Japanese, Chinese,
  Korean host CCSIDs) is not yet, and fails only the columns that use it.
  Statement text goes in the mixed part of `SQLSTT` as UTF-8, as `ACCRDB`
  declares, on non-Unicode LUW databases too.
- **Packages**: Db2 for z/OS and IBM i do not ship the CLI packages, so
  someone with BIND authority binds them once from a Db2 client. Sites that
  bind into their own collection set `packageCollection` (or
  `CURRENTPACKAGESET=...`). On z/OS the driver uses `SYSLH200`-`SYSLH202`
  (385 sections), which both IBM's JDBC `DB2Binder` and the CLI bind create;
  IBM i uses `SYSSH` (65 sections) like LUW. Without the packages, the
  first statement fails with SQLCODE -805 (package not found); a z/OS site
  that bound only the small packages sets `largePackages: false`.
- **Prepared statements on z/OS** are dropped when a unit of work ends (the
  packages are bound `KEEPDYNAMIC(NO)`), so after a commit or rollback a
  `PreparedStatement` is prepared again, in the same round trip as the
  statement it runs (`statement/reprepare.ts`), as IBM's drivers do.
- **SQLAM level**: older z/OS levels agree to an SQLAM below 10. The
  `SQLDARD` then has the DRDA 4 layout, without the SQLAM 10 fields, and
  `parseSqldard` reads it by `session.sql.sqlam`. That layout follows
  Apache Derby's client; no capture from a real SQLAM 7-9 server checks it.
- **Unicode tables on z/OS** describe single-byte columns as CCSID 367
  (US-ASCII), which the codec registry decodes as Latin-1. The z/OS catalog
  is Unicode, while `SYSIBM.SYSDUMMY1` is EBCDIC.
- **Cancel**: z/OS sends no interrupt token (`RDBINTTKN`), so `cancel()`
  there closes the connection instead of interrupting the statement.
- **Encrypted logins**: sites with `TCPALVER=SERVER_ENCRYPT` need AES
  (security mechanism 9 with `ENCALG` 2), which `auto` proposes first. It
  is checked against Db2 LUW only; no z/OS capture confirms it yet.
- **IBM drivers' licence check**: right after connecting, IBM's own drivers
  run a Db2 Connect licence check against z/OS and IBM i
  (`DB2LIC.SYSLIC`). This driver does not, and needs no Db2 Connect licence.
- **IBM i commitment control**: tables in a library that is not journaled
  refuse changes under any isolation level but *NONE (SQL7008). Schemas made
  with `CREATE SCHEMA` are journaled.
- **Client info** (`clientInfo`) goes as `SET CLIENT USERID|WRKSTNNAME|APPLNAME`
  in `EXCSQLSET`, which IBM's drivers send to z/OS too.
- **Not handled yet**: IBM i's `*NONE`/NC isolation,
  catalog queries (Beekeeper's job), and SQLCODE message text on z/OS.

### Testing against z/OS or IBM i

**Emulator suite**: `pnpm test:emulator` runs `test/emulator/` against
[db2-zos-emulator](https://github.com/rathboma/DB2-IBM-zos-dev-emulator), a
DRDA server in Node (a dev dependency) that answers the way Db2 for z/OS
does: EBCDIC DDM strings, `QTDSQL370` (big-endian, hexadecimal floats),
EBCDIC subsystem CCSIDs and Unicode tables marked with MDD/SDA, `DSN`
SQLCAs, -805 for unbound packages, SQLAM levels 7-10, the IBM i profile,
and USA/EUR/JIS date formats. It stores data in `node:sqlite`, so it checks
the wire format, not Db2's SQL. It runs in CI on every push. Its research
notes (IBM docs, and black-box runs of IBM's JDBC and CLI drivers) are in
the emulator's `research/` folder.

There is no Docker image for a real z/OS or IBM i, so they are tested with a reduced suite
(`test/remote/`) against a server you name: connect, DDL, inserts with
literals and with parameters, a query over the common types, and an error.

```sh
DB2_REMOTE='HOSTNAME=pub400.com;PORT=446;DATABASE=PUB400;UID=me;PWD=...' \
DB2_REMOTE_SCHEMA=MYLIB pnpm test:remote
```

`DB2_REMOTE` is a CLI-style connection string (add `CURRENTPACKAGESET=...`
when the packages are not in `NULLID`), and `DB2_REMOTE_SCHEMA` the schema or
library to work in. The suite logs the server's product, `TYPDEFNAM` and
CCSIDs. Unit tests cover the same data with hand-built z/OS-style replies
(`test/fixtures/zos/`).

Where to get a server (none is set up for this project yet):

- **IBM i**: [PUB400.COM](https://pub400.com) gives free IBM i accounts with a
  personal library. It limits connections per IP address and is a shared
  playground, so it suits manual runs, not CI. Whether its DRDA port (446)
  is reachable from outside, and whether the CLI packages are bound there,
  needs checking with an account. IBM Power Virtual Server offers IBM i by
  the hour.
- **z/OS**: no free system offers DRDA access. [IBM Wazi as a
  Service](https://www.ibm.com/cloud/wazi-as-a-service) runs z/OS with Db2 for
  z/OS as an IBM Cloud virtual server (paid, by the hour), and IBM Z
  Development and Test Environment is the licensed on-premises option.

## Development

Requires Node 22+ and pnpm (version pinned in `package.json`).

```sh
pnpm install
pnpm lint          # ESLint (file-size and layering rules) + Prettier check
pnpm typecheck     # tsc, strict
pnpm test:unit     # Vitest with coverage, no Docker needed
pnpm build         # ESM + CJS + .d.ts into dist/
pnpm test:smoke    # import dist/ from both ESM and CommonJS
```

`pnpm format` fixes formatting and auto-fixable lint problems.

`pnpm docs:api` builds the TypeDoc API reference into `docs/api/` (git-ignored); CI
builds it on every push and fails on warnings, such as a public type that
references one `src/index.ts` does not export.

### Installing from GitHub

Until a version is on npm, an app can depend on a commit:
`"db2-node": "git+https://github.com/rathboma/db2-node.git#<sha>"`. The
`prepare` script builds `dist/` when the package manager installs it from git
(pnpm needs the package allowed to run build scripts).

### Releasing

Releases are published to npm from CI (`.github/workflows/release.yml`) when a
`v*` tag is pushed:

1. Move the `Unreleased` notes in `CHANGELOG.md` under a `## x.y.z` heading
   and commit it (`npm version` refuses a dirty working tree).
2. `npm version x.y.z` (commits the version and tags `vx.y.z`), then
   `git push --follow-tags`.
3. The workflow checks that the tag matches `package.json` and the changelog has
   the section (`scripts/release-check.mjs`), runs lint, typecheck, unit tests,
   build and smoke tests, then a second job (the only one with `id-token`
   rights) publishes with npm provenance and creates the GitHub release from
   the changelog section. A prerelease version (`0.2.0-beta.1`) is published
   under the `next` dist-tag and marked as a prerelease.

Publishing needs npm trusted publishing configured for this repository and
workflow, or an `NPM_TOKEN` secret.

### Protocol tracing

`DB2_NODE_TRACE=1`, or the `trace` connection option, logs every DSS sent and
received with its structure and code point names. `trace: true` writes to
stderr, `trace: (line) => ...` receives each line, and `trace: false` turns it
off even when the variable is set. `PASSWORD`, `NEWPASSWORD` and `SECTKN` data
is always masked, a security command whose payload cannot be parsed is masked
whole, and bytes that do not start with a DSS header are not shown. The
transport passes whole frames from its framer, never raw socket chunks. User
ids, SQL text and parameter values are not masked, so a trace can still hold
secrets written into SQL.

```
db2-node #2 >> send 45 bytes
  RQSDSS corr=1 len=45 @0000
    EXCSAT (X'1041') len=39 @0006
      EXTNAM (X'115E') len=11 @000a  84 82 f2 95 96 84 85  |.......|
      MGRLVLLS (X'1404') len=24 @0015  14 03 00 07 24 07 00 07 ...
```

Trace lives in `src/trace/`, below every other layer, so it parses DSS and DDM
headers on its own and never throws on bad input. It gets code point names from
an explicit `registerCodePointNames()` call, made by the session when it starts,
not from an import side effect, because the package is `sideEffects: false` and
bundlers may drop such imports.

## Testing

**Unit tests** (Vitest, `test/unit/`) cover every codec and command with byte-level
fixtures. Fixtures are hex dumps in `test/fixtures/` recorded from a real Db2
server by the fixture recorder (below), so tests reflect real server behaviour, not our reading
of the spec. Unit tests need no Docker and run on every push.

Fixture files are annotated hex: `#` or `//` start comments, `@send` and `@recv`
mark direction, and hex may be spaced or packed.

```
# EXCSAT sent by the driver
@send
00 2d d0 01 00 01      # RQSDSS len=45 corr=1
00 27 10 41            # EXCSAT
...
```

Helpers in `test/helpers/`: `loadHexFixture(name, direction?)` and
`loadConversation(name)` read fixtures, `formatHexFixture(chunks)` writes them
(for the recorder), and `expect(buf).toEqualBytes(expected)` fails with the first
differing offset, a hex window and an annotated structure diff.

**Fuzz tests** (`test/unit/fuzz/`) feed truncated, mutated and random bytes to the
frame splitter, DSS decoder and DDM reader, which must only ever throw
`Db2ProtocolError`. They use a seeded PRNG; `FUZZ_SEED=123 pnpm test:unit` reruns
with another seed, and a failure names its seed.

**Integration tests** (Vitest, `test/integration/`) run against a real Db2 LUW
server in Docker using [Testcontainers](https://node.testcontainers.org/):

- Image `icr.io/db2_community/db2` (Community Edition), started with
  `privileged: true`, `LICENSE=accept`, `DB2INST1_PASSWORD`, `DBNAME=TESTDB`, and
  waited on the `Setup has completed` log line. Every container also gets a TLS
  listener with a self-signed certificate for `localhost`.
- Db2 takes minutes to start, so one container per profile is started in Vitest
  `globalSetup` and shared by all suites; each suite works in its own schema
  (`useSuiteSchema()`), created and dropped around the suite.
- Profiles: `default` (`AUTHENTICATION=SERVER`) and `encrypt`
  (`AUTHENTICATION=SERVER_ENCRYPT`, so plain `USRIDPWD` is refused). Tests ask
  for one with `getDb2Server(profile)` or `describeWithProfile(profile)`.
- `DB2_TEST_URL` points the suite at an existing server instead (local or CI
  service), skipping Testcontainers.
- A seed (`test/integration/seed/`) creates schema `DB2NODE`: every column type
  (nullable and `NOT NULL`), LOBs past 32 KB, XML, and procedures with
  IN/OUT/INOUT parameters and two result sets.
- Until the driver can run SQL, the harness seeds and creates schemas with IBM's
  `db2` command line processor inside the container (`runClp()`), and checks
  that the server answers with a hand-built `EXCSAT` probe.

**Emulator suite**: `pnpm test:emulator` runs against a z/OS DRDA emulator
with no Docker; see [Testing against z/OS or IBM
i](#testing-against-zos-or-ibm-i).

**Remote suite**: `pnpm test:remote` runs a reduced suite against a server
named in `DB2_REMOTE`, for platforms without a Docker image; see [Testing
against z/OS or IBM i](#testing-against-zos-or-ibm-i).

**Recorded fixtures**: `pnpm fixtures:record` runs the scenarios in
`test/integration/recorder/scenarios.ts` through a recording TCP proxy and writes
`test/fixtures/recorded/*.hex`, with passwords and security tokens masked. Today
the client is IBM's CLP inside the container, so the fixtures show what IBM's own
driver sends; the driver's transport can use the same proxy later. Unit tests
check every recorded fixture is well formed and scrubbed.
`test/integration/recorder/record-driver.test.ts` records the same way with this
driver as the client (`driver-*.hex`: every seeded type, rows split across
blocks, 100 columns, every parameter type), because IBM's CLP asks for a private
SQLDA format and its fixtures do not show what this driver gets.

### Running integration tests locally

Needs Docker (Docker Desktop, or Docker Engine on Linux) with privileged
containers allowed, about 4 GB of free memory and 5 GB of disk for the image.

```sh
pnpm test:integration                               # default profile
DB2_TEST_PROFILES=default,encrypt pnpm test:integration
pnpm fixtures:record                                # rewrite test/fixtures/recorded/
```

- The first run pulls the image (about 1.5 GB compressed). After that a container
  is ready in about 80 seconds, then tests run.
- `DB2_TEST_URL=db2://db2inst1:password@host:50000/TESTDB` uses an existing server
  for the default profile instead of starting a container. Add
  `?tlsPort=50001&tlsCa=/path/ca.pem` for TLS tests (`&servername=` sets the name
  the certificate is checked against, default `localhost`), and
  `DB2_TEST_URL_ENCRYPT` for the encrypt profile; a requested profile without a
  URL still gets a container. Such servers are not seeded, and suites that need
  CLP (`describeWithClp()`) are skipped; run the files in `test/integration/seed/`
  with `db2 -td@ -f <file>` to seed one by hand.
- `DB2_TEST_IMAGE` overrides the image, for example another Db2 version.
- The image is amd64 only. On Apple Silicon it needs Rosetta/emulation in Docker,
  or use `DB2_TEST_URL` with a remote server.
- If a run is killed, Testcontainers' reaper removes the containers shortly after.
- The recorder's proxy listens on all host interfaces while it runs, and CLP in
  the container reaches it through `host.docker.internal`. A host firewall that
  blocks traffic from Docker's bridge to the host makes recording fail with
  "expected one connection".
- The committed fixtures name the server level they came from in their header
  (currently 11.5.8). CI records with the default image on every run and uploads
  the result as the `recorded-fixtures` artifact.

**CI** (GitHub Actions): lint, typecheck and unit tests on every push; integration
tests (both profiles, plus the recorder) on PRs and `main`, with the image cached
between runs. The integration job takes about 3 minutes: under a minute to pull
or load the image, about 90 seconds for Db2 to start and the tests to run.

**Debugging**: `DB2_NODE_TRACE=1` logs every DSS sent and received as annotated hex
(code point names, lengths). Wireshark's DRDA dissector is the second opinion.

## Code guidelines and file sizes

Small files keep the protocol code reviewable and make it easy to map code to the
spec. These are the rules:

- **Files: aim for under 300 lines, hard limit 500** (enforced with ESLint
  `max-lines`, blank lines and comments excluded: a warning at 300, an error
  at 501). If a file grows past 300, split
  it by responsibility before adding more.
- **Functions: aim for under 50 lines** (lint warns at 50 and fails at 100). Long parsers are split per DDM object or
  per FD:OCA triplet type.
- **One concept per file**: one DDM command (builder + reply parser) per file in
  `protocol/commands/`, one type family per file in `types/`, one CCSID table per
  file in `encoding/`.
- **Large tables are generated or split**: code points are grouped by area
  (`codepoints/commands.ts`, `replies.ts`, `objects.ts`, `params.ts`, `managers.ts`);
  EBCDIC tables are one file each. Generated files are named `*.generated.ts`,
  carry a header saying so, and are exempt from the line limits.
- **Tests mirror `src/`**: `src/protocol/commands/excsat.ts` is tested in
  `test/unit/protocol/commands/excsat.test.ts`. Test files may go to 800 lines;
  beyond that, split by scenario.
- **Layering**: imports only go down the stack in the [Architecture](#architecture)
  diagram, enforced by the local `layer-imports` lint rule (`eslint/layers.js`
  holds the layer map, and every file in `src/` must be in a layer). Codecs never
  do I/O. `src/errors/` and `src/trace/` are shared by every layer and import
  none of them. Only `src/index.ts` is public.
- **No runtime dependencies** without discussion. TypeScript `strict`, no `any` in
  `src/` except at well-commented protocol boundaries.
- **Spec references**: code implementing a spec rule cites it, e.g.
  `// DDM: EXCSAT (X'1041')`, so reviewers can check it against the standard.

## Roadmap

Each phase is a set of `epic` issues. Phase 1 is the smallest thing that can run a
query against Db2 in Docker.

Work areas: #2 foundation and tooling, #9 Docker test harness, #17 wire layer,
#25 encodings, #30 connection and auth, #39 data types, #53 SQL execution,
#64 transactions and pooling, #70 public API and release, #76 Beekeeper Studio
readiness, #81 z/OS and IBM i.

1. **Walking skeleton**: project tooling, Docker test harness, transport, DSS/DDM
   codecs, EBCDIC, `EXCSAT`/`ACCSEC`/`SECCHK`(`USRIDPWD`)/`ACCRDB`, `EXCSQLIMM`,
   simple `SELECT` with integer and string columns.
2. **Core SQL**: all scalar data types, prepared statements and parameters,
   cursors and streaming, transactions, error model and messages.
3. **Production ready**: TLS, encrypted auth, LOBs and XML, stored procedures and
   multiple result sets, cancellation and timeouts, pooling, public API polish,
   npm release.
4. **Beekeeper Studio**: validate against `BasicDatabaseClient` needs, bundling in
   Electron, prototype Db2 client in Beekeeper.
5. **Other platforms**: Db2 for z/OS and IBM i compatibility.

## References

Protocol specifications (the source of truth):

- The Open Group, *DRDA, Version 5*: Vol. 1 Distributed Relational Database
  Architecture (C114), Vol. 2 Formatted Data Object Content Architecture, FD:OCA
  (C115), Vol. 3 Distributed Data Management Architecture, DDM (C116). Available
  from [The Open Group library](https://publications.opengroup.org/).
- IBM documentation for the [Db2 CLI/ODBC driver](https://www.ibm.com/docs/en/db2/11.5)
  and JCC for behaviour such as default packages, `SQLCAMESSAGE` and connection keywords.

Implementations to read for behaviour (check licenses before reusing any code):

- [Apache Derby network client](https://github.com/apache/derby/tree/trunk/java/org.apache.derby.client)
  (`org.apache.derby.client.net`), a complete Java DRDA client. Apache-2.0.
- [pydrda](https://github.com/nakagami/pydrda), a pure Python DRDA driver for Db2 and Derby.
- [Wireshark DRDA dissector](https://gitlab.com/wireshark/wireshark/-/blob/master/epan/dissectors/packet-drda.c)
  for code point names and capture analysis.
- IBM's CLI/ODBC driver and `ibm_db` as the behavioural reference: capture their
  traffic with Wireshark to confirm what a real client sends.

## License

[Apache License 2.0](LICENSE)

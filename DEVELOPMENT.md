# Developing better-db2

How the code is laid out, how to run the tests, and the rules the code follows.

## Setup

Node 22+ and pnpm (version pinned in `package.json`).

```sh
pnpm install
pnpm lint          # ESLint (file-size and layer rules) + Prettier check
pnpm typecheck     # tsc, strict
pnpm test:unit     # unit tests, no Docker needed
pnpm build         # ESM + CJS + .d.ts into dist/
pnpm test:smoke    # import dist/ from ESM and CommonJS
pnpm docs:api      # TypeDoc API reference into docs/api/
```

`pnpm format` fixes formatting and auto-fixable lint problems.

## Architecture

The driver is a stack of layers. A file may import from its own layer or any layer below it, never above. Only `src/index.ts` is public.

| Layer         | Folder                                                             | What it does                                                                                              |
| ------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| 6. Public API | `src/client/`, `src/index.ts`                                      | `connect`, `Connection`, `Pool`, `Transaction`, streams                                                   |
| 5. Statements | `src/statement/`                                                   | queries, prepared statements, cursors, procedures, batches, LOB streams                                   |
| 4. Session    | `src/session/`                                                     | handshake, login, server profile, packages and sections, transaction state, cancel                        |
| 3. Commands   | `src/protocol/commands/`                                           | one file per DDM command: builds the request, parses the reply                                            |
| 2. Codecs     | `src/protocol/{dss,ddm,fdoca,sql}/`, `src/types/`, `src/encoding/` | pure functions over `Buffer`s: framing, DDM objects, row descriptors, SQLCA/SQLDA, data types, code pages |
| 1. Transport  | `src/transport/`                                                   | TCP/TLS socket, cutting the byte stream into frames, timeouts                                             |
| 0. Shared     | `src/errors/`, `src/trace/`                                        | error classes and protocol tracing, used by every layer                                                   |

The layer map is `eslint/layers.js`. The `layer-imports` lint rule fails on an import that goes up the stack, and every file in `src/` must be in a layer.

Other folders:

- `test/unit/` mirrors `src/`. `test/fixtures/` holds hex dumps recorded from a real Db2 server.
- `test/integration/` runs against real Db2 in Docker. `test/emulator/` runs against the z/OS emulator. `test/remote/` runs against a server you name.
- `scripts/` has the code page table generator, release checks and smoke tests.
- `docs/usage.md` is the user guide.

## Code rules

- **Files:** aim for under 300 lines, hard limit 500 (ESLint warns past 300, fails past 500; blank lines and comments don't count). Split by responsibility before it gets there.
- **Functions:** aim for under 50 lines (lint warns past 50, fails past 100).
- **Tests** mirror `src/` and may go to 800 lines.
- **Generated files** are named `*.generated.ts` and skip the line limits.
- **One concept per file:** one DDM command per file in `protocol/commands/`, one type family per file in `types/`.
- **Codecs never do I/O.**
- **No runtime dependencies** without discussion. TypeScript `strict`, no `any` in `src/` without a comment saying why.
- **Cite the spec** where code implements a protocol rule, e.g. `// DDM: EXCSAT (X'1041')`.

## Testing

**Unit tests** (`pnpm test:unit`) cover every codec and command with byte-level fixtures recorded from a real server. Fuzz tests in `test/unit/fuzz/` throw bad bytes at the parsers; `FUZZ_SEED=123 pnpm test:unit` reruns with another seed.

**Integration tests** (`pnpm test:integration`) start Db2 LUW in Docker with Testcontainers. You need Docker with privileged containers, about 4 GB of memory and 5 GB of disk. The first run pulls the image; after that Db2 takes about 80 seconds to start.

```sh
pnpm test:integration                                    # default profile
DB2_TEST_PROFILES=default,encrypt pnpm test:integration  # also AUTHENTICATION=SERVER_ENCRYPT
DB2_TEST_URL=db2://db2inst1:password@host:50000/TESTDB pnpm test:integration  # use an existing server
DB2_TEST_IMAGE=ibmcom/db2:11.5.8.0 pnpm test:integration                     # another image
```

`DB2_TEST_URL` servers aren't seeded, and suites that need IBM's `db2` command line are skipped. Add `?tlsPort=50001&tlsCa=/path/ca.pem` to run the TLS tests (otherwise they're skipped), and set `DB2_TEST_URL_ENCRYPT` for the encrypt profile.

The image is amd64 only. On Apple Silicon, use Rosetta in Docker or point `DB2_TEST_URL` at a remote server.

**Emulator tests** (`pnpm test:emulator`) run against [db2-ibm-zos-dev-emulator](https://github.com/rathboma/db2-ibm-zos-dev-emulator), a DRDA server in Node that answers like Db2 for z/OS and IBM i. No Docker needed. It's a dev dependency pinned to a commit.

**Remote tests** (`pnpm test:remote`) run a small suite against a real server you name, for platforms with no Docker image:

```sh
DB2_REMOTE='HOSTNAME=pub400.com;PORT=446;DATABASE=PUB400;UID=me;PWD=...' \
DB2_REMOTE_SCHEMA=MYLIB pnpm test:remote
```

**Recording fixtures:** `pnpm fixtures:record` starts the Docker container, runs scenarios through a recording proxy and rewrites `test/fixtures/recorded/`, with passwords masked.

**CI** runs lint, typecheck, unit tests, emulator tests, the build, smoke tests, the API docs build and integration tests on pull requests and pushes to `main`.

## Protocol tracing

`BETTER_DB2_TRACE=1`, or the `trace` connect option, logs every message sent and received with code point names. Passwords and security tokens are always masked; SQL text and parameter values are not. Wireshark's DRDA dissector is a good second opinion.

## Releasing

Pushing a `v*` tag publishes to npm from CI (`.github/workflows/release.yml`):

1. Move the `Unreleased` notes in `CHANGELOG.md` under a `## x.y.z` heading and commit.
2. `npm version x.y.z`, then `git push --follow-tags`.

The workflow checks the tag matches `package.json` and the changelog has the section (`scripts/release-check.mjs`), runs the checks, then publishes with provenance. Prerelease versions (`0.2.0-beta.1`) go under the `next` dist-tag.

Publishing needs npm trusted publishing or an `NPM_TOKEN` secret.

## References

- The Open Group, _DRDA, Version 5_: Vol. 1 DRDA (C114), Vol. 2 FD:OCA (C115), Vol. 3 DDM (C116), from [The Open Group library](https://publications.opengroup.org/).
- [Apache Derby network client](https://github.com/apache/derby/tree/trunk/java/org.apache.derby.client), a complete Java DRDA client.
- [pydrda](https://github.com/nakagami/pydrda), a pure Python DRDA driver.
- [Wireshark DRDA dissector](https://gitlab.com/wireshark/wireshark/-/blob/master/epan/dissectors/packet-drda.c).

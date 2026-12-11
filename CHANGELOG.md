# Changelog

All notable changes to this package. Versions follow [Semantic Versioning](https://semver.org/);
until 1.0.0, a minor version may change the public API.

## Unreleased

First release, not yet published:

- Connect over TCP or TLS with a password (clear or encrypted), using options or a
  CLI-style connection string.
- `query`, `execute`, `prepare`, `cursor` and `stream` (Node `Readable`), with
  parameters, column metadata and rows typed by `rowMode`.
- Every Db2 LUW scalar type; BIGINT, DECIMAL and date mapping per connection or
  per query.
- LOBs of any size: read whole in chunks by default, or as `LobStream`s with
  `lobs: 'stream'`; LOB parameters from a `Readable` or async iterable.
- Transactions (`conn.transaction(fn)`), autocommit control, isolation levels,
  `setSchema`, `setPath`, `setClientInfo`.
- `Db2SqlError` with SQLCODE, SQLSTATE, tokens and a category `code`.

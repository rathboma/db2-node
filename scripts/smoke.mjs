// Imports the built package through its exports map as an ES module.
import assert from 'node:assert/strict'
import { VERSION } from 'better-db2'

assert.equal(typeof VERSION, 'string')
console.log(`esm ok: better-db2 ${VERSION}`)

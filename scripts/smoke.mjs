// Imports the built package through its exports map as an ES module.
import assert from 'node:assert/strict'
import { VERSION } from 'db2-node'

assert.equal(typeof VERSION, 'string')
console.log(`esm ok: db2-node ${VERSION}`)

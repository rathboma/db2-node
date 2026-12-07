// Requires the built package through its exports map as CommonJS.
const assert = require('node:assert/strict')
const { VERSION } = require('db2-node')

assert.equal(typeof VERSION, 'string')
console.log(`cjs ok: db2-node ${VERSION}`)

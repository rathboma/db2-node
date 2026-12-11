// Requires the built package through its exports map as CommonJS.
const assert = require('node:assert/strict')
const { VERSION } = require('better-db2')

assert.equal(typeof VERSION, 'string')
console.log(`cjs ok: better-db2 ${VERSION}`)

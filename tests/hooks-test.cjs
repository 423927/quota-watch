'use strict'
const assert = require('node:assert/strict')
const low = require('../plugins/quota-watch/hooks/watch.cjs')
const now = 1000
const check = (mins,left,age=1,reset=now+10) =>
  low({now:now-age,rows:[{mins,left,reset}]},now).length
assert.equal(check(300,5),1)
assert.equal(check(300,6),0)
assert.equal(check(10080,1),1)
assert.equal(check(10080,2),0)
assert.equal(check(300,0,91),0)
assert.equal(check(300,0,1,now),0)
assert.equal(check(300,0,-1),0)
assert.equal(check(60,0),0)
console.log('PASS quota reminder thresholds and expiry')

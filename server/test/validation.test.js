import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePositiveDecimal } from '../src/validation.js'

test('positive database decimals preserve precision within NUMERIC(24,10)', () => {
  assert.equal(parsePositiveDecimal(' 00012.3400 '), '12.3400')
  assert.equal(parsePositiveDecimal('0.0000000001'), '0.0000000001')
  assert.equal(parsePositiveDecimal('99999999999999.9999999999'), '99999999999999.9999999999')
})

test('positive database decimals reject zero, invalid syntax, and values beyond database precision', () => {
  for (const value of ['0', '0.000', '-1', '1e-8', '1.', '1.00000000001', '100000000000000', '', '  ']) {
    assert.equal(parsePositiveDecimal(value), null, `expected ${value} to be rejected`)
  }
  assert.equal(parsePositiveDecimal(1.25), null)
})

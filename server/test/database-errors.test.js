import test from 'node:test'
import assert from 'node:assert/strict'
import { databaseConstraintResponse } from '../src/database-errors.js'

test('database constraint errors map to safe client messages', () => {
  const cases = [
    ['23502', 400, 'A required value is missing.'],
    ['23503', 409, 'A related record is missing or is no longer available.'],
    ['23505', 409, 'A record with these details already exists.'],
    ['23514', 400, 'One or more values do not meet the required rules.'],
    ['23P01', 409, 'The requested change conflicts with an existing record.'],
  ]

  for (const [code, status, message] of cases) {
    assert.deepEqual(databaseConstraintResponse({ code, detail: 'private database detail' }), { status, message })
  }
  assert.equal(databaseConstraintResponse({ code: '08006', detail: 'connection detail' }), null)
  assert.equal(databaseConstraintResponse({ code: 'toString' }), null)
})

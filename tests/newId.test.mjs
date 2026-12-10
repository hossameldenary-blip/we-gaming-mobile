import assert from 'node:assert/strict'
import test from 'node:test'
import { newId } from '../src/utils.ts'

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function withCrypto(value, run) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { value, configurable: true, writable: true })
  try {
    return run()
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor)
    else delete globalThis.crypto
  }
}

test('uses crypto.randomUUID when it exists', () => {
  let calls = 0
  const fixed = '123e4567-e89b-42d3-a456-426614174000'
  const id = withCrypto({
    randomUUID: () => {
      calls += 1
      return fixed
    },
  }, () => newId())
  assert.equal(calls, 1)
  assert.equal(id, fixed)
  assert.equal(id.length, 36)
  assert.match(id, UUID_V4)
})

test('builds a valid v4 UUID from getRandomValues on http/LAN (no randomUUID)', () => {
  let calls = 0
  const cryptoApi = {
    getRandomValues(array) {
      calls += 1
      assert.ok(array instanceof Uint8Array)
      assert.equal(array.length, 16)
      for (let index = 0; index < array.length; index += 1) {
        array[index] = (index * 37 + 11) & 0xff
      }
      return array
    },
  }
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const id = withCrypto(cryptoApi, () => newId())
    assert.equal(id.length, 36)
    assert.match(id, UUID_V4)
  }
  assert.equal(calls, 50)
})

test('falls back to Math.random when crypto is unavailable', () => {
  const id = withCrypto(undefined, () => newId())
  assert.equal(id.length, 36)
  assert.match(id, UUID_V4)
})

test('never repeats an id', () => {
  const ids = new Set(Array.from({ length: 500 }, () => newId()))
  assert.equal(ids.size, 500)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { accountIdbName, DEFAULT_IDB_NAME } from '../src/lib/idbStorage.ts'

test('accountIdbName isolates IndexedDB databases per Nimi account and leaves standalone DB distinct', () => {
  const alice = accountIdbName('acct-alice')
  const bob = accountIdbName('acct-bob')
  assert.notEqual(alice, DEFAULT_IDB_NAME)
  assert.notEqual(bob, DEFAULT_IDB_NAME)
  assert.notEqual(alice, bob)
  assert.equal(accountIdbName('acct/alice:1'), `${DEFAULT_IDB_NAME}:nimi:acct%2Falice%3A1`)
})

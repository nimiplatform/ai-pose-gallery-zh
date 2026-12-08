import { imageDownloadName } from '../src/lib/persistentImages'
import test from 'node:test'
import assert from 'node:assert/strict'
import { runtimeReferenceImage } from '../src/nimi/reference-image'

test('already supported still-image references retain their original bytes and MIME type', async () => {
  for (const mimeType of ['image/png', 'image/jpeg']) {
    const source = new Blob([Uint8Array.from([0, 1, 2, 7, 0, 255])], { type: mimeType })
    const result = await runtimeReferenceImage(source)
    assert.equal(result.blob, source)
    assert.equal(result.mimeType, mimeType)
  }
})
test('a non-image input cannot be mislabeled as a PNG reference', async () => {
  await assert.rejects(runtimeReferenceImage(new Blob(['hello'], { type: 'text/plain' })), /PNG/)
})

test('downloads keep the encoding of visible saved images', () => {
  assert.equal(imageDownloadName('character', 'data:image/jpeg;base64,/9j/'), 'character.jpg')
  assert.equal(imageDownloadName('character', 'data:image/png;base64,iVBOR'), 'character.png')
})

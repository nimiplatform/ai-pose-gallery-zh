import assert from 'node:assert/strict'
import test from 'node:test'
import { imageGenerationFailureMessage } from '../src/nimi/image-generation-error'

test('shows distinct Chinese reasons for filtered, incomplete, and unreadable images', () => {
  for (const [detail, expected] of [
    ['finishReason=IMAGE_SAFETY', /安全检查.*IMAGE_SAFETY/],
    ['blockReason=SAFETY', /输入.*SAFETY/],
    ['finishReason=MAX_TOKENS', /长度上限.*MAX_TOKENS/],
    ['finishReason=NO_IMAGE', /没有返回最终图片.*NO_IMAGE/],
    ['finishReason=IMAGE_OTHER', /其他或未指定原因.*IMAGE_OTHER/],
    ['image could not be decoded', /无法解码/],
    ['no final image', /没有返回最终图片/],
  ] as const) {
    assert.match(imageGenerationFailureMessage('Gemini image: ' + detail), expected)
    assert.match(imageGenerationFailureMessage('Studio image: ' + detail), expected)
  }
  assert.match(imageGenerationFailureMessage('provider returned invalid output'), /没有更具体的原因/)
  assert.equal(imageGenerationFailureMessage('disk full'), 'disk full')
})

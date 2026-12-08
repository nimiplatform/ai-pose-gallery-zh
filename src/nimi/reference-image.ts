/** Preserve the original file in the gallery. Runtime image references carry still PNG or JPEG bytes. */
export async function runtimeReferenceImage(
  image: Blob,
): Promise<{ blob: Blob; mimeType: 'image/jpeg' | 'image/png' }> {
  if (image.type === 'image/png' || image.type === 'image/jpeg') return { blob: image, mimeType: image.type }
  if (image.type !== 'image/webp' && image.type !== 'image/gif')
    throw new Error('参考图须为 PNG、JPEG、WebP 或 GIF。')
  const frame = await createImageBitmap(image)
  try {
    const canvas = new OffscreenCanvas(frame.width, frame.height)
    const context = canvas.getContext('2d', { alpha: true })
    if (!context) throw new Error('无法转换参考图片')
    context.drawImage(frame, 0, 0)
    return { blob: await canvas.convertToBlob({ type: 'image/png' }), mimeType: 'image/png' }
  } finally {
    frame.close()
  }
}

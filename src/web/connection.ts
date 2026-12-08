import type { NimiAppScope } from '@nimiplatform/app-shell'
import { chunkSize, uploadLimit, workspaceId, type PictureChunk } from '@/nimi/gallery-contract'

const pause = (delay: number) => new Promise<void>((resolve) => setTimeout(resolve, delay))
export async function connectGallery(scope: NimiAppScope) {
  const targets = (await scope.client.integration.listCatalog()).filter(
    (t) => t.integrationId === workspaceId && t.available && t.permittedOperations.includes('studio.read'),
  )
  if (targets.length !== 1)
    throw new Error(
      targets.length
        ? '检测到多个已授权的桌面图库，请在 Home 的「集成」中选择要用的那一个。'
        : '请在电脑安装并打开图库 App，并在 Nimi Home 的「集成」中允许这个网页访问桌面图库。',
    )
  const { targetRef } = targets[0]
  async function call<T>(operation: string, input: unknown = {}): Promise<T> {
    scope.signal.throwIfAborted()
    let response = await scope.client.integration.invoke({
      targetRef,
      operation,
      inputJson: JSON.stringify(input),
    })
    const stop = Date.now() + 65000
    while (response.status === 'accepted') {
      scope.signal.throwIfAborted()
      if (Date.now() > stop) throw new Error('电脑的处理状态尚未确认，请刷新合成台查看结果。')
      await pause(60)
      response = await scope.client.integration.getCall({ callId: response.callId })
    }
    scope.signal.throwIfAborted()
    if (response.status !== 'completed') {
      let reason = response.errorCode || response.status
      try {
        reason = JSON.parse(response.resultJson).error || reason
      } catch {}
      throw new Error(reason)
    }
    return JSON.parse(response.resultJson) as T
  }
  // A page can contain twelve visible thumbnails. Keep image transfers bounded
  // so opening the catalog does not exhaust the WebRTC consumer's inflight calls.
  let imagesInFlight = 0
  const imageWaiters: (() => void)[] = []
  async function picture(op: 'picture.read' | 'result.read', input: Record<string, unknown>) {
    if (imagesInFlight >= 3) await new Promise<void>((resolve) => imageWaiters.push(resolve))
    else imagesInFlight++
    try {
      scope.signal.throwIfAborted()
      const chunks: Uint8Array<ArrayBuffer>[] = []
      let offset = 0,
        size: number | undefined,
        media = ''
      do {
        const part = await call<PictureChunk>(op, { ...input, offset })
        const bytes = Uint8Array.from(atob(part.data), (v) => v.charCodeAt(0))
        if (
          part.offset !== offset ||
          !bytes.length ||
          bytes.length > chunkSize ||
          part.size > 128 * 1024 ** 2 ||
          offset + bytes.length > part.size ||
          (size !== undefined && size !== part.size) ||
          !/^image\/(png|webp|jpeg|gif)$/.test(part.type)
        )
          throw new Error('图片传输不完整')
        chunks.push(bytes)
        offset += bytes.length
        size = part.size
        media = part.type
      } while (offset < size)
      return new Blob(chunks, { type: media })
    } finally {
      const next = imageWaiters.shift()
      if (next) next()
      else imagesInFlight--
    }
  }
  async function upload(file: File) {
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      file.size > uploadLimit ||
      !file.size
    )
      throw new Error('请选择 24 MiB 以内的 PNG、JPEG 或 WebP 图片')
    const id = crypto.randomUUID(),
      name = file.name.slice(0, 160) || '参考图片'
    for (let offset = 0; offset < file.size; ) {
      const bytes = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer())
      let binary = ''
      for (const byte of bytes) binary += String.fromCharCode(byte)
      const ack = await call<{ offset: number }>('upload.append', {
        id,
        name,
        media: file.type,
        total: file.size,
        offset,
        data: btoa(binary),
      })
      if (ack.offset !== offset + bytes.length) throw new Error('电脑未确认图片上传')
      offset = ack.offset
    }
    return { id, uploaded: true }
  }
  return { call, picture, upload, targetRef }
}
export type GalleryConnection = Awaited<ReturnType<typeof connectGallery>>

import { t } from '../i18n'

// Runtime persists a short, sanitized reasonDetail, also available on resumed jobs.
export function imageGenerationFailureMessage(detail: string): string {
  switch (detail) {
    case 'provider returned invalid output':
      return t('模型服务返回的结果无法用于生成图片。任务记录中没有更具体的原因。')
    case 'content filtering blocked this request or response':
      return t('模型服务的内容检查拦截了本次请求或结果。')
    case 'Gemini image: no final image':
      return t('Gemini 没有返回最终图片。')
    case 'Gemini image: unreadable image data':
      return t('Gemini 返回了图片数据，但无法解码。')
    case 'Gemini image: image could not be decoded':
      return t('Gemini 返回了图片数据，但无法解码。')
    case 'Gemini image: unsupported image format':
      return t('Gemini 返回的图片格式无法读取。')
    case 'Gemini image: invalid usage data':
      return t('Gemini 返回的用量数据无效，本次结果无法保存。')
    case 'Gemini image: multiple final images':
      return t('Gemini 返回了多张最终图片，本次任务需要一张。')
    case 'Gemini image: expected one candidate':
      return t('Gemini 返回的候选结果数量异常，无法确定最终图片。')
    case 'Gemini image: no recognized finish reason':
      return t('Gemini 未提供可识别的生成结束原因。')
  }
  const match = /^Gemini image: (finishReason|blockReason)=([A-Z_]+)$/.exec(detail)
  if (!match) return detail
  const [, source, reason] = match
  const message = source === 'blockReason' ? t('Gemini 拦截了输入的提示词或参考图。') : geminiFinishMessage(reason)
  return reason === 'UNKNOWN' ? message : `${message} (${reason})`
}

function geminiFinishMessage(reason: string): string {
  switch (reason) {
    case 'MAX_TOKENS':
    case 'CONTINUATION':
      return t('Gemini 达到本次输出长度上限，图片生成提前结束。')
    case 'SAFETY':
    case 'IMAGE_SAFETY':
    case 'IMAGE_PROHIBITED_CONTENT':
    case 'PROHIBITED_CONTENT':
    case 'BLOCKLIST':
    case 'MODEL_ARMOR':
    case 'ESCALATION':
      return t('Gemini 的安全检查拦截了这次生成。')
    case 'RECITATION':
    case 'AUDIO_RECITATION':
    case 'IMAGE_RECITATION':
      return t('Gemini 检测到输出可能复现已有内容，已停止生成。')
    case 'SPII':
      return t('Gemini 检测到可能包含敏感个人信息，已停止生成。')
    case 'NO_IMAGE':
      return t('Gemini 没有返回最终图片。')
    case 'OTHER':
    case 'IMAGE_OTHER':
    case 'FINISH_REASON_UNSPECIFIED':
      return t('Gemini 将这次图像生成失败归为其他或未指定原因。')
    case 'LANGUAGE':
      return t('Gemini 遇到了不支持的语言，已停止生成。')
    case 'PUP_LIMITED_DISABLED':
      return t('Gemini 因账号使用政策限制停止了生成。')
    case 'MALFORMED_RESPONSE':
      return t('Gemini 返回的结果格式有误。')
    default:
      return t('Gemini 提前结束了图像生成。')
  }
}

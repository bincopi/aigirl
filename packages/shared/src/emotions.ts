export const EMOTIONS = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'think',
  'surprised',
  'awkward',
  'question',
  'curious',
] as const

export type EmotionName = (typeof EMOTIONS)[number]

export const DEFAULT_EMOTION: EmotionName = 'neutral'

export const EMOTION_LABELS: Record<EmotionName, string> = {
  neutral: '平静',
  happy: '有点开心',
  sad: '低落',
  angry: '不太高兴',
  think: '在思考',
  surprised: '有点意外',
  awkward: '有点别扭',
  question: '在问你',
  curious: '有点好奇',
}

export function isEmotionName(value: unknown): value is EmotionName {
  return typeof value === 'string' && (EMOTIONS as readonly string[]).includes(value)
}

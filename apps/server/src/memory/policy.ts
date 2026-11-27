export const SENSITIVE_PATTERN = /密码|口令|api[\s_-]?key|密钥|身份证|银行卡|住址|家庭地址|联系电话|手机号|token|secret/i
export const LIFE_SENSITIVE_PATTERN = /辞职|待业|失业|健康|生病|医院|手术|怀孕|分手|离婚|去世|家庭|收入|工资|债务/i

export function isSensitiveFact(value: string): boolean {
  return SENSITIVE_PATTERN.test(value)
}

export function isLifeSensitiveFact(value: string): boolean {
  return LIFE_SENSITIVE_PATTERN.test(value)
}

export function normalizeFactDescription(value: string): string {
  return value
    .toLocaleLowerCase('zh-CN')
    .replace(/[\s，。！？、；：,.!?;:]/g, '')
    .slice(0, 200)
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value))
    return 0
  return Math.min(1, Math.max(0, value))
}

export function clampLevel(value: number): 0 | 1 | 2 | 3 {
  if (value <= 0)
    return 0
  if (value === 1)
    return 1
  if (value >= 3)
    return 3
  return 2
}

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

/**
 * Character-bigram set used for near-duplicate detection.
 *
 * Chinese text has no word boundaries, so bigrams are a cheap approximation of
 * "same content". Latin words and digits are kept as whole tokens.
 */
function similarityTokens(value: string): Set<string> {
  const normalized = normalizeFactDescription(value)
  const chars = [...normalized]
  const tokens = new Set<string>()

  for (let index = 0; index < chars.length - 1; index += 1)
    tokens.add(`${chars[index]}${chars[index + 1]}`)
  for (const word of normalized.match(/[a-z0-9]{2,}/g) ?? [])
    tokens.add(word)
  if (tokens.size === 0 && chars.length > 0)
    tokens.add(chars[0] as string)

  return tokens
}

interface Similarity {
  jaccard: number
  containment: number
  candidateSize: number
  existingSize: number
}

function similarityOf(left: string, right: string): Similarity {
  const a = similarityTokens(left)
  const b = similarityTokens(right)
  if (a.size === 0 || b.size === 0) {
    const equal = a.size === b.size
    return {
      jaccard: equal ? 1 : 0,
      containment: equal ? 1 : 0,
      candidateSize: a.size,
      existingSize: b.size,
    }
  }

  let intersection = 0
  for (const token of a) {
    if (b.has(token))
      intersection += 1
  }
  const union = a.size + b.size - intersection
  return {
    jaccard: intersection / union,
    containment: intersection / Math.min(a.size, b.size),
    candidateSize: a.size,
    existingSize: b.size,
  }
}

/**
 * Similarity of two fact descriptions in [0, 1].
 *
 * Chinese text has no word boundaries, so this compares character bigrams.
 * Containment (intersection over the smaller set) is used because the common
 * duplicate shape is "the same fact, one version longer": e.g.
 * "用户去法院提交资料" vs "用户今天下午去法院提交资料". Jaccard alone scores
 * that pair low and misses it.
 */
export function factSimilarity(left: string, right: string): number {
  const { jaccard, containment } = similarityOf(left, right)
  return Math.max(jaccard, containment)
}

/**
 * True when a candidate fact is close enough to an existing one to skip it.
 *
 * A near-duplicate is only skipped when it does not add substantially more
 * detail than what is already stored. A longer candidate is treated as new
 * information rather than a rephrasing, so enrichment is not silently dropped.
 */
export const DUPLICATE_SIMILARITY_THRESHOLD = 0.85
const ENRICHMENT_RATIO = 1.35

export function isNearDuplicateFact(
  candidate: string,
  existing: Iterable<string>,
  threshold = DUPLICATE_SIMILARITY_THRESHOLD,
): boolean {
  for (const value of existing) {
    if (!value)
      continue
    const { jaccard, containment, candidateSize, existingSize } = similarityOf(candidate, value)
    if (Math.max(jaccard, containment) < threshold)
      continue
    if (candidateSize > existingSize * ENRICHMENT_RATIO)
      continue
    return true
  }
  return false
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

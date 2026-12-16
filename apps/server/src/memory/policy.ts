export const SENSITIVE_PATTERN = /密码|口令|api[\s_-]?key|密钥|身份证|银行卡|住址|家庭地址|联系电话|手机号|token|secret/i
export const LIFE_SENSITIVE_PATTERN = /辞职|待业|失业|健康|生病|医院|手术|怀孕|分手|离婚|去世|家庭|收入|工资|债务/i

export function isSensitiveFact(value: string): boolean {
  return isHardSensitiveFact(value)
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

/*
 * One write policy for every path that can create a memory.
 *
 * The extractor used to be the only caller that filtered hard-sensitive facts,
 * while the model's write_memory tool could save the same text directly as an
 * active memory by reporting needs_confirmation=false. The store now asks this
 * module what may be saved; callers only say where the fact came from.
 */
export type MemoryWriteSource = 'manual' | 'extractor' | 'tool' | 'compactor' | 'system'

export interface MemoryWriteAssessment {
  blocked: boolean
  hardSensitive: boolean
  sensitivity: 'normal' | 'sensitive'
  needsConfirmation: boolean
  status: 'candidate' | 'active'
}

const REVIEW_PRONE_TYPES = new Set(['profile', 'state', 'relationship'])
const EXPLICIT_REVIEW_TYPES = new Set(['identity', 'boundary', 'promise'])

const SECRET_VALUE_PATTERNS = [
  /\bsk-[a-z0-9_-]{16,}\b/i,
  /\b(?:ghp|github_pat|xox[baprs]|AIza)[a-z0-9_-]{12,}\b/i,
  /\bBearer\s+[a-z0-9._~+/=-]{16,}\b/i,
  /\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b/i,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
]

function looksLikeChineseId(value: string): boolean {
  const match = value.match(/(?<!\d)([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?!\d)/)
  return match !== null
}

function looksLikeBankCard(value: string): boolean {
  for (const match of value.matchAll(/(?<!\d)(?:\d[ -]?){15,18}\d(?!\d)/g)) {
    const digits = match[0].replace(/\D/g, '')
    if (digits.length < 16 || digits.length > 19)
      continue
    let sum = 0
    let double = false
    for (let index = digits.length - 1; index >= 0; index -= 1) {
      let digit = Number(digits[index])
      if (double) {
        digit *= 2
        if (digit > 9)
          digit -= 9
      }
      sum += digit
      double = !double
    }
    if (sum % 10 === 0)
      return true
  }
  return false
}

function looksLikeContactOrAddress(value: string): boolean {
  if (/(?<!\d)1[3-9]\d{9}(?!\d)/.test(value))
    return true
  // A detailed postal address usually names both an administrative area and a
  // street/building locator. Requiring both avoids treating “住在上海” as a
  // hard-sensitive address.
  return /(?:省|市|区|县).{0,24}(?:路|街|巷|大道|小区|号楼|单元|室)/.test(value)
}

/** Hard-sensitive content: credentials and identifiers, with or without a label. */
export function isHardSensitiveFact(value: string): boolean {
  return SENSITIVE_PATTERN.test(value)
    || SECRET_VALUE_PATTERNS.some(pattern => pattern.test(value))
    || looksLikeChineseId(value)
    || looksLikeBankCard(value)
    || looksLikeContactOrAddress(value)
}

export function assessMemoryWrite(input: {
  description: string
  body: string
  type: string
  confidence: number
  sensitivity?: 'normal' | 'sensitive' | undefined
  needsConfirmation?: boolean | undefined
  requestedStatus?: string | undefined
  source: MemoryWriteSource
  explicitUserRequest?: boolean | undefined
}): MemoryWriteAssessment {
  const text = `${input.description}\n${input.body}`
  const hardSensitive = isHardSensitiveFact(text)
  const lifeSensitive = isLifeSensitiveFact(text)
  const sensitivity = hardSensitive || lifeSensitive || input.sensitivity === 'sensitive'
    ? 'sensitive'
    : 'normal'

  // Automated paths never save credentials/identifiers. A person typing one
  // into the memory page may keep it locally, but only after the separate
  // candidate-confirmation step — never straight into the active index.
  if (hardSensitive && input.source !== 'manual' && input.source !== 'system') {
    return {
      blocked: true,
      hardSensitive,
      sensitivity,
      needsConfirmation: true,
      status: 'candidate',
    }
  }

  if (input.source === 'system') {
    const needsConfirmation = input.needsConfirmation ?? input.requestedStatus === 'candidate'
    return {
      blocked: false,
      hardSensitive,
      sensitivity,
      needsConfirmation,
      status: input.requestedStatus === 'candidate' || needsConfirmation ? 'candidate' : 'active',
    }
  }

  if (input.source === 'manual') {
    const needsConfirmation = hardSensitive || input.requestedStatus === 'candidate' || input.needsConfirmation === true
    return {
      blocked: false,
      hardSensitive,
      sensitivity,
      needsConfirmation,
      status: needsConfirmation ? 'candidate' : 'active',
    }
  }

  const reviewProne = REVIEW_PRONE_TYPES.has(input.type)
    || (EXPLICIT_REVIEW_TYPES.has(input.type) && !input.explicitUserRequest)
  const needsConfirmation = input.source === 'compactor'
    || input.needsConfirmation === true
    || sensitivity === 'sensitive'
    || input.confidence < 0.75
    || reviewProne

  return {
    blocked: false,
    hardSensitive,
    sensitivity,
    needsConfirmation,
    status: needsConfirmation ? 'candidate' : 'active',
  }
}

/*
 * Suppression fingerprints for forgotten/rejected memories.
 *
 * Deleting the row alone is not enough: the extractor would happily learn the
 * same fact again from a later conversation. Keeping the plaintext to compare
 * against would defeat the deletion, so only SHA-256 fingerprints of the
 * normalized text and of its similarity tokens are stored. The token hashes
 * let a rephrasing be recognised with the same near-duplicate rule used for
 * live memories, without a readable copy of the fact surviving anywhere.
 */
export interface MemorySuppression {
  descriptionFingerprint: string
  bodyFingerprint: string
  descriptionTokenHashes: string[]
  bodyTokenHashes: string[]
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

function rightRotate(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

/**
 * Synchronous SHA-256, because the store's write path is synchronous and
 * WebCrypto only offers the async form. Inputs here are one memory at a time,
 * so the plain implementation costs nothing measurable.
 */
export function sha256Hex(value: string): string {
  const bytes = new TextEncoder().encode(value)
  const bitLength = bytes.length * 8
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 4, bitLength >>> 0)
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000))

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const words = new Uint32Array(64)

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1)
      words[index] = view.getUint32(offset + index * 4)
    for (let index = 16; index < 64; index += 1) {
      const s0 = rightRotate(words[index - 15]!, 7) ^ rightRotate(words[index - 15]!, 18) ^ (words[index - 15]! >>> 3)
      const s1 = rightRotate(words[index - 2]!, 17) ^ rightRotate(words[index - 2]!, 19) ^ (words[index - 2]! >>> 10)
      words[index] = (words[index - 16]! + s0 + words[index - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let index = 0; index < 64; index += 1) {
      const sum1 = rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)
      const choice = (e & f) ^ (~e & g)
      const temp1 = (h + sum1 + choice + SHA256_K[index]! + words[index]!) >>> 0
      const sum0 = rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (sum0 + majority) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(word => word.toString(16).padStart(8, '0'))
    .join('')
}

function suppressionFingerprint(value: string): string {
  return sha256Hex(normalizeFactDescription(value))
}

function suppressionTokenHashes(value: string): string[] {
  return [...similarityTokens(value)].map(token => sha256Hex(token)).sort()
}

export function createMemorySuppression(description: string, body: string): MemorySuppression {
  return {
    descriptionFingerprint: suppressionFingerprint(description),
    bodyFingerprint: suppressionFingerprint(body),
    descriptionTokenHashes: suppressionTokenHashes(description),
    bodyTokenHashes: suppressionTokenHashes(body),
  }
}

function hashedSimilarity(candidateHashes: string[], suppressedHashes: string[]): Similarity {
  const a = new Set(candidateHashes)
  const b = new Set(suppressedHashes)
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
  for (const hash of a) {
    if (b.has(hash))
      intersection += 1
  }
  return {
    jaccard: intersection / (a.size + b.size - intersection),
    containment: intersection / Math.min(a.size, b.size),
    candidateSize: a.size,
    existingSize: b.size,
  }
}

function matchesSuppressedText(
  candidate: string,
  fingerprint: string,
  tokenHashes: string[],
): boolean {
  if (!candidate.trim())
    return false
  if (suppressionFingerprint(candidate) === fingerprint)
    return true
  const similarity = hashedSimilarity(suppressionTokenHashes(candidate), tokenHashes)
  return Math.max(similarity.jaccard, similarity.containment) >= DUPLICATE_SIMILARITY_THRESHOLD
    && similarity.candidateSize <= similarity.existingSize * ENRICHMENT_RATIO
}

export function matchesMemorySuppression(
  description: string,
  body: string,
  suppressions: Iterable<MemorySuppression>,
): boolean {
  for (const suppression of suppressions) {
    if (matchesSuppressedText(description, suppression.descriptionFingerprint, suppression.descriptionTokenHashes))
      return true
    if (matchesSuppressedText(body, suppression.bodyFingerprint, suppression.bodyTokenHashes))
      return true
    // Extractors sometimes swap which field carries the short form.
    if (matchesSuppressedText(description, suppression.bodyFingerprint, suppression.bodyTokenHashes))
      return true
    if (matchesSuppressedText(body, suppression.descriptionFingerprint, suppression.descriptionTokenHashes))
      return true
  }
  return false
}

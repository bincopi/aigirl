/**
 * Chinese has no word boundaries, so FTS5's unicode61 tokenizer would index a
 * whole sentence as one token. Indexing overlapping CJK bigrams (plus Latin
 * words) gives FTS5 something it can actually match: “下周二面试” becomes
 * “下周 周二 二面 面试”.
 */
export function memorySearchTokens(value: string): string[] {
  const normalized = value.toLocaleLowerCase('zh-CN')
  const tokens = new Set<string>()
  for (const word of normalized.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? [])
    tokens.add(word)
  for (const run of normalized.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+/g) ?? []) {
    const chars = [...run]
    if (chars.length === 1) {
      tokens.add(chars[0] as string)
      continue
    }
    for (let index = 0; index < chars.length - 1; index += 1)
      tokens.add(`${chars[index]}${chars[index + 1]}`)
  }
  return [...tokens]
}

export function memorySearchText(parts: Array<string | undefined>): string {
  return memorySearchTokens(parts.filter(Boolean).join('\n')).join(' ')
}

/** FTS5 MATCH expression: quoted tokens OR-ed, safe against query syntax. */
export function memoryFtsQuery(value: string): string | undefined {
  const tokens = memorySearchTokens(value).slice(0, 40)
  if (tokens.length === 0)
    return undefined
  return tokens.map(token => `"${token.replaceAll('"', '""')}"`).join(' OR ')
}

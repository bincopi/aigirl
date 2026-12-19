import { describe, expect, it } from 'vitest'

import { extractDocxText, extractPdfText, relevantChunks } from '../attachments/documents'
import { modelCapabilities } from '../routes/model'
import { buildCustomCard, exportCharacterCard, parseCharacterCardImport } from './custom'

describe('custom character cards', () => {
  it('builds a card with boundaries and timezone', () => {
    const card = buildCustomCard({
      name: '小满',
      systemPrompt: '她是邻家姐姐。',
      boundaries: '不要提工作',
      timezone: 'Asia/Tokyo',
    })
    expect(card.name).toBe('小满')
    expect(card.systemPrompt).toContain('边界')
    expect(card.timezone).toBe('Asia/Tokyo')
  })

  it('imports SillyTavern v2 and exports round-trip', () => {
    const input = parseCharacterCardImport({
      spec: 'chara_card_v2',
      data: {
        name: '阿梨',
        description: '开朗的咖啡师',
        personality: '话多',
        first_mes: '来啦，喝点什么？',
      },
    })
    expect(input?.name).toBe('阿梨')
    expect(input?.greeting).toContain('喝点什么')
    const card = buildCustomCard(input!)
    const exported = exportCharacterCard(card)
    const again = parseCharacterCardImport(exported)
    expect(again?.name).toBe('阿梨')
  })
})

describe('model capabilities', () => {
  it('detects vision and context size', () => {
    expect(modelCapabilities('gpt-4o-mini').vision).toBe(true)
    expect(modelCapabilities('deepseek-chat').vision).toBe(false)
    expect(modelCapabilities('gemini-2.0-flash').contextTokens).toBeGreaterThan(100_000)
  })
})

describe('document extraction', () => {
  it('extracts PDF text from an uncompressed stream', async () => {
    const pdf = '%PDF-1.4\n1 0 obj\n<<>>\nstream\nBT (Hello PDF) Tj ET\nendstream\nendobj\n%%EOF'
    const text = await extractPdfText(new TextEncoder().encode(pdf))
    expect(text).toContain('Hello PDF')
  })

  it('extracts DOCX text from a stored entry', async () => {
    const xml = '<w:document><w:p><w:r><w:t>你好文档</w:t></w:r></w:p></w:document>'
    const name = new TextEncoder().encode('word/document.xml')
    const data = new TextEncoder().encode(xml)
    const bytes = new Uint8Array(30 + name.length + data.length)
    const view = new DataView(bytes.buffer)
    view.setUint32(0, 0x04034B50, true)
    view.setUint16(8, 0, true)
    view.setUint32(18, data.length, true)
    view.setUint32(22, data.length, true)
    view.setUint16(26, name.length, true)
    bytes.set(name, 30)
    bytes.set(data, 30 + name.length)
    expect(await extractDocxText(bytes)).toContain('你好文档')
  })

  it('picks relevant chunks from long text', () => {
    const filler = '无关内容。'.repeat(600)
    const text = `${filler}面试安排在下周二上午。${filler}`
    const picked = relevantChunks(text, '面试什么时候', 2400)
    expect(picked).toContain('面试安排')
  })
})

/**
* Minimal PDF / DOCX text extraction without native dependencies.
*
* PDF: inflate FlateDecode streams and pull Tj/TJ text-showing operators.
* DOCX: unzip word/document.xml (stored or raw-deflate entries) and strip
* XML tags, keeping paragraph breaks. Scanned-image PDFs yield nothing —
* the caller then falls back to naming the file, and image attachments get
* a vision summary instead.
*/

async function inflate(bytes: Uint8Array, format: 'deflate' | 'deflate-raw'): Promise<Uint8Array | undefined> {
try {
const stream = new DecompressionStream(format)
const writer = stream.writable.getWriter()
void writer.write(bytes as BufferSource)
void writer.close()
const chunks: Uint8Array[] = []
const reader = stream.readable.getReader()
for (;;) {
const { done, value} = await reader.read()
if (done)
break
if (value)
chunks.push(value)
}
const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
const out = new Uint8Array(total)
let offset = 0
for (const chunk of chunks) {
out.set(chunk, offset)
offset += chunk.length
}
return out
}
catch {
return undefined
}
}

function decodePdfString(raw: string): string {
return raw
.replace(/\\n/g, '\n')
.replace(/\\r/g, '')
.replace(/\\\(/g, '(')
.replace(/\\\)/g, ')')
.replace(/\\\\/g, '\\')
}

export async function extractPdfText(bytes: Uint8Array): Promise<string> {
const latin = new TextDecoder('latin1').decode(bytes)
const parts: string[] = []
const streamPattern = /stream\r?\n([\s\S]*?)\r?\nendstream/g
let match: RegExpExecArray | null
while ((match = streamPattern.exec(latin))!== null) {
const raw = match[1]?? ''
const rawBytes = Uint8Array.from(raw, char => char.charCodeAt(0) & 0xFF)
const inflated = rawBytes[0] === 0x78 ? await inflate(rawBytes, 'deflate') : undefined
const content = inflated
? new TextDecoder('utf-8').decode(inflated)
: raw
if (!content.includes('Tj') &&!content.includes('TJ'))
continue
const textPattern = /\((?:\\.|[^()\\])*\)\s*Tj|\[(?:[^\]])*\]\s*TJ/g
let textMatch: RegExpExecArray | null
while ((textMatch = textPattern.exec(content))!== null) {
const strings = textMatch[0].match(/\((?:\\.|[^()\\])*\)/g)?? []
const joined = strings
.map(item => decodePdfString(item.slice(1, -1)))
.join('')
if (joined.trim())
parts.push(joined)
}
}
return parts.join('\n').trim()
}

export async function extractDocxText(bytes: Uint8Array): Promise<string> {
const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
let offset = 0
while (offset + 30 <= bytes.length) {
const signature = view.getUint32(offset, true)
if (signature!== 0x04034B50)
break
const method = view.getUint16(offset + 8, true)
const compressedSize = view.getUint32(offset + 18, true)
const nameLength = view.getUint16(offset + 26, true)
const extraLength = view.getUint16(offset + 28, true)
const nameStart = offset + 30
const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength))
const dataStart = nameStart + nameLength + extraLength
const data = bytes.subarray(dataStart, dataStart + compressedSize)
if (name === 'word/document.xml') {
const xmlBytes = method === 8? await inflate(data, 'deflate-raw'): data
if (!xmlBytes)
return ''
const xml = new TextDecoder('utf-8').decode(xmlBytes)
return xml
.replace(/<w:p[ >][\s\S]*?<\/w:p>/g, match => `${match}\n`)
.replace(/<[^>]+>/g, '')
.replace(/&lt;/g, '<')
.replace(/&gt;/g, '>')
.replace(/&amp;/g, '&')
.replace(/&quot;/g, '"')
.split('\n')
.map(line => line.trim())
.filter(Boolean)
.join('\n')
}
offset = dataStart + compressedSize
}
return ''
}

export async function extractDocumentText(
name: string,
mimeType: string,
bytes: Uint8Array,
): Promise<string | undefined> {
const lower = name.toLowerCase()
if (lower.endsWith('.pdf') || mimeType === 'application/pdf') {
const text = await extractPdfText(bytes)
return text || undefined
}
if (lower.endsWith('.docx')
|| mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
const text = await extractDocxText(bytes)
return text || undefined
}
return undefined
}

/**
* Long text: return the chunks most relevant to the query instead of only
* the first 6,000 characters. Falls back to head+tail when nothing matches.
*/
export function relevantChunks(text: string, query: string, maxChars = 6000): string {
if (text.length <= maxChars)
return text
const chunkSize = 1200
const chunks: string[] = []
for (let index = 0; index < text.length; index += chunkSize)
chunks.push(text.slice(index, index + chunkSize))
const terms = new Set<string>()
const cjk = [...query].filter(char => /[\u4e00-\u9fff]/.test(char))
for (let index = 0; index < cjk.length - 1; index += 1)
terms.add(`${cjk[index]}${cjk[index + 1]}`)
for (const word of query.toLowerCase().match(/[a-z0-9]{2,}/g)?? [])
terms.add(word)
const scored = chunks.map((chunk, index) => {
let score = 0
for (const term of terms) {
if (chunk.includes(term))
score += 1
}
return { chunk, index, score}
})
const picked = scored
.filter(item => item.score > 0)
.sort((left, right) => right.score - left.score)
.slice(0, Math.floor(maxChars / chunkSize))
.sort((left, right) => left.index - right.index)
if (picked.length === 0) {
return `${text.slice(0, maxChars - 500)}\n\n……（文件较长，中间省略）……\n\n${text.slice(-400)}`
}
return picked
.map(item => `\n${item.chunk}`)
.join('\n\n')
}

// Exports this machine's database as the backup file the phone imports.
//
//   npx tsx scripts/export-backup.ts [out.json]
//
// Runs the same `exportBackup()` the server route uses, so the file's format
// cannot drift from the importer's. Writes into `data/` by default, which is
// git-ignored: the file is the user's private history.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

import { exportBackup } from '../apps/server/src/backup/backup'

const source = fileURLToPath(new URL('../data/memory.db', import.meta.url))
const stamp = new Date().toISOString().slice(0, 10)
const out = process.argv[2] ?? fileURLToPath(new URL(`../data/aigirl-backup-${stamp}.json`, import.meta.url))

const db = new DatabaseSync(source)
const envelope = exportBackup(db)
db.close()

mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, JSON.stringify(envelope))

const counts = Object.entries(envelope.tables)
  .map(([table, rows]) => `${table} ${rows?.length ?? 0}`)
  .join('，')
console.log(`已导出：${out}`)
console.log(counts)
console.log(`包含角色：${envelope.characters.join('、') || '无'}`)
console.log(`大小：${(JSON.stringify(envelope).length / 1024).toFixed(0)} KB`)
console.log(`\n把它传到手机，在 App 里打开 设置 → 数据 → 从电脑导入 选择这个文件。`)

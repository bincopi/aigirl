import { Hono } from 'hono'

import { backupCounts, exportBackup, importBackup, parseBackup } from '../backup/backup'

import type { AppEnv, CharacterHubLike } from '../runtime'

/** Same cap as a message attachment: a personal history is a few MB, not 100. */
const MAX_BACKUP_BYTES = 12 * 1024 * 1024

/**
 * Whole-database export and import, shown as 设置 → 数据 → 从电脑导入.
 *
 * Only the phone build's UI calls these, but the routes live in the shared app
 * because the export half is also how a backup is made on a laptop: the data
 * lives in exactly one database per machine, and copying it through the same
 * endpoint keeps the format in one place.
 *
 * There is no merge. Import replaces every table this app owns, in one
 * transaction; see `backup/backup.ts` for why.
 */
export function createBackupRoute(hub: CharacterHubLike) {
  const route = new Hono<AppEnv>()

  route.get('/export', (c) => {
    const database = c.get('runtime').database
    const envelope = exportBackup(database)
    const stamp = new Date(envelope.exportedAt).toISOString().slice(0, 10)
    return new Response(JSON.stringify(envelope), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="aigirl-backup-${stamp}.json"`,
        'Cache-Control': 'no-store',
      },
    })
  })

  /**
   * Read a file and report what is inside, without writing anything.
   *
   * The settings UI asks for this first so the user sees "74 条记忆，367 条消息"
   * before confirming; cancelling therefore cannot have changed the app.
   */
  route.post('/inspect', async (c) => {
    const raw = await readUpload(c)
    if (raw instanceof Response)
      return raw
    try {
      const envelope = parseBackup(raw)
      return c.json({
        exportedAt: envelope.exportedAt,
        version: envelope.version,
        characters: envelope.characters,
        counts: backupCounts(envelope),
      })
    }
    catch (error) {
      return c.json({
        error: {
          code: 'INVALID_BACKUP',
          message: error instanceof Error ? error.message : '备份文件无法读取。',
        },
      }, 400)
    }
  })

  route.post('/import', async (c) => {
    const raw = await readUpload(c)
    if (raw instanceof Response)
      return raw
    let envelope
    try {
      envelope = parseBackup(raw)
    }
    catch (error) {
      return c.json({
        error: {
          code: 'INVALID_BACKUP',
          message: error instanceof Error ? error.message : '备份文件无法读取。',
        },
      }, 400)
    }

    try {
      const result = await importBackup(c.get('runtime').database, envelope, knownCards(hub))
      // Imported pending extraction jobs should resume without waiting for
      // the next restart or chat turn.
      for (const characterId of result.characters) {
        if (!hub.availableIds.includes(characterId))
          continue
        const extractor = hub.resolve(characterId).memoryExtractor
        if (typeof extractor.start === 'function')
          extractor.start()
      }
      return c.json(result)
    }
    catch (error) {
      return c.json({
        error: {
          code: 'IMPORT_FAILED',
          message: error instanceof Error ? error.message : '导入失败，数据库没有改动。',
        },
      }, 500)
    }
  })

  return route
}

/**
 * Card ids the hub knows.
 *
 * `list()` is the picker's source and covers built-in plus bundled local
 * cards, which is exactly the set the import can make visible.
 */
function knownCards(hub: CharacterHubLike): Array<{ id: string }> {
  return hub.list().map(summary => ({ id: summary.id }))
}

async function readUpload(c: { req: { header: (name: string) => string | undefined, formData: () => Promise<FormData> } }): Promise<string | Response> {
  let form: FormData
  try {
    form = await c.req.formData()
  }
  catch {
    return new Response(JSON.stringify({
      error: { code: 'INVALID_UPLOAD', message: '请选择备份文件。' },
    }), { status: 400, headers: { 'Content-Type': 'application/json' } })
  }

  const file = form.get('file')
  if (!(file instanceof File)) {
    return new Response(JSON.stringify({
      error: { code: 'INVALID_UPLOAD', message: '请选择备份文件。' },
    }), { status: 400, headers: { 'Content-Type': 'application/json' } })
  }
  if (file.size > MAX_BACKUP_BYTES) {
    return new Response(JSON.stringify({
      error: { code: 'BACKUP_TOO_LARGE', message: '备份文件太大（超过 12 MB）。' },
    }), { status: 413, headers: { 'Content-Type': 'application/json' } })
  }
  return await file.text()
}

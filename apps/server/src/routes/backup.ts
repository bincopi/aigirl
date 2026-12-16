import { Hono } from 'hono'

import {
  backupConflictPreview,
  backupCounts,
  exportBackup,
  importBackup,
  loadBackupSnapshot,
  parseBackup,
  saveBackupSnapshot,
} from '../backup/backup'
import type { BackupAttachment, BackupEnvelope, BackupImportMode } from '../backup/backup'
import { isChatAttachment } from '@aigirl/shared'
import { toBase64, fromBase64 } from '../bytes'

import type { AppEnv, CharacterHubLike } from '../runtime'

/** Same cap as a message attachment: a personal history is a few MB, not 100. */
const MAX_BACKUP_BYTES = 64 * 1024 * 1024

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
async function collectAttachments(
  runtime: { database: import('../db/types').SqlDatabase, attachmentStore: import('../attachments/types').AttachmentStoreLike },
  envelope: BackupEnvelope,
): Promise<BackupAttachment[]> {
  const rows = runtime.database.prepare(`
    SELECT messages.attachments, conversations.character_id
    FROM messages JOIN conversations ON conversations.id = messages.conversation_id
    WHERE messages.attachments != '[]'
  `).all() as Array<{ attachments: string, character_id: string }>
  const wanted = new Map<string, { characterId: string, attachment: unknown }>()
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.attachments) as unknown
      if (!Array.isArray(parsed))
        continue
      for (const attachment of parsed) {
        if (isChatAttachment(attachment))
          wanted.set(`${row.character_id}:${attachment.id}`, { characterId: row.character_id, attachment })
      }
    }
    catch { /* skip malformed */ }
  }
  const attachments: BackupAttachment[] = []
  for (const { characterId, attachment } of wanted.values()) {
    if (!isChatAttachment(attachment))
      continue
    const loaded = await runtime.attachmentStore.load(characterId, attachment.id)
    if (loaded) {
      attachments.push({
        characterId,
        attachment: loaded.attachment as unknown as Record<string, unknown>,
        dataBase64: toBase64(loaded.bytes),
      })
    }
  }
  void envelope
  return attachments
}

async function restoreAttachments(
  runtime: { attachmentStore: import('../attachments/types').AttachmentStoreLike },
  envelope: BackupEnvelope,
): Promise<number> {
  let restored = 0
  for (const item of envelope.attachments ?? []) {
    if (!isChatAttachment(item.attachment))
      continue
    try {
      await runtime.attachmentStore.restore(
        item.characterId,
        item.attachment,
        fromBase64(item.dataBase64),
      )
      restored += 1
    }
    catch { /* one bad attachment must not fail the whole import */ }
  }
  return restored
}

export function createBackupRoute(hub: CharacterHubLike) {
  const route = new Hono<AppEnv>()

  route.get('/export', async (c) => {
    const runtime = c.get('runtime')
    const envelope = exportBackup(runtime.database)
    envelope.attachments = await collectAttachments(runtime, envelope)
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
        conflicts: backupConflictPreview(c.get('runtime').database, envelope),
        hasClientData: Boolean(envelope.clientData),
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

    const mode: BackupImportMode = c.req.query('mode') === 'merge' ? 'merge' : 'replace'
    try {
      const runtime = c.get('runtime')
      // Automatic pre-import snapshot: rollback endpoint restores this.
      const snapshot = exportBackup(runtime.database)
      snapshot.attachments = await collectAttachments(runtime, snapshot)
      saveBackupSnapshot(runtime.database, snapshot)
      const result = await importBackup(runtime.database, envelope, knownCards(hub), mode)
      const attachmentsRestored = await restoreAttachments(runtime, envelope)
      // Imported pending extraction jobs should resume without waiting for
      // the next restart or chat turn.
      for (const characterId of result.characters) {
        if (!hub.availableIds.includes(characterId))
          continue
        const extractor = hub.resolve(characterId).memoryExtractor
        if (typeof extractor.start === 'function')
          extractor.start()
      }
      return c.json({
        ...result,
        attachmentsRestored,
        clientData: envelope.clientData ?? null,
        rollbackAvailable: true,
      })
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

  /** Snapshot current data before a destructive clear, for rollback. */
  route.post('/snapshot', async (c) => {
    const runtime = c.get('runtime')
    const snapshot = exportBackup(runtime.database)
    snapshot.attachments = await collectAttachments(runtime, snapshot)
    saveBackupSnapshot(runtime.database, snapshot)
    return c.json({ ok: true, exportedAt: snapshot.exportedAt })
  })

  route.post('/rollback', async (c) => {
    const runtime = c.get('runtime')
    const snapshot = loadBackupSnapshot(runtime.database)
    if (!snapshot) {
      return c.json({
        error: { code: 'NO_SNAPSHOT', message: '没有可回滚的自动备份。' },
      }, 404)
    }
    const result = await importBackup(runtime.database, snapshot, knownCards(hub), 'replace')
    const attachmentsRestored = await restoreAttachments(runtime, snapshot)
    return c.json({ ...result, attachmentsRestored })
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
      error: { code: 'BACKUP_TOO_LARGE', message: '备份文件太大（超过 64 MB）。' },
    }), { status: 413, headers: { 'Content-Type': 'application/json' } })
  }
  return await file.text()
}

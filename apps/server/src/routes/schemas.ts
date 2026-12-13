import { z } from 'zod'

import { CHAT_ATTACHMENT_KINDS } from '@aigirl/shared'

export const chatAttachmentSchema = z.object({
  id: z.string().trim().min(1).max(80),
  kind: z.enum(CHAT_ATTACHMENT_KINDS),
  name: z.string().max(200),
  mimeType: z.string().max(160),
  size: z.number().int().nonnegative(),
})

export const historyMessageSchema = z.object({
  id: z.string().trim().max(160).optional(),
  role: z.enum(['user', 'assistant']),
  // An attachment-only message has no text. The chat route rejects a message
  // that has neither, so this stays permissive for history and compaction.
  content: z.string().max(12000).default(''),
  createdAt: z.number().int().nonnegative().optional(),
  attachments: z.array(chatAttachmentSchema).max(4).optional(),
})

export const conversationContextSchema = z.object({
  summary: z.string().max(12000).default(''),
  // Accept a generous upper bound so a legacy oversized list still arrives and
  // can be pruned against the current message window instead of failing the
  // whole request. The compactor enforces the real ceiling.
  coveredMessageIds: z.array(z.string().max(160)).max(4000).default([]),
  version: z.number().int().nonnegative().default(0),
  estimatedTokens: z.number().int().nonnegative().default(0),
  updatedAt: z.number().int().nonnegative().default(0),
})

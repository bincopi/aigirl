import { z } from 'zod'

export const historyMessageSchema = z.object({
  id: z.string().trim().max(160).optional(),
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(12000),
  createdAt: z.number().int().nonnegative().optional(),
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

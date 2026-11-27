export const RELATIONSHIP_STAGES = [
  'distant',
  'familiar',
  'close',
  'lover',
  'devoted',
] as const

export type RelationshipStage = (typeof RELATIONSHIP_STAGES)[number]

export const RELATIONSHIP_STAGE_LABELS: Record<RelationshipStage, string> = {
  distant: '疏离',
  familiar: '熟悉',
  close: '亲近',
  lover: '恋人',
  devoted: '深度亲密',
}

export interface RelationshipSnapshot {
  affinity: number
  stage: RelationshipStage
  stageLabel: string
  lastDelta: number
  lastReason: string
  updatedAt: number
}

export function clampAffinity(value: number): number {
  if (!Number.isFinite(value))
    return 55
  return Math.min(100, Math.max(0, Math.round(value)))
}

export function relationshipStageForAffinity(value: number): RelationshipStage {
  const affinity = clampAffinity(value)
  if (affinity <= 20)
    return 'distant'
  if (affinity <= 40)
    return 'familiar'
  if (affinity <= 60)
    return 'close'
  if (affinity <= 80)
    return 'lover'
  return 'devoted'
}

export function relationshipStageLabel(stage: RelationshipStage): string {
  return RELATIONSHIP_STAGE_LABELS[stage]
}

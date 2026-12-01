export type LifeBlockKind =
  | 'sleep'
  | 'routine'
  | 'work'
  | 'meal'
  | 'rest'
  | 'social'
  | 'personal'
  | 'commute'
  | 'free'

export type LifeEventStatus = 'scheduled' | 'resolved' | 'cancelled'
export type LifeThreadStatus = 'active' | 'closed'
export type LifeMood = 'calm' | 'happy' | 'irritated' | 'sad' | 'tired' | 'anxious' | 'excited'

export interface LifeState {
  mood: LifeMood
  moodScore: number
  energy: number
  stress: number
  focus: number
  socialBattery: number
  updatedAt: number
}

export interface LifeScheduleBlock {
  id: string
  startAt: number
  endAt: number
  kind: LifeBlockKind
  title: string
  location?: string
  status: 'planned' | 'done' | 'skipped'
}

export interface LifeEvent {
  id: string
  startAt: number
  endAt: number
  kind: string
  title: string
  summary: string
  outcome: string
  importance: number
  status: LifeEventStatus
  threadId?: string
}

export interface LifeThread {
  id: string
  title: string
  status: LifeThreadStatus
  importance: number
  summary: string
  openedAt: number
  closedAt?: number
  lastEventAt?: number
}

export interface LifeClock {
  simulatedAt: number
  lastAdvancedAt: number
  seedVersion: number
  timezone: string
}

export interface LifeTodaySnapshot {
  clock: LifeClock
  state: LifeState
  date: string
  plan: LifeScheduleBlock[]
  current: LifeScheduleBlock | null
  upcoming: LifeScheduleBlock[]
  recentEvents: LifeEvent[]
  threads: LifeThread[]
  pastDays?: Array<{ date: string, summary: string }> | undefined
  context: string
}

/**
 * Everything that differs between one character's days and another's.
 *
 * The engine (mood, energy, catch-up, sharing) is shared; only the raw
 * material is swapped. A card may name a built-in preset, or carry its own
 * template set — the second path is how a character kept out of the public
 * repository still gets her own schedule.
 */
export interface LifeBlockTemplate {
  kind: LifeBlockKind
  title: string
  start: readonly [number, number]
  end: readonly [number, number]
}

export interface LifeWorkVariant {
  title: string
  location: string
  thread: string
}

export interface LifeTemplateSet {
  weekday: readonly LifeBlockTemplate[]
  friday: readonly LifeBlockTemplate[]
  saturday: readonly LifeBlockTemplate[]
  sunday: readonly LifeBlockTemplate[]
  workVariants: readonly LifeWorkVariant[]
  personalPlaces: readonly string[]
  workOutcomes: readonly string[]
  socialOutcomes: readonly string[]
  personalOutcomes: readonly string[]
  routineOutcomes: readonly string[]
  mealOutcomes: readonly string[]
  restOutcomes: readonly string[]
  freeOutcomes: readonly string[]
  /** How a work block is reported in an event title / summary. */
  workEventTitle: (variant: LifeWorkVariant) => string
  workEventSummary: (variant: LifeWorkVariant) => string
}

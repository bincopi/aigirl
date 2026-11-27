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

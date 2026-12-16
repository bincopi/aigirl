import { useEffect, useRef, useState } from 'react'
import {
  Database,
  HardDrive,
  Heart,
  Layers,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  Volume2,
  X,
} from 'lucide-react'

import { AppearanceSettings } from './settings/AppearanceSettings'
import { CharacterSettings } from './settings/CharacterSettings'
import { ContextSettings } from './settings/ContextSettings'
import { DataSettings } from './settings/DataSettings'
import { MemorySettings } from './settings/MemorySettings'
import { ModelSettings } from './settings/ModelSettings'
import { RelationshipSettings } from './settings/RelationshipSettings'
import { VoiceSettings } from './settings/VoiceSettings'
import { useMemoryStore } from '../store/useMemoryStore'

export type SettingsTabId = 'character' | 'appearance' | 'model' | 'voice' | 'context' | 'relationship' | 'memory' | 'data'

interface SettingsDrawerProps {
  open: boolean
  onClose: () => void
  /** Tab to show when the drawer opens (the stage opens 角色 directly). */
  initialTab?: SettingsTabId | undefined
  /** Locate a memory's source message in chat; true when it was found there. */
  onLocateMemorySource?: ((messageId: string) => boolean) | undefined
}

const tabs = [
  { id: 'character', label: '角色', icon: UserRound },
  { id: 'appearance', label: '外观', icon: Sparkles },
  { id: 'model', label: '模型', icon: SlidersHorizontal },
  { id: 'voice', label: '语音', icon: Volume2 },
  { id: 'context', label: '上下文', icon: Layers },
  { id: 'relationship', label: '关系', icon: Heart },
  { id: 'memory', label: '记忆', icon: Database },
  { id: 'data', label: '数据', icon: HardDrive },
] as const

type TabId = (typeof tabs)[number]['id']

export function SettingsDrawer({ open, onClose, initialTab, onLocateMemorySource }: SettingsDrawerProps) {
  const [activeTab, setActiveTab] = useState<TabId>('character')
  const candidateCount = useMemoryStore(
    state => state.entries.filter(entry => entry.status === 'candidate').length,
  )
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  // Re-opening via a different entry point (the stage's switch button) has to
  // land on that tab, not on whatever was open last time.
  useEffect(() => {
    if (open && initialTab)
      setActiveTab(initialTab)
  }, [open, initialTab])

  useEffect(() => {
    if (!open)
      return

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()

    return () => {
      document.body.style.overflow = previousOverflow
    }
  }, [open])

  if (!open)
    return null

  return (
    <div className="drawer-layer">
      <button type="button" className="drawer-backdrop" onClick={onClose} aria-label="关闭设置" />
      <aside className="settings-drawer" role="dialog" aria-modal="true" aria-label="设置">
        <header className="settings-header">
          <div>
            <span className="settings-kicker">ROOM SETTINGS</span>
            <h2>把这里调成你想要的样子</h2>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="关闭设置"
          >
            <X size={19} />
          </button>
        </header>

        <nav className="settings-tabs" aria-label="设置分类">
          {tabs.map((tab) => {
            const Icon = tab.icon
            return (
              <button
                key={tab.id}
                type="button"
                className={activeTab === tab.id ? 'is-active' : ''}
                onClick={() => setActiveTab(tab.id)}
                aria-current={activeTab === tab.id ? 'page' : undefined}
              >
                <Icon size={15} />
                {tab.label}
                {tab.id === 'memory' && candidateCount > 0 && (
                  <span className="settings-tab-badge" aria-label={`${candidateCount} 条候选记忆待确认`}>
                    {candidateCount}
                  </span>
                )}
              </button>
            )
          })}
        </nav>

        <div className="settings-body">
          {activeTab === 'character' && <CharacterSettings />}
          {activeTab === 'appearance' && <AppearanceSettings />}
          {activeTab === 'model' && <ModelSettings />}
          {activeTab === 'voice' && <VoiceSettings />}
          {activeTab === 'context' && <ContextSettings />}
          {activeTab === 'relationship' && <RelationshipSettings />}
          {activeTab === 'memory' && (
            <MemorySettings onLocateSource={onLocateMemorySource} />
          )}
          {activeTab === 'data' && <DataSettings />}
        </div>
      </aside>
    </div>
  )
}

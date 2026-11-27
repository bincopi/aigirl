import { useEffect, useRef, useState } from 'react'
import {
  Database,
  HardDrive,
  Heart,
  Image,
  Layers,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react'

import { ArtSettings } from './settings/ArtSettings'
import { ContextSettings } from './settings/ContextSettings'
import { DataSettings } from './settings/DataSettings'
import { MemorySettings } from './settings/MemorySettings'
import { ModelSettings } from './settings/ModelSettings'
import { RelationshipSettings } from './settings/RelationshipSettings'
import { VoiceSettings } from './settings/VoiceSettings'

interface SettingsDrawerProps {
  open: boolean
  onClose: () => void
}

const tabs = [
  { id: 'model', label: '模型', icon: SlidersHorizontal },
  { id: 'voice', label: '语音', icon: Volume2 },
  { id: 'context', label: '上下文', icon: Layers },
  { id: 'relationship', label: '关系', icon: Heart },
  { id: 'art', label: '立绘', icon: Image },
  { id: 'memory', label: '记忆', icon: Database },
  { id: 'data', label: '数据', icon: HardDrive },
] as const

type TabId = (typeof tabs)[number]['id']

export function SettingsDrawer({ open, onClose }: SettingsDrawerProps) {
  const [activeTab, setActiveTab] = useState<TabId>('model')
  const closeButtonRef = useRef<HTMLButtonElement>(null)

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
              </button>
            )
          })}
        </nav>

        <div className="settings-body">
          {activeTab === 'model' && <ModelSettings />}
          {activeTab === 'voice' && <VoiceSettings />}
          {activeTab === 'context' && <ContextSettings />}
          {activeTab === 'relationship' && <RelationshipSettings />}
          {activeTab === 'art' && <ArtSettings />}
          {activeTab === 'memory' && <MemorySettings />}
          {activeTab === 'data' && <DataSettings />}
        </div>
      </aside>
    </div>
  )
}

import { useEffect, useState } from 'react'

import { CharacterStage } from './components/CharacterStage'
import { ChatPanel } from './components/ChatPanel'
import { SettingsDrawer } from './components/SettingsDrawer'
import { useAssetStore } from './store/useAssetStore'
import { useChatStore } from './store/useChatStore'
import { useHealthStore } from './store/useHealthStore'
import { useMemoryStore } from './store/useMemoryStore'
import { useRelationshipStore } from './store/useRelationshipStore'

export function App() {
  const [settingsOpen, setSettingsOpen] = useState(false)

  useEffect(() => {
    void useHealthStore.getState().load()
    void useChatStore.getState().hydrate()
    void useAssetStore.getState().load()
    void useMemoryStore.getState().load()
    void useRelationshipStore.getState().load()
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape')
        setSettingsOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div className="app-shell">
      <CharacterStage onOpenSettings={() => setSettingsOpen(true)} />
      <ChatPanel onOpenSettings={() => setSettingsOpen(true)} />
      <SettingsDrawer open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  )
}

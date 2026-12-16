import { useEffect, useState } from 'react'

import { CharacterStage } from './components/CharacterStage'
import { ChatPanel } from './components/ChatPanel'
import { Onboarding } from './components/Onboarding'
import { SettingsDrawer } from './components/SettingsDrawer'
import type { SettingsTabId } from './components/SettingsDrawer'
import { useChatStore } from './store/useChatStore'
import { useHealthStore } from './store/useHealthStore'
import { useMemoryStore } from './store/useMemoryStore'
import { useRelationshipStore } from './store/useRelationshipStore'

export function App() {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('character')

  const characterId = useChatStore(state => state.character.id)

  /*
   * Once at start-up, in this order:
   *
   * 1. the chat session already holds the card picked on the last visit (the
   *    store initialises from storage), so the first paint is not the wrong
   *    person;
   * 2. `/health` confirms that card with the server and awaits the switch if
   *    the server no longer serves it;
   * 3. only then hydrate, so the transcript is read from the confirmed card's
   *    slots. Hydrating after a failed `/health` is still safe — the card does
   *    not change in that case.
   */
  useEffect(() => {
    void useHealthStore.getState().load()
      .then(() => useChatStore.getState().hydrate())
  }, [])

  // Memory and relationship are character-scoped on the server, so they follow
  // the active character rather than loading once against whatever was default.
  useEffect(() => {
    void useMemoryStore.getState().load()
    void useRelationshipStore.getState().load()
  }, [characterId])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape')
        setSettingsOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const openSettings = (tab: SettingsTabId) => {
    setSettingsTab(tab)
    setSettingsOpen(true)
  }

  return (
    <div className="app-shell">
      <CharacterStage
        onOpenSettings={() => openSettings('model')}
        onSwitchCharacter={() => openSettings('character')}
      />
      <ChatPanel />
      <Onboarding onOpenSettings={tab => openSettings(tab as SettingsTabId)} />
      {/* Inside the shell, not a fixed overlay: the settings drawer belongs to
       * the phone screen, and on a wide window it must not slide out over the
       * desk next to the card. */}
      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        initialTab={settingsTab}
        onLocateMemorySource={(messageId) => {
          const found = useChatStore.getState().jumpToMessage(messageId)
          if (found)
            setSettingsOpen(false)
          return found
        }}
      />
    </div>
  )
}

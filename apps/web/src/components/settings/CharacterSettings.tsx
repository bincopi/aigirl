import { Ghost, UserRound } from 'lucide-react'

import { useChatStore } from '../../store/useChatStore'
import { useHealthStore } from '../../store/useHealthStore'

/**
 * The character picker.
 *
 * Switching happens entirely in the page: it stores the id, sends it as a
 * request header, and swaps transcript / memory / relationship to that card.
 * The server keeps each character's data separate, so switching back restores
 * the same conversation instead of mixing the two.
 */
export function CharacterSettings() {
  const characters = useHealthStore(state => state.characters)
  const defaultCharacterId = useHealthStore(state => state.defaultCharacterId)
  const active = useChatStore(state => state.character)
  const switchTo = useHealthStore(state => state.useCharacter)
  const switching = useHealthStore(state => state.loading)

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>角色</h3>
        <p>
          每个角色有自己的对话、记忆、关系和生活作息，切换后各自保留，不会串在一起。
        </p>
      </div>

      {characters.length === 0 && (
        <div className="inline-banner is-warning">
          正在读取角色列表……如果一直停在这样，检查服务端是否在运行。
        </div>
      )}

      {characters.length === 1 && (
        <div className="settings-note">
          <p>
            服务端只提供这一个角色。想加自己的角色，把角色卡放成本机文件，
            不用改仓库里的代码（见 README 的「添加自己的角色」）。
          </p>
        </div>
      )}

      <div className="model-cards">
        {characters.map((character) => {
          const isActive = character.id === active.id
          return (
            <button
              key={character.id}
              type="button"
              className={`model-card ${isActive ? 'is-active' : ''}`}
              onClick={() => void switchTo(character.id)}
              aria-pressed={isActive}
              disabled={switching && !isActive}
            >
              <span className="model-card-name">
                {character.hasArtwork ? <UserRound size={14} /> : <Ghost size={14} />}
                {character.name}
              </span>
              <span className="model-card-id">{character.nameEn}</span>
              {character.tagline && <span className="character-tagline">{character.tagline}</span>}
              {character.id === defaultCharacterId && <span className="character-badge">服务端默认</span>}
            </button>
          )
        })}
      </div>

      <div className="settings-note">
        <p>切换只影响这台浏览器，不用重启服务端。</p>
        <p>
          还没配立绘的角色在舞台上是名字首字占位，不是模型坏了。
        </p>
      </div>
    </section>
  )
}

import { useState } from 'react'

import { useHealthStore } from '../store/useHealthStore'
import { useSettingsStore } from '../store/useSettingsStore'

/**
 * First-run wizard: model, character, voice, timezone and a first message.
 * Shown once; finishing or skipping marks it done in settings.
 */
export function Onboarding({ onOpenSettings }: { onOpenSettings: (tab: string) => void }) {
  const done = useSettingsStore(state => state.onboardingDone)
  const setDone = useSettingsStore(state => state.setOnboardingDone)
  const userName = useSettingsStore(state => state.userName)
  const setUserName = useSettingsStore(state => state.setUserName)
  const userTimezone = useSettingsStore(state => state.userTimezone)
  const setUserTimezone = useSettingsStore(state => state.setUserTimezone)
  const characters = useHealthStore(state => state.characters)
  const configured = useHealthStore(state => state.health?.capabilities.chat === true)
  const [step, setStep] = useState(0)

  if (done)
    return null

  const steps = [
    {
      title: '先连上模型',
      body: configured
        ? '模型已经连通，可以直接聊天。'
        : '桌面端在 .env 填 OPENAI_API_KEY；手机版在设置 → 模型填写接口。也可以用本地 Ollama。',
      action: configured ? undefined : { label: '去填模型', tab: 'model' },
    },
    {
      title: '选一个角色',
      body: characters.length > 1
        ? `现在有 ${characters.length} 个角色，也可以自己创建或导入角色卡。`
        : '可以在设置 → 角色里新建自己的角色，或导入 SillyTavern 角色卡。',
      action: { label: '看角色', tab: 'character' },
    },
    {
      title: '声音和时区',
      body: '语音输入点麦克风；主动消息默认每天最多 2 条、深夜不打扰。时区会自动识别，也可以改。',
      action: { label: '语音设置', tab: 'voice' },
    },
    {
      title: '她怎么称呼你',
      body: '填个名字，她会用这个称呼你。记忆保存在本机，你随时可以查看、纠正和彻底删除。',
      action: undefined,
    },
  ]
  const current = steps[step]!

  return (
    <div className="onboarding-overlay" role="dialog" aria-label="首次使用向导">
      <div className="onboarding-card">
        <p className="onboarding-step">{step + 1} / {steps.length}</p>
        <h2>{current.title}</h2>
        <p>{current.body}</p>
        {step === 2 && (
          <label className="field">
            <span>你的时区</span>
            <input value={userTimezone} onChange={event => setUserTimezone(event.target.value)} />
          </label>
        )}
        {step === 3 && (
          <label className="field">
            <span>称呼</span>
            <input
              value={userName}
              placeholder="你"
              onChange={event => setUserName(event.target.value)}
            />
          </label>
        )}
        <div className="settings-actions">
          {current.action && (
            <button
              type="button"
              className="outline-button"
              onClick={() => {
                setDone(true)
                onOpenSettings(current.action!.tab)
              }}
            >
              {current.action.label}
            </button>
          )}
          {step < steps.length - 1
            ? (
                <button type="button" className="primary-button" onClick={() => setStep(step + 1)}>
                  下一步
                </button>
              )
            : (
                <button type="button" className="primary-button" onClick={() => setDone(true)}>
                  开始聊天
                </button>
              )}
          <button type="button" className="outline-button" onClick={() => setDone(true)}>
            跳过
          </button>
        </div>
      </div>
    </div>
  )
}

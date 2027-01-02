import { useEffect, useId, useState } from 'react'
import { useTranslation } from '@shared/i18n/react'
import './setup-prompt-cards.css'

const setupPrompts = [
  {
    id: 'workspace',
    skillId: 'radius-workspace-setup',
    labelKey: 'chat.starterPrompts.workspaceLabel',
    descriptionKey: 'chat.starterPrompts.workspaceDescription',
    promptKey: 'chat.starterPrompts.workspacePrompt',
  },
  {
    id: 'brief',
    skillId: 'radius-tabs-brief',
    labelKey: 'chat.starterPrompts.briefLabel',
    descriptionKey: 'chat.starterPrompts.briefDescription',
    promptKey: 'chat.starterPrompts.briefPrompt',
  },
  {
    id: 'website',
    skillId: 'radius-personal-website',
    labelKey: 'chat.starterPrompts.websiteLabel',
    descriptionKey: 'chat.starterPrompts.websiteDescription',
    promptKey: 'chat.starterPrompts.websitePrompt',
  },
] as const

const dismissedKey = 'radius:chat:setup-prompts-dismissed'

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(dismissedKey) === '1'
  } catch {
    return false
  }
}

export function SetupPromptCards({ skills, onChoose, onDismiss }: {
  onDismiss: () => void
  skills: ReadonlyArray<{ id: string; enabled: boolean }>
  onChoose: (prompt: string, skillId: string) => void
}) {
  const { t } = useTranslation()
  const descriptionPrefix = useId()
  const [dismissed, setDismissed] = useState(readDismissed)
  useEffect(() => {
    const syncDismissal = () => {
      if (readDismissed()) setDismissed(true)
    }
    window.addEventListener('storage', syncDismissal)
    syncDismissal()
    return () => window.removeEventListener('storage', syncDismissal)
  }, [])

  function dismiss() {
    setDismissed(true)
    try {
      window.localStorage.setItem(dismissedKey, '1')
    } catch {
      // Keep the current chat dismissed when storage is unavailable.
    }
    onDismiss()
  }

  const cards = setupPrompts.filter(({ skillId }) => skills.some(skill => skill.id === skillId && skill.enabled))
  if (dismissed || !cards.length) return null

  return (
    <div className="setup-prompt-group" role="group" aria-label={t('chat.starterPrompts.groupLabel')}>
      <button type="button" className="setup-prompt-dismiss" onClick={dismiss}>{t('chat.starterPrompts.hide')}</button>
      <div className="setup-prompt-cards">
        {cards.map(({ id, skillId, labelKey, descriptionKey, promptKey }) => {
          const label = t(labelKey)
          const description = t(descriptionKey)
          const prompt = t(promptKey)
          const descriptionId = `${descriptionPrefix}-${id}`
          return (
            <button
              key={id}
              className="setup-prompt-card"
              type="button"
              aria-label={label}
              aria-describedby={descriptionId}
              onClick={() => onChoose(prompt, skillId)}
            >
              <span className={`setup-prompt-card-icon setup-prompt-card-icon--${id}`} aria-hidden="true" />
              <span className="setup-prompt-card-copy">
                <strong>{label}</strong>
                <span id={descriptionId}>{description}</span>
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

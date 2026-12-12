import { useId } from 'react'
import './setup-prompt-cards.css'

const setupPrompts = [
  {
    id: 'workspace',
    skillId: 'radius-workspace-setup',
    label: 'Set up my workspace',
    description: 'Bring your editor and browser into Radius and organize your projects into Spaces.',
    prompt: 'Help me set up my Radius workspace. Start by asking which editor or agent development environment and browser I use. Help me bring over what I choose and organize my projects and repositories into Spaces.',
  },
  {
    id: 'brief',
    skillId: 'radius-tabs-brief',
    label: 'Turn my tabs into a brief',
    description: 'Pull the findings from your tabs into a polished, sourced brief.',
    prompt: 'Turn my tabs into a beautiful Radius-branded brief. Ask what I’m trying to figure out and which tabs to use. Cite the sources, call out what’s still unanswered, and open the brief beside our chat.',
  },
  {
    id: 'website',
    skillId: 'radius-personal-website',
    label: 'Build my personal website',
    description: 'Find photos, artwork, and project images that can shape your site.',
    prompt: 'Build me a personal website that feels like me. Ask who it’s for and what I want to show. Look through likely folders on my computer for photos, artwork, and project screenshots I’d be comfortable sharing on a public site. Use what you find to guide the design, then build a first version and open it beside this chat.',
  },
] as const

export function SetupPromptCards({ skills, onChoose }: {
  skills: ReadonlyArray<{ id: string; enabled: boolean }>
  onChoose: (prompt: string, skillId: string) => void
}) {
  const descriptionPrefix = useId()
  const cards = setupPrompts.filter(({ skillId }) => skills.some(skill => skill.id === skillId && skill.enabled))
  if (!cards.length) return null

  return (
    <div className="setup-prompt-cards" role="group" aria-label="Setup prompts">
      {cards.map(({ id, skillId, label, description, prompt }) => {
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
  )
}

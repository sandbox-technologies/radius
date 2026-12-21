import * as React from 'react'
import { Check, Copy } from 'lucide-react'

import { copyTextToClipboard } from '../helpers/copyTextToClipboard'

interface CopyAgentResponseButtonProps {
  /** Already-filtered response parts can stay separate until a click. */
  text: string | readonly string[]
}

export const CopyAgentResponseButton: React.FC<CopyAgentResponseButtonProps> = ({ text }) => {
  const [copied, setCopied] = React.useState(false)
  const resetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const handleCopy = React.useCallback(async () => {
    try {
      const content = typeof text === 'string' ? text : text.join('\n\n')
      if (!content || !await copyTextToClipboard(content)) return
      setCopied(true)

      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current)
      }

      resetTimerRef.current = setTimeout(() => {
        setCopied(false)
        resetTimerRef.current = null
      }, 2000)
    } catch (error) {
      console.error('[chat] Failed to copy agent response to clipboard', error)
    }
  }, [text])

  React.useEffect(() => {
    return () => {
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current)
        resetTimerRef.current = null
      }
    }
  }, [])

  if (!text.length) return null

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="p-1.5 text-neutral-500 hover:text-neutral-300 transition-colors duration-150"
      aria-label={copied ? 'Copied agent response' : 'Copy agent response'}
      title={copied ? 'Copied' : 'Copy agent response'}
    >
      {copied ? (
        <Check className="w-4 h-4" />
      ) : (
        <Copy className="w-4 h-4" />
      )}
    </button>
  )
}

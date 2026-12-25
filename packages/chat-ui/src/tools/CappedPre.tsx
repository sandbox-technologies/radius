import * as React from 'react'

import { capOutputForDisplay, type ToolOutputDisplayCapOptions } from './output-cap'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  // Round before choosing the unit, so 1,048,575 bytes reads 1.0 MB, not 1024 KB.
  if (Math.round(bytes / 1024) < 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export interface CappedPreProps {
  /** Full text to display. Large inputs are capped to a head + tail window. */
  text: string
  /** className applied to the rendered <pre>. */
  className?: string
  /** Override the default cap thresholds. */
  capOptions?: ToolOutputDisplayCapOptions
}

/**
 * Renders large tool/terminal output inside a <pre>, but mounts only a capped
 * head + tail window by default so multi-MB payloads (browser_run dumps,
 * serialized tool results containing base64 screenshots, long stdout) do not
 * inflate the renderer's DOM/V8 footprint. A "Show full output" control reveals
 * the complete text on demand; the full string is never sent to the model and
 * is held only while expanded.
 */
export const CappedPre: React.FC<CappedPreProps> = ({ text, className, capOptions }) => {
  const [expanded, setExpanded] = React.useState(false)

  const capped = React.useMemo(() => capOutputForDisplay(text ?? '', capOptions), [text, capOptions])

  const displayText = expanded ? text : capped.text

  return (
    <div>
      <pre className={className}>{displayText}</pre>
      {capped.truncated ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="mt-1 cursor-pointer text-[0.7rem] text-(--browser-chrome-icon) hover:text-(--chat-message-text)"
        >
          {expanded
            ? 'Show less'
            : `Show full output (${formatBytes(capped.originalLength)})`}
        </button>
      ) : null}
    </div>
  )
}

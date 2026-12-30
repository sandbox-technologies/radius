import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'

export interface ClaudeCodeNotice {
  message: string
  level: 'info' | 'warning'
  display?: 'notice' | 'status'
}

// Notices are English, so the reset time is too. It uses the Mac's time zone
// rather than a raw UTC ISO timestamp.
const limitResetFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' })

/** User-facing runtime notices. Lifecycle and transcript mutations stay with their owners. */
export function claudeCodeNotices(message: SDKMessage): ClaudeCodeNotice[] {
  if (message.type === 'auth_status') {
    return message.error?.trim() ? [{ message: message.error.trim(), level: 'warning' }] : []
  }
  if (message.type === 'rate_limit_event') {
    const info = message.rate_limit_info
    const usingOverage = info.isUsingOverage === true || info.overageInUse === true
    // Extra usage may be disabled while included usage is still available.
    if (info.status === 'allowed') return []
    const scope = info.limitScope === 'group_pool' ? 'team pool'
      : info.limitScope === 'service' ? 'service'
        : info.limitScope === 'channel' ? 'channel' : 'usage'
    const extraAllowed = usingOverage && info.overageStatus !== 'rejected'
    const extraRejected = info.status === 'rejected' && info.overageStatus === 'rejected'
    const text = extraAllowed ? 'Claude is using extra usage after reaching its included limit.'
      : extraRejected ? 'Claude extra usage limit reached.'
        : info.status === 'rejected' ? `Claude ${scope} limit reached.`
          : `Approaching the Claude ${scope} limit.`
    const resetsAt = extraRejected ? info.overageResetsAt : info.resetsAt
    const reset = typeof resetsAt === 'number' && Number.isFinite(resetsAt)
      ? new Date(resetsAt * 1000) : undefined
    return [{
      message: reset && Number.isFinite(reset.getTime()) && !extraAllowed
        ? `${text} Resets ${limitResetFormat.format(reset)}.` : text,
      level: extraAllowed ? 'info' : 'warning',
    }]
  }
  if (message.type !== 'system') return []
  switch (message.subtype) {
    case 'api_retry':
    case 'control_request_progress': {
      if (message.subtype === 'control_request_progress' && message.status !== 'api_retry') return []
      const attempt = typeof message.attempt === 'number' && typeof message.max_retries === 'number'
        ? ` (${message.attempt}/${message.max_retries})` : ''
      const delay = typeof message.retry_delay_ms === 'number'
        ? ` in ${Math.max(0, Math.ceil(message.retry_delay_ms / 1000))}s` : ''
      const status = message.error_status ? ` after HTTP ${message.error_status}` : ''
      return [{ message: `Claude is retrying${attempt}${delay}${status}.`, level: 'warning', display: 'status' }]
    }
    case 'model_refusal_fallback':
    case 'model_refusal_no_fallback':
      // The runtime owns fallback selection. Preserve its scope/direction in
      // raw metadata; a local subagent fallback must not change the selector.
      return message.content.trim() ? [{ message: message.content.trim(), level: 'warning' }] : []
    case 'local_command_output':
      return message.content.trim() ? [{ message: message.content.trim(), level: 'info' }] : []
    case 'init':
      return (message.plugin_errors ?? []).map((error) => ({
        message: `Claude plugin ${error.plugin}: ${error.message}`,
        level: 'warning',
      }))
    default:
      return []
  }
}

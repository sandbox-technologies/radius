import { randomUUID } from 'node:crypto'
import { RequestError, type CreateElicitationRequest, type CreateElicitationResponse, type ToolCallUpdate } from '@agentclientprotocol/sdk'
import type { AgentQuestion } from '@inspector/chat-core'
import type { RuntimeAgentTurnStartInput } from '@main/lib/agent-runtime/extensions/types.ts'
import { buildQuestionPermissionRequest, mapQuestionReply } from '@main/lib/agent-runtime/user-questions.ts'
import type { PermissionReply } from './permissions.ts'
import type { AcpTranscript } from './transcript.ts'

interface FormChoice { const: string; title?: string; description?: string | null }

interface FormField {
  type?: unknown
  items?: { anyOf?: FormChoice[]; enum?: string[] } | null
  title?: string | null
  description?: string | null
  oneOf?: FormChoice[] | null
  enum?: string[] | null
  _meta?: { codex?: { questionId?: string; role?: string; isSecret?: boolean } } | null
}

interface FormQuestion {
  field: string
  question: AgentQuestion
  /** The value behind each option label. */
  values: Map<string, string>
  /** Where the agent takes an answer that is not one of the options. */
  noteField?: string
}

/** codex-acp adds this option to mean "see the note". The card has its own text box. */
const NOTE_OPTION = 'None of the above'

/** Takes apart what the card joined with commas: the options picked, then any typed answer. */
function splitAnswer(answer: string, values: Map<string, string>): { picks: string[]; rest: string } {
  const labels = [...values.keys()].sort((a, b) => b.length - a.length)
  const picks: string[] = []
  let rest = answer
  for (;;) {
    const label = labels.find(candidate => rest === candidate || rest.startsWith(`${candidate}, `))
    const value = label === undefined ? undefined : values.get(label)
    if (label === undefined || value === undefined) return { picks, rest }
    picks.push(value)
    rest = rest.slice(label.length + 2)
  }
}

/** The questions a form asks, or undefined when it has a field the question card cannot show. */
function formQuestions(request: CreateElicitationRequest): FormQuestion[] | undefined {
  if (request.mode !== 'form') return undefined
  const { properties = {} } = (request as { requestedSchema?: { properties?: Record<string, FormField> } }).requestedSchema ?? {}
  const fields = Object.entries(properties)
  // claude-agent-acp calls the text box of question_0 question_0_custom; codex-acp marks it.
  const notes = new Map(fields.flatMap(([id, { _meta }]) =>
    _meta?.codex?.role === 'user_note' && _meta.codex.questionId ? [[_meta.codex.questionId, id] as const]
      : `${id}_custom` in properties ? [[id, `${id}_custom`] as const] : []))
  const noteFields = new Set(notes.values())
  const questions: FormQuestion[] = []
  for (const [field, schema] of fields) {
    if (noteFields.has(field)) continue
    const multiSelect = schema.type === 'array'
    if (schema.type !== 'string' && !(multiSelect && schema.items)) return undefined
    const noteField = notes.get(field)
    // Claude puts the header in the title, and the question in the description or, when it asks only one, the message.
    const isClaude = noteField === `${field}_custom`
    const text = isClaude ? schema.description : schema.title
    const header = isClaude ? schema.title : schema.description
    const listed: FormChoice[] | undefined = (multiSelect ? schema.items?.anyOf : schema.oneOf)
      ?? (multiSelect ? schema.items?.enum : schema.enum)?.map(value => ({ const: value }))
    const choices = (listed ?? [])
      .filter(choice => !noteField || choice.const !== NOTE_OPTION)
      .map(choice => ({ value: choice.const, label: choice.title?.trim() || choice.const, description: choice.description ?? undefined }))
    questions.push({
      field,
      noteField,
      values: new Map(choices.map(({ label, value }) => [label, value])),
      question: {
        answerKey: field,
        question: text?.trim() || request.message,
        header: header?.trim() || 'Question',
        options: choices.map(({ label, description }) => ({ label, description })),
        ...(multiSelect ? { multiSelect } : {}),
        ...(schema._meta?.codex?.isSecret === true ? { isSecret: true } : {}),
      },
    })
  }
  return questions.length ? questions : undefined
}

/** Shows an agent's form as Radius's question card and waits for the answers. */
export async function requestAcpAnswers(
  request: CreateElicitationRequest,
  signal: AbortSignal,
  input: RuntimeAgentTurnStartInput,
  transcript: AcpTranscript,
  permissions: Map<string, PermissionReply>,
  options: { provider: string },
): Promise<CreateElicitationResponse> {
  // Codex goes on working while such a question is open, and the card would
  // close with the turn. An error leaves it unanswered; `cancel` would tell
  // Codex that the user dismissed it.
  if ((request._meta as FormField['_meta'] & { codex?: { delivery?: string } } | undefined)?.codex?.delivery === 'async') {
    throw RequestError.invalidRequest(undefined, 'Radius cannot show questions that outlive the turn.')
  }
  const questions = formQuestions(request)
  if (!questions) return { action: 'decline' }
  if (signal.aborted) return { action: 'cancel' }
  const permissionId = randomUUID()
  const toolCallId = (request as { toolCallId?: string | null }).toolCallId ?? permissionId
  const tool: ToolCallUpdate = { toolCallId, title: questions[0].question.question }
  const cards = questions.map(({ question }) => question)
  return new Promise(resolve => {
    const close = () => permissions.get(permissionId)?.()
    permissions.set(permissionId, reply => {
      permissions.delete(permissionId)
      signal.removeEventListener('abort', close)
      const outcome = reply && mapQuestionReply({ decision: reply.decision, guidance: reply.guidance, answers: reply.answers }, cards)
      const answers = outcome?.type === 'answered' ? outcome.answers : undefined
      transcript.resolvePermission(tool, permissionId, answers ? 'allow_once' : undefined)
      transcript.update({ ...tool, sessionUpdate: 'tool_call_update', status: 'completed' })
      if (!answers) return resolve({ action: 'cancel' })
      resolve({
        action: 'accept',
        content: Object.fromEntries(questions.flatMap(({ field, values, noteField, question }) => {
          const answer = answers[field].trim()
          if (question.multiSelect) {
            const { picks, rest } = splitAnswer(answer, values)
            return [[field, picks], ...(rest && noteField ? [[noteField, rest]] : [])]
          }
          const value = values.get(answer)
          return [value === undefined && noteField ? [noteField, answer] : [field, value ?? answer]]
        })),
      })
    })
    signal.addEventListener('abort', close, { once: true })
    transcript.requestPermission(tool, permissionId, [], buildQuestionPermissionRequest({
      provider: options.provider, requestId: input.requestId, permissionId, questions: cards,
    }))
  })
}

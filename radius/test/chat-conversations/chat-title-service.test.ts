import assert from 'node:assert/strict'
import test from 'node:test'

import { generatePromptApiTitle } from '../../src/renderer/features/chat/services/chat-title-service'

test('chat title generation prefers Prompt API when LanguageModel is available', async () => {
  const globalWithWindow = globalThis as { LanguageModel?: unknown; window?: unknown }
  const previousWindow = globalWithWindow.window
  const previousLanguageModel = globalWithWindow.LanguageModel
  const fallbackRequests: unknown[] = []
  const createOptions: unknown[] = []
  const promptInputs: unknown[] = []
  let destroyed = false

  globalWithWindow.window = {
    browserShell: {
      generateChatTitle: async (request: unknown) => {
        fallbackRequests.push(request)
        return { title: 'Fallback Title' }
      },
    },
  }
  globalWithWindow.LanguageModel = {
    availability: async () => 'available',
    create: async (options: unknown) => {
      createOptions.push(options)
      return {
        prompt: async (input: unknown) => {
          promptInputs.push(input)
          return '"Prompt API Title"'
        },
        destroy: () => {
          destroyed = true
        },
      }
    },
  }

  const titles: string[] = []
  try {
    const { title } = await generatePromptApiTitle({ userMessage: 'Please help me debug why my OAuth callback opens the wrong profile.' })
    if (title) titles.push(title)
  } finally {
    globalWithWindow.window = previousWindow
    if (previousLanguageModel === undefined) {
      delete globalWithWindow.LanguageModel
    } else {
      globalWithWindow.LanguageModel = previousLanguageModel
    }
  }

  assert.deepEqual(titles, ['Prompt API Title'])
  assert.equal(fallbackRequests.length, 0)
  assert.equal(destroyed, true)
  assert.equal(createOptions.length, 1)
  assert.equal(promptInputs.length, 1)
  const createConfig = createOptions[0] as { initialPrompts?: Array<{ role?: string; content?: string }> }
  assert.equal(createConfig.initialPrompts?.[0]?.role, 'system')
  assert.match(createConfig.initialPrompts?.[0]?.content ?? '', /concise chat title/)
  assert.match(JSON.stringify(promptInputs[0]), /OAuth callback/)
})

test('chat title generation uses Prompt API exposed on the renderer window', async () => {
  const globalWithWindow = globalThis as { LanguageModel?: unknown; window?: unknown }
  const previousWindow = globalWithWindow.window
  const previousLanguageModel = globalWithWindow.LanguageModel
  const fallbackRequests: unknown[] = []
  const promptInputs: unknown[] = []

  if (previousLanguageModel === undefined) {
    delete globalWithWindow.LanguageModel
  } else {
    globalWithWindow.LanguageModel = undefined
  }

  globalWithWindow.window = {
    LanguageModel: {
      availability: async () => 'available',
      create: async () => ({
        prompt: async (input: unknown) => {
          promptInputs.push(input)
          return [{ type: 'text', value: 'Title: Window Prompt API Rename' }]
        },
        destroy: () => {},
      }),
    },
    browserShell: {
      generateChatTitle: async (request: unknown) => {
        fallbackRequests.push(request)
        return { title: 'Fallback Title' }
      },
    },
  }

  const titles: string[] = []
  try {
    const { title } = await generatePromptApiTitle({ userMessage: 'Rename this Radius chat from the renderer Prompt API.' })
    if (title) titles.push(title)
  } finally {
    globalWithWindow.window = previousWindow
    if (previousLanguageModel === undefined) {
      delete globalWithWindow.LanguageModel
    } else {
      globalWithWindow.LanguageModel = previousLanguageModel
    }
  }

  assert.deepEqual(titles, ['Window Prompt API Rename'])
  assert.equal(fallbackRequests.length, 0)
  assert.equal(promptInputs.length, 1)
})

test('chat title generation returns no local title when Prompt API is unavailable', async () => {
  const globalWithWindow = globalThis as { LanguageModel?: unknown; window?: unknown }
  const previousWindow = globalWithWindow.window
  const previousLanguageModel = globalWithWindow.LanguageModel
  const generatedRequests: unknown[] = []
  let createCalled = false

  globalWithWindow.window = {
    browserShell: {
      generateChatTitle: async (request: unknown) => {
        generatedRequests.push(request)
        return { title: 'Pi Fallback Title' }
      },
    },
  }
  globalWithWindow.LanguageModel = {
    availability: async () => 'unavailable',
    create: async () => {
      createCalled = true
      return {
        prompt: async () => 'Should Not Run',
      }
    },
  }

  const titles: string[] = []
  try {
    const { title } = await generatePromptApiTitle({ userMessage: 'Why did the local model fail to load?' })
    if (title) titles.push(title)
  } finally {
    globalWithWindow.window = previousWindow
    if (previousLanguageModel === undefined) {
      delete globalWithWindow.LanguageModel
    } else {
      globalWithWindow.LanguageModel = previousLanguageModel
    }
  }

  assert.equal(createCalled, false)
  assert.equal(generatedRequests.length, 0)
  assert.deepEqual(titles, [])
})

test('chat title generation returns no local title when Prompt API availability throws', async () => {
  const globalWithWindow = globalThis as { LanguageModel?: unknown; window?: unknown }
  const previousWindow = globalWithWindow.window
  const previousLanguageModel = globalWithWindow.LanguageModel
  const generatedRequests: unknown[] = []

  globalWithWindow.window = {
    browserShell: {
      generateChatTitle: async (request: unknown) => {
        generatedRequests.push(request)
        return { title: 'Recovered Fallback Title' }
      },
    },
  }
  globalWithWindow.LanguageModel = {
    availability: async () => {
      throw new Error('availability failed')
    },
    create: async () => ({
      prompt: async () => 'Should Not Run',
    }),
  }

  const titles: string[] = []
  try {
    const { title } = await generatePromptApiTitle({ userMessage: 'Can this recover from an API probe failure?' })
    if (title) titles.push(title)
  } finally {
    globalWithWindow.window = previousWindow
    if (previousLanguageModel === undefined) {
      delete globalWithWindow.LanguageModel
    } else {
      globalWithWindow.LanguageModel = previousLanguageModel
    }
  }

  assert.equal(generatedRequests.length, 0)
  assert.deepEqual(titles, [])
})

test('chat title generation rejects Chromium echo Prompt API responses', async () => {
  const globalWithWindow = globalThis as { LanguageModel?: unknown; window?: unknown }
  const previousWindow = globalWithWindow.window
  const previousLanguageModel = globalWithWindow.LanguageModel
  const generatedRequests: unknown[] = []

  globalWithWindow.window = {
    browserShell: {
      generateChatTitle: async (request: unknown) => {
        generatedRequests.push(request)
        return { title: 'Clean Fallback Title' }
      },
    },
  }
  globalWithWindow.LanguageModel = {
    availability: async () => 'available',
    create: async () => ({
      prompt: async () =>
        'On-device model is not available in Chromium, this API is just echoing back the input:\nUser message:\nRename this chat.',
      destroy: () => {},
    }),
  }

  const titles: string[] = []
  try {
    const { title } = await generatePromptApiTitle({ userMessage: 'Rename this chat.' })
    if (title) titles.push(title)
  } finally {
    globalWithWindow.window = previousWindow
    if (previousLanguageModel === undefined) {
      delete globalWithWindow.LanguageModel
    } else {
      globalWithWindow.LanguageModel = previousLanguageModel
    }
  }

  assert.equal(generatedRequests.length, 0)
  assert.deepEqual(titles, [])
})

test('chat title generation rejects local on-device debug Prompt API echoes', async () => {
  const globalWithWindow = globalThis as { LanguageModel?: unknown; window?: unknown }
  const previousWindow = globalWithWindow.window
  const previousLanguageModel = globalWithWindow.LanguageModel
  const generatedRequests: unknown[] = []

  globalWithWindow.window = {
    browserShell: {
      generateChatTitle: async (request: unknown) => {
        generatedRequests.push(request)
        return { title: 'Debug Echo Fallback Title' }
      },
    },
  }
  globalWithWindow.LanguageModel = {
    availability: async () => 'available',
    create: async () => ({
      prompt: async () =>
        'CPU backendFastest inferenceTopK: 3, Temp: 0.800000011920929System: Generate a concise chat title from the user message. Return only the title, no quotes, no markdown, no explanation. End.User: User message:\\nRename this chat.\\n\\nTitle: End.Model:',
      destroy: () => {},
    }),
  }

  const titles: string[] = []
  try {
    const { title } = await generatePromptApiTitle({ userMessage: 'Rename this chat.' })
    if (title) titles.push(title)
  } finally {
    globalWithWindow.window = previousWindow
    if (previousLanguageModel === undefined) {
      delete globalWithWindow.LanguageModel
    } else {
      globalWithWindow.LanguageModel = previousLanguageModel
    }
  }

  assert.equal(generatedRequests.length, 0)
  assert.deepEqual(titles, [])
})

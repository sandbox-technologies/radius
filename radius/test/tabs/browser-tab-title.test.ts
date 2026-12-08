import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createRadiusCoreSurfaceManifest } from '../../src/shared/radius-core-surfaces/manifest.ts'

import {
  getBrowserShellWindowTitle,
  getBrowserTabChromeTitle,
  DEFAULT_CHAT_CHROME_TITLE,
} from '../../src/renderer/features/tabs/lib/browser-tab-title.ts'

test('fresh chat document and surface declaration agree with the native creation title', () => {
  const html = readFileSync(new URL('../../src/renderer/internal-pages/chat/index.html', import.meta.url), 'utf8')
  assert.equal(html.match(/<title>([^<]*)<\/title>/u)?.[1], DEFAULT_CHAT_CHROME_TITLE)
  assert.equal(createRadiusCoreSurfaceManifest().surfaces.chat.title, DEFAULT_CHAT_CHROME_TITLE)
})

test('chat conversation and user titles are not replaced with the fresh chat label', () => {
  const tab = { url: 'radius://chat/?id=saved-chat', title: DEFAULT_CHAT_CHROME_TITLE }
  for (const title of ['Chat', 'Deployment plan']) {
    assert.equal(getBrowserTabChromeTitle({ ...tab, displayTitle: title, displayTitleSource: 'chat' }), title)
    assert.equal(getBrowserTabChromeTitle({ ...tab, displayTitle: title, displayTitleSource: 'user' }), title)
  }
})

test('untitled link tabs show the destination until a page title arrives', () => {
  const tab = { url: 'https://www.example.com/article?q=radius#details', title: '' }
  assert.equal(getBrowserTabChromeTitle(tab), 'example.com/article?q=radius#details')
  assert.equal(getBrowserShellWindowTitle(tab), 'example.com/article?q=radius#details')
  assert.equal(getBrowserTabChromeTitle({ ...tab, title: '  Article title  ' }), 'Article title')
  assert.equal(getBrowserTabChromeTitle({ ...tab, title: '   ' }), 'example.com/article?q=radius#details')
})

test('URL fallback preserves destination details without exposing credentials', () => {
  for (const [url, expected] of [
    ['https://example.com/', 'example.com'],
    ['http://localhost:5180/path', 'localhost:5180/path'],
    ['https://user:secret@www.example.com:8443/path%20name', 'example.com:8443/path%20name'],
    ['http://[::1]:5180/', '[::1]:5180'],
    ['  https://example.com/?q=test#top  ', 'example.com/?q=test#top'],
  ]) {
    assert.equal(getBrowserTabChromeTitle({ url }), expected)
  }
})

test('page and custom titles take precedence over the destination', () => {
  const tab = { url: 'https://example.com/', title: 'New Tab' }
  assert.equal(getBrowserTabChromeTitle(tab), 'New Tab', 'a real page title must not be treated as a placeholder')
  assert.equal(getBrowserTabChromeTitle({ ...tab, displayTitle: '  My link  ', displayTitleSource: 'user' }), 'My link')
  assert.equal(getBrowserTabChromeTitle({ ...tab, title: '', displayTitle: 'New Chat', displayTitleSource: 'chat' }), 'New Chat')
})

test('blank and internal tabs retain their existing fallback labels', () => {
  for (const url of [undefined, '', '  ', 'about:blank', 'radius://newtab/', 'radius://chat/?id=chat-1', 'chrome://newtab/', 'chrome-extension://core/newtab.html', 'not a URL']) {
    assert.equal(getBrowserTabChromeTitle({ url }), 'New Tab')
    assert.equal(getBrowserTabChromeTitle({ url }, 'New Chat'), 'New Chat')
  }
  assert.equal(getBrowserTabChromeTitle(null), 'New Tab')
  assert.equal(getBrowserShellWindowTitle(null), 'Radius')
})

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  formatAddressBarFriendlyPathTail,
  formatAddressBarHost,
  formatStandardUrlTailForDisplay,
  formatUrlPathForDisplay,
  getAddressBarUrlDisplayParts,
  isLocalAddressBarHost,
  parseGoogleSearchUrl,
  parseUrlSegments,
} from '../../src/renderer/features/navigation/lib/url.ts'
import {
  derivePageAddressBarDisplayMetadata,
} from '../../src/renderer/features/tabs/lib/page-address-bar-display-title.ts'

function getUnhoveredAddressText(url: string): string {
  const parts = getAddressBarUrlDisplayParts(parseUrlSegments(url), { isHovered: false })
  return `${parts.showScheme ? parts.scheme ?? '' : ''}${parts.host}${parts.port}${parts.tail}`
}

function getHoveredAddressText(url: string): string {
  const parts = getAddressBarUrlDisplayParts(parseUrlSegments(url), { isHovered: true })
  return `${parts.showScheme ? parts.scheme ?? '' : ''}${parts.host}${parts.port}${parts.tail}`
}

test('address bar URL display decodes readable path text', () => {
  const segments = parseUrlSegments('http://localhost/Sandbox%20OS%20sol/')

  assert.equal(segments.scheme, 'http://')
  assert.equal(segments.host, 'localhost')
  assert.equal(segments.path, '/Sandbox%20OS%20sol/')
  assert.equal(formatUrlPathForDisplay(segments.path), ' / Sandbox OS sol/')
})

test('address bar URL display formats nested paths as compact breadcrumbs', () => {
  assert.equal(
    formatUrlPathForDisplay('/docs/API%20Reference/get-started'),
    ' / docs / API Reference / get-started',
  )
})

test('address bar hover display preserves path trailing slashes', () => {
  assert.equal(
    getHoveredAddressText('https://workspace.google.com/intl/en-US/gmail/'),
    'workspace.google.com/intl/en-US/gmail/',
  )
})

test('address bar hover display uses URL slashes instead of breadcrumbs', () => {
  assert.equal(
    getHoveredAddressText(
      'https://resources.arc.net/hc/en-us/articles/19335089616791-Import-Bookmarks-Logins-History-Extensions',
    ),
    'resources.arc.net/hc/en-us/articles/19335089616791-Import-Bookmarks-Logins-History-Extensions',
  )
})

test('address bar hover display preserves root trailing slashes', () => {
  assert.equal(
    getHoveredAddressText('https://workspace.google.com/'),
    'workspace.google.com/',
  )
})

test('address bar URL display decodes path text once', () => {
  assert.equal(formatUrlPathForDisplay('/literal%2520space'), ' / literal%20space')
})

test('address bar URL display removes web-only www prefix', () => {
  assert.equal(formatAddressBarHost('www.google.com', 'https://'), 'google.com')
  assert.equal(formatAddressBarHost('www.google.com', 'ftp://'), 'www.google.com')
})

test('address bar URL display extracts Google search query labels', () => {
  assert.equal(
    parseGoogleSearchUrl('https://www.google.com/search?q=what+is+the+meaning+of+life&source=hp'),
    'what is the meaning of life',
  )
})

test('address bar URL display treats localhost as a local dev address', () => {
  const segments = parseUrlSegments('http://localhost:3000/admin')

  assert.equal(isLocalAddressBarHost(segments.host), true)
  assert.equal(formatStandardUrlTailForDisplay(segments), '/admin')
})

test('address bar URL display decodes local page URL breadcrumbs', () => {
  assert.equal(
    getUnhoveredAddressText('http://localhost/Release%20Manager%20sol/'),
    'http://localhost / Release Manager sol/',
  )
})

test('address bar formats friendly page path labels as URL tails', () => {
  assert.equal(
    formatAddressBarFriendlyPathTail('Release Manager radius/', { trailingSlash: true }),
    ' / Release Manager radius/',
  )
})

test('address bar composes Release Manager display with the localhost origin', () => {
  const parts = getAddressBarUrlDisplayParts(parseUrlSegments('http://localhost:3000/admin'), {
    isHovered: false,
  })
  const releaseManagerDisplayText = [
    parts.showScheme ? parts.scheme ?? '' : '',
    parts.host,
    formatAddressBarFriendlyPathTail('Release Manager radius', { trailingSlash: true }),
  ].join('')

  assert.equal(
    releaseManagerDisplayText,
    'http://localhost / Release Manager radius/',
  )
})

test('address bar derives Release Manager page path metadata', () => {
  assert.deepEqual(
    derivePageAddressBarDisplayMetadata('http://localhost:3000/admin'),
    {
      displayPathLabel: 'ReleaseKit',
      displayPathLabelTrailingSlash: true,
    },
  )
})

test('address bar derives readable page title labels for web pages', () => {
  assert.deepEqual(
    derivePageAddressBarDisplayMetadata(
      'https://workspace.google.com/intl/en-US/gmail/',
      'Gmail: Secure, AI-Powered Email for Everyone | Google Workspace',
    ),
    {
      displayPathLabel: 'Gmail: Secure, AI-Powered Email for Everyone Google Workspace',
    },
  )
})

test('address bar composes web page display with the host and title label', () => {
  const url = 'https://workspace.google.com/intl/en-US/gmail/'
  const metadata = derivePageAddressBarDisplayMetadata(
    url,
    'Gmail: Secure, AI-Powered Email for Everyone | Google Workspace',
  )
  const parts = getAddressBarUrlDisplayParts(parseUrlSegments(url), { isHovered: false })
  const gmailDisplayText = [
    parts.host,
    formatAddressBarFriendlyPathTail(metadata?.displayPathLabel, {
      trailingSlash: metadata?.displayPathLabelTrailingSlash,
    }),
  ].join('')

  assert.equal(
    gmailDisplayText,
    'workspace.google.com / Gmail: Secure, AI-Powered Email for Everyone Google Workspace',
  )
})

test('address bar does not derive Release Manager display metadata for unrelated pages', () => {
  assert.equal(
    derivePageAddressBarDisplayMetadata('http://localhost:3000/settings'),
    null,
  )
})

test('address bar URL display detects common loopback hosts', () => {
  assert.equal(isLocalAddressBarHost('127.0.0.1'), true)
  assert.equal(isLocalAddressBarHost('[::1]'), true)
  assert.equal(isLocalAddressBarHost('app.localhost'), true)
  assert.equal(isLocalAddressBarHost('google.com'), false)
})

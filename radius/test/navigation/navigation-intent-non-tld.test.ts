import test from 'node:test'
import assert from 'node:assert/strict'

import { classifyNavigationInput } from '../../src/shared/navigation/intent.ts'

function assertSearches(input: string): void {
  const intent = classifyNavigationInput(input)
  assert.equal(intent.reason, 'search', input)
  assert.equal(intent.direct, false, input)
  assert.equal(intent.url, `https://www.google.com/search?q=${encodeURIComponent(input)}`, input)
}

function assertOpens(input: string, url: string): void {
  const intent = classifyNavigationInput(input)
  assert.equal(intent.direct, true, input)
  assert.equal(intent.url, url, input)
}

test('a file name or library name ending in a non-TLD extension is searched', () => {
  for (const input of [
    'next.js',
    'node.js',
    'three.js',
    'Next.JS',
    'next.js/docs',
    'vite.config.ts',
    'package.json',
    'pnpm-lock.yaml',
    'docker-compose.yml',
    'Cargo.toml',
    'requirements.txt',
    'Cargo.lock',
    'index.html',
    'styles.css',
    'App.vue',
    'Main.kt',
    'ContentView.swift',
    'main.cpp',
    'setup.exe',
    'Installer.dmg',
  ]) assertSearches(input)
})

test('input with a username and no scheme is searched, like an email address', () => {
  for (const input of [
    'user@example.com',
    'first.last@mail.example.co.uk',
    'user@example.com/path',
    'user@example.com:8080',
  ]) assertSearches(input)
})

test('hosts whose last label is a real TLD still open, including file-like ones', () => {
  for (const [input, url] of [
    ['example.com', 'https://example.com'],
    ['docs.google.com', 'https://docs.google.com'],
    ['socket.io', 'https://socket.io'],
    ['readme.md', 'https://readme.md'],
    ['foo.py', 'https://foo.py'],
    ['crate.rs', 'https://crate.rs'],
    ['get.sh', 'https://get.sh'],
    ['nextjs.org', 'https://nextjs.org'],
    // `.java` and `.cc` are delegated TLDs, so they stay hosts.
    ['example.java', 'https://example.java'],
    ['example.cc', 'https://example.cc'],
    // `@` in the path, query or fragment is not a username.
    ['medium.com/@user', 'https://medium.com/@user'],
    ['example.com?to=a@b.com', 'https://example.com?to=a@b.com'],
    ['example.com:8080/js', 'https://example.com:8080/js'],
  ] as const) assertOpens(input, url)
})

test('explicit schemes keep a username and open as typed', () => {
  for (const input of [
    'https://user@example.com',
    'https://user:pass@example.com/path',
    'mailto:a@b.com',
    'https://next.js',
  ]) {
    const intent = classifyNavigationInput(input)
    assert.equal(intent.reason, 'explicit-scheme', input)
    assert.equal(intent.url, input, input)
  }
})

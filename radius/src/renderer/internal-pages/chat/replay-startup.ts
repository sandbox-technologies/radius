export function scheduleChatReplay(start: () => void): void {
  const idle = window.requestIdleCallback(() => {
    window.removeEventListener('pagehide', cancel)
    start()
  })
  function cancel() { window.cancelIdleCallback(idle) }
  window.addEventListener('pagehide', cancel, { once: true })
}

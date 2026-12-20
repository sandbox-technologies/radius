// The daemon-backed chat has no boot shell. Signal the original document
// generation only once its real composer has had a render opportunity. This
// is not a compositor acknowledgement: native still waits for presentation.
export function scheduleChatCreationReady(generation: string | undefined) {
  if (!generation || document.documentElement.dataset.radiusChatCreationReady === generation) return
  const root = document.documentElement
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      if (document.documentElement === root) root.dataset.radiusChatCreationReady = generation
    })
  })
  return () => cancelAnimationFrame(frame)
}

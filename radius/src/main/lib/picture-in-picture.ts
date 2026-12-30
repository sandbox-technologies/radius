import { app } from 'electron'

const DEFAULT_DOCUMENT_PIP = {
  headerHeight: 40,
  buttonPadding: 14,
  cornerRadius: 18,
  contentCornerRadius: 18,
  defaultWidth: 360,
  defaultHeight: 430,
}

export function configurePictureInPictureExperience(): void {
  const pictureInPictureApp: typeof app & {
    setPictureInPictureOptions?: (options: Record<string, unknown>) => void
  } = app
  pictureInPictureApp.setPictureInPictureOptions?.call(pictureInPictureApp, {
    showOnAllWorkspaces: true,
    document: {
      ...DEFAULT_DOCUMENT_PIP,
      draggable: true,
      buttons: [
        { id: 'back-to-tab', label: '↖', role: 'back-to-tab', position: 'left', tooltip: 'Back to tab' },
        { id: 'close', label: '×  Close', role: 'close', position: 'right', tooltip: 'Close' },
      ],
    },
    video: {
      enabled: true,
    },
  })
}

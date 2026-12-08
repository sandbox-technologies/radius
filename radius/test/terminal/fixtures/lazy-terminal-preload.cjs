const { contextBridge, ipcRenderer } = require('electron')
let output = ''
const commands = new Set(['start', 'write', 'stop', 'list'])
contextBridge.exposeInMainWorld('terminalProbe', {
  invoke(command, request) {
    if (!commands.has(command)) throw Error('Unsupported test command')
    return ipcRenderer.invoke(`browser-shell:terminal:${command}`, request)
  },
  subscribe(id) {
    const channel = `browser-shell:terminal:data:${id}`
    ipcRenderer.on(channel, (_event, data) => { output += data.data })
    ipcRenderer.send('browser-shell:terminal:event-subscribe', { channel, replayCursor: 0 })
  },
  output: () => output,
})

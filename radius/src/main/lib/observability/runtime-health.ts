import { app, powerMonitor } from 'electron'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import type { SentryMainSdk } from './sentry-runtime'
import { createMainBlockMonitor, MAIN_BLOCK_TICK_MS } from './main-block-monitor'
import { createMainBlockReporter } from './main-block-reporter'
import { onNativeModalInterval } from './native-modal-interval'
import { lastStartupPhase } from './startup-readiness'

export function startRuntimeHealth(Sentry: SentryMainSdk): () => void {
  const delay = monitorEventLoopDelay({ resolution: 100 })
  delay.enable()
  let cpu = process.cpuUsage()
  let previous = performance.now()
  let sampling = false
  // Sleep and marked native modals stall the loop without blocking it; the
  // monitor keeps them out of the block report. It measures gaps between its
  // own ticks, because the histogram cannot subtract a modal from one delay.
  const blocks = createMainBlockMonitor({ report: createMainBlockReporter(Sentry, Date.now, lastStartupPhase) })
  const ticker = setInterval(blocks.tick, MAIN_BLOCK_TICK_MS)
  ticker.unref()
  const onSuspend = () => blocks.powerEvent('suspend')
  const onResume = () => { blocks.powerEvent('resume'); delay.reset() }
  const onLock = () => blocks.powerEvent('lock-screen')
  const onUnlock = () => { blocks.powerEvent('unlock-screen'); delay.reset() }
  powerMonitor.on('suspend', onSuspend)
  powerMonitor.on('resume', onResume)
  powerMonitor.on('lock-screen', onLock)
  powerMonitor.on('unlock-screen', onUnlock)
  const stopModalIntervals = onNativeModalInterval({ entered: blocks.modalEntered, exited: blocks.modalExited })
  const timer = setInterval(async () => {
    if (sampling) return
    sampling = true
    try {
      const at = performance.now()
      const usage = process.cpuUsage(cpu)
      const memory = process.memoryUsage()
      const attributes = { process: 'main' }
      const cpuPercent = (usage.user + usage.system) / ((at - previous) * 10)
      const uptimeSeconds = process.uptime()
      for (const [name, value] of Object.entries(memory)) Sentry.metrics.gauge(`runtime.memory.${name}`, value, { unit: 'byte', attributes })
      Sentry.metrics.gauge('runtime.cpu.percent', cpuPercent, { attributes })
      Sentry.metrics.distribution('runtime.event_loop.p99_ms', delay.percentile(99) / 1e6, { unit: 'millisecond', attributes })
      blocks.sample({ cpuPercent, uptimeSeconds })
      Sentry.metrics.gauge('runtime.process.uptime', uptimeSeconds, { unit: 'second', attributes })
      const renderers = app.getAppMetrics().filter(metric => metric.type === 'Tab')
      Sentry.metrics.gauge('runtime.renderers', renderers.length)
      const rendererKb = renderers.reduce((sum, metric) => sum + metric.memory.workingSetSize, 0)
      Sentry.metrics.gauge('runtime.memory.renderer_working_set', rendererKb * 1024, { unit: 'byte' })
      cpu = process.cpuUsage(); previous = at; delay.reset()
    } catch { /* Diagnostics never affect application liveness. */ } finally { sampling = false }
  }, 60_000)
  timer.unref()
  const dispose = () => {
    clearInterval(timer)
    clearInterval(ticker)
    delay.disable()
    powerMonitor.removeListener('suspend', onSuspend)
    powerMonitor.removeListener('resume', onResume)
    powerMonitor.removeListener('lock-screen', onLock)
    powerMonitor.removeListener('unlock-screen', onUnlock)
    stopModalIntervals()
  }
  app.once('before-quit', dispose)
  return dispose
}

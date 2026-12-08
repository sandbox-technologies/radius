import type { cloudVmController } from './cloud-vm-controller'

export type CloudVmRuntime = typeof cloudVmController
let current: CloudVmRuntime | undefined
export const loadedCloudVmController = () => current
export const setLoadedCloudVmController = (runtime: CloudVmRuntime) => { current = runtime }

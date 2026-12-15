export { parseDarwinVmStat, parseLinuxMemAvailable, readAvailableRamBytes, readLinuxMemAvailableBytes, runProbeOutput } from './availableMemory.js'
export { PROMPT_CACHE_MAX_MIB, sizedPromptCacheMib } from './promptCache.js'
export {
  LOCAL_FIT_CPU_SHARE,
  discreteGpuOf,
  discreteGpuRoomBytes,
  localMachineFrom,
  readLocalMachineHardware,
  unifiedGpuOf,
  type LocalGpuState,
  type LocalMachine,
  type LocalMachineIo,
} from './machine.js'
export { START_REFUSED_WORDS, evaluateLocalFit, freeMemoryGapWords, localStartRefusal, localStartShort, type LocalFitLoad, type LocalPlacement, type LocalStartNeed } from './evaluate.js'

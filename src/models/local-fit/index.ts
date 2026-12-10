export { parseDarwinVmStat, parseLinuxMemAvailable, readAvailableRamBytes, readLinuxMemAvailableBytes, runProbeOutput } from './availableMemory.js'
export {
  START_REFUSED_WORDS,
  admitLocalEngineStart,
  localStartShort,
  spawnLocalEngineProcess,
  startLocalEngineService,
  type LocalStartGatePass,
  type LocalStartNeed,
} from './gate.js'
export { PROMPT_CACHE_MAX_MIB } from './promptCache.js'
export { readStandInAvailableRamBytes } from './standIn.js'
export {
  LOCAL_FIT_CPU_SHARE,
  discreteGpuOf,
  discreteGpuRoomBytes,
  localMachineFrom,
  readLocalMachineHardware,
  readStandInLocalMachine,
  unifiedGpuOf,
  type LocalGpuState,
  type LocalMachine,
  type LocalMachineIo,
} from './machine.js'
export { evaluateLocalFit, freeMemoryGapWords, type LocalFitLoad, type LocalPlacement } from './evaluate.js'

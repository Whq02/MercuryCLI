export {
  parseDarwinVmStat,
  parseLinuxMemAvailable,
  readAvailableRamBytes,
  readLinuxMemAvailableBytes,
  runProbeOutput,
  type AvailableRamIo,
} from './availableMemory.js'
export {
  CRITICAL_PRESSURE_WORDS,
  START_REFUSED_WORDS,
  admitLocalEngineStart,
  localStartShort,
  startLocalEngineService,
  type LocalStartNeed,
} from './gate.js'
export {
  PROMPT_CACHE_MAX_MIB,
  PROMPT_CACHE_STEP_MIB,
  sizedPromptCacheBytes,
  sizedPromptCacheMib,
} from './promptCache.js'
export { readStandInAvailableRamBytes, readStandInMachineRaw, type StandInMachineGpuRaw, type StandInMachineRaw } from './standIn.js'
export {
  LOCAL_FIT_CONTEXT_ALLOWANCE_BYTES,
  LOCAL_FIT_CPU_RUNTIME_BYTES,
  LOCAL_FIT_CPU_SHARE,
  LOCAL_FIT_EXTERNAL_MARGIN_BYTES,
  LOCAL_FIT_METAL_TARGET_BYTES,
  discreteGpuOf,
  discreteGpuRoomBytes,
  localMachineFrom,
  readLocalMachine,
  readLocalMachineHardware,
  readStandInLocalMachine,
  unifiedGpuOf,
  type LocalBackend,
  type LocalGpuBackend,
  type LocalGpuState,
  type LocalMachine,
  type LocalMachineGpu,
  type LocalMachineIo,
} from './machine.js'
export {
  evaluateLocalFit,
  freeMemoryGapWords,
  LOCAL_FIT_PARTIAL_MIN_SHARE,
  type LocalFitBackendPolicy,
  type LocalFitKv,
  type LocalFitLoad,
  type LocalFitMeasured,
  type LocalFitParts,
  type LocalFitResult,
  type LocalFitSource,
  type LocalFitVerdict,
  type LocalPlacement,
} from './evaluate.js'

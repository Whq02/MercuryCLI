
declare module 'bidi-js'
declare module 'picomatch'

declare module 'proper-lockfile' {
  export type CheckOptions = any
  export type LockOptions = any
  export type UnlockOptions = any
  export const lock: any
  export const lockSync: any
  export const unlock: any
  export const unlockSync: any
  export const check: any
  export const checkSync: any
}

declare module 'exceljs/lib/exceljs.bare.js' {
  const excel: Pick<typeof import('exceljs'), 'Workbook'>
  export default excel
}

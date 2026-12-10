export const loadDispatch = () => import('./sessionDispatch.js')
export const loadCompileCachePrune = () => import('../../platform/node-runtime/compileCachePrune.js')
export const loadSessionDoors = () => import('../main.js')
export const loadSession = () => Promise.all([loadSessionDoors(), import('../main/defaultAction.js')])

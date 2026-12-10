import { declaredRouteOf } from '../../../models/roads/routeLaw.js'
import { isNativeSearchFamily, type NativeSearchFamily } from './nativeSearchRequest.js'

export function nativeSearchFamilyOf(mainModel: string): NativeSearchFamily | undefined {
  const route = declaredRouteOf(mainModel)
  return route !== null && isNativeSearchFamily(route) ? route : undefined
}

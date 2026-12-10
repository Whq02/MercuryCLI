import React, { useContext, useRef } from 'react'
import { Box, useTerminalViewport } from '../themedRenderer.js'
import { InVirtualListContext } from './inVirtualListContext.js'

export function OffscreenFreeze({
  children,
}: {
  children: React.ReactNode
}): React.ReactNode {
  const inVirtualList = useContext(InVirtualListContext)
  const [viewportRef, { isVisible }] = useTerminalViewport()
  const frozenRef = useRef<React.ReactNode>(children)

  if (inVirtualList) {
    return <>{children}</>
  }

  if (isVisible) {
    frozenRef.current = children
  }

  return (
    <Box ref={viewportRef}>
      {isVisible ? children : frozenRef.current}
    </Box>
  )
}

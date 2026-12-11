import { useEffect, useState } from 'react'
import { currentLayoutTier, type LayoutTier } from '../domain/layoutTier'

/** The live layout tier, or null until the first observed layout: on a cold
 * WKWebView boot the viewport is unsettled while the first render runs. */
export function useLayoutTier(): LayoutTier | null {
  const [tier, setTier] = useState<LayoutTier | null>(null)
  useEffect(() => {
    const observer = new ResizeObserver(() => setTier(currentLayoutTier()))
    observer.observe(document.documentElement)
    return () => observer.disconnect()
  }, [])
  return tier
}

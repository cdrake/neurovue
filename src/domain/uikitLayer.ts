import { loadDefaultFont, type UIKitFont } from '@niivue/uikit'

let fontPromise: Promise<UIKitFont> | null = null

/**
 * The bundled UIKit font, fetched once for the app's lifetime and shared by
 * every NiiVue instance. A failed load is not cached, so the next attach
 * retries.
 */
export function loadUIKitFont(): Promise<UIKitFont> {
  if (!fontPromise) {
    fontPromise = loadDefaultFont().catch((error: unknown) => {
      fontPromise = null
      throw error
    })
  }
  return fontPromise
}

// The browser tab stands in for the window: full screen via the DOM API.
export function getCurrentWindow() {
  return {
    setFullscreen: async (on: boolean) => {
      if (on) await document.documentElement.requestFullscreen?.()
      else if (document.fullscreenElement) await document.exitFullscreen()
    },
  }
}

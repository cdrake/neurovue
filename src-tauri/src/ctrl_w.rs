//! Ctrl+W closes the window on Windows (#171). WebView2 claims the chord as
//! its "close tab" browser accelerator and swallows it before the page or the
//! menu sees it. Turning all browser accelerators off would also lose devtools,
//! find, reload and zoom, so this intercepts Ctrl+W alone.

use tauri::{plugin::TauriPlugin, Runtime};
use webview2_com::{
    AcceleratorKeyPressedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
    },
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("ctrl-w")
        .on_webview_ready(|webview| {
            let window = webview.window();
            let _ = webview.with_webview(move |platform| unsafe {
                let mut token = 0i64;
                let _ = platform.controller().add_AcceleratorKeyPressed(
                    &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                        args.KeyEventKind(&mut kind)?;
                        let mut key = 0u32;
                        args.VirtualKey(&mut key)?;
                        let down = |vk: u16| GetKeyState(vk as i32) < 0;
                        if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                            && key == u32::from(b'W')
                            && down(VK_CONTROL.0)
                            && !down(VK_SHIFT.0)
                            && !down(VK_MENU.0)
                        {
                            args.SetHandled(true)?;
                            // Same as File → Close: a close request, so CloseRequested
                            // and Destroyed cleanup run as usual.
                            let _ = window.close();
                        }
                        Ok(())
                    })),
                    &mut token,
                );
            });
        })
        .build()
}

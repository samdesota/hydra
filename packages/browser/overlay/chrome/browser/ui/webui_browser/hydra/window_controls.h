// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_WINDOW_CONTROLS_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_WINDOW_CONTROLS_H_

#include "ui/gfx/native_ui_types.h"

namespace content {
class WebUI;
}

namespace hydra {

// `hydraSetWindowControls(visible, animate)` shows or hides the window's native
// controls (the macOS traffic lights), e.g. while the sidebar is collapsed.
void InstallWindowControlsHandler(content::WebUI* web_ui);

// Platform part; a no-op where windows have no separate native controls.
void SetWindowControlsVisible(gfx::NativeWindow window, bool visible, bool animate);

}  // namespace hydra

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_WINDOW_CONTROLS_H_

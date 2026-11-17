// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_SHORTCUT_REGISTRY_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_SHORTCUT_REGISTRY_H_

#include "base/functional/function_ref.h"

namespace content {
class WebContents;
class WebUI;
}  // namespace content
namespace input {
struct NativeWebKeyboardEvent;
}

namespace hydra {

// The shell registers window-wide keyboard shortcuts at runtime with
// `hydraSetShortcuts`, so adding or rebinding one needs no native rebuild.
void InstallShortcutHandler(content::WebUI* web_ui);

// Called before pages, apps or the shell see a key event. A matching key-down
// is consumed and reported to the shell as a `hydra-shortcut` CustomEvent whose
// detail is the shortcut id. `focus_shell` runs first for shortcuts that open
// shell UI needing keyboard focus.
bool HandleShellShortcut(content::WebContents* shell,
                         const input::NativeWebKeyboardEvent& event,
                         base::FunctionRef<void()> focus_shell);

}  // namespace hydra

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_SHORTCUT_REGISTRY_H_

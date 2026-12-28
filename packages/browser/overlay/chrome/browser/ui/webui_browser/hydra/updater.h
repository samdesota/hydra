// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_UPDATER_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_UPDATER_H_

#include <optional>
#include <string>

#include "base/time/time.h"

namespace content {
class WebUI;
}

namespace hydra {

struct UpdaterState {
  // The app has an update feed; only packaged releases do (tools/sparkle.py).
  bool supported = false;
  // Updates run in this process. Off for a custom --user-data-dir.
  bool active = false;
  bool can_check = false;
  bool automatic = false;
  std::optional<base::Time> last_check;
  std::string version;
};

// Platform part, backed by Sparkle on macOS and a no-op elsewhere. UI thread.
// StartUpdater() runs once, when the app has finished launching.
void StartUpdater();
UpdaterState GetUpdaterState();
void CheckForUpdates();
void SetAutomaticUpdateChecks(bool enabled);

// Lets Settings read and change the state: `hydraUpdaterState()`,
// `hydraCheckForUpdates()` and `hydraSetAutomaticUpdateChecks(enabled)`. The
// feed, the signature check and the consent to install stay native.
void InstallUpdaterHandler(content::WebUI* web_ui);

}  // namespace hydra

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_UPDATER_H_

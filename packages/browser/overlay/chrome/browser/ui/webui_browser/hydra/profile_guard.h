// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_PROFILE_GUARD_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_PROFILE_GUARD_H_

#include "base/files/file_path.h"

namespace hydra {

// Chromium does not support downgrades on macOS: an older build opens a newer
// profile and overwrites it. Call this once this process owns the user data
// folder and before anything in it is read. False means a newer Hydra last used
// the folder; the user has been told, nothing was written, and startup must end.
// Otherwise records this build. Only release builds, which have an ordered build
// number, check or record.
bool ClaimUserDataDir(const base::FilePath& user_data_dir);

}  // namespace hydra

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_PROFILE_GUARD_H_

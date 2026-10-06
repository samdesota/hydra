// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_SHELL_RECOVERY_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_SHELL_RECOVERY_H_

namespace content {
class WebContents;
}

namespace hydra {
void InstallShellRecovery(content::WebContents* contents);
}

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_SHELL_RECOVERY_H_

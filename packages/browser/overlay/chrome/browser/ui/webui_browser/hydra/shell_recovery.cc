// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/ui/webui_browser/hydra/shell_recovery.h"

#include "base/functional/bind.h"
#include "base/logging.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_contents_observer.h"
#include "content/public/browser/web_contents_user_data.h"

namespace hydra {
namespace {

class ShellRecovery : public content::WebContentsObserver,
                      public content::WebContentsUserData<ShellRecovery> {
 public:
  ~ShellRecovery() override = default;

 private:
  friend class content::WebContentsUserData<ShellRecovery>;
  explicit ShellRecovery(content::WebContents* contents)
      : content::WebContentsObserver(contents),
        content::WebContentsUserData<ShellRecovery>(*contents) {}

  void PrimaryMainFrameRenderProcessGone(base::TerminationStatus status) override {
    const auto now = base::TimeTicks::Now();
    if (now - last_crash_ > base::Minutes(1)) {
      attempts_ = 0;
    }
    last_crash_ = now;
    if (++attempts_ > 3) {
      LOG(ERROR) << "[hydra] Shell repeatedly crashed; automatic reload stopped";
      return;
    }
    LOG(ERROR) << "[hydra] Shell renderer exited (" << status
               << "); recovering attempt " << attempts_;
    // Tab WebContents belong to the browser, so only reload the shell.
    // Delay until the renderer-exit notification has finished unwinding.
    reload_.Start(FROM_HERE, base::Milliseconds(200), base::BindOnce(
        [](ShellRecovery* self) {
          if (self->web_contents() && !self->web_contents()->IsBeingDestroyed()) {
            self->web_contents()->GetController().Reload(
                content::ReloadType::NORMAL, false);
          }
        }, base::Unretained(this)));
  }

  base::TimeTicks last_crash_;
  int attempts_ = 0;
  base::OneShotTimer reload_;
  WEB_CONTENTS_USER_DATA_KEY_DECL();
};

WEB_CONTENTS_USER_DATA_KEY_IMPL(ShellRecovery);

}  // namespace

void InstallShellRecovery(content::WebContents* contents) {
  ShellRecovery::CreateForWebContents(contents);
}

}  // namespace hydra

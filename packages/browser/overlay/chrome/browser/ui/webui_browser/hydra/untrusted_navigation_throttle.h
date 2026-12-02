// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_UNTRUSTED_NAVIGATION_THROTTLE_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_UNTRUSTED_NAVIGATION_THROTTLE_H_

#include "content/public/browser/navigation_throttle.h"

namespace content {
class NavigationThrottleRegistry;
}

namespace hydra {

// Hydra's chrome-untrusted hosts (dev_resources.cc) render whatever HTML the
// URL carries, each under its own CSP: code cards are offline, installed apps
// may use the network. CSP does not limit where a frame navigates, so without
// this a code card could set `location` to a hydra-app URL and become a
// networked document. Only the shell chooses what these hosts render. A
// document may still reload or replace itself within its own host, because
// that keeps the same policy.
class UntrustedNavigationThrottle : public content::NavigationThrottle {
 public:
  static void MaybeCreateAndAdd(content::NavigationThrottleRegistry& registry);

  explicit UntrustedNavigationThrottle(
      content::NavigationThrottleRegistry& registry);
  ~UntrustedNavigationThrottle() override;

  ThrottleCheckResult WillStartRequest() override;
  ThrottleCheckResult WillRedirectRequest() override;
  const char* GetNameForLogging() override;

 private:
  ThrottleCheckResult Check();
};

}  // namespace hydra

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_UNTRUSTED_NAVIGATION_THROTTLE_H_

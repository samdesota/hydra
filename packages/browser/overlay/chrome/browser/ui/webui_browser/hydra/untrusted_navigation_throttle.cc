// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/ui/webui_browser/hydra/untrusted_navigation_throttle.h"

#include <memory>
#include <optional>

#include "content/public/browser/navigation_handle.h"
#include "content/public/browser/navigation_throttle_registry.h"
#include "content/public/common/url_constants.h"
#include "url/gurl.h"
#include "url/origin.h"
#include "url/scheme_host_port.h"

namespace hydra {
namespace {
bool IsHydraUntrusted(const GURL& url) {
  return url.SchemeIs(content::kChromeUIUntrustedScheme) &&
         url.host().starts_with("hydra-");
}
}  // namespace

// static
void UntrustedNavigationThrottle::MaybeCreateAndAdd(
    content::NavigationThrottleRegistry& registry) {
  if (IsHydraUntrusted(registry.GetNavigationHandle().GetURL())) {
    registry.AddThrottle(
        std::make_unique<UntrustedNavigationThrottle>(registry));
  }
}

UntrustedNavigationThrottle::UntrustedNavigationThrottle(
    content::NavigationThrottleRegistry& registry)
    : content::NavigationThrottle(registry) {}
UntrustedNavigationThrottle::~UntrustedNavigationThrottle() = default;

content::NavigationThrottle::ThrottleCheckResult
UntrustedNavigationThrottle::WillStartRequest() {
  return Check();
}
content::NavigationThrottle::ThrottleCheckResult
UntrustedNavigationThrottle::WillRedirectRequest() {
  return Check();
}
const char* UntrustedNavigationThrottle::GetNameForLogging() {
  return "HydraUntrustedNavigationThrottle";
}

content::NavigationThrottle::ThrottleCheckResult
UntrustedNavigationThrottle::Check() {
  content::NavigationHandle* handle = navigation_handle();
  const GURL& url = handle->GetURL();
  // Browser-initiated loads (reload, history, session restore) replay a URL
  // the shell already chose.
  if (!IsHydraUntrusted(url) || !handle->IsRendererInitiated()) {
    return PROCEED;
  }
  const std::optional<url::Origin>& initiator = handle->GetInitiatorOrigin();
  if (initiator) {
    // The shell, including its hidden app preview host.
    if (!initiator->opaque() &&
        initiator->scheme() == content::kChromeUIScheme &&
        initiator->host() == "webui-browser") {
      return PROCEED;
    }
    // A sandboxed document's opaque origin remembers the host it came from.
    const url::SchemeHostPort& source =
        initiator->GetTupleOrPrecursorTupleIfOpaque();
    if (source.scheme() == content::kChromeUIUntrustedScheme &&
        source.host() == url.host()) {
      return PROCEED;
    }
  }
  return BLOCK_REQUEST;
}

}  // namespace hydra

// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_WHITEBOARD_LINKS_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_WHITEBOARD_LINKS_H_

#include "base/component_export.h"
#include "base/functional/callback.h"
#include "base/supports_user_data.h"
#include "content/public/browser/navigation_throttle.h"
#include "ui/base/page_transition_types.h"
#include "url/gurl.h"

namespace content {
class WebContents;
class NavigationThrottleRegistry;
}
namespace hydra {
COMPONENT_EXPORT(HYDRA_WHITEBOARD_LINKS) extern const char kWhiteboardLinksKey[];
class COMPONENT_EXPORT(HYDRA_WHITEBOARD_LINKS) WhiteboardLinks final : public base::SupportsUserData::Data {
 public:
  explicit WhiteboardLinks(base::RepeatingCallback<bool(const GURL&)> open);
  ~WhiteboardLinks() override;
  base::RepeatingCallback<bool(const GURL&)> open;
};
COMPONENT_EXPORT(HYDRA_WHITEBOARD_LINKS) bool OpenWhiteboardLink(content::WebContents* source, const GURL& url,
                        ui::PageTransition transition, bool gesture);

// Renderer-initiated same-tab links bypass chrome::Navigate. Intercept before
// network access; toolbar navigation, redirects, and history retain their behavior.
class COMPONENT_EXPORT(HYDRA_WHITEBOARD_LINKS) WhiteboardLinkThrottle final : public content::NavigationThrottle {
 public:
  explicit WhiteboardLinkThrottle(content::NavigationThrottleRegistry& registry);
  ThrottleCheckResult WillStartRequest() override;
  ThrottleCheckResult WillCommitWithoutUrlLoader() override;
  const char* GetNameForLogging() override;
};
}  // namespace hydra
#endif

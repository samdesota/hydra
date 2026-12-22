// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_EXTERNAL_LINK_CHOOSER_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_EXTERNAL_LINK_CHOOSER_H_

#include "base/functional/callback_forward.h"

class Profile;
class GURL;
namespace content {
class WebContents;
class WebUI;
}  // namespace content
namespace url { class Origin; }
namespace hydra {
// Receives the inserted tab, or nullptr when the link is cancelled or dropped.
using ExternalLinkOpenedCallback =
    base::OnceCallback<void(content::WebContents*)>;
// Called only for external HTTP(S) launches, after Chromium resolves the profile.
void ShowExternalLinkChooser(Profile* profile, const GURL& url,
                             bool untrusted_launch);
// Service worker clients.openWindow() (for example from a notification click)
// has no source tab or window, so it goes through the same workspace chooser.
// `opened` always runs exactly once.
void ShowExternalLinkChooserForOpenWindow(Profile* profile, const GURL& url,
                                          const url::Origin& initiator_origin,
                                          ExternalLinkOpenedCallback opened);
void InstallExternalLinkHandler(content::WebUI* web_ui);
}  // namespace hydra
#endif

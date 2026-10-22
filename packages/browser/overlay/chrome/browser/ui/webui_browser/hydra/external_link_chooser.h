// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_EXTERNAL_LINK_CHOOSER_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_EXTERNAL_LINK_CHOOSER_H_

class Profile;
class GURL;
namespace content { class WebUI; }
namespace hydra {
// Called only for external HTTP(S) launches, after Chromium resolves the profile.
void ShowExternalLinkChooser(Profile* profile, const GURL& url,
                             bool untrusted_launch);
void InstallExternalLinkHandler(content::WebUI* web_ui);
}  // namespace hydra
#endif

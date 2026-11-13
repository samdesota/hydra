// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_APP_PREVIEW_HOST_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_APP_PREVIEW_HOST_H_

class Profile;
namespace content { class WebUI; }

namespace hydra {
// Hydra's hidden app preview renderer: a windowless, never-shown WebContents
// per profile that loads chrome://webui-browser/app-preview-host. The agent
// worker wakes it with an app event; the page then pulls preview commands.
void WakeAppPreviewHost(Profile* profile);
// Installed on shell WebUIs that have no browser window. Its messages answer
// only the preview host's own WebContents.
void InstallAppPreviewHandler(content::WebUI* web_ui);
}  // namespace hydra

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_APP_PREVIEW_HOST_H_

// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_LAUNCHER_HANDLER_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_LAUNCHER_HANDLER_H_
class Profile;
namespace content { class WebUI; }
namespace hydra {
void InstallLauncherHandler(content::WebUI* web_ui, Profile* profile);
}
#endif

// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_WORKSPACE_HANDLER_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_WORKSPACE_HANDLER_H_
namespace content { class WebUI; }
class BrowserWindowInterface;
namespace hydra {
void InstallWorkspaceHandler(content::WebUI* web_ui, BrowserWindowInterface* browser);
}
#endif

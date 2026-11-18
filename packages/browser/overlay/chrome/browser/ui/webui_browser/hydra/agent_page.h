// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_AGENT_PAGE_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_AGENT_PAGE_H_

#include "content/public/browser/web_ui_controller.h"
#include "content/public/browser/webui_config.h"

namespace hydra {

// chrome://hydra-agent/<sessionId>: one agent conversation as an ordinary
// native tab (also embedded by floating windows and whiteboard cards). It runs
// in its own renderer, apart from the shell, so switching tabs keeps its
// document and scroll position. It reaches only the conversation routes of the
// profile's agent worker; it cannot drive tabs, layout or the browser.
class AgentPageUI : public content::WebUIController {
 public:
  explicit AgentPageUI(content::WebUI* web_ui);
  AgentPageUI(const AgentPageUI&) = delete;
  AgentPageUI& operator=(const AgentPageUI&) = delete;
  ~AgentPageUI() override;
};

class AgentPageUIConfig : public content::DefaultWebUIConfig<AgentPageUI> {
 public:
  AgentPageUIConfig();
};

}  // namespace hydra

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_AGENT_PAGE_H_

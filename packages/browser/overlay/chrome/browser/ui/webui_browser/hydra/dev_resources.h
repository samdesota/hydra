// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_

#include <cstdint>
#include <string>

namespace base {
class FilePath;
}
namespace content {
class WebUIDataSource;
class WebUI;
}

namespace hydra {
// Configure the isolated whiteboard preview source and shell policy. Also
// enable optional local JS/CSS loading in non-official builds; Factory requests
// are limited by the development CSP.
void ConfigureDevResources(content::WebUIDataSource* source);
void ConfigureDevRequests(content::WebUI* web_ui);
// Development loading for the agent page (agent_page.cc): only its own bundle.
void ConfigureAgentPageDevResources(content::WebUIDataSource* source);
// Returns a chrome-untrusted://hydra-files URL that reads byte ranges of one
// stored whiteboard file (`?offset=&length=`, at most 4 MiB per request).
std::string IssueBoardFileUrl(const base::FilePath& path, int64_t size);
}

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_

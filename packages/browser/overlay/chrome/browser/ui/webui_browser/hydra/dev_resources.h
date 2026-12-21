// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_

#include <cstdint>
#include <set>
#include <string>

#include "base/memory/weak_ptr.h"

namespace base {
class FilePath;
}
namespace content {
class BrowserContext;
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

class BoardFileRegistry;
// The board file URLs one shell document has issued. Each URL works only in the
// issuing profile, until it is released, or this object revokes it. UI thread only.
class BoardFileUrls {
 public:
  explicit BoardFileUrls(content::BrowserContext* context);
  BoardFileUrls(const BoardFileUrls&) = delete;
  BoardFileUrls& operator=(const BoardFileUrls&) = delete;
  ~BoardFileUrls();

  // Returns a chrome-untrusted://hydra-files URL that reads byte ranges of one
  // stored whiteboard file (`?offset=&length=`, at most 4 MiB per request).
  std::string Issue(const base::FilePath& path, int64_t size);
  // Ignores URLs this object did not issue.
  void Release(const std::string& url);
  void RevokeAll();

 private:
  base::WeakPtr<BoardFileRegistry> registry_;
  std::set<std::string> tokens_;
};
}  // namespace hydra

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_

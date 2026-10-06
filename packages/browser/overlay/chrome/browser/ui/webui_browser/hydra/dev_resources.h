// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_

namespace content {
class WebUIDataSource;
class WebUI;
}

namespace hydra {
// Optional local JS/CSS loading, only in non-official builds. It preserves the
// trusted WebUI origin. Factory requests are limited by its development CSP.
void ConfigureDevResources(content::WebUIDataSource* source);
void ConfigureDevRequests(content::WebUI* web_ui);
}

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_

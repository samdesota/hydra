// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_

namespace content {
class WebUIDataSource;
}

namespace hydra {
// Optional local JS/CSS loading, only in non-official builds. It preserves the
// trusted WebUI origin and never exposes a network development server.
void ConfigureDevResources(content::WebUIDataSource* source);
}

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DEV_RESOURCES_H_

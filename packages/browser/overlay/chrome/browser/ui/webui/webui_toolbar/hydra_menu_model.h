// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_UI_WEBUI_WEBUI_TOOLBAR_HYDRA_MENU_MODEL_H_
#define CHROME_BROWSER_UI_WEBUI_WEBUI_TOOLBAR_HYDRA_MENU_MODEL_H_

#include <vector>

#include "components/browser_apis/ui_controllers/toolbar/extensions_bar.mojom.h"

namespace ui {
class MenuModel;
}

namespace hydra {

// Converts a native menu (and its submenus) into data the Hydra shell draws in
// its own style. Hidden items and button rows are omitted. Not specific to
// extensions: any ui::MenuModel can be exposed this way.
std::vector<extensions_bar::mojom::MenuItemPtr> SerializeMenuModel(
    ui::MenuModel& model);

// Activates the visible, enabled item with `command_id` in `model` or one of
// its submenus, as if it were chosen from the native menu. Returns whether an
// item ran.
bool ActivateMenuCommand(ui::MenuModel& model, int command_id);

}  // namespace hydra

#endif  // CHROME_BROWSER_UI_WEBUI_WEBUI_TOOLBAR_HYDRA_MENU_MODEL_H_

// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/ui/webui/webui_toolbar/hydra_menu_model.h"

#include <utility>

#include "base/strings/utf_string_conversions.h"
#include "ui/base/models/menu_model.h"

namespace hydra {

namespace {

using extensions_bar::mojom::MenuItemType;

bool IsSubmenu(ui::MenuModel::ItemType type) {
  return type == ui::MenuModel::TYPE_SUBMENU ||
         type == ui::MenuModel::TYPE_ACTIONABLE_SUBMENU;
}

}  // namespace

std::vector<extensions_bar::mojom::MenuItemPtr> SerializeMenuModel(
    ui::MenuModel& model) {
  std::vector<extensions_bar::mojom::MenuItemPtr> items;
  for (size_t index = 0; index < model.GetItemCount(); ++index) {
    if (!model.IsVisibleAt(index)) {
      continue;
    }
    const ui::MenuModel::ItemType type = model.GetTypeAt(index);
    auto item = extensions_bar::mojom::MenuItem::New();
    switch (type) {
      case ui::MenuModel::TYPE_BUTTON_ITEM:
        // Rows of buttons have no single command to run.
        continue;
      case ui::MenuModel::TYPE_SEPARATOR:
        item->type = MenuItemType::kSeparator;
        items.push_back(std::move(item));
        continue;
      case ui::MenuModel::TYPE_CHECK:
        item->type = MenuItemType::kCheck;
        break;
      case ui::MenuModel::TYPE_RADIO:
        item->type = MenuItemType::kRadio;
        break;
      case ui::MenuModel::TYPE_TITLE:
        item->type = MenuItemType::kTitle;
        break;
      case ui::MenuModel::TYPE_SUBMENU:
      case ui::MenuModel::TYPE_ACTIONABLE_SUBMENU:
        item->type = MenuItemType::kSubmenu;
        if (ui::MenuModel* submenu = model.GetSubmenuModelAt(index)) {
          item->children = SerializeMenuModel(*submenu);
        }
        break;
      default:
        item->type = MenuItemType::kCommand;
        break;
    }
    item->command_id = model.GetCommandIdAt(index);
    item->label = base::UTF16ToUTF8(model.GetLabelAt(index));
    item->enabled = model.IsEnabledAt(index);
    item->checked = model.IsItemCheckedAt(index);
    items.push_back(std::move(item));
  }
  return items;
}

bool ActivateMenuCommand(ui::MenuModel& model, int command_id) {
  for (size_t index = 0; index < model.GetItemCount(); ++index) {
    if (!model.IsVisibleAt(index)) {
      continue;
    }
    const ui::MenuModel::ItemType type = model.GetTypeAt(index);
    if (IsSubmenu(type)) {
      ui::MenuModel* submenu = model.GetSubmenuModelAt(index);
      if (submenu && ActivateMenuCommand(*submenu, command_id)) {
        return true;
      }
      if (type == ui::MenuModel::TYPE_SUBMENU) {
        continue;
      }
    }
    if (type == ui::MenuModel::TYPE_SEPARATOR ||
        type == ui::MenuModel::TYPE_TITLE ||
        type == ui::MenuModel::TYPE_BUTTON_ITEM ||
        model.GetCommandIdAt(index) != command_id) {
      continue;
    }
    if (!model.IsEnabledAt(index)) {
      return false;
    }
    model.ActivatedAt(index, /*event_flags=*/0);
    return true;
  }
  return false;
}

}  // namespace hydra

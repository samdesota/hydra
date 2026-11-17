// Copyright 2026 The Hydra Authors
#include "chrome/browser/ui/webui_browser/hydra/shortcut_registry.h"

#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/strings/strcat.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/values.h"
#include "components/input/native_web_keyboard_event.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_contents_user_data.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_message_handler.h"
#include "third_party/blink/public/common/input/web_input_event.h"
#include "ui/events/keycodes/dom/dom_code.h"
#include "ui/events/keycodes/dom/keycode_converter.h"

namespace hydra {
namespace {

constexpr size_t kMaxShortcuts = 256;
constexpr size_t kMaxIdLength = 64;
constexpr int kModifiers =
    blink::WebInputEvent::kShiftKey | blink::WebInputEvent::kControlKey |
    blink::WebInputEvent::kAltKey | blink::WebInputEvent::kMetaKey;

struct Shortcut {
  std::string id;
  ui::DomCode code;
  int modifiers;
  bool repeat;
  bool focus;
};

// Ids are interpolated into a script, so they are restricted to a safe charset.
bool ValidId(const std::string& id) {
  if (id.empty() || id.size() > kMaxIdLength) return false;
  for (char c : id) {
    if (!(base::IsAsciiAlphaNumeric(c) || c == '-' || c == '_' || c == '.' ||
          c == ':')) {
      return false;
    }
  }
  return true;
}

// Per-window table on the shell's WebContents.
class ShortcutTable final : public content::WebContentsUserData<ShortcutTable> {
 public:
  ~ShortcutTable() override = default;
  std::vector<Shortcut> shortcuts;

 private:
  explicit ShortcutTable(content::WebContents* contents)
      : content::WebContentsUserData<ShortcutTable>(*contents) {}
  friend WebContentsUserData;
  WEB_CONTENTS_USER_DATA_KEY_DECL();
};
WEB_CONTENTS_USER_DATA_KEY_IMPL(ShortcutTable);

std::optional<std::vector<Shortcut>> Parse(const base::ListValue& rows) {
  if (rows.size() > kMaxShortcuts) return std::nullopt;
  std::vector<Shortcut> shortcuts;
  for (const base::Value& row : rows) {
    if (!row.is_dict()) return std::nullopt;
    const base::DictValue& dict = row.GetDict();
    const std::string* id = dict.FindString("id");
    const std::string* code = dict.FindString("code");
    if (!id || !code || !ValidId(*id)) return std::nullopt;
    const ui::DomCode dom_code = ui::KeycodeConverter::CodeStringToDomCode(*code);
    if (dom_code == ui::DomCode::NONE) return std::nullopt;
    int modifiers = 0;
    if (dict.FindBool("shift").value_or(false)) modifiers |= blink::WebInputEvent::kShiftKey;
    if (dict.FindBool("ctrl").value_or(false)) modifiers |= blink::WebInputEvent::kControlKey;
    if (dict.FindBool("alt").value_or(false)) modifiers |= blink::WebInputEvent::kAltKey;
    if (dict.FindBool("meta").value_or(false)) modifiers |= blink::WebInputEvent::kMetaKey;
    shortcuts.push_back({*id, dom_code, modifiers,
                         dict.FindBool("repeat").value_or(false),
                         dict.FindBool("focus").value_or(false)});
  }
  return shortcuts;
}

class ShortcutHandler final : public content::WebUIMessageHandler {
 public:
  void RegisterMessages() override {
    web_ui()->RegisterMessageCallback("hydraSetShortcuts", base::BindRepeating(
        &ShortcutHandler::Set, base::Unretained(this)));
  }
  // A reloaded or crashed shell re-registers its shortcuts; until then keys
  // go to pages as usual.
  void OnJavascriptDisallowed() override {
    if (auto* table = ShortcutTable::FromWebContents(web_ui()->GetWebContents())) {
      table->shortcuts.clear();
    }
  }

 private:
  void Set(const base::ListValue& args) {
    if (args.size() != 2 || !args[1].is_list()) return;
    AllowJavascript();
    std::optional<std::vector<Shortcut>> shortcuts = Parse(args[1].GetList());
    if (shortcuts) {
      content::WebContents* contents = web_ui()->GetWebContents();
      ShortcutTable::CreateForWebContents(contents);
      ShortcutTable::FromWebContents(contents)->shortcuts = std::move(*shortcuts);
    }
    ResolveJavascriptCallback(args[0], base::Value(shortcuts.has_value()));
  }
};

}  // namespace

void InstallShortcutHandler(content::WebUI* web_ui) {
  web_ui->AddMessageHandler(std::make_unique<ShortcutHandler>());
}

bool HandleShellShortcut(content::WebContents* shell,
                         const input::NativeWebKeyboardEvent& event,
                         base::FunctionRef<void()> focus_shell) {
  if (!shell || event.GetType() != blink::WebInputEvent::Type::kRawKeyDown) {
    return false;
  }
  auto* table = ShortcutTable::FromWebContents(shell);
  if (!table) return false;
  const auto code = static_cast<ui::DomCode>(event.dom_code);
  const int modifiers = event.GetModifiers() & kModifiers;
  for (const Shortcut& shortcut : table->shortcuts) {
    if (shortcut.code != code || shortcut.modifiers != modifiers) continue;
    // Held keys stay consumed so pages never see half of a shortcut.
    if ((event.GetModifiers() & blink::WebInputEvent::kIsAutoRepeat) &&
        !shortcut.repeat) {
      return true;
    }
    if (shortcut.focus) focus_shell();
    shell->GetPrimaryMainFrame()->ExecuteJavaScript(
        base::UTF8ToUTF16(base::StrCat(
            {"window.dispatchEvent(new CustomEvent('hydra-shortcut',{detail:'",
             shortcut.id, "'}));"})),
        base::NullCallback());
    return true;
  }
  return false;
}

}  // namespace hydra

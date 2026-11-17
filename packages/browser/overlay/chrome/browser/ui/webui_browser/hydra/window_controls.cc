// Copyright 2026 The Hydra Authors
#include "chrome/browser/ui/webui_browser/hydra/window_controls.h"

#include <memory>

#include "base/functional/bind.h"
#include "base/values.h"
#include "build/build_config.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_message_handler.h"

namespace hydra {
namespace {

class WindowControlsHandler final : public content::WebUIMessageHandler {
 public:
  void RegisterMessages() override {
    web_ui()->RegisterMessageCallback("hydraSetWindowControls", base::BindRepeating(
        &WindowControlsHandler::Set, base::Unretained(this)));
  }
  // A reloaded or crashed shell must not leave the window without its controls.
  void OnJavascriptDisallowed() override {
    if (hidden_) Apply(true, false);
  }

 private:
  void Set(const base::ListValue& args) {
    if (args.size() != 3 || !args[1].is_bool() || !args[2].is_bool()) return;
    AllowJavascript();
    Apply(args[1].GetBool(), args[2].GetBool());
    ResolveJavascriptCallback(args[0], base::Value(true));
  }
  void Apply(bool visible, bool animate) {
    hidden_ = !visible;
    SetWindowControlsVisible(web_ui()->GetWebContents()->GetTopLevelNativeWindow(),
                             visible, animate);
  }
  bool hidden_ = false;
};

}  // namespace

void InstallWindowControlsHandler(content::WebUI* web_ui) {
  web_ui->AddMessageHandler(std::make_unique<WindowControlsHandler>());
}

#if !BUILDFLAG(IS_MAC)
void SetWindowControlsVisible(gfx::NativeWindow, bool, bool) {}
#endif

}  // namespace hydra

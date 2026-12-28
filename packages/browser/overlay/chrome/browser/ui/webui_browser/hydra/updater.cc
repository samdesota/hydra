// Copyright 2026 The Hydra Authors
#include "chrome/browser/ui/webui_browser/hydra/updater.h"

#include <memory>
#include <utility>

#include "base/functional/bind.h"
#include "base/values.h"
#include "build/build_config.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_message_handler.h"

namespace hydra {
namespace {

class UpdaterHandler final : public content::WebUIMessageHandler {
 public:
  void RegisterMessages() override {
    web_ui()->RegisterMessageCallback("hydraUpdaterState", base::BindRepeating(
        &UpdaterHandler::State, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraCheckForUpdates", base::BindRepeating(
        &UpdaterHandler::Check, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraSetAutomaticUpdateChecks", base::BindRepeating(
        &UpdaterHandler::SetAutomatic, base::Unretained(this)));
  }

 private:
  void State(const base::ListValue& args) {
    if (args.size() == 1) Resolve(args[0]);
  }
  void Check(const base::ListValue& args) {
    if (args.size() != 1) return;
    CheckForUpdates();
    Resolve(args[0]);
  }
  void SetAutomatic(const base::ListValue& args) {
    if (args.size() != 2 || !args[1].is_bool()) return;
    SetAutomaticUpdateChecks(args[1].GetBool());
    Resolve(args[0]);
  }
  void Resolve(const base::Value& callback) {
    AllowJavascript();
    const UpdaterState state = GetUpdaterState();
    base::DictValue value;
    value.Set("supported", state.supported);
    value.Set("active", state.active);
    value.Set("canCheck", state.can_check);
    value.Set("automatic", state.automatic);
    value.Set("version", state.version);
    if (state.last_check)
      value.Set("lastCheck", state.last_check->InMillisecondsFSinceUnixEpoch());
    ResolveJavascriptCallback(callback, value);
  }
};

}  // namespace

void InstallUpdaterHandler(content::WebUI* web_ui) {
  web_ui->AddMessageHandler(std::make_unique<UpdaterHandler>());
}

#if !BUILDFLAG(IS_MAC)
void StartUpdater() {}
UpdaterState GetUpdaterState() { return {}; }
void CheckForUpdates() {}
void SetAutomaticUpdateChecks(bool) {}
#endif

}  // namespace hydra

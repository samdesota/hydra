// Copyright 2026 The Hydra Authors
#include "chrome/browser/ui/webui_browser/hydra/agent_page.h"

#include <array>
#include <memory>
#include <string>
#include <string_view>

#include "base/callback_list.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/memory/weak_ptr.h"
#include "base/values.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/webui/sanitized_image/sanitized_image_source.h"
#include "chrome/browser/ui/webui_browser/hydra/agent_worker.h"
#include "chrome/browser/ui/webui_browser/hydra/dev_resources.h"
#include "chrome/grit/webui_browser_resources.h"
#include "content/public/browser/url_data_source.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_data_source.h"
#include "content/public/browser/web_ui_message_handler.h"
#include "content/public/common/url_constants.h"
#include "services/network/public/mojom/content_security_policy.mojom.h"
#include "ui/webui/webui_util.h"

namespace hydra {
namespace {
constexpr char kHost[] = "hydra-agent";

// Conversation routes only (packages/agents/src). Layout, browser control,
// apps, modules and whiteboards stay with the shell. Prefixes match whole
// segments, and the path part may not contain `%` or `\`, which the worker's
// URL parsing would turn into dot segments (`/sessions/%2e%2e/config`).
bool Allowed(std::string_view path) {
  static constexpr auto kSegments = std::to_array<std::string_view>(
      {"/sessions", "/accounts", "/providers", "/spelling"});
  static constexpr auto kPrefixes = std::to_array<std::string_view>(
      {"/attachments/", "/folders?", "/agent-page/"});
  const std::string_view route = path.substr(0, path.find('?'));
  if (route.find("..") != std::string_view::npos ||
      route.find_first_of("%\\") != std::string_view::npos) {
    return false;
  }
  for (std::string_view segment : kSegments) {
    if (!path.starts_with(segment)) continue;
    std::string_view rest = path.substr(segment.size());
    if (rest.empty() || rest[0] == '/' || rest[0] == '?') return true;
  }
  for (std::string_view prefix : kPrefixes) {
    if (path.starts_with(prefix)) return true;
  }
  return false;
}

class Handler final : public content::WebUIMessageHandler {
 public:
  void RegisterMessages() override {
    web_ui()->RegisterMessageCallback(
        "hydraAgentRequest",
        base::BindRepeating(&Handler::Request, base::Unretained(this)));
  }

 private:
  void Request(const base::ListValue& args) {
    if (args.size() != 2 || !args[0].is_string() || !args[1].is_string()) return;
    AllowJavascript();
    auto request = base::JSONReader::ReadDict(args[1].GetString(), base::JSON_PARSE_RFC);
    const std::string* path = request ? request->FindString("path") : nullptr;
    if (!path || !Allowed(*path)) {
      ResolveJavascriptCallback(args[0], base::Value("{\"error\":\"Not available\"}"));
      return;
    }
    auto* owner = GetAgentWorker(Profile::FromWebUI(web_ui()));
    if (!events_) {
      events_ = owner->events.Add(
          base::BindRepeating(&Handler::Event, weak_factory_.GetWeakPtr()));
    }
    owner->worker.AsyncCall(&AgentWorker::Request)
        .WithArgs(args[1].GetString())
        .Then(base::BindOnce(&Handler::Resolve, weak_factory_.GetWeakPtr(),
                             args[0].Clone()));
  }
  // Pages receive only events addressed to them (`{"agentPage…": …}`, see
  // agents/server/agent-page.mjs), not app or layout events.
  void Event(const std::string& event) {
    if (IsJavascriptAllowed() && event.starts_with("{\"agentPage"))
      FireWebUIListener("hydra-agent-page-event", base::Value(event));
  }
  void Resolve(base::Value callback, std::string response) {
    if (IsJavascriptAllowed()) ResolveJavascriptCallback(callback, base::Value(response));
  }
  void OnJavascriptDisallowed() override {
    events_ = {};
    weak_factory_.InvalidateWeakPtrs();
  }
  base::CallbackListSubscription events_;
  base::WeakPtrFactory<Handler> weak_factory_{this};
};
}  // namespace

AgentPageUIConfig::AgentPageUIConfig()
    : DefaultWebUIConfig(content::kChromeUIScheme, kHost) {}

AgentPageUI::AgentPageUI(content::WebUI* web_ui)
    : content::WebUIController(web_ui) {
  web_ui->AddMessageHandler(std::make_unique<Handler>());
  content::WebUIDataSource* source = content::WebUIDataSource::CreateAndAdd(
      web_ui->GetWebContents()->GetBrowserContext(), kHost);
  // Every path (chrome://hydra-agent/<sessionId>) loads the same page.
  source->AddResourcePath("hydra/agent.js", IDR_WEBUI_BROWSER_HYDRA_AGENT_JS);
  source->AddResourcePath("hydra/agent.css", IDR_WEBUI_BROWSER_HYDRA_AGENT_CSS);
  source->SetDefaultResource(IDR_WEBUI_BROWSER_HYDRA_AGENT_HTML);
  // The shared Solid template policy (tools/solid-trusted.mjs).
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::TrustedTypes,
      std::string(webui::kDefaultTrustedTypesPolicies) + " hydra-shell;");
  // Agents show web images in responses with Markdown. WebUI renderers cannot
  // request web URLs, so the page uses chrome://image/?url=..., which fetches
  // through the browser's network stack without cookies and serves a decoded,
  // re-encoded copy from the sandboxed image decoder.
  content::URLDataSource::Add(
      Profile::FromWebUI(web_ui),
      std::make_unique<SanitizedImageSource>(Profile::FromWebUI(web_ui)));
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::ImgSrc,
      "img-src 'self' chrome://resources chrome://image data: blob:;");
  ConfigureAgentPageDevResources(source);
}

AgentPageUI::~AgentPageUI() = default;

}  // namespace hydra

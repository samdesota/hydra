// Copyright 2026 The Hydra Authors
#include "chrome/browser/ui/webui_browser/hydra/external_link_chooser.h"

#include <deque>
#include <memory>
#include <optional>
#include <string>
#include <utility>

#include "base/functional/bind.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/task/single_thread_task_runner.h"
#include "base/supports_user_data.h"
#include "base/uuid.h"
#include "base/values.h"
#include "build/build_config.h"
#include "third_party/skia/include/core/SkColor.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/profiles/keep_alive/profile_keep_alive_types.h"
#include "chrome/browser/profiles/keep_alive/scoped_profile_keep_alive.h"
#include "chrome/browser/sessions/hydra_tab_identity.h"
#include "chrome/browser/sessions/session_service.h"
#include "chrome/browser/sessions/session_service_factory.h"
#include "chrome/browser/ui/browser_window.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/create_browser_window.h"
#include "chrome/browser/ui/browser_window/public/profile_browser_collection.h"
#include "chrome/browser/ui/navigator/browser_navigator.h"
#include "chrome/browser/ui/navigator/browser_navigator_params.h"
#include "chrome/browser/ui/webui_browser/webui_browser_window.h"
#include "components/keep_alive_registry/keep_alive_types.h"
#include "components/keep_alive_registry/scoped_keep_alive.h"
#include "components/sessions/content/session_tab_helper.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_message_handler.h"
#include "ui/base/mojom/window_open_disposition.mojom-shared.h"
#include "ui/gfx/geometry/size.h"
#include "ui/views/controls/webview/webview.h"
#include "ui/views/widget/widget.h"
#include "url/gurl.h"
#include "url/origin.h"

namespace hydra {
#if BUILDFLAG(IS_MAC)
void ApplyChooserMaterial(views::Widget* widget);
#endif
namespace {
constexpr char kChooserKey[] = "hydra.externalLinkChooser";
constexpr char kChooserUrl[] = "chrome://webui-browser/external-link-chooser";
struct Request {
  std::string id;
  GURL url;
  // Unset for trusted OS launches; opaque for untrusted ones.
  std::optional<url::Origin> initiator_origin;
  ExternalLinkOpenedCallback opened;
};

// Profile-owned, with a single standalone frameless widget and FIFO requests.
// A chooser is never a Browser and cannot become a tab insertion destination.
class Chooser final : public base::SupportsUserData::Data {
 public:
  explicit Chooser(Profile* profile) : profile_(profile) {}
  ~Chooser() override {
    DropRequests();
    contents_ = nullptr;
    widget_.reset();
  }
  static Chooser* Get(Profile* profile) {
    auto* chooser = static_cast<Chooser*>(profile->GetUserData(kChooserKey));
    if (!chooser) {
      auto owned = std::make_unique<Chooser>(profile);
      chooser = owned.get();
      profile->SetUserData(kChooserKey, std::move(owned));
    }
    return chooser;
  }
  void Show(const GURL& url, std::optional<url::Origin> initiator_origin,
            ExternalLinkOpenedCallback opened) {
    if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS()) {
      if (opened) std::move(opened).Run(nullptr);
      return;
    }
    if (!widget_ || widget_->IsClosed()) {
      widget_.reset();
      // The profile may outlive its last browser while the chooser is open.
      if (!profile_->IsOffTheRecord()) {
        profile_keep_alive_ = ScopedProfileKeepAlive::TryAcquire(
            profile_, ProfileKeepAliveOrigin::kBrowserWindow);
        if (!profile_keep_alive_) {
          if (opened) std::move(opened).Run(nullptr);
          return;
        }
      }
      keep_alive_ = std::make_unique<ScopedKeepAlive>(
          KeepAliveOrigin::PANEL, KeepAliveRestartOption::DISABLED);
      widget_ = std::make_unique<views::Widget>();
      views::Widget::InitParams params(
          views::Widget::InitParams::CLIENT_OWNS_WIDGET,
          views::Widget::InitParams::TYPE_WINDOW_FRAMELESS);
      params.name = "HydraExternalLinkChooser";
      params.opacity = views::Widget::InitParams::WindowOpacity::kTranslucent;
      params.rounded_corners = gfx::RoundedCornersF(18);
      widget_->Init(std::move(params));
      widget_->MakeCloseSynchronous(base::BindOnce(
          &Chooser::Reset, base::Unretained(this)));
      auto view = std::make_unique<views::WebView>(profile_);
      auto* web_view = view.get();
      widget_->SetContentsView(std::move(view));
      contents_ = web_view->GetWebContents();
      contents_->SetPageBaseBackgroundColor(SK_ColorTRANSPARENT);
      widget_->CenterWindow(gfx::Size(360, 324));
#if BUILDFLAG(IS_MAC)
      ApplyChooserMaterial(widget_.get());
#endif
      web_view->LoadInitialURL(GURL(kChooserUrl));
    }
    requests_.push_back({base::Uuid::GenerateRandomV4().AsLowercaseString(),
                         url, std::move(initiator_origin), std::move(opened)});
    widget_->Show();
    widget_->Activate();
  }
  bool Owns(content::WebContents* contents) const {
    return contents_ == contents && widget_ && !widget_->IsClosed();
  }
  base::Value Current() const {
    if (requests_.empty()) return base::Value();
    const auto& request = requests_.front();
    return base::Value(base::DictValue().Set("id", request.id)
        .Set("url", request.url.spec())
        .Set("remaining", static_cast<int>(requests_.size())));
  }
  bool Finish(const std::string& id, bool open) {
    // A renderer can retry after losing the successful IPC response.
    if (open && id == last_opened_id_) return true;
    if (requests_.empty() || requests_.front().id != id) return false;
    if (open && !Open(requests_.front())) return false;
    if (open) last_opened_id_ = id;
    auto opened = std::move(requests_.front().opened);
    requests_.pop_front();
    // A cancelled clients.openWindow() fails, as a blocked window would.
    if (opened) std::move(opened).Run(nullptr);
    return true;
  }
  bool Close() {
    // A new external click can arrive between the renderer's Get and Close.
    if (!requests_.empty()) return false;
    // Let the WebUI callback return before destroying its WebContents.
    base::SingleThreadTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE, base::BindOnce(&Chooser::CloseIfEmpty, weak_factory_.GetWeakPtr()));
    return true;
  }
 private:
  void CloseIfEmpty() {
    if (widget_ && requests_.empty()) widget_->Close();
  }
  void Reset(views::Widget::ClosedReason reason) {
    contents_ = nullptr;
    DropRequests();
    last_opened_id_.clear();
    widget_.reset();
    profile_keep_alive_.reset();
    keep_alive_.reset();
  }
  // Fails pending clients.openWindow() calls.
  void DropRequests() {
    auto dropped = std::move(requests_);
    requests_.clear();
    for (auto& request : dropped) {
      if (request.opened) std::move(request.opened).Run(nullptr);
    }
  }
  bool Open(Request& request) {
    BrowserWindowInterface* browser = nullptr;
    // WebUIBrowserWindow::IsOnCurrentWorkspace currently returns false, so
    // Chromium's FindTabbedBrowser always misses Hydra windows on macOS.
    ProfileBrowserCollection::GetForProfile(profile_)->ForEach(
        [&](BrowserWindowInterface* candidate) {
          if (!candidate->IsDeleteScheduled() &&
              candidate->GetType() == BrowserWindowInterface::TYPE_NORMAL &&
              WebUIBrowserWindow::FromBrowser(candidate)) {
            browser = candidate;
            return false;
          }
          return true;
        }, BrowserCollection::Order::kActivation);
    if (!browser) {
      if (GetBrowserWindowCreationStatusForProfile(*profile_) !=
          BrowserWindowInterface::CreationStatus::kOk) return false;
      browser = CreateBrowserWindow(BrowserWindowCreateParams(profile_, true));
      if (!browser) return false;
    }
    NavigateParams params(browser, request.url, ui::PAGE_TRANSITION_AUTO_TOPLEVEL);
    params.initiator_origin = request.initiator_origin;
    params.disposition = ui::mojom::WindowOpenDisposition::kNewForegroundTab;
    params.web_app_navigation_data.emplace();
    params.web_app_navigation_data->SetNavigationCapturingForceOff(true);
    Navigate(&params);
    auto* contents = params.navigated_or_inserted_contents.get();
    if (!contents) return false;
    // Navigate and binding run synchronously on the UI thread, before any
    // renderer snapshot can run. The chooser has already persisted this UUID.
    SetTabIdentity(contents, request.id);
    auto* helper = sessions::SessionTabHelper::FromWebContents(contents);
    auto* service = SessionServiceFactory::GetForProfile(profile_);
    if (helper && service) service->AddTabExtraData(
        helper->window_id(), helper->session_id(), kTabIdentityKey, request.id);
    browser->GetWindow()->Show();
    browser->GetWindow()->Activate();
    if (request.opened) std::move(request.opened).Run(contents);
    return true;
  }
  raw_ptr<Profile> profile_;
  std::unique_ptr<ScopedProfileKeepAlive> profile_keep_alive_;
  std::unique_ptr<ScopedKeepAlive> keep_alive_;
  std::unique_ptr<views::Widget> widget_;
  raw_ptr<content::WebContents> contents_ = nullptr;
  std::deque<Request> requests_;
  std::string last_opened_id_;
  base::WeakPtrFactory<Chooser> weak_factory_{this};
};

class Handler final : public content::WebUIMessageHandler {
 public:
  void RegisterMessages() override {
    web_ui()->RegisterMessageCallback("hydraExternalLinkGet", base::BindRepeating(
        &Handler::Get, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraExternalLinkChoose", base::BindRepeating(
        &Handler::Finish, base::Unretained(this), true));
    web_ui()->RegisterMessageCallback("hydraExternalLinkCancel", base::BindRepeating(
        &Handler::Finish, base::Unretained(this), false));
    web_ui()->RegisterMessageCallback("hydraExternalLinkClose", base::BindRepeating(
        &Handler::Close, base::Unretained(this)));
  }
 private:
  Chooser* chooser() {
    auto* result = Chooser::Get(Profile::FromWebUI(web_ui()));
    return result->Owns(web_ui()->GetWebContents()) ? result : nullptr;
  }
  void Get(const base::ListValue& args) {
    if (args.size() != 1 || !args[0].is_string()) return;
    AllowJavascript();
    auto* current = chooser();
    ResolveJavascriptCallback(args[0], current ? current->Current() : base::Value());
  }
  void Finish(bool open, const base::ListValue& args) {
    if (args.size() != 2 || !args[0].is_string() || !args[1].is_string()) return;
    AllowJavascript();
    auto* current = chooser();
    ResolveJavascriptCallback(args[0], base::Value(
        current && current->Finish(args[1].GetString(), open)));
  }
  void Close(const base::ListValue& args) {
    if (args.size() != 1 || !args[0].is_string()) return;
    AllowJavascript();
    auto* current = chooser();
    const bool closed = !current || current->Close();
    ResolveJavascriptCallback(args[0], base::Value(closed));
  }
};
}  // namespace

void ShowExternalLinkChooser(Profile* profile, const GURL& url,
                             bool untrusted_launch) {
  Chooser::Get(profile)->Show(
      url, untrusted_launch ? std::make_optional(url::Origin()) : std::nullopt,
      ExternalLinkOpenedCallback());
}
void ShowExternalLinkChooserForOpenWindow(Profile* profile, const GURL& url,
                                          const url::Origin& initiator_origin,
                                          ExternalLinkOpenedCallback opened) {
  Chooser::Get(profile)->Show(url, initiator_origin, std::move(opened));
}
void InstallExternalLinkHandler(content::WebUI* web_ui) {
  web_ui->AddMessageHandler(std::make_unique<Handler>());
}
}  // namespace hydra

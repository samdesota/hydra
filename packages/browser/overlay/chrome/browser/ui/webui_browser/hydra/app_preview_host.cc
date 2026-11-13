// Copyright 2026 The Hydra Authors
#include "chrome/browser/ui/webui_browser/hydra/app_preview_host.h"

#include <algorithm>
#include <memory>
#include <string>

#include "base/base64.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/functional/callback_helpers.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/scoped_observation.h"
#include "base/supports_user_data.h"
#include "base/task/single_thread_task_runner.h"
#include "base/task/thread_pool.h"
#include "base/timer/timer.h"
#include "base/values.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/profiles/profile_observer.h"
#include "chrome/browser/ui/webui_browser/hydra/agent_worker.h"
#include "chrome/browser/ui/webui_browser/hydra/dev_resources.h"
#include "components/viz/common/frame_sinks/copy_output_result.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/render_widget_host_view.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_contents_observer.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_message_handler.h"
#include "third_party/skia/include/core/SkBitmap.h"
#include "ui/base/page_transition_types.h"
#include "ui/gfx/codec/png_codec.h"
#include "ui/gfx/geometry/rect.h"
#include "url/gurl.h"

namespace hydra {
namespace {
constexpr char kHostKey[] = "hydra.appPreviewHost";
constexpr char kHostUrl[] = "chrome://webui-browser/app-preview-host";
// Previews render inside this fixed surface; the page sizes the app within it.
constexpr int kSurfaceSize = 1600;
// Release the renderer when agents stop previewing.
constexpr base::TimeDelta kIdle = base::Minutes(10);

class Host final : public base::SupportsUserData::Data,
                   public content::WebContentsObserver,
                   public ProfileObserver {
 public:
  explicit Host(Profile* profile) : profile_(profile) {
    profile_observation_.Observe(profile);
  }
  ~Host() override { Reset(); }
  static Host* Get(Profile* profile) {
    auto* host = static_cast<Host*>(profile->GetUserData(kHostKey));
    if (!host) {
      auto owned = std::make_unique<Host>(profile);
      host = owned.get();
      profile->SetUserData(kHostKey, std::move(owned));
    }
    return host;
  }
  void Wake() {
    if (!profile_) return;
    Touch();
    if (contents_) return;
    content::WebContents::CreateParams params(profile_);
    // Never attached to a window or shown. Capturing (without staying hidden)
    // keeps it producing frames and tells the page it is visible, so app
    // timers and animation frames behave as in a card.
    params.initially_hidden = true;
    contents_ = content::WebContents::Create(params);
    Observe(contents_.get());
    contents_->Resize(gfx::Rect(0, 0, kSurfaceSize, kSurfaceSize));
    capture_ = contents_->IncrementCapturerCount(
        gfx::Size(kSurfaceSize, kSurfaceSize), /*stay_hidden=*/false,
        /*stay_awake=*/false, /*is_activity=*/false);
    content::NavigationController::LoadURLParams load{GURL(kHostUrl)};
    load.transition_type = ui::PAGE_TRANSITION_AUTO_TOPLEVEL;
    contents_->GetController().LoadURLWithParams(load);
  }
  bool Owns(content::WebContents* contents) const {
    return contents && contents_.get() == contents;
  }
  void Touch() {
    idle_.Start(FROM_HERE, kIdle, base::BindOnce(&Host::Reset, base::Unretained(this)));
  }
  using CaptureCallback = base::OnceCallback<void(std::string error, std::string png)>;
  void Capture(int width, int height, CaptureCallback callback) {
    Touch();
    auto* view = contents_ ? contents_->GetRenderWidgetHostView() : nullptr;
    if (!view) {
      std::move(callback).Run("The preview renderer has no view", std::string());
      return;
    }
    const gfx::Rect area(0, 0, std::clamp(width, 1, kSurfaceSize),
                         std::clamp(height, 1, kSurfaceSize));
    view->CopyFromSurface(area, gfx::Size(), base::Seconds(10), base::BindOnce(
        [](CaptureCallback callback, const content::CopyFromSurfaceResult& result) {
          if (!result.has_value() || result->bitmap.drawsNothing()) {
            std::move(callback).Run("The preview could not be captured", std::string());
            return;
          }
          base::ThreadPool::PostTaskAndReplyWithResult(
              FROM_HERE, {base::TaskPriority::USER_VISIBLE},
              base::BindOnce([](SkBitmap bitmap) {
                auto png = gfx::PNGCodec::EncodeBGRASkBitmap(bitmap, false);
                return png ? base::Base64Encode(*png) : std::string();
              }, result->bitmap),
              base::BindOnce([](CaptureCallback callback, std::string png) {
                std::move(callback).Run(png.empty() ? "PNG encoding failed" : "", std::move(png));
              }, std::move(callback)));
        }, std::move(callback)));
  }

 private:
  void PrimaryMainFrameRenderProcessGone(base::TerminationStatus status) override {
    // Recreated on the next wake. Never destroy contents inside its own callback.
    base::SingleThreadTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE, base::BindOnce(&Host::Reset, weak_factory_.GetWeakPtr()));
  }
  void OnProfileWillBeDestroyed(Profile* profile) override {
    Reset();
    profile_observation_.Reset();
    profile_ = nullptr;
  }
  void Reset() {
    idle_.Stop();
    capture_.RunAndReset();
    Observe(nullptr);
    contents_.reset();
  }
  raw_ptr<Profile> profile_;
  std::unique_ptr<content::WebContents> contents_;
  base::ScopedClosureRunner capture_;
  base::OneShotTimer idle_;
  base::ScopedObservation<Profile, ProfileObserver> profile_observation_{this};
  base::WeakPtrFactory<Host> weak_factory_{this};
};

class Handler final : public content::WebUIMessageHandler {
 public:
  void RegisterMessages() override {
    // Only the host's own renderer may embed chrome-untrusted app documents.
    if (host()) ConfigureDevRequests(web_ui());
    web_ui()->RegisterMessageCallback("hydraAgentRequest", base::BindRepeating(
        &Handler::AgentRequest, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraPreviewCapture", base::BindRepeating(
        &Handler::Capture, base::Unretained(this)));
  }

 private:
  Host* host() {
    auto* profile = Profile::FromWebUI(web_ui());
    auto* host = static_cast<Host*>(profile->GetUserData(kHostKey));
    return host && host->Owns(web_ui()->GetWebContents()) ? host : nullptr;
  }
  void AgentRequest(const base::ListValue& args) {
    if (args.size() != 2 || !args[0].is_string() || !args[1].is_string()) return;
    AllowJavascript();
    auto* current = host();
    // The preview page reaches only the app service.
    auto request = base::JSONReader::ReadDict(args[1].GetString(), base::JSON_PARSE_RFC);
    const std::string* path = request ? request->FindString("path") : nullptr;
    if (!current || !path || !path->starts_with("/apps/")) {
      ResolveJavascriptCallback(args[0], base::Value("{\"error\":\"Not available\"}"));
      return;
    }
    current->Touch();
    auto* owner = GetAgentWorker(Profile::FromWebUI(web_ui()));
    if (!app_events_) app_events_ = owner->events.Add(base::BindRepeating(
        &Handler::AppEvent, weak_factory_.GetWeakPtr()));
    owner->worker.AsyncCall(&AgentWorker::Request)
        .WithArgs(args[1].GetString())
        .Then(base::BindOnce(&Handler::Resolve, weak_factory_.GetWeakPtr(), args[0].Clone()));
  }
  void AppEvent(const std::string& event) {
    if (IsJavascriptAllowed()) FireWebUIListener("hydra-app-event", event);
  }
  void Resolve(base::Value callback, std::string response) {
    if (IsJavascriptAllowed()) ResolveJavascriptCallback(callback, base::Value(response));
  }
  void Capture(const base::ListValue& args) {
    if (args.size() != 3 || !args[0].is_string() || !args[1].is_int() || !args[2].is_int()) return;
    AllowJavascript();
    auto* current = host();
    if (!current) {
      RejectJavascriptCallback(args[0], base::Value("Not available"));
      return;
    }
    current->Capture(args[1].GetInt(), args[2].GetInt(), base::BindOnce(
        [](base::WeakPtr<Handler> self, base::Value callback, std::string error, std::string png) {
          if (!self || !self->IsJavascriptAllowed()) return;
          if (!error.empty()) self->RejectJavascriptCallback(callback, base::Value(error));
          else self->ResolveJavascriptCallback(callback, base::Value(std::move(png)));
        }, weak_factory_.GetWeakPtr(), args[0].Clone()));
  }
  void OnJavascriptDisallowed() override {
    app_events_ = {};
    weak_factory_.InvalidateWeakPtrs();
  }
  base::CallbackListSubscription app_events_;
  base::WeakPtrFactory<Handler> weak_factory_{this};
};
}  // namespace

void WakeAppPreviewHost(Profile* profile) {
  Host::Get(profile)->Wake();
}
void InstallAppPreviewHandler(content::WebUI* web_ui) {
  web_ui->AddMessageHandler(std::make_unique<Handler>());
}
}  // namespace hydra

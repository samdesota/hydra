// Copyright 2026 The Hydra Authors
#include <algorithm>
#include "chrome/browser/ui/webui_browser/hydra/workspace_handler.h"
#include "chrome/browser/ui/webui_browser/hydra/launcher_handler.h"
#include "chrome/browser/ui/webui_browser/hydra/shortcut_registry.h"
#include "chrome/browser/ui/webui_browser/hydra/updater.h"
#include "chrome/browser/ui/webui_browser/hydra/window_controls.h"
#include "chrome/browser/ui/webui_browser/hydra/agent_worker.h"
#include "chrome/browser/ui/webui_browser/hydra/buildflags.h"
#include "chrome/browser/ui/webui_browser/hydra/app_preview_host.h"
#include "base/memory/weak_ptr.h"
#include "chrome/browser/ui/webui_browser/hydra/whiteboard_links.h"
#include "chrome/browser/media/hydra_autoplay.h"
#include "content/public/browser/navigation_controller.h"
#include "ui/display/screen.h"
#include "chrome/browser/ui/webui_browser/hydra/dev_resources.h"

#include "base/functional/bind.h"
#include <sys/socket.h>
#include <unistd.h>
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/memory/ref_counted.h"
#include "base/posix/eintr_wrapper.h"
#include "base/task/bind_post_task.h"
#include "content/public/browser/devtools_agent_host.h"
#include "base/command_line.h"
#include "base/files/file_util.h"
#include "base/strings/string_util.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "chrome/browser/ui/webui_browser/hydra/external_link_chooser.h"
#if BUILDFLAG(HYDRA_DEV_UI)
#include <optional>
#include <vector>
#include "base/functional/callback_helpers.h"
#include "content/public/browser/notification_database_data.h"
#include "content/public/browser/notification_event_dispatcher.h"
#include "content/public/browser/platform_notification_context.h"
#include "content/public/browser/storage_partition.h"
#endif
#include "base/memory/raw_ptr.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/stringprintf.h"
#include "base/strings/utf_string_conversions.h"
#include "base/values.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/sessions/hydra_tab_identity.h"
#include "chrome/browser/sessions/session_service.h"
#include "chrome/browser/sessions/session_service_factory.h"
#include "chrome/browser/ui/browser_window.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/global_browser_collection.h"
#include "chrome/browser/ui/tabs/tab_enums.h"
#include "chrome/browser/ui/tabs/tab_model.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "components/sessions/content/session_tab_helper.h"
#include "components/browser_apis/tab_strip/types/node_id.h"
#include "components/favicon/content/content_favicon_driver.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_message_handler.h"
#include "ui/base/webui/web_ui_util.h"
#include "ui/gfx/image/image.h"

namespace hydra {
AgentWorker::AgentWorker(base::FilePath profile,
                         base::RepeatingCallback<void(std::string)> event,
                         base::RepeatingCallback<void(base::ScopedFD)> devtools)
    : profile_(std::move(profile)), event_(std::move(event)), devtools_(std::move(devtools)) {}
AgentWorker::~AgentWorker() { Stop(); }
AgentWorkerOwner::AgentWorkerOwner(Profile* profile) : profile_(profile) {
  worker = base::SequenceBound<AgentWorker>(
      base::ThreadPool::CreateSequencedTaskRunner(
          {base::MayBlock(), base::WithBaseSyncPrimitives(),
           base::TaskShutdownBehavior::BLOCK_SHUTDOWN}),
      profile->GetPath(), base::BindPostTaskToCurrentDefault(base::BindRepeating(
          [](base::WeakPtr<AgentWorkerOwner> owner, std::string event) {
            if (!owner) return;
            // The worker asks for its hidden app preview renderer.
            if (event.find("\"previewHost\"") != std::string::npos)
              WakeAppPreviewHost(owner->profile_);
            owner->events.Notify(event);
          }, weak_factory_.GetWeakPtr())),
      base::BindPostTaskToCurrentDefault(base::BindRepeating(
          [](base::WeakPtr<AgentWorkerOwner> owner, base::ScopedFD socket) {
            if (owner) owner->devtools_ = std::make_unique<AgentDevTools>(std::move(socket));
          }, weak_factory_.GetWeakPtr())));
}
AgentWorkerOwner::~AgentWorkerOwner() = default;

class AgentDevToolsChannel : public base::RefCountedThreadSafe<AgentDevToolsChannel> {
 public:
  explicit AgentDevToolsChannel(base::ScopedFD value);
  base::ScopedFD fd;
 private:
  friend class base::RefCountedThreadSafe<AgentDevToolsChannel>;
  ~AgentDevToolsChannel();
};
AgentDevToolsChannel::AgentDevToolsChannel(base::ScopedFD value) : fd(std::move(value)) {}
AgentDevToolsChannel::~AgentDevToolsChannel() = default;
namespace {
void ReadDevTools(scoped_refptr<AgentDevToolsChannel> channel,
                  base::RepeatingCallback<void(std::optional<std::string>)> receive) {
  std::string pending;
  char buffer[16384];
  while (true) {
    const ssize_t count = HANDLE_EINTR(read(channel->fd.get(), buffer, sizeof(buffer)));
    if (count <= 0) break;
    pending.append(buffer, count);
    size_t end;
    while ((end = pending.find('\0')) != std::string::npos) {
      receive.Run(pending.substr(0, end));
      pending.erase(0, end + 1);
    }
    if (pending.size() > 64 * 1024 * 1024) break;
  }
  receive.Run(std::nullopt);
}
void WriteDevTools(scoped_refptr<AgentDevToolsChannel> channel, std::string message) {
  message.push_back('\0');
  size_t offset = 0;
  while (offset < message.size()) {
    const std::string_view rest = std::string_view(message).substr(offset);
    const ssize_t count = HANDLE_EINTR(write(channel->fd.get(), rest.data(), rest.size()));
    if (count <= 0) return;
    offset += count;
  }
}
}  // namespace
AgentDevTools::AgentDevTools(base::ScopedFD socket)
    : channel_(base::MakeRefCounted<AgentDevToolsChannel>(std::move(socket))),
      writer_(base::ThreadPool::CreateSequencedTaskRunner(
          {base::MayBlock(), base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN})) {
  host_ = content::DevToolsAgentHost::CreateForBrowser(
      nullptr, content::DevToolsAgentHost::CreateServerSocketCallback());
  host_->AttachClient(this);
  base::ThreadPool::PostTask(FROM_HERE,
      {base::MayBlock(), base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&ReadDevTools, channel_, base::BindPostTaskToCurrentDefault(
          base::BindRepeating(&AgentDevTools::Receive, weak_factory_.GetWeakPtr()))));
}
AgentDevTools::~AgentDevTools() {
  if (host_) host_->DetachClient(this);
  // Unblocks the reader; the descriptor closes once both tasks release it.
  shutdown(channel_->fd.get(), SHUT_RDWR);
}
void AgentDevTools::DispatchProtocolMessage(content::DevToolsAgentHost*,
                                            base::span<const uint8_t> message) {
  Send(std::string(message.begin(), message.end()));
}
void AgentDevTools::AgentHostClosed(content::DevToolsAgentHost*) { host_ = nullptr; }
void AgentDevTools::Send(std::string message) {
  writer_->PostTask(FROM_HERE, base::BindOnce(&WriteDevTools, channel_, std::move(message)));
}
void AgentDevTools::Receive(std::optional<std::string> message) {
  if (!message) {
    // The worker exited; drop the browser session until it restarts.
    if (host_) host_->DetachClient(this);
    host_ = nullptr;
    return;
  }
  std::optional<base::DictValue> value = base::JSONReader::ReadDict(*message, base::JSON_PARSE_RFC);
  const std::string* method = value ? value->FindString("method") : nullptr;
  if (value && method && *method == "Hydra.listTabs" && !value->Find("sessionId")) {
    base::ListValue tabs;
    for (const auto& host : content::DevToolsAgentHost::GetOrCreateAll()) {
      auto* contents = host->GetType() == content::DevToolsAgentHost::kTypePage ? host->GetWebContents() : nullptr;
      if (!contents) continue;
      const std::string tab = GetTabIdentity(contents);
      // Only the primary main frame's page target represents the tab.
      if (tab.empty() || content::DevToolsAgentHost::GetOrCreateFor(contents) != host) continue;
      tabs.Append(base::DictValue().Set("tabId", tab).Set("targetId", host->GetId()));
    }
    base::DictValue response;
    if (const base::Value* id = value->Find("id")) response.Set("id", id->Clone());
    response.Set("result", base::DictValue().Set("tabs", std::move(tabs)));
    Send(base::WriteJson(response).value_or("{}"));
    return;
  }
  if (host_) host_->DispatchProtocolMessage(this, base::as_byte_span(*message));
}
namespace {
// Uploads are staged for the agent worker, which imports them into the board's
// file store. Keep in sync with packages/whiteboard/server/store.ts.
constexpr int64_t kMaxStagedBytes = 512LL * 1024 * 1024;
constexpr size_t kMaxStagePiece = 8 * 1024 * 1024;
base::FilePath WhiteboardDirectory(Profile* profile) {
  return profile->GetPath().AppendASCII("Agents").AppendASCII("whiteboards");
}
bool IsSha256(const std::string& value) {
  return value.size() == 64 && std::all_of(value.begin(), value.end(), [](char c) {
    return base::IsAsciiDigit(c) || (c >= 'a' && c <= 'f');
  });
}
bool AppendStaged(base::FilePath file, int64_t offset, std::vector<uint8_t> bytes) {
  if (!base::CreateDirectory(file.DirName())) return false;
  if (offset == 0) return base::WriteFile(file, bytes);
  const std::optional<int64_t> size = base::GetFileSize(file);
  if (!size || *size != offset ||
      offset + static_cast<int64_t>(bytes.size()) > kMaxStagedBytes) return false;
  return base::AppendToFile(file, bytes);
}
// Match the tab service's JS string representation (handle:type).
std::string TabId(tabs::TabInterface* tab) {
  return base::NumberToString(tab->GetHandle().raw_value()) + ":" +
         base::NumberToString(static_cast<int>(tabs_api::NodeId::Type::kContent));
}
class WorkspaceHandler final : public content::WebUIMessageHandler {
 public:
  explicit WorkspaceHandler(BrowserWindowInterface* browser)
      : browser_(browser), board_file_urls_(browser->GetProfile()) {}
  void RegisterMessages() override {
    ConfigureDevRequests(web_ui());
    web_ui()->RegisterMessageCallback("hydraWhiteboardLinks", base::BindRepeating(
        &WorkspaceHandler::SetWhiteboardLinks, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraBlockAutoplay", base::BindRepeating(
        &WorkspaceHandler::BlockTabAutoplay, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraAgentRequest", base::BindRepeating(
        &WorkspaceHandler::AgentRequest, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraBoardFileUrl", base::BindRepeating(
        &WorkspaceHandler::BoardFileUrl, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraReleaseBoardFileUrl", base::BindRepeating(
        &WorkspaceHandler::ReleaseBoardFileUrl, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraStageFile", base::BindRepeating(
        &WorkspaceHandler::StageFile, base::Unretained(this)));
#if BUILDFLAG(HYDRA_DEV_UI)
    if (base::CommandLine::ForCurrentProcess()->HasSwitch("hydra-ui-dir")) {
      web_ui()->RegisterMessageCallback("hydraTestExternalLink", base::BindRepeating(
          &WorkspaceHandler::TestExternalLink, base::Unretained(this)));
      web_ui()->RegisterMessageCallback("hydraTestNotificationClick", base::BindRepeating(
          &WorkspaceHandler::TestNotificationClick, base::Unretained(this)));
    }
#endif
    web_ui()->RegisterMessageCallback("hydraNativeTabs", base::BindRepeating(
        &WorkspaceHandler::Snapshot, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraBindTab", base::BindRepeating(
        &WorkspaceHandler::Bind, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraActivateTab", base::BindRepeating(
        &WorkspaceHandler::Activate, base::Unretained(this)));
    web_ui()->RegisterMessageCallback("hydraMoveTabHere", base::BindRepeating(
        &WorkspaceHandler::MoveHere, base::Unretained(this)));
  }
 private:
  void SetWhiteboardLinks(const base::ListValue& args) {
    if (args.size() != 3 || !args[0].is_string() || !args[1].is_string() ||
        !args[2].is_bool()) return;
    AllowJavascript();
    bool found = false;
    EachTab([&](BrowserWindowInterface* window, TabStripModel* model, int index) {
      auto* tab = model->GetTabAtIndex(index);
      if (window != browser_ || TabId(tab) != args[1].GetString()) return;
      found = true;
      auto* contents = tab->GetContents();
      if (!args[2].GetBool()) {contents->RemoveUserData(kWhiteboardLinksKey); return;}
      contents->SetUserData(kWhiteboardLinksKey, std::make_unique<WhiteboardLinks>(
          base::BindRepeating([](base::WeakPtr<WorkspaceHandler> self,
                                std::string id, const GURL& url) {
            return self && self->ShowWhiteboardLink(id, url);
          }, weak_factory_.GetWeakPtr(), TabId(tab))));
    });
    ResolveJavascriptCallback(args[0], base::Value(found));
  }
  // [callback, tabId, url]: media in this tab starts only from a user gesture
  // (hydra_autoplay.h). A nonempty `url` then replaces the blank page the tab
  // was created with, so the first real document already has the policy. A
  // page that loaded before it was blocked (restored after a restart) reloads
  // once to apply it.
  void BlockTabAutoplay(const base::ListValue& args) {
    if (args.size() != 3 || !args[0].is_string() || !args[1].is_string() ||
        !args[2].is_string()) return;
    AllowJavascript();
    const GURL url(args[2].GetString());
    if (!args[2].GetString().empty() && !url.is_valid()) {
      RejectJavascriptCallback(args[0], base::Value("Invalid URL"));
      return;
    }
    bool found = false;
    EachTab([&](BrowserWindowInterface* window, TabStripModel* model, int index) {
      auto* tab = model->GetTabAtIndex(index);
      if (found || window != browser_ || TabId(tab) != args[1].GetString()) return;
      found = true;
      auto* contents = tab->GetContents();
      auto& controller = contents->GetController();
      const bool changed = hydra::BlockAutoplay(contents);
      if (url.is_valid()) {
        content::NavigationController::LoadURLParams params(url);
        params.transition_type = ui::PAGE_TRANSITION_AUTO_TOPLEVEL;
        params.should_replace_current_entry = true;
        controller.LoadURLWithParams(params);
      } else if (changed && !controller.NeedsReload() &&
                 contents->GetLastCommittedURL().SchemeIsHTTPOrHTTPS()) {
        controller.Reload(content::ReloadType::NORMAL, false);
      }
    });
    ResolveJavascriptCallback(args[0], base::Value(found));
  }
  bool ShowWhiteboardLink(const std::string& id, const GURL& url) {
    if (!IsJavascriptAllowed()) return false;
    const auto cursor = display::Screen::Get()->GetCursorScreenPoint();
    const auto bounds = web_ui()->GetWebContents()->GetContainerBounds();
    FireWebUIListener("hydra-whiteboard-link", base::DictValue()
        .Set("id", id).Set("url", url.spec())
        .Set("x", cursor.x() - bounds.x()).Set("y", cursor.y() - bounds.y()));
    return true;
  }
  base::CallbackListSubscription app_events_;
  void AgentRequest(const base::ListValue& args) {
    if (args.size() != 2 || !args[0].is_string() || !args[1].is_string()) return;
    AllowJavascript();
    auto* owner = GetAgentWorker(browser_->GetProfile());
    if (!app_events_) app_events_ = owner->events.Add(base::BindRepeating(
        &WorkspaceHandler::AppEvent, weak_factory_.GetWeakPtr()));
    owner->worker.AsyncCall(&AgentWorker::Request)
        .WithArgs(args[1].GetString())
        .Then(base::BindOnce(&WorkspaceHandler::AgentResponse,
                            weak_factory_.GetWeakPtr(), args[0].GetString()));
  }
  // [callback, boardId, sha256, byteSize] -> a capability URL for byte ranges.
  // It works until released, or until this shell document goes away.
  void BoardFileUrl(const base::ListValue& args) {
    if (args.size() != 4 || !args[0].is_string()) return;
    AllowJavascript();
    if (!args[1].is_string() || !args[2].is_string() || (!args[3].is_double() && !args[3].is_int()) ||
        !base::Uuid::ParseLowercase(args[1].GetString()).is_valid() ||
        !IsSha256(args[2].GetString()) || args[3].GetDouble() < 1 ||
        args[3].GetDouble() > static_cast<double>(kMaxStagedBytes)) {
      RejectJavascriptCallback(args[0], base::Value("Invalid board file"));
      return;
    }
    const base::FilePath file = WhiteboardDirectory(browser_->GetProfile())
        .AppendASCII("files").AppendASCII(args[1].GetString())
        .AppendASCII(args[2].GetString());
    ResolveJavascriptCallback(args[0], base::Value(board_file_urls_.Issue(
        file, static_cast<int64_t>(args[3].GetDouble()))));
  }
  // [callback, url]: its reader is gone.
  void ReleaseBoardFileUrl(const base::ListValue& args) {
    if (args.size() != 2 || !args[0].is_string() || !args[1].is_string()) return;
    AllowJavascript();
    board_file_urls_.Release(args[1].GetString());
    ResolveJavascriptCallback(args[0], base::Value(true));
  }
  // [callback, uploadId, offset, ArrayBuffer]: pieces arrive in order and are
  // appended to `<whiteboards>/staging/<uploadId>` as raw bytes.
  void StageFile(const base::ListValue& args) {
    if (args.size() != 4 || !args[0].is_string()) return;
    AllowJavascript();
    if (!args[1].is_string() || !base::Uuid::ParseLowercase(args[1].GetString()).is_valid() ||
        (!args[2].is_double() && !args[2].is_int()) || args[2].GetDouble() < 0 ||
        !args[3].is_blob() || args[3].GetBlob().empty() ||
        args[3].GetBlob().size() > kMaxStagePiece) {
      RejectJavascriptCallback(args[0], base::Value("Invalid upload piece"));
      return;
    }
    const base::FilePath file = WhiteboardDirectory(browser_->GetProfile())
        .AppendASCII("staging").AppendASCII(args[1].GetString());
    staging_->PostTaskAndReplyWithResult(FROM_HERE,
        base::BindOnce(&AppendStaged, file, static_cast<int64_t>(args[2].GetDouble()),
                       args[3].GetBlob()),
        base::BindOnce(&WorkspaceHandler::Staged, weak_factory_.GetWeakPtr(),
                       args[0].GetString()));
  }
  void Staged(std::string callback, bool ok) {
    if (!IsJavascriptAllowed()) return;
    if (ok) ResolveJavascriptCallback(base::Value(callback), base::Value(true));
    else RejectJavascriptCallback(base::Value(callback), base::Value("Could not stage the upload"));
  }
  scoped_refptr<base::SequencedTaskRunner> staging_ =
      base::ThreadPool::CreateSequencedTaskRunner(
          {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
           base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN});
  void AppEvent(const std::string& event) {
    if (IsJavascriptAllowed()) FireWebUIListener("hydra-app-event", event);
  }
  void AgentResponse(std::string callback, std::string response) {
    if (IsJavascriptAllowed()) ResolveJavascriptCallback(base::Value(callback), base::Value(response));
  }
  // The shell document unloaded or its renderer died.
  void OnJavascriptDisallowed() override {
    app_events_ = {};
    board_file_urls_.RevokeAll();
    weak_factory_.InvalidateWeakPtrs();
  }
#if BUILDFLAG(HYDRA_DEV_UI)
  void TestExternalLink(const base::ListValue& args) {
    if (args.size() != 2 || !args[0].is_string() || !args[1].is_string()) return;
    AllowJavascript();
    const GURL url(args[1].GetString());
    if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS()) {
      RejectJavascriptCallback(args[0], base::Value("Expected an HTTP(S) link"));
      return;
    }
    ShowExternalLinkChooser(browser_->GetProfile(), url, false);
    ResolveJavascriptCallback(args[0], base::Value(true));
  }
  // Clicks every stored notification of one service worker registration, as
  // the OS notification click handler does. Resolves with the click count once
  // dispatched, without waiting for the worker's notificationclick handler.
  void TestNotificationClick(const base::ListValue& args) {
    int64_t registration_id = 0;
    if (args.size() != 3 || !args[0].is_string() || !args[1].is_string() ||
        !args[2].is_string() ||
        !base::StringToInt64(args[2].GetString(), &registration_id)) return;
    AllowJavascript();
    const GURL origin = GURL(args[1].GetString()).DeprecatedGetOriginAsURL();
    if (!origin.SchemeIsHTTPOrHTTPS()) {
      RejectJavascriptCallback(args[0], base::Value("Expected an HTTP(S) origin"));
      return;
    }
    browser_->GetProfile()->GetDefaultStoragePartition()
        ->GetPlatformNotificationContext()
        ->ReadAllNotificationDataForServiceWorkerRegistration(
            origin, registration_id, base::BindOnce(
                &WorkspaceHandler::ClickNotifications, weak_factory_.GetWeakPtr(),
                args[0].GetString(), origin));
  }
  void ClickNotifications(std::string callback, GURL origin, bool success,
                          const std::vector<content::NotificationDatabaseData>& data) {
    if (!success) {
      RejectJavascriptCallback(base::Value(callback), base::Value("Notification read failed"));
      return;
    }
    for (const auto& notification : data) {
      content::NotificationEventDispatcher::GetInstance()->DispatchNotificationClickEvent(
          browser_->GetProfile(), notification.notification_id, origin, std::nullopt,
          std::nullopt, base::DoNothing());
    }
    ResolveJavascriptCallback(base::Value(callback),
                              base::Value(static_cast<int>(data.size())));
  }
#endif
  void Save(content::WebContents* contents) {
    auto* helper = sessions::SessionTabHelper::FromWebContents(contents);
    auto* service = SessionServiceFactory::GetForProfile(browser_->GetProfile());
    if (helper && service) {
      service->AddTabExtraData(helper->window_id(), helper->session_id(),
                              kTabIdentityKey, EnsureTabIdentity(contents));
    }
  }
  template <typename F> void EachTab(F action) {
    GlobalBrowserCollection::GetInstance()->ForEach([&](BrowserWindowInterface* window) {
      if (window->GetProfile() != browser_->GetProfile()) return true;
      auto* model = window->GetTabStripModel();
      for (int i = 0; i < model->count(); ++i) action(window, model, i);
      return true;
    });
  }
  void Snapshot(const base::ListValue& args) {
    if (args.size() != 1 || !args[0].is_string()) return;
    AllowJavascript();
    base::ListValue rows;
    EachTab([&](BrowserWindowInterface* window, TabStripModel* model, int index) {
      auto* tab = model->GetTabAtIndex(index);
      auto* contents = tab->GetContents();
      auto* favicon = favicon::ContentFaviconDriver::FromWebContents(contents);
      const bool favicon_valid = favicon && favicon->FaviconIsValid();
      const gfx::Image icon = favicon_valid ? favicon->GetFavicon() : gfx::Image();
      if (GetTabIdentity(contents).empty()) Save(contents);
      // Read the rendered page background, not its optional branding/theme color.
      // A transparent or unknown background should retain the shell fallback.
      const auto background = contents->GetBackgroundColor();
      const std::string background_color =
          background && SkColorGetA(*background) == SK_AlphaOPAQUE
              ? base::StringPrintf("#%02x%02x%02x", SkColorGetR(*background),
                                   SkColorGetG(*background), SkColorGetB(*background))
              : std::string();
      rows.Append(base::DictValue()
          .Set("id", EnsureTabIdentity(contents))
          .Set("nativeId", TabId(tab))
          .Set("sourceTabId", GetTabSource(contents))
          .Set("whiteboardLinks", true)
          .Set("local", window == browser_)
          .Set("active", model->active_index() == index)
          .Set("url", contents->GetLastCommittedURL().spec())
          .Set("backgroundColor", background_color)
          .Set("faviconValid", favicon_valid && !icon.IsEmpty())
          .Set("faviconUrl", icon.IsEmpty() ? std::string() :
               webui::GetBitmapDataUrl(*icon.ToSkBitmap()))
          .Set("title", base::UTF16ToUTF8(contents->GetTitle())));
    });
    ResolveJavascriptCallback(args[0], rows);
  }
  void Bind(const base::ListValue& args) {
    if (args.size() != 3 || !args[0].is_string() || !args[1].is_string() ||
        !args[2].is_string()) return;
    AllowJavascript();
    const auto& id = args[2].GetString();
    if (!base::Uuid::ParseLowercase(id).is_valid()) {
      RejectJavascriptCallback(args[0], base::Value("Invalid Hydra tab UUID"));
      return;
    }
    content::WebContents* target = nullptr;
    bool duplicate = false;
    EachTab([&](BrowserWindowInterface* window, TabStripModel* model, int index) {
      auto* tab = model->GetTabAtIndex(index);
      if (window == browser_ && TabId(tab) == args[1].GetString())
        target = tab->GetContents();
      else if (GetTabIdentity(tab->GetContents()) == id) duplicate = true;
    });
    if (!target || duplicate) {
      RejectJavascriptCallback(args[0], base::Value("Missing tab or duplicate Hydra identity"));
      return;
    }
    SetTabIdentity(target, id);
    Save(target);
    ResolveJavascriptCallback(args[0], base::Value(true));
  }
  void Activate(const base::ListValue& args) {
    if (args.size() != 2 || !args[0].is_string() || !args[1].is_string()) return;
    AllowJavascript();
    bool found = false;
    EachTab([&](BrowserWindowInterface* window, TabStripModel* model, int index) {
      if (GetTabIdentity(model->GetWebContentsAt(index)) != args[1].GetString()) return;
      model->ActivateTabAt(index);
      window->GetWindow()->Activate();
      found = true;
    });
    ResolveJavascriptCallback(args[0], base::Value(found));
  }
  // Moves the live tab with this Hydra identity from another window of the
  // profile into this one, keeping its page state. It is appended without
  // activation; the shell decides what to show. Resolves the tab's id here.
  void MoveHere(const base::ListValue& args) {
    if (args.size() != 2 || !args[0].is_string() || !args[1].is_string()) return;
    AllowJavascript();
    const std::string& id = args[1].GetString();
    BrowserWindowInterface* source = nullptr;
    int index = -1;
    std::string local;
    EachTab([&](BrowserWindowInterface* window, TabStripModel* model, int i) {
      if (GetTabIdentity(model->GetWebContentsAt(i)) != id) return;
      if (window == browser_) {local = TabId(model->GetTabAtIndex(i)); return;}
      source = window; index = i;
    });
    if (!local.empty()) {ResolveJavascriptCallback(args[0], base::Value(local)); return;}
    if (!source) {
      RejectJavascriptCallback(args[0], base::Value("Tab is not open in another window"));
      return;
    }
    std::unique_ptr<tabs::TabModel> tab =
        source->GetTabStripModel()->DetachTabAtForInsertion(index);
    TabStripModel* target = browser_->GetTabStripModel();
    const int inserted = target->InsertDetachedTabAt(target->count(), std::move(tab),
                                                     AddTabTypes::ADD_NONE);
    auto* moved = target->GetTabAtIndex(inserted);
    Save(moved->GetContents());
    ResolveJavascriptCallback(args[0], base::Value(TabId(moved)));
  }
  raw_ptr<BrowserWindowInterface> browser_;
  BoardFileUrls board_file_urls_;
  base::WeakPtrFactory<WorkspaceHandler> weak_factory_{this};
};
}  // namespace
void InstallWorkspaceHandler(content::WebUI* web_ui, BrowserWindowInterface* browser) {
  web_ui->AddMessageHandler(std::make_unique<WorkspaceHandler>(browser));
  InstallLauncherHandler(web_ui, browser->GetProfile());
  InstallShortcutHandler(web_ui);
  InstallWindowControlsHandler(web_ui);
  InstallUpdaterHandler(web_ui);
}
}  // namespace hydra

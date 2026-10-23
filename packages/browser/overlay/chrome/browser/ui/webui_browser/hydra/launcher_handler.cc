// Copyright 2026 The Hydra Authors
#include "chrome/browser/ui/webui_browser/hydra/launcher_handler.h"

#include "base/functional/bind.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/cancelable_task_tracker.h"
#include "chrome/browser/bookmarks/bookmark_model_factory.h"
#include "chrome/browser/history/history_service_factory.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/search_engines/template_url_service_factory.h"
#include "components/bookmarks/browser/bookmark_model.h"
#include "components/bookmarks/browser/bookmark_node.h"
#include "components/bookmarks/browser/bookmark_utils.h"
#include "components/bookmarks/browser/titled_url_match.h"
#include "components/bookmarks/browser/titled_url_node.h"
#include "components/history/core/browser/history_service.h"
#include "components/history/core/browser/history_types.h"
#include "components/keyed_service/core/service_access_type.h"
#include "components/query_parser/query_parser.h"
#include "components/search_engines/template_url.h"
#include "components/search_engines/template_url_service.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_message_handler.h"

namespace hydra {
namespace {
// Search stays inside the profile. Only bounded suggestion data crosses into
// the trusted shell; search terms aren't sent to a remote suggestion service.
class LauncherHandler final : public content::WebUIMessageHandler {
 public:
  explicit LauncherHandler(Profile* profile) : profile_(profile) {}
  void RegisterMessages() override {
    web_ui()->RegisterMessageCallback("hydraLauncherSearch", base::BindRepeating(
        &LauncherHandler::Search, base::Unretained(this)));
  }
 private:
  static void Append(base::ListValue& rows, const char* kind,
                     const std::u16string& title, const GURL& url) {
    if (!url.is_valid() || !(url.SchemeIsHTTPOrHTTPS() ||
        url.SchemeIs("chrome") || url.SchemeIs("chrome-extension"))) return;
    rows.Append(base::DictValue().Set("kind", kind)
        .Set("title", title.empty() ? url.spec() : base::UTF16ToUTF8(title))
        .Set("url", url.spec()));
  }
  void Search(const base::ListValue& args) {
    if (args.size() != 2 || !args[0].is_string() || !args[1].is_string()) return;
    AllowJavascript();
    if (args[1].GetString().size() > 32768) {
      RejectJavascriptCallback(args[0], base::Value("Search text is too long"));
      return;
    }
    const auto query = base::UTF8ToUTF16(args[1].GetString());
    base::ListValue rows;
    auto* bookmarks = BookmarkModelFactory::GetForBrowserContext(profile_);
    if (bookmarks && bookmarks->loaded()) {
      if (query.empty()) {
        std::vector<const bookmarks::BookmarkNode*> nodes;
        bookmarks::GetMostRecentlyAddedEntries(bookmarks, 5, &nodes);
        for (const auto* node : nodes) Append(rows, "bookmark", node->GetTitle(), node->url());
      } else {
        for (const auto& match : bookmarks->GetBookmarksMatching(
                 query, 5, query_parser::MatchingAlgorithm::ALWAYS_PREFIX_SEARCH)) {
          Append(rows, "bookmark", match.node->GetTitledUrlNodeTitle(),
                 match.node->GetTitledUrlNodeUrl());
        }
      }
    }
    base::ListValue search;
    auto* engine = TemplateURLServiceFactory::GetForProfile(profile_);
    if (!query.empty() && engine && engine->GetDefaultSearchProvider()) {
      Append(search, "search", u"Search " + engine->GetDefaultSearchProvider()->short_name() + u": " + query,
             engine->GenerateSearchURLForDefaultSearchProvider(query));
    }
    // Incognito must never expose the regular profile's recent history.
    auto* history = profile_->IsOffTheRecord() ? nullptr :
        HistoryServiceFactory::GetForProfile(profile_, ServiceAccessType::IMPLICIT_ACCESS);
    if (!history) {Reply(args[0].GetString(), std::move(rows), std::move(search), history::QueryResults()); return;}
    history::QueryOptions options;
    options.max_count = 8;
    options.matching_algorithm = query_parser::MatchingAlgorithm::ALWAYS_PREFIX_SEARCH;
    history->QueryHistory(query, options,
        base::BindOnce(&LauncherHandler::Reply, weak_factory_.GetWeakPtr(),
                       args[0].GetString(), std::move(rows), std::move(search)), &tracker_);
  }
  void Reply(std::string callback, base::ListValue rows,
             base::ListValue search, history::QueryResults history) {
    if (!IsJavascriptAllowed()) return;
    for (const auto& row : history) Append(rows, "history", row.title(), row.url());
    for (auto& row : search) rows.Append(std::move(row));
    ResolveJavascriptCallback(base::Value(callback), rows);
  }
  void OnJavascriptDisallowed() override {
    tracker_.TryCancelAll();
    weak_factory_.InvalidateWeakPtrs();
  }
  raw_ptr<Profile> profile_;
  base::CancelableTaskTracker tracker_;
  base::WeakPtrFactory<LauncherHandler> weak_factory_{this};
};
}  // namespace
void InstallLauncherHandler(content::WebUI* web_ui, Profile* profile) {
  web_ui->AddMessageHandler(std::make_unique<LauncherHandler>(profile));
}
}  // namespace hydra

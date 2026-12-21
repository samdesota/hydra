// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/ui/webui_browser/hydra/dev_resources.h"

#include <algorithm>
#include <deque>
#include <optional>
#include <string>
#include <map>
#include <memory>
#include <utility>
#include <vector>

#include "base/command_line.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/logging.h"
#include "base/files/file.h"
#include "base/memory/ref_counted_memory.h"
#include "base/no_destructor.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_split.h"
#include "base/synchronization/lock.h"
#include "base/uuid.h"
#include "base/strings/escape.h"
#include "base/task/thread_pool.h"
#include "chrome/browser/ui/webui_browser/hydra/buildflags.h"
#include "content/public/browser/url_data_source.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_data_source.h"
#include "services/network/public/mojom/content_security_policy.mojom.h"
#include "url/gurl.h"

namespace hydra {
namespace {
// No Mojo bindings, profile data, filesystem access, or network proxy. Code is
// supplied in the URL by the shell and served only on the untrusted scheme.
// Whiteboard code cards stay offline. Installed apps get an ordinary web page's
// network policy; the opaque-origin sandbox still withholds cookies and storage.
// The PDF reader is offline except for byte ranges of board files it was given.
enum class DocumentKind { kOffline, kWeb, kPdf };
class UntrustedDocumentSource : public content::URLDataSource {
 public:
  UntrustedDocumentSource(std::string host, DocumentKind kind)
      : host_(std::move(host)), kind_(kind), web_network_(kind == DocumentKind::kWeb) {}
  std::string GetSource() override {
    return "chrome-untrusted://" + host_ + "/";
  }
  std::string GetMimeType(const GURL& url) override { return "text/html"; }
  bool AllowCaching() override { return false; }
  bool ShouldDenyXFrameOptions() override { return false; }
  bool ShouldServeMimeTypeAsContentTypeHeader() override { return true; }
  bool ShouldServiceRequest(const GURL& url,
                            content::BrowserContext* browser_context,
                            int render_process_id) override {
    return url.SchemeIs("chrome-untrusted") && url.host() == host_ &&
           url.path() == "/";
  }
  void StartDataRequest(const GURL& url,
                        const content::WebContents::Getter& wc_getter,
                        GotDataCallback callback) override {
    if (url.query().size() > 2400000) {
      std::move(callback).Run(nullptr);
      return;
    }
    std::move(callback).Run(base::MakeRefCounted<base::RefCountedString>(
        "<!doctype html><meta charset=\"utf-8\">" +
        base::UnescapeBinaryURLComponent(url.query())));
  }
  std::string GetContentSecurityPolicy(
      network::mojom::CSPDirectiveName directive) override {
    using Directive = network::mojom::CSPDirectiveName;
    switch (directive) {
      case Directive::DefaultSrc:
        // URLDataSource does not enumerate Sandbox; include it in this header.
        // Scripts stay inline-only: app code arrives through the host port.
        return "default-src 'none'; sandbox allow-scripts; "
               "frame-ancestors chrome://webui-browser;";
      case Directive::ScriptSrc:
        return "script-src 'unsafe-inline';";
      case Directive::StyleSrc:
        return web_network_ ? "style-src 'unsafe-inline' https: http:;"
                            : "style-src 'unsafe-inline';";
      case Directive::ImgSrc:
        return web_network_ ? "img-src data: blob: https: http:;"
               : kind_ == DocumentKind::kPdf ? "img-src data: blob:;"
                                             : "img-src data:;";
      case Directive::ConnectSrc:
        return web_network_ ? "connect-src data: blob: https: http: wss: ws:;"
               : kind_ == DocumentKind::kPdf
                   ? "connect-src chrome-untrusted://hydra-files;"
                   : std::string();
      case Directive::MediaSrc:
        return web_network_ ? "media-src data: blob: https: http:;"
                            : std::string();
      case Directive::FontSrc:
        return web_network_ ? "font-src data: https: http:;"
               : kind_ == DocumentKind::kPdf ? "font-src data:;"
                                             : std::string();
      case Directive::WorkerSrc:
        return web_network_ || kind_ == DocumentKind::kPdf ? "worker-src blob:;"
                                                           : std::string();
      case Directive::RequireTrustedTypesFor:
      case Directive::TrustedTypes:
        return std::string();
      default:
        return content::URLDataSource::GetContentSecurityPolicy(directive);
    }
  }

 private:
  const std::string host_;
  const DocumentKind kind_;
  const bool web_network_;
};

// Board files are served by capability: the shell asks for a token for one
// stored file, and only that token's URL can read it. Ranges are in the query
// (data sources see the URL, not the Range header), so each request reads
// just the bytes asked for, without base64 or the agent worker.
constexpr size_t kMaxRangeBytes = 4 * 1024 * 1024;
constexpr size_t kMaxTokens = 4096;
struct BoardFile {
  base::FilePath path;
  int64_t size;
};
struct BoardFiles {
  base::Lock lock;
  std::map<std::string, BoardFile> files;
  std::deque<std::string> order;
};
BoardFiles& Registry() {
  static base::NoDestructor<BoardFiles> registry;
  return *registry;
}
std::optional<BoardFile> FindBoardFile(const std::string& token) {
  auto& registry = Registry();
  base::AutoLock hold(registry.lock);
  auto found = registry.files.find(token);
  if (found == registry.files.end()) return std::nullopt;
  return found->second;
}
scoped_refptr<base::RefCountedMemory> ReadRange(BoardFile entry,
                                                int64_t offset,
                                                int64_t length) {
  base::File file(entry.path, base::File::FLAG_OPEN | base::File::FLAG_READ);
  // Stored files are content-addressed; a size change means corruption.
  if (!file.IsValid() || file.GetLength() != entry.size) return nullptr;
  if (offset >= entry.size) return base::MakeRefCounted<base::RefCountedBytes>();
  std::vector<uint8_t> bytes(
      static_cast<size_t>(std::min<int64_t>(length, entry.size - offset)));
  if (!file.ReadAndCheck(offset, bytes)) return nullptr;
  return base::MakeRefCounted<base::RefCountedBytes>(std::move(bytes));
}
class BoardFileSource : public content::URLDataSource {
 public:
  std::string GetSource() override { return "chrome-untrusted://hydra-files/"; }
  std::string GetMimeType(const GURL& url) override {
    return "application/octet-stream";
  }
  bool AllowCaching() override { return false; }
  bool ShouldServeMimeTypeAsContentTypeHeader() override { return true; }
  // Opaque reader frames send `Origin: null`; the unguessable token is the
  // capability, so any reader holding it may read.
  std::string GetAccessControlAllowOriginForOrigin(
      const std::string& origin) override {
    return "*";
  }
  bool ShouldServiceRequest(const GURL& url,
                            content::BrowserContext* browser_context,
                            int render_process_id) override {
    return url.SchemeIs("chrome-untrusted") && url.host() == "hydra-files";
  }
  void StartDataRequest(const GURL& url,
                        const content::WebContents::Getter& wc_getter,
                        GotDataCallback callback) override {
    int64_t offset = -1, length = -1;
    base::StringViewPairs pairs;
    base::SplitStringIntoKeyValueViewPairs(url.query(), '=', '&', &pairs);
    for (const auto& [key, value] : pairs) {
      if (key == "offset") base::StringToInt64(value, &offset);
      if (key == "length") base::StringToInt64(value, &length);
    }
    const auto entry = FindBoardFile(std::string(url.path()).substr(1));
    if (!entry || offset < 0 || length <= 0 ||
        length > static_cast<int64_t>(kMaxRangeBytes)) {
      std::move(callback).Run(nullptr);
      return;
    }
    base::ThreadPool::PostTaskAndReplyWithResult(
        FROM_HERE, {base::MayBlock(), base::TaskPriority::USER_VISIBLE},
        base::BindOnce(&ReadRange, *entry, offset, length), std::move(callback));
  }
};
#if BUILDFLAG(HYDRA_DEV_UI)
// Serves an exact allowlist of bundled UI files from the --hydra-ui-dir
// development build: no arbitrary file access, query strings, or traversal.
void LoadFromDirectory(content::WebUIDataSource* source,
                       const base::FilePath& directory,
                       std::vector<std::string> allowed) {
  source->SetRequestFilter(
      base::BindRepeating(
          [](const std::vector<std::string>& allowed, const std::string& path) {
            return std::ranges::find(allowed, path) != allowed.end();
          },
          std::move(allowed)),
      base::BindRepeating(
          [](const base::FilePath& directory, const std::string& path,
             content::WebUIDataSource::GotDataCallback callback) {
            base::ThreadPool::PostTaskAndReplyWithResult(
                FROM_HERE, {base::MayBlock(), base::TaskPriority::USER_VISIBLE},
                base::BindOnce(
                    [](base::FilePath file)
                        -> scoped_refptr<base::RefCountedMemory> {
                      // Keep in sync with tools/dev-resource-limits.mjs.
                      std::string contents;
                      if (!base::ReadFileToStringWithMaxSize(file, &contents,
                                                           16 * 1024 * 1024)) {
                        LOG(ERROR) << "[hydra] Failed to read UI resource: "
                                   << file;
                        return nullptr;
                      }
                      return base::MakeRefCounted<base::RefCountedString>(
                          std::move(contents));
                    },
                    directory.AppendASCII(path.substr(6))),
                std::move(callback));
          },
          directory));
}
#endif
}  // namespace

std::string IssueBoardFileUrl(const base::FilePath& path, int64_t size) {
  const std::string token = base::Uuid::GenerateRandomV4().AsLowercaseString() +
                            base::Uuid::GenerateRandomV4().AsLowercaseString();
  auto& registry = Registry();
  base::AutoLock hold(registry.lock);
  registry.files[token] = {path, size};
  registry.order.push_back(token);
  while (registry.order.size() > kMaxTokens) {
    registry.files.erase(registry.order.front());
    registry.order.pop_front();
  }
  return "chrome-untrusted://hydra-files/" + token;
}

void ConfigureDevRequests(content::WebUI* web_ui) {
  web_ui->AddRequestableScheme("chrome-untrusted");
  content::URLDataSource::Add(web_ui->GetWebContents()->GetBrowserContext(),
                            std::make_unique<UntrustedDocumentSource>(
                                "hydra-whiteboard-preview", DocumentKind::kOffline));
  content::URLDataSource::Add(
      web_ui->GetWebContents()->GetBrowserContext(),
      std::make_unique<UntrustedDocumentSource>("hydra-app", DocumentKind::kWeb));
  content::URLDataSource::Add(
      web_ui->GetWebContents()->GetBrowserContext(),
      std::make_unique<UntrustedDocumentSource>("hydra-pdf", DocumentKind::kPdf));
  content::URLDataSource::Add(web_ui->GetWebContents()->GetBrowserContext(),
                              std::make_unique<BoardFileSource>());
#if BUILDFLAG(HYDRA_DEV_UI)
  const base::FilePath directory =
      base::CommandLine::ForCurrentProcess()->GetSwitchValuePath("hydra-ui-dir");
  if (!directory.empty() && directory.IsAbsolute()) {
    // WebUI requires a requestable scheme as well as the exact-origin CSP.
    web_ui->AddRequestableScheme("http");
  }
#endif
}

void ConfigureDevResources(content::WebUIDataSource* source) {
  // Only the isolated whiteboard source can run user-authored code. Never
  // enable inline scripts or eval in the privileged shell.
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::FrameSrc,
      "frame-src 'self' chrome-untrusted://hydra-whiteboard-preview "
      "chrome-untrusted://hydra-app chrome-untrusted://hydra-pdf;");
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::ImgSrc,
      "img-src 'self' chrome://resources chrome://theme chrome://favicon2 "
      "data:;");
  // Advertise native support before the UI sends any worker messages.
  source->AddBoolean("hydraAgentWorker", true);
  source->AddBoolean("hydraLauncherSearch", true);
  source->AddBoolean("hydraBoardFiles", true);
#if BUILDFLAG(HYDRA_DEV_UI)
  const base::FilePath directory =
      base::CommandLine::ForCurrentProcess()->GetSwitchValuePath("hydra-ui-dir");
  if (directory.empty() || !directory.IsAbsolute()) {
    return;
  }
  // The local capture widget is available only with the development UI loader.
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::ConnectSrc,
      "connect-src 'self' http://127.0.0.1:4310;");

  LoadFromDirectory(source, directory, {"hydra/api.js", "hydra/layout.js", "hydra/shell.js", "hydra/shell.css"});
  LOG(INFO) << "[hydra] Local UI resources enabled: " << directory;
#endif
}

void ConfigureAgentPageDevResources(content::WebUIDataSource* source) {
#if BUILDFLAG(HYDRA_DEV_UI)
  const base::FilePath directory =
      base::CommandLine::ForCurrentProcess()->GetSwitchValuePath("hydra-ui-dir");
  if (!directory.empty() && directory.IsAbsolute())
    LoadFromDirectory(source, directory, {"hydra/agent.js", "hydra/agent.css"});
#endif
}

}  // namespace hydra

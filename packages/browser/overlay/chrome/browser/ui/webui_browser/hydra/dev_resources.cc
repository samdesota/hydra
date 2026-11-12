// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/ui/webui_browser/hydra/dev_resources.h"

#include <memory>
#include <utility>

#include "base/command_line.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/logging.h"
#include "base/memory/ref_counted_memory.h"
#include "base/strings/escape.h"
#include "base/task/thread_pool.h"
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
class UntrustedDocumentSource : public content::URLDataSource {
 public:
  UntrustedDocumentSource(std::string host, bool web_network)
      : host_(std::move(host)), web_network_(web_network) {}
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
                            : "img-src data:;";
      case Directive::ConnectSrc:
        return web_network_ ? "connect-src data: blob: https: http: wss: ws:;"
                            : std::string();
      case Directive::MediaSrc:
        return web_network_ ? "media-src data: blob: https: http:;"
                            : std::string();
      case Directive::FontSrc:
        return web_network_ ? "font-src data: https: http:;" : std::string();
      case Directive::WorkerSrc:
        return web_network_ ? "worker-src blob:;" : std::string();
      case Directive::RequireTrustedTypesFor:
      case Directive::TrustedTypes:
        return std::string();
      default:
        return content::URLDataSource::GetContentSecurityPolicy(directive);
    }
  }

 private:
  const std::string host_;
  const bool web_network_;
};
}  // namespace

void ConfigureDevRequests(content::WebUI* web_ui) {
  web_ui->AddRequestableScheme("chrome-untrusted");
  content::URLDataSource::Add(web_ui->GetWebContents()->GetBrowserContext(),
                            std::make_unique<UntrustedDocumentSource>(
                                "hydra-whiteboard-preview", false));
  content::URLDataSource::Add(
      web_ui->GetWebContents()->GetBrowserContext(),
      std::make_unique<UntrustedDocumentSource>("hydra-app", true));
#if !defined(OFFICIAL_BUILD)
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
      "chrome-untrusted://hydra-app;");
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::ImgSrc,
      "img-src 'self' chrome://resources chrome://theme chrome://favicon2 "
      "data:;");
  // Advertise native support before the UI sends any worker messages.
  source->AddBoolean("hydraAgentWorker", true);
  source->AddBoolean("hydraLauncherSearch", true);
#if !defined(OFFICIAL_BUILD)
  const base::FilePath directory =
      base::CommandLine::ForCurrentProcess()->GetSwitchValuePath("hydra-ui-dir");
  if (directory.empty() || !directory.IsAbsolute()) {
    return;
  }
  // The local capture widget is available only with the development UI loader.
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::ConnectSrc,
      "connect-src 'self' http://127.0.0.1:4310;");

  source->SetRequestFilter(
      base::BindRepeating([](const std::string& path) {
        // Exact allowlist: no arbitrary file access, query strings, or traversal.
        return path == "hydra/api.js" || path == "hydra/layout.js" ||
               path == "hydra/shell.js" || path == "hydra/shell.css";
      }),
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
  LOG(INFO) << "[hydra] Local UI resources enabled: " << directory;
#endif
}

}  // namespace hydra

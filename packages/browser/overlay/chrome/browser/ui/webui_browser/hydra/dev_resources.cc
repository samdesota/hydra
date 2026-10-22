// Copyright 2026 The Hydra Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/ui/webui_browser/hydra/dev_resources.h"

#include "base/command_line.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/logging.h"
#include "base/memory/ref_counted_memory.h"
#include "base/task/thread_pool.h"
#include "content/public/browser/web_ui_data_source.h"
#include "content/public/browser/web_ui.h"
#include "services/network/public/mojom/content_security_policy.mojom.h"

namespace hydra {

void ConfigureDevRequests(content::WebUI* web_ui) {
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
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::ImgSrc,
      "img-src 'self' chrome://resources chrome://theme data:;");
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

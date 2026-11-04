// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_SESSIONS_HYDRA_TAB_IDENTITY_H_
#define CHROME_BROWSER_SESSIONS_HYDRA_TAB_IDENTITY_H_

#include <map>
#include <memory>
#include <string>
#include "base/supports_user_data.h"
#include "base/uuid.h"
#include "content/public/browser/web_contents.h"

namespace hydra {
inline constexpr char kTabIdentityKey[] = "hydra.tabId";
class TabIdentity final : public base::SupportsUserData::Data {
 public:
  explicit TabIdentity(std::string value) : id(std::move(value)) {}
  std::string id;
};
// Capture the opening page before Chromium applies noopener or changes focus.
// This is routing metadata, not a JavaScript opener or a restored session link.
inline constexpr char kTabSourceKey[] = "hydra.sourceTabId";
inline void SetTabSource(content::WebContents* contents, std::string id) {
  contents->SetUserData(kTabSourceKey, std::make_unique<TabIdentity>(std::move(id)));
}
inline std::string GetTabSource(content::WebContents* contents) {
  auto* data = static_cast<TabIdentity*>(contents->GetUserData(kTabSourceKey));
  return data ? data->id : std::string();
}
inline std::string GetTabIdentity(content::WebContents* contents) {
  auto* data = static_cast<TabIdentity*>(contents->GetUserData(kTabIdentityKey));
  return data ? data->id : std::string();
}
inline void SetTabIdentity(content::WebContents* contents, std::string id) {
  contents->SetUserData(kTabIdentityKey, std::make_unique<TabIdentity>(std::move(id)));
}
inline std::string EnsureTabIdentity(content::WebContents* contents) {
  auto id = GetTabIdentity(contents);
  if (id.empty()) {
    id = base::Uuid::GenerateRandomV4().AsLowercaseString();
    SetTabIdentity(contents, id);
  }
  return id;
}
inline void RestoreTabIdentity(content::WebContents* contents,
                               const std::map<std::string, std::string>& data) {
  auto it = data.find(kTabIdentityKey);
  if (it != data.end() && base::Uuid::ParseLowercase(it->second).is_valid()) {
    SetTabIdentity(contents, it->second);
  }
}
}  // namespace hydra
#endif

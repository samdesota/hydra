// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_MEDIA_HYDRA_AUTOPLAY_H_
#define CHROME_BROWSER_MEDIA_HYDRA_AUTOPLAY_H_

#include <memory>
#include "base/supports_user_data.h"
#include "content/public/browser/web_contents.h"

namespace hydra {
// Pages whose media starts only during a user gesture (a click or key press in
// the page), with no muted-video or media-engagement exception. Whiteboard
// cards set this so a board full of videos stays still when it reopens. Once
// a video has played it stays unlocked; the flag lasts as long as the page.
inline constexpr char kBlockAutoplayKey[] = "hydra.blockAutoplay";
inline bool IsAutoplayBlocked(content::WebContents* contents) {
  return contents && contents->GetUserData(kBlockAutoplayKey);
}
// Returns false when the page was already blocked. Documents created after
// this call use the gesture-required policy (chrome_content_browser_client.cc).
inline bool BlockAutoplay(content::WebContents* contents) {
  if (IsAutoplayBlocked(contents)) return false;
  contents->SetUserData(kBlockAutoplayKey, std::make_unique<base::SupportsUserData::Data>());
  contents->OnWebPreferencesChanged();
  return true;
}
}  // namespace hydra
#endif  // CHROME_BROWSER_MEDIA_HYDRA_AUTOPLAY_H_

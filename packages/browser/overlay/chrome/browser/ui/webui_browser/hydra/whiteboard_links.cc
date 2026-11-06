// Copyright 2026 The Hydra Authors
#include "chrome/browser/ui/webui_browser/hydra/whiteboard_links.h"

#include <utility>
#include "content/public/browser/web_contents.h"

namespace hydra {
const char kWhiteboardLinksKey[] = "hydra.whiteboardLinks";
WhiteboardLinks::WhiteboardLinks(base::RepeatingCallback<bool(const GURL&)> open)
    : open(std::move(open)) {}
WhiteboardLinks::~WhiteboardLinks() = default;

bool OpenWhiteboardLink(content::WebContents* source, const GURL& url,
                        ui::PageTransition transition, bool gesture) {
  if (!source || !gesture || !url.SchemeIsHTTPOrHTTPS() ||
      !ui::PageTransitionCoreTypeIs(transition, ui::PAGE_TRANSITION_LINK))
    return false;
  auto* links = static_cast<WhiteboardLinks*>(source->GetUserData(kWhiteboardLinksKey));
  return links && links->open.Run(url);
}
}  // namespace hydra

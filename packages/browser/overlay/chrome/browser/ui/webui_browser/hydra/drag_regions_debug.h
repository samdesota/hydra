// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DRAG_REGIONS_DEBUG_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DRAG_REGIONS_DEBUG_H_

#include <vector>

#include "third_party/blink/public/mojom/page/draggable_region.mojom-forward.h"

namespace hydra {

// With --hydra-debug-drag-regions, logs each window-drag region list the shell
// sends, in the order the browser combines them (later rectangles win). This is
// what macOS window dragging hit-tests against, as opposed to the CSS.
void LogDraggableRegions(const std::vector<blink::mojom::DraggableRegionPtr>& regions);

}  // namespace hydra

#endif  // CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_DRAG_REGIONS_DEBUG_H_

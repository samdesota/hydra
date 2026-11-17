// Copyright 2026 The Hydra Authors
#include "chrome/browser/ui/webui_browser/hydra/drag_regions_debug.h"

#include <string>

#include "base/command_line.h"
#include "base/logging.h"
#include "base/strings/strcat.h"
#include "third_party/blink/public/mojom/page/draggable_region.mojom.h"

namespace hydra {

void LogDraggableRegions(const std::vector<blink::mojom::DraggableRegionPtr>& regions) {
  if (!base::CommandLine::ForCurrentProcess()->HasSwitch("hydra-debug-drag-regions")) {
    return;
  }
  std::string text;
  for (const auto& region : regions) {
    base::StrAppend(&text, {" ", region->draggable ? "drag" : "no-drag", ":",
                            region->bounds.ToString()});
  }
  LOG(ERROR) << "HYDRA_DRAG_REGIONS " << regions.size() << text;
}

}  // namespace hydra

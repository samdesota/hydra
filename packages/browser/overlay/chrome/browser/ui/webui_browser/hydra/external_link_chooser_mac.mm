// Copyright 2026 The Hydra Authors
#import <Cocoa/Cocoa.h>

#include "ui/views/widget/widget.h"

namespace hydra {

// CSS cannot blur other desktop windows. Place a system material behind the
// transparent WebContents; AppKit also handles Reduce Transparency for us.
void ApplyChooserMaterial(views::Widget* widget) {
  NSWindow* window = widget->GetNativeWindow().GetNativeNSWindow();
  NSView* content = window.contentView;
  NSVisualEffectView* material =
      [[NSVisualEffectView alloc] initWithFrame:content.bounds];
  material.material = NSVisualEffectMaterialPopover;
  material.blendingMode = NSVisualEffectBlendingModeBehindWindow;
  material.state = NSVisualEffectStateActive;
  material.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  [content addSubview:material positioned:NSWindowBelow relativeTo:nil];
  window.opaque = NO;
  window.backgroundColor = NSColor.clearColor;
  window.hasShadow = YES;
}

}  // namespace hydra

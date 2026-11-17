// Copyright 2026 The Hydra Authors
#import <Cocoa/Cocoa.h>

#include "chrome/browser/ui/webui_browser/hydra/window_controls.h"

namespace hydra {

void SetWindowControlsVisible(gfx::NativeWindow native, bool visible, bool animate) {
  NSWindow* window = native.GetNativeNSWindow();
  if (!window) return;
  const CGFloat alpha = visible ? 1.0 : 0.0;
  for (NSWindowButton type : {NSWindowCloseButton, NSWindowMiniaturizeButton, NSWindowZoomButton}) {
    NSButton* button = [window standardWindowButton:type];
    if (!button) continue;
    if (!animate) {
      button.alphaValue = alpha;
      button.hidden = !visible;
      continue;
    }
    // Fade alongside the sidebar's slide; hidden buttons also stop taking clicks.
    if (visible) button.hidden = NO;
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext* context) {
      context.duration = 0.2;
      button.animator.alphaValue = alpha;
    } completionHandler:^{
      // A later show may have started while this fade ran.
      if (button.alphaValue == 0.0) button.hidden = YES;
    }];
  }
}

}  // namespace hydra

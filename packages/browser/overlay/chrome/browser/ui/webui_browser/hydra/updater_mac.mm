// Copyright 2026 The Hydra Authors
#import <Cocoa/Cocoa.h>

#include "base/command_line.h"
#include "base/logging.h"
#include "base/strings/sys_string_conversions.h"
#include "chrome/browser/ui/webui_browser/hydra/updater.h"
#include "chrome/common/chrome_switches.h"

// The parts of Sparkle 2 that Hydra uses. The framework is loaded at run time,
// so Chromium neither builds nor links against it.
@protocol HydraSparkleUpdater <NSObject>
@property(nonatomic, readonly) BOOL canCheckForUpdates;
@property(nonatomic) BOOL automaticallyChecksForUpdates;
@property(nonatomic, readonly, copy) NSDate* lastUpdateCheckDate;
@end

@protocol HydraSparkleController <NSObject>
- (instancetype)initWithStartingUpdater:(BOOL)start
                        updaterDelegate:(id)updaterDelegate
                     userDriverDelegate:(id)userDriverDelegate;
@property(nonatomic, readonly) id<HydraSparkleUpdater> updater;
- (void)checkForUpdates:(id)sender;
@end

namespace hydra {
namespace {

id<HydraSparkleController> g_controller = nil;
bool g_supported = false;

void AddMenuItem() {
  NSMenu* menu = [NSApp.mainMenu itemAtIndex:0].submenu;
  if (!menu) return;
  // Sparkle's controller validates the item: it is disabled during a check.
  NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:@"Check for Updates…"
                                                action:@selector(checkForUpdates:)
                                         keyEquivalent:@""];
  item.target = g_controller;
  // Just below "About Hydra", where macOS apps keep it.
  [menu insertItem:item atIndex:MIN(1, menu.numberOfItems)];
}

}  // namespace

void StartUpdater() {
  NSBundle* app = NSBundle.mainBundle;
  if (g_controller || ![app objectForInfoDictionaryKey:@"SUFeedURL"] ||
      ![app objectForInfoDictionaryKey:@"SUPublicEDKey"]) return;
  NSBundle* sparkle = [NSBundle bundleWithPath:
      [app.privateFrameworksPath stringByAppendingPathComponent:@"Sparkle.framework"]];
  NSError* error = nil;
  if (![sparkle loadAndReturnError:&error]) {
    LOG(ERROR) << "Could not load Sparkle: "
               << base::SysNSStringToUTF8(error.localizedDescription);
    return;
  }
  Class controller = [sparkle classNamed:@"SPUStandardUpdaterController"];
  if (!controller) return;
  g_supported = true;
  // Sparkle reopens the app without its arguments, which would switch a custom
  // profile to the default one. This also keeps tests away from the feed.
  if (base::CommandLine::ForCurrentProcess()->HasSwitch(switches::kUserDataDir)) return;
  g_controller = [[controller alloc] initWithStartingUpdater:YES
                                             updaterDelegate:nil
                                          userDriverDelegate:nil];
  if (g_controller) AddMenuItem();
}

UpdaterState GetUpdaterState() {
  UpdaterState state;
  state.supported = g_supported;
  state.version = base::SysNSStringToUTF8(
      [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"]);
  if (!g_controller) return state;
  id<HydraSparkleUpdater> updater = g_controller.updater;
  state.active = true;
  state.can_check = updater.canCheckForUpdates;
  state.automatic = updater.automaticallyChecksForUpdates;
  if (NSDate* date = updater.lastUpdateCheckDate)
    state.last_check = base::Time::FromNSDate(date);
  return state;
}

void CheckForUpdates() {
  if (g_controller.updater.canCheckForUpdates) [g_controller checkForUpdates:nil];
}

void SetAutomaticUpdateChecks(bool enabled) {
  g_controller.updater.automaticallyChecksForUpdates = enabled;
}

}  // namespace hydra

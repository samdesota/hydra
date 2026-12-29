// Copyright 2026 The Hydra Authors
#include "chrome/browser/ui/webui_browser/hydra/profile_guard.h"

#import <Cocoa/Cocoa.h>

#include <optional>
#include <string>

#include "base/command_line.h"
#include "base/files/file_util.h"
#include "base/files/important_file_writer.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/logging.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/strings/sys_string_conversions.h"
#include "base/values.h"
#include "base/version.h"
#include "components/version_info/version_info.h"

namespace hydra {
namespace {

// {"build": 436, "version": "0.1.2"}: the release that last used this folder.
constexpr char kRecord[] = "Hydra Version";
// Chromium's own record, for profiles from before Hydra kept one.
constexpr char kChromiumRecord[] = "Last Version";
constexpr size_t kMaxRecordSize = 4096;

std::string InfoString(NSString* key) {
  NSString* value = [NSBundle.mainBundle objectForInfoDictionaryKey:key];
  return [value isKindOfClass:NSString.class] ? base::SysNSStringToUTF8(value) : "";
}

std::string ReadSmallFile(const base::FilePath& path) {
  std::string text;
  return base::ReadFileToStringWithMaxSize(path, &text, kMaxRecordSize) ? text : "";
}

bool IsFromNewerHydra(const base::FilePath& user_data_dir, int build) {
  std::optional<base::DictValue> record = base::JSONReader::ReadDict(
      ReadSmallFile(user_data_dir.AppendASCII(kRecord)), base::JSON_PARSE_RFC);
  if (std::optional<int> last = record ? record->FindInt("build") : std::nullopt)
    return *last > build;
  base::Version last(std::string(base::TrimWhitespaceASCII(
      ReadSmallFile(user_data_dir.AppendASCII(kChromiumRecord)), base::TRIM_ALL)));
  return last.IsValid() && last > version_info::GetVersion();
}

// Opens the newest disk image, which release.py publishes beside the feed.
void OpenDownload() {
  NSURL* feed = [NSURL URLWithString:
      base::SysUTF8ToNSString(InfoString(@"SUFeedURL"))];
  NSURL* download = [feed.URLByDeletingLastPathComponent
      URLByAppendingPathComponent:@"Hydra.dmg"];
  if (!download) return;
  NSWorkspace* workspace = NSWorkspace.sharedWorkspace;
  NSURL* browser = [workspace URLForApplicationToOpenURL:download];
  // As the default browser, Hydra would only show this message again.
  if (!browser || [[NSBundle bundleWithURL:browser].bundleIdentifier
                      isEqualToString:NSBundle.mainBundle.bundleIdentifier])
    browser = [workspace URLForApplicationWithBundleIdentifier:@"com.apple.Safari"];
  if (!browser) return;
  __block BOOL done = NO;
  [workspace openURLs:@[ download ]
      withApplicationAtURL:browser
             configuration:[NSWorkspaceOpenConfiguration configuration]
         completionHandler:^(NSRunningApplication*, NSError*) {
           dispatch_async(dispatch_get_main_queue(), ^{ done = YES; });
         }];
  // This process exits next, so let the request leave first.
  NSDate* limit = [NSDate dateWithTimeIntervalSinceNow:10];
  while (!done && limit.timeIntervalSinceNow > 0)
    [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode
                           beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
}

void Explain() {
  NSAlert* alert = [[NSAlert alloc] init];
  alert.alertStyle = NSAlertStyleWarning;
  alert.messageText = @"This version of Hydra is too old for your data";
  alert.informativeText =
      @"A newer version of Hydra last used your tabs, workspaces and settings. "
      @"Opening them here could damage them, so nothing was changed. Install the "
      @"latest version to continue.";
  [alert addButtonWithTitle:@"Download Latest"];
  [alert addButtonWithTitle:@"Quit"].keyEquivalent = @"\033";
  [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
  [NSApp activateIgnoringOtherApps:YES];
  if ([alert runModal] == NSAlertFirstButtonReturn) OpenDownload();
}

}  // namespace

bool ClaimUserDataDir(const base::FilePath& user_data_dir) {
  // release_package.py stamps both. Development builds have no commit, and their
  // build number is always 1.
  int build = 0;
  if (InfoString(@"HydraCommit").empty() ||
      !base::StringToInt(InfoString(@"CFBundleVersion"), &build)) return true;
  if (IsFromNewerHydra(user_data_dir, build)) {
    LOG(ERROR) << "A newer version of Hydra last used " << user_data_dir
               << "; build " << build << " will not open it.";
    if (!base::CommandLine::ForCurrentProcess()->HasSwitch("headless")) Explain();
    return false;
  }
  std::optional<std::string> record = base::WriteJson(base::DictValue()
      .Set("build", build)
      .Set("version", InfoString(@"CFBundleShortVersionString")));
  if (!record || !base::ImportantFileWriter::WriteFileAtomically(
                     user_data_dir.AppendASCII(kRecord), *record))
    LOG(ERROR) << "Could not record this Hydra version in " << user_data_dir;
  return true;
}

}  // namespace hydra

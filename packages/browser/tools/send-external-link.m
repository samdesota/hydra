// Test helper: send a URL Apple Event only to the explicitly supplied test PID.
#import <Foundation/Foundation.h>
#import <ApplicationServices/ApplicationServices.h>
#include <stdlib.h>

int main(int argc, const char* argv[]) {
  @autoreleasepool {
    if (argc != 3) return 2;
    const pid_t pid = (pid_t)strtol(argv[1], NULL, 10);
    if (pid <= 1) return 2;
    NSAppleEventDescriptor* event = [NSAppleEventDescriptor
        appleEventWithEventClass:kInternetEventClass
        eventID:kAEGetURL
        targetDescriptor:[NSAppleEventDescriptor descriptorWithProcessIdentifier:pid]
        returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID];
    [event setParamDescriptor:[NSAppleEventDescriptor descriptorWithString:
        [NSString stringWithUTF8String:argv[2]]] forKeyword:keyDirectObject];
    NSError* error = nil;
    [event sendEventWithOptions:NSAppleEventSendNoReply | NSAppleEventSendNeverInteract
        timeout:10 error:&error];
    if (error) { NSLog(@"URL delivery failed: %@", error); return 1; }
    return 0;
  }
}

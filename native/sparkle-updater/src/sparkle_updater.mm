#include <node_api.h>

#import <Foundation/Foundation.h>

// The addon compiles before Sparkle is downloaded and loads the framework from
// the app bundle at run time, so the few Sparkle names it uses are declared here.
typedef NS_ENUM(NSInteger, UpdateChoice) { UpdateChoiceSkip, UpdateChoiceInstall };
typedef NS_ENUM(NSInteger, UpdateStage) {
  UpdateStageNotDownloaded,
  UpdateStageDownloaded,
  UpdateStageInstalling,
};

@protocol SparkleUserUpdateState
- (UpdateStage)stage;
@end

@protocol SparkleAppcastItem
- (NSString *)displayVersionString;
@end

@protocol SparkleUpdater
- (instancetype)initWithHostBundle:(NSBundle *)hostBundle
                 applicationBundle:(NSBundle *)applicationBundle
                        userDriver:(id)userDriver
                          delegate:(id)delegate;
- (void)setAutomaticallyChecksForUpdates:(BOOL)enabled;
- (BOOL)startUpdater:(NSError **)error;
- (BOOL)canCheckForUpdates;
- (void)checkForUpdates;
@end

namespace {

struct UpdateEvent {
  const char *name;
  double percent;
  NSString *message;
};

napi_threadsafe_function listener = nullptr;

void emit(const char *name, double percent = 0, NSString *message = nil) {
  if (listener == nullptr) return;
  auto *event = new UpdateEvent{name, percent, message};
  if (napi_call_threadsafe_function(listener, event, napi_tsfn_nonblocking) != napi_ok) delete event;
}

}  // namespace

// Sparkle's own windows are not attached to DROIDEX's, so they get lost behind
// other apps. This driver shows nothing: it reports each step to Electron, whose
// interface shows it, and holds the finished update until the user restarts.
@interface DroidexUpdateDriver : NSObject
@property(nonatomic, copy) void (^installReply)(UpdateChoice);
@end

@implementation DroidexUpdateDriver {
  uint64_t _expectedBytes;
  uint64_t _receivedBytes;
  int _reportedPercent;
}

- (void)holdUntilRestart:(void (^)(UpdateChoice))reply {
  self.installReply = reply;
  emit("ready");
}

- (void)showUpdateFoundWithAppcastItem:(id<SparkleAppcastItem>)item
                                 state:(id<SparkleUserUpdateState>)state
                                 reply:(void (^)(UpdateChoice))reply {
  emit("found", 0, item.displayVersionString);
  // Already unpacked by an earlier run, so only the restart is left.
  if (state.stage == UpdateStageInstalling) {
    [self holdUntilRestart:reply];
    return;
  }
  reply(UpdateChoiceInstall);
}

- (void)showDownloadInitiatedWithCancellation:(void (^)(void))cancellation {
  // Runs again when a delta does not apply and the full update is fetched.
  _expectedBytes = 0;
  _receivedBytes = 0;
  _reportedPercent = 0;
  emit("downloading", 0);
}

- (void)showDownloadDidReceiveExpectedContentLength:(uint64_t)length {
  _expectedBytes = length;
}

- (void)showDownloadDidReceiveDataOfLength:(uint64_t)length {
  _receivedBytes += length;
  if (_expectedBytes == 0) return;
  const int percent = static_cast<int>(MIN(100, _receivedBytes * 100 / _expectedBytes));
  if (percent == _reportedPercent) return;
  _reportedPercent = percent;
  emit("downloading", percent);
}

- (void)showDownloadDidStartExtractingUpdate {
  emit("preparing");
}

- (void)showReadyToInstallAndRelaunch:(void (^)(UpdateChoice))reply {
  [self holdUntilRestart:reply];
}

- (void)showUpdateNotFoundWithError:(NSError *)error acknowledgement:(void (^)(void))acknowledgement {
  emit("failed", 0, error.localizedDescription);
  acknowledgement();
}

- (void)showUpdaterError:(NSError *)error acknowledgement:(void (^)(void))acknowledgement {
  emit("failed", 0, error.localizedDescription);
  acknowledgement();
}

- (void)dismissUpdateInstallation {
  self.installReply = nil;
  // The only word of an install the user refused at the macOS password prompt.
  emit("dismissed");
}

- (void)showUpdateInstalledAndRelaunched:(BOOL)relaunched
                         acknowledgement:(void (^)(void))acknowledgement {
  acknowledgement();
}

// Required by SPUUserDriver, with nothing for DROIDEX to show.
- (void)showUpdatePermissionRequest:(id)request reply:(void (^)(id))reply {
}
- (void)showUserInitiatedUpdateCheckWithCancellation:(void (^)(void))cancellation {
}
- (void)showUpdateReleaseNotesWithDownloadData:(id)downloadData {
}
- (void)showUpdateReleaseNotesFailedToDownloadWithError:(NSError *)error {
}
- (void)showExtractionReceivedProgress:(double)progress {
}
- (void)showInstallingUpdateWithApplicationTerminated:(BOOL)terminated
                          retryTerminatingApplication:(void (^)(void))retry {
}

@end

namespace {

DroidexUpdateDriver *driver = nil;
id<SparkleUpdater> updater = nil;

napi_value throwError(napi_env env, NSString *message) {
  napi_throw_error(env, nullptr, message.UTF8String);
  return nullptr;
}

bool startUpdater(NSString **failure) {
  if (updater != nil) return true;
  NSString *path =
      [NSBundle.mainBundle.privateFrameworksPath stringByAppendingPathComponent:@"Sparkle.framework"];
  NSError *error = nil;
  if (![[NSBundle bundleWithPath:path] loadAndReturnError:&error]) {
    *failure = error.localizedDescription ?: @"Sparkle.framework could not be loaded.";
    return false;
  }
  driver = [[DroidexUpdateDriver alloc] init];
  id<SparkleUpdater> created =
      [(id<SparkleUpdater>)[NSClassFromString(@"SPUUpdater") alloc] initWithHostBundle:NSBundle.mainBundle
                                                                     applicationBundle:NSBundle.mainBundle
                                                                            userDriver:driver
                                                                              delegate:nil];
  // DROIDEX decides when to look for a release; Sparkle only fetches and installs it.
  [created setAutomaticallyChecksForUpdates:NO];
  if (![created startUpdater:&error]) {
    *failure = error.localizedDescription ?: @"Sparkle could not start.";
    return false;
  }
  updater = created;
  return true;
}

void callListener(napi_env env, napi_value callback, void *, void *data) {
  auto *event = static_cast<UpdateEvent *>(data);
  if (env != nullptr) {
    napi_value receiver, arguments[2];
    napi_get_undefined(env, &receiver);
    napi_create_string_utf8(env, event->name, NAPI_AUTO_LENGTH, &arguments[0]);
    if (event->message != nil) {
      napi_create_string_utf8(env, event->message.UTF8String, NAPI_AUTO_LENGTH, &arguments[1]);
    } else {
      napi_create_double(env, event->percent, &arguments[1]);
    }
    napi_call_function(env, receiver, callback, 2, arguments, nullptr);
  }
  delete event;
}

// download(listener): fetches, verifies and unpacks the newest release. The
// listener hears "found" with the version, "downloading" with a percent, "preparing", "ready", "failed"
// with a message, and "dismissed" once Sparkle has let go of the update.
napi_value download(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t count = 1;
    napi_value callback;
    napi_get_cb_info(env, info, &count, &callback, nullptr, nullptr);
    if (listener == nullptr) {
      napi_value name;
      napi_create_string_utf8(env, "droidex-update", NAPI_AUTO_LENGTH, &name);
      if (napi_create_threadsafe_function(env, callback, nullptr, name, 0, 1, nullptr, nullptr, nullptr,
                                          callListener, &listener) != napi_ok) {
        return throwError(env, @"The update listener must be a function.");
      }
      napi_unref_threadsafe_function(env, listener);
    }
    NSString *failure = nil;
    if (!startUpdater(&failure)) return throwError(env, failure);
    if (!updater.canCheckForUpdates) return throwError(env, @"Sparkle is still busy with an update.");
    [updater checkForUpdates];
    return nullptr;
  }
}

// install(): Sparkle asks the app to quit, swaps it and opens the new version.
napi_value install(napi_env env, napi_callback_info) {
  @autoreleasepool {
    void (^reply)(UpdateChoice) = driver.installReply;
    if (reply == nil) return throwError(env, @"No downloaded update is waiting to be installed.");
    driver.installReply = nil;
    reply(UpdateChoiceInstall);
    return nullptr;
  }
}

napi_value initialize(napi_env env, napi_value exports) {
  const napi_property_descriptor properties[] = {
      {"download", nullptr, download, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
      {"install", nullptr, install, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
  };
  napi_define_properties(env, exports, 2, properties);
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)

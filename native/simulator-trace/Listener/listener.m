// Loaded into a traced app at launch. It keeps the frames that traced views report, and answers what is on the screen.
//
// It connects to the port of the DROIDEX that launched the app, so the app opens none. The first line it sends is the
// token it was given. From then on each line it gets is a list of points, `[[x, y], ...]`, and is answered with a line:
//
// nodes      [node, parent, site] for every place in the tree of uses
// records    the traced views that are on the screen, with their frames in points
// active     whether the app is in front, with nothing of the system over it
// covered    for each point, whether something is on top there that SwiftUI did not draw in the app's own window
// bars       the frames of the navigation bars and toolbars, whose titles have no site
// presented  how many sheets and covers are open
// screen     its width and height, and `safe` is the part of it that bars and corners leave free
//
// Launched in any other way, the app has no port in its environment, and this does nothing.
#import <UIKit/UIKit.h>
#import <arpa/inet.h>
#import <os/lock.h>
#import <sys/socket.h>
#import <unistd.h>

typedef struct {
    int32_t node;
    uint64_t instance, order;
    double x, y, width, height, opacity;
} Record;

static os_unfair_lock lock = OS_UNFAIR_LOCK_INIT;
static NSMutableArray<NSArray<NSNumber *> *> *nodes;
/// By the parent and the site.
static NSMutableDictionary<NSNumber *, NSNumber *> *numbers;
static NSMutableDictionary<NSNumber *, NSData *> *records;
static uint64_t lastInstance, nextOrder;
/// A Swift metatype of a protocol: the type, and how it conforms.
static const void *environmentKey[2];

#pragma mark What the traced copies call. See Support.swift.txt

__attribute__((visibility("default")))
void droidex_trace_key(void *key) {
    os_unfair_lock_lock(&lock);
    if (environmentKey[0]) memcpy(key, environmentKey, sizeof environmentKey);
    else memcpy(environmentKey, key, sizeof environmentKey);
    os_unfair_lock_unlock(&lock);
}

__attribute__((visibility("default")))
int32_t droidex_trace_node(int32_t parent, int32_t site) {
    NSNumber *place = @((int64_t)parent << 32 | site);
    os_unfair_lock_lock(&lock);
    NSNumber *number = numbers[place];
    if (!number) {
        number = numbers[place] = @(nodes.count + 1);
        [nodes addObject:@[number, @(parent), @(site)]];
    }
    os_unfair_lock_unlock(&lock);
    return number.intValue;
}

__attribute__((visibility("default")))
uint64_t droidex_trace_update(
    uint64_t instance, int32_t node, double x, double y, double width, double height, double opacity) {
    if (!isfinite(x + y + width + height + opacity)) return instance;
    os_unfair_lock_lock(&lock);
    if (instance == 0) instance = ++lastInstance;
    const Record *known = records[@(instance)].bytes;
    Record record = {node, instance, known ? known->order : nextOrder++, x, y, width, height, opacity};
    records[@(instance)] = [NSData dataWithBytes:&record length:sizeof record];
    os_unfair_lock_unlock(&lock);
    return instance;
}

__attribute__((visibility("default")))
void droidex_trace_remove(uint64_t instance) {
    os_unfair_lock_lock(&lock);
    [records removeObjectForKey:@(instance)];
    os_unfair_lock_unlock(&lock);
}

#pragma mark What UIKit knows. On the main thread only

static BOOL isAppsOwn(UIWindow *window) {
    NSString *name = NSStringFromClass(window.class);
    return ![name hasPrefix:@"_"] && ![name hasPrefix:@"UIText"] && ![name hasPrefix:@"UIRemote"];
}

static UIWindowScene *sceneInFront(void) {
    UIWindowScene *front = nil;
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
        if (![scene isKindOfClass:UIWindowScene.class]) continue;
        if (!front || scene.activationState == UISceneActivationStateForegroundActive) front = (UIWindowScene *)scene;
    }
    return front;
}

static BOOL isCovered(CGPoint point, NSArray<UIWindow *> *windows, id<UICoordinateSpace> screen) {
    for (UIWindow *window in windows.reverseObjectEnumerator) {
        if (window.hidden || window.alpha < 0.05) continue;
        UIView *hit = [window hitTest:[window convertPoint:point fromCoordinateSpace:screen] withEvent:nil];
        if (!hit) continue;
        if (!isAppsOwn(window)) return YES;
        for (UIView *view = hit; view; view = view.superview) {
            if ([view isKindOfClass:UITabBar.class]) return YES;
            if ([NSStringFromClass(view.class) containsString:@"ContextMenu"]) return YES;
        }
        return NO;
    }
    return NO;
}

static NSArray<NSNumber *> *sides(CGRect frame) {
    return @[@(frame.origin.x), @(frame.origin.y), @(frame.size.width), @(frame.size.height)];
}

static void addBars(UIView *view, id<UICoordinateSpace> screen, NSMutableArray *bars) {
    if (view.hidden || view.alpha < 0.05) return;
    if ([view isKindOfClass:UINavigationBar.class] || [view isKindOfClass:UIToolbar.class]) {
        [bars addObject:sides([view convertRect:view.bounds toCoordinateSpace:screen])];
        return;
    }
    for (UIView *child in view.subviews) addBars(child, screen, bars);
}

static NSMutableDictionary *screenAt(NSArray<NSArray<NSNumber *> *> *points) {
    UIWindowScene *scene = sceneInFront();
    id<UICoordinateSpace> screen = scene.coordinateSpace;
    NSSortDescriptor *byLevel = [NSSortDescriptor sortDescriptorWithKey:@"windowLevel" ascending:YES];
    NSArray<UIWindow *> *windows = [scene.windows sortedArrayUsingDescriptors:@[byLevel]];
    UIWindow *app = nil;
    for (UIWindow *window in windows) {
        if (isAppsOwn(window) && !window.hidden && window.rootViewController) app = window;
    }

    NSInteger presented = 0;
    BOOL hasAlert = NO;
    UIViewController *front = app.rootViewController;
    while (front.presentedViewController && !front.presentedViewController.isBeingDismissed) {
        front = front.presentedViewController;
        presented++;
        if ([front isKindOfClass:UIAlertController.class]) hasAlert = YES;
    }
    NSMutableArray *bars = [NSMutableArray array];
    addBars(front.viewIfLoaded, screen, bars);
    NSMutableArray *covered = [NSMutableArray array];
    for (NSArray<NSNumber *> *point in points) {
        CGPoint at = CGPointMake(point[0].doubleValue, point[1].doubleValue);
        // What `||` gives is an int, which JSON would have as a number.
        [covered addObject:hasAlert || isCovered(at, windows, screen) ? @YES : @NO];
    }
    BOOL isActive = UIApplication.sharedApplication.applicationState == UIApplicationStateActive;
    return [@{
        @"active": @(isActive),
        @"covered": covered,
        @"bars": bars,
        @"presented": @(presented),
        @"screen": @[@(screen.bounds.size.width), @(screen.bounds.size.height)],
        @"safe": sides(UIEdgeInsetsInsetRect(screen.bounds, app.safeAreaInsets)),
    } mutableCopy];
}

#pragma mark The connection

static NSData *lineOf(NSDictionary *reply) {
    NSMutableData *line = [[NSJSONSerialization dataWithJSONObject:reply options:0 error:nil] mutableCopy];
    [line appendBytes:"\n" length:1];
    return line;
}

/// Nil when they are not a list of points.
static NSArray<NSArray<NSNumber *> *> *pointsIn(NSData *line) {
    NSArray *points = [NSJSONSerialization JSONObjectWithData:line options:0 error:nil];
    if (![points isKindOfClass:NSArray.class]) return nil;
    for (NSArray *point in points) {
        if (![point isKindOfClass:NSArray.class] || point.count != 2) return nil;
        for (id number in point) if (![number isKindOfClass:NSNumber.class]) return nil;
    }
    return points;
}

static NSData *answer(NSArray<NSArray<NSNumber *> *> *points) {
    __block NSMutableDictionary *reply;
    dispatch_sync(dispatch_get_main_queue(), ^{ reply = screenAt(points); });
    NSMutableArray *list = [NSMutableArray array];
    os_unfair_lock_lock(&lock);
    reply[@"nodes"] = [nodes copy];
    NSArray<NSData *> *kept = records.allValues;
    os_unfair_lock_unlock(&lock);
    for (NSData *data in kept) {
        const Record *record = data.bytes;
        [list addObject:@{
            @"node": @(record->node),
            @"instance": @(record->instance),
            @"order": @(record->order),
            @"x": @(record->x),
            @"y": @(record->y),
            @"width": @(record->width),
            @"height": @(record->height),
            @"opacity": @(record->opacity),
        }];
    }
    reply[@"records"] = list;
    return lineOf(reply);
}

static BOOL sendAll(int fd, NSData *data) {
    const char *bytes = data.bytes;
    for (size_t sent = 0; sent < data.length;) {
        ssize_t count = write(fd, bytes + sent, data.length - sent);
        if (count <= 0) return NO;
        sent += (size_t)count;
    }
    return YES;
}

/// Runs until the other side hangs up or sends something else.
static void serve(int fd, NSString *token) {
    if (!sendAll(fd, [[token stringByAppendingString:@"\n"] dataUsingEncoding:NSUTF8StringEncoding])) return;
    int copy = dup(fd);
    FILE *lines = copy < 0 ? NULL : fdopen(copy, "r");
    if (!lines) {
        if (copy >= 0) close(copy);
        return;
    }
    char *line = NULL;
    size_t capacity = 0;
    ssize_t length;
    while ((length = getline(&line, &capacity, lines)) > 0) {
        @autoreleasepool {
            NSArray<NSArray<NSNumber *> *> *points = pointsIn([NSData dataWithBytes:line length:(NSUInteger)length]);
            if (!points || !sendAll(fd, answer(points))) break;
        }
    }
    free(line);
    fclose(lines);
}

static void connectTo(int port, NSString *token) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    int on = 1;
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
    struct sockaddr_in address = {
        .sin_family = AF_INET, .sin_port = htons((uint16_t)port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    if (connect(fd, (struct sockaddr *)&address, sizeof address) == 0) serve(fd, token);
    close(fd);
}

__attribute__((constructor)) static void start(void) {
    const char *port = getenv("DROIDEX_TRACE_PORT"), *token = getenv("DROIDEX_TRACE_TOKEN");
    if (!port || !token) return;
    nodes = [NSMutableArray array];
    numbers = [NSMutableDictionary dictionary];
    records = [NSMutableDictionary dictionary];
    int number = atoi(port);
    NSString *word = @(token);
    // The app itself has no use for them.
    unsetenv("DROIDEX_TRACE_PORT");
    unsetenv("DROIDEX_TRACE_TOKEN");
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{ connectTo(number, word); });
}

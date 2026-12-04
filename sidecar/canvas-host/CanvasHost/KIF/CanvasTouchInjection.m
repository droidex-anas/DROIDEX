// In-process touch synthesis, distilled from KIF (Apache 2.0). See header.

#import "CanvasTouchInjection.h"
#import <mach/mach_time.h>
#import <objc/runtime.h>
#import <objc/message.h>

typedef struct __IOHIDEvent *IOHIDEventRef;

#define IOHIDEventFieldBase(type) (type << 16)
typedef double IOHIDFloat;
typedef UInt32 IOOptionBits;
typedef uint32_t IOHIDDigitizerTransducerType;
typedef uint32_t IOHIDEventField;
typedef uint32_t IOHIDEventType;

void IOHIDEventAppendEvent(IOHIDEventRef event, IOHIDEventRef childEvent);
void IOHIDEventSetIntegerValue(IOHIDEventRef event, IOHIDEventField field, int value);

enum {
    kIOHIDDigitizerTransducerTypeStylus = 0,
    kIOHIDDigitizerTransducerTypePuck,
    kIOHIDDigitizerTransducerTypeFinger,
    kIOHIDDigitizerTransducerTypeHand
};

enum {
    kIOHIDEventTypeDigitizer = 11,
};

enum {
    kIOHIDDigitizerEventRange   = 0x00000001,
    kIOHIDDigitizerEventTouch   = 0x00000002,
    kIOHIDDigitizerEventPosition = 0x00000004,
};

enum {
    kIOHIDEventFieldDigitizerIsDisplayIntegrated = IOHIDEventFieldBase(kIOHIDEventTypeDigitizer) + 23,
};

IOHIDEventRef IOHIDEventCreateDigitizerEvent(CFAllocatorRef allocator, AbsoluteTime timeStamp, IOHIDDigitizerTransducerType type,
                                             uint32_t index, uint32_t identity, uint32_t eventMask, uint32_t buttonMask,
                                             IOHIDFloat x, IOHIDFloat y, IOHIDFloat z, IOHIDFloat tipPressure, IOHIDFloat barrelPressure,
                                             Boolean range, Boolean touch, IOOptionBits options);
IOHIDEventRef IOHIDEventCreateDigitizerFingerEventWithQuality(CFAllocatorRef allocator, AbsoluteTime timeStamp,
                                                              uint32_t index, uint32_t identity, uint32_t eventMask,
                                                              IOHIDFloat x, IOHIDFloat y, IOHIDFloat z, IOHIDFloat tipPressure, IOHIDFloat twist,
                                                              IOHIDFloat minorRadius, IOHIDFloat majorRadius, IOHIDFloat quality, IOHIDFloat density, IOHIDFloat irregularity,
                                                              Boolean range, Boolean touch, IOOptionBits options);

static IOHIDEventRef canvas_IOHIDEventWithTouches(NSArray *touches) {
    uint64_t abTime = mach_absolute_time();
    AbsoluteTime timeStamp;
    timeStamp.hi = (UInt32)(abTime >> 32);
    timeStamp.lo = (UInt32)(abTime);

    IOHIDEventRef handEvent = IOHIDEventCreateDigitizerEvent(kCFAllocatorDefault,
                                                             timeStamp,
                                                             kIOHIDDigitizerTransducerTypeHand,
                                                             0, 0,
                                                             kIOHIDDigitizerEventTouch,
                                                             0, 0, 0, 0, 0, 0,
                                                             0,
                                                             true,
                                                             0);
    IOHIDEventSetIntegerValue(handEvent, kIOHIDEventFieldDigitizerIsDisplayIntegrated, true);

    for (UITouch *touch in touches)
    {
        uint32_t eventMask = (touch.phase == UITouchPhaseMoved) ? kIOHIDDigitizerEventPosition : (kIOHIDDigitizerEventRange | kIOHIDDigitizerEventTouch);
        uint32_t isTouching = (touch.phase == UITouchPhaseEnded) ? 0 : 1;

        CGPoint touchLocation = [touch locationInView:touch.window];

        IOHIDEventRef fingerEvent = IOHIDEventCreateDigitizerFingerEventWithQuality(kCFAllocatorDefault,
                                                                                    timeStamp,
                                                                                    (UInt32)[touches indexOfObject:touch] + 1,
                                                                                    2,
                                                                                    eventMask,
                                                                                    (IOHIDFloat)touchLocation.x,
                                                                                    (IOHIDFloat)touchLocation.y,
                                                                                    0.0, 0, 0,
                                                                                    5.0, 5.0,
                                                                                    1.0, 1.0, 1.0,
                                                                                    (IOHIDFloat)isTouching,
                                                                                    (IOHIDFloat)isTouching,
                                                                                    0);
        IOHIDEventSetIntegerValue(fingerEvent, kIOHIDEventFieldDigitizerIsDisplayIntegrated, 1);

        IOHIDEventAppendEvent(handEvent, fingerEvent);
        CFRelease(fingerEvent);
    }

    return handEvent;
}

@interface UITouch (CanvasPrivate)
- (void)setWindow:(UIWindow *)window;
- (void)setView:(UIView *)view;
- (void)setTapCount:(NSUInteger)tapCount;
- (void)setIsTap:(BOOL)isTap;
- (void)setTimestamp:(NSTimeInterval)timestamp;
- (void)setPhase:(UITouchPhase)touchPhase;
- (void)setGestureView:(UIView *)view;
- (void)_setLocationInWindow:(CGPoint)location resetPrevious:(BOOL)resetPrevious;
- (void)_setIsFirstTouchForView:(BOOL)firstTouchForView;
- (void)_setIsTapToClick:(BOOL)tapToClick;
- (void)_setHidEvent:(IOHIDEventRef)event;
@end

@interface UIEvent (CanvasPrivate)
- (void)_setHIDEvent:(IOHIDEventRef)event;
- (void)_setTimestamp:(NSTimeInterval)timestemp;
- (void)_clearTouches;
- (void)_addTouch:(UITouch *)touch forDelayedDelivery:(BOOL)delayedDelivery;
@end

@interface UIApplication (CanvasPrivate)
- (UIEvent *)_touchesEvent;
@end

@interface UIView (CanvasHitContext)
- (id)_hitTestWithContext:(id)context;
@end

typedef struct {
    unsigned int _firstTouchForView:1;
    unsigned int _isTap:1;
    unsigned int _isDelayed:1;
    unsigned int _sentTouchesEnded:1;
    unsigned int _abandonForwardingRecord:1;
} CanvasUITouchFlags;

@implementation UITouch (CanvasInjection)

- (void)canvas_initAtPoint:(CGPoint)point inWindow:(UIWindow *)window
{
    [self setWindow:window];
    [self setTapCount:1];
    [self _setLocationInWindow:point resetPrevious:YES];

    UIView *hitTestView = [UITouch canvas_hitTestViewInWindow:window atPoint:point];
    [self setView:hitTestView];
    [self setPhase:UITouchPhaseBegan];

    if ([self respondsToSelector:@selector(_setIsFirstTouchForView:)]) {
        [self _setIsFirstTouchForView:YES];
    } else {
        [self _setIsTapToClick:YES];
        Ivar flagsIvar = class_getInstanceVariable(object_getClass(self), "_touchFlags");
        ptrdiff_t touchFlagsOffset = ivar_getOffset(flagsIvar);
        char *flags = (__bridge void *)self + touchFlagsOffset;
        *flags = *flags | (char)0x01;
    }

    [self setTimestamp:[[NSProcessInfo processInfo] systemUptime]];

    if ([self respondsToSelector:@selector(setGestureView:)]) {
        [self setGestureView:hitTestView];
    }

    IOHIDEventRef event = canvas_IOHIDEventWithTouches(@[self]);
    [self _setHidEvent:event];
    CFRelease(event);
}

+ (UIView *)canvas_hitTestViewInWindow:(UIWindow *)window atPoint:(CGPoint)point
{
    UIView *hitTestView = [window hitTest:point withEvent:nil];

    if (@available(iOS 18.0, *)) {
        static Class UIHitTestContextClass;
        static SEL contextWithPointAndRadiusSel;
        static BOOL canCreateContext;
        static BOOL canHitTestWithContext;

        static dispatch_once_t onceToken;
        dispatch_once(&onceToken, ^{
            UIHitTestContextClass = NSClassFromString(@"_UIHitTestContext");
            contextWithPointAndRadiusSel = NSSelectorFromString(@"contextWithPoint:radius:");
            canCreateContext = UIHitTestContextClass && [UIHitTestContextClass respondsToSelector:contextWithPointAndRadiusSel];
            canHitTestWithContext = [[UIView class] instancesRespondToSelector:@selector(_hitTestWithContext:)];
        });

        if (canCreateContext && canHitTestWithContext) {
            id hitTestContext = ((id (*)(id, SEL, CGPoint, CGFloat))objc_msgSend)(UIHitTestContextClass, contextWithPointAndRadiusSel, point, 0);
            if (hitTestContext) {
                id foundResponder = NULL;
                UIView *currentView = hitTestView;
                while (foundResponder == NULL && currentView != NULL) {
                    foundResponder = [currentView _hitTestWithContext:hitTestContext];
                    currentView = [currentView superview];
                }
                if (foundResponder) {
                    return foundResponder;
                }
            }
        }
    }

    return hitTestView;
}

@end


@implementation CanvasTouchInjection

static NSMutableDictionary<NSNumber *, UITouch *> *activeTouches;
static dispatch_once_t activeTouchesOnce;

+ (UIWindow *)canvas_keyWindow
{
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
        if (![scene isKindOfClass:UIWindowScene.class]) continue;
        UIWindowScene *windowScene = (UIWindowScene *)scene;
        for (UIWindow *window in windowScene.windows) {
            if (window.isKeyWindow) return window;
        }
        if (windowScene.windows.count) return windowScene.windows.firstObject;
    }
    return UIApplication.sharedApplication.windows.firstObject;
}

+ (UIEvent *)canvas_eventWithTouches:(NSArray<UITouch *> *)touches
{
    UIEvent *event = [[UIApplication sharedApplication] _touchesEvent];
    [event _clearTouches];

    IOHIDEventRef hidEvent = canvas_IOHIDEventWithTouches(touches);
    [event _setHIDEvent:hidEvent];
    CFRelease(hidEvent);
    [event _setTimestamp:((UITouch *)touches[0]).timestamp];

    for (UITouch *aTouch in touches) {
        [event _addTouch:aTouch forDelayedDelivery:NO];
    }
    return event;
}

+ (void)canvas_sendTouch:(UITouch *)touch phase:(UITouchPhase)phase
{
    [touch setPhase:phase];
    [touch setTimestamp:[[NSProcessInfo processInfo] systemUptime]];
    IOHIDEventRef hidEvent = canvas_IOHIDEventWithTouches(@[touch]);
    [touch _setHidEvent:hidEvent];
    CFRelease(hidEvent);
    UIEvent *event = [self canvas_eventWithTouches:@[touch]];
    [[UIApplication sharedApplication] sendEvent:event];
}

+ (void)tapAtX:(double)x y:(double)y
{
    UIWindow *window = [self canvas_keyWindow];
    if (!window) return;
    CGPoint point = CGPointMake(x, y);
    UITouch *touch = [[UITouch alloc] init];
    [touch canvas_initAtPoint:point inWindow:window];
    [self canvas_sendTouch:touch phase:UITouchPhaseBegan];
    [self canvas_sendTouch:touch phase:UITouchPhaseEnded];
}

+ (NSMutableDictionary<NSNumber *, UITouch *> *)canvas_activeTouches
{
    dispatch_once(&activeTouchesOnce, ^{
        activeTouches = [NSMutableDictionary dictionary];
    });
    return activeTouches;
}

+ (void)touchDown:(NSInteger)touchId x:(double)x y:(double)y
{
    UIWindow *window = [self canvas_keyWindow];
    if (!window) return;
    UITouch *touch = [[UITouch alloc] init];
    [touch canvas_initAtPoint:CGPointMake(x, y) inWindow:window];
    [self canvas_activeTouches][@(touchId)] = touch;
    [self canvas_sendTouch:touch phase:UITouchPhaseBegan];
}

+ (void)touchMove:(NSInteger)touchId x:(double)x y:(double)y
{
    UITouch *touch = [self canvas_activeTouches][@(touchId)];
    if (!touch) return;
    [touch _setLocationInWindow:CGPointMake(x, y) resetPrevious:NO];
    [self canvas_sendTouch:touch phase:UITouchPhaseMoved];
}

+ (void)touchUp:(NSInteger)touchId x:(double)x y:(double)y
{
    UITouch *touch = [self canvas_activeTouches][@(touchId)];
    if (!touch) return;
    [touch _setLocationInWindow:CGPointMake(x, y) resetPrevious:NO];
    [self canvas_sendTouch:touch phase:UITouchPhaseEnded];
    [[self canvas_activeTouches] removeObjectForKey:@(touchId)];
}

@end

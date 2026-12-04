// In-process touch synthesis, distilled from KIF (Apache 2.0,
// github.com/kif-framework/KIF). Real UITouch/UIEvent objects injected through
// UIApplication sendEvent:, so SwiftUI gestures and controls behave as with a
// finger. Simulator host only; never ships in user designs.

#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

@interface CanvasTouchInjection : NSObject

/// One tap in window coordinates.
+ (void)tapAtX:(double)x y:(double)y;

/// Drag sequence control. touchId keys the finger across calls.
+ (void)touchDown:(NSInteger)touchId x:(double)x y:(double)y;
+ (void)touchMove:(NSInteger)touchId x:(double)x y:(double)y;
+ (void)touchUp:(NSInteger)touchId x:(double)x y:(double)y;

@end

NS_ASSUME_NONNULL_END

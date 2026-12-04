/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#import <Foundation/Foundation.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <CoreMedia/CoreMedia.h>
#import <IOSurface/IOSurface.h>
#include <atomic>
#include <memory>
#include <node_api.h>
#include <string>

struct SurfaceLease {
    IOSurfaceRef surface;
    explicit SurfaceLease(IOSurfaceRef value) : surface(value) {
        CFRetain(surface);
        IOSurfaceIncrementUseCount(surface);
    }
    void release() {
        if (!surface) return;
        IOSurfaceDecrementUseCount(surface);
        CFRelease(surface);
        surface = nullptr;
    }
    ~SurfaceLease() { release(); }
};

struct CaptureEvent {
    std::shared_ptr<std::atomic_bool> pending;
    std::unique_ptr<SurfaceLease> lease;
    double timestamp = 0;
    std::string error;
    ~CaptureEvent() { if (pending) *pending = false; }
};

static napi_value ReleaseSurface(napi_env env, napi_callback_info info) {
    void *data = nullptr;
    napi_get_cb_info(env, info, nullptr, nullptr, nullptr, &data);
    static_cast<SurfaceLease *>(data)->release();
    return nullptr;
}

static void Deliver(napi_env env, napi_value callback, void *, void *data) {
    std::unique_ptr<CaptureEvent> event(static_cast<CaptureEvent *>(data));
    if (!env || !callback) return;
    napi_value receiver;
    napi_get_undefined(env, &receiver);
    if (!event->lease) {
        napi_value message;
        if (napi_create_string_utf8(env, event->error.c_str(), NAPI_AUTO_LENGTH, &message) == napi_ok)
            napi_call_function(env, receiver, callback, 1, &message, nullptr);
        return;
    }

    auto surface = event->lease->surface;
    napi_value args[6];
    if (napi_get_null(env, &args[0]) != napi_ok ||
        napi_create_buffer_copy(env, sizeof(surface), &surface, nullptr, &args[1]) != napi_ok ||
        napi_create_uint32(env, static_cast<uint32_t>(IOSurfaceGetWidth(surface)), &args[2]) != napi_ok ||
        napi_create_uint32(env, static_cast<uint32_t>(IOSurfaceGetHeight(surface)), &args[3]) != napi_ok ||
        napi_create_double(env, event->timestamp, &args[4]) != napi_ok ||
        napi_create_function(env, nullptr, 0, ReleaseSurface, event->lease.get(), &args[5]) != napi_ok ||
        napi_wrap(env, args[5], event->lease.get(), [](napi_env, void *lease, void *) {
            delete static_cast<SurfaceLease *>(lease);
        }, nullptr, nullptr) != napi_ok) return;
    event->lease.release();
    napi_call_function(env, receiver, callback, 6, args, nullptr);
}

@interface ScreenCapture : NSObject <SCStreamOutput, SCStreamDelegate> {
    SCStream *_stream;
    SCStreamConfiguration *_configuration;
    napi_threadsafe_function _callback;
    std::shared_ptr<std::atomic_bool> _pending;
    BOOL _stopped;
}
- (instancetype)initWithCallback:(napi_threadsafe_function)callback;
- (void)startWindow:(BOOL)window source:(uint32_t)source;
- (void)configureWidth:(uint32_t)width height:(uint32_t)height fps:(uint32_t)fps;
- (void)stop;
@end

@implementation ScreenCapture
- (instancetype)initWithCallback:(napi_threadsafe_function)callback {
    if ((self = [super init])) {
        _callback = callback;
        _pending = std::make_shared<std::atomic_bool>(false);
    }
    return self;
}

- (void)fail:(NSString *)message {
    if (_stopped) return;
    auto event = std::make_unique<CaptureEvent>();
    event->error = message.UTF8String ?: "Screen capture failed";
    if (napi_call_threadsafe_function(_callback, event.get(), napi_tsfn_nonblocking) == napi_ok) event.release();
    [self stop];
}

- (void)configureWidth:(uint32_t)width height:(uint32_t)height fps:(uint32_t)fps {
    if (_stopped) return;
    SCStreamConfiguration *configuration = [[SCStreamConfiguration alloc] init];
    configuration.showsCursor = NO;
    configuration.width = width;
    configuration.height = height;
    configuration.pixelFormat = kCVPixelFormatType_32BGRA;
    configuration.colorSpaceName = kCGColorSpaceSRGB;
    configuration.minimumFrameInterval = CMTimeMake(1, static_cast<int32_t>(fps));
    _configuration = configuration;
    if (_stream) {
        [_stream updateConfiguration:configuration completionHandler:^(NSError *error) {
            if (error) dispatch_async(dispatch_get_main_queue(), ^{ [self fail:error.localizedDescription]; });
        }];
    }
}

- (void)startWindow:(BOOL)window source:(uint32_t)source {
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:NO
        completionHandler:^(SCShareableContent *content, NSError *error) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (self->_stopped) return;
                if (error) { [self fail:error.localizedDescription]; return; }
                SCContentFilter *filter = nil;
                if (window) {
                    for (SCWindow *candidate in content.windows) {
                        if (candidate.windowID != source) continue;
                        filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:candidate];
                        break;
                    }
                } else {
                    for (SCDisplay *candidate in content.displays) {
                        if (candidate.displayID != source) continue;
                        filter = [[SCContentFilter alloc] initWithDisplay:candidate excludingWindows:@[]];
                        break;
                    }
                }
                if (!filter) { [self fail:@"The selected screen or window is no longer available"]; return; }

                self->_stream = [[SCStream alloc] initWithFilter:filter configuration:self->_configuration delegate:self];
                NSError *outputError = nil;
                if (![self->_stream addStreamOutput:self type:SCStreamOutputTypeScreen
                    sampleHandlerQueue:dispatch_get_main_queue() error:&outputError]) {
                    [self fail:outputError.localizedDescription];
                    return;
                }
                SCStream *stream = self->_stream;
                [stream startCaptureWithCompletionHandler:^(NSError *startError) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        if (self->_stopped) { [stream stopCaptureWithCompletionHandler:nil]; return; }
                        if (startError) [self fail:startError.localizedDescription];
                    });
                }];
            });
        }];
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
    if (_stopped || type != SCStreamOutputTypeScreen || !CMSampleBufferIsValid(sample)) return;
    NSArray<NSDictionary *> *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, false);
    NSNumber *status = attachments.firstObject[SCStreamFrameInfoStatus];
    if (!status || status.integerValue != SCFrameStatusComplete) return;
    CVImageBufferRef image = CMSampleBufferGetImageBuffer(sample);
    if (!image) return;
    IOSurfaceRef surface = CVPixelBufferGetIOSurface(image);
    if (!surface || _pending->exchange(true)) return;
    auto event = std::make_unique<CaptureEvent>();
    event->pending = _pending;
    event->lease = std::make_unique<SurfaceLease>(surface);
    event->timestamp = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample)) * 1000000;
    if (napi_call_threadsafe_function(_callback, event.get(), napi_tsfn_nonblocking) == napi_ok) event.release();
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    dispatch_async(dispatch_get_main_queue(), ^{ [self fail:error.localizedDescription]; });
}

- (void)stop {
    if (_stopped) return;
    _stopped = YES;
    SCStream *stream = _stream;
    _stream = nil;
    if (stream) [stream stopCaptureWithCompletionHandler:nil];
    napi_release_threadsafe_function(_callback, napi_tsfn_release);
}
@end

static napi_value StopCapture(napi_env env, napi_callback_info info) {
    napi_value receiver;
    napi_get_cb_info(env, info, nullptr, nullptr, &receiver, nullptr);
    void *data = nullptr;
    if (napi_unwrap(env, receiver, &data) == napi_ok) [(__bridge ScreenCapture *)data stop];
    return nullptr;
}

static napi_value ConfigureCapture(napi_env env, napi_callback_info info) {
    size_t count = 3;
    napi_value args[3], receiver;
    napi_get_cb_info(env, info, &count, args, &receiver, nullptr);
    uint32_t width, height, fps;
    void *data = nullptr;
    if (count == 3 && napi_unwrap(env, receiver, &data) == napi_ok &&
        napi_get_value_uint32(env, args[0], &width) == napi_ok &&
        napi_get_value_uint32(env, args[1], &height) == napi_ok &&
        napi_get_value_uint32(env, args[2], &fps) == napi_ok && width && height && fps) {
        [(__bridge ScreenCapture *)data configureWidth:width height:height fps:fps];
    }
    return nullptr;
}

static napi_value StartCapture(napi_env env, napi_callback_info info) {
    size_t count = 6;
    napi_value args[6], name, result;
    bool window;
    uint32_t source, width, height, fps;
    napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
    if (count != 6 || napi_get_value_bool(env, args[0], &window) != napi_ok ||
        napi_get_value_uint32(env, args[1], &source) != napi_ok ||
        napi_get_value_uint32(env, args[2], &width) != napi_ok ||
        napi_get_value_uint32(env, args[3], &height) != napi_ok ||
        napi_get_value_uint32(env, args[4], &fps) != napi_ok || !width || !height || !fps ||
        napi_create_string_utf8(env, "VesktopScreenCapture", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_object(env, &result) != napi_ok) {
        napi_throw_type_error(env, nullptr, "Invalid native screen capture options");
        return nullptr;
    }
    napi_threadsafe_function callback;
    if (napi_create_threadsafe_function(env, args[5], nullptr, name, 0, 1, nullptr, nullptr, nullptr, Deliver, &callback) != napi_ok) {
        napi_throw_error(env, nullptr, "Could not initialize native screen capture");
        return nullptr;
    }
    napi_unref_threadsafe_function(env, callback);
    ScreenCapture *capture = [[ScreenCapture alloc] initWithCallback:callback];
    void *retained = (__bridge_retained void *)capture;
    if (napi_wrap(env, result, retained, [](napi_env, void *data, void *) {
        ScreenCapture *capture = (__bridge_transfer ScreenCapture *)data;
        [capture stop];
    }, nullptr, nullptr) != napi_ok) {
        [(__bridge_transfer ScreenCapture *)retained stop];
        napi_throw_error(env, nullptr, "Could not retain native screen capture");
        return nullptr;
    }
    const napi_property_descriptor methods[] = {
        { "stop", nullptr, StopCapture, nullptr, nullptr, nullptr, napi_default, nullptr },
        { "configure", nullptr, ConfigureCapture, nullptr, nullptr, nullptr, napi_default, nullptr }
    };
    if (napi_define_properties(env, result, 2, methods) != napi_ok) {
        [capture stop];
        napi_throw_error(env, nullptr, "Could not create native screen capture controls");
        return nullptr;
    }
    [capture configureWidth:width height:height fps:fps];
    [capture startWindow:window source:source];
    return result;
}

NAPI_MODULE_INIT() {
    napi_value start;
    napi_create_function(env, "start", NAPI_AUTO_LENGTH, StartCapture, nullptr, &start);
    napi_set_named_property(env, exports, "start", start);
    return exports;
}

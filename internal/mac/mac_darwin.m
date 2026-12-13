//go:build cgo && !ios && !server

#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>
#import "mac.h"
#import "_cgo_export.h"

void *tinyPaths(size_t count) {
    return [[NSMutableArray alloc] initWithCapacity:count];
}

void tinyAddPath(void *list, const void *bytes, size_t length) {
    NSString *path = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
    if (path) {
        [(NSMutableArray *)list addObject:path];
        [path release];
    }
}

void tinyReleasePaths(void *list) {
    [(NSArray *)list release];
}

static NSArray<NSString *> *recentFolders;

// Take ownership of the array from tinyPaths. Menu items retain their own paths
// so a workspace change cannot redirect a click in an already open menu.
void tinySetRecent(void *list) {
    [recentFolders release];
    recentFolders = list;
}

@interface TinyVSCDock : NSObject
@end

@implementation TinyVSCDock
+ (void)openRecent:(NSMenuItem *)item {
    NSString *folder = item.representedObject;
    tinyDockOpen((char *)folder.UTF8String);
}

+ (void)openWindow:(NSMenuItem *)item {
    tinyDockOpen(NULL);
}
@end

// AppKit adds open windows and standard actions around this menu.
static NSMenu *dockMenu(id delegate, SEL selector, NSApplication *app) {
    NSMenu *menu = [[[NSMenu alloc] init] autorelease];
    NSFileManager *files = [NSFileManager defaultManager];
    for (NSString *folder in recentFolders) {
        BOOL directory = NO;
        if (![files fileExistsAtPath:folder isDirectory:&directory] || !directory) {
            continue;
        }
        NSMenuItem *item = [menu addItemWithTitle:folder.stringByAbbreviatingWithTildeInPath
                                           action:@selector(openRecent:) keyEquivalent:@""];
        item.representedObject = folder;
        item.target = [TinyVSCDock class];
        if (menu.numberOfItems == 7) {
            break;
        }
    }
    if (menu.numberOfItems) {
        [menu addItem:[NSMenuItem separatorItem]];
    }
    NSMenuItem *item = [menu addItemWithTitle:@"New Window" action:@selector(openWindow:) keyEquivalent:@""];
    item.target = [TinyVSCDock class];
    return menu;
}

void tinyInstallDockMenu(void) {
    id<NSApplicationDelegate> delegate = NSApp.delegate;
    SEL selector = @selector(applicationDockMenu:);
    if (!delegate || [delegate respondsToSelector:selector]) {
        return;
    }
    // Extend Wails' delegate only if the optional method is missing. Refresh
    // AppKit's cached delegate capabilities without replacing the delegate.
    if (class_addMethod(object_getClass(delegate), selector, (IMP)dockMenu, "@@:@")) {
        NSApp.delegate = delegate;
    }
}

void tinyBadge(long count) {
    @autoreleasepool {
        NSApp.dockTile.badgeLabel = count > 0 ? [NSString stringWithFormat:@"%ld", count] : nil;
    }
}

void tinyDroppedPaths(uintptr_t handle) {
    @autoreleasepool {
        NSPasteboard *board = [NSPasteboard pasteboardWithName:NSPasteboardNameDrag];
        for (NSURL *url in [board readObjectsForClasses:@[[NSURL class]] options:nil]) {
            // Finder can provide file reference URLs rather than path URLs.
            if (url.isFileURL) {
                NSString *path = url.filePathURL.path;
                if (path) {
                    tinyDroppedPath(handle, (char *)path.UTF8String);
                }
            }
        }
    }
}

@interface TinyVSCFileDragSource : NSObject <NSDraggingSource>
@end

@implementation TinyVSCFileDragSource
- (NSDragOperation)draggingSession:(NSDraggingSession *)session
    sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
    // A destination must never move files out of the project.
    return NSDragOperationCopy;
}
@end

const char *tinyStartDrag(void *window, void *list, const void *bytes, size_t length, double scale) {
    @autoreleasepool {
        NSWindow *target = window;
        NSView *view = target.contentView;
        if (!view) {
            return "the window has no content view";
        }
        NSArray<NSString *> *paths = list;
        if (!paths.count) {
            return "a file drag needs paths and an image";
        }
        NSData *data = [NSData dataWithBytes:bytes length:length];
        NSImage *image = [[[NSImage alloc] initWithData:data] autorelease];
        if (!image) {
            return "the drag image is not an image";
        }
        NSSize pixels = image.size;
        NSSize size = NSMakeSize(pixels.width / scale, pixels.height / scale);
        image.size = size;
        NSPoint cursor = target.mouseLocationOutsideOfEventStream;
        NSPoint origin = [view convertPoint:cursor fromView:nil];
        if (!view.isFlipped) {
            origin.y -= size.height;
        }
        NSRect frame = NSMakeRect(origin.x, origin.y, size.width, size.height);
        NSMutableArray *items = [NSMutableArray arrayWithCapacity:paths.count];
        for (NSString *path in paths) {
            NSURL *url = [NSURL fileURLWithPath:path];
            NSDraggingItem *item = [[[NSDraggingItem alloc] initWithPasteboardWriter:url] autorelease];
            [item setDraggingFrame:frame contents:image];
            [items addObject:item];
        }
        // The WebKit event has already returned by the time the RPC arrives.
        NSEvent *event = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDragged
                                            location:cursor modifierFlags:0
                                           timestamp:NSApp.currentEvent.timestamp
                                        windowNumber:target.windowNumber context:nil
                                         eventNumber:0 clickCount:1 pressure:1];
        if (!event) {
            return "cannot start the drag";
        }
        TinyVSCFileDragSource *source = [[[TinyVSCFileDragSource alloc] init] autorelease];
        [view beginDraggingSessionWithItems:items event:event source:source];
        return NULL;
    }
}

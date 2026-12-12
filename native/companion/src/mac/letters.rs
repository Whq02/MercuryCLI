use super::{Owned, Ref};
use crate::{
    Frame,
    paint::{Face, Label},
};
use objc2::{class, msg_send, runtime::AnyObject};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::NSString;
use std::ptr;

#[link(name = "CoreText", kind = "framework")]
unsafe extern "C" {
    static kCTFontAttributeName: Ref;
    static kCTForegroundColorFromContextAttributeName: Ref;
    static kCFBooleanTrue: Ref;
    fn CFAttributedStringCreate(allocator: Ref, text: Ref, attrs: Ref) -> Ref;
    fn CTLineCreateWithAttributedString(text: Ref) -> Ref;
    fn CTLineGetTypographicBounds(line: Ref, ascent: *mut f64, descent: *mut f64, leading: *mut f64) -> f64;
    fn CTLineDraw(line: Ref, context: Ref);
    fn CGBitmapContextCreate(pixels: Ref, width: usize, height: usize, bits: usize, row: usize, space: Ref, flags: u32) -> Ref;
    fn CGContextSetTextPosition(context: Ref, x: f64, y: f64);
    fn CGContextSetRGBFillColor(context: Ref, r: f64, g: f64, b: f64, a: f64);
    fn CGContextScaleCTM(context: Ref, x: f64, y: f64);
    fn CGContextClipToRect(context: Ref, rect: CGRect);
    fn CGContextSetAlpha(context: Ref, alpha: f64);
}

pub struct Letters;

impl Letters {
    fn run(text: &str, face: Face) -> Option<Owned> {
        unsafe {
            let string = NSString::from_str(text);
            let size = match face {
                Face::Shortcut => 12.0f64,
                _ => 15.0,
            };
            let weight = match face {
                Face::Body => 0.0f64,
                _ => 0.3,
            };
            let font: *mut AnyObject = msg_send![class!(NSFont), systemFontOfSize: size, weight: weight];
            let keys = [kCTFontAttributeName.cast::<AnyObject>(), kCTForegroundColorFromContextAttributeName.cast::<AnyObject>()];
            let values = [font, kCFBooleanTrue.cast::<AnyObject>()];
            let attrs: *mut AnyObject = msg_send![class!(NSDictionary), dictionaryWithObjects: values.as_ptr(), forKeys: keys.as_ptr(), count: keys.len()];
            let content = Owned::new(CFAttributedStringCreate(ptr::null_mut(), ptr::from_ref(&*string).cast_mut().cast(), attrs.cast())).ok()?;
            Owned::new(CTLineCreateWithAttributedString(content.0)).ok()
        }
    }

    pub fn measure(text: &str, face: Face) -> f64 {
        Self::run(text, face).map_or(0., |line| unsafe { CTLineGetTypographicBounds(line.0, ptr::null_mut(), ptr::null_mut(), ptr::null_mut()) })
    }

    pub fn draw(frame: &mut Frame, scale: f64, label: Label) {
        unsafe {
            let Some(line) = Self::run(label.text, label.face) else {
                return;
            };
            let Ok(space) = Owned::new(super::CGColorSpaceCreateWithName(super::kCGColorSpaceSRGB)) else {
                return;
            };
            let Ok(ctx) = Owned::new(CGBitmapContextCreate(frame.pixels.as_mut_ptr().cast(), frame.width, frame.height, 8, frame.width * 4, space.0, 0x2002))
            else {
                return;
            };
            let mut ascent = 0.;
            let mut descent = 0.;
            CTLineGetTypographicBounds(line.0, &mut ascent, &mut descent, ptr::null_mut());
            let y = frame.height as f64 / scale - label.center;
            CGContextScaleCTM(ctx.0, scale, scale);
            CGContextClipToRect(ctx.0, CGRect::new(CGPoint::new(label.left, y - 11.), CGSize::new(label.right - label.left, 22.)));
            CGContextSetTextPosition(ctx.0, label.x, ((y - (ascent - descent) / 2.) * scale).round() / scale);
            let [r, g, b] = label.face.ink();
            CGContextSetRGBFillColor(ctx.0, r, g, b, 1.);
            CGContextSetAlpha(ctx.0, label.alpha.clamp(0., 1.));
            CTLineDraw(line.0, ctx.0);
        }
    }
}

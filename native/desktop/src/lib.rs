use std::cmp::Ordering as CmpOrdering;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::thread::sleep;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use napi::bindgen_prelude::*;
use napi::Task;
use mercury_boundary::{Guarded, export};

mod keys;
#[cfg(any(target_os = "macos", windows))]
mod operator;
mod png;
#[cfg(target_os = "macos")]
mod ocr_mac;
#[cfg(windows)]
mod ocr_win;
#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
mod ocr_worker;

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as imp;

#[cfg(windows)]
mod win;
#[cfg(windows)]
use win as imp;

#[cfg(target_os = "linux")]
mod x11;
#[cfg(target_os = "linux")]
use x11 as imp;

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
mod none;
#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
use none as imp;

use keys::{Button, KeyName, Modifier};

pub const DRAG_STEPS: u32 = 16;
pub const DRAG_STEP_MS: u64 = 8;
pub const DRAG_HOLD_MS: u64 = 60;
pub const DRAG_NUDGE_PT: f64 = 0.05;
pub const TYPE_GAP_DEFAULT_MS: u32 = 4;
pub const TYPE_GAP_CAP_MS: u32 = 1000;
pub const ABORTED: &str = "aborted";
pub const TREE_BUDGET_MS: u64 = 6000;
pub const TREE_VALUE_CHARS: usize = 300;
pub const ELEMENT_NOT_UNIQUE: &str = "the element is no longer unique in a complete window tree — read tree again";
pub const SCROLL_UNSUPPORTED: &str = "the element does not scroll into view through the accessibility API — scroll with the wheel instead";
pub const VALUE_UNSUPPORTED: &str = "the element does not accept a value through the accessibility API — type into it instead";
pub const SECURE_NOT_READ_BACK: &str = "a secure field is not read back";
pub const WHEEL_FAILED: &str = "the element has no scroll-into-view action and the wheel did not bring it into view";
pub const NOT_IN_FRONT: &str = "the application is not in front — focus it first";
pub const ROAD_ACTION: &str = "action";
pub const ROAD_WHEEL: &str = "wheel";
pub const SCROLL_SETTLE_MS: u64 = 60;
pub const SCROLL_SETTLE_READS: u32 = 5;
pub const SCROLL_WHEEL_STEPS: u32 = 24;
pub const SCROLL_WHEEL_LINES: i32 = 5;

#[export(object)]
#[derive(Clone)]
pub struct PermissionsAnswer {
    pub session: String,
    pub screen_capture: String,
    pub input: String,
    pub reason: Option<String>,
}

#[export(object)]
#[derive(Clone)]
pub struct DisplayRecord {
    pub index: u32,
    pub id: String,
    pub origin_x: f64,
    pub origin_y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
    pub primary: bool,
    pub work: Option<BoundsRecord>,
}

#[export(object)]
pub struct DisplaysAnswer {
    pub displays: Vec<DisplayRecord>,
    pub reason: Option<String>,
}

#[export(object)]
pub struct CaptureAnswer {
    pub png: Buffer,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
    pub display: u32,
    pub display_id: String,
    pub origin_x: f64,
    pub origin_y: f64,
    pub captured_at: f64,
}

#[export(object)]
#[derive(Clone)]
pub struct BoundsRecord {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[export(object)]
pub struct ApplicationAnswer {
    pub identity: Option<String>,
    pub name: Option<String>,
    pub pid: Option<u32>,
    pub title: Option<String>,
    pub bounds: Option<BoundsRecord>,
    pub window_id: Option<String>,
    pub tty: Option<String>,
    pub bundle_path: Option<String>,
    pub reason: Option<String>,
}

impl ApplicationAnswer {
    pub fn refused(reason: &str) -> ApplicationAnswer {
        ApplicationAnswer { identity: None, name: None, pid: None, title: None, bounds: None, window_id: None, tty: None, bundle_path: None, reason: Some(reason.to_string()) }
    }

    pub fn found(identity: String, name: Option<String>, pid: Option<u32>, title: Option<String>, bounds: Option<BoundsRecord>) -> ApplicationAnswer {
        ApplicationAnswer { identity: Some(identity), name, pid, title, bounds, window_id: None, tty: None, bundle_path: None, reason: None }
    }
}

#[export(object)]
#[derive(Clone)]
pub struct TreeElement {
    pub depth: u32,
    pub role: String,
    pub title: Option<String>,
    pub value: Option<String>,
    pub frame: Option<BoundsRecord>,
    pub focused: Option<bool>,
    pub nth: Option<u32>,
    pub offscreen: Option<bool>,
}

#[export(object)]
pub struct TreeAnswer {
    pub elements: Vec<TreeElement>,
    pub focused: Option<TreeElement>,
    pub truncated: bool,
    pub reason: Option<String>,
    pub scope: Option<String>,
    pub web_content: Option<String>,
    pub web_accessibility: Option<bool>,
    pub web_surface: Option<bool>,
    pub window_id: Option<String>,
}

impl TreeAnswer {
    pub fn refused(reason: &str) -> TreeAnswer {
        TreeAnswer { elements: Vec::new(), focused: None, truncated: false, reason: Some(reason.to_string()), scope: None, web_content: None, web_accessibility: None, web_surface: None, window_id: None }
    }
}

pub fn clipped(text: String, cap: usize) -> String {
    if text.chars().count() <= cap {
        return text;
    }
    let mut kept: String = text.chars().take(cap).collect();
    kept.push('…');
    kept
}

pub fn same_frame(a: &Option<BoundsRecord>, b: &Option<BoundsRecord>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => a.x == b.x && a.y == b.y && a.width == b.width && a.height == b.height,
        _ => false,
    }
}

fn hidden_along(start: f64, length: f64, from: f64, extent: f64) -> i32 {
    let end = start + length;
    let far = from + extent;
    if length <= 1.0 {
        if end >= far - 1.0 { 1 } else if start <= from + 1.0 { -1 } else { 0 }
    } else if length >= extent {
        if start > far - 1.0 { 1 } else if end < from + 1.0 { -1 } else { 0 }
    } else if end > far - 1.0 {
        1
    } else if start < from + 1.0 {
        -1
    } else {
        0
    }
}

pub fn hidden_by(frame: &BoundsRecord, viewport: &BoundsRecord) -> (i32, i32) {
    (hidden_along(frame.x, frame.width, viewport.x, viewport.width), hidden_along(frame.y, frame.height, viewport.y, viewport.height))
}

pub fn wheel_words(x: f64, y: f64) -> String {
    format!("scrolled with the wheel at ({x:.0}, {y:.0}) — the cursor moved")
}

pub fn covered_words(x: f64, y: f64) -> String {
    format!("the wheel stopped: the window under the cursor at ({x:.0}, {y:.0}) belongs to another application — bring the application in front")
}

pub fn number_words(number: f64) -> String {
    if number.fract() == 0.0 && number.abs() < 1e15 { format!("{}", number as i64) } else { format!("{number}") }
}

pub const WEB_FRAMEWORKS: [&str; 2] = ["Chrome", "Gecko"];

pub fn windows_control_type(kind: i32) -> &'static str {
    match kind {
        50000 => "Button",
        50001 => "Calendar",
        50002 => "CheckBox",
        50003 => "ComboBox",
        50004 => "Edit",
        50005 => "Hyperlink",
        50006 => "Image",
        50007 => "ListItem",
        50008 => "List",
        50009 => "Menu",
        50010 => "MenuBar",
        50011 => "MenuItem",
        50012 => "ProgressBar",
        50013 => "RadioButton",
        50014 => "ScrollBar",
        50015 => "Slider",
        50016 => "Spinner",
        50017 => "StatusBar",
        50018 => "Tab",
        50019 => "TabItem",
        50020 => "Text",
        50021 => "ToolBar",
        50022 => "ToolTip",
        50023 => "Tree",
        50024 => "TreeItem",
        50025 => "Custom",
        50026 => "Group",
        50027 => "Thumb",
        50028 => "DataGrid",
        50029 => "DataItem",
        50030 => "Document",
        50031 => "SplitButton",
        50032 => "Window",
        50033 => "Pane",
        50034 => "Header",
        50035 => "HeaderItem",
        50036 => "Table",
        50037 => "TitleBar",
        50038 => "Separator",
        50039 => "SemanticZoom",
        50040 => "AppBar",
        _ => "Unknown",
    }
}

pub fn windows_role(kind: i32, framework: &str, password: bool, scrolls: bool, dialog: bool, switch: bool) -> String {
    let word = match kind {
        50000 => "AXButton",
        50002 => "AXCheckBox",
        50003 => "AXComboBox",
        50004 => "AXTextField",
        50005 => "AXLink",
        50006 => "AXImage",
        50007 | 50024 | 50029 => "AXRow",
        50008 => "AXList",
        50009 => "AXMenu",
        50010 => "AXMenuBar",
        50011 => "AXMenuItem",
        50012 => "AXProgressIndicator",
        50013 => "AXRadioButton",
        50014 => "AXScrollBar",
        50015 => "AXSlider",
        50016 => "AXIncrementor",
        50018 => "AXTabGroup",
        50020 => "AXStaticText",
        50021 => "AXToolbar",
        50022 => "AXHelpTag",
        50023 => "AXOutline",
        50025 | 50026 | 50033 => "AXGroup",
        50028 | 50036 => "AXTable",
        50030 => if WEB_FRAMEWORKS.contains(&framework) { "AXWebArea" } else { "AXTextArea" },
        50031 => "AXMenuButton",
        50032 => "AXWindow",
        50038 => "AXSplitter",
        _ => windows_control_type(kind),
    };
    match (word, password, scrolls, dialog) {
        ("AXButton", _, _, false) if switch => "AXCheckBox (AXSwitch)".to_string(),
        ("AXTextField", true, _, _) => "AXTextField (AXSecureTextField)".to_string(),
        ("AXGroup", _, true, false) => "AXScrollArea".to_string(),
        ("AXWindow", _, _, true) => "AXWindow (AXDialog)".to_string(),
        (_, _, _, true) => format!("{word} (AXApplicationDialog)"),
        _ => word.to_string(),
    }
}

#[cfg(test)]
mod windows_role_tests {
    use super::windows_role;
    #[test]
    fn control_types_map_onto_the_tool_s_role_words_where_one_exists() {
        assert_eq!(windows_role(50000, "Win32", false, false, false, false), "AXButton");
        assert_eq!(windows_role(50000, "Chrome", false, false, false, true), "AXCheckBox (AXSwitch)");
        assert_eq!(windows_role(50000, "Chrome", false, false, true, true), "AXButton (AXApplicationDialog)");
        assert_eq!(windows_role(50002, "Chrome", false, false, false, true), "AXCheckBox");
        assert_eq!(windows_role(50004, "Chrome", false, false, false, false), "AXTextField");
        assert_eq!(windows_role(50004, "Chrome", true, false, false, false), "AXTextField (AXSecureTextField)");
        assert_eq!(windows_role(50020, "Chrome", false, false, false, false), "AXStaticText");
        assert_eq!(windows_role(50030, "Chrome", false, true, false, false), "AXWebArea");
        assert_eq!(windows_role(50030, "Gecko", false, false, false, false), "AXWebArea");
        assert_eq!(windows_role(50030, "Win32", false, true, false, false), "AXTextArea");
        assert_eq!(windows_role(50033, "Win32", false, true, false, false), "AXScrollArea");
        assert_eq!(windows_role(50033, "Win32", false, false, false, false), "AXGroup");
        assert_eq!(windows_role(50032, "Win32", false, false, true, false), "AXWindow (AXDialog)");
        assert_eq!(windows_role(50025, "Chrome", false, false, true, false), "AXGroup (AXApplicationDialog)");
        assert_eq!(windows_role(50019, "XAML", false, false, false, false), "TabItem");
        assert_eq!(windows_role(0, "", false, false, false, false), "Unknown");
    }
}

#[cfg(test)]
mod scroll_tests {
    use super::{hidden_by, same_frame, BoundsRecord};
    #[test]
    fn an_edge_clamped_strip_scrolls_down_and_a_frame_above_scrolls_up() {
        let viewport = BoundsRecord { x: 0.0, y: 30.0, width: 1440.0, height: 956.0 };
        assert_eq!(hidden_by(&BoundsRecord { x: 1050.0, y: 985.0, width: 105.0, height: 1.0 }, &viewport), (0, 1));
        assert_eq!(hidden_by(&BoundsRecord { x: 1050.0, y: 30.0, width: 105.0, height: 1.0 }, &viewport), (0, -1));
        assert_eq!(hidden_by(&BoundsRecord { x: 100.0, y: 400.0, width: 300.0, height: 1.0 }, &viewport), (0, 0));
        assert_eq!(hidden_by(&BoundsRecord { x: 1439.0, y: 400.0, width: 1.0, height: 40.0 }, &viewport), (1, 0));
        assert_eq!(hidden_by(&BoundsRecord { x: 0.0, y: 400.0, width: 1.0, height: 40.0 }, &viewport), (-1, 0));
        assert_eq!(hidden_by(&BoundsRecord { x: 100.0, y: 1200.0, width: 300.0, height: 20.0 }, &viewport), (0, 1));
        assert_eq!(hidden_by(&BoundsRecord { x: 100.0, y: 10.0, width: 300.0, height: 20.0 }, &viewport), (0, -1));
        assert_eq!(hidden_by(&BoundsRecord { x: 100.0, y: 400.0, width: 300.0, height: 20.0 }, &viewport), (0, 0));
        assert_eq!(hidden_by(&BoundsRecord { x: 100.0, y: 100.0, width: 300.0, height: 3000.0 }, &viewport), (0, 0));
        assert_eq!(hidden_by(&BoundsRecord { x: 100.0, y: 2000.0, width: 300.0, height: 3000.0 }, &viewport), (0, 1));
        assert_eq!(hidden_by(&BoundsRecord { x: 1500.0, y: 400.0, width: 300.0, height: 20.0 }, &viewport), (1, 0));
        assert!(same_frame(&None, &None) && !same_frame(&None, &Some(viewport.clone())));
        assert_eq!(super::number_words(1.0), "1");
        assert_eq!(super::number_words(0.5), "0.5");
    }
}

pub fn tree_child_order(children: &[(bool, bool)], window_only: bool) -> Vec<usize> {
    let mut order: Vec<usize> = (0..children.len()).filter(|i| !window_only || children[*i].0).collect();
    order.sort_by_key(|i| (!children[*i].0, children[*i].1));
    order
}

#[cfg(test)]
mod tree_order_tests {
    use super::tree_child_order;
    #[test]
    fn focused_window_precedes_other_windows_and_menus() {
        let children = [(false, true), (false, false), (true, false), (false, false)];
        assert_eq!(tree_child_order(&children, false), vec![2, 1, 3, 0]);
        assert_eq!(tree_child_order(&children, true), vec![2]);
        assert!(tree_child_order(&[(false, false)], true).is_empty());
    }
}

pub const UNANSWERED_REASON: &str = "an element whose children could not be read (its application did not answer)";

pub fn ax_children_unanswered(status: i32) -> bool {
    status == -25204
}

pub fn uia_children_unanswered(hresult: i32) -> bool {
    hresult as u32 == 0x8013_1505
}

#[cfg(test)]
mod unanswered_tests {
    use super::{ax_children_unanswered, uia_children_unanswered};
    #[test]
    fn only_a_message_that_failed_leaves_a_child_list_unread() {
        assert!(ax_children_unanswered(-25204));
        for status in [0, -25200, -25201, -25202, -25205, -25208, -25211, -25212] {
            assert!(!ax_children_unanswered(status));
        }
        assert!(uia_children_unanswered(0x8013_1505u32 as i32));
        for hresult in [0u32, 0x8004_0201, 0x8004_0204, 0x8013_1509, 0x8000_4005] {
            assert!(!uia_children_unanswered(hresult as i32));
        }
    }
}
#[export(object)]
pub struct CursorAnswer {
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub display: Option<u32>,
    pub reason: Option<String>,
}

#[export(object)]
pub struct HeldAnswer {
    pub buttons: Vec<String>,
    pub keys: Vec<String>,
}

#[derive(Default)]
struct Held {
    buttons: Vec<Button>,
    keys: Vec<KeyName>,
}

static HELD: OnceLock<Mutex<Held>> = OnceLock::new();
static CANCEL: AtomicBool = AtomicBool::new(false);

fn held_state() -> MutexGuard<'static, Held> {
    match HELD.get_or_init(|| Mutex::new(Held::default())).lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn held_modifiers() -> Vec<Modifier> {
    held_state().keys.iter().filter_map(|key| key.modifier()).collect()
}

fn reason(text: String) -> Error {
    Error::from_reason(text)
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

fn grant_ok(grant: &str) -> bool {
    grant == "granted" || grant == "not-required"
}

fn desktop_session(permissions: &PermissionsAnswer) -> std::result::Result<(), String> {
    if permissions.session == "desktop" {
        return Ok(());
    }
    Err(permissions
        .reason
        .clone()
        .unwrap_or_else(|| format!("no desktop session to drive (the session is {})", permissions.session)))
}

fn grant_refusal(what: &str, grant: &str, permissions: &PermissionsAnswer) -> String {
    match &permissions.reason {
        Some(text) => format!("{what} is not granted ({grant}) — {text}"),
        None => format!("{what} is not granted ({grant})"),
    }
}

fn screen_preflight() -> std::result::Result<(), String> {
    let permissions = imp::permissions(false);
    desktop_session(&permissions)?;
    if !grant_ok(&permissions.screen_capture) {
        return Err(grant_refusal("screen capture", &permissions.screen_capture, &permissions));
    }
    Ok(())
}

fn input_preflight() -> std::result::Result<(), String> {
    let permissions = imp::permissions(false);
    desktop_session(&permissions)?;
    if !grant_ok(&permissions.input) {
        return Err(grant_refusal("input control", &permissions.input, &permissions));
    }
    Ok(())
}

fn begin_act() -> Result<()> {
    CANCEL.store(false, Ordering::SeqCst);
    input_preflight().map_err(reason)
}

fn ordered(mut list: Vec<DisplayRecord>) -> Vec<DisplayRecord> {
    list.sort_by(|a, b| {
        b.primary
            .cmp(&a.primary)
            .then(a.origin_y.partial_cmp(&b.origin_y).unwrap_or(CmpOrdering::Equal))
            .then(a.origin_x.partial_cmp(&b.origin_x).unwrap_or(CmpOrdering::Equal))
    });
    for (index, display) in list.iter_mut().enumerate() {
        display.index = index as u32;
    }
    list
}

fn display_list() -> std::result::Result<Vec<DisplayRecord>, String> {
    imp::displays().map(ordered)
}

fn display_at(x: f64, y: f64) -> Option<u32> {
    display_holding(x, y).map(|d| d.index)
}


#[cfg(any(target_os = "macos", windows))]
#[export]
pub fn run_companion() -> Result<()> {
    mercury_companion::run().map_err(reason)
}

#[export]
pub fn keyboard_idle_ms() -> Option<f64> {
    #[cfg(any(target_os = "macos", windows))]
    { operator::idle_ms().or_else(imp::initial_idle_ms) }
    #[cfg(not(any(target_os = "macos", windows)))]
    { None }
}
#[export]
pub fn pack_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[export]
pub fn permissions() -> PermissionsAnswer {
    imp::permissions(false)
}

#[export]
pub fn request_permissions() -> PermissionsAnswer {
    imp::permissions(true)
}

#[export]
pub fn displays() -> DisplaysAnswer {
    match display_list() {
        Ok(displays) => DisplaysAnswer { displays, reason: None },
        Err(text) => DisplaysAnswer { displays: Vec::new(), reason: Some(text) },
    }
}

pub struct CaptureTask {
    display: DisplayRecord,
    region: Option<BoundsRecord>,
}

pub struct CaptureOutput {
    png: Vec<u8>,
    width: u32,
    height: u32,
    captured_at: f64,
}

impl Task for CaptureTask {
    type Output = CaptureOutput;
    type JsValue = CaptureAnswer;

    fn compute(&mut self) -> Result<CaptureOutput> {
        #[cfg(target_os = "macos")]
        let captured = match &self.region {
            Some(bounds) => imp::capture_region(&self.display, bounds),
            None => imp::capture(&self.display),
        };
        #[cfg(not(target_os = "macos"))]
        let captured = imp::capture(&self.display);
        let (width, height, rgba) = captured.map_err(reason)?;
        let png = png::encode_rgba(width, height, &rgba).map_err(reason)?;
        Ok(CaptureOutput { png, width, height, captured_at: now_ms() })
    }

    fn resolve(&mut self, _env: Env, output: CaptureOutput) -> Result<CaptureAnswer> {
        let point_width = self.region.as_ref().map_or(self.display.width, |r| r.width);
        let scale = if point_width > 0.0 { output.width as f64 / point_width } else { self.display.scale };
        Ok(CaptureAnswer {
            png: Buffer::from(output.png),
            width: output.width,
            height: output.height,
            scale,
            display: self.display.index,
            display_id: self.display.id.clone(),
            origin_x: self.region.as_ref().map_or(self.display.origin_x, |r| r.x),
            origin_y: self.region.as_ref().map_or(self.display.origin_y, |r| r.y),
            captured_at: output.captured_at,
        })
    }
}

#[export(ts_return_type = "Promise<CaptureAnswer>")]
pub fn capture(display: u32) -> Result<AsyncTask<Guarded<CaptureTask>>> {
    CANCEL.store(false, Ordering::SeqCst);
    screen_preflight().map_err(reason)?;
    let list = display_list().map_err(reason)?;
    let record = list
        .into_iter()
        .find(|d| d.index == display)
        .ok_or_else(|| reason(format!("no display {display}")))?;
    Ok(AsyncTask::new(Guarded(CaptureTask { display: record, region: None })))
}

#[cfg(target_os = "macos")]
#[export(ts_return_type = "Promise<CaptureAnswer>")]
pub fn capture_region(display: u32, bounds: BoundsRecord) -> Result<AsyncTask<Guarded<CaptureTask>>> {
    CANCEL.store(false, Ordering::SeqCst);
    screen_preflight().map_err(reason)?;
    let record = display_list().map_err(reason)?.into_iter().find(|d| d.index == display).ok_or_else(|| reason(format!("no display {display}")))?;
    if ![bounds.x, bounds.y, bounds.width, bounds.height].iter().all(|n| n.is_finite()) || bounds.width <= 0.0 || bounds.height <= 0.0 || bounds.x < record.origin_x || bounds.y < record.origin_y || bounds.x + bounds.width > record.origin_x + record.width || bounds.y + bounds.height > record.origin_y + record.height {
        return Err(reason("capture region is outside the display".to_string()));
    }
    Ok(AsyncTask::new(Guarded(CaptureTask { display: record, region: Some(bounds) })))
}

#[export]
pub fn frontmost_application() -> ApplicationAnswer {
    imp::frontmost_application()
}

#[export]
pub fn own_terminal_application(identity: Option<String>, tty: Option<String>, front: Option<u32>) -> ApplicationAnswer {
    #[cfg(target_os = "macos")]
    if let (Some(identity), Some(tty)) = (identity.as_deref(), tty.as_deref()) {
        return imp::terminal_window_application(identity, tty, front);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (identity, tty, front);
    imp::own_terminal_application()
}

#[export(object)]
pub struct TextRange {
    pub location: f64,
    pub length: f64,
}

#[export(object)]
pub struct FocusedText {
    pub text: String,
    pub role: String,
    pub title: Option<String>,
    pub visible_range: Option<TextRange>,
}

#[cfg(target_os = "macos")]
#[export]
pub fn focused_text(pid: u32) -> Result<Option<FocusedText>> {
    input_preflight().map_err(reason)?;
    imp::focused_text(pid as i32).map_err(reason)
}

#[export]
pub fn accessibility_tree(pid: u32, max_depth: u32, max_count: u32, scope: Option<String>, request_web_accessibility: Option<bool>, observation: Option<bool>) -> TreeAnswer {
    #[cfg(target_os = "macos")]
    {
        if observation == Some(true) { return imp::accessibility_observation(pid as i32); }
        imp::accessibility_tree(pid as i32, max_depth, max_count, scope.as_deref().unwrap_or("app"), request_web_accessibility.unwrap_or(false))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = request_web_accessibility;
        imp::accessibility_tree(pid as i32, max_depth, max_count, scope.as_deref().unwrap_or("app"), observation.unwrap_or(false))
    }
}

#[export(object)]
pub struct ElementText {
    pub text: String,
    pub role: String,
    pub title: Option<String>,
    pub truncated: bool,
}

#[cfg(target_os = "macos")]
#[export]
pub fn read_element(pid: u32, element: TreeElement) -> Result<Option<ElementText>> {
    input_preflight().map_err(reason)?;
    imp::read_element(pid as i32, &element).map_err(reason)
}

#[export(object)]
pub struct ScrollAnswer {
    pub scrolled: bool,
    pub road: Option<String>,
    pub frame: Option<BoundsRecord>,
    pub reason: Option<String>,
}

#[export(object)]
pub struct ValueAnswer {
    pub set: bool,
    pub value: Option<String>,
    pub reason: Option<String>,
}

#[export(object)]
pub struct ClickablePointAnswer {
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub road: Option<String>,
    pub reason: Option<String>,
}

#[export]
pub fn scroll_to_visible(pid: u32, element: TreeElement, wheel: Option<bool>) -> Result<ScrollAnswer> {
    input_preflight().map_err(reason)?;
    imp::scroll_to_visible(pid as i32, &element, wheel.unwrap_or(false)).map_err(reason)
}

#[export]
pub fn set_value(pid: u32, element: TreeElement, text: String) -> Result<ValueAnswer> {
    input_preflight().map_err(reason)?;
    imp::set_value(pid as i32, &element, &text).map_err(reason)
}

#[export]
pub fn clickable_point(pid: u32, element: TreeElement) -> Result<ClickablePointAnswer> {
    imp::clickable_point(pid as i32, &element).map_err(reason)
}

#[cfg(target_os = "macos")]
#[export]
pub fn read_clipboard() -> Result<String> {
    desktop_session(&imp::permissions(false)).map_err(reason)?;
    imp::read_clipboard().map_err(reason)
}

#[cfg(target_os = "macos")]
#[export]
pub fn find_application(name: String) -> ApplicationAnswer {
    imp::find_application(&name)
}

#[cfg(target_os = "macos")]
#[export]
pub fn activate_application(pid: u32, identity: String) -> Result<()> {
    input_preflight().map_err(reason)?;
    imp::activate_application(pid as i32, &identity).map_err(reason)
}
#[export]
pub fn cursor() -> CursorAnswer {
    match imp::cursor() {
        Ok((x, y)) => CursorAnswer { x: Some(x), y: Some(y), display: display_at(x, y), reason: None },
        Err(text) => CursorAnswer { x: None, y: None, display: None, reason: Some(text) },
    }
}

#[export]
pub fn mouse_move(x: f64, y: f64) -> Result<()> {
    begin_act()?;
    imp::mouse_move(x, y).map_err(reason)
}

#[export]
pub fn mouse_down(button: String) -> Result<()> {
    begin_act()?;
    let button = Button::parse(&button).map_err(reason)?;
    let (x, y) = imp::cursor().map_err(reason)?;
    {
        let mut held = held_state();
        if !held.buttons.contains(&button) {
            held.buttons.push(button);
        }
    }
    imp::mouse_button(button, true, x, y, 1).map_err(reason)
}

#[export]
pub fn mouse_up(button: String) -> Result<()> {
    begin_act()?;
    let button = Button::parse(&button).map_err(reason)?;
    let (x, y) = imp::cursor().map_err(reason)?;
    imp::mouse_button(button, false, x, y, 1).map_err(reason)?;
    held_state().buttons.retain(|held| *held != button);
    Ok(())
}

#[export]
pub fn click(x: f64, y: f64, button: String, count: u32) -> Result<()> {
    begin_act()?;
    let button = Button::parse(&button).map_err(reason)?;
    if !(1..=3).contains(&count) {
        return Err(reason(format!("a click count is 1, 2 or 3 (got {count})")));
    }
    imp::mouse_move(x, y).map_err(reason)?;
    for n in 1..=count {
        {
            let mut held = held_state();
            if !held.buttons.contains(&button) {
                held.buttons.push(button);
            }
        }
        let down = imp::mouse_button(button, true, x, y, n);
        let up = imp::mouse_button(button, false, x, y, n);
        if up.is_ok() {
            held_state().buttons.retain(|held| *held != button);
        }
        down.map_err(reason)?;
        up.map_err(reason)?;
    }
    Ok(())
}

fn display_holding(x: f64, y: f64) -> Option<DisplayRecord> {
    display_list()
        .ok()?
        .into_iter()
        .find(|d| x >= d.origin_x && x < d.origin_x + d.width && y >= d.origin_y && y < d.origin_y + d.height)
}

fn nudge_toward_origin(x: f64, y: f64) -> (f64, f64) {
    let (left, top) = display_holding(x, y).map_or((f64::NEG_INFINITY, f64::NEG_INFINITY), |d| (d.origin_x, d.origin_y));
    ((x - DRAG_NUDGE_PT).max(left), (y - DRAG_NUDGE_PT).max(top))
}

pub struct DragTask {
    from: (f64, f64),
    to: (f64, f64),
    button: Button,
}

impl Task for DragTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<()> {
        if CANCEL.load(Ordering::SeqCst) {
            return Err(reason(ABORTED.to_string()));
        }
        let (from_x, from_y) = self.from;
        let (to_x, to_y) = self.to;
        let button = self.button;
        imp::mouse_move(from_x, from_y).map_err(reason)?;
        if CANCEL.load(Ordering::SeqCst) {
            return Err(reason(ABORTED.to_string()));
        }
        {
            let mut held = held_state();
            if !held.buttons.contains(&button) {
                held.buttons.push(button);
            }
        }
        let stepped = (|| -> std::result::Result<(f64, f64), String> {
            imp::mouse_button(button, true, from_x, from_y, 1)?;
            sleep(Duration::from_millis(DRAG_HOLD_MS));
            if CANCEL.load(Ordering::SeqCst) {
                return Err(ABORTED.to_string());
            }
            let (nudge_x, nudge_y) = nudge_toward_origin(from_x, from_y);
            imp::mouse_drag(button, nudge_x, nudge_y)?;
            sleep(Duration::from_millis(DRAG_STEP_MS));
            let mut last = (from_x, from_y);
            for step in 1..=DRAG_STEPS {
                if CANCEL.load(Ordering::SeqCst) {
                    return Err(ABORTED.to_string());
                }
                let t = step as f64 / DRAG_STEPS as f64;
                last = (from_x + (to_x - from_x) * t, from_y + (to_y - from_y) * t);
                imp::mouse_drag(button, last.0, last.1)?;
                sleep(Duration::from_millis(DRAG_STEP_MS));
            }
            Ok(last)
        })();
        let at = match &stepped {
            Ok(point) => *point,
            Err(_) => imp::cursor().unwrap_or((from_x, from_y)),
        };
        let up = imp::mouse_button(button, false, at.0, at.1, 1);
        if up.is_ok() {
            held_state().buttons.retain(|held| *held != button);
        }
        stepped.map(|_| ()).map_err(reason)?;
        up.map_err(reason)
    }

    fn resolve(&mut self, _env: Env, _output: ()) -> Result<()> {
        Ok(())
    }
}

#[export(ts_return_type = "Promise<void>")]
pub fn drag(from_x: f64, from_y: f64, to_x: f64, to_y: f64, button: String) -> Result<AsyncTask<Guarded<DragTask>>> {
    begin_act()?;
    let button = Button::parse(&button).map_err(reason)?;
    Ok(AsyncTask::new(Guarded(DragTask { from: (from_x, from_y), to: (to_x, to_y), button })))
}

#[export]
pub fn scroll(x: f64, y: f64, delta_x: i32, delta_y: i32) -> Result<()> {
    begin_act()?;
    imp::mouse_move(x, y).map_err(reason)?;
    imp::scroll(delta_x, delta_y).map_err(reason)
}

fn chord_of(modifiers: &[String], shifted: bool) -> std::result::Result<Vec<Modifier>, String> {
    let mut chord: Vec<Modifier> = Vec::new();
    for name in modifiers {
        let modifier = Modifier::parse(name)?;
        if !chord.contains(&modifier) {
            chord.push(modifier);
        }
    }
    if shifted && !chord.contains(&Modifier::Shift) {
        chord.push(Modifier::Shift);
    }
    Ok(chord)
}

fn active_with(chord: &[Modifier]) -> Vec<Modifier> {
    let mut active = held_modifiers();
    for modifier in chord {
        if !active.contains(modifier) {
            active.push(*modifier);
        }
    }
    active
}

fn active_without(modifier: Option<Modifier>) -> Vec<Modifier> {
    held_modifiers().into_iter().filter(|held| Some(*held) != modifier).collect()
}

#[export]
pub fn key_tap(key: String, modifiers: Vec<String>) -> Result<()> {
    begin_act()?;
    let parsed = KeyName::parse(&key).map_err(reason)?;
    let chord = chord_of(&modifiers, parsed.shifted).map_err(reason)?;
    let active = active_with(&chord);
    let mut pressed: Vec<Modifier> = Vec::new();
    let mut outcome: std::result::Result<(), String> = Ok(());
    for modifier in &chord {
        {
            let mut held = held_state();
            if held.keys.contains(&modifier.key()) {
                continue;
            }
            held.keys.push(modifier.key());
        }
        pressed.push(*modifier);
        if let Err(text) = imp::key(modifier.key(), true, false, &active) {
            outcome = Err(text);
            break;
        }
    }
    if outcome.is_ok() {
        let already_held = held_state().keys.contains(&parsed.key);
        if !already_held {
            held_state().keys.push(parsed.key);
        }
        outcome = imp::key(parsed.key, true, parsed.shifted, &active);
        if !already_held {
            let released = imp::key(parsed.key, false, parsed.shifted, &active_without(parsed.key.modifier()));
            if released.is_ok() {
                held_state().keys.retain(|held| *held != parsed.key);
            }
            if outcome.is_ok() {
                outcome = released;
            }
        }
    }
    for modifier in pressed.iter().rev() {
        let released = imp::key(modifier.key(), false, false, &active_without(Some(*modifier)));
        if released.is_ok() {
            held_state().keys.retain(|held| *held != modifier.key());
        }
        if outcome.is_ok() {
            outcome = released;
        }
    }
    outcome.map_err(reason)
}

#[export]
pub fn key_down(key: String) -> Result<()> {
    begin_act()?;
    let parsed = KeyName::parse(&key).map_err(reason)?;
    {
        let mut held = held_state();
        if !held.keys.contains(&parsed.key) {
            held.keys.push(parsed.key);
        }
    }
    let active = active_with(&[]);
    imp::key(parsed.key, true, parsed.shifted, &active).map_err(reason)
}

#[export]
pub fn key_up(key: String) -> Result<()> {
    begin_act()?;
    let parsed = KeyName::parse(&key).map_err(reason)?;
    let active = active_without(parsed.key.modifier());
    imp::key(parsed.key, false, parsed.shifted, &active).map_err(reason)?;
    held_state().keys.retain(|held| *held != parsed.key);
    Ok(())
}

pub struct TypeTask {
    text: String,
    gap_ms: u64,
}

impl Task for TypeTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<()> {
        let chars: Vec<char> = self.text.chars().collect();
        for (i, c) in chars.iter().enumerate() {
            if CANCEL.load(Ordering::SeqCst) {
                return Err(reason(ABORTED.to_string()));
            }
            imp::type_char(*c).map_err(reason)?;
            if self.gap_ms > 0 && i + 1 < chars.len() {
                sleep(Duration::from_millis(self.gap_ms));
            }
        }
        Ok(())
    }

    fn resolve(&mut self, _env: Env, _output: ()) -> Result<()> {
        Ok(())
    }
}

#[export(ts_return_type = "Promise<void>")]
pub fn type_text(text: String, gap_ms: Option<u32>) -> Result<AsyncTask<Guarded<TypeTask>>> {
    begin_act()?;
    let gap = gap_ms.unwrap_or(TYPE_GAP_DEFAULT_MS).min(TYPE_GAP_CAP_MS) as u64;
    Ok(AsyncTask::new(Guarded(TypeTask { text, gap_ms: gap })))
}

fn held_answer(held: &Held) -> HeldAnswer {
    HeldAnswer {
        buttons: held.buttons.iter().map(|b| b.name().to_string()).collect(),
        keys: held.keys.iter().map(|k| k.name()).collect(),
    }
}

#[export]
pub fn held() -> HeldAnswer {
    held_answer(&held_state())
}

#[export]
pub fn release_all() -> HeldAnswer {
    let (keys, buttons) = {
        let held = held_state();
        (held.keys.clone(), held.buttons.clone())
    };
    let mut released = HeldAnswer { buttons: Vec::new(), keys: Vec::new() };
    let plain: Vec<KeyName> = keys.iter().rev().copied().filter(|k| k.modifier().is_none()).collect();
    let modifiers: Vec<KeyName> = keys.iter().rev().copied().filter(|k| k.modifier().is_some()).collect();
    for key in plain.into_iter().chain(modifiers) {
        let active = active_without(key.modifier());
        if imp::key(key, false, false, &active).is_ok() {
            held_state().keys.retain(|held| *held != key);
            released.keys.push(key.name());
        }
    }
    let (x, y) = imp::cursor().unwrap_or((0.0, 0.0));
    for button in buttons {
        if imp::mouse_button(button, false, x, y, 1).is_ok() {
            held_state().buttons.retain(|held| *held != button);
            released.buttons.push(button.name().to_string());
        }
    }
    released
}

#[export]
pub fn cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

#[cfg(any(target_os = "macos", windows))]
pub struct OcrTask {
    bytes: Vec<u8>,
    page: Option<u32>,
}
#[cfg(any(target_os = "macos", windows))]
impl Task for OcrTask {
    type Output = String;
    type JsValue = String;
    fn compute(&mut self) -> Result<String> {
        #[cfg(target_os = "macos")]
        { ocr_mac::recognise(&self.bytes, self.page).map_err(reason) }
        #[cfg(windows)]
        { ocr_win::recognise(&self.bytes, self.page).map_err(reason) }
    }
    fn resolve(&mut self, _env: Env, output: String) -> Result<String> { Ok(output) }
}
#[cfg(any(target_os = "macos", windows))]
#[export(ts_return_type = "Promise<string>")]
pub fn recognise_text(bytes: Buffer, page: Option<u32>) -> AsyncTask<Guarded<OcrTask>> {
    AsyncTask::new(Guarded(OcrTask { bytes: bytes.to_vec(), page }))
}

#[cfg(any(target_os = "macos", windows))]
#[export]
pub fn ocr_languages() -> Result<Vec<String>> {
    #[cfg(target_os = "macos")]
    { ocr_mac::languages().map_err(reason) }
    #[cfg(windows)]
    { ocr_win::languages().map_err(reason) }
}

use super::*;
use crate::ui::{Action, Input, Key, Point};

fn scene() -> Scene {
    let mut scene = Scene::new((1280., 800., 2.), "bottom", 0.5, true);
    scene.trigger = ui::Trigger::Option;
    scene
}

#[test]
fn only_a_physical_press_on_stop_interrupts() {
    for posted_first in [true, false] {
        let mut scene = scene();
        let mut app = 0;
        for posted in [posted_first, !posted_first] {
            let hit = Point(817., 748.);
            if !scene.input(!posted, Input::Down(hit), 0.) {
                app += 1;
            }
            assert_eq!(scene.events.len(), usize::from(!posted));
            if !posted {
                assert!(matches!(scene.events.pop(), Some(Event::Stop {})));
            }
            assert_eq!(scene.input(!posted, Input::Up(hit), 0.1), !posted);
            assert!(scene.events.is_empty());
        }
        assert_eq!(app, 1);
    }
}

#[test]
fn a_posted_key_neither_opens_nor_types_nor_sends() {
    let mut s = scene();
    for i in 0..4 {
        assert!(!s.input(false, Input::Modifier(ui::Trigger::Option, 58, i % 2 == 0), i as f64 * 0.05));
    }
    assert!(!s.open);
    for i in 0..4 {
        s.input(true, Input::Modifier(ui::Trigger::Option, 58, i % 2 == 0), i as f64 * 0.05);
    }
    assert!(s.open);
    let type_key = |s: &mut Scene, human, key| s.input(human, Input::Key(key), 0.4);
    assert!(!type_key(&mut s, false, Key::Text("not mine".into())));
    assert!(type_key(&mut s, true, Key::Text("  Héλλο 🟡  ".into())));
    assert!(!type_key(&mut s, false, Key::Send));
    assert!(type_key(&mut s, true, Key::Send));
    assert!(!s.open);
    assert_eq!(s.pending.as_ref().unwrap().text, "  Héλλο 🟡  ");
    assert_eq!(s.events.iter().filter(|e| matches!(e, Event::Send { .. })).count(), 1);
    assert!(!s.pending.as_ref().unwrap().accepted);
    s.request(Request::Accepted { id: 2 }, 0.5);
    assert!(!s.pending.as_ref().unwrap().accepted);
    s.request(Request::Accepted { id: 1 }, 0.6);
    assert!(s.pending.as_ref().unwrap().accepted);
}

#[test]
fn option_chords_and_missing_access_never_take_typing() {
    let mut s = scene();
    for i in 0..2 {
        let t = i as f64 * 0.12;
        s.input(true, Input::Modifier(ui::Trigger::Option, 58, true), t);
        s.input(true, Input::Other, t + 0.04);
        s.input(true, Input::Modifier(ui::Trigger::Option, 58, false), t + 0.08);
    }
    assert!(!s.open);
    s.request(Request::Held { active: false }, 1.);
    assert!(!s.input(true, Input::Down(Point(817., 748.)), 1.));
    s.request(Request::Held { active: true }, 2.);
    s.input_lost();
    assert!(!s.input(true, Input::Down(Point(817., 748.)), 2.));
    assert!(s.events.is_empty());
}

#[test]
fn editor_keeps_a_valid_selection_through_unicode_edits() {
    let mut field = ui::Field::default();
    field.edit(Key::Text("a💬ç".into()));
    field.edit(Key::Move(Action::Left, true));
    field.edit(Key::Move(Action::Left, true));
    field.edit(Key::Text("bc".into()));
    assert_eq!(field.text, "abc");
    field.edit(Key::All);
    field.edit(Key::Text("x".repeat(TEXT_LIMIT + 1)));
    assert_eq!(field.text, "abc");
    field.edit(Key::Backspace);
    assert_eq!(field.text, "");
}

#[test]
fn the_wire_has_one_version_and_bounded_complete_frames() {
    assert!(matches!(receive(&b"{\"v\":1,\"type\":\"protect\"}\n"[..]), Some(Request::Protect {})));
    assert!(receive(&b"{\"v\":0,\"type\":\"protect\"}\n"[..]).is_none());
    assert!(receive(&b"{\"v\":1,\"type\":\"show\"}"[..]).is_none());
    assert!(receive(&b"{\"v\":1,\"type\":\"send\",\"text\":\"x\",\"id\":1}\n"[..]).is_none());
    assert!(receive(&vec![b'a'; FRAME_LIMIT + 1][..]).is_none());
}

#[test]
fn the_same_stop_pixel_survives_opening_sending_and_closing() {
    platform::frame(|| {
        let mut s = scene();
        let line = |mine: bool, text: &str| Line { mine, text: text.into() };
        s.request(
            Request::Lines {
                items: vec![
                    line(false, "Opened Frame 3 in the export panel."),
                    line(true, "use 2× and a transparent background"),
                    line(false, "Switching to 2×, no background."),
                ],
            },
            0.,
        );
        let start = std::time::Instant::now();
        let snapshot = |name: &str, s: &mut Scene, clock: f64| {
            let before = std::time::Instant::now();
            let (image, _) = paint::draw(s, clock);
            let elapsed = before.elapsed();
            let frame = image.frame;
            let x = ((798. - image.x) * image.scale) as usize;
            let y = ((748. - image.y) * image.scale) as usize;
            let ink = frame.pixels[y * frame.width + x];
            assert!((ink >> 16) & 255 > (ink & 255) * 2, "{name} did not keep Stop");
            println!("{name} {}x{} {elapsed:?}", frame.width, frame.height);
        };
        snapshot("rest", &mut s, 0.);
        let resting_ms = start.elapsed();
        let click = Point(540., 748.);
        s.input(true, Input::Down(click), 0.01);
        s.input(true, Input::Up(click), 0.02);
        s.input(true, Input::Key(Key::Text("also name it hero@2x".into())), 0.021);
        snapshot("opening", &mut s, 0.032);
        assert!(s.fold.value > 0. && s.fold.value < s.fold.target);
        for i in 2..=12 {
            s.advance(i as f64 * 0.032, 126.);
        }
        snapshot("open", &mut s, 0.4);
        s.input(true, Input::Key(Key::Send), 0.42);
        snapshot("sending", &mut s, 0.426);
        assert!(s.sent.value > 0. && s.sent.value < s.sent.target);
        s.request(Request::Accepted { id: 1 }, 0.45);
        for i in 14..=29 {
            s.advance(i as f64 * 0.032, 126.);
        }
        snapshot("sent", &mut s, 1.);
        println!("first words {resting_ms:?}");
    });
}

#[test]
fn the_hint_and_the_only_accepted_pair_follow_one_setting() {
    let mut s = scene();
    for choice in ["none", "ctrl"] {
        s.trigger = ui::Trigger::for_choice(Some(choice));
        assert_eq!(s.trigger.hint().is_empty(), choice == "none");
        for key in [ui::Trigger::Option, ui::Trigger::Control] {
            for i in 0..4 {
                s.input(true, Input::Modifier(key, 59, i % 2 == 0), i as f64 * 0.07);
            }
            assert_eq!(s.open, choice == "ctrl" && key == ui::Trigger::Control);
        }
    }
}

#[test]
fn moving_aside_never_claims_a_click_and_dragging_keeps_the_drop() {
    let mut s = scene();
    let home = s.y.value;
    s.request(Request::Avoid { x: 817., y: 748. }, 0.);
    assert!(s.y.target < home);
    for frame in 1..=50 {
        s.advance(frame as f64 / 60., 0.);
    }
    assert!(!s.input(true, Input::Down(Point(817., 748.)), 1.));
    s.request(Request::Avoid { x: 10., y: 10. }, 1.);
    assert_eq!(s.y.target, home);
    for frame in 1..=50 {
        s.advance(1. + frame as f64 / 60., 0.);
    }
    s.input(true, Input::Down(Point(520., 748.)), 2.);
    s.input(true, Input::Move(Point(145., 332.)), 2.1);
    assert_eq!(s.x.value, 45.);
    assert_eq!(s.y.value, 310.);
    s.input(true, Input::Up(Point(145., 332.)), 2.12);
    assert!(matches!(s.events.last(),Some(Event::Rest {edge,..}) if edge=="left"));
    assert!(!s.open);
}

#[test]
fn refusing_a_line_preserves_its_exact_text_and_the_draft() {
    let mut s = scene();
    for event in [Input::Down(Point(520., 748.)), Input::Up(Point(520., 748.)), Input::Key(Key::Text("a💬 b".into())), Input::Key(Key::Send)] {
        s.input(true, event, 0.1);
    }
    s.request(Request::Refused { id: 1 }, 0.2);
    assert!(s.open);
    assert_eq!(s.field.text, "a💬 b");
    assert!(s.pending.is_none());
    s.request(Request::Refused { id: 1 }, 0.3);
    assert_eq!(s.field.text, "a💬 b");
}

#[test]
fn a_held_or_repeating_modifier_does_not_supply_half_a_pair() {
    for events in [vec![(true, 0.), (false, 0.4)], vec![(true, 0.), (true, 0.35), (true, 0.38), (false, 0.4)]] {
        let mut s = scene();
        s.trigger = ui::Trigger::Control;
        for (pressed, at) in events.into_iter().chain([(true, 0.5), (false, 0.56)]) {
            s.input(true, Input::Modifier(ui::Trigger::Control, 162, pressed), at);
        }
        assert!(!s.open);
        assert!(s.events.is_empty());
    }
}

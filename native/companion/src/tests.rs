use super::*;
use crate::ui::{Action, Input, Key, Point, Receipt};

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
    assert_eq!(s.outbox.latest().unwrap().0, "  Héλλο 🟡  ");
    assert_eq!(s.events.iter().filter(|e| matches!(e, Event::Send { .. })).count(), 1);
    assert_eq!(s.outbox.latest().unwrap().1, Receipt::Sending);
    s.request(Request::Accepted { id: 2 }, 0.5);
    assert_eq!(s.outbox.latest().unwrap().1, Receipt::Sending);
    s.request(Request::Accepted { id: 1 }, 0.6);
    assert_eq!(s.outbox.latest().unwrap().1, Receipt::Accepted);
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
    assert!(matches!(receive(&b"{\"v\":4,\"type\":\"protect\"}\n"[..]), Some(Request::Protect {})));
    assert!(receive(&b"{\"v\":0,\"type\":\"protect\"}\n"[..]).is_none());
    assert!(receive(&b"{\"v\":4,\"type\":\"show\"}"[..]).is_none());
    assert!(receive(&b"{\"v\":4,\"type\":\"send\",\"text\":\"x\",\"id\":1}\n"[..]).is_none());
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

fn enter(s: &mut Scene, text: &str, at: f64) {
    let field = Point(520., 748.);
    assert!(s.input(true, Input::Down(field), at));
    assert!(s.input(true, Input::Up(field), at));
    assert!(s.open);
    if !text.is_empty() {
        assert!(s.input(true, Input::Key(Key::Text(text.into())), at));
    }
}

fn submit(s: &mut Scene, text: &str, at: f64) {
    enter(s, text, at);
    assert!(s.input(true, Input::Key(Key::Send), at));
    assert!(!s.open);
}

#[test]
fn a_refusal_after_leaving_never_takes_the_next_key() {
    let mut s = scene();
    submit(&mut s, "  a💬 b  ", 0.1);
    assert!(!s.input(true, Input::Down(Point(40., 50.)), 0.2));
    s.events.clear();
    s.request(Request::Refused { id: 1 }, 0.3);
    assert!(!s.input(true, Input::Key(Key::Text("for the other app".into())), 0.4));
    assert!(!s.open && s.events.is_empty());
    assert_eq!(s.outbox.notice(), Some(("  a💬 b  ", Receipt::Refused(1))));
    s.request(Request::Refused { id: 1 }, 0.5);
    enter(&mut s, "", 0.6);
    assert_eq!(s.field.text, "  a💬 b  ");
    assert!(s.input(true, Input::Key(Key::Send), 0.7));
    enter(&mut s, "", 0.8);
    assert!(s.field.text.is_empty());
}

#[test]
fn two_sends_keep_independent_receipts_in_either_order() {
    for early in [true, false] {
        let mut s = scene();
        submit(&mut s, "first", 0.1);
        submit(&mut s, "second", 0.2);
        let sent: Vec<_> = s
            .events
            .iter()
            .filter_map(|event| match event {
                Event::Send { id, text } => Some((*id, text.as_str())),
                _ => None,
            })
            .collect();
        assert_eq!(sent, [(1, "first"), (2, "second")]);
        let mut replies = [Request::Refused { id: 1 }, Request::Accepted { id: 2 }];
        if !early {
            replies.reverse();
        }
        for reply in replies {
            s.request(reply, 0.3);
        }
        assert!(!s.open);
        assert_eq!(s.outbox.latest(), Some(("second", Receipt::Accepted)));
        assert_eq!(s.outbox.notice(), Some(("first", Receipt::Refused(1))));
        enter(&mut s, "", 0.4);
        assert_eq!(s.field.text, "first");
    }
}

#[test]
fn a_refusal_preserves_the_new_draft_and_its_selection() {
    let mut s = scene();
    submit(&mut s, "original", 0.1);
    enter(&mut s, "draft", 0.2);
    s.input(true, Input::Key(Key::Move(Action::Left, true)), 0.25);
    s.request(Request::Refused { id: 1 }, 0.3);
    assert_eq!(s.field.text, "draft");
    assert_eq!(s.field.selection(), 4..5);
    s.input(true, Input::Key(Key::Close), 0.4);
    enter(&mut s, "", 0.5);
    assert_eq!(s.field.text, "original");
    s.input(true, Input::Key(Key::Send), 0.6);
    enter(&mut s, "", 0.7);
    assert_eq!(s.field.text, "draft");
    assert_eq!(s.field.selection(), 4..5);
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

#[test]
fn each_refused_bubble_can_be_recovered_once_by_press() {
    platform::frame(|| {
        let mut s = scene();
        submit(&mut s, "one", 0.1);
        submit(&mut s, "two", 0.2);
        for id in [2, 1, 2] {
            s.request(Request::Refused { id }, 0.3);
        }
        for (i, expected) in ["two", "one"].into_iter().enumerate() {
            assert_eq!(s.outbox.notice(), Some((expected, Receipt::Refused(2 - i as u64))));
            let now = 1. + i as f64;
            for t in 0..14 {
                s.advance(now + f64::from(t) * 0.032, 0.);
            }
            let (painting, _) = paint::draw(&mut s, now + 0.5);
            let [x, y, w, h] = s.retry_area.unwrap();
            let scale = painting.scale;
            let width = painting.frame.width;
            let bottom = ((y + h - painting.y) * scale) as usize;
            let red = painting.frame.pixels[..width * bottom].iter().filter(|pixel| (**pixel >> 16 & 255) > (**pixel & 255) * 2).count();
            assert!(red > 0, "the refused text must have its red Not sent mark");
            let point = Point(x + w / 2., y + h / 2.);
            assert!(!s.input(false, Input::Down(point), now + 0.5));
            assert!(!s.open);
            assert!(s.input(true, Input::Down(point), now + 0.6));
            assert!(s.input(true, Input::Up(point), now + 0.7));
            assert!(s.open);
            assert_eq!(s.field.text, expected);
            s.input(true, Input::Key(Key::Send), now + 0.8);
        }
        assert!(!matches!(s.outbox.notice(), Some((_, Receipt::Refused(_)))));
    });
}

#[test]
fn a_deliberate_exit_leaves_the_draft_and_releases_typing() {
    let mut s = scene();
    enter(&mut s, "keep this", 0.1);
    s.events.clear();
    assert!(!s.input(true, Input::Leave, 0.2));
    assert!(!s.open && s.events.is_empty());
    assert!(!s.input(true, Input::Key(Key::Text("elsewhere".into())), 0.3));
    enter(&mut s, "", 0.4);
    assert_eq!(s.field.text, "keep this");
}

#[test]
fn unsupported_chords_cannot_act_on_the_underlying_selection() {
    let mut s = scene();
    enter(&mut s, "selection", 0.1);
    s.input(true, Input::Key(Key::All), 0.2);
    assert!(s.input(true, Input::Other, 0.3));
    assert!(s.open);
    assert_eq!(s.field.selection(), 0..9);
    assert_eq!(s.field.text, "selection");
}

#[test]
fn a_rejected_long_edit_preserves_the_selection_and_shows_its_mark() {
    platform::frame(|| {
        let mut s = scene();
        enter(&mut s, "old", 0.1);
        s.input(true, Input::Key(Key::All), 0.2);
        let warned = |s: &mut Scene, now| {
            let (p, _) = paint::draw(s, now);
            let left = ((s.x.value + 298. - p.x) * p.scale) as usize;
            let top = ((s.y.value + 10. - p.y) * p.scale) as usize;
            (top..top + 48).any(|row| {
                (left..left + 40).any(|col| {
                    let pixel = p.frame.pixels[row * p.frame.width + col];
                    (pixel >> 16 & 255) > (pixel & 255) * 2
                })
            })
        };
        assert!(!warned(&mut s, 0.3));
        assert!(s.input(true, Input::Key(Key::Text("é".repeat(TEXT_LIMIT / 2 + 1))), 0.4));
        assert_eq!(s.field.text, "old");
        assert_eq!(s.field.selection(), 0..3);
        assert!(warned(&mut s, 0.5));
        assert!(s.input(true, Input::Key(Key::Text("é".repeat(TEXT_LIMIT / 2))), 0.6));
        assert_eq!(s.field.text.len(), TEXT_LIMIT);
        assert!(!warned(&mut s, 0.7));
    });
}

#[test]
fn the_shortcut_first_key_and_repeats_keep_their_owners_across_open_and_close() {
    use ui::{Edge::*, Keys, Trigger};
    for (code, trigger) in [(58, Trigger::Option), (59, Trigger::Control), (162, Trigger::Control)] {
        let mut s = scene();
        s.trigger = trigger;
        let mut keys = Keys::new();
        let typed = || Input::Key(Key::Text("x".into()));
        for (i, edge) in [Down, Up, Down, Up].into_iter().enumerate() {
            assert!(!keys.key(&mut s, code, edge, Some(trigger), i as f64 * 0.05, || 1., typed));
        }
        assert!(s.open);
        assert!(keys.key(&mut s, 8, Down, None, 0.151, || 151., typed));
        for i in 0..120 {
            let at = 180. + i as f64 * 33.;
            assert!(keys.key(&mut s, 8, Repeat, None, at / 1000., || at, typed));
        }
        assert_eq!(s.field.text.len(), 121);
        assert!(keys.key(&mut s, 53, Down, None, 4.2, || 4200., || Input::Key(Key::Close)));
        assert!(!s.open);
        assert!(keys.key(&mut s, 8, Repeat, None, 4.21, || 4210., typed));
        assert!(keys.key(&mut s, 53, Up, None, 4.22, || 4220., typed));
        assert!(keys.key(&mut s, 8, Up, None, 4.23, || 4230., typed));
        assert!(!keys.key(&mut s, 8, Down, None, 4.231, || 4231., typed));
        assert_eq!(times(&s).len(), 125);
    }
}

#[test]
fn the_first_down_owns_repeats_and_up_across_field_changes() {
    use ui::{Edge::*, Keys, Trigger};
    let typed = || Input::Key(Key::Text("x".into()));
    let mut keys = Keys::new();
    let mut s = scene();
    assert!(!keys.key(&mut s, 8, Down, None, 0., || 1000., typed));
    assert!(!keys.key(&mut s, 56, Down, Some(Trigger::None), 0., || 1010., typed));
    enter(&mut s, "", 0.1);
    assert!(!keys.key(&mut s, 8, Repeat, None, 0.2, || 1200., typed));
    assert!(!keys.key(&mut s, 8, Up, None, 0.3, || 1300., typed));
    assert!(!keys.key(&mut s, 56, Up, Some(Trigger::None), 0.4, || 1400., typed));
    assert!(s.field.text.is_empty() && s.events.is_empty());
    assert!(keys.key(&mut s, 8, Down, None, 0.5, || 1500., typed));
    assert!(keys.key(&mut s, 60, Down, Some(Trigger::None), 0.6, || 1600., typed));
    assert!(!s.input(true, Input::Leave, 0.65));
    assert!(keys.key(&mut s, 8, Repeat, None, 0.7, || 1700., typed));
    assert!(keys.key(&mut s, 8, Up, None, 0.8, || 1800., typed));
    assert!(keys.key(&mut s, 60, Up, Some(Trigger::None), 0.9, || 1900., typed));
    assert_eq!(s.field.text, "x");
    assert_eq!(times(&s), [1500., 1600., 1700., 1800., 1900.]);
}

fn times(s: &Scene) -> Vec<f64> {
    s.events.iter().filter_map(|e| if let Event::Took { at } = e { Some(*at) } else { None }).collect()
}

#[test]
fn closing_key_up_is_timed_without_a_second_action() {
    use ui::{Edge::*, Keys};
    for send in [true, false] {
        let mut keys = Keys::new();
        let mut s = scene();
        enter(&mut s, "line", 0.0);
        let key = || Input::Key(if send { Key::Send } else { Key::Close });
        assert!(keys.key(&mut s, 36, Down, None, 0.2, || 200.25, key));
        assert!(!s.open);
        assert!(keys.key(&mut s, 36, Up, None, 0.3, || 300.75, key));
        assert_eq!(times(&s), [200.25, 300.75]);
        assert_eq!(s.events.iter().filter(|e| matches!(e, Event::Send { .. })).count(), usize::from(send));
        assert!(!keys.key(&mut s, 36, Up, None, 0.4, || 400., key));
    }
}

#[test]
fn pending_is_neither_a_tick_nor_a_refusal() {
    let mut s = scene();
    submit(&mut s, "same", 0.1);
    assert!(s.request(Request::Pending { id: 1 }, 0.2));
    assert!(!matches!(s.outbox.notice(), Some((_, Receipt::Refused(_)))));
    s.request(Request::Accepted { id: 1 }, 0.3);
    assert_eq!(s.outbox.latest(), Some(("same", Receipt::Accepted)));
    submit(&mut s, "same", 0.4);
    s.request(Request::Pending { id: 2 }, 0.5);
    s.request(Request::Refused { id: 2 }, 0.6);
    assert_eq!(s.outbox.notice(), Some(("same", Receipt::Refused(2))));
    assert!(!s.open);
}

#[test]
fn a_late_confirmation_never_displaces_a_newer_send() {
    for newer_first in [false, true] {
        let mut s = scene();
        submit(&mut s, "first", 0.1);
        s.request(Request::Pending { id: 1 }, 0.2);
        submit(&mut s, "second", 0.3);
        if newer_first {
            s.request(Request::Accepted { id: 2 }, 0.4);
        }
        s.request(Request::Accepted { id: 1 }, 0.5);
        assert_eq!(s.outbox.latest(), Some(("second", if newer_first { Receipt::Accepted } else { Receipt::Sending })));
        assert_eq!(s.outbox.notice(), Some(("first", Receipt::Accepted)));
        if !newer_first {
            s.request(Request::Accepted { id: 2 }, 0.6);
        }
        assert_eq!(s.outbox.latest(), Some(("second", Receipt::Accepted)));
        assert!(!s.open && !matches!(s.outbox.notice(), Some((_, Receipt::Refused(_)))));
        platform::frame(|| {
            for i in 0..20 {
                s.advance(0.61 + f64::from(i) * 0.032, 0.);
            }
            let (_, next) = paint::draw(&mut s, 1.3);
            assert!(s.retry_area.is_none());
            assert!((next.unwrap() - if newer_first { 0.9 } else { 1.0 }).abs() < 0.0001);
            for i in 0..22 {
                s.advance(2.3 + f64::from(i) * 0.032, 0.);
            }
            assert!(s.outbox.notice().is_none());
        });
    }
}

#[test]
fn pending_retry_keeps_its_id_but_an_identical_new_line_gets_another() {
    platform::frame(|| {
        for accepted_during_press in [false, true] {
            let mut s = scene();
            submit(&mut s, "again", 0.1);
            s.request(Request::Pending { id: 1 }, 0.2);
            s.request(Request::Pending { id: 1 }, 0.3);
            assert_eq!(s.outbox.notice(), Some(("again", Receipt::Pending(1))));
            assert_eq!(s.outbox.latest(), None);
            for i in 0..16 {
                s.advance(0.31 + i as f64 * 0.03, 0.);
            }
            paint::draw(&mut s, 0.9);
            let [x, y, w, h] = s.retry_area.unwrap();
            let point = Point(x + w / 2., y + h / 2.);
            s.events.clear();
            s.input(true, Input::Down(point), 1.);
            if accepted_during_press {
                s.request(Request::Accepted { id: 1 }, 1.05);
            }
            s.input(true, Input::Up(point), 1.1);
            if accepted_during_press {
                assert!(s.events.is_empty());
            } else {
                assert!(matches!(&s.events[..],[Event::Send{id:1,text}] if text=="again"));
            }
            assert!(!s.open);
            s.request(Request::Accepted { id: 1 }, 1.2);
            s.request(Request::Pending { id: 1 }, 1.3);
            assert!(s.outbox.notice().is_none());
            assert_eq!(s.outbox.latest(), Some(("again", Receipt::Accepted)));
            submit(&mut s, "again", 1.4);
            assert!(matches!(s.events.last(),Some(Event::Send{id:2,text}) if text=="again"));
        }
    });
}

#[test]
fn a_display_change_ends_input_and_prevents_another_frame() {
    {
        let mut s = scene();
        enter(&mut s, "draft", 0.1);
        let display = s.life.clone();
        display.revoke();
        assert!(!s.input(true, Input::Key(Key::Text("elsewhere".into())), 0.2));
        assert_eq!(s.field.text, "draft");
        assert!(!s.request(Request::Lines { items: vec![Line { mine: false, text: "too late".into() }] }, 0.3));
        assert!(s.lines.is_empty());
    }
}

#[test]
fn confirmation_after_refusal_replaces_only_that_notice() {
    platform::frame(|| {
        let mut s = scene();
        submit(&mut s, "original", 0.1);
        s.request(Request::Pending { id: 1 }, 0.2);
        submit(&mut s, "newer", 0.3);
        s.request(Request::Refused { id: 1 }, 0.4);
        s.request(Request::Accepted { id: 2 }, 0.5);
        for i in 0..16 {
            s.advance(0.51 + i as f64 * 0.03, 0.);
        }
        paint::draw(&mut s, 1.);
        assert!(s.retry_area.is_some());
        assert_eq!(s.outbox.notice(), Some(("original", Receipt::Refused(1))));
        s.request(Request::Accepted { id: 1 }, 1.1);
        s.request(Request::Refused { id: 1 }, 1.2);
        paint::draw(&mut s, 1.3);
        assert_eq!(s.outbox.latest(), Some(("newer", Receipt::Accepted)));
        assert_eq!(s.outbox.notice(), Some(("original", Receipt::Accepted)));
        assert!(s.retry_area.is_none() && !s.open);
        enter(&mut s, "", 1.4);
        assert!(s.field.text.is_empty());
    });
}

#[test]
fn confirmation_after_refusal_preserves_a_live_selection() {
    let mut s = scene();
    submit(&mut s, "sent", 0.1);
    enter(&mut s, "draft", 0.2);
    s.input(true, Input::Key(Key::Move(Action::Left, true)), 0.3);
    s.request(Request::Refused { id: 1 }, 0.4);
    s.request(Request::Accepted { id: 1 }, 0.5);
    assert_eq!(s.outbox.notice(), Some(("sent", Receipt::Accepted)));
    assert!(s.open && s.field.text == "draft" && s.field.selection() == (4..5));
    assert!(!matches!(s.outbox.notice(), Some((_, Receipt::Refused(_)))));
}

#[test]
fn confirmation_after_refusal_cancels_only_the_matching_press() {
    platform::frame(|| {
        let mut s = scene();
        submit(&mut s, "one", 0.1);
        submit(&mut s, "two", 0.2);
        for id in [1, 2] {
            s.request(Request::Refused { id }, 0.3);
        }
        for i in 0..16 {
            s.advance(0.31 + i as f64 * 0.03, 0.);
        }
        paint::draw(&mut s, 0.9);
        let [x, y, w, h] = s.retry_area.unwrap();
        let point = Point(x + w / 2., y + h / 2.);
        s.input(true, Input::Down(point), 1.);
        s.request(Request::Accepted { id: 1 }, 1.1);
        s.input(true, Input::Up(point), 1.2);
        assert!(!s.open && s.field.text.is_empty());
        assert_eq!(s.outbox.notice(), Some(("two", Receipt::Refused(2))));
        enter(&mut s, "", 1.3);
        assert_eq!(s.field.text, "two");
    });
}

#[test]
fn untouched_recovery_keeps_its_id_but_an_edit_breaks_the_tie() {
    for edited in [false, true] {
        let mut s = scene();
        submit(&mut s, "same", 0.1);
        s.request(Request::Refused { id: 1 }, 0.2);
        enter(&mut s, "", 0.3);
        s.input(true, Input::Key(Key::All), 0.4);
        if edited {
            s.input(true, Input::Key(Key::Text("same".into())), 0.5);
        } else {
            s.input(true, Input::Key(Key::TooLong), 0.5);
        }
        s.events.clear();
        s.input(true, Input::Key(Key::Send), 0.6);
        let expected = if edited { 2 } else { 1 };
        assert!(matches!(&s.events[..], [Event::Send { id, text }] if *id == expected && text == "same"));
        s.request(Request::Accepted { id: expected }, 0.7);
        assert_eq!(s.outbox.latest(), Some(("same", Receipt::Accepted)));
        submit(&mut s, "same", 0.8);
        assert!(matches!(s.events.last(), Some(Event::Send { id, .. }) if *id == expected + 1));
    }
}

#[test]
fn an_accepted_recovery_preserves_the_selection_and_does_not_send_twice() {
    for edit in [false, true] {
        let mut s = scene();
        submit(&mut s, "old", 0.1);
        s.request(Request::Refused { id: 1 }, 0.2);
        enter(&mut s, "", 0.3);
        s.input(true, Input::Key(Key::Move(Action::Left, true)), 0.4);
        s.request(Request::Accepted { id: 1 }, 0.5);
        assert!(s.open && s.field.text == "old" && s.field.selection() == (2..3));
        assert_eq!(s.outbox.notice(), Some(("old", Receipt::Accepted)));
        s.events.clear();
        if edit {
            s.input(true, Input::Key(Key::Text("ive".into())), 0.6);
        }
        s.input(true, Input::Key(Key::Send), 0.7);
        assert!(!s.open);
        if edit {
            assert!(matches!(&s.events[..], [Event::Send { id: 2, text }] if text == "olive"));
        } else {
            assert!(s.events.is_empty());
        }
    }
}

#[test]
fn an_edited_recovery_keeps_the_old_receipt_but_sends_only_a_new_id() {
    let mut s = scene();
    submit(&mut s, "word", 0.1);
    s.request(Request::Refused { id: 1 }, 0.2);
    enter(&mut s, "", 0.3);
    s.input(true, Input::Key(Key::Move(Action::Left, true)), 0.4);
    s.input(true, Input::Key(Key::Text("k".into())), 0.5);
    s.input(true, Input::Key(Key::Move(Action::Left, false)), 0.6);
    s.events.clear();
    s.request(Request::Accepted { id: 1 }, 0.7);
    assert_eq!(s.outbox.notice(), Some(("word", Receipt::Accepted)));
    assert!(s.open && s.field.text == "work" && s.field.selection() == (3..3));
    assert_eq!(s.field.caret, 3);
    assert!(s.events.is_empty());
    s.input(true, Input::Key(Key::Send), 0.8);
    assert!(matches!(&s.events[..], [Event::Send { id: 2, text }] if text == "work"));
    for i in 0..20 {
        s.advance(0.81 + f64::from(i) * 0.03, 0.);
    }
    s.request(Request::Accepted { id: 1 }, 2.3);
    for i in 0..26 {
        s.advance(2.5 + f64::from(i) * 0.03, 0.);
    }
    assert!(s.outbox.notice().is_none());
    assert_eq!(s.outbox.latest(), Some(("work", Receipt::Sending)));
}

#[test]
fn the_third_fresh_id_retires_the_first_even_if_it_is_pending() {
    for pending in [false, true] {
        let mut s = scene();
        submit(&mut s, "first", 0.1);
        if pending {
            s.request(Request::Pending { id: 1 }, 0.2);
        }
        submit(&mut s, "second", 0.3);
        submit(&mut s, "third", 0.4);
        assert!(s.outbox.notice().is_none());
        s.request(Request::Refused { id: 1 }, 0.5);
        s.request(Request::Accepted { id: 1 }, 0.6);
        assert!(s.outbox.notice().is_none());
        s.request(Request::Pending { id: 2 }, 0.7);
        assert_eq!(s.outbox.notice(), Some(("second", Receipt::Pending(2))));
        assert_eq!(s.outbox.latest(), Some(("third", Receipt::Sending)));
    }
}

#[test]
fn a_second_notice_cannot_hide_the_first_lines_late_tick() {
    for pending in [false, true] {
        let mut s = scene();
        submit(&mut s, "first", 0.1);
        submit(&mut s, "second", 0.2);
        s.request(Request::Refused { id: 1 }, 0.3);
        s.request(if pending { Request::Pending { id: 2 } } else { Request::Refused { id: 2 } }, 0.4);
        s.request(Request::Accepted { id: 1 }, 0.5);
        assert_eq!(s.outbox.latest(), Some(("first", Receipt::Accepted)));
        let next = if pending { Receipt::Pending(2) } else { Receipt::Refused(2) };
        assert_eq!(s.outbox.notice(), Some(("second", next)));
        for i in 0..100 {
            s.advance(0.51 + i as f64 * 0.03, 0.);
        }
        assert!(s.outbox.latest().is_none());
        assert_eq!(s.outbox.notice(), Some(("second", next)));
    }
}

#[test]
fn a_displaced_recovery_never_loses_the_words_or_resends_a_confirmed_line() {
    for confirmed in [false, true] {
        let mut s = scene();
        submit(&mut s, "first", 0.1);
        submit(&mut s, "second", 0.2);
        for id in [1, 2] {
            s.request(Request::Refused { id }, 0.3);
        }
        enter(&mut s, "", 0.4);
        assert_eq!(s.field.text, "first");
        s.input(true, Input::Key(Key::Move(Action::Left, true)), 0.5);
        s.input(true, Input::Key(Key::Close), 0.6);
        enter(&mut s, "!", 0.7);
        assert_eq!(s.field.text, "second!");
        if confirmed {
            s.request(Request::Accepted { id: 1 }, 0.8);
            for i in 0..100 {
                s.advance(0.81 + f64::from(i) * 0.03, 0.);
            }
        }
        s.input(true, Input::Key(Key::Send), 4.);
        assert!(matches!(s.events.last(), Some(Event::Send { id: 3, .. })));
        enter(&mut s, "", 4.1);
        assert_eq!(s.field.text, "first");
        s.events.clear();
        s.input(true, Input::Key(Key::Send), 4.2);
        assert!(s.events.is_empty());
        if confirmed {
            assert!(!s.open);
        } else {
            assert!(s.open && s.field.text == "first" && s.field.selection() == (4..5));
            assert!(s.field.needs_edit());
            s.input(true, Input::Key(Key::Text("t!".into())), 4.3);
            s.input(true, Input::Key(Key::Send), 4.4);
            assert!(matches!(&s.events[..], [Event::Send { id: 4, text }] if text == "first!"));
        }
    }
}

#[test]
fn only_a_physical_click_on_off_disables_the_panel() {
    let mut s = scene();
    let off = Point(s.x.value + 28., s.y.value + 22.);
    assert!(!s.input(false, Input::Down(off), 0.));
    assert!(!s.input(false, Input::Up(off), 0.01));
    assert!(s.input(true, Input::Down(off), 0.02));
    assert!(s.input(true, Input::Up(Point(0., 0.)), 0.03));
    assert!(s.events.is_empty());
    assert!(s.input(true, Input::Down(off), 0.04));
    assert!(s.input(true, Input::Up(off), 0.05));
    assert!(matches!(s.events.as_slice(), [Event::Off {}]));
}

#[test]
fn the_probe_owns_eight_points_and_the_panel_fades_in_place() {
    for scale in [1, 2] {
        let probe = Frame::probe(scale);
        assert_eq!((probe.width, probe.height), (4 * scale, 2 * scale));
        assert!(probe.pixels.iter().all(|p| p >> 24 == 255));
        assert_ne!(probe.pixels[0], probe.pixels[scale]);
    }
    platform::frame(|| {
        let mut s = scene();
        let mut last = None;
        for now in [0., 0.045, 0.09, 0.135, 0.18] {
            let (mut image, _) = paint::draw(&mut s, now);
            assert_eq!(image.fade_in(now), now < 0.18);
            let alpha = image.frame.pixels.iter().map(|p| p >> 24).max().unwrap();
            if let Some((x, y, prior)) = last {
                assert_eq!((x, y), (image.x, image.y));
                assert!(alpha > prior);
            } else {
                assert_eq!(alpha, 0);
            }
            last = Some((image.x, image.y, alpha));
        }
    });
}

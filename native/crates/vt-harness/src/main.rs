mod compare;
mod screen;
mod tape;

use std::io::{Read, Write};
use std::process::ExitCode;

use serde_json::{Map, Value, json};

use crate::compare::compare;
use crate::screen::Screen;
use crate::tape::{Size, Step, play};

const USAGE: &str = "mercury_vt_harness reads one JSON request on stdin: {\"limit\": n, \"tapes\": [{\"name\": s, \"size\": [cols, rows], \"golden\": [{\"bytes\": s, \"size\"?: [cols, rows]}], \"seals\"?: [s], \"replays\"?: {label: [steps]}, \"show\"?: true}]} and writes one JSON answer on stdout";

fn size_of(value: Option<&Value>) -> Result<Option<Size>, String> {
    let Some(value) = value else { return Ok(None) };
    let pair = value.as_array().filter(|pair| pair.len() == 2).ok_or("a size is [cols, rows]")?;
    let number = |at: usize| pair[at].as_u64().filter(|n| *n > 0).map(|n| n as usize).ok_or("a size holds two positive integers");
    Ok(Some(Size { cols: number(0)?, rows: number(1)? }))
}

fn steps_of(value: &Value) -> Result<Vec<Step>, String> {
    let list = value.as_array().ok_or("golden and each replay are lists of steps")?;
    list.iter()
        .map(|step| {
            let bytes = step.get("bytes").and_then(Value::as_str).ok_or("each step has a bytes string")?;
            Ok(Step { size: size_of(step.get("size"))?, bytes: bytes.as_bytes().to_vec() })
        })
        .collect()
}

fn replay_json(golden: &[Screen], steps: &[Step], size: Size, limit: usize) -> Value {
    let now = play(size, steps);
    let mut cells = 0;
    let mut differences = 0;
    let mut shown = Vec::new();
    if steps.len() != golden.len() {
        differences += 1;
        shown.push(json!({ "step": null, "row": null, "col": null, "what": "steps", "golden": golden.len().to_string(), "now": steps.len().to_string() }));
    }
    for (step, (left, right)) in golden.iter().zip(now.screens.iter()).enumerate() {
        let tally = compare(left, right, limit.saturating_sub(shown.len()));
        cells += tally.cells;
        differences += tally.differences;
        for difference in &tally.shown {
            let row = difference.row.unwrap_or(left.cursor.row);
            shown.push(json!({
                "step": step,
                "row": difference.row,
                "col": difference.col,
                "what": difference.what,
                "golden": difference.golden,
                "now": difference.now,
                "goldenRow": left.row_text(row),
                "nowRow": right.row_text(row),
            }));
        }
    }
    json!({ "cells": cells, "differences": differences, "shown": shown, "open": now.held_open })
}

fn run_tape(tape: &Value, limit: usize) -> Result<(Value, bool), String> {
    let name = tape.get("name").and_then(Value::as_str).unwrap_or("unnamed").to_owned();
    let size = size_of(tape.get("size"))?.ok_or_else(|| format!("tape {name}: size is required"))?;
    let golden_steps = steps_of(tape.get("golden").ok_or_else(|| format!("tape {name}: golden is required"))?)?;
    let golden = play(size, &golden_steps);
    let seals: Vec<String> = golden.screens.iter().map(Screen::seal).collect();
    let mut clean = true;
    let mut out = Map::new();
    out.insert("name".into(), json!(name));
    out.insert("steps".into(), json!(golden_steps.len()));
    out.insert("seals".into(), json!(seals));
    out.insert("open".into(), json!(golden.held_open));
    if let Some(recorded) = tape.get("seals").and_then(Value::as_array) {
        let mut drift: Vec<Value> = (0..recorded.len().max(seals.len()))
            .filter_map(|step| {
                let kept = recorded.get(step).and_then(Value::as_str).unwrap_or("");
                let read = seals.get(step).map(String::as_str).unwrap_or("");
                (kept != read).then(|| json!({ "step": step, "recorded": kept, "read": read }))
            })
            .collect();
        drift.truncate(limit.max(1));
        clean &= drift.is_empty();
        out.insert("drift".into(), json!(drift));
    }
    if tape.get("show").and_then(Value::as_bool) == Some(true) {
        let screens: Vec<Vec<String>> = golden.screens.iter().map(|screen| (0..screen.rows as i32).map(|row| screen.row_text(row)).collect()).collect();
        out.insert("screens".into(), json!(screens));
    }
    if let Some(replays) = tape.get("replays").and_then(Value::as_object) {
        let mut answered = Map::new();
        for (label, steps) in replays {
            let steps = steps_of(steps)?;
            let result = replay_json(&golden.screens, &steps, size, limit);
            clean &= result["differences"].as_u64() == Some(0);
            answered.insert(label.clone(), result);
        }
        out.insert("replays".into(), Value::Object(answered));
    }
    Ok((Value::Object(out), clean))
}

fn run(request: &Value) -> Result<(Value, bool), String> {
    let limit = request.get("limit").and_then(Value::as_u64).unwrap_or(12) as usize;
    let tapes = request.get("tapes").and_then(Value::as_array).ok_or("the request has no tapes list")?;
    let mut answered = Vec::with_capacity(tapes.len());
    let mut clean = true;
    for tape in tapes {
        let (result, tape_clean) = run_tape(tape, limit)?;
        clean &= tape_clean;
        answered.push(result);
    }
    Ok((json!({ "tapes": answered }), clean))
}

fn main() -> ExitCode {
    let mut input = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut input) {
        eprintln!("mercury_vt_harness: stdin is not UTF-8 text ({error}); {USAGE}");
        return ExitCode::from(2);
    }
    let request: Value = match serde_json::from_str(&input) {
        Ok(request) => request,
        Err(error) => {
            eprintln!("mercury_vt_harness: the request is not JSON ({error}); {USAGE}");
            return ExitCode::from(2);
        },
    };
    match run(&request) {
        Ok((answer, clean)) => {
            if writeln!(std::io::stdout().lock(), "{answer}").is_err() {
                return ExitCode::from(2);
            }
            if clean { ExitCode::SUCCESS } else { ExitCode::from(1) }
        },
        Err(error) => {
            eprintln!("mercury_vt_harness: {error}; {USAGE}");
            ExitCode::from(2)
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(golden: &str, now: &str) -> Value {
        json!({ "tapes": [{ "name": "t", "size": [12, 3], "golden": [{ "bytes": golden }], "replays": { "now": [{ "bytes": now }] } }] })
    }

    fn first(answer: &Value) -> &Value {
        &answer["tapes"][0]["replays"]["now"]
    }

    #[test]
    fn the_same_bytes_give_no_difference() {
        let (answer, clean) = run(&request("ab\r\ncd", "ab\r\ncd")).unwrap();
        assert!(clean);
        assert_eq!(first(&answer)["differences"], 0);
        assert_eq!(first(&answer)["cells"], 36);
    }

    #[test]
    fn one_changed_glyph_is_reported_at_its_row_and_column() {
        let (answer, clean) = run(&request("ab\r\ncdef", "ab\r\ncdXf")).unwrap();
        assert!(!clean);
        let replay = first(&answer);
        assert_eq!(replay["differences"], 1);
        assert_eq!(replay["shown"][0]["row"], 1);
        assert_eq!(replay["shown"][0]["col"], 2);
        assert_eq!(replay["shown"][0]["what"], "glyph");
    }

    #[test]
    fn colour_and_link_are_compared() {
        let (answer, _) = run(&request("\x1b[31mab\x1b[0m", "\x1b[32mab\x1b[0m")).unwrap();
        assert_eq!(first(&answer)["differences"], 2);
        assert_eq!(first(&answer)["shown"][0]["what"], "fg");
        let linked = "\x1b]8;;https://a.example\x1b\\a\x1b]8;;\x1b\\";
        let other = "\x1b]8;;https://b.example\x1b\\a\x1b]8;;\x1b\\";
        let (answer, _) = run(&request(linked, other)).unwrap();
        assert_eq!(first(&answer)["shown"][0]["what"], "link");
    }

    #[test]
    fn what_no_one_sees_on_a_space_is_no_difference() {
        let (answer, clean) = run(&request("a\x1b[1;31m \x1b[0mb", "a b")).unwrap();
        assert!(clean);
        assert_eq!(first(&answer)["differences"], 0);
    }

    #[test]
    fn an_underlined_space_keeps_its_colour() {
        let (answer, _) = run(&request("a\x1b[4;31m \x1b[0mb", "a\x1b[4m \x1b[0mb")).unwrap();
        assert_eq!(first(&answer)["differences"], 1);
        assert_eq!(first(&answer)["shown"][0]["col"], 1);
        assert_eq!(first(&answer)["shown"][0]["what"], "fg");
    }

    #[test]
    fn a_wide_glyph_takes_two_columns() {
        let (answer, _) = run(&request("\u{6f22}a", "a\u{6f22}")).unwrap();
        let shown = &first(&answer)["shown"];
        assert_eq!(first(&answer)["differences"], 3);
        assert_eq!(shown[0]["what"], "glyph,width");
        assert_eq!(shown[1]["col"], 1);
    }

    #[test]
    fn a_held_update_is_flushed_and_named() {
        let (answer, _) = run(&json!({ "tapes": [{ "name": "t", "size": [8, 2], "golden": [{ "bytes": "\x1b[?2026hab" }] }] })).unwrap();
        assert_eq!(answer["tapes"][0]["open"], json!([0]));
    }

    #[test]
    fn a_broken_seal_is_drift() {
        let tape = json!({ "tapes": [{ "name": "t", "size": [8, 2], "golden": [{ "bytes": "ab" }], "seals": ["0000000000000000"] }] });
        let (answer, clean) = run(&tape).unwrap();
        assert!(!clean);
        assert_eq!(answer["tapes"][0]["drift"][0]["step"], 0);
    }
}

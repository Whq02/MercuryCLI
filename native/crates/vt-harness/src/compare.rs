use alacritty_terminal::term::cell::Flags;

use crate::screen::{Glyph, Screen, Width, describe};

const MARKS_A_SPACE: Flags = Flags::INVERSE.union(Flags::STRIKEOUT).union(Flags::ALL_UNDERLINES);

pub struct Difference {
    pub row: Option<i32>,
    pub col: Option<usize>,
    pub what: String,
    pub golden: String,
    pub now: String,
}

pub struct Tally {
    pub cells: usize,
    pub differences: usize,
    pub shown: Vec<Difference>,
}

fn cursor_words(screen: &Screen) -> String {
    let shown = if screen.cursor.visible { "shown" } else { "hidden" };
    format!("row {} col {} {shown}", screen.cursor.row, screen.cursor.col)
}

fn inkless(cell: &Glyph) -> bool {
    cell.text == " " && cell.width == Width::Narrow && !cell.attrs.intersects(MARKS_A_SPACE)
}

fn fields(golden: &Glyph, now: &Glyph) -> Vec<&'static str> {
    let ink = !(inkless(golden) && inkless(now));
    let mut what = Vec::new();
    if golden.text != now.text {
        what.push("glyph");
    }
    if golden.width != now.width {
        what.push("width");
    }
    if ink && golden.fg != now.fg {
        what.push("fg");
    }
    if golden.bg != now.bg {
        what.push("bg");
    }
    if ink && golden.underline != now.underline {
        what.push("underline-color");
    }
    if ink && golden.attrs != now.attrs {
        what.push("attributes");
    }
    if golden.link != now.link {
        what.push("link");
    }
    what
}

impl Tally {
    fn note(&mut self, limit: usize, difference: Difference) {
        self.differences += 1;
        if self.shown.len() < limit {
            self.shown.push(difference);
        }
    }

    fn whole(&mut self, limit: usize, what: &str, golden: String, now: String) {
        self.note(limit, Difference { row: None, col: None, what: what.to_owned(), golden, now });
    }

    fn rows(&mut self, limit: usize, row: i32, golden: &[Glyph], now: &[Glyph]) {
        for (col, (left, right)) in golden.iter().zip(now.iter()).enumerate() {
            self.cells += 1;
            let what = fields(left, right);
            if what.is_empty() {
                continue;
            }
            self.note(limit, Difference { row: Some(row), col: Some(col), what: what.join(","), golden: describe(left), now: describe(right) });
        }
    }
}

pub fn compare(golden: &Screen, now: &Screen, limit: usize) -> Tally {
    let mut tally = Tally { cells: 0, differences: 0, shown: Vec::new() };
    if (golden.cols, golden.rows) != (now.cols, now.rows) {
        tally.whole(limit, "size", format!("{}x{}", golden.cols, golden.rows), format!("{}x{}", now.cols, now.rows));
    }
    if golden.alt != now.alt {
        let words = |alt: bool| if alt { "alternate screen" } else { "main screen" }.to_owned();
        tally.whole(limit, "screen", words(golden.alt), words(now.alt));
    }
    if golden.cursor != now.cursor {
        tally.whole(limit, "cursor", cursor_words(golden), cursor_words(now));
    }
    if golden.scrollback.len() != now.scrollback.len() {
        tally.whole(limit, "scrollback", format!("{} rows", golden.scrollback.len()), format!("{} rows", now.scrollback.len()));
    }
    let depth = golden.scrollback.len().min(now.scrollback.len()) as i32;
    for row in -depth..0 {
        if let (Some(left), Some(right)) = (golden.row(row), now.row(row)) {
            tally.rows(limit, row, left, right);
        }
    }
    for row in 0..golden.rows.min(now.rows) as i32 {
        if let (Some(left), Some(right)) = (golden.row(row), now.row(row)) {
            tally.rows(limit, row, left, right);
        }
    }
    tally
}

use alacritty_terminal::Term;
use alacritty_terminal::event::VoidListener;
use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::{Column, Line};
use alacritty_terminal::term::TermMode;
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::vte::ansi::Color;

const SHOWN: Flags = Flags::BOLD
    .union(Flags::DIM)
    .union(Flags::ITALIC)
    .union(Flags::INVERSE)
    .union(Flags::HIDDEN)
    .union(Flags::STRIKEOUT)
    .union(Flags::ALL_UNDERLINES);

#[derive(Clone, PartialEq, Eq)]
pub struct Glyph {
    pub text: String,
    pub width: Width,
    pub fg: Color,
    pub bg: Color,
    pub underline: Option<Color>,
    pub attrs: Flags,
    pub link: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Width {
    Narrow,
    Wide,
    Spacer,
    LeadingSpacer,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Cursor {
    pub row: i32,
    pub col: usize,
    pub visible: bool,
}

pub struct Screen {
    pub cols: usize,
    pub rows: usize,
    pub alt: bool,
    pub cursor: Cursor,
    pub scrollback: Vec<Vec<Glyph>>,
    pub lines: Vec<Vec<Glyph>>,
}

fn glyph_of(cell: &Cell) -> Glyph {
    let mut text = String::new();
    text.push(cell.c);
    if let Some(marks) = cell.zerowidth() {
        text.extend(marks.iter());
    }
    let width = if cell.flags.contains(Flags::WIDE_CHAR) {
        Width::Wide
    } else if cell.flags.contains(Flags::WIDE_CHAR_SPACER) {
        Width::Spacer
    } else if cell.flags.contains(Flags::LEADING_WIDE_CHAR_SPACER) {
        Width::LeadingSpacer
    } else {
        Width::Narrow
    };
    Glyph {
        text,
        width,
        fg: cell.fg,
        bg: cell.bg,
        underline: cell.underline_color(),
        attrs: cell.flags.intersection(SHOWN),
        link: cell.hyperlink().map(|link| link.uri().to_owned()),
    }
}

fn row_of(term: &Term<VoidListener>, line: Line) -> Vec<Glyph> {
    let grid = term.grid();
    (0..grid.columns()).map(|col| glyph_of(&grid[line][Column(col)])).collect()
}

impl Screen {
    pub fn read(term: &Term<VoidListener>) -> Screen {
        let grid = term.grid();
        let history = grid.history_size() as i32;
        let point = grid.cursor.point;
        Screen {
            cols: grid.columns(),
            rows: grid.screen_lines(),
            alt: term.mode().contains(TermMode::ALT_SCREEN),
            cursor: Cursor {
                row: point.line.0,
                col: point.column.0,
                visible: term.mode().contains(TermMode::SHOW_CURSOR),
            },
            scrollback: (-history..0).map(|line| row_of(term, Line(line))).collect(),
            lines: (0..grid.screen_lines() as i32).map(|line| row_of(term, Line(line))).collect(),
        }
    }

    pub fn row(&self, row: i32) -> Option<&Vec<Glyph>> {
        if row < 0 {
            let back = self.scrollback.len() as i32 + row;
            if back < 0 { None } else { self.scrollback.get(back as usize) }
        } else {
            self.lines.get(row as usize)
        }
    }

    pub fn row_text(&self, row: i32) -> String {
        self.row(row)
            .map(|cells| {
                cells
                    .iter()
                    .filter(|cell| cell.width != Width::Spacer && cell.width != Width::LeadingSpacer)
                    .map(|cell| cell.text.as_str())
                    .collect::<String>()
                    .trim_end()
                    .to_owned()
            })
            .unwrap_or_default()
    }

    pub fn seal(&self) -> String {
        let mut hash = Fnv::new();
        hash.text(&format!("{}x{} {} ", self.cols, self.rows, if self.alt { "alt" } else { "main" }));
        hash.text(&format!("cursor {} {} {} ", self.cursor.row, self.cursor.col, self.cursor.visible));
        hash.text(&format!("scrollback {} ", self.scrollback.len()));
        for line in self.scrollback.iter().chain(self.lines.iter()) {
            for cell in line {
                hash.text(&describe(cell));
                hash.text("\u{1f}");
            }
            hash.text("\u{1e}");
        }
        format!("{:016x}", hash.0)
    }
}

pub fn color_words(color: &Color) -> String {
    match color {
        Color::Named(named) => format!("{named:?}"),
        Color::Indexed(index) => format!("idx{index}"),
        Color::Spec(rgb) => format!("#{:02x}{:02x}{:02x}", rgb.r, rgb.g, rgb.b),
    }
}

pub fn attr_words(attrs: Flags) -> Vec<&'static str> {
    [
        (Flags::BOLD, "bold"),
        (Flags::DIM, "dim"),
        (Flags::ITALIC, "italic"),
        (Flags::INVERSE, "inverse"),
        (Flags::HIDDEN, "hidden"),
        (Flags::STRIKEOUT, "strike"),
        (Flags::UNDERLINE, "underline"),
        (Flags::DOUBLE_UNDERLINE, "double-underline"),
        (Flags::UNDERCURL, "undercurl"),
        (Flags::DOTTED_UNDERLINE, "dotted-underline"),
        (Flags::DASHED_UNDERLINE, "dashed-underline"),
    ]
    .into_iter()
    .filter(|(flag, _)| attrs.contains(*flag))
    .map(|(_, word)| word)
    .collect()
}

pub fn width_words(width: Width) -> &'static str {
    match width {
        Width::Narrow => "narrow",
        Width::Wide => "wide",
        Width::Spacer => "spacer",
        Width::LeadingSpacer => "leading-spacer",
    }
}

pub fn describe(cell: &Glyph) -> String {
    let mut words = vec![format!("{:?}", cell.text), width_words(cell.width).to_owned()];
    words.push(format!("fg={}", color_words(&cell.fg)));
    words.push(format!("bg={}", color_words(&cell.bg)));
    if let Some(underline) = &cell.underline {
        words.push(format!("underline-color={}", color_words(underline)));
    }
    words.extend(attr_words(cell.attrs).into_iter().map(str::to_owned));
    if let Some(link) = &cell.link {
        words.push(format!("link={link}"));
    }
    words.join(" ")
}

struct Fnv(u64);

impl Fnv {
    fn new() -> Fnv {
        Fnv(0xcbf2_9ce4_8422_2325)
    }

    fn text(&mut self, text: &str) {
        for byte in text.bytes() {
            self.0 ^= u64::from(byte);
            self.0 = self.0.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
}

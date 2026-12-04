use std::time::Duration;

use alacritty_terminal::Term;
use alacritty_terminal::event::VoidListener;
use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::term::Config;
use alacritty_terminal::vte::ansi::{Processor, Timeout};

use crate::screen::Screen;

#[derive(Default)]
pub struct HeldUpdate(bool);

impl Timeout for HeldUpdate {
    fn set_timeout(&mut self, _: Duration) {
        self.0 = true;
    }

    fn clear_timeout(&mut self) {
        self.0 = false;
    }

    fn pending_timeout(&self) -> bool {
        self.0
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Size {
    pub cols: usize,
    pub rows: usize,
}

impl Dimensions for Size {
    fn total_lines(&self) -> usize {
        self.rows
    }

    fn screen_lines(&self) -> usize {
        self.rows
    }

    fn columns(&self) -> usize {
        self.cols
    }
}

pub struct Step {
    pub size: Option<Size>,
    pub bytes: Vec<u8>,
}

pub struct Played {
    pub screens: Vec<Screen>,
    pub held_open: Vec<usize>,
}

pub fn play(size: Size, steps: &[Step]) -> Played {
    let config = Config { scrolling_history: 2000, ..Config::default() };
    let mut term = Term::new(config, &size, VoidListener);
    let mut parser: Processor<HeldUpdate> = Processor::new();
    let mut now = size;
    let mut screens = Vec::with_capacity(steps.len());
    let mut held_open = Vec::new();
    for (index, step) in steps.iter().enumerate() {
        if let Some(next) = step.size {
            if next != now {
                term.resize(next);
                now = next;
            }
        }
        parser.advance(&mut term, &step.bytes);
        if parser.sync_timeout().pending_timeout() {
            parser.stop_sync(&mut term);
            held_open.push(index);
        }
        screens.push(Screen::read(&term));
    }
    Played { screens, held_open }
}

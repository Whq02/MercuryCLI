#!/usr/bin/env python3
"""test-cost.py: what the language test costs in model spend, from stated assumptions.

Measured inputs:
- prices a million tokens: evidence/prices.txt (read on the makers' pages, 19 and 20 December 2026).
- the reference a Quicksilver run carries: LANGUAGE.md 35,806 tokens and LIBRARY.md 32,323 tokens
  (o200k_base, commit 61c4abfa3).
Assumed inputs (not measured; the pilot replaces them):
- the requests and tokens of one run in each task group, below. The measured runs they start from are small
  repairs: 3 to 10 requests a run (evidence/scoreboard.md, part 3), and 38,190 to 106,496 input tokens a run in
  the 12 runs of evidence/cost-runs-m1.log.
- a Quicksilver run makes the same number of requests as the other runs. The test measures this number.
"""
REFERENCE = 35806 + 32323

# requests, input tokens written to the cache, input tokens read from the cache, output tokens
GROUPS = {
    "repair": (8, 10_000, 100_000, 2_500),
    "change": (16, 28_000, 292_000, 8_000),
    "write": (22, 40_000, 380_000, 14_000),
}
TASKS_A_GROUP = 20
LANGUAGES = 5
TRIALS = 3

# USD a million tokens: cache write (or plain input where the maker has no write price), cache read, output
MODELS = {
    "Claude Opus 5.5": (5.00, 0.20, 20.00),
    "GPT-6.3 Astra": (10.00, 0.40, 40.00),
    "Gemini 4 Neon": (3.00, 0.15, 15.00),
    "Claude Haiku 5.5 (rates above 100,000 tokens)": (0.625, 0.05, 2.50),
}


def run(price, group, quicksilver):
    requests, written, read, output = GROUPS[group]
    write, hit, out = price
    if quicksilver:
        written += REFERENCE
        read += REFERENCE * (requests - 1)
    return (written * write + read * hit + output * out) / 1_000_000


total = 0.0
runs = 0
print("model | USD for one run, other languages (repair, change, write) | USD for one run, Quicksilver | runs | USD")
for name, price in MODELS.items():
    other = [run(price, g, False) for g in GROUPS]
    ours = [run(price, g, True) for g in GROUPS]
    count = TASKS_A_GROUP * len(GROUPS) * LANGUAGES * TRIALS
    spend = sum(TASKS_A_GROUP * TRIALS * ((LANGUAGES - 1) * o + q) for o, q in zip(other, ours))
    total += spend
    runs += count
    print("%s | %s | %s | %d | %.0f" % (name, ", ".join("%.3f" % v for v in other), ", ".join("%.3f" % v for v in ours), count, spend))
print("all four models | | | %d | %.0f" % (runs, total))
print("half the assumed tokens: %.0f USD. Two times the assumed tokens: %.0f USD." % (total / 2, total * 2))
pilot = total * (2 / 4) * (20 / 60) * (2 / 3)
print("the pilot (2 models, 20 tasks, 2 trials, the mean price of the four models): %.0f USD" % pilot)


def needed(base, difference):
    """Runs for each language to show DIFFERENCE between two pass percentages (two sides, 95%, power 0.8)."""
    other = base + difference
    mean = (base + other) / 2
    part = 1.959964 * (2 * mean * (1 - mean)) ** 0.5 + 0.841621 * (base * (1 - base) + other * (1 - other)) ** 0.5
    return part * part / (difference * difference)


for runs in (720, 180):
    shown = next(d for d in range(1, 40) if needed(0.70, d / 100) <= runs)
    print("with %d independent runs for each language and a pass percentage of 70%%, the smallest difference the test can show is %d (it needs %.0f runs)" % (runs, shown, needed(0.70, shown / 100)))


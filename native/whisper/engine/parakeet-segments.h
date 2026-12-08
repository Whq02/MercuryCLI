#pragma once
#include "parakeet.h"
#include <algorithm>
#include <string>
#include <vector>

struct SpeechSegment {
    std::string text;
    int64_t start;
    int64_t end;
};

static bool ends_sentence(const std::string &text) {
    const auto at = text.find_last_not_of("\"')]} ");
    return at != std::string::npos && (text[at] == '.' || text[at] == '?' || text[at] == '!');
}

static bool split_parakeet(parakeet_context *model, parakeet_state *state, int samples, std::vector<SpeechSegment> &out) {
    out.clear();
    const int64_t limit = (samples + int64_t(159)) / 160;
    for (int i = 0; i < parakeet_full_n_segments_from_state(state); ++i) {
        const std::string text = parakeet_full_get_segment_text_from_state(state, i);
        size_t offset = 0;
        bool new_segment = true;
        for (int j = 0; j < parakeet_full_n_tokens_from_state(state, i); ++j) {
            const auto token = parakeet_full_get_token_data_from_state(state, i, j);
            const char *raw = parakeet_full_get_token_text_from_state(model, state, i, j);
            const bool first = offset == 0 && !text.empty() && text.front() != ' ';
            const size_t size = parakeet_token_to_text(raw, first, nullptr, 0);
            if (size == 0) continue;
            if (size > text.size() - offset) return false;
            const auto start = std::min((samples - int64_t(1)) / 160, std::max(int64_t(0), token.t0));
            const auto end = std::min(limit, std::max(start, token.t1));
            if (!new_segment && text[offset] == ' ') {
                const auto &previous = out.back();
                new_segment = ends_sentence(previous.text) || start - previous.end >= 50;
            }
            if (new_segment) {
                if (!out.empty()) out.back().end = std::max(out.back().start, std::min(out.back().end, start));
                out.push_back({{}, start, end});
                new_segment = false;
            }
            out.back().text.append(text, offset, size);
            out.back().end = std::max(out.back().end, end);
            offset += size;
        }
        if (offset != text.size()) return false;
    }
    return true;
}

#include "whisper.h"
#include "parakeet-segments.h"
#include <algorithm>
#include <cstring>
#include <new>

struct Model {
    whisper_context *w = nullptr;
    parakeet_context *p = nullptr;
    ~Model() { if (w) whisper_free(w); if (p) parakeet_free(p); }
};

struct Decoder {
    Model *model;
    whisper_state *w = nullptr;
    parakeet_state *p = nullptr;
    std::vector<SpeechSegment> sentences;
    ~Decoder() { if (w) whisper_free_state(w); if (p) parakeet_free_state(p); }
};

extern "C" {
const char *mercury_whisper_backend(whisper_state *);
const char *mercury_parakeet_backend(parakeet_state *);

void asr_quiet() {
    auto discard = [](ggml_log_level, const char *, void *) {};
    whisper_log_set(discard, nullptr);
    parakeet_log_set(discard, nullptr);
    ggml_log_set(discard, nullptr);
}
const char *asr_version() { return whisper_version(); }
const char *asr_system() { return whisper_print_system_info(); }
Model *asr_load(const char *path, bool parakeet, bool gpu) {
    auto *m = new (std::nothrow) Model();
    if (!m) return nullptr;
    if (parakeet) {
        auto params = parakeet_context_default_params();
        params.use_gpu = gpu;
        m->p = parakeet_init_from_file_with_params_no_state(path, params);
    } else {
        auto params = whisper_context_default_params();
        params.use_gpu = gpu;
        params.flash_attn = true;
        m->w = whisper_init_from_file_with_params_no_state(path, params);
    }
    if (m->w || m->p) return m;
    delete m;
    return nullptr;
}
void asr_free(Model *m) { delete m; }
Decoder *asr_state(Model *m) {
    auto *s = new (std::nothrow) Decoder{m};
    if (!s) return nullptr;
    if (m->p) s->p = parakeet_init_state(m->p);
    else s->w = whisper_init_state(m->w);
    if (s->w || s->p) return s;
    delete s;
    return nullptr;
}
void asr_state_free(Decoder *s) { delete s; }
const char *asr_kind(Model *m) { return m->p ? "parakeet-tdt" : whisper_model_type_readable(m->w); }
bool asr_multilingual(Model *m) { return m->p || whisper_is_multilingual(m->w); }
const char *asr_backend(Decoder *s) { return s->p ? mercury_parakeet_backend(s->p) : mercury_whisper_backend(s->w); }
int asr_decode(Decoder *s, const float *samples, int len, int threads, const char *language, const char *prompt, ggml_abort_callback abort, void *data) {
    if (s->p) {
        auto p = parakeet_full_default_params(PARAKEET_SAMPLING_GREEDY);
        p.abort_callback = abort;
        p.abort_callback_user_data = data;
        p.n_threads = threads;
        p.no_context = true;
        const int code = parakeet_full_with_state(s->model->p, s->p, p, samples, len);
        if (code != 0) return code;
        return split_parakeet(s->model->p, s->p, len, s->sentences) ? 0 : -10;
    }
    auto p = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    p.abort_callback = abort;
    p.abort_callback_user_data = data;
    p.greedy.best_of = 1;
    p.n_threads = threads;
    p.no_context = true;
    p.print_special = p.print_progress = p.print_realtime = p.print_timestamps = false;
    p.suppress_blank = p.suppress_nst = true;
    p.language = language;
    p.initial_prompt = prompt;
    return whisper_full_with_state(s->model->w, s->w, p, samples, len);
}
int asr_segments(Decoder *s) { return s->p ? static_cast<int>(s->sentences.size()) : whisper_full_n_segments_from_state(s->w); }
const char *asr_language(Decoder *s) { return s->p ? "" : whisper_lang_str(whisper_full_lang_id_from_state(s->w)); }
const char *asr_text(Decoder *s, int i) { return s->p ? s->sentences[i].text.c_str() : whisper_full_get_segment_text_from_state(s->w,i); }
int64_t asr_t0(Decoder *s, int i) { return s->p ? s->sentences[i].start : whisper_full_get_segment_t0_from_state(s->w,i); }
int64_t asr_t1(Decoder *s, int i) { return s->p ? s->sentences[i].end : whisper_full_get_segment_t1_from_state(s->w,i); }
whisper_vad_context *asr_vad_load(const uint8_t *bytes, size_t len) {
    struct Input { const uint8_t *at; size_t remaining; } input{bytes, len};
    whisper_model_loader loader{&input,
        [](void *ctx, void *out, size_t n) -> size_t {
            auto *in = static_cast<Input *>(ctx);
            size_t count = std::min(n, in->remaining);
            memcpy(out, in->at, count);
            in->at += count;
            in->remaining -= count;
            return count;
        },
        [](void *ctx) { return static_cast<Input *>(ctx)->remaining == 0; },
        [](void *) {}};
    auto p = whisper_vad_default_context_params();
    p.n_threads = 1;
    p.use_gpu = false;
    auto *v = whisper_vad_init_with_params(&loader, p);
    if (v) whisper_vad_reset_state(v);
    return v;
}
float asr_vad_frame(whisper_vad_context *v, const float *frame) {
    if (!whisper_vad_detect_speech_no_reset(v, frame, 512) || whisper_vad_n_probs(v) != 1) return -1;
    return whisper_vad_probs(v)[0];
}
void asr_vad_free(whisper_vad_context *v) { whisper_vad_free(v); }
}

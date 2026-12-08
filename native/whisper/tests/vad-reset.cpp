#define whisper_vad_init_with_params upstream_vad_init
#include "whisper.cpp"
#undef whisper_vad_init_with_params

#include <fstream>
#include <iostream>
#include <random>

static bool dirty;

extern "C" whisper_vad_context *whisper_vad_init_with_params(whisper_model_loader *loader, whisper_vad_context_params params) {
    auto *v = upstream_vad_init(loader, params);
    if (!v) return nullptr;
    std::vector<float> h(ggml_nelements(v->h_state)), c(h.size());
    if (dirty) {
        std::mt19937 rng(157);
        std::uniform_real_distribution<float> value(-1, 1);
        for (size_t i = 0; i < h.size(); ++i) {
            h[i] = value(rng) * 1e7f;
            c[i] = value(rng) * 1e7f;
        }
    }
    ggml_backend_tensor_set(v->h_state, h.data(), 0, h.size() * sizeof(float));
    ggml_backend_tensor_set(v->c_state, c.data(), 0, c.size() * sizeof(float));
    return v;
}

extern "C" {
void asr_quiet();
whisper_vad_context *asr_vad_load(const uint8_t *, size_t);
float asr_vad_frame(whisper_vad_context *, const float *);
}

static std::vector<uint8_t> read_bytes(const char *path) {
    std::ifstream file(path, std::ios::binary);
    return {std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
}

int main(int argc, char **argv) {
    if (argc != 4) return 2;
    const auto model = read_bytes(argv[1]), wav = read_bytes(argv[2]);
    const char tag[] = "data";
    auto data = std::search(wav.begin(), wav.end(), tag, tag + 4);
    if (wav.end() - data < 10 || model.empty()) return 2;
    const size_t bytes = data[4] | (size_t(data[5]) << 8) | (size_t(data[6]) << 16) | (size_t(data[7]) << 24);
    data += 8;
    if (!bytes || bytes % 2 || bytes > size_t(wav.end() - data)) return 2;
    std::vector<float> pcm;
    for (auto i = data; i != data + bytes; i += 2) pcm.push_back(int16_t(i[0] | (i[1] << 8)) / 32768.f);

    asr_quiet();
    auto params = whisper_context_default_params();
    params.use_gpu = false;
    params.flash_attn = true;
    auto *whisper = whisper_init_from_file_with_params(argv[3], params);
    if (!whisper) return 2;
    std::vector<float> expected;
    size_t expected_prefix = 0;
    std::string expected_text;
    for (int take = 0; take < 3; ++take) {
        dirty = take != 0;
        auto *v = asr_vad_load(model.data(), model.size());
        if (!v) return 2;
        std::vector<float> scores;
        size_t prefix = 0, quiet = 0;
        bool voice = false, heard = false;
        for (size_t i = 0; i < pcm.size(); i += 512) {
            float frame[512]{};
            const size_t n = std::min(size_t(512), pcm.size() - i);
            std::copy_n(pcm.data() + i, n, frame);
            const float score = asr_vad_frame(v, frame);
            if (!(score >= 0 && score <= 1)) return 2;
            scores.push_back(score);
            voice = score >= (voice ? .35f : .5f);
            if (voice) {
                heard = true;
                quiet = prefix = 0;
            } else if (heard && ++quiet == 7) {
                prefix = i + n;
            }
        }
        whisper_vad_free(v);
        if (!prefix) prefix = pcm.size();
        auto opts = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
        opts.language = "en";
        opts.greedy.best_of = 1;
        opts.n_threads = 4;
        opts.no_context = opts.suppress_nst = true;
        opts.print_progress = opts.print_timestamps = false;
        if (whisper_full(whisper, opts, pcm.data(), static_cast<int>(prefix))) return 2;
        std::string text;
        for (int i = 0; i < whisper_full_n_segments(whisper); ++i) text += whisper_full_get_segment_text(whisper, i);
        std::cout << "take=" << take << " samples=" << prefix << " text=" << text << '\n';
        if (take == 0) {
            if (text.empty()) return 2;
            expected = scores;
            expected_prefix = prefix;
            expected_text = text;
        } else if (expected != scores || expected_prefix != prefix || expected_text != text) {
            std::cerr << "fresh stream classified identical PCM differently after dirty h/c allocation\n";
            return 1;
        }
    }
    whisper_free(whisper);
    return 0;
}

#include "manga_mt.h"

#include <llama-cpp.h>
#include <mutex>

namespace manga {
namespace {
constexpr int INPUT = 384;
constexpr int OUTPUT = 128;

// Match the pinned HY-MT1.5 chat template. The source is tokenized separately
// as plain text so a printed control token cannot change the conversation.
std::string translateLine(const llama_vocab *vocab, llama_context *ctx, llama_batch_ext *batch,
                          llama_sampler *sampler, const std::string &line, const Page &page) {
    llama_token tokens[INPUT];
    int count = 0;
    auto append = [&](const std::string &part, bool special) {
        int n = llama_tokenize(vocab, part.data(), part.size(), tokens + count, INPUT - count, false, special);
        if (n <= 0) return false;
        count += n;
        return true;
    };
    if (!append("<｜hy_begin▁of▁sentence｜><｜hy_User｜>将以下文本翻译为简体中文，注意只需要输出翻译后的结果，不要额外解释。\n\n", true) ||
        !append(line, false) || !append("<｜hy_Assistant｜>", true)) return {};

    llama_memory_clear(llama_get_memory(ctx), false);
    llama_sampler_reset(sampler);
    llama_pos pos = 0;
    std::string output;
    for (int step = 0; step < OUTPUT && !page.cancelled; ++step) {
        llama_batch_ext_clear(batch);
        for (int i = 0; i < count; ++i) {
            int idx = llama_batch_ext_add_token(batch, 0, tokens[i]);
            if (idx < 0 || !llama_batch_ext_set_pos(batch, idx, &pos)) return {};
            ++pos;
        }
        if (!llama_batch_ext_set_output_logits(batch, count - 1, true) ||
            llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch) != 0) return {};

        auto token = llama_sampler_sample(sampler, ctx, -1);
        if (llama_vocab_is_eog(vocab, token)) return output;
        char piece[256];
        int n = llama_token_to_piece(vocab, token, piece, sizeof(piece), 0, false);
        if (n <= 0) return {};
        output.append(piece, n);
        tokens[0] = token;
        count = 1;
    }
    // Incomplete text must not mask the original balloon.
    return {};
}
} // namespace

bool Page::run() noexcept {
    if (cancelled || lines.empty() || lines.size() > 32) return false;
    try {
        static std::once_flag init;
        std::call_once(init, [] {
            llama_log_set([](ggml_log_level, const char *, void *) {}, nullptr);
            llama_backend_init();
        });
        auto options = llama_model_default_params();
        options.n_gpu_layers = 0;
        options.load_mode = LLAMA_LOAD_MODE_MMAP;
        options.use_extra_bufts = false; // Avoid an additional repacked copy on mobile.
        options.progress_callback = [](float, void *p) { return !static_cast<Page *>(p)->cancelled; };
        options.progress_callback_user_data = this;
        llama_model_ptr weights(llama_model_load_from_file(model.c_str(), options));
        if (!weights || cancelled) return false;

        auto params = llama_context_default_params();
        params.n_ctx = INPUT + OUTPUT;
        params.n_batch = INPUT;
        params.n_ubatch = 128;
        params.n_threads = params.n_threads_batch = 4;
        params.abort_callback = [](void *p) { return static_cast<Page *>(p)->cancelled.load(); };
        params.abort_callback_data = this;
        llama_context_ptr ctx(llama_init_from_model(weights.get(), params));
        if (!ctx || cancelled) return false;
        llama_batch_ext_ptr batch(llama_batch_ext_init(ctx.get()));
        llama_sampler_ptr sampler(llama_sampler_init_greedy());
        const auto *vocab = llama_model_get_vocab(weights.get());
        if (!batch || !sampler || !vocab) return false;

        for (const auto &line : lines) {
            if (cancelled) return false;
            translations.push_back(translateLine(vocab, ctx.get(), batch.get(), sampler.get(), line, *this));
            ++completed;
        }
        return !cancelled;
    } catch (...) {
        return false;
    }
}
} // namespace manga

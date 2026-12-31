#include "manga_mt.h"

#include <llama-cpp.h>
#include <algorithm>
#include <mutex>
#include <string_view>

namespace manga {
namespace {
constexpr int INPUT = 384;
constexpr int OUTPUT = 128;
constexpr int REFERENCE = 64;

// The filenames match the hash-verified, privately installed GGUFs. Each model
// has its own training format. Leave the source language open for mixed pages.
struct Prompt {
    std::string_view filename;
    std::string_view prefix;
    std::string_view beforeReference;
    std::string_view afterReference;
    std::string_view withoutReference;
    std::string_view suffix;
};

// HY-MT1.5 contextual translation template and PLaMo 3 Translate PFML3.
// BOS is explicit because llama_tokenize below has add_special = false.
constexpr Prompt prompts[] = {
    {"HY-MT1.5-1.8B-Q4_K_M.gguf",
     "<｜hy_begin▁of▁sentence｜><｜hy_User｜>", "",
     "\n参考上面的信息，把下面的文本翻译成简体中文，注意不需要翻译上文，也不要额外解释：\n",
     "将以下文本翻译为简体中文，注意只需要输出翻译后的结果，不要额外解释。\n\n",
     "<｜hy_Assistant｜>"},
    {"plamo-3-translate-0.8b-Q4_K_M.gguf",
     "<|plamo:bos|><|plamo:tag|>dataset<|plamo:msg|>translation",
     "<|plamo:tag|>context<|plamo:msg|>",
     "<|plamo:tag|>input<|plamo:msg|>", "<|plamo:tag|>input<|plamo:msg|>",
     "<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>zh-hans<|plamo:msg|>"},
};

const Prompt *promptFor(std::string_view path) {
    const auto name = path.substr(path.find_last_of('/') + 1);
    for (const auto &prompt : prompts) {
        if (name == prompt.filename) return &prompt;
    }
    return nullptr;
}

bool hasMarker(std::string_view text) {
    return text.find("<|") != std::string_view::npos || text.find("<｜") != std::string_view::npos ||
           text.find('\0') != std::string_view::npos;
}

bool hasQuestion(std::string_view text) {
    return text.find('?') != std::string_view::npos || text.find("？") != std::string_view::npos;
}

// Plain OCR strings never enable special-token parsing. If references do not
// fit, drop the oldest first; never clip a source or split a UTF-8 sequence.
int tokenize(const llama_vocab *vocab, const Prompt &prompt, std::string_view line,
             std::string_view reference, llama_token *tokens) {
    int count = 0;
    auto append = [&](std::string_view part, bool special) {
        if (part.empty()) return true;
        if (count >= INPUT || part.size() > 4096) return false;
        int n = llama_tokenize(vocab, part.data(), part.size(), tokens + count, INPUT - count, false, special);
        if (n <= 0 || n > INPUT - count) return false;
        count += n;
        return true;
    };
    if (!append(prompt.prefix, true)) return 0;
    if (!reference.empty()) {
        if (!append(prompt.beforeReference, true)) return 0;
        const int begin = count;
        if (!append(reference, false) || count - begin > REFERENCE || !append(prompt.afterReference, true)) return 0;
    } else if (!append(prompt.withoutReference, true)) return 0;
    return append(line, false) && append(prompt.suffix, true) ? count : 0;
}

std::string generate(const llama_vocab *vocab, llama_context *ctx, llama_batch_ext *batch,
                     llama_sampler *sampler, llama_token *tokens, int count, const Page &page) {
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
        // Also reject markers assembled from ordinary token pieces.
        if (llama_vocab_is_eog(vocab, token)) return hasMarker(output) ? std::string{} : output;
        if (llama_vocab_is_control(vocab, token)) return {};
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

std::string translateLine(const llama_vocab *vocab, llama_context *ctx, llama_batch_ext *batch,
                          llama_sampler *sampler, const Prompt &prompt, const Page &page, size_t index) {
    const auto &line = page.lines[index];
    if (line.empty() || hasMarker(line)) return {};
    const size_t preceding = page.previous.size() + index;
    auto sourceAt = [&](size_t i) -> const std::string & {
        return i < page.previous.size() ? page.previous[i] : page.lines[i - page.previous.size()];
    };
    llama_token tokens[INPUT];
    for (size_t n = std::min<size_t>(Page::maxPrevious, preceding); n > 0; --n) {
        std::string reference = sourceAt(preceding - n);
        if (n == 2) reference += "\n" + sourceAt(preceding - 1);
        if (reference.empty() || hasMarker(reference)) continue;
        const int count = tokenize(vocab, prompt, line, reference, tokens);
        if (!count) continue;
        auto answer = generate(vocab, ctx, batch, sampler, tokens, count, page);
        if (page.cancelled) return {};
        // Retry in isolation if the model appears to have included the preceding
        // question in its reply, even if it put both on the same line.
        const bool copiedQuestion = hasQuestion(reference) && !hasQuestion(line) && hasQuestion(answer);
        if (!answer.empty() && !copiedQuestion && answer.find_first_of("\r\n") == std::string::npos &&
            answer.size() <= std::max<size_t>(36, line.size() * 3)) return answer;
        break;
    }
    const int count = tokenize(vocab, prompt, line, {}, tokens);
    return count ? generate(vocab, ctx, batch, sampler, tokens, count, page) : std::string{};
}
} // namespace

bool Page::run() noexcept {
    const Prompt *prompt = promptFor(model);
    if (!prompt || cancelled || lines.empty() || lines.size() > maxLines || previous.size() > maxPrevious) return false;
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

        translations.reserve(lines.size());
        for (size_t i = 0; i < lines.size(); ++i) {
            if (cancelled) return false;
            translations.push_back(translateLine(vocab, ctx.get(), batch.get(), sampler.get(), *prompt, *this, i));
            if (cancelled) return false;
            ++completed;
        }
        return !cancelled;
    } catch (...) {
        return false;
    }
}
} // namespace manga

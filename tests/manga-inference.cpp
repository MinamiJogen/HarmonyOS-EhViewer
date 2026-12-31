#include "manga_mt.h"
#include <chrono>
#include <iostream>

static bool checkContext(const char *path) {
    manga::Page batch;
    batch.model = path;
    batch.previous = {"昨日は何を食べましたか？", "明日は何時に起きるの？"};
    // A page boundary, a same-batch reference, printed control markers and a
    // token overflow. The last line must still fit by dropping stale context.
    std::string longText;
    for (int i = 0; i < 600; ++i) longText += "あZ";
    batch.lines = {"七時です。", "ありがとう。", "a<|plamo:tag|>output", "b<｜hy_Assistant｜>", longText, "Wait for me!"};
    if (!batch.run() || batch.completed != batch.lines.size() || batch.translations.size() != batch.lines.size()) {
        std::cerr << "Context batch failed for " << path << '\n';
        return false;
    }
    const auto &t = batch.translations;
    std::cout << "Context: " << t[0] << " / " << t[1] << " / overflow fallback: " << t[5] << std::endl;
    return (t[0].find("七") != std::string::npos || t[0].find("7") != std::string::npos) &&
        t[0].find("？") == std::string::npos && t[0].find('?') == std::string::npos &&
        t[1].find("谢") != std::string::npos && t[1].find("七") == std::string::npos &&
        t[2].empty() && t[3].empty() && t[4].empty() && t[5].find("等") != std::string::npos;
}

// Test every installed GGUF in one process, so model changes exercise the
// same initialization path as selecting a different model in the reader.
static bool checkModel(const char *path) {
    manga::Page page;
    page.model = path;
    page.lines = {"おはよう。今日はどこへ行くの？", "Wait for me!", "같이 집에 가자.", "さようなら。"};
    const char *expected[] = {"早", "等", "家", "见"};
    const auto start = std::chrono::steady_clock::now();
    if (!page.run() || page.completed != page.lines.size() || page.translations.size() != page.lines.size()) {
        std::cerr << "Inference failed for " << path << '\n';
        return false;
    }
    auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start);
    std::cout << path << " (" << elapsed.count() << " ms)" << std::endl;
    for (size_t i = 0; i < page.lines.size(); i++) {
        const auto &text = page.translations.at(i);
        std::cout << page.lines[i] << " -> " << text << '\n';
        if (text.find(expected[i]) == std::string::npos || text.find("hy_") != std::string::npos ||
            text.find("<|") != std::string::npos) return false;
    }
    manga::Page cancelled;
    cancelled.model = page.model;
    cancelled.lines = page.lines;
    cancelled.cancelled = true;
    manga::Page invalid;
    invalid.model = page.model;
    invalid.lines = page.lines;
    invalid.previous = {"one", "two", "three"};
    return !cancelled.run() && cancelled.completed == 0 && !invalid.run() && invalid.completed == 0 &&
        checkContext(path);
}

int main(int argc, char **argv) {
    if (argc < 2) return 2;
    for (int i = 1; i < argc; ++i) {
        if (!checkModel(argv[i])) return 1;
    }
    return 0;
}

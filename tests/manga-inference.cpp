#include "manga_mt.h"
#include <iostream>

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    manga::Page page;
    page.model = argv[1];
    page.lines = {"おはよう。今日はどこへ行くの？", "Wait for me!", "같이 집에 가자.", "さようなら。"};
    if (!page.run() || page.completed != page.lines.size()) return 1;
    for (size_t i = 0; i < page.lines.size(); i++) {
        const auto &text = page.translations.at(i);
        std::cout << page.lines[i] << " -> " << text << '\n';
        if (text.empty() || text == page.lines[i] || text.find("hy_") != std::string::npos) return 1;
    }
    manga::Page cancelled;
    cancelled.model = page.model;
    cancelled.lines = page.lines;
    cancelled.cancelled = true;
    if (cancelled.run() || cancelled.completed != 0) return 1;
    return 0;
}

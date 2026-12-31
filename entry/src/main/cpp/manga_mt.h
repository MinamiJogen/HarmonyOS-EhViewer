#pragma once

#include <atomic>
#include <string>
#include <vector>

namespace manga {
// One job owns one batch. The worker only touches its own copies of the strings.
struct Page {
    static constexpr unsigned maxLines = 32;
    static constexpr unsigned maxPrevious = 2;
    std::string model;
    // Source text just before this batch, oldest first. Never translated as results.
    std::vector<std::string> previous;
    std::vector<std::string> lines;
    std::vector<std::string> translations;
    std::atomic<bool> cancelled{false};
    std::atomic<unsigned> completed{0};
    bool run() noexcept;
};
} // namespace manga

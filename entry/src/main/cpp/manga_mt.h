#pragma once

#include <atomic>
#include <string>
#include <vector>

namespace manga {
// One job owns one page. The worker only touches its own copies of the strings.
struct Page {
    std::string model;
    std::vector<std::string> lines;
    std::vector<std::string> translations;
    std::atomic<bool> cancelled{false};
    std::atomic<unsigned> completed{0};
    bool run() noexcept;
};
} // namespace manga

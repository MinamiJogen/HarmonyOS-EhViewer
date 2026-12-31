#include "manga_mt.h"
#include <memory>
#include <napi/native_api.h>

namespace {
struct Job {
    manga::Page page;
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
    bool success = false;
};

// Only N-API callbacks on the calling event loop access this pointer. The
// inference worker gets its job directly and shares just the atomic counters.
thread_local Job *active = nullptr;

bool readString(napi_env env, napi_value value, std::string &dest) {
    char bytes[4097];
    size_t size = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok ||
        size == 0 || size >= sizeof(bytes) ||
        napi_get_value_string_utf8(env, value, bytes, sizeof(bytes), &size) != napi_ok) return false;
    dest.assign(bytes, size);
    return dest.find('\0') == std::string::npos;
}

bool readLines(napi_env env, napi_value array, uint32_t limit, std::vector<std::string> &lines) {
    uint32_t count = 0;
    if (napi_get_array_length(env, array, &count) != napi_ok || count > limit) return false;
    lines.resize(count);
    for (uint32_t i = 0; i < count; ++i) {
        napi_value value;
        if (napi_get_element(env, array, i, &value) != napi_ok || !readString(env, value, lines[i])) return false;
    }
    return true;
}

void execute(napi_env, void *data) {
    auto *job = static_cast<Job *>(data);
    job->success = job->page.run();
}

void finish(napi_env env, napi_status status, void *data) {
    std::unique_ptr<Job> job(static_cast<Job *>(data));
    active = nullptr;
    napi_delete_async_work(env, job->work);
    napi_value result;
    const auto &lines = job->page.translations;
    if (status != napi_ok || !job->success || job->page.cancelled) {
        napi_value msg;
        napi_create_string_utf8(env, "Local translation failed", NAPI_AUTO_LENGTH, &msg);
        napi_create_error(env, nullptr, msg, &result);
        napi_reject_deferred(env, job->deferred, result);
        return;
    }
    napi_create_array_with_length(env, lines.size(), &result);
    for (size_t i = 0; i < lines.size(); ++i) {
        napi_value text;
        napi_create_string_utf8(env, lines[i].data(), lines[i].size(), &text);
        napi_set_element(env, result, i, text);
    }
    napi_resolve_deferred(env, job->deferred, result);
}

napi_value translate(napi_env env, napi_callback_info info) {
    auto job = std::make_unique<Job>();
    size_t argc = 3;
    napi_value args[3];
    if (active || napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 2 ||
        !readString(env, args[0], job->page.model)) {
        napi_throw_error(env, nullptr, "Invalid or overlapping translation job");
        return nullptr;
    }
    if (!readLines(env, args[1], manga::Page::maxLines, job->page.lines) || job->page.lines.empty()) {
        napi_throw_type_error(env, nullptr, "Invalid source text");
        return nullptr;
    }
    if (argc == 3) {
        napi_valuetype type;
        if (napi_typeof(env, args[2], &type) != napi_ok ||
            (type != napi_undefined && !readLines(env, args[2], manga::Page::maxPrevious, job->page.previous))) {
            napi_throw_type_error(env, nullptr, "Invalid translation context");
            return nullptr;
        }
    }

    napi_value promise, label;
    if (napi_create_string_utf8(env, "MangaTranslation", NAPI_AUTO_LENGTH, &label) != napi_ok ||
        napi_create_promise(env, &job->deferred, &promise) != napi_ok ||
        napi_create_async_work(env, nullptr, label, execute, finish, job.get(), &job->work) != napi_ok ||
        napi_queue_async_work(env, job->work) != napi_ok) {
        if (job->work) napi_delete_async_work(env, job->work);
        napi_throw_error(env, nullptr, "Failed to queue translation");
        return nullptr;
    }
    active = job.release();
    return promise;
}

napi_value cancel(napi_env env, napi_callback_info) {
    if (active) active->page.cancelled = true;
    napi_value value;
    napi_get_undefined(env, &value);
    return value;
}

napi_value completed(napi_env env, napi_callback_info) {
    napi_value value;
    napi_create_uint32(env, active ? active->page.completed.load() : 0, &value);
    return value;
}

napi_value init(napi_env env, napi_value exports) {
    napi_property_descriptor methods[] = {
        {"translate", nullptr, translate, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"cancel", nullptr, cancel, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"completed", nullptr, completed, nullptr, nullptr, nullptr, napi_default, nullptr}
    };
    napi_define_properties(env, exports, 3, methods);
    return exports;
}

napi_module module = {1, 0, nullptr, init, "mangamt", nullptr, {nullptr}};
__attribute__((constructor)) void registerModule() {
    napi_module_register(&module);
}
} // namespace

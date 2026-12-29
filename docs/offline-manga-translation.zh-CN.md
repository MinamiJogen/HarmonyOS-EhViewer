# 离线漫画翻译与自动嵌字

此分支基于 v1.1.3（`4b00683`），面向 HarmonyOS 7 / API 26 的 ARM64 设备。实验功能按页启动，默认关闭。目标语言为简体中文，优先测试日文、英文和韩文对白。

## 使用

1. 准备 [腾讯 HY-MT1.5-1.8B 的 Q4_K_M 文件](https://huggingface.co/tencent/HY-MT1.5-1.8B-GGUF/blob/265b2e615a7dc9b06c435dc878829ad99a512ba2/HY-MT1.5-1.8B-Q4_K_M.gguf)，阅读[模型许可](https://huggingface.co/tencent/HY-MT1.5-1.8B-GGUF/blob/265b2e615a7dc9b06c435dc878829ad99a512ba2/License.txt)。将文件放在设备本地。模型未随 HAP 分发。
2. 在阅读器打开已下载或已缓存的页面，轻点中间唤出菜单，点「翻译本页」→「导入并翻译」。也可提前在阅读器设置中导入。应用会复制到私有目录并校验大小和 SHA-256，需要额外约 1.13 GB 空间。只有校验成功的副本会生效。
3. 识别时可继续看图，菜单中可查看进度或取消。完成后用「查看原文」和「显示译文」来回对照。翻译会停止自动翻页，翻页后需手动翻译下一页。退出阅读、切换原图或翻页会清空本页译文。进入后台会取消进行中的翻译。
4. 在阅读器设置中点「移除模型」可释放应用内的模型空间。设备上的原始模型文件和漫画都会保留。

文件名为 `HY-MT1.5-1.8B-Q4_K_M.gguf`，大小为 1,133,080,512 字节，SHA-256 为 `4383ac0c3c8e476de98ff979c2a3f069f8c4fb385e7860cf2d28da896cc477c7`。其他版本、量化方式和同名错误文件无法通过校验。

## 处理流程与限制

- 识字使用鸿蒙 [Core Vision Kit](https://developer.huawei.com/consumer/cn/doc/harmonyOS-references/core-vision-text-recognition-api/)，启动前检查设备系统能力。硬件、地区及图片质量受[官方限制](https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/core-vision-introduction)影响。只读当前页的本地文件，解码为不超过约 500 万像素的 RGBA 位图，识别后立即释放。动图不参与翻译。
- [小艺翻译](https://consumer.huawei.com/cn/support/content/zh-cn16098607/)提供离线语言包，本项目使用的手机 SDK 中未找到可强制离线并返回译文的公开接口。[系统端侧问答模型](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/dataaugmentation-localchatmodel/)也有设备和开发者资格限制。因此应用通过 N-API 在后台线程调用 [llama.cpp](https://github.com/ggml-org/llama.cpp/tree/v1.2.0) 和独立的翻译模型。翻译流程不发起网络请求，不上传漫画或识别文字，也不写入译文缓存。阅读器本身的联网加载、预载和应用更新检查仍按原逻辑运行。
- 同一识别块内按行距和交叠程度合并文字，竖排按从右到左排列。仅包含汉字或标点的块、区域过大和疑似重复的框会跳过。每页翻译最多 32 段不同原文，每段最多 240 个 UTF-16 代码单元。长度超限、推理中断或输出不可用的部分保留原文。各段独立翻译，口语、双关、称谓和省略主语的短句容易误译。
- 白底黑字覆盖层按识别坐标自动换行和缩放，跟随图片平移、缩放和填充模式。原始图片不会改写。手写体、拟声词、注音、竖排断列、倾斜文字和彩色背景是重点误差来源。当前没有气泡分割或背景修复，白底可能遮住局部画面。

## 构建和验证

在分支根目录运行 `ohpm install`，然后按项目 README 构建。首次 CMake 配置会下载校验过的 llama.cpp 源码。离线构建时可将[固定版本源码包](https://codeload.github.com/ggml-org/llama.cpp/tar.gz/refs/tags/v1.2.0)预先放到 `tools/build/manga/llama.tar.gz`。模型仅在本地测试或设备导入时需要。

以下命令可运行模拟平台接口的测试，并在主机用相同 C++ 推理代码处理四条自拟短句。需要 Node.js 22.13+、CMake 3.24+ 和 C++17。执行最后一条命令前请将已校验的模型放到对应路径。

```sh
node --test tests/manga-*.test.mjs
cmake -S entry/src/main/cpp -B tools/build/manga/host -DCMAKE_BUILD_TYPE=Release
cmake --build tools/build/manga/host --target mangamt -j 4
tools/build/manga/host/mangamt tools/build/manga/HY-MT1.5-1.8B-Q4_K_M.gguf
```

真机验收时用已下载的画廊，在飞行模式下分别测试横排英文、竖排日文和多气泡页面。核对翻译前后文字位置、双击与双指缩放、快速来回翻页、切换图源、取消、返回和切后台。记录首次加载耗时、每页耗时、内存峰值及连续翻译后的发热。主机测试无法确认设备端识别率、排版位置或推理速度。

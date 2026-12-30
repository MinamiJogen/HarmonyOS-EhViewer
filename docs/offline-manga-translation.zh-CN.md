# 漫画翻译与自动嵌字

此分支基于 v1.1.3（`4b00683`），面向 HarmonyOS 7 / API 26 的 ARM64 设备。实验功能按页启动，默认关闭。目标语言为简体中文，优先测试日文、英文和韩文对白。

## 默认使用系统翻译

1. 打开已下载或已缓存的漫画页，轻点中间唤出菜单，点「系统翻译」。应用在本地识别对白，无需导入模型。
2. 点「选中全部原文」，在鸿蒙[文本选择菜单](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/ts-text-common/)中点「翻译」。也可以长按选取部分文字。若设备没有提供此项，可复制原文到小艺翻译的「文本翻译」。
3. 复制译文，回到阅读器点「粘贴」，核对后点「嵌入本页」。只有一段对白时直接粘贴即可。多段请保留每行开头的编号，例如 `[2] 晚上好`。编号可以乱序，未填写的气泡保留原文。应用只在用户主动粘贴时获取剪贴板内容。
4. 点「查看原文」或「显示译文」切换显示，也可在阅读器设置中点「编辑本页译文」。翻页、换图源或退出阅读时会清空本页的识别结果与译文。

**系统翻译可能联网。** 鸿蒙 API 26 的公开接口没有提供强制离线和自动回传小艺译文的选项。需要断网使用时，请先在小艺 → 小艺翻译 → 文本翻译 → 右上角 → [离线翻译包](https://consumer.huawei.com/cn/support/content/zh-cn16098607/)下载目标语种，然后断网使用文本翻译。系统选词面板是否能直接使用离线包尚待真机确认。小艺的[连续翻译](https://consumer.huawei.com/cn/support/content/zh-cn16053636/)需要联网，内容会发送到小艺服务器，阅读器不会主动启动它。

## 可选的整页自动离线翻译

1. 在阅读器设置 → 漫画翻译查看[混元模型许可与使用限制](https://modelscope.cn/models/Tencent-Hunyuan/HY-MT1.5-1.8B-GGUF/resolve/acac2122e32c8d7e6221fb135f918f6e6c87ce49/License.txt)。点「Wi-Fi 下载混元（1.13 GB）」即可从[腾讯混元的魔搭仓库](https://modelscope.cn/models/Tencent-Hunyuan/HY-MT1.5-1.8B-GGUF)下载。默认等待非计费 Wi-Fi，打开「允许本次使用移动数据」后可使用非漫游移动网络。安装应用和进入阅读器均不会自行发起新下载。
2. 下载时可以暂停、继续或取消。下载完成后应用会自动校验并启用模型。点「翻译本页」即可在本机识别、翻译并嵌字。也可以在阅读器设置中点「使用系统选词翻译」。
3. 识别时可继续看图，菜单中可查看进度或取消。完成后用「查看原文」和「显示译文」来回对照。翻译会停止自动翻页，翻页后需手动翻译下一页。退出阅读、切换原图或翻页会清空本页译文。进入后台会取消进行中的翻译。
4. 在阅读器设置中点「移除模型」可释放应用内的模型空间。设备上的原始模型文件和漫画都会保留。

若魔搭不可用，可另行获取 [腾讯 HY-MT1.5-1.8B 的 Q4_K_M 文件](https://huggingface.co/tencent/HY-MT1.5-1.8B-GGUF/blob/265b2e615a7dc9b06c435dc878829ad99a512ba2/HY-MT1.5-1.8B-Q4_K_M.gguf)，在同一设置页点「从本地文件导入」。手动导入会在应用目录保留一份副本。

### 下载、校验与发布

- 应用通过[鸿蒙后台下载服务](https://developer.huawei.com/consumer/cn/doc/harmonyos-faqs/basic-services-kit-faq-0010)从[魔搭固定版本](https://modelscope.cn/models/Tencent-Hunyuan/HY-MT1.5-1.8B-GGUF/resolve/acac2122e32c8d7e6221fb135f918f6e6c87ce49/HY-MT1.5-1.8B-Q4_K_M.gguf)直接下载，不需要自建下载服务、仓库令牌或画廊账户。下载请求不携带漫画、识别文字或画廊登录信息。网络可用性与下载速度取决于设备网络及托管平台。
- 模型不随 HAP 分发。系统任务把数据写入应用私有目录的临时文件，应用只记录任务编号。若进程退出，重新进入阅读器时会查询已有任务，接续显示进度或校验已完成的文件。系统通知代表传输结果，模型可用状态以阅读器校验结果为准。
- 文件名为 `HY-MT1.5-1.8B-Q4_K_M.gguf`，大小为 1,133,080,512 字节，SHA-256 为 `4383ac0c3c8e476de98ff979c2a3f069f8c4fb385e7860cf2d28da896cc477c7`。下载和手动导入共用校验逻辑。通过后在同一目录改名启用，下载流程不需要额外的完整副本。
- 应用内附有[腾讯混元社区许可](../entry/src/main/resources/rawfile/Tencent-HY-LICENSE.txt)和[权利声明](../entry/src/main/resources/rawfile/Tencent-HY-Notice.txt)。该许可不适用于欧盟、英国和韩国。此功能由应用独立提供，与腾讯无关联，未获腾讯赞助或背书。当前为本地实验分支，对外发布前应按第 3(e) 条补充实际提供方的法定全名和主体信息，并核对第 5 条及附件中的使用限制。

## 处理流程与限制

- 识字使用鸿蒙 [Core Vision Kit](https://developer.huawei.com/consumer/cn/doc/harmonyOS-references/core-vision-text-recognition-api/)，启动前检查设备系统能力。硬件、地区及图片质量受[官方限制](https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/core-vision-introduction)影响。只读当前页的本地文件，解码为不超过约 500 万像素的 RGBA 位图，识别后立即释放。动图不参与翻译。
- 整页自动离线模式通过 N-API 在后台线程调用 [llama.cpp](https://github.com/ggml-org/llama.cpp/tree/v1.2.0) 和独立模型。此模式的翻译流程不发起网络请求，不上传漫画或识别文字，也不写入译文缓存。阅读器本身的联网加载、预载和应用更新检查仍按原逻辑运行。
- 同一识别块内按行距和交叠程度合并文字，竖排按从右到左排列。仅包含汉字或标点的块、区域过大和疑似重复的框会跳过。整页自动模式每页翻译最多 32 段不同原文，每段最多 240 个 UTF-16 代码单元。长度超限、推理中断或输出不可用的部分保留原文。各段独立翻译，口语、双关、称谓和省略主语的短句容易误译。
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

真机验收时先在 Wi-Fi 下验证完整下载、暂停与恢复、切到移动网络时的等待状态、取消清理、重启后找回任务，以及校验成功后能否直接翻译。随后用已下载的画廊，在飞行模式下分别测试横排英文、竖排日文和多气泡页面。核对翻译前后文字位置、双击与双指缩放、快速来回翻页、切换图源、取消、返回和切后台。记录首次加载耗时、每页耗时、内存峰值及连续翻译后的发热。主机模拟测试无法确认设备端下载行为、识别率、排版位置或推理速度。

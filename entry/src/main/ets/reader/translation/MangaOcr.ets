import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { textRecognition } from '@kit.CoreVisionKit';
import { MangaRegion, mangaRegions } from './MangaRegions';

// Core Vision cannot process concurrent requests, even across reader instances.
let recognizing: boolean = false;

export async function recognizeMangaPage(uri: string): Promise<MangaRegion[]> {
  if (!/^file:\/\/(?:docs)?\/[^/]/.test(uri) || uri.includes('\0')) {
    throw new Error('请先将本页缓存到本机');
  }
  if (recognizing) throw new Error('文字识别正在收尾，请稍后再试');
  recognizing = true;
  let file: fileIo.File | undefined;
  let source: image.ImageSource | undefined;
  let bitmap: image.PixelMap | undefined;
  let initialized = false;
  let failure = '此设备暂不支持鸿蒙文字识别';
  try {
    if (!canIUse('SystemCapability.AI.OCR.TextRecognition')) throw new Error();
    failure = '无法读取本地漫画页，请重新加载';
    // Private cache paths are raw; keep the encoded document URI and its access grant intact.
    file = await fileIo.open(uri.startsWith('file:///') ? uri.substring(7) : uri, fileIo.OpenMode.READ_ONLY);
    source = image.createImageSource(file.fd);
    failure = '本页图片无法解码';
    if (await source.getFrameCount() !== 1) {
      failure = '暂不支持翻译动图';
      throw new Error();
    }
    const original = (await source.getImageInfo()).size;
    // Bound the second decoded copy to about 20 MB without changing the aspect ratio.
    const ratio = Math.min(1, 4096 / Math.max(original.width, original.height),
      Math.sqrt(5000000 / (original.width * original.height)));
    const width = Math.round(original.width * ratio);
    const height = Math.round(original.height * ratio);
    if (width <= 100 || height <= 100) {
      failure = '本页尺寸不适合文字识别';
      throw new Error();
    }
    bitmap = await source.createPixelMap({
      desiredSize: { width, height },
      desiredPixelFormat: image.PixelMapFormat.RGBA_8888
    });
    const info = await bitmap.getImageInfo();
    if (info.pixelFormat !== image.PixelMapFormat.RGBA_8888) throw new Error();
    failure = '鸿蒙文字识别服务暂不可用';
    initialized = await textRecognition.init();
    if (!initialized) throw new Error();
    failure = '本页文字识别失败，请稍后重试';
    const result = await textRecognition.recognizeText({ pixelMap: bitmap }, { isDirectionDetectionSupported: true });
    return mangaRegions(result.blocks, info.size.width, info.size.height);
  } catch (_) {
    // SDK errors may contain private file paths or recognized text.
    throw new Error(failure);
  } finally {
    if (initialized) {
      try { await textRecognition.release(); } catch (_) {}
    }
    if (bitmap) {
      try { await bitmap.release(); } catch (_) {}
    }
    if (source) {
      try { await source.release(); } catch (_) {}
    }
    if (file) {
      try { await fileIo.close(file); } catch (_) {}
    }
    recognizing = false;
  }
}

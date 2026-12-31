import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { textRecognition } from '@kit.CoreVisionKit';
import { fineRegions, MangaRegion, mangaRegions } from './MangaRegions';

// Core Vision cannot process concurrent requests, even across reader instances.
let recognizing: boolean = false;
let activeAnchors: Promise<MangaRegion[]> | undefined;

export async function recognizeMangaPage(uri: string): Promise<MangaRegion[]> {
  if (!/^file:\/\/(?:docs)?\/[^/]/.test(uri) || uri.includes('\0')) {
    throw new Error('请先将本页缓存到本机');
  }
  // A switch back to local translation can arrive while a reader alignment
  // is releasing Core Vision. Never fail the explicit request for that reason.
  if (activeAnchors) {
    try { await activeAnchors; } catch (_) {}
  }
  return recognizePage(uri, 'local');
}

// Use the displayed original, not a cropped or scaled reader screenshot.
// Do not queue stale pages while another reader or a real translation owns OCR.
export async function recognizeFineAnchors(uri: string): Promise<MangaRegion[]> {
  const check = uri.replace(/%(?:25)*2e/gi, '.');
  if (!/^file:\/\/(?:docs)?\/[^/]/.test(uri) ||
    /(^|\/)\.{1,2}(\/|$|[?#])|[\\\x00]|%(?:25)*(?:2f|5c|00)/i.test(check)) {
    throw new Error('请先将本页缓存到本机');
  }
  if (recognizing || activeAnchors) throw new Error('文字识别正在收尾，请稍后再试');
  activeAnchors = recognizePage(uri, 'anchors');
  try {
    return await activeAnchors;
  } finally {
    activeAnchors = undefined;
  }
}

export async function recognizeFinePage(uri: string, joinSingles: boolean = true): Promise<MangaRegion[]> {
  if (!/^file:\/\/\/[^/]/.test(uri) || /(^|\/)\.{1,2}(\/|$)|[\\\x00]/.test(uri)) {
    throw new Error('请先下载本页再进行精翻');
  }
  // Let an in-flight reader finish. A timeout must never force-release the
  // other caller's engine or turn a busy page into a blank translation.
  for (let i = 0; recognizing && i < 50; i++) {
    await new Promise<void>((resolve) => { setTimeout(() => resolve(), 100); });
  }
  return recognizePage(uri, 'fine', joinSingles);
}

async function recognizePage(uri: string, purpose: string, joinSingles: boolean = true): Promise<MangaRegion[]> {
  if (recognizing) throw new Error('文字识别正在收尾，请稍后再试');
  const fine = purpose === 'fine';
  const anchors = purpose === 'anchors';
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
    const mode = fine || (anchors && uri.startsWith('file:///')) ?
      fileIo.OpenMode.READ_ONLY | fileIo.OpenMode.NOFOLLOW | fileIo.OpenMode.NONBLOCK :
      fileIo.OpenMode.READ_ONLY;
    file = await fileIo.open(uri.startsWith('file:///') ? uri.substring(7) : uri, mode);
    source = image.createImageSource(file.fd);
    failure = '本页图片无法解码';
    if (await source.getFrameCount() !== 1) {
      failure = '暂不支持翻译动图';
      throw new Error();
    }
    const original = (await source.getImageInfo()).size;
    // The reader keeps a second decoded copy. Fine OCR only needs the current
    // page, so it can preserve more small print on high-resolution downloads.
    const ratio = Math.min(1, 4096 / Math.max(original.width, original.height),
      Math.sqrt((fine ? 8500000 : 5000000) / (original.width * original.height)));
    const width = anchors ? Math.floor(original.width * ratio) : Math.round(original.width * ratio);
    const height = anchors ? Math.floor(original.height * ratio) : Math.round(original.height * ratio);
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
    if (anchors && info.size.width * info.size.height > 5000000) throw new Error();
    failure = '鸿蒙文字识别服务暂不可用';
    initialized = await textRecognition.init();
    if (!initialized) throw new Error();
    failure = '本页文字识别失败，请稍后重试';
    const result = await textRecognition.recognizeText({ pixelMap: bitmap }, { isDirectionDetectionSupported: true });
    if (fine || anchors) {
      failure = '本页文字识别结果或位置不完整，请稍后重试';
      return fineRegions(result, info.size.width, info.size.height, joinSingles, anchors);
    }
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

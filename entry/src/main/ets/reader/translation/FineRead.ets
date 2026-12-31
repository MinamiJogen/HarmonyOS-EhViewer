import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { releaseReaderMap } from '../ReaderArt';
import { fineLayerPath } from './FineLayers';
import { MangaBackdrop } from './MangaBackdrop';

// A finished layer is immutable and already contains both the cleaned
// background and the lettering. Only decode the transparent page.
export async function readFineLayer(dir: string, id: string, index: number,
  active: () => boolean): Promise<MangaBackdrop | undefined> {
  if (!active()) return undefined;
  let bitmap: image.PixelMap | undefined;
  let source: image.ImageSource | undefined;
  let file: fileIo.File | undefined;
  try {
    file = await fileIo.open(fineLayerPath(dir, id, index),
      fileIo.OpenMode.READ_ONLY | fileIo.OpenMode.NOFOLLOW | fileIo.OpenMode.NONBLOCK);
    if (!active()) return undefined;
    source = image.createImageSource(file.fd);
    const size = (await source.getImageInfo()).size;
    if (!active() || !(size.width > 0 && size.height > 0) || Math.max(size.width, size.height) > 3072 ||
      size.width * size.height > 3500000) return undefined;
    bitmap = await source.createPixelMap();
    if (!active()) return undefined;
    const layer: MangaBackdrop = { bitmap, styles: [], lettered: true };
    bitmap = undefined;
    return layer;
  } catch (_) {
    // A damaged layer must not prevent reading the original or the saved translation.
    return undefined;
  } finally {
    if (bitmap) await releaseReaderMap(bitmap);
    if (source) {
      try { await source.release(); } catch (_) {}
    }
    if (file) {
      try { await fileIo.close(file); } catch (_) {}
    }
  }
}

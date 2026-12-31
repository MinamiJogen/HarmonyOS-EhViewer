const MAX_ZOOM: number = 5;
const DOUBLE_TAP_ZOOM: number = 2;

// All distances are in viewport vp. Only the source aspect ratio uses pixels.
export class ReaderZoom {
  scale: number = 1;
  x: number = 0;
  y: number = 0;

  private width: number = 0;
  private height: number = 0;
  private aspect: number = 0;
  private naturalWidth: number = 0;
  private scaling: string = '';
  private origin: string = '4';
  private fixed: number = 1.5;
  private fitContain: boolean = true;
  private baseScale: number = 1;
  private startScale: number = 1;
  private startX: number = 0;
  private startY: number = 0;
  private panned: boolean = false;

  isZoomed(): boolean {
    // The page should own the swipe only while a custom zoom can actually pan.
    return this.scale !== this.baseScale && this.canPan();
  }

  reset(): void {
    this.scale = this.baseScale;
    this.panned = false;
    const dx = this.origin === '0' || this.origin === '2' ? 1 : -1;
    const dy = this.origin === '0' || this.origin === '1' ? 1 : -1;
    this.move(this.origin === '4' ? 0 : dx * 1000000, this.origin === '4' ? 0 : dy * 1000000);
  }

  configure(mode: string, origin: string, fixedPercent: number): void {
    this.scaling = mode;
    this.origin = origin;
    this.fixed = fixedPercent / 100;
    this.fit();
  }

  canPan(): boolean {
    return this.scale > 1.001;
  }

  canPanAxis(vertical: boolean): boolean {
    if (this.aspect <= 0) return false;
    return vertical ? Math.min(this.height, this.width / this.aspect) * this.scale > this.height + 0.1 :
      Math.min(this.width, this.height * this.aspect) * this.scale > this.width + 0.1;
  }

  edgeDrag(dx: number, dy: number, vertical: boolean): number {
    // At a zoomed edge even a mostly perpendicular pan can overflow the page.
    const along = vertical ? dy : dx;
    const across = vertical ? dx : dy;
    if (Math.abs(along) <= Math.abs(across)) return 0;
    const distance = vertical ? this.height : this.width;
    const excess = vertical ? this.startY + dy - this.y : this.startX + dx - this.x;
    return Math.abs(excess) > Math.min(110, Math.max(48, distance * 0.17)) ? Math.sign(excess) : 0;
  }

  setViewport(width: number, height: number): void {
    if (width <= 0 || height <= 0 || (this.width === width && this.height === height)) {
      return;
    }
    this.width = width;
    this.height = height;
    this.fit();
  }

  setFit(fitContain: boolean): void {
    if (this.fitContain !== fitContain) {
      this.fitContain = fitContain;
      this.fit();
    }
  }

  setImage(width: number, height: number): void {
    if (width > 0 && height > 0 && (this.aspect !== width / height || this.naturalWidth !== width)) {
      this.naturalWidth = width;
      this.aspect = width / height;
      this.fit();
    }
  }

  // A filter can finish during a pinch, or after the reader has panned away
  // from the configured corner. Only the visible image bounds have changed.
  setRenderedSize(width: number, height: number): void {
    if (width <= 0 || height <= 0 || (this.naturalWidth === width && this.aspect === width / height)) return;
    const zoom = this.scale / this.baseScale;
    const beforeX = this.x;
    const beforeY = this.y;
    const oldScale = this.scale;
    const moved = this.panned;
    this.setImage(width, height);
    if (zoom !== 1 || moved) {
      this.panned = moved;
      this.scale = Math.max(Math.min(1, this.baseScale), this.baseScale * zoom);
      this.move(beforeX * this.scale / oldScale, beforeY * this.scale / oldScale);
    }
  }

  private fit(): void {
    // Scale the entire contained image for fill mode. ImageFit.Cover would
    // permanently crop its outer edges before the reader could pan to them.
    const ratio = this.width > 0 && this.height > 0 && this.aspect > 0 ?
      this.aspect * this.height / this.width : 1;
    if (this.scaling === '0' || (this.scaling === '' && !this.fitContain)) {
      // Mode 0 also covers existing saved layouts. Fill just the page's slot,
      // independent of source resolution, screen density or the other page.
      this.baseScale = Math.max(ratio, 1 / ratio);
    } else if (this.scaling === '1') {
      this.baseScale = Math.max(1, 1 / ratio);
    } else if (this.scaling === '2') {
      this.baseScale = Math.max(1, ratio);
    } else if (this.scaling === '4') {
      this.baseScale = this.fixed;
    } else {
      this.baseScale = 1;
    }
    this.reset();
  }

  private move(x: number, y: number): void {
    const imageWidth = this.aspect > 0 ? Math.min(this.width, this.height * this.aspect) : this.width;
    const imageHeight = this.aspect > 0 ? Math.min(this.height, this.width / this.aspect) : this.height;
    const maxX = Math.max(0, (imageWidth * this.scale - this.width) / 2);
    const maxY = Math.max(0, (imageHeight * this.scale - this.height) / 2);
    this.x = maxX > 0 ? Math.max(-maxX, Math.min(maxX, x)) : 0;
    this.y = maxY > 0 ? Math.max(-maxY, Math.min(maxY, y)) : 0;
  }

  beginPinch(x: number, y: number): void {
    this.startScale = this.scale;
    // Remember the image point under the pinch center before the gesture.
    this.startX = (x - this.width / 2 - this.x) / this.scale;
    this.startY = (y - this.height / 2 - this.y) / this.scale;
  }

  pinch(factor: number, x: number, y: number): void {
    if (!Number.isFinite(factor) || factor <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) return;
    this.scale = Math.min(Math.max(1, this.baseScale) * MAX_ZOOM, Math.max(Math.min(1, this.baseScale), this.startScale * factor));
    if (this.scale === this.baseScale) {
      this.reset();
      return;
    }
    this.move(x - this.width / 2 - this.startX * this.scale, y - this.height / 2 - this.startY * this.scale);
  }

  doubleTap(x: number, y: number): void {
    if (this.scale !== this.baseScale) {
      this.reset();
    } else {
      this.beginPinch(x, y);
      this.pinch(DOUBLE_TAP_ZOOM, x, y);
    }
  }

  beginPan(): void {
    this.startX = this.x;
    this.startY = this.y;
  }

  pan(dx: number, dy: number): void {
    if (this.canPan()) {
      this.panned = true;
      this.move(this.startX + dx, this.startY + dy);
    }
  }
}

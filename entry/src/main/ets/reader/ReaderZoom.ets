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
  private fitContain: boolean = true;
  private baseScale: number = 1;
  private startScale: number = 1;
  private startX: number = 0;
  private startY: number = 0;

  isZoomed(): boolean {
    return this.scale > this.baseScale;
  }

  reset(): void {
    this.scale = this.baseScale;
    this.x = 0;
    this.y = 0;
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
    if (width > 0 && height > 0 && this.aspect !== width / height) {
      this.aspect = width / height;
      this.fit();
    }
  }

  private fit(): void {
    // Scale the entire contained image for fill mode. ImageFit.Cover would
    // permanently crop its outer edges before the reader could pan to them.
    const ratio = this.width > 0 && this.height > 0 && this.aspect > 0 ?
      this.aspect * this.height / this.width : 1;
    this.baseScale = this.fitContain ? 1 : Math.max(ratio, 1 / ratio);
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
    this.scale = Math.min(this.baseScale * MAX_ZOOM, Math.max(this.baseScale, this.startScale * factor));
    if (!this.isZoomed()) {
      this.reset();
      return;
    }
    this.move(x - this.width / 2 - this.startX * this.scale, y - this.height / 2 - this.startY * this.scale);
  }

  doubleTap(x: number, y: number): void {
    if (this.isZoomed()) {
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
    if (this.isZoomed()) {
      this.move(this.startX + dx, this.startY + dy);
    }
  }
}

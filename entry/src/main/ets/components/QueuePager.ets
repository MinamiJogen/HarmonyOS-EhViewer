@Component
export struct QueuePager {
  @Prop @Watch('syncPage') active: boolean = false;
  @BuilderParam shelf: () => void;
  @BuilderParam tasks: () => void;
  onSwitch: (active: boolean) => void = (): void => {};
  private readonly controller: SwiperController = new SwiperController();
  private pageIndex: number = 0;

  aboutToAppear(): void {
    this.pageIndex = this.active ? 1 : 0;
  }

  // Animate title and empty-state actions. A swipe already moved the native
  // pager, so its update to the segment must not start a second animation.
  private syncPage(): void {
    const index = this.active ? 1 : 0;
    if (index === this.pageIndex) return;
    this.pageIndex = index;
    this.controller.changeIndex(index, true);
  }

  private pageChanged(index: number): void {
    if (index !== 0 && index !== 1) return;
    this.pageIndex = index;
    if (this.active !== (index === 1)) this.onSwitch(index === 1);
  }

  build() {
    // Keep the entire viewport swipeable, even in the margins of a narrow shelf.
    Swiper(this.controller) {
      Column() {
        this.shelf();
      }.width('100%').height('100%').alignItems(HorizontalAlign.Center);
      Column() {
        this.tasks();
      }.width('100%').height('100%').alignItems(HorizontalAlign.Center);
    }
    .width('100%').height('100%')
    .index(this.pageIndex)
    .vertical(false).loop(false).indicator(false)
    .duration(240).curve(Curve.EaseOut)
    .effectMode(EdgeEffect.Spring)
    .onGestureJudgeBegin((info: GestureInfo, event: BaseGestureEvent) => {
      return info.type === GestureControl.GestureType.PAN_GESTURE &&
        (event.fingerInfos ?? event.fingerList).length > 1 ?
        GestureJudgeResult.REJECT : GestureJudgeResult.CONTINUE;
    })
    .onChange((index: number): void => this.pageChanged(index));
  }
}

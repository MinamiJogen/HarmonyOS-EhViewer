import wifiManager from '@ohos.wifiManager';
import { normalizedCode } from './NearbyProtocol';
import { NearbySession } from './NearbySession';
import { contentAppearTransition, feedbackTransition } from '../styles/Transitions';

@Component
export struct NearbyTransfer {
  @Prop data: string = '';
  onReceive: (json: string) => void = (_json: string): void => {};
  @StorageLink('ehInBackground') @Watch('backgroundChanged') private backgrounded: boolean = false;
  @State private mode: string = 'idle';
  @State private message: string = '';
  @State private code: string = '';
  @State private devices: wifiManager.WifiP2pDevice[] = [];
  private session?: NearbySession;

  aboutToDisappear(): void {
    this.session?.close();
    this.session = undefined;
  }

  private backgroundChanged(): void {
    if (this.backgrounded && this.session) {
      this.reset('已因切至后台而结束直连');
    }
  }

  private reset(message: string): void {
    this.session?.close();
    this.session = undefined;
    this.mode = 'idle';
    this.code = '';
    this.devices = [];
    this.message = message;
  }

  private start(receive: boolean): void {
    if (this.session) {
      return;
    }
    this.mode = receive ? 'waiting' : 'search';
    this.message = receive ? '正在准备接收' : '正在搜索附近设备';
    this.session = new NearbySession({
      status: (hint: string): void => { this.message = hint; },
      ready: (name: string, code: string): void => {
        this.mode = 'show';
        this.message = name ? '本机名称 · ' + name : '请在发送端选择本机';
        this.code = code.slice(0, 4) + ' ' + code.slice(4, 8) + ' ' + code.slice(8, 12) + ' ' + code.slice(12);
      },
      devices: (peers: wifiManager.WifiP2pDevice[]): void => { this.devices = peers; },
      complete: (message: string, json: string): void => {
        this.reset(message);
        if (json) {
          this.onReceive(json);
        }
      }
    });
    void this.session.start(receive);
  }

  private send(device: wifiManager.WifiP2pDevice): void {
    if (this.session && this.mode === 'search' && normalizedCode(this.code)) {
      this.mode = 'waiting';
      void this.session.sendTo(device, this.code, this.data);
      this.code = '';
      this.devices = [];
    }
  }

  build() {
    Column({ space: 14 }) {
      if (this.mode === 'idle') {
        Column({ space: 12 }) {
          Text('请打开两台设备的 Wi‑Fi，先在新设备上选择接收。')
            .width('100%').lineHeight(24).fontSize(16).fontColor($r('sys.color.font_primary'));
          Text('通过 Wi‑Fi 直连加密传输书库记录，最多 8 MB。账号和图片不会发送，收到后可预览并确认合并。')
            .width('100%').lineHeight(21).fontSize(14).fontColor($r('sys.color.font_secondary'));
          Row({ space: 12 }) {
            Button('发送备份')
              .layoutWeight(1).height(46).fontSize(16).fontColor($r('sys.color.font_primary'))
              .backgroundColor($r('sys.color.comp_background_tertiary'))
              .onClick((): void => this.start(false));
            Button('接收备份')
              .layoutWeight(1).height(46).fontSize(16).fontColor(Color.White)
              .backgroundColor('#BD587E')
              .onClick((): void => this.start(true));
          }.width('100%').margin({ top: 6 });
        }.width('100%').transition(contentAppearTransition());
      }
      if (this.message) {
        Row({ space: 10 }) {
          if (this.mode !== 'idle') {
            LoadingProgress().width(22).height(22).color('#C86B8C');
          }
          Text(this.message).layoutWeight(1).fontSize(15).lineHeight(22)
            .fontColor($r('sys.color.font_primary'));
        }.width('100%').padding(14).borderRadius(18)
        .transition(feedbackTransition());
      }
      if (this.mode === 'show') {
        Column({ space: 10 }) {
          Text('一次性配对码').fontSize(14).fontColor($r('sys.color.font_secondary'));
          Text(this.code).width('100%').textAlign(TextAlign.Center).fontFamily('monospace')
            .minFontSize(15).maxFontSize(24).maxLines(1).fontWeight(FontWeight.Bold)
            .fontColor($r('sys.color.font_primary')).privacySensitive(true);
        }.width('100%').borderRadius(22).padding(18).backgroundColor('rgba(200,107,140,0.12)')
        .transition(contentAppearTransition());
      }
      if (this.mode === 'search') {
        TextInput({ text: this.code, placeholder: '输入接收端的 16 位配对码' })
          .height(48).maxLength(20).type(InputType.Password).enableAutoFill(false)
          .backgroundColor($r('sys.color.comp_background_tertiary'))
          .onChange((input: string): void => { this.code = input; })
          .transition(feedbackTransition());
        if (this.devices.length === 0) {
          Text('正在寻找附近的接收设备…').width('100%').fontSize(14).fontColor($r('sys.color.font_secondary'));
        }
        ForEach(this.devices, (device: wifiManager.WifiP2pDevice): void => {
          Button() {
            Row({ space: 10 }) {
              Text(device.deviceName || '附近设备').layoutWeight(1).maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis }).fontColor($r('sys.color.font_primary'));
              Text('配对并发送').fontSize(14).fontColor('#C86B8C').fontWeight(FontWeight.Bold);
            }.width('100%');
          }
          .height(50).width('100%').padding({ left: 16, right: 16 }).borderRadius(17)
          .backgroundColor($r('sys.color.comp_background_tertiary'))
          .enabled(!!normalizedCode(this.code)).transition(feedbackTransition())
          .onClick((): void => this.send(device));
        }, (device: wifiManager.WifiP2pDevice): string => device.deviceAddress);
      }
      if (this.mode !== 'idle') {
        Text('请在两分钟内完成配对和传输，只接受自己设备的邀请。离开本页或切至后台会结束直连。')
          .width('100%').lineHeight(20).fontSize(13).fontColor($r('sys.color.font_secondary'));
        Button('取消直连').height(42).width('100%').fontColor($r('sys.color.font_primary'))
          .backgroundColor($r('sys.color.comp_background_tertiary'))
          .onClick((): void => this.reset(''));
      }
    }.width('100%').animation({ duration: 220, curve: Curve.EaseOut }).transition(contentAppearTransition());
  }
}

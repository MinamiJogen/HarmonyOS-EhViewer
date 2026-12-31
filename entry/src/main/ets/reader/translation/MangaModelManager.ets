import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import {
  IMMERSIVE_INLINE_MATERIAL, IMMERSIVE_DIALOG_MATERIAL, IMMERSIVE_MENU_MATERIAL, IMMERSIVE_SHEET_MATERIAL
} from '../../styles/ImmersiveMaterials';
import { fineModelLabel, readFineService, removeFineKey, saveFineKey, saveFineModel } from './FineKey';
import { FineModel, fineModels } from './FineBatchApi';
import { FINE_SERVICE_NAME } from './FineNotice';
import { FineIntro } from './FineIntro';
import { MANGA_DOWNLOAD_KEY, MangaDownloadState, mangaDownload } from './MangaDownload';
import {
  MANGA_MODELS, MangaModelInfo, hasMangaModel, importMangaModel, removeMangaModel,
  selectedMangaModel, selectMangaModel
} from './MangaModel';

enum ModelAction {
  View,
  Download,
  Import,
  Select,
  Remove
}

function modelTitle(id: string): string {
  if (id === 'plamo') return 'PLaMo 3 Translate 0.8B';
  return '混元 HY-MT1.5-1.8B';
}

function modelDescription(id: string): string {
  if (id === 'plamo') return '适合日语对白翻译，翻译质量普通';
  return '支持多语种，翻译质量更高，速度较慢';
}

@Component
export struct MangaModelManager {
  @Prop sheetWidth: Dimension = '100%';
  @Prop translating: boolean = false;
  onChanged: () => void = () => {};
  @StorageLink(MANGA_DOWNLOAD_KEY) @Watch('downloadChanged')
  private download: MangaDownloadState = new MangaDownloadState();
  @State private selected: string = '';
  @State private installed: string[] = [];
  @State private busy: boolean = false;
  @State private license: string = '';
  @State private licenseTitle: string = '';
  @State private nextAction: ModelAction = ModelAction.View;
  private pendingModel?: MangaModelInfo;
  private context?: common.UIAbilityContext;
  // Match EhViewerThemeColors even in sheets that inherit the system accent.
  private readonly accentColor: string = '#A85474';

  aboutToAppear(): void {
    this.context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    this.refresh();
    if (this.context) void mangaDownload.restore(this.context);
  }

  aboutToDisappear(): void {
    this.context = undefined;
  }

  private refresh(): void {
    if (!this.context) return;
    const dir = this.context.filesDir;
    this.installed = MANGA_MODELS.filter((model: MangaModelInfo) => hasMangaModel(dir, model.id))
      .map((model: MangaModelInfo) => model.id);
    this.selected = selectedMangaModel(dir);
  }

  private downloadChanged(): void {
    if (!this.download.active) this.refresh();
  }

  private toast(message: string): void {
    if (!this.context) return;
    try {
      this.getUIContext().getPromptAction().showToast({ message, duration: 2200 });
    } catch (_) {}
  }

  private async showLicense(model: MangaModelInfo, action: ModelAction = ModelAction.View): Promise<void> {
    if (!this.context || this.busy) return;
    const resources = this.context.resourceManager;
    this.busy = true;
    try {
      const name = model.id === 'plamo' ? 'PLaMo-LICENSE.txt' : 'Tencent-HY-LICENSE.txt';
      const decoder = util.TextDecoder.create('utf-8');
      const notice = model.id === 'hunyuan' ?
        decoder.decodeToString(await resources.getRawFileContent('Tencent-HY-Notice.txt')) + '\n' : '';
      const agreement = decoder.decodeToString(await resources.getRawFileContent(name));
      if (!this.context || !agreement.trim()) throw new Error('许可文件为空');
      this.pendingModel = model;
      this.nextAction = action;
      this.licenseTitle = model.title + ' · 许可';
      const introduction = model.id === 'plamo' ?
        'Built with PLaMo\n\n使用 PLaMo 需同意以下社区许可。请确认符合第 2 条的年龄或监护人同意要求。商业用途须事先注册并满足第 3 条的条件。\n\n' :
        '许可不适用于欧盟、英国和韩国。\n\n';
      this.license = introduction + notice + agreement;
    } catch (_) {
      this.toast('无法读取模型许可，请重试');
    } finally {
      if (this.context) this.busy = false;
    }
  }

  private closeLicense(accept: boolean): void {
    const model = this.pendingModel;
    const action = this.nextAction;
    this.pendingModel = undefined;
    this.license = '';
    this.nextAction = ModelAction.View;
    if (accept && model && action !== ModelAction.View) this.proceed(model, action);
  }

  private requestModel(model: MangaModelInfo, action: ModelAction): void {
    if (model.id === 'plamo') {
      void this.showLicense(model, action);
    } else {
      this.proceed(model, action);
    }
  }

  private proceed(model: MangaModelInfo, action: ModelAction): void {
    if (action !== ModelAction.Download) {
      void this.apply(model.id, action);
      return;
    }
    if (!this.context || this.busy || this.translating || this.download.active) return;
    this.getUIContext().showAlertDialog({
      title: '下载' + model.title + '模型',
      systemMaterial: IMMERSIVE_DIALOG_MATERIAL,
      message: '文件约 ' + model.size + '。使用移动数据可能产生流量费用，仅对本次下载生效。',
      buttonDirection: DialogButtonDirection.VERTICAL,
      buttons: [
        { value: '仅 Wi-Fi', fontColor: this.accentColor, action: (): void => { void this.apply(model.id, action, true); } },
        { value: '允许本次使用流量', fontColor: this.accentColor, action: (): void => { void this.apply(model.id, action, false); } },
        { value: '取消', fontColor: this.accentColor, action: (): void => {} }
      ]
    });
  }

  private confirmMobileData(model: MangaModelInfo): void {
    const context = this.context;
    const tid = this.download.waitingWifiTaskId;
    if (!context || !tid || this.download.modelId !== model.id) return;
    this.getUIContext().showAlertDialog({
      title: '允许本次使用流量？',
      systemMaterial: IMMERSIVE_DIALOG_MATERIAL,
      message: model.title + '模型约 ' + model.size + '。切换后会从头下载，已有进度将丢失，可能产生流量费用。',
      buttons: [
        { value: '继续等 Wi-Fi', fontColor: this.accentColor, action: (): void => {} },
        { value: '允许本次使用流量', fontColor: this.accentColor, action: (): void => {
          if (this.context === context && this.download.waitingWifiTaskId === tid && this.download.modelId === model.id) {
            void mangaDownload.allowMobileData(context, model.id, tid);
          }
        } }
      ]
    });
  }

  private confirmRemoval(model: MangaModelInfo): void {
    const next = MANGA_MODELS.find((item: MangaModelInfo) => item.id !== model.id && this.installed.includes(item.id));
    const effect = next ? '移除后将切换到' + next.title + '。' : '再次翻译时需先安装模型。';
    this.getUIContext().showAlertDialog({
      title: '移除' + model.title + '？',
      systemMaterial: IMMERSIVE_DIALOG_MATERIAL,
      message: '将释放约 ' + model.size + '，保留漫画和原始文件。' +
        (this.selected === model.id ? effect : ''),
      buttons: [
        { value: '取消', fontColor: this.accentColor, action: (): void => {} },
        { value: '移除', fontColor: this.accentColor, action: (): void => { void this.apply(model.id, ModelAction.Remove); } }
      ]
    });
  }

  private async apply(id: string, action: ModelAction, wifiOnly: boolean = true): Promise<void> {
    const context = this.context;
    if (!context || this.busy || this.translating || (this.download.active && action !== ModelAction.Select)) return;
    this.busy = true;
    try {
      if (action === ModelAction.Download) {
        await mangaDownload.start(context, id, wifiOnly);
        return;
      }
      if (action === ModelAction.Import) {
        if (!await importMangaModel(context, id)) return;
        this.toast('已导入模型');
      } else if (action === ModelAction.Remove) {
        await removeMangaModel(context.filesDir, id);
        this.toast('已移除模型');
      } else {
        await selectMangaModel(context.filesDir, id);
      }
      this.onChanged();
    } catch (error) {
      this.toast((error as Error).message || '操作失败，请重试');
    } finally {
      if (this.context) {
        this.busy = false;
        this.refresh();
      }
    }
  }

  @Builder
  private Action(label: () => string, primary: boolean, enabled: () => boolean, action: () => void) {
    // Read state in the button's observer. The other cards stay mounted
    // when a download starts, pauses or finishes.
    Button(label())
      .layoutWeight(1)
      .height(38)
      .padding({ left: 8, right: 8 })
      .fontSize(14)
      .fontColor(primary ? Color.White : $r('sys.color.font_primary'))
      .backgroundColor(primary ? '#B64970' : $r('sys.color.comp_background_tertiary'))
      .enabled(enabled())
      .onClick(action);
  }

  @Builder
  private DownloadProgress(model: MangaModelInfo) {
    Text(this.download.message)
      .fontSize(13)
      .fontColor($r('sys.color.font_primary'));
    Progress({ value: this.download.percent, total: 100, type: ProgressType.Linear })
      .color('#C86B8C')
      .width('100%');
    if (this.download.cancellable) {
      Row({ space: 10 }) {
        if (this.download.waitingWifiTaskId) {
          this.Action(() => '改用流量', true, () => true, () => this.confirmMobileData(model));
        } else {
          this.Action(() => this.download.paused ? '继续下载' : '暂停下载', true, () => true, () => {
            if (this.download.paused) void mangaDownload.resume();
            else void mangaDownload.pause();
          });
        }
        this.Action(() => '取消下载', false, () => true, () => { void mangaDownload.cancel(); });
      }
      .width('100%');
    }
  }

  @Builder
  private ModelCard(model: MangaModelInfo) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(modelTitle(model.id))
          .layoutWeight(1)
          .fontSize(16)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('sys.color.font_primary'));
        Text(this.selected === model.id ? '使用中' : model.size)
          .fontSize(13)
          .fontColor(this.selected === model.id ? this.accentColor : $r('sys.color.font_secondary'));
      }
      .width('100%');
      Text(modelDescription(model.id))
        .fontSize(13)
        .lineHeight('19fp')
        .fontColor($r('sys.color.font_secondary'));
      if (this.download.modelId === model.id && this.download.active) {
        this.DownloadProgress(model);
      } else {
        if (this.download.modelId === model.id && this.download.message && !this.installed.includes(model.id)) {
          Text(this.download.message)
            .fontSize(13)
            .fontColor(this.accentColor);
        }
        Row({ space: 10 }) {
          if (this.installed.includes(model.id)) {
            if (this.selected !== model.id) {
              this.Action(() => '使用此模型', true, () => !this.busy && !this.translating,
                () => this.requestModel(model, ModelAction.Select));
            }
            this.Action(() => '移除 · ' + model.size, false, () => !this.busy && !this.translating && !this.download.active,
              () => this.confirmRemoval(model));
          } else {
            this.Action(() => '下载模型', true,
              () => !this.busy && !this.translating && !this.download.active,
              () => this.requestModel(model, ModelAction.Download));
            this.Action(() => '本地导入', false, () => !this.busy && !this.translating && !this.download.active,
              () => this.requestModel(model, ModelAction.Import));
          }
        }
        .width('100%');
      }
      if (model.id === 'hunyuan') {
        Text('本功能由应用独立提供，与腾讯无关联，未获其赞助或背书。')
          .fontSize(13).lineHeight('19fp').fontColor($r('sys.color.font_secondary'));
      }
      Text('查看许可与使用限制')
        .fontSize(13)
        .fontColor(this.accentColor)
        .padding({ top: 4, bottom: 4 })
        .accessibilityText('查看' + model.title + '许可与使用限制')
        .onClick(() => { void this.showLicense(model); });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(16);
  }

  @Builder
  private ModelHeader(): void {
    Column({ space: 6 }) {
      Text('整页离线翻译')
        .fontSize(18)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('sys.color.font_primary'));
      Text('任选一个模型即可在本机翻译并嵌字。模型从魔搭下载，也可导入对应的 GGUF 文件。')
        .fontSize(13)
        .lineHeight('19fp')
        .fontColor($r('sys.color.font_secondary'));
      if (this.translating || this.busy) {
        Text(this.translating ? '正在翻译，完成后可切换模型。' : '正在处理，请稍候…')
          .fontSize(13)
          .fontColor($r('sys.color.font_secondary'));
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 16, bottom: 12 })
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private LicensePage() {
    Scroll() {
      Text(this.license)
        .width('100%')
        .fontSize(14)
        .lineHeight(21)
        .copyOption(CopyOptions.LocalDevice)
        .fontColor($r('sys.color.font_primary'))
        .padding({ left: 20, right: 20, bottom: 12 });
    }
    .scrollBar(BarState.Off)
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.Top);
    Row({ space: 10 }) {
      this.Action(() => this.nextAction === ModelAction.View ? '返回' : '取消', false, () => true, () => this.closeLicense(false));
      if (this.nextAction !== ModelAction.View) {
        this.Action(() => this.nextAction === ModelAction.Download ? '同意并选择网络' :
          (this.nextAction === ModelAction.Import ? '同意并导入' : '同意并使用'), true,
          () => !this.translating && (!this.download.active || this.nextAction === ModelAction.Select),
          () => this.closeLicense(true));
      }
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 12, bottom: 24 });
  }

  @Builder
  private LicenseSheet(): void {
    Column() {
      Text(this.licenseTitle)
        .width('100%')
        .fontSize(20)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('sys.color.font_primary'))
        .padding({ left: 20, right: 56, top: 18, bottom: 16 });
      this.LicensePage();
    }
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Start);
  }

  build() {
    ListItemGroup({ style: ListItemGroupStyle.CARD }) {
      // Native group headers and card rows have different horizontal insets.
      ListItem({ style: ListItemStyle.CARD }) {
        this.ModelHeader();
      }
      .height(undefined);
      ForEach(MANGA_MODELS, (model: MangaModelInfo) => {
        ListItem({ style: ListItemStyle.CARD }) {
          this.ModelCard(model);
        }
        .height(undefined);
      }, (model: MangaModelInfo) => model.id);
    }
    .width('100%')
    .divider({ strokeWidth: 0.5, color: $r('sys.color.comp_divider'), startMargin: 20, endMargin: 20 })
    .bindSheet(this.license.length > 0, this.LicenseSheet(), {
      mode: SheetMode.OVERLAY,
      width: this.sheetWidth,
      height: SheetSize.LARGE,
      systemMaterial: IMMERSIVE_SHEET_MATERIAL,
      dragBar: true,
      enableFloatingDragBar: true,
      showClose: true,
      preferType: SheetType.BOTTOM,
      onDisappear: (): void => { if (this.license) this.closeLicense(false); }
    });
  }
}

@Component
export struct FineServiceCard {
  @StorageLink('ehInBackground') @Watch('backgroundChanged') private backgrounded: boolean = false;
  @StorageLink('ehGrokBatchKeyConfigured') private configured: boolean = false;
  @State private pending: boolean = false;
  @State private editing: boolean = false;
  @State private unavailable: boolean = false;
  @State private message: string = '';
  @State private checking: boolean = false;
  @State private choices: FineModel[] = [];
  @State private choice: number = -1;
  // Never bind the credential to AppStorage or populate this field from the saved key.
  private draft: string = '';
  private visible: boolean = false;
  private ticket: number = 0;
  private lookupTimer: number = -1;

  aboutToAppear(): void {
    this.visible = true;
    void this.refreshKey();
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.resetLookup();
    this.draft = '';
    this.editing = false;
  }

  private backgroundChanged(): void {
    if (this.backgrounded) this.closeEditor();
    else if (this.visible) void this.refreshKey();
  }

  private resetLookup(): void {
    this.ticket++;
    clearTimeout(this.lookupTimer);
    this.lookupTimer = -1;
    this.checking = false;
    this.choice = -1;
    this.choices = [];
  }

  private beginEditor(): void {
    this.resetLookup();
    this.message = '';
    this.draft = '';
    this.editing = true;
  }

  private closeEditor(): void {
    this.resetLookup();
    this.draft = '';
    this.editing = false;
    this.message = '';
    if (this.visible && this.configured && !this.backgrounded && !this.pending) void this.refreshKey();
  }

  private async lookup(key: string, preferred: string, ticket: number): Promise<void> {
    const active = (): boolean => this.visible && !this.backgrounded && this.ticket === ticket;
    if (!active()) return;
    this.checking = true;
    try {
      const rows = await fineModels(key);
      if (!active()) return;
      this.choices = rows;
      if (!rows.length) {
        this.message = '这个 API Key 暂无可用于图片精翻的 Batch 模型。';
        return;
      }
      this.choice = rows.findIndex((row: FineModel) => row.id === (preferred || 'grok-4.7'));
      if (this.choice < 0 && !preferred) this.choice = 0;
      if (this.choice < 0) this.message = '原模型已不可用，请重新选择。';
    } catch (error) {
      if (active()) this.message = (error as Error).message.split(key).join('【已脱敏】');
    } finally {
      if (active()) this.checking = false;
    }
  }

  private changeDraft(value: string, immediate: boolean = false): void {
    if (!this.visible || !this.editing || this.backgrounded || this.pending) return;
    this.resetLookup();
    this.message = '';
    this.draft = value.trim();
    if (!this.draft) return;
    this.checking = true;
    const current = this.ticket;
    // Read the field only when the debounce fires. Superseded callbacks
    // must neither keep credentials alive nor repopulate another key's menu.
    this.lookupTimer = setTimeout(() => {
      if (this.ticket !== current) return;
      this.lookupTimer = -1;
      void this.lookup(this.draft, '', current);
    }, immediate ? 0 : 320);
  }

  // Returning to the foreground can race an asset query, update or add.
  // The foreground callback could not refresh while pending was true.
  private finishCredentialOperation(ticket: number): void {
    this.pending = false;
    if (this.visible && !this.backgrounded && !this.editing && ticket !== this.ticket) void this.refreshKey();
  }

  private async refreshKey(): Promise<void> {
    if (this.pending || this.backgrounded || !this.visible) return;
    this.resetLookup();
    const current = this.ticket;
    let request: Promise<void> | undefined;
    this.pending = true;
    try {
      const saved = await readFineService();
      if (!this.visible || this.backgrounded || current !== this.ticket) return;
      this.configured = !!saved.key;
      this.unavailable = false;
      this.message = '';
      if (saved.key) request = this.lookup(saved.key, saved.model, current);
    } catch (error) {
      if (!this.visible || this.backgrounded || current !== this.ticket) return;
      this.unavailable = true;
      this.message = (error as Error).message;
    } finally {
      this.finishCredentialOperation(current);
    }
    if (request) await request;
  }

  private async selectModel(index: number): Promise<void> {
    if (!this.visible || this.backgrounded || this.pending || this.checking ||
      !Number.isInteger(index) || index < 0 || index >= this.choices.length || index === this.choice) return;
    this.message = '';
    if (this.editing) {
      this.choice = index;
      return;
    }
    const current = this.ticket;
    const previous = this.choice;
    this.choice = index;
    this.pending = true;
    try {
      await saveFineModel(this.choices[index].id);
      if (!this.visible || this.ticket !== current) return;
      this.message = '已保存模型，仅对新任务生效。';
    } catch (error) {
      if (this.visible && this.ticket === current) {
        this.choice = previous;
        this.message = (error as Error).message;
      }
    } finally {
      this.finishCredentialOperation(current);
    }
  }

  private async changeKey(remove: boolean): Promise<void> {
    if (!this.visible || this.backgrounded || this.pending || (!remove && !this.editing)) return;
    if (!remove && (this.checking || !this.draft || !this.choices[this.choice])) return;
    let current = this.ticket;
    this.pending = true;
    try {
      if (remove) await removeFineKey();
      else await saveFineKey(this.draft, this.choices[this.choice].id);
      AppStorage.setOrCreate<boolean>('ehGrokBatchKeyConfigured', !remove);
      if (!this.visible) return;
      this.configured = !remove;
      this.draft = '';
      this.editing = false;
      if (remove) {
        this.resetLookup();
        current = this.ticket;
      }
      this.message = remove ? '已从本机移除 API Key。' : '已验证并保存 API Key 和精翻模型。';
    } catch (error) {
      if (this.visible) this.message = (error as Error).message;
    } finally {
      this.finishCredentialOperation(current);
    }
  }

  private async openGrokKeys(): Promise<void> {
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await context.startAbility({ action: 'ohos.want.action.viewData', entities: ['entity.system.browsable'],
        uri: 'https://console.x.ai/team/default/api-keys' });
    } catch (_) {
      if (this.visible) this.message = '无法打开浏览器，请在 Grok 控制台的 API Keys 中创建密钥。';
    }
  }

  private confirmKeyRemoval(): void {
    this.getUIContext().showAlertDialog({
      title: '移除 API Key？', subtitle: FINE_SERVICE_NAME,
      systemMaterial: IMMERSIVE_DIALOG_MATERIAL,
      message: '仅从本机移除，已保存的译文会保留。已提交的任务可能继续计费，终止任务、继续上传或清理云端图片需要恢复原密钥。',
      buttons: [
        { value: '取消', fontColor: '#A85474', action: (): void => {} },
        { value: '移除', fontColor: '#A85474', action: (): void => { void this.changeKey(true); } }
      ]
    });
  }

  @Builder
  private KeyButton(label: () => string, primary: boolean, action: () => void, ready: () => boolean = () => true) {
    Button(label())
      .layoutWeight(1)
      .height(38)
      .padding({ left: 8, right: 8 })
      .fontSize(14)
      .fontColor(primary ? Color.White : $r('sys.color.font_primary'))
      .backgroundColor(primary ? '#B64970' : $r('sys.color.comp_background_tertiary'))
      .enabled(!this.pending && ready())
      .onClick(action);
  }

  @Builder
  private ServiceControls(): void {
    Column({ space: 8 }) {
      FineIntro({
        status: this.pending ? '处理中…' : this.unavailable ? '无法读取' : this.configured ? '已配置' : '未配置'
      });
      Divider().strokeWidth(0.5).color($r('sys.color.comp_divider')).margin({ top: 6, bottom: 4 });
      if (this.editing) {
        if (this.configured) {
          Text('继续上传、终止任务或清理云端图片需要原密钥，建议先处理完这些任务再更换。')
            .fontSize(13).lineHeight('19fp').fontColor($r('sys.color.font_secondary'));
        }
        TextInput({ placeholder: this.configured ? '输入新的 Grok API Key' : '输入 Grok API Key' })
          .type(InputType.Password).showPasswordIcon(false)
          .enableAutoFill(false).enablePreviewText(false).copyOption(CopyOptions.None)
          .enabled(!this.pending).width('100%').height(46).fontSize(15)
          .fontColor($r('sys.color.font_primary')).backgroundColor($r('sys.color.comp_background_tertiary'))
          .onChange((value: string): void => this.changeDraft(value))
          .onSubmit((): void => {
            if (this.choices[this.choice]) void this.changeKey(false);
            else if (this.lookupTimer >= 0) this.changeDraft(this.draft, true);
          });
      }
      if ((this.editing || this.configured) && !this.unavailable) {
        Row({ space: 10 }) {
          Text('精翻模型').layoutWeight(1).fontSize(16).fontWeight(FontWeight.Medium)
            .fontColor($r('sys.color.font_primary'));
          if (!this.checking && !this.pending) {
            Text('重新检查').fontSize(14).fontColor('#A85474').padding({ top: 6, bottom: 6 })
              .onClick(() => {
                if (this.editing) this.changeDraft(this.draft, true);
                else void this.refreshKey();
              });
          }
        }.width('100%');
        if (this.choices.length > 0) {
          Select(this.choices.map((model: FineModel): SelectOption => { return { value: fineModelLabel(model) }; }))
            .systemMaterial(IMMERSIVE_INLINE_MATERIAL)
            .menuSystemMaterial(IMMERSIVE_MENU_MATERIAL)
            .selected(this.choice)
            .value(this.choice >= 0 ? fineModelLabel(this.choices[this.choice]) : '请选择模型')
            .enabled(!this.pending && !this.checking)
            .width('100%').height(44).font({ size: 13 }).optionFont({ size: 13 })
            .fontColor($r('sys.color.font_primary'))
            .optionFontColor($r('sys.color.font_primary'))
            .selectedOptionFont({ size: 13, weight: FontWeight.Medium })
            .selectedOptionFontColor($r('app.color.fine_model_selected'))
            .selectedOptionBgColor('rgba(200,107,140,0.18)')
            .backgroundColor($r('sys.color.comp_background_tertiary'))
            .shadow({ radius: 0 })
            .accessibilityText('精翻模型与短上下文输出价格')
            .onSelect((index: number) => { void this.selectModel(index); });
        } else if (this.checking || (this.editing && !this.message)) {
          Text(this.checking ? '正在检查可用模型…' : '输入 API Key 后自动检查可用模型。')
            .fontSize(13).fontColor($r('sys.color.font_secondary'));
        }
      }
      if (this.message) {
        Text(this.message).fontSize(13).lineHeight('19fp').fontColor($r('sys.color.font_primary'));
      }
      Row({ space: 10 }) {
        if (this.unavailable) {
          this.KeyButton(() => '重新读取', false, () => { void this.refreshKey(); });
        } else if (this.editing) {
          this.KeyButton(() => '取消', false, () => this.closeEditor());
          this.KeyButton(() => '保存', true, () => { void this.changeKey(false); },
            () => !this.checking && this.choice >= 0);
        } else {
          this.KeyButton(() => this.configured ? '更换密钥' : '添加 API Key', true, () => this.beginEditor());
          if (this.configured) {
            this.KeyButton(() => '移除密钥', false, () => this.confirmKeyRemoval());
          }
        }
      }.width('100%').margin({ top: 4 });
      if (!this.editing && !this.pending) {
        Text('在 Grok 创建密钥').fontSize(13).fontColor('#A85474').padding({ top: 4, bottom: 4 })
          .onClick(() => { void this.openGrokKeys(); });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(16);
  }

  build() {
    ListItemGroup({ style: ListItemGroupStyle.CARD }) {
      ListItem({ style: ListItemStyle.CARD }) {
        this.ServiceControls();
      }
      .height(undefined);
    }
    .width('100%');
  }
}

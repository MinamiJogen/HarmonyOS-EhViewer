import { AbilityConstant, common, Want } from '@kit.AbilityKit';
import { uniformDataStruct, unifiedDataChannel } from '@kit.ArkData';
import { systemShare } from '@kit.ShareKit';
import { window } from '@kit.ArkUI';
import { PageRouteParams } from './AppRoutes';
import { CONTINUATION_KEY, decodePosition, importKind, LAUNCH_EVENT_KEY, ReadingPosition, sharedGalleryUrl,
  validShortcut } from './WorkspacePolicy';

export interface WorkspaceAction {
  kind: string;
  value: string;
  page: number;
}

export function droppedFile(event: DragEvent): WorkspaceAction | undefined {
  try {
    const records = event.getData().getRecords();
    if (records.length !== 1) {
      return undefined;
    }
    const record = records[0];
    let type = record.getType();
    let uri = '';
    if (record.getTypes().includes('general.file-uri')) {
      const file = record.getEntry('general.file-uri') as uniformDataStruct.FileUri;
      type = file.fileType;
      uri = file.oriUri;
    } else if (record instanceof unifiedDataChannel.Image) {
      uri = record.imageUri;
    } else if (record instanceof unifiedDataChannel.File) {
      uri = record.uri;
    } else {
      const value = record.getValue();
      if (typeof value === 'string') {
        uri = value;
      }
    }
    const kind = importKind(uri, type);
    if (kind.length > 0) {
      return { kind, value: uri, page: 0 };
    }
  } catch (error) {
    // A revoked grant or incomplete drag is not an import.
  }
  return undefined;
}

const READER_WINDOW_NAME: string = 'EhGalleryReader';

// One foreground Index may consume a Want. Hidden router pages observe the
// event too, but must never replay a share or keep an old reading position.
class WorkspaceBridge {
  private event: number = 0;
  private pending?: WorkspaceAction;
  private owner?: Object;
  private position?: ReadingPosition;
  private stage?: window.WindowStage;
  private child?: window.Window;
  private childParams?: PageRouteParams;
  private creating: boolean = false;
  private closeCallback?: () => void;
  private missionEnabled: boolean = false;
  private missionQueue: Promise<void> = Promise.resolve();

  attach(stage: window.WindowStage): void {
    this.stage = stage;
  }

  detach(): void {
    this.stage = undefined;
    this.event++;
    this.pending = undefined;
    this.position = undefined;
    this.owner = undefined;
    this.closeCallback = undefined;
    void this.closeChild();
  }

  private publish(id: number, kind: string, value: string = '', page: number = 0): void {
    if (id !== this.event) {
      return;
    }
    this.pending = { kind, value, page };
    AppStorage.setOrCreate<number>(LAUNCH_EVENT_KEY, id);
  }

  takeAction(): WorkspaceAction | undefined {
    const action = this.pending;
    this.pending = undefined;
    return action;
  }

  async receive(want: Want, continuation: boolean): Promise<void> {
    const params = want.parameters;
    const shortcut = params?.['ehShortcut'];
    if (continuation) {
      const raw = params?.[CONTINUATION_KEY];
      const saved = typeof raw === 'string' ? decodePosition(raw) : undefined;
      if (saved) {
        this.publish(++this.event, 'resume', saved.url, saved.page);
      }
      return;
    }
    if (typeof shortcut === 'string' && validShortcut(shortcut)) {
      this.publish(++this.event, shortcut);
      return;
    }
    if (want.action !== 'ohos.want.action.sendData') {
      return;
    }
    const id = ++this.event;
    let target = sharedGalleryUrl(want.uri || '');
    try {
      const data = await systemShare.getSharedData(want);
      for (const record of data.getRecords()) {
        const url = sharedGalleryUrl(record.content || '') || sharedGalleryUrl(record.uri || '');
        if (url) {
          target = url;
          break;
        }
      }
    } catch (error) {
      // The link may be directly on the Want when Share Kit cannot parse it.
    }
    this.publish(id, target ? 'gallery' : 'invalid', target);
  }

  setPosition(context: common.UIAbilityContext, owner: Object, position?: ReadingPosition): void {
    if (!position && this.owner && this.owner !== owner) {
      return;
    }
    this.owner = position ? owner : undefined;
    this.position = position;
    this.setMission(context, !!position);
  }

  setMission(context: common.UIAbilityContext, active: boolean, force: boolean = false): void {
    if (!force && this.missionEnabled === active) {
      return;
    }
    this.missionEnabled = active;
    this.missionQueue = this.missionQueue.then(async (): Promise<void> => {
      try {
        await context.setMissionContinueState(active ? AbilityConstant.ContinueState.ACTIVE :
          AbilityConstant.ContinueState.INACTIVE);
      } catch (error) {
        // The OS may have disabled distributed scheduling for this device.
      }
    });
  }

  handoff(): string {
    if (!this.position || AppStorage.get<boolean>('app_lock_foreground_required') &&
      AppStorage.get<boolean>('app_lock_enabled')) {
      return '';
    }
    const raw = JSON.stringify(this.position);
    return decodePosition(raw) ? raw : '';
  }

  childRoute(name: string): PageRouteParams | undefined {
    return name === READER_WINDOW_NAME ? this.childParams : undefined;
  }

  getWindow(isChild: boolean): window.Window | undefined {
    return isChild ? this.child : this.stage?.getMainWindowSync();
  }

  private releaseChild(child: window.Window): void {
    if (this.child !== child) {
      return;
    }
    this.child = undefined;
    this.childParams = undefined;
    const callback = this.closeCallback;
    this.closeCallback = undefined;
    callback?.();
  }

  async closeChild(): Promise<void> {
    const child = this.child;
    if (child) {
      try {
        await child.destroyWindow();
      } catch (error) {
        // The OS may already have destroyed the subwindow.
      }
      this.releaseChild(child);
    }
  }

  async openChild(params: PageRouteParams, onClosed: () => void): Promise<boolean> {
    if (this.creating || this.child) {
      return true;
    }
    const stage = this.stage;
    if (!stage) {
      return false;
    }
    this.creating = true;
    try {
      const bounds = stage.getMainWindowSync().getWindowProperties().windowRect;
      const child = await stage.createSubWindowWithOptions(READER_WINDOW_NAME, {
        title: '阅读', decorEnabled: true, isModal: true, windowRect: bounds, maximizeSupported: true
      });
      this.child = child;
      this.childParams = params;
      if (this.stage !== stage) {
        await this.closeChild();
        return true;
      }
      child.on('windowEvent', (event: window.WindowEventType): void => {
        if (event === window.WindowEventType.WINDOW_DESTROYED) {
          this.releaseChild(child);
        }
      });
      if (AppStorage.get<boolean>('background_preview_protection_enabled') !== false) {
        await child.setWindowPrivacyMode(true);
      }
      await child.loadContent('pages/Index');
      await child.showWindow();
      this.closeCallback = onClosed;
      return true;
    } catch (error) {
      await this.closeChild();
      return false;
    } finally {
      this.creating = false;
    }
  }
}

export const workspaceBridge = new WorkspaceBridge();

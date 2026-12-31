import { socket } from '@kit.NetworkKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import wifiManager from '@ohos.wifiManager';
import {
  BACKUP_LIMIT, frameHeader, joinBytes, NearbyFrame, newPairingCode, normalizedCode, p2pAddress, p2pPeer,
  randomBytes, SALT_SIZE, seal, SEALED_LIMIT, sessionKey, unseal, utf8
} from './NearbyProtocol';

const PORT: number = 48673;
const LIFETIME_MS: number = 120000;
const CONNECTION_ERROR: string = '直连失败，请检查两端的 Wi‑Fi 并重试';
const AUTH_ERROR: string = '配对或校验失败，请重新生成配对码';

function groupConfig(peer?: wifiManager.WifiP2pDevice): wifiManager.WifiP2PConfig {
  return {
    deviceAddress: peer?.deviceAddress || '', deviceAddressType: peer?.deviceAddressType,
    netId: -1, groupName: '', passphrase: '', goBand: wifiManager.GroupOwnerBand.GO_BAND_AUTO
  };
}

export interface NearbyFeedback {
  status: (message: string) => void;
  ready: (name: string, code: string) => void;
  devices: (peers: wifiManager.WifiP2pDevice[]) => void;
  complete: (message: string, json: string) => void;
}

// The recipient creates a temporary Wi-Fi Direct group. The sender releases
// no backup bytes before authenticating that recipient with the one-use code.
export class NearbySession {
  private feedback: NearbyFeedback;
  private timer: number = -1;
  private closed: boolean = false;
  private discovering: boolean = false;
  private joining: boolean = false;
  private groupOwner: boolean = false;
  private connected: boolean = false;
  private server?: socket.TCPSocketServer;
  private receiver?: socket.TCPSocketConnection;
  private sender?: socket.TCPSocket;
  private code: string = '';
  private key?: cryptoFramework.SymKey;
  private payload?: Uint8Array;
  private incoming?: NearbyFrame;
  private receivingAck: boolean = false;
  private finishing: boolean = false;
  private host: string = '';

  constructor(feedback: NearbyFeedback) {
    this.feedback = feedback;
  }

  async start(receive: boolean): Promise<void> {
    this.timer = setTimeout((): void => this.finish('配对已超时，请重试'), LIFETIME_MS);
    try {
      if ((await wifiManager.getP2pLinkedInfo()).connectState === wifiManager.P2pConnectState.CONNECTED) {
        this.finish('Wi‑Fi 直连正在使用中，请先在系统中断开现有连接');
        return;
      }
      if (this.closed) {
        return;
      }
      if (receive) {
        wifiManager.createGroup(groupConfig());
        this.groupOwner = true;
        await this.waitForGroup(true);
      } else {
        wifiManager.startDiscoverDevices();
        this.discovering = true;
        this.feedback.status('输入接收端显示的配对码，再选择接收设备');
        while (!this.closed && this.discovering) {
          const peers = await wifiManager.getP2pPeerDevices();
          if (!this.closed && this.discovering) {
            this.feedback.devices(peers.filter((device: wifiManager.WifiP2pDevice): boolean =>
              !!device.deviceAddress && device.deviceStatus === wifiManager.P2pDeviceStatus.AVAILABLE));
          }
          await this.delay(1200);
        }
      }
    } catch (error) {
      this.finish(CONNECTION_ERROR);
    }
  }

  async sendTo(device: wifiManager.WifiP2pDevice, code: string, json: string): Promise<void> {
    if (this.closed || !this.discovering || !normalizedCode(code)) {
      return;
    }
    this.stopDiscovery();
    this.feedback.status('正在建立直连，请在接收端确认系统邀请');
    try {
      if ((await wifiManager.getP2pLinkedInfo()).connectState === wifiManager.P2pConnectState.CONNECTED) {
        this.finish('Wi‑Fi 直连已被占用');
        return;
      }
      if (this.closed) {
        return;
      }
      this.payload = utf8(json);
      if (!this.payload.length || this.payload.length > BACKUP_LIMIT) {
        this.finish('备份为空或超过 8 MB');
        return;
      }
      this.code = normalizedCode(code);
      wifiManager.p2pConnect(groupConfig(device));
      this.joining = true;
      await this.waitForGroup(false);
    } catch (error) {
      this.finish(CONNECTION_ERROR);
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, ms);
    });
  }

  private async waitForGroup(owner: boolean): Promise<void> {
    while (!this.closed) {
      await this.delay(450);
      if (this.closed) {
        return;
      }
      const link = await wifiManager.getP2pLinkedInfo();
      if (this.closed || link.connectState !== wifiManager.P2pConnectState.CONNECTED) {
        continue;
      }
      this.connected = true;
      const group = await wifiManager.getCurrentGroup();
      if (this.closed) {
        return;
      }
      if (owner !== group.isP2pGo || owner !== link.isGroupOwner) {
        this.finish('直连设备角色不匹配，请先在接收设备上开始接收');
        return;
      }
      this.host = p2pAddress(group.goIpAddress) ? group.goIpAddress : link.groupOwnerAddr;
      if (!p2pAddress(this.host)) {
        continue;
      }
      if (owner) {
        await this.listen();
      } else {
        await this.connect();
      }
      return;
    }
  }

  private async listen(): Promise<void> {
    const server = socket.constructTCPSocketServerInstance();
    this.server = server;
    await server.listen({ address: this.host, family: 1, port: PORT });
    if (this.closed) {
      void server.close().catch((): void => {});
      return;
    }
    this.code = newPairingCode();
    server.on('connect', (peer: socket.TCPSocketConnection): void => {
      void this.accept(peer).catch((): void => this.finish(CONNECTION_ERROR));
    });
    server.on('error', (): void => this.finish(CONNECTION_ERROR));
    const local = await wifiManager.getP2pLocalDevice();
    if (!this.closed && !this.receiver) {
      this.feedback.ready(local.deviceName, this.code);
    }
  }

  private async derive(salt: Uint8Array): Promise<void> {
    const key = await sessionKey(this.code, salt);
    this.code = '';
    if (this.closed) {
      key.clearMem();
      throw new Error('已结束');
    }
    this.key = key;
  }

  private async accept(peer: socket.TCPSocketConnection): Promise<void> {
    if (this.closed || this.receiver) {
      void peer.close().catch((): void => {});
      return;
    }
    this.receiver = peer;
    peer.on('error', (): void => this.finish(CONNECTION_ERROR));
    peer.on('close', (): void => this.disconnected());
    peer.on('message', (info: socket.SocketMessageInfo): void => this.read(info.message));
    const remote = await peer.getRemoteAddress();
    if (!p2pPeer(this.host, remote.address) || this.closed) {
      this.finish(CONNECTION_ERROR);
      return;
    }
    this.feedback.status('正在验证发送设备');
    const salt = randomBytes(SALT_SIZE);
    await this.derive(salt);
    if (!this.key) {
      return;
    }
    const proof = await seal(this.key, 'hello', utf8('ready'));
    this.incoming = new NearbyFrame(SEALED_LIMIT);
    await this.send(joinBytes(salt, proof));
  }

  private async connect(): Promise<void> {
    const client = socket.constructTCPSocketInstance();
    this.sender = client;
    this.incoming = new NearbyFrame(128);
    client.on('message', (info: socket.SocketMessageInfo): void => this.read(info.message));
    client.on('close', (): void => this.disconnected());
    client.on('error', (): void => this.finish(CONNECTION_ERROR));
    await client.connect({ address: { address: this.host, family: 1, port: PORT }, timeout: 8000 });
  }

  private read(chunk: ArrayBuffer): void {
    if (this.closed) {
      return;
    }
    try {
      if (!this.incoming) {
        this.finish(AUTH_ERROR);
        return;
      }
      const bytes = this.incoming.push(chunk);
      if (bytes) {
        this.incoming = undefined;
        void this.process(bytes).catch((): void => this.finish(AUTH_ERROR));
      }
    } catch (error) {
      this.finish(AUTH_ERROR);
    }
  }

  private async process(bytes: Uint8Array): Promise<void> {
    if (this.sender && this.payload) {
      const local = await this.sender.getLocalAddress();
      if (!p2pPeer(this.host, local.address) || this.closed) {
        this.finish(CONNECTION_ERROR);
        return;
      }
      await this.derive(bytes.slice(0, SALT_SIZE));
      if (!this.key || await unseal(this.key, 'hello', bytes.slice(SALT_SIZE)) !== 'ready' || this.closed) {
        this.finish(AUTH_ERROR);
        return;
      }
      this.feedback.status('配对成功，正在加密发送');
      const body = await seal(this.key, 'backup', this.payload);
      this.payload.fill(0);
      this.payload = undefined;
      this.incoming = new NearbyFrame(128);
      this.receivingAck = true;
      await this.send(body);
    } else if (this.sender && this.receivingAck && this.key) {
      this.finishing = true;
      const ack = await unseal(this.key, 'ack', bytes);
      this.finish(ack === 'received' ? '已发送，请在接收端预览并确认' : AUTH_ERROR);
    } else if (this.receiver && this.key) {
      this.feedback.status('正在验证备份完整性');
      const json = await unseal(this.key, 'backup', bytes);
      if (this.closed) {
        return;
      }
      this.finishing = true;
      await this.send(await seal(this.key, 'ack', utf8('received')));
      this.finish('已接收，请预览备份', json);
    } else {
      this.finish(AUTH_ERROR);
    }
  }

  private async send(data: Uint8Array): Promise<void> {
    await this.write(frameHeader(data.length));
    for (let offset = 0; offset < data.length; offset += 65536) {
      await this.write(data.slice(offset, offset + 65536).buffer as ArrayBuffer);
    }
  }

  private async write(data: ArrayBuffer): Promise<void> {
    if (this.closed) {
      throw new Error('已关闭');
    }
    if (this.sender) {
      await this.sender.send({ data });
    } else if (this.receiver) {
      await this.receiver.send({ data });
    }
  }

  private disconnected(): void {
    if (!this.finishing) {
      this.finish('连接已断开，请核对配对码后重试');
    }
  }

  private finish(message: string, json: string = ''): void {
    if (!this.closed) {
      this.close();
      this.feedback.complete(message, json);
    }
  }

  private stopDiscovery(): void {
    if (this.discovering) {
      this.discovering = false;
      try {
        wifiManager.stopDiscoverDevices();
      } catch (error) {
        // Discovery can also end when the system changes the Wi-Fi state.
      }
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    clearTimeout(this.timer);
    this.code = '';
    this.payload?.fill(0);
    this.payload = undefined;
    this.incoming = undefined;
    this.key?.clearMem();
    this.key = undefined;
    this.stopDiscovery();
    this.receiver?.close().catch((): void => {});
    this.sender?.close().catch((): void => {});
    this.server?.close().catch((): void => {});
    try {
      if (this.groupOwner || this.connected) {
        wifiManager.removeGroup();
      } else if (this.joining) {
        wifiManager.p2pCancelConnect();
      }
    } catch (error) {
      // The temporary group may already have been removed by the other side.
    }
  }
}

import common from '@ohos.app.ability.common';
import http from '@ohos.net.http';
import { DownloadQueueItem } from './DownloadModels';

// All routed pages operate on the same live worker, pending commands and persistence chain.
class DownloadRuntime {
  privateNotice: boolean = true;
  workerRunning: boolean = false;
  activeKey: string = '';
  itemsSnapshot: DownloadQueueItem[] = [];
  itemsInitialized: boolean = false;
  waitKeys: string[] = [];
  // Shelf order is independent from the order in which the worker receives jobs.
  readingOrder: string[] = [];
  queueOrder: string[] = [];
  readonly updateChecks: Set<string> = new Set<string>();
  backgroundRunning: boolean = false;
  backgroundStarting: boolean = false;
  backgroundTaskId: number = -1;
  backgroundNotificationId: number = -1;
  backgroundContext: common.UIAbilityContext | undefined = undefined;
  backgroundRecoveryChecked: boolean = false;
  readonly backgroundTaskHandles: Map<number, common.UIAbilityContext> = new Map();
  readonly backgroundNotificationIds: Map<number, number> = new Map();
  readonly backgroundStoppingIds: Set<number> = new Set();
  readonly backgroundRetiredIds: Set<number> = new Set();
  readonly backgroundPendingCancelIds: Set<number> = new Set();
  backgroundCancelSubscribed: boolean = false;
  runtimeSyncInFlight: boolean = false;
  runtimeSyncPending: boolean = false;
  runtimeSyncPendingForce: boolean = false;
  runtimeCleanupNeeded: boolean = false;
  runtimeCleanupTimerId: number = -1;
  runtimeCleanupRetryCount: number = 0;
  notificationRecoveryChecked: boolean = false;
  readonly cancelKeys: Set<string> = new Set<string>();
  readonly removedKeys: Set<string> = new Set<string>();
  readonly startRequestedKeys: Set<string> = new Set<string>();
  readonly qualityPromptKeys: Set<string> = new Set<string>();
  readonly runGenerations: Map<string, number> = new Map<string, number>();
  readonly activeRequests: Map<string, http.HttpRequest[]> = new Map();
  readonly requestCancelSignals: Map<http.HttpRequest, () => void> = new Map();
  readonly pageTransferFractions: Map<string, Map<number, number>> = new Map();
  readonly persistVersions: Map<string, number> = new Map();
  persistQueue: Promise<void> = Promise.resolve();
  readonly notificationStates: Map<string, string> = new Map<string, string>();
  readonly notificationLastAt: Map<string, number> = new Map<string, number>();
  readonly notificationIds: Map<string, number> = new Map<string, number>();
  readonly notificationLabels: Map<string, string> = new Map<string, string>();
}

export const downloadRuntime = new DownloadRuntime();

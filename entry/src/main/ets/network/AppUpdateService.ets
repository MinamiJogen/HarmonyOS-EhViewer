import bundleManager from '@ohos.bundle.bundleManager';
import http from '@ohos.net.http';
import { AppNetworkProxy } from './AppNetworkProxy';

const UPDATE_REPOSITORY = 'MinamiJogen/HarmonyOS-EhViewer';
const LATEST_RELEASE_URL = `https://api.github.com/repos/${UPDATE_REPOSITORY}/releases/latest`;

export interface AppRelease {
  version: string;
  publishedAt: string;
  notes: string;
  url: string;
}

interface GitHubReleaseResponse {
  tag_name: string;
  published_at: string;
  body?: string | null;
  draft: boolean;
  prerelease: boolean;
}

function parseVersion(version: string): number[] {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match || match[0] !== version) {
    throw new Error('Unsupported version format');
  }
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (parts.some((part: number): boolean => !Number.isSafeInteger(part))) {
    throw new Error('Unsupported version number');
  }
  return parts;
}

function isNewerVersion(remote: number[], installed: number[]): boolean {
  for (let index = 0; index < remote.length; index++) {
    if (remote[index] !== installed[index]) {
      return remote[index] > installed[index];
    }
  }
  return false;
}

export async function checkForAppUpdate(): Promise<AppRelease | null> {
  const bundleInfo = await bundleManager.getBundleInfoForSelf(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
  const installed = parseVersion(bundleInfo.versionName);
  const request = http.createHttp();
  try {
    const response = await request.request(LATEST_RELEASE_URL, {
      method: http.RequestMethod.GET,
      expectDataType: http.HttpDataType.STRING,
      usingCache: false,
      usingProxy: AppNetworkProxy.requestProxy(),
      connectTimeout: 8000,
      readTimeout: 8000,
      header: {
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'HarmonyOS-EhViewer'
      }
    });
    if (response.responseCode !== http.ResponseCode.OK || typeof response.result !== 'string') {
      throw new Error(`GitHub Releases HTTP ${response.responseCode}`);
    }
    const release = JSON.parse(response.result) as GitHubReleaseResponse;
    if (!release || typeof release.tag_name !== 'string' || release.draft !== false || release.prerelease !== false) {
      throw new Error('Invalid GitHub release');
    }
    const remote = parseVersion(release.tag_name);
    if (!isNewerVersion(remote, installed)) {
      return null;
    }
    if (typeof release.published_at !== 'string' || !Number.isFinite(Date.parse(release.published_at))) {
      throw new Error('Invalid GitHub release date');
    }
    return {
      version: remote.join('.'),
      publishedAt: release.published_at,
      notes: typeof release.body === 'string' ? release.body : '',
      url: `https://github.com/${UPDATE_REPOSITORY}/releases/tag/${release.tag_name}`
    };
  } finally {
    request.destroy();
  }
}

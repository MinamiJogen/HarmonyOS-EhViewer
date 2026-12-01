import http from '@ohos.net.http';
import { AppNetworkProxy } from '../network/AppNetworkProxy';

const UPSTREAM_RELEASE_URL: string = 'https://raw.githubusercontent.com/EhTagTranslation/Database/release';
const UPSTREAM_FORMAT_VERSION: number = 7;
const UPSTREAM_DATABASE_MAX_BYTES: number = 16 * 1024 * 1024;
const UPSTREAM_REVISION_MAX_BYTES: number = 1024;

export interface EhTagUpstreamEntry {
  namespace: string;
  tag: string;
  translation: string;
}

export interface EhTagUpstreamDatabase {
  revision: string;
  entries: EhTagUpstreamEntry[];
  raw: string;
}

interface EhTagUpstreamHead {
  sha: string;
}

interface EhTagUpstreamName {
  name: string;
}

interface EhTagUpstreamGroup {
  namespace: string;
  count: number;
  data: Record<string, EhTagUpstreamName>;
}

interface EhTagUpstreamPayload {
  version: number;
  head: EhTagUpstreamHead;
  data: EhTagUpstreamGroup[];
}

function parseEhTagUpstreamRevision(value: string): string {
  const revision = value.trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(revision)) {
    throw new Error('Invalid upstream tag database revision');
  }
  return revision;
}

export function parseEhTagUpstreamDatabase(raw: string): EhTagUpstreamDatabase {
  const payload = JSON.parse(raw) as EhTagUpstreamPayload;
  if (!payload || payload.version !== UPSTREAM_FORMAT_VERSION || !payload.head ||
    typeof payload.head.sha !== 'string' || !Array.isArray(payload.data)) {
    throw new Error('Unsupported upstream tag database format');
  }

  const revision = parseEhTagUpstreamRevision(payload.head.sha);
  const entries: EhTagUpstreamEntry[] = [];
  const namespaces: Set<string> = new Set();
  let tagCount = 0;

  for (const group of payload.data) {
    if (!group || typeof group.namespace !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(group.namespace) ||
      namespaces.has(group.namespace) || !group.data || typeof group.data !== 'object' || Array.isArray(group.data)) {
      throw new Error('Invalid upstream tag database namespace');
    }
    const tags = Object.keys(group.data);
    if (tags.length !== group.count) {
      throw new Error('Incomplete upstream tag database namespace');
    }
    namespaces.add(group.namespace);
    if (group.namespace !== 'rows') {
      tagCount += tags.length;
    }

    for (const tag of tags) {
      const entry = group.data[tag];
      if (!entry || typeof entry.name !== 'string' || entry.name.trim().length === 0 || tag.trim().length === 0) {
        throw new Error('Invalid upstream tag translation');
      }
      entries.push({
        namespace: group.namespace,
        tag,
        translation: entry.name.trim()
      });
    }
  }

  if (tagCount === 0) {
    throw new Error('Empty upstream tag database');
  }
  return { revision, entries, raw };
}

async function requestReleaseFile(name: string, maxBytes: number, readTimeout: number): Promise<string> {
  const request = http.createHttp();
  try {
    const response = await request.request(`${UPSTREAM_RELEASE_URL}/${name}`, {
      method: http.RequestMethod.GET,
      expectDataType: http.HttpDataType.STRING,
      usingCache: false,
      usingProxy: AppNetworkProxy.requestProxy(),
      connectTimeout: 8000,
      readTimeout,
      maxLimit: maxBytes,
      header: { 'User-Agent': 'HarmonyOS-EhViewer' }
    });
    if (response.responseCode !== http.ResponseCode.OK || typeof response.result !== 'string') {
      throw new Error(`Upstream tag database HTTP ${response.responseCode}`);
    }
    return response.result;
  } finally {
    request.destroy();
  }
}

export async function fetchEhTagUpstreamRevision(): Promise<string> {
  return parseEhTagUpstreamRevision(await requestReleaseFile('sha', UPSTREAM_REVISION_MAX_BYTES, 8000));
}

export async function fetchEhTagUpstreamDatabase(revision: string): Promise<EhTagUpstreamDatabase> {
  const raw = await requestReleaseFile('db.text.json', UPSTREAM_DATABASE_MAX_BYTES, 30000);
  const database = parseEhTagUpstreamDatabase(raw);
  if (database.revision !== revision) {
    throw new Error('Upstream tag database revision changed during download');
  }
  return database;
}

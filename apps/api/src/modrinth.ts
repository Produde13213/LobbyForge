import path from 'node:path';
import type { ModSearchHit, ModSearchResponse } from '@lobbyforge/shared';
import { userAgent } from './config.ts';
import { UpstreamError } from './catalog.ts';

export const PLUGIN_LOADERS = ['paper', 'spigot', 'bukkit', 'purpur'] as const;

const API_BASE = 'https://api.modrinth.com/v2';
const SEARCH_TTL = 60_000;
const VERSIONS_TTL = 60_000;
const REQUEST_BUDGET_PER_MINUTE = 240;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface ModrinthSearchResponse {
  hits: Array<{
    project_id: string;
    slug: string;
    title: string;
    description: string;
    icon_url: string | null;
    author: string;
    downloads: number;
    follows: number;
    categories: string[];
    versions: string[];
    date_modified?: string;
  }>;
  offset: number;
  limit: number;
  total_hits: number;
}

interface ModrinthProject {
  id: string;
  slug: string;
  title: string;
  description: string;
  icon_url: string | null;
  project_type: string;
  loaders?: string[];
  server_side?: string;
}

export interface ModrinthVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  version_type?: string;
  date_published?: string;
  loaders: string[];
  game_versions: string[];
  authors?: Array<{ name?: string }>;
  files: Array<{
    filename: string;
    url: string;
    primary: boolean;
    size: number;
    hashes: { sha512?: string; sha1?: string };
  }>;
}

export interface ResolvedPluginFile {
  project: ModrinthProject;
  version: ModrinthVersion;
  fileName: string;
  fileUrl: string;
  sha512: string;
  fileSize: number;
  author: string | null;
}

function sanitizeJarName(original: string, fallbackBase: string): string {
  let name = path.basename(original || '').replace(/[\r\n"]/g, '').trim();
  const allowed = /^[A-Za-z0-9][A-Za-z0-9._+()\- ]*\.jar$/i;
  if (!allowed.test(name) || name.length > 160) {
    name = `${fallbackBase}.jar`.replace(/[^A-Za-z0-9._+()\- ]/g, '_').replace(/^[^A-Za-z0-9]+/, '');
  }
  if (!/\.jar$/i.test(name)) name = `${name}.jar`;
  if (name.length > 170) {
    name = `${name.slice(0, 160)}.jar`;
  }
  return name;
}

export class ModrinthService {
  private searchCache = new Map<string, CacheEntry<ModSearchResponse>>();
  private versionsCache = new Map<string, CacheEntry<ModrinthVersion[]>>();
  private projectCache = new Map<string, CacheEntry<ModrinthProject>>();
  private requestTimes: number[] = [];

  private throttle(): void {
    const now = Date.now();
    this.requestTimes = this.requestTimes.filter((time) => now - time < 60_000);
    if (this.requestTimes.length >= REQUEST_BUDGET_PER_MINUTE) {
      throw new UpstreamError(
        'The Modrinth request budget for this minute is used up. Wait a few seconds and try again.',
        'Modrinth',
        429,
      );
    }
    this.requestTimes.push(now);
  }

  private async fetchJson<T>(url: string): Promise<T> {
    this.throttle();
    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          'User-Agent': userAgent(),
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15_000),
        redirect: 'follow',
      });
    } catch {
      throw new UpstreamError('Modrinth could not be reached. Check the host’s internet connection.', 'Modrinth', 502);
    }
    if (response.status === 404) {
      throw new UpstreamError('That project or version was not found on Modrinth.', 'Modrinth', 404);
    }
    if (response.status === 429) {
      throw new UpstreamError('Modrinth is rate limiting requests right now. Try again in a moment.', 'Modrinth', 503);
    }
    if (!response.ok) {
      throw new UpstreamError(`Modrinth responded with HTTP ${response.status}.`, 'Modrinth', 502);
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new UpstreamError('Modrinth returned an unreadable response.', 'Modrinth', 502);
    }
  }

  private trimCaches(): void {
    if (this.searchCache.size > 400) this.searchCache.clear();
    if (this.versionsCache.size > 800) this.versionsCache.clear();
    if (this.projectCache.size > 800) this.projectCache.clear();
  }

  async searchPlugins(input: {
    query: string;
    gameVersion: string;
    offset: number;
    limit: number;
  }): Promise<ModSearchResponse> {
    const query = input.query.trim().slice(0, 100);
    const offset = Math.max(0, Math.min(input.offset, 500));
    const limit = Math.max(1, Math.min(input.limit, 20));
    const key = `${query}|${input.gameVersion}|${offset}|${limit}`;
    const cached = this.searchCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    const facets = [
      ['project_type:plugin'],
      PLUGIN_LOADERS.map((loader) => `categories:${loader}`),
      [`versions:${input.gameVersion}`],
    ];
    const params = new URLSearchParams({
      query,
      limit: String(limit),
      offset: String(offset),
      index: query ? 'relevance' : 'downloads',
      facets: JSON.stringify(facets),
    });
    const raw = await this.fetchJson<ModrinthSearchResponse>(`${API_BASE}/search?${params.toString()}`);
    const result: ModSearchResponse = {
      hits: raw.hits.map(
        (hit): ModSearchHit => ({
          projectId: hit.project_id,
          slug: hit.slug,
          title: hit.title,
          description: hit.description,
          iconUrl: hit.icon_url || null,
          author: hit.author,
          downloads: hit.downloads,
          follows: hit.follows,
          categories: hit.categories.filter((category) => !(PLUGIN_LOADERS as readonly string[]).includes(category)),
          versions: hit.versions,
          dateModified: hit.date_modified ?? null,
        }),
      ),
      offset: raw.offset,
      limit: raw.limit,
      totalHits: raw.total_hits,
      gameVersion: input.gameVersion,
    };
    this.searchCache.set(key, { value: result, expiresAt: Date.now() + SEARCH_TTL });
    this.trimCaches();
    return result;
  }

  async getProject(idOrSlug: string): Promise<ModrinthProject> {
    const key = idOrSlug.toLowerCase();
    const cached = this.projectCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const project = await this.fetchJson<ModrinthProject>(`${API_BASE}/project/${encodeURIComponent(idOrSlug)}`);
    this.projectCache.set(key, { value: project, expiresAt: Date.now() + 10 * 60_000 });
    this.trimCaches();
    return project;
  }

  async getCompatibleVersions(projectId: string, gameVersion: string): Promise<ModrinthVersion[]> {
    const key = `${projectId}|${gameVersion}`;
    const cached = this.versionsCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const params = new URLSearchParams({
      loaders: JSON.stringify(PLUGIN_LOADERS),
      game_versions: JSON.stringify([gameVersion]),
    });
    const versions = await this.fetchJson<ModrinthVersion[]>(
      `${API_BASE}/project/${encodeURIComponent(projectId)}/version?${params.toString()}`,
    );
    const sorted = [...versions].sort((a, b) => (b.date_published ?? '').localeCompare(a.date_published ?? ''));
    this.versionsCache.set(key, { value: sorted, expiresAt: Date.now() + VERSIONS_TTL });
    this.trimCaches();
    return sorted;
  }

  async resolveLatestPlugin(
    projectIdOrSlug: string,
    gameVersion: string,
    options?: { preferStable?: boolean },
  ): Promise<ResolvedPluginFile> {
    const project = await this.getProject(projectIdOrSlug);
    // Modrinth reports server plugins with project_type "mod" (or "plugin" for some
    // projects); what actually makes a project a Paper plugin is its loader list.
    const projectLoaders = project.loaders ?? [];
    const servesPlugins =
      project.project_type === 'plugin' ||
      (['mod', 'plugin'].includes(project.project_type) &&
        (projectLoaders.length === 0 || projectLoaders.some((loader) => (PLUGIN_LOADERS as readonly string[]).includes(loader))));
    if (!servesPlugins) {
      throw new UpstreamError(
        'Only Modrinth plugins (Paper, Spigot, Bukkit or Purpur) can be installed on a Paper server.',
        'Modrinth',
        400,
      );
    }
    const versions = (await this.getCompatibleVersions(project.id, gameVersion)).filter(
      (version) =>
        version.loaders.length === 0 || version.loaders.some((loader) => (PLUGIN_LOADERS as readonly string[]).includes(loader)),
    );
    // Automatic installs (such as the ViaVersion compatibility layer for cross-play) prefer a
    // tagged release over a development snapshot; manual plugin installs keep taking the newest build.
    const ordered = options?.preferStable
      ? [
          ...versions.filter((version) => version.version_type === 'release'),
          ...versions.filter((version) => version.version_type !== 'release'),
        ]
      : versions;
    for (const version of ordered) {
      const file = version.files.find((candidate) => candidate.primary) ?? version.files[0];
      if (!file) continue;
      let url: URL;
      try {
        url = new URL(file.url);
      } catch {
        continue;
      }
      if (url.protocol !== 'https:' || url.hostname !== 'cdn.modrinth.com') continue;
      if (!file.hashes?.sha512) continue;
      const fileName = sanitizeJarName(file.filename, `${project.slug}-${version.version_number}`);
      return {
        project,
        version,
        fileName,
        fileUrl: file.url,
        sha512: file.hashes.sha512.toLowerCase(),
        fileSize: file.size,
        author: version.authors?.find((author) => author.name)?.name ?? null,
      };
    }
    throw new UpstreamError(
      `No compatible plugin file was found for Minecraft ${gameVersion} with Paper-compatible loaders.`,
      'Modrinth',
      404,
    );
  }
}

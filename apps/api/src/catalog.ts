import type {
  ArtifactDescriptor,
  CatalogBuild,
  CatalogResponse,
  CatalogVersion,
  PaperBuildsResponse,
  ServerSoftware,
} from '@lobbyforge/shared';
import { userAgent } from './config.ts';

const MANIFEST_URL = 'https://launchermeta.mojang.com/mc/game/version_manifest_v2.json';
const PAPER_PROJECT_URL = 'https://fill.papermc.io/v3/projects/paper';
const PAPER_BUILDS_URL = (version: string) =>
  `https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(version)}/builds`;

export class UpstreamError extends Error {
  readonly status: number;
  readonly upstream: string;
  constructor(message: string, upstream = 'upstream', status = 502) {
    super(message);
    this.name = 'UpstreamError';
    this.upstream = upstream;
    this.status = status;
  }
}

interface ManifestVersion {
  id: string;
  type: string;
  url: string;
  time: string;
  releaseTime: string;
  sha1?: string;
}

interface ManifestResponse {
  latest: { release: string; snapshot: string };
  versions: ManifestVersion[];
}

interface MojangVersionJson {
  id: string;
  type: string;
  javaVersion?: { component?: string; majorVersion?: number };
  downloads?: {
    server?: { sha1: string; size: number; url: string };
  };
}

interface PaperProjectResponse {
  project: { id: string; name: string };
  versions: Record<string, string[]>;
}

interface PaperBuild {
  id: number;
  time: string;
  channel: string;
  downloads: Record<
    string,
    {
      name: string;
      checksums: { sha256?: string };
      size: number;
      url: string;
    }
  >;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const TEN_MINUTES = 10 * 60 * 1000;

async function fetchJson<T>(url: string, upstream: string): Promise<T> {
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
  } catch (error) {
    throw new UpstreamError(`${upstream} could not be reached. Check the host's internet connection.`, upstream, 502);
  }
  if (!response.ok) {
    const status = response.status === 429 ? 503 : 502;
    throw new UpstreamError(
      `${upstream} responded with HTTP ${response.status}. Please try again in a moment.`,
      upstream,
      status,
    );
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new UpstreamError(`${upstream} returned an unreadable response.`, upstream, 502);
  }
}

export class CatalogService {
  private manifestCache: CacheEntry<ManifestResponse> | null = null;
  private paperProjectCache: CacheEntry<PaperProjectResponse> | null = null;
  private versionJsonCache = new Map<string, CacheEntry<MojangVersionJson>>();
  private buildsCache = new Map<string, CacheEntry<PaperBuildsResponse>>();
  private catalogCache: CacheEntry<CatalogResponse> | null = null;

  private async getManifest(): Promise<ManifestResponse> {
    if (this.manifestCache && this.manifestCache.expiresAt > Date.now()) return this.manifestCache.value;
    const manifest = await fetchJson<ManifestResponse>(MANIFEST_URL, 'Mojang version service');
    this.manifestCache = { value: manifest, expiresAt: Date.now() + TEN_MINUTES };
    return manifest;
  }

  private async getPaperProject(): Promise<PaperProjectResponse> {
    if (this.paperProjectCache && this.paperProjectCache.expiresAt > Date.now()) return this.paperProjectCache.value;
    const project = await fetchJson<PaperProjectResponse>(PAPER_PROJECT_URL, 'PaperMC Fill API');
    this.paperProjectCache = { value: project, expiresAt: Date.now() + TEN_MINUTES };
    return project;
  }

  private async getVersionJson(version: ManifestVersion): Promise<MojangVersionJson> {
    const cached = this.versionJsonCache.get(version.id);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const data = await fetchJson<MojangVersionJson>(version.url, 'Mojang version metadata');
    this.versionJsonCache.set(version.id, { value: data, expiresAt: Date.now() + 60 * 60 * 1000 });
    return data;
  }

  paperSupportedVersions(project: PaperProjectResponse): Set<string> {
    const supported = new Set<string>();
    for (const group of Object.values(project.versions)) {
      for (const version of group) supported.add(version);
    }
    return supported;
  }

  async getCatalog(): Promise<CatalogResponse> {
    if (this.catalogCache && this.catalogCache.expiresAt > Date.now()) return this.catalogCache.value;
    const [manifestResult, paperResult] = await Promise.allSettled([this.getManifest(), this.getPaperProject()]);
    if (manifestResult.status === 'rejected') throw manifestResult.reason;
    const manifest = manifestResult.value;
    let paperSupported = new Set<string>();
    if (paperResult.status === 'fulfilled') {
      paperSupported = this.paperSupportedVersions(paperResult.value);
    }
    const releases = manifest.versions.filter((version) => version.type === 'release').slice(0, 30);
    const versions: CatalogVersion[] = [];
    for (const release of releases) {
      let javaMajor: number | null = null;
      let size: number | null = null;
      let vanillaAvailable = true;
      // We only resolve full version metadata for versions that Paper supports or the latest 10 vanilla releases.
      // Vanilla resolution happens again at creation time, so unavailable metadata here is informational.
      if (paperSupported.has(release.id) || versions.length < 10) {
        try {
          const meta = await this.getVersionJson(release);
          javaMajor = meta.javaVersion?.majorVersion ?? null;
          size = meta.downloads?.server?.size ?? null;
          vanillaAvailable = Boolean(meta.downloads?.server?.url);
        } catch {
          vanillaAvailable = false;
        }
      }
      versions.push({
        id: release.id,
        type: release.type,
        releasedAt: release.releaseTime,
        vanilla: {
          available: vanillaAvailable,
          javaMajor,
          size,
        },
        paper: {
          available: paperSupported.has(release.id),
          stable: null,
          latest: null,
        },
      });
    }
    // Resolve Paper build summary for the newest few supported versions so the UI can highlight them.
    const newestSupported = releases.filter((release) => paperSupported.has(release.id)).slice(0, 6);
    await Promise.allSettled(
      newestSupported.map(async (release) => {
        try {
          const builds = await this.getPaperBuilds(release.id);
          const entry = versions.find((version) => version.id === release.id);
          if (entry) {
            entry.paper.stable = builds.stable;
            entry.paper.latest = builds.latest;
          }
        } catch {
          // Build summaries are optional; the version endpoint retries on demand.
        }
      }),
    );
    const catalog: CatalogResponse = {
      fetchedAt: new Date().toISOString(),
      latestVanilla: manifest.latest.release,
      latestPaperStable: versions.find((version) => version.paper.stable)?.id ?? null,
      versions,
    };
    this.catalogCache = { value: catalog, expiresAt: Date.now() + 5 * 60 * 1000 };
    return catalog;
  }

  async getPaperBuilds(version: string): Promise<PaperBuildsResponse> {
    const cached = this.buildsCache.get(version);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const supported = await this.getPaperProject();
    if (!this.paperSupportedVersions(supported).has(version)) {
      throw new UpstreamError(`PaperMC does not publish builds for Minecraft ${version}.`, 'PaperMC Fill API', 404);
    }
    const raw = await fetchJson<PaperBuild[]>(PAPER_BUILDS_URL(version), 'PaperMC Fill API');
    const builds: CatalogBuild[] = raw
      .map((build) => ({ build: build.id, channel: build.channel, time: build.time ?? null }))
      .sort((a, b) => b.build - a.build);
    const stable = builds.find((build) => build.channel === 'STABLE') ?? null;
    const latest = builds[0] ?? null;
    const result: PaperBuildsResponse = {
      version,
      latest,
      stable,
      builds: builds.slice(0, 50),
    };
    this.buildsCache.set(version, { value: result, expiresAt: Date.now() + TEN_MINUTES });
    return result;
  }

  private async resolvePaperBuild(version: string, requestedBuild?: number | null): Promise<{ raw: PaperBuild; label: CatalogBuild }> {
    const builds = await this.getPaperBuilds(version);
    const selected = requestedBuild
      ? builds.builds.find((build) => build.build === requestedBuild) ??
        (builds.stable?.build === requestedBuild ? builds.stable : null) ??
        (builds.latest?.build === requestedBuild ? builds.latest : null)
      : builds.stable ?? builds.latest;
    if (!selected) {
      throw new UpstreamError(
        `Paper build ${requestedBuild} is not available for Minecraft ${version}. Refresh the version list and choose a current build.`,
        'PaperMC Fill API',
        409,
      );
    }
    const rawList = await fetchJson<PaperBuild[]>(PAPER_BUILDS_URL(version), 'PaperMC Fill API');
    const raw = rawList.find((build) => build.id === selected.build);
    if (!raw) {
      throw new UpstreamError(`Paper build ${selected.build} disappeared from the PaperMC API.`, 'PaperMC Fill API', 502);
    }
    return { raw, label: selected };
  }

  async listPaperBuilds(version: string): Promise<PaperBuildsResponse> {
    return this.getPaperBuilds(version);
  }

  async resolveArtifact(input: {
    software: ServerSoftware;
    mcVersion: string;
    paperBuild?: number | null;
  }): Promise<ArtifactDescriptor> {
    const manifest = await this.getManifest();
    const version = manifest.versions.find((item) => item.id === input.mcVersion && item.type === 'release');
    if (!version) {
      throw new UpstreamError(
        `Minecraft ${input.mcVersion} is not a release version listed by Mojang.`,
        'Mojang version service',
        400,
      );
    }
    const meta = await this.getVersionJson(version);
    const javaMajor = meta.javaVersion?.majorVersion ?? 21;

    if (input.software === 'vanilla') {
      const server = meta.downloads?.server;
      if (!server?.url || !server.sha1) {
        throw new UpstreamError(
          `Mojang does not offer a dedicated server download for Minecraft ${input.mcVersion}.`,
          'Mojang version service',
          404,
        );
      }
      return {
        url: server.url,
        fileName: 'server.jar',
        hashAlgorithm: 'sha1',
        hash: server.sha1,
        size: server.size ?? null,
        versionLabel: `Vanilla ${input.mcVersion}`,
        mcVersion: input.mcVersion,
        javaMajor,
        channel: 'release',
        paperBuild: null,
        source: 'vanilla',
      };
    }

    const { raw, label } = await this.resolvePaperBuild(input.mcVersion, input.paperBuild);
    const download = raw.downloads['server:default'];
    if (!download?.url || !download.checksums?.sha256) {
      throw new UpstreamError(
        `Paper build ${raw.id} for ${input.mcVersion} has no verifiable server download.`,
        'PaperMC Fill API',
        502,
      );
    }
    return {
      url: download.url,
      fileName: 'server.jar',
      hashAlgorithm: 'sha256',
      hash: download.checksums.sha256,
      size: download.size ?? null,
      versionLabel: `Paper ${input.mcVersion} · build ${raw.id} (${label.channel})`,
      mcVersion: input.mcVersion,
      javaMajor,
      channel: label.channel,
      paperBuild: raw.id,
      source: 'paper',
    };
  }

  async resolveGameArtifact(software: ServerSoftware, version: string, platform?: string | null): Promise<ArtifactDescriptor> {
    const isWin = /win/i.test(platform ?? '');
    if (software === 'mindustry') {
      const info = await fetchJson<{ tag_name: string }>('https://api.github.com/repos/Anuken/Mindustry/releases/latest', 'GitHub');
      const tag = info.tag_name;
      return {
        url: `https://github.com/Anuken/Mindustry/releases/download/${tag}/server-release.jar`,
        fileName: 'server.jar',
        hashAlgorithm: 'none',
        hash: null,
        size: null,
        versionLabel: `Mindustry ${tag}`,
        mcVersion: tag,
        javaMajor: 17,
        channel: 'stable',
        paperBuild: null,
        source: 'mindustry',
      };
    }
    if (software === 'bedrock') {
      const data = await fetchJson<{ result: { links: Array<{ downloadType: string; downloadUrl: string }> } }>(
        'https://net-secondary.web.minecraft-services.net/api/v1.0/download/links',
        'Mojang download service',
      );
      const type = isWin ? 'serverBedrockWindows' : 'serverBedrockLinux';
      const link = data.result.links.find((item) => item.downloadType === type);
      if (!link) throw new UpstreamError('Could not resolve a Bedrock server download for this platform.', 'Mojang download service', 404);
      const match = link.downloadUrl.match(/bedrock-server-([\d.]+)\.zip/i);
      const resolvedVersion = match?.[1] ?? version ?? 'latest';
      return {
        url: link.downloadUrl,
        fileName: 'server.zip',
        hashAlgorithm: 'none',
        hash: null,
        size: null,
        versionLabel: `Bedrock ${resolvedVersion}`,
        mcVersion: resolvedVersion,
        javaMajor: 8,
        channel: 'release',
        paperBuild: null,
        source: 'bedrock',
      };
    }
    if (software === 'openttd') {
      const info = await fetchJson<{ tag_name: string }>('https://api.github.com/repos/OpenTTD/OpenTTD/releases/latest', 'GitHub');
      const tag = info.tag_name;
      const fileName = isWin ? `openttd-${tag}-windows-win64.zip` : `openttd-${tag}-linux-generic-amd64.tar.xz`;
      const downloadName = isWin ? 'server.zip' : 'server.tar.xz';
      return {
        url: `https://cdn.openttd.org/openttd-releases/${tag}/${fileName}`,
        fileName: downloadName,
        hashAlgorithm: 'none',
        hash: null,
        size: null,
        versionLabel: `OpenTTD ${tag}`,
        mcVersion: tag,
        javaMajor: 8,
        channel: 'stable',
        paperBuild: null,
        source: 'openttd',
      };
    }
    if (software === 'terraria') {
      const response = await fetch('https://terraria.org/api/get/dedicated-servers-names', {
        headers: { 'User-Agent': userAgent(), Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new UpstreamError('Could not fetch Terraria server list.', 'Terraria', 502);
      const names = (await response.json()) as string[];
      const name = names?.[0] ?? 'terraria-server-1462.zip';
      const ver = name.replace('terraria-server-', '').replace('.zip', '');
      return {
        url: `https://terraria.org/api/download/pc-dedicated-server/${name}`,
        fileName: 'server.zip',
        hashAlgorithm: 'none',
        hash: null,
        size: null,
        versionLabel: `Terraria ${ver}`,
        mcVersion: ver,
        javaMajor: 8,
        channel: 'release',
        paperBuild: null,
        source: 'terraria',
      };
    }
    throw new UpstreamError(`Unsupported game software: ${software}.`, 'LobbyForge', 400);
  }
}

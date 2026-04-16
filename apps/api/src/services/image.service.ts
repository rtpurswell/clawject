import { z } from "zod";

import { env } from "../config/env.js";
import { installImage, listInstalledImages, removeImage } from "./docker.service.js";

const RELEASE_LOOKUP_LIMIT = 8;
const RELEASE_CACHE_TTL_MS = 5 * 60 * 1000;
const GITHUB_RELEASES_URL = `https://api.github.com/repos/openclaw/openclaw/releases?per_page=${RELEASE_LOOKUP_LIMIT}`;

const installImageSchema = z.object({
  image: z.string().trim().min(1),
});

type GitHubRelease = {
  tag_name?: string;
  name?: string;
  body?: string | null;
  html_url?: string;
  published_at?: string | null;
  draft?: boolean;
  prerelease?: boolean;
};

let cachedReleases:
  | {
      expiresAt: number;
      value: Array<{
        image: string;
        tag: string;
        label: string;
        description: string | null;
        htmlUrl: string | null;
        publishedAt: string | null;
        installed: boolean;
      }>;
    }
  | null = null;

function normalizeReleaseDescription(body: string | null | undefined) {
  if (!body) {
    return null;
  }

  const normalized = body
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .find((line) => !line.startsWith("#"));

  return normalized || null;
}

function splitImageReference(image: string) {
  const lastSlashIndex = image.lastIndexOf("/");
  const lastColonIndex = image.lastIndexOf(":");
  const hasTag = lastColonIndex > lastSlashIndex;

  return {
    repository: hasTag ? image.slice(0, lastColonIndex) : image,
    tag: hasTag ? image.slice(lastColonIndex + 1) : "latest",
  };
}

function getOpenClawRepository() {
  return splitImageReference(env.DEFAULT_OPENCLAW_IMAGE).repository;
}

function normalizeReleaseTag(tag: string) {
  return tag.trim().replace(/^v(?=\d)/i, "");
}

function isSelectableReleaseTag(tag: string) {
  return normalizeReleaseTag(tag).toLowerCase() !== "latest";
}

function assertManagedOpenClawImage(image: string) {
  const repository = splitImageReference(image).repository;

  if (repository !== getOpenClawRepository()) {
    throw new Error(`Unsupported image repository. Expected ${getOpenClawRepository()}.`);
  }
}

async function fetchRecentReleaseImages() {
  const now = Date.now();

  if (cachedReleases && cachedReleases.expiresAt > now) {
    return cachedReleases.value;
  }

  const installedImages = await listInstalledImages(getOpenClawRepository());
  const installedSet = new Set(installedImages.map((image) => image.image));
  try {
    const response = await fetch(GITHUB_RELEASES_URL, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "clawject-control-plane",
      },
    });

    if (!response.ok) {
      throw new Error(`GitHub release lookup failed with ${response.status}`);
    }

    const releases = (await response.json()) as GitHubRelease[];
    const recentImages = releases
      .filter((release) => !release.draft && !release.prerelease && release.tag_name)
      .filter((release) => isSelectableReleaseTag(release.tag_name ?? ""))
      .map((release) => {
        const normalizedTag = normalizeReleaseTag(release.tag_name ?? "unknown");

        return {
          image: `${getOpenClawRepository()}:${normalizedTag}`,
          tag: normalizedTag,
          label: release.name?.trim() || normalizedTag,
          description: normalizeReleaseDescription(release.body),
          htmlUrl: release.html_url?.trim() || null,
          publishedAt: release.published_at ?? null,
          installed: installedSet.has(`${getOpenClawRepository()}:${normalizedTag}`),
        };
      });

    cachedReleases = {
      expiresAt: now + RELEASE_CACHE_TTL_MS,
      value: recentImages,
    };

    return recentImages;
  } catch {
    cachedReleases = {
      expiresAt: now + RELEASE_CACHE_TTL_MS,
      value: [],
    };

    return [];
  }
}

export async function listOpenClawImages() {
  const repository = getOpenClawRepository();
  const [available, installed] = await Promise.all([
    fetchRecentReleaseImages(),
    listInstalledImages(repository),
  ]);
  const filteredInstalled = installed.filter((image) => isSelectableReleaseTag(image.tag));

  const installedSet = new Set(filteredInstalled.map((image) => image.image));

  return {
    repository,
    available: available.map((image) => ({
      ...image,
      installed: installedSet.has(image.image),
    })),
    installed: filteredInstalled.sort((left, right) => right.image.localeCompare(left.image)),
  };
}

export async function installOpenClawImage(input: z.infer<typeof installImageSchema>) {
  const payload = installImageSchema.parse(input);
  assertManagedOpenClawImage(payload.image);
  await installImage(payload.image);
  cachedReleases = null;
  return listOpenClawImages();
}

export async function deleteOpenClawImage(input: z.infer<typeof installImageSchema>) {
  const payload = installImageSchema.parse(input);
  assertManagedOpenClawImage(payload.image);

  try {
    await removeImage(payload.image);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (message.toLowerCase().includes("image is being used by running container") || message.toLowerCase().includes("image is being used by stopped container")) {
      throw new Error(`Cannot delete ${payload.image} because one or more containers still use it.`);
    }

    throw error;
  }

  cachedReleases = null;
  return listOpenClawImages();
}

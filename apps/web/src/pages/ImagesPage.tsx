import { PageHeader } from "../components/PageHeader";
import { useAppData } from "../context/AppDataContext";

const releaseAccents = [
  { stripe: "border-[#00f5d4]", surface: "text-[#00f5d4]" },
  { stripe: "border-violet-300", surface: "text-violet-200" },
  { stripe: "border-rose-300", surface: "text-rose-200" },
] as const;

const installedAccents = [
  "text-[#00f5d4]",
  "text-violet-200",
  "text-amber-200",
  "text-rose-200",
] as const;

function formatDate(value: string | null) {
  if (!value) {
    return "Unknown date";
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function formatSize(sizeBytes: number) {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return "Unknown size";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = sizeBytes;
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }

  return `${size.toFixed(size >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function getReleaseSummary(description: string | null) {
  if (!description) {
    return "Release notes are available for this version.";
  }

  return description;
}

function getRegistryUrl(repository: string | undefined) {
  if (!repository) {
    return null;
  }

  if (repository.startsWith("ghcr.io/")) {
    const parts = repository.split("/");
    if (parts.length >= 3) {
      const owner = parts[1];
      const imageName = parts[parts.length - 1];
      return `https://github.com/${owner}/${imageName}/pkgs/container/${imageName}`;
    }
  }

  if (repository.startsWith("docker.io/")) {
    const parts = repository.split("/");
    const remainder = parts.slice(1);
    if (remainder.length === 1) {
      return `https://hub.docker.com/_/${remainder[0]}`;
    }
    if (remainder.length >= 2) {
      return `https://hub.docker.com/r/${remainder[0]}/${remainder[1]}`;
    }
  }

  return `https://${repository}`;
}

export function ImagesPage() {
  const {
    images,
    imagesLoading,
    imageError,
    actionError,
    installingImage,
    deletingImage,
    installImage,
    deleteImage,
    instances,
  } = useAppData();

  const installedImages = images?.installed ?? [];
  const availableImages = images?.available ?? [];
  const registryUrl = getRegistryUrl(images?.repository);

  return (
    <>
      <PageHeader
        eyebrow="Images"
        title="Images Management"
        stats={[
          { label: "Installed", value: installedImages.length },
          { label: "Available", value: availableImages.length, tone: "accent" },
        ]}
      />

      <section>
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-3xl font-bold tracking-tight text-[#d7fff3]">Recent Releases</h2>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Latest registry updates and snapshots</p>
          </div>
          {registryUrl ? (
            <a
              href={registryUrl}
              target="_blank"
              rel="noreferrer"
              className="border-b border-[#00f5d4]/30 pb-1 text-xs font-bold uppercase tracking-[0.18em] text-[#9fffee] no-underline hover:border-[#00f5d4] hover:text-white"
            >
              View Full Registry
            </a>
          ) : null}
        </div>

        <div className="space-y-3">
          {imagesLoading ? <p className="empty-state">Loading image catalog...</p> : null}
          {!imagesLoading && availableImages.length ? availableImages.map((image, index) => {
            const accent = releaseAccents[index % releaseAccents.length];

            return (
              <article
                key={image.image}
                className="group flex flex-col gap-4 rounded-2xl border border-white/5 bg-[#222a3d]/55 p-4 transition-all hover:bg-[#2d3449]/90 md:flex-row md:items-center md:gap-6"
              >
                <div className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border-l-4 bg-[#171f33] font-display text-lg font-bold ${accent.stripe} ${accent.surface}`}>
                  {image.label.slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="font-display text-xl font-bold text-[#d7fff3]">{image.label}</h3>
                    {image.installed ? <span className="status-chip status-running">Installed</span> : null}
                  </div>
                  <p className="mt-1 truncate text-sm text-slate-400">{image.image}</p>
                  <p className="mt-1 text-sm leading-6 text-slate-400">{getReleaseSummary(image.description)}</p>
                  <p className="mt-1 text-sm text-slate-500">
                    {image.publishedAt ? `Published ${formatDate(image.publishedAt)}` : "Rolling image channel"}
                  </p>
                  {image.htmlUrl ? (
                    <p className="mt-2">
                      <a
                        href={image.htmlUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs font-semibold uppercase tracking-[0.18em] text-[#9fffee] no-underline hover:text-white"
                      >
                        View Release Notes
                      </a>
                    </p>
                  ) : null}
                </div>
                <button
                  onClick={() => void installImage(image.image)}
                  disabled={image.installed || installingImage === image.image}
                  className="px-8 py-3 text-sm"
                >
                  {image.installed ? "Installed" : installingImage === image.image ? "Installing..." : "Install"}
                </button>
              </article>
            );
          }) : null}
          {!imagesLoading && !availableImages.length ? <p className="empty-state">No release images are available right now.</p> : null}
        </div>
      </section>

      <section>
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-3xl font-bold tracking-tight text-[#d7fff3]">Installed Images</h2>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Currently active in local storage</p>
          </div>
        </div>

        {imagesLoading ? <p className="empty-state">Checking local Docker images...</p> : null}
        {!imagesLoading && installedImages.length ? (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
            {installedImages.map((image, index) => {
            const usageCount = instances.filter((instance) => instance.image === image.image).length;
            const busy = deletingImage === image.image;
            const accent = installedAccents[index % installedAccents.length];
            const imageParts = image.image.split(":");
            const imageId = imageParts[imageParts.length - 1] ?? image.tag;

            return (
              <article
                key={image.image}
                className="group relative overflow-hidden rounded-[1.6rem] border border-white/6 bg-[#131b2e] transition-all hover:border-[#00f5d4]/20"
              >
                <div className="h-1 w-full bg-[#00dfc1]" />
                <div className="space-y-6 p-6">
                  <div className="flex items-start justify-between gap-4">
                    <div className={`flex h-12 w-12 items-center justify-center rounded-xl bg-[#2d3449] font-display text-lg font-bold ${accent}`}>
                      {image.tag.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="flex flex-col items-end">
                      <span className="rounded-lg bg-[#00f5d4]/10 px-2 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-[#9fffee]">
                        Installed
                      </span>
                      <span className="mt-1 text-[10px] uppercase tracking-[0.14em] text-slate-500">
                        ID: {imageId}
                      </span>
                    </div>
                  </div>
                  <div>
                    <h3 className="font-display text-xl font-bold text-[#d7fff3]">{image.tag}</h3>
                    <p className="mt-1 break-all text-xs leading-6 text-slate-400">{image.image}</p>
                  </div>
                  <div className="grid grid-cols-2 gap-4 border-t border-white/8 pt-4">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">Containers</p>
                      <p className="font-display text-lg font-bold text-[#d7fff3]">{usageCount} in use</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">Size</p>
                      <p className="font-display text-lg font-bold text-[#d7fff3]">{formatSize(image.sizeBytes)}</p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4 border-t border-white/8 pt-4">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">Added</p>
                      <p className="text-sm font-semibold text-slate-200">{formatDate(image.createdAt)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">Status</p>
                      <p className="text-sm font-semibold text-slate-200">{usageCount ? "Protected" : "Removable"}</p>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <div className="flex flex-1 items-center justify-center rounded-xl bg-[#2d3449] px-4 py-2 text-[11px] font-bold uppercase tracking-[0.18em] text-slate-100">
                      Local Cache
                    </div>
                    <button
                      className="danger rounded-xl px-4 py-2 text-[11px] font-bold uppercase tracking-[0.18em] shadow-none"
                      onClick={() => void deleteImage(image.image)}
                      disabled={busy || usageCount > 0}
                    >
                      {busy ? "..." : "Delete"}
                    </button>
                  </div>
                </div>
              </article>
            );
            })}
          </div>
        ) : null}
        {!imagesLoading && !installedImages.length ? (
          <p className="empty-state">No OpenClaw images are installed locally yet.</p>
        ) : null}
        {!imagesLoading && installedImages.length ? (
          <p className="mt-4 rounded-[1.25rem] border border-white/8 bg-[#131b2e]/80 px-4 py-3 text-sm text-slate-400">
            Images already assigned to containers stay protected until they are no longer in use.
          </p>
        ) : null}
      </section>

      {(imageError || actionError) && <p className="error-banner">{actionError ?? imageError}</p>}
    </>
  );
}

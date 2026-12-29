export interface ServiceWorkerManifest {
  buildVersion: string;
  cachePrefix: string;
  allowedPaths: string[];
  networkFirstPaths: string[];
  maxCacheEntries: number;
  maxAssetBytes: number;
  maxTotalCacheBytes: number;
  offlineCsp: string;
  totalBytes: number;
}

export interface EmitServiceWorkerResult extends ServiceWorkerManifest {
  outPath: string;
  swBytes: number;
}

export function collectServiceWorkerManifest(
  distDir: string,
  templatePath?: string,
): ServiceWorkerManifest;
export function emitServiceWorker(distDir: string, templatePath?: string): EmitServiceWorkerResult;

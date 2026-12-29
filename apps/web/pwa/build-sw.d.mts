export interface ServiceWorkerManifest {
  buildVersion: string;
  allowedPaths: string[];
  networkFirstPaths: string[];
  totalBytes: number;
}

export interface EmitServiceWorkerResult extends ServiceWorkerManifest {
  outPath: string;
  swBytes: number;
}

export function collectServiceWorkerManifest(distDir: string): ServiceWorkerManifest;
export function emitServiceWorker(distDir: string, templatePath?: string): EmitServiceWorkerResult;

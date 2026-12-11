import { invoke } from '@tauri-apps/api/core';

export interface SdImportConfig {
  macBase: string | null;
  nasBase: string | null;
  onlyNew: boolean;
  deleteAfterBackup: boolean;
  pendingBackups: PendingBackup[];
}

export interface PendingBackup {
  macFolder: string;
  nasFolder: string;
  label: string;
}

export interface SdCard {
  path: string;
  name: string;
}

export interface SdCardScan {
  path: string;
  photoCount: number;
  totalBytes: number;
  newCount: number;
  newBytes: number;
  firstDate: number | null;
  lastDate: number | null;
}

export interface CardPhoto {
  path: string;
  name: string;
  size: number;
  modifiedMs: number | null;
  imported: boolean;
}

export type SdPhase = 'mac' | 'nas' | 'delete';

export interface SdProgress {
  phase: SdPhase;
  current: number;
  total: number;
  bytesDone: number;
  bytesTotal: number;
  file: string;
}

export interface ImportSummary {
  macFolder: string;
  nasFolder: string | null;
  found: number;
  skipped: number;
  copied: number;
  copiedBytes: number;
  backedUp: number;
  deleted: number;
  backupPending: boolean;
  nasUnavailable: boolean;
  cancelled: boolean;
  failures: { file: string; error: string }[];
}

export interface ImportRequest {
  cardPath: string;
  relativeFolder: string;
  macBase: string;
  nasBase: string | null;
  onlyNew: boolean;
  deleteAfterBackup: boolean;
  selectedPaths?: string[];
}

export const SD_PROGRESS_EVENT = 'sd-import-progress';

export const sdApi = {
  getConfig: () => invoke<SdImportConfig>('sd_import_get_config'),
  saveConfig: (config: SdImportConfig) => invoke<void>('sd_import_save_config', { config }),
  folderExists: (path: string) => invoke<boolean>('sd_import_folder_exists', { path }),
  listCards: () => invoke<SdCard[]>('sd_import_list_cards'),
  scanCard: (cardPath: string) => invoke<SdCardScan>('sd_import_scan_card', { cardPath }),
  listPhotos: (cardPath: string) => invoke<CardPhoto[]>('sd_import_list_photos', { cardPath }),
  thumbnail: (path: string) => invoke<ArrayBuffer>('sd_import_thumbnail', { path }),
  start: (request: ImportRequest) => invoke<ImportSummary>('sd_import_start', { request }),
  resumeBackup: (backup: PendingBackup) => invoke<ImportSummary>('sd_import_resume_backup', { backup }),
  cancel: () => invoke<void>('sd_import_cancel'),
  eject: (cardPath: string) => invoke<void>('sd_import_eject', { cardPath }),
};

export const formatBytes = (bytes: number, locale?: string) => {
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  const enUnits = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let i = 0;
  while (value >= 1000 && i < units.length - 1) {
    value /= 1000;
    i++;
  }
  const digits = i === 0 || value >= 100 ? 0 : 1;
  const formatted = value.toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: digits });
  return `${formatted} ${(locale?.startsWith('fr') ? units : enUnits)[i]}`;
};

export const formatDuration = (seconds: number, locale?: string) => {
  const fr = locale?.startsWith('fr');
  if (!isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return fr ? `${Math.ceil(seconds)} s` : `${Math.ceil(seconds)}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return fr ? `${minutes} min` : `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h} h ${m.toString().padStart(2, '0')}`;
};

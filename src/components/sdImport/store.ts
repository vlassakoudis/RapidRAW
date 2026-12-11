import { useEffect } from 'react';
import { create } from 'zustand';
import { homeDir, join } from '@tauri-apps/api/path';
import { sdApi, SdCard, SdCardScan, SdImportConfig } from './api';

interface SdImportState {
  isOpen: boolean;
  config: SdImportConfig | null;
  cards: SdCard[];
  scans: Record<string, SdCardScan | undefined>;
  open(): void;
  close(): void;
  loadConfig(): Promise<SdImportConfig>;
  updateConfig(patch: Partial<SdImportConfig>): Promise<void>;
  refreshCards(): Promise<void>;
  rescan(cardPath: string): Promise<void>;
}

const sameCards = (a: SdCard[], b: SdCard[]) => a.length === b.length && a.every((card, i) => card.path === b[i].path);

export const useSdImportStore = create<SdImportState>((set, get) => ({
  isOpen: false,
  config: null,
  cards: [],
  scans: {},

  open: () => {
    set({ isOpen: true });
    get().loadConfig();
    get().refreshCards();
  },
  close: () => set({ isOpen: false }),

  loadConfig: async () => {
    const config = await sdApi.getConfig();
    if (!config.macBase) {
      config.macBase = await join(await homeDir(), 'Pictures', 'RapidRAW');
    }
    set({ config });
    return config;
  },

  updateConfig: async (patch) => {
    const current = get().config ?? (await get().loadConfig());
    const config = { ...current, ...patch };
    set({ config });
    await sdApi.saveConfig(config);
  },

  refreshCards: async () => {
    let cards: SdCard[];
    try {
      cards = await sdApi.listCards();
    } catch {
      return;
    }
    if (!sameCards(cards, get().cards)) {
      set({ cards });
    }
    for (const card of cards) {
      if (!(card.path in get().scans)) {
        get().rescan(card.path);
      }
    }
  },

  rescan: async (cardPath) => {
    set((s) => ({ scans: { ...s.scans, [cardPath]: undefined } }));
    try {
      const scan = await sdApi.scanCard(cardPath);
      set((s) => ({ scans: { ...s.scans, [cardPath]: scan } }));
    } catch {
      set((s) => {
        const scans = { ...s.scans };
        delete scans[cardPath];
        return { scans };
      });
    }
  },
}));

// One shared poll, however many components watch the cards.
let watchers = 0;
let timer: ReturnType<typeof setInterval> | null = null;

export function useSdCardWatcher() {
  useEffect(() => {
    watchers++;
    const { refreshCards, config, loadConfig } = useSdImportStore.getState();
    if (!config) loadConfig().catch(() => {});
    if (!timer) {
      refreshCards();
      timer = setInterval(() => useSdImportStore.getState().refreshCards(), 2000);
    }
    return () => {
      watchers--;
      if (watchers === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
}

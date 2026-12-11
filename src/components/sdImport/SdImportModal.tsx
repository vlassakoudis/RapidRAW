import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { listen } from '@tauri-apps/api/event';
import { homeDir } from '@tauri-apps/api/path';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { toast } from 'react-toastify';
import {
  Check,
  CircleAlert,
  CircleCheck,
  Clock,
  Eject,
  FolderOpen,
  Laptop,
  Loader2,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import Button from '../ui/Button';
import Text from '../ui/Text';
import { TextVariants } from '../../types/typography';
import { useModalGate } from '../../store/useUIStore';
import {
  CardPhoto,
  formatBytes,
  formatDuration,
  ImportSummary,
  PendingBackup,
  sdApi,
  SD_PROGRESS_EVENT,
  SdPhase,
  SdProgress,
} from './api';
import { SdT, useSdT } from './i18n';
import { SdCardIcon } from './SdImportButtons';
import PhotoGrid from './PhotoGrid';
import { clearThumbnails } from './thumbnails';
import { useSdCardWatcher, useSdImportStore } from './store';

type View = 'setup' | 'running' | 'result';
type RunKind = 'import' | 'backup';

interface SdImportModalProps {
  /** Opens `folder` in the library, adding `root` as a library folder when needed. */
  onOpenSession(root: string, folder: string): Promise<void>;
}

const todayIso = () => {
  const d = new Date();
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const cleanName = (name: string) =>
  name
    .replace(/[/\\:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .trim();

const PHASE_LABEL: Record<SdPhase, string> = { mac: 'phaseMac', nas: 'phaseNas', delete: 'phaseDelete' };
const PHASE_ICON: Record<SdPhase, typeof Laptop> = { mac: Laptop, nas: Server, delete: Trash2 };

export default function SdImportModal({ onOpenSession }: SdImportModalProps) {
  const { t, locale } = useSdT();
  const isOpen = useSdImportStore((s) => s.isOpen);
  const close = useSdImportStore((s) => s.close);

  const [view, setView] = useState<View>('setup');
  const [isMounted, setIsMounted] = useState(false);
  const [show, setShow] = useState(false);

  // Fade in/out like the other modals of the app.
  useEffect(() => {
    if (isOpen) {
      setIsMounted(true);
      const timer = setTimeout(() => setShow(true), 10);
      return () => clearTimeout(timer);
    }
    setShow(false);
    const timer = setTimeout(() => {
      setIsMounted(false);
      setView('setup');
    }, 300);
    return () => clearTimeout(timer);
  }, [isOpen]);

  const requestClose = useCallback(() => {
    if (view !== 'running') close();
  }, [view, close]);
  useModalGate(isOpen, requestClose);

  if (!isMounted) return null;

  return (
    <div
      aria-modal="true"
      role="dialog"
      className={`fixed inset-0 flex items-center justify-center z-50 bg-black/30 backdrop-blur-xs transition-opacity duration-300 ease-in-out ${
        show ? 'opacity-100' : 'opacity-0'
      }`}
      onClick={requestClose}
    >
      <div
        className={`bg-surface rounded-lg shadow-xl w-[calc(100%-4rem)] flex flex-col overflow-hidden transform transition-all duration-300 ease-out ${
          view === 'setup' ? 'max-w-6xl h-[85vh]' : 'max-w-xl max-h-[90vh]'
        } ${show ? 'scale-100 opacity-100 translate-y-0' : 'scale-95 opacity-0 -translate-y-4'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <ModalBody view={view} setView={setView} onOpenSession={onOpenSession} t={t} locale={locale} />
      </div>
    </div>
  );
}

interface BodyProps extends SdImportModalProps {
  view: View;
  setView(view: View): void;
  t: SdT;
  locale: string;
}

function ModalBody({ view, setView, onOpenSession, t, locale }: BodyProps) {
  useSdCardWatcher();
  const close = useSdImportStore((s) => s.close);
  const config = useSdImportStore((s) => s.config);
  const updateConfig = useSdImportStore((s) => s.updateConfig);
  const loadConfig = useSdImportStore((s) => s.loadConfig);
  const cards = useSdImportStore((s) => s.cards);
  const scans = useSdImportStore((s) => s.scans);
  const rescan = useSdImportStore((s) => s.rescan);
  const refreshCards = useSdImportStore((s) => s.refreshCards);

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [date, setDate] = useState(todayIso);
  const [name, setName] = useState('');
  const [home, setHome] = useState('');
  const [macExists, setMacExists] = useState(false);
  const [nasExists, setNasExists] = useState(false);

  const [runKind, setRunKind] = useState<RunKind>('import');
  const [phases, setPhases] = useState<SdPhase[]>([]);
  const [progress, setProgress] = useState<Partial<Record<SdPhase, SdProgress>>>({});
  const phaseStart = useRef<Partial<Record<SdPhase, number>>>({});
  const [stopping, setStopping] = useState(false);
  const [result, setResult] = useState<ImportSummary | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [runCardPath, setRunCardPath] = useState<string | null>(null);

  useEffect(() => {
    homeDir().then((h) => setHome(h.replace(/\/$/, '')));
    return () => clearThumbnails();
  }, []);

  // Keep a valid card selected as cards come and go.
  const card = cards.find((c) => c.path === selectedPath) ?? cards[0] ?? null;
  const cardPath = card?.path ?? null;

  // Photos of the selected card. New ones are pre-selected (or all, if "only new" is off).
  const [photos, setPhotos] = useState<CardPhoto[] | undefined>();
  const [selection, setSelection] = useState<Set<string>>(new Set());
  useEffect(() => {
    setPhotos(undefined);
    setSelection(new Set());
    if (!cardPath) return;
    let alive = true;
    sdApi
      .listPhotos(cardPath)
      .then((list) => {
        if (!alive) return;
        const onlyNewDefault = useSdImportStore.getState().config?.onlyNew ?? true;
        setPhotos(list);
        setSelection(new Set(list.filter((p) => !onlyNewDefault || !p.imported).map((p) => p.path)));
      })
      .catch(() => alive && setPhotos([]));
    return () => {
      alive = false;
    };
  }, [cardPath]);

  const macBase = config?.macBase ?? '';
  const nasBase = config?.nasBase ?? '';

  // Folder status, rechecked regularly: the NAS can be mounted while the window is open.
  useEffect(() => {
    if (view !== 'setup') return;
    let alive = true;
    const check = async () => {
      const [mac, nas] = await Promise.all([
        macBase ? sdApi.folderExists(macBase) : false,
        nasBase ? sdApi.folderExists(nasBase) : false,
      ]);
      if (alive) {
        setMacExists(mac);
        setNasExists(nas);
      }
    };
    check();
    const timer = setInterval(check, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [macBase, nasBase, view]);

  const year = date.slice(0, 4) || new Date().getFullYear().toString();
  const folderName = cleanName(name) ? `${date} ${cleanName(name)}` : date;
  const relativeFolder = `${year}/${folderName}`;

  const deleteAfter = config?.deleteAfterBackup ?? true;
  const nasUsable = !!nasBase && nasExists;
  const willDelete = deleteAfter && nasUsable;
  const toImport = selection.size;
  const canImport = !!card && !!photos && toImport > 0 && !!macBase && /^\d{4}-\d{2}-\d{2}$/.test(date);

  const shortPath = (p: string) => (home && p.startsWith(home) ? `~${p.slice(home.length)}` : p);

  const chooseFolder = async (which: 'macBase' | 'nasBase') => {
    const current = which === 'macBase' ? macBase : nasBase;
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: t(which === 'macBase' ? 'chooseMacTitle' : 'chooseNasTitle'),
      defaultPath: current || (which === 'nasBase' ? '/Volumes' : home || undefined),
    });
    if (typeof selected === 'string') {
      await updateConfig({ [which]: selected });
    }
  };

  // ---- Running ------------------------------------------------------------

  const run = async (kind: RunKind, plannedPhases: SdPhase[], task: () => Promise<ImportSummary>) => {
    setRunKind(kind);
    setPhases(plannedPhases);
    setProgress({});
    phaseStart.current = {};
    setStopping(false);
    setResult(null);
    setRunError(null);
    setView('running');

    const unlisten = await listen<SdProgress>(SD_PROGRESS_EVENT, (event) => {
      const p = event.payload;
      if (!phaseStart.current[p.phase]) phaseStart.current[p.phase] = Date.now();
      setProgress((prev) => ({ ...prev, [p.phase]: p }));
    });
    try {
      setResult(await task());
    } catch (err) {
      setRunError(String(err));
    } finally {
      unlisten();
      setView('result');
      loadConfig().catch(() => {});
    }
  };

  const startImport = () => {
    if (!card || !config) return;
    setRunCardPath(card.path);
    const planned: SdPhase[] = ['mac'];
    if (nasBase) planned.push('nas');
    if (willDelete) planned.push('delete');
    run('import', planned, async () => {
      const summary = await sdApi.start({
        cardPath: card.path,
        relativeFolder,
        macBase,
        nasBase: nasBase || null,
        onlyNew: false,
        deleteAfterBackup: willDelete,
        selectedPaths: Array.from(selection),
      });
      rescan(card.path);
      return summary;
    });
  };

  const resumeBackup = (backup: PendingBackup) => {
    setRunCardPath(null);
    run('backup', ['nas'], () => sdApi.resumeBackup(backup));
  };

  const stop = () => {
    setStopping(true);
    sdApi.cancel();
  };

  const eject = async () => {
    if (!runCardPath) return;
    try {
      await sdApi.eject(runCardPath);
      toast.success(t('ejected'));
      await refreshCards();
    } catch (err) {
      toast.error(t('ejectFailed', { error: String(err) }));
    }
  };

  const openSession = async () => {
    if (!result) return;
    close();
    await onOpenSession(macBase, result.macFolder);
  };

  // ---- Render -------------------------------------------------------------

  if (view === 'running') {
    return (
      <>
        <Header t={t} />
        <div className="px-6 pb-2 space-y-5">
          {phases.map((phase, i) => {
            const p = progress[phase];
            const laterStarted = phases.slice(i + 1).some((later) => progress[later]);
            const state: PhaseState = !p
              ? 'waiting'
              : laterStarted || (p.total > 0 && p.current >= p.total) || p.total === 0
                ? 'done'
                : 'active';
            return (
              <PhaseRow
                key={phase}
                phase={phase}
                state={state}
                progress={p}
                startedAt={phaseStart.current[phase]}
                t={t}
                locale={locale}
              />
            );
          })}
        </div>
        <Footer>
          <button
            className="px-4 py-2 rounded-md text-text-secondary hover:bg-bg-primary transition-colors disabled:opacity-50"
            onClick={stop}
            disabled={stopping}
          >
            {stopping ? t('stopping') : t('stop')}
          </button>
        </Footer>
      </>
    );
  }

  if (view === 'result') {
    return (
      <ResultView
        kind={runKind}
        result={result}
        error={runError}
        canEject={!!runCardPath && cards.some((c) => c.path === runCardPath)}
        onEject={eject}
        onOpen={openSession}
        onClose={close}
        t={t}
        locale={locale}
      />
    );
  }

  const pending = config?.pendingBackups ?? [];

  return (
    <div className="flex h-full min-h-0">
      <div className="grow min-w-0 flex flex-col bg-bg-secondary/40 border-r border-border-color/30">
        {cards.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-8">
            <div className="h-16 w-16 rounded-2xl bg-bg-primary flex items-center justify-center text-text-secondary animate-pulse mb-4">
              <SdCardIcon size={30} />
            </div>
            <div className="text-base font-semibold text-text-primary">{t('waitingCard')}</div>
            <div className="text-sm text-text-secondary mt-1 max-w-xs">{t('waitingCardHint')}</div>
          </div>
        ) : (
          <PhotoGrid photos={photos} selected={selection} onChange={setSelection} t={t} locale={locale} />
        )}
      </div>

      <aside className="w-[380px] shrink-0 flex flex-col min-h-0">
        <Header t={t} onClose={close} />
        <div className="grow px-6 pb-2 space-y-6 overflow-y-auto custom-scrollbar">
          {pending.length > 0 && (
            <div className="rounded-lg border border-yellow-500/40 bg-yellow-500/10 p-3 space-y-2">
              <Text variant={TextVariants.label} className="text-yellow-400">
                {t('pendingTitle')}
              </Text>
              {pending.map((b) => (
                <div key={b.macFolder} className="flex items-center gap-3 text-sm">
                  <span className="grow truncate text-text-primary">{b.label}</span>
                  <button
                    className="shrink-0 px-3 py-1 rounded-md bg-surface text-text-primary text-xs font-semibold hover:bg-card-active transition-colors"
                    onClick={() => resumeBackup(b)}
                  >
                    {t('pendingResume')}
                  </button>
                </div>
              ))}
            </div>
          )}

          {cards.length > 0 && (
            <Section label={t('card')}>
              <div className="space-y-2">
                {cards.map((c) => {
                  const s = scans[c.path];
                  const selected = c.path === card?.path;
                  return (
                    <button
                      key={c.path}
                      onClick={() => setSelectedPath(c.path)}
                      className={`w-full flex items-center gap-3 rounded-lg p-2.5 text-left transition-colors border ${
                        selected
                          ? 'border-accent bg-accent/10'
                          : 'border-border-color/40 bg-bg-primary hover:border-border-color'
                      }`}
                    >
                      <div className="h-9 w-9 shrink-0 rounded-md bg-surface flex items-center justify-center text-accent">
                        <SdCardIcon size={18} />
                      </div>
                      <div className="grow min-w-0">
                        <div className="text-sm font-semibold text-text-primary truncate">{c.name}</div>
                        <div className="text-xs text-text-secondary mt-0.5 truncate">
                          {s ? (
                            <>
                              {t('cardStats', { count: s.photoCount, size: formatBytes(s.totalBytes, locale) })}
                              {s.firstDate && <> · {formatDateRange(s.firstDate, s.lastDate, locale)}</>}
                            </>
                          ) : (
                            t('scanning')
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </Section>
          )}

          <Section label={t('session')}>
            <div className="space-y-2">
              <input
                autoFocus
                type="text"
                value={name}
                placeholder={t('sessionPlaceholder')}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && canImport && startImport()}
                className="w-full bg-bg-primary border border-surface rounded-md p-2 text-sm text-text-primary focus:ring-accent focus:border-accent"
              />
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full bg-bg-primary border border-surface rounded-md p-2 text-sm text-text-primary focus:ring-accent focus:border-accent"
              />
            </div>
          </Section>

          <Section label={t('destinations')}>
            <div className="rounded-lg bg-bg-primary divide-y divide-border-color/30">
              <DestinationRow
                icon={Laptop}
                title={t('mac')}
                role={t('macRole')}
                path={macBase ? shortPath(macBase) : null}
                status={macBase ? (macExists ? 'ok' : 'new') : 'none'}
                onChoose={() => chooseFolder('macBase')}
                t={t}
              />
              <DestinationRow
                icon={Server}
                title={t('nas')}
                role={t('nasRole')}
                path={nasBase ? shortPath(nasBase) : null}
                status={nasBase ? (nasExists ? 'ok' : 'missing') : 'none'}
                onChoose={() => chooseFolder('nasBase')}
                t={t}
              />
            </div>
          </Section>

          <Section label={t('options')}>
            <Toggle
              label={t('deleteAfter')}
              hint={t('deleteAfterHint')}
              stateLabel={deleteAfter && nasBase ? t('on') : t('off')}
              checked={deleteAfter && !!nasBase}
              disabled={!nasBase}
              onChange={(v) => updateConfig({ deleteAfterBackup: v })}
            />
          </Section>

          {!nasBase ? (
            <Notice>{t('nasNotSetWarning')}</Notice>
          ) : (
            !nasExists && <Notice>{t('nasMissingWarning')}</Notice>
          )}
        </div>

        <Footer>
          <button
            className="px-4 py-2 rounded-md text-text-secondary hover:bg-bg-primary transition-colors"
            onClick={close}
          >
            {t('cancel')}
          </button>
          <Button
            className="grow px-4 py-2 rounded-md shadow-shiny font-semibold hover:bg-accent-hover transition-colors"
            onClick={startImport}
            disabled={!canImport}
          >
            {photos && toImport === 0 ? t('nothingSelected') : t('importCount', { count: toImport })}
          </Button>
        </Footer>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Header({ t, onClose }: { t: BodyProps['t']; onClose?(): void }) {
  return (
    <div className="flex items-start gap-4 p-6 pb-5">
      <div className="h-10 w-10 shrink-0 rounded-lg bg-accent/15 text-accent flex items-center justify-center">
        <SdCardIcon size={22} />
      </div>
      <div className="grow">
        <Text variant={TextVariants.title}>{t('title')}</Text>
        <Text variant={TextVariants.small} className="mt-0.5">
          {t('subtitle')}
        </Text>
      </div>
      {onClose && (
        <button
          onClick={onClose}
          className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-primary transition-colors"
          aria-label={t('close')}
        >
          <X size={18} />
        </button>
      )}
    </div>
  );
}

function Footer({ children }: { children: ReactNode }) {
  return <div className="flex justify-end items-center gap-3 p-6 pt-5">{children}</div>;
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary mb-2">{label}</div>
      {children}
    </div>
  );
}

/** On/off switch that reads at a glance: green when on, grey when off. */
function Toggle({
  label,
  hint,
  stateLabel,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  stateLabel: string;
  checked: boolean;
  disabled?: boolean;
  onChange(value: boolean): void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`w-full text-left rounded-lg border p-3 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
        checked ? 'border-green-500/50 bg-green-500/10' : 'border-border-color/40 bg-bg-primary'
      }`}
    >
      <div className="flex items-center gap-3">
        <span className="grow text-sm font-semibold text-text-primary">{label}</span>
        <span className={`text-xs font-semibold ${checked ? 'text-green-400' : 'text-text-secondary'}`}>
          {stateLabel}
        </span>
        <span
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200 ${
            checked ? 'bg-green-500' : 'bg-neutral-600'
          }`}
        >
          <span
            className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 ${
              checked ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </span>
      </div>
      <div className="mt-1.5 text-xs leading-relaxed text-text-secondary">{hint}</div>
    </button>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-2 rounded-lg bg-yellow-500/10 border border-yellow-500/30 p-3 text-xs text-yellow-300">
      <CircleAlert size={16} className="shrink-0 mt-px" />
      <span>{children}</span>
    </div>
  );
}

type DestStatus = 'ok' | 'new' | 'missing' | 'none';

function DestinationRow({
  icon: Icon,
  title,
  role,
  path,
  status,
  onChoose,
  t,
}: {
  icon: typeof Laptop;
  title: string;
  role: string;
  path: string | null;
  status: DestStatus;
  onChoose(): void;
  t: BodyProps['t'];
}) {
  const dot: Record<DestStatus, string> = {
    ok: 'bg-green-400',
    new: 'bg-green-400',
    missing: 'bg-red-400',
    none: 'bg-text-secondary/40',
  };
  const statusText: Record<DestStatus, string> = {
    ok: t('available'),
    new: t('available'),
    missing: t('unavailable'),
    none: t('notConfigured'),
  };
  return (
    <div className="p-3">
      <div className="flex items-center gap-2">
        <div className="h-7 w-7 shrink-0 rounded-md bg-surface flex items-center justify-center text-text-primary">
          <Icon size={15} />
        </div>
        <span className="text-sm font-semibold text-text-primary">{title}</span>
        <span className="text-xs text-text-secondary">{role}</span>
        <span className="ml-auto flex items-center gap-1.5 text-xs text-text-secondary">
          <span className={`h-2 w-2 rounded-full ${dot[status]}`} />
          {statusText[status]}
        </span>
      </div>
      <div className="mt-2 flex items-end gap-2">
        <div
          className="grow min-w-0 text-xs leading-relaxed text-text-primary [overflow-wrap:anywhere]"
          title={path ?? undefined}
        >
          {path ?? '—'}
        </div>
        <button
          onClick={onChoose}
          className="shrink-0 px-2.5 py-1 rounded-md bg-surface text-text-primary text-xs font-semibold hover:bg-card-active transition-colors"
        >
          {path ? t('change') : t('choose')}
        </button>
      </div>
    </div>
  );
}

type PhaseState = 'waiting' | 'active' | 'done';

function PhaseRow({
  phase,
  state,
  progress,
  startedAt,
  t,
  locale,
}: {
  phase: SdPhase;
  state: PhaseState;
  progress?: SdProgress;
  startedAt?: number;
  t: BodyProps['t'];
  locale: string;
}) {
  const Icon = PHASE_ICON[phase];
  const ratio =
    progress && progress.bytesTotal > 0 ? progress.bytesDone / progress.bytesTotal : state === 'done' ? 1 : 0;

  const meta = useMemo(() => {
    if (!progress || state === 'waiting') return t('waiting');
    if (state === 'done') return `${t('done')} · ${progress.total}`;
    const parts = [`${progress.current} / ${progress.total}`];
    if (phase !== 'delete') {
      parts.push(`${formatBytes(progress.bytesDone, locale)} / ${formatBytes(progress.bytesTotal, locale)}`);
      const elapsed = startedAt ? (Date.now() - startedAt) / 1000 : 0;
      if (elapsed > 2 && progress.bytesDone > 0) {
        const speed = progress.bytesDone / elapsed;
        parts.push(`${formatBytes(speed, locale)}/s`);
        const eta = formatDuration((progress.bytesTotal - progress.bytesDone) / speed, locale);
        if (eta) parts.push(t('remaining', { time: eta }));
      }
    }
    return parts.join(' · ');
  }, [progress, state, phase, startedAt, t, locale]);

  return (
    <div className={state === 'waiting' ? 'opacity-50' : ''}>
      <div className="flex items-center gap-3 mb-2">
        <div className="h-8 w-8 shrink-0 rounded-md bg-bg-primary flex items-center justify-center text-text-primary">
          <Icon size={16} />
        </div>
        <span className="grow text-sm font-semibold text-text-primary">{t(PHASE_LABEL[phase])}</span>
        {state === 'active' && <Loader2 size={16} className="animate-spin text-accent" />}
        {state === 'done' && <Check size={16} className="text-green-400" />}
        {state === 'waiting' && <Clock size={16} className="text-text-secondary" />}
      </div>
      <div className="h-1.5 rounded-full bg-bg-primary overflow-hidden">
        <div
          className={`h-full rounded-full transition-[width] duration-300 ease-out ${
            state === 'done' ? 'bg-green-400' : 'bg-accent'
          }`}
          style={{ width: `${Math.min(100, ratio * 100)}%` }}
        />
      </div>
      <div className="flex justify-between gap-4 mt-1.5 text-xs text-text-secondary">
        <span className="truncate">{meta}</span>
        {state === 'active' && progress?.file && <span className="truncate shrink-0 max-w-[40%]">{progress.file}</span>}
      </div>
    </div>
  );
}

function ResultView({
  kind,
  result,
  error,
  canEject,
  onEject,
  onOpen,
  onClose,
  t,
  locale,
}: {
  kind: RunKind;
  result: ImportSummary | null;
  error: string | null;
  canEject: boolean;
  onEject(): void;
  onOpen(): void;
  onClose(): void;
  t: BodyProps['t'];
  locale: string;
}) {
  const failures = result?.failures ?? [];
  const warn = !!error || failures.length > 0 || !!result?.backupPending;
  const title = result?.cancelled
    ? t('resultTitleCancelled')
    : kind === 'backup'
      ? t('backupDoneTitle')
      : warn
        ? t('resultTitleWarn')
        : t('resultTitle');

  const lines: { ok: boolean; text: string }[] = [];
  if (result && kind === 'import') {
    if (result.copied === 0 && failures.length === 0) lines.push({ ok: true, text: t('resultNothing') });
    if (result.copied > 0)
      lines.push({
        ok: true,
        text: t('resultCopied', { count: result.copied, size: formatBytes(result.copiedBytes, locale) }),
      });
    if (result.backedUp > 0) lines.push({ ok: true, text: t('resultBackedUp', { count: result.backedUp }) });
    if (result.deleted > 0) lines.push({ ok: true, text: t('resultDeleted', { count: result.deleted }) });
    if (result.skipped > 0) lines.push({ ok: true, text: t('resultSkipped', { count: result.skipped }) });
    if (result.backupPending) lines.push({ ok: false, text: t('resultBackupPending') });
  }
  if (result && kind === 'backup') {
    lines.push(
      result.nasUnavailable
        ? { ok: false, text: t('backupStillPending') }
        : { ok: true, text: t('backupDone', { count: result.backedUp }) },
    );
  }
  if (error) lines.push({ ok: false, text: t('error', { error }) });

  return (
    <>
      <div className="flex flex-col items-center text-center px-6 pt-8 pb-2">
        <div
          className={`h-14 w-14 rounded-full flex items-center justify-center mb-4 ${
            warn ? 'bg-yellow-500/15 text-yellow-400' : 'bg-green-400/15 text-green-400'
          }`}
        >
          {warn ? <CircleAlert size={28} /> : <CircleCheck size={28} />}
        </div>
        <Text variant={TextVariants.title}>{title}</Text>
      </div>

      <div className="px-6 py-4 space-y-2 overflow-y-auto custom-scrollbar">
        {lines.map((line, i) => (
          <div key={i} className="flex gap-2 text-sm text-text-primary">
            {line.ok ? (
              <Check size={16} className="shrink-0 mt-0.5 text-green-400" />
            ) : (
              <CircleAlert size={16} className="shrink-0 mt-0.5 text-yellow-400" />
            )}
            <span>{line.text}</span>
          </div>
        ))}
        {failures.length > 0 && (
          <details className="rounded-lg bg-bg-primary p-3 text-xs">
            <summary className="cursor-pointer text-red-400 font-semibold">
              {t('failures', { count: failures.length })}
            </summary>
            <ul className="mt-2 space-y-1 text-text-secondary max-h-40 overflow-y-auto custom-scrollbar">
              {failures.map((f, i) => (
                <li key={i}>
                  <span className="text-text-primary">{f.file}</span> — {f.error}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <Footer>
        {canEject && (
          <button
            className="mr-auto flex items-center gap-2 px-3 py-2 rounded-md text-text-secondary hover:bg-bg-primary transition-colors"
            onClick={onEject}
          >
            <Eject size={16} /> {t('eject')}
          </button>
        )}
        <button
          className="px-4 py-2 rounded-md text-text-secondary hover:bg-bg-primary transition-colors"
          onClick={onClose}
        >
          {t('close')}
        </button>
        {result && result.copied + result.backedUp > 0 && (
          <Button
            className="px-4 py-2 rounded-md shadow-shiny font-semibold hover:bg-accent-hover transition-colors"
            onClick={onOpen}
          >
            <FolderOpen size={16} /> {t('openSession')}
          </Button>
        )}
      </Footer>
    </>
  );
}

function formatDateRange(first: number, last: number | null, locale: string) {
  const fmt = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  const a = fmt.format(new Date(first));
  const b = last ? fmt.format(new Date(last)) : a;
  return a === b ? a : `${a} – ${b}`;
}

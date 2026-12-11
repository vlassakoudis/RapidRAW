import Button from '../ui/Button';
import { useSdT } from './i18n';
import { useSdCardWatcher, useSdImportStore } from './store';

// lucide-react has no SD card icon: same stroke style, drawn here.
export function SdCardIcon({ size = 20, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M9 2h9a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7z" />
      <path d="M10 6v3M13 6v3M16 6v3" />
    </svg>
  );
}

/** Button for the welcome screen, under "Continue session". */
export function SdImportHomeButton() {
  const { t } = useSdT();
  useSdCardWatcher();
  const open = useSdImportStore((s) => s.open);
  const card = useSdImportStore((s) => s.cards[0]);
  const scan = useSdImportStore((s) => (card ? s.scans[card.path] : undefined));
  const pending = useSdImportStore((s) => s.config?.pendingBackups.length ?? 0);

  return (
    <div className="flex flex-col gap-2">
      <Button
        className="rounded-md h-11 w-full flex items-center shadow-md bg-surface text-text-primary transition-transform duration-200 hover:scale-[1.01] active:scale-[.98]"
        onClick={open}
        size="lg"
      >
        <SdCardIcon size={20} className="mr-2" />
        <span className="grow text-left">{t('homeButton')}</span>
        {card && (
          <span className="flex items-center gap-1.5 text-xs font-medium text-text-secondary">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-60 animate-ping" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-green-400" />
            </span>
            {scan ? scan.newCount : '…'}
          </span>
        )}
      </Button>
      {card && (
        <span className="text-xs text-text-secondary pl-1 -mt-1 truncate">
          {t('cardDetected', { name: card.name })}
        </span>
      )}
      {pending > 0 && (
        <button className="self-start text-xs text-yellow-400 hover:underline pl-1" onClick={open}>
          {t('pendingPill', { count: pending })}
        </button>
      )}
    </div>
  );
}

/** Icon button for the library toolbar, next to the home button. */
export function SdImportLibraryButton() {
  const { t } = useSdT();
  useSdCardWatcher();
  const open = useSdImportStore((s) => s.open);
  const hasCard = useSdImportStore((s) => s.cards.length > 0);

  return (
    <Button
      className="relative h-12 w-12 bg-transparent text-text-primary shadow-none p-0 flex items-center justify-center"
      onClick={open}
      data-tooltip={t('libraryTooltip')}
    >
      <SdCardIcon size={20} />
      {hasCard && <span className="absolute top-2.5 right-2.5 h-2 w-2 rounded-full bg-green-400" />}
    </Button>
  );
}

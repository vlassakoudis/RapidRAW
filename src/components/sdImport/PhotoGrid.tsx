import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ImageOff, Loader2 } from 'lucide-react';
import { CardPhoto, formatBytes } from './api';
import { SdT } from './i18n';
import { useThumbnail } from './thumbnails';

interface PhotoGridProps {
  photos: CardPhoto[] | undefined;
  selected: Set<string>;
  onChange(selected: Set<string>): void;
  t: SdT;
  locale: string;
}

const dayKey = (ms: number | null) => {
  if (!ms) return 'unknown';
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

export default function PhotoGrid({ photos, selected, onChange, t, locale }: PhotoGridProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastClicked = useRef<number | null>(null);

  const groups = useMemo(() => {
    const result: { key: string; label: string; items: { photo: CardPhoto; index: number }[] }[] = [];
    const fmt = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    (photos ?? []).forEach((photo, index) => {
      const key = dayKey(photo.modifiedMs);
      let group = result[result.length - 1];
      if (!group || group.key !== key) {
        const label = photo.modifiedMs ? fmt.format(new Date(photo.modifiedMs)) : t('unknownDate');
        group = { key, label: label.charAt(0).toUpperCase() + label.slice(1), items: [] };
        result.push(group);
      }
      group.items.push({ photo, index });
    });
    return result;
  }, [photos, locale, t]);

  if (!photos) {
    return (
      <div className="h-full flex items-center justify-center text-text-secondary">
        <Loader2 className="animate-spin" size={24} />
      </div>
    );
  }

  const all = photos;
  const selectedBytes = all.reduce((sum, p) => (selected.has(p.path) ? sum + p.size : sum), 0);
  const newOnes = all.filter((p) => !p.imported);

  const toggle = (index: number, shift: boolean) => {
    const photo = all[index];
    const next = new Set(selected);
    const select = !selected.has(photo.path);
    const from = shift && lastClicked.current !== null ? Math.min(lastClicked.current, index) : index;
    const to = shift && lastClicked.current !== null ? Math.max(lastClicked.current, index) : index;
    for (let i = from; i <= to; i++) {
      if (select) next.add(all[i].path);
      else next.delete(all[i].path);
    }
    lastClicked.current = index;
    onChange(next);
  };

  const toggleGroup = (items: { photo: CardPhoto }[]) => {
    const next = new Set(selected);
    const allSelected = items.every(({ photo }) => selected.has(photo.path));
    items.forEach(({ photo }) => (allSelected ? next.delete(photo.path) : next.add(photo.path)));
    onChange(next);
  };

  const quick = [
    { label: t('selectAll'), paths: all.map((p) => p.path) },
    { label: t('selectNew'), paths: newOnes.map((p) => p.path) },
    { label: t('selectNone'), paths: [] },
  ];

  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="flex items-center gap-3 px-5 py-3 border-b border-border-color/30">
        <div className="grow text-sm text-text-primary">
          <span className="font-semibold">{t('selectedCount', { count: selected.size, total: all.length })}</span>
          <span className="text-text-secondary"> · {formatBytes(selectedBytes, locale)}</span>
        </div>
        <div className="flex items-center bg-bg-primary rounded-md p-0.5">
          {quick.map((q) => (
            <button
              key={q.label}
              onClick={() => onChange(new Set(q.paths))}
              className="px-2.5 py-1 rounded text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-surface transition-colors"
            >
              {q.label}
            </button>
          ))}
        </div>
      </div>

      <div ref={scrollRef} className="grow overflow-y-auto custom-scrollbar px-5 pb-5">
        {all.length === 0 && (
          <div className="h-full flex items-center justify-center text-sm text-text-secondary">{t('noPhotos')}</div>
        )}
        {groups.map((group) => {
          const count = group.items.filter(({ photo }) => selected.has(photo.path)).length;
          const allSelected = count === group.items.length;
          return (
            <section key={group.key}>
              <div className="sticky top-0 z-20 flex items-center gap-2 pt-4 pb-3 bg-surface shadow-[0_6px_6px_-6px_rgba(0,0,0,0.4)]">
                <button
                  onClick={() => toggleGroup(group.items)}
                  className="flex items-center gap-2 text-sm font-semibold text-text-primary"
                >
                  <SelectDot state={allSelected ? 'on' : count > 0 ? 'some' : 'off'} />
                  {group.label}
                </button>
                <span className="text-xs text-text-secondary">
                  {count} / {group.items.length}
                </span>
              </div>
              <div className="grid gap-2 pt-1 pb-2 grid-cols-[repeat(auto-fill,minmax(140px,1fr))]">
                {group.items.map(({ photo, index }) => (
                  <Tile
                    key={photo.path}
                    photo={photo}
                    index={index}
                    selected={selected.has(photo.path)}
                    onToggle={toggle}
                    root={scrollRef}
                    importedLabel={t('imported')}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function SelectDot({ state }: { state: 'on' | 'off' | 'some' }) {
  return (
    <span
      className={`h-[18px] w-[18px] shrink-0 rounded-full flex items-center justify-center border transition-colors ${
        state === 'off' ? 'border-text-secondary/60 bg-black/20' : 'border-accent bg-accent text-button-text'
      }`}
    >
      {state === 'on' && <Check size={12} strokeWidth={3} />}
      {state === 'some' && <span className="h-0.5 w-2 rounded bg-current" />}
    </span>
  );
}

interface TileProps {
  photo: CardPhoto;
  index: number;
  selected: boolean;
  onToggle(index: number, shift: boolean): void;
  root: React.RefObject<HTMLDivElement | null>;
  importedLabel: string;
}

const Tile = memo(function Tile({ photo, index, selected, onToggle, root, importedLabel }: TileProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const { url, failed } = useThumbnail(photo.path, visible);
  const ext = photo.name.split('.').pop()?.toUpperCase();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), {
      root: root.current,
      rootMargin: '400px 0px',
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [root]);

  return (
    <button
      ref={ref}
      onClick={(e) => onToggle(index, e.shiftKey)}
      title={photo.name}
      className={`group relative aspect-[3/2] rounded-md overflow-hidden bg-bg-primary outline-none transition-shadow ${
        selected ? 'ring-2 ring-inset ring-accent' : 'ring-1 ring-inset ring-border-color/20 hover:ring-border-color/60'
      }`}
    >
      {url ? (
        <img
          src={url}
          alt=""
          draggable={false}
          className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-200 ${
            selected ? 'opacity-100' : 'opacity-35 group-hover:opacity-60'
          }`}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center text-text-secondary/50">
          {failed ? <ImageOff size={20} /> : <div className="h-full w-full animate-pulse bg-surface/40" />}
        </div>
      )}
      <span className="absolute top-1.5 left-1.5 z-10">
        <SelectDot state={selected ? 'on' : 'off'} />
      </span>
      {photo.imported && (
        <span className="absolute top-1.5 right-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-black/60 text-white/80">
          {importedLabel}
        </span>
      )}
      <span className="absolute bottom-0 inset-x-0 flex items-center justify-between gap-1 px-1.5 py-1 bg-gradient-to-t from-black/70 to-transparent text-[10px] text-white/90 opacity-0 group-hover:opacity-100 transition-opacity">
        <span className="truncate">{photo.name}</span>
        <span className="shrink-0 font-semibold">{ext}</span>
      </span>
    </button>
  );
});

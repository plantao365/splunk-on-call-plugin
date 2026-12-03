import type { KeyboardEvent } from 'react';

export interface TabDef<T extends string> {
  id: T;
  label: string;
}

/** Barra de abas com teclado (setas, Home, End); o painel é de quem usa. */
export function Tabs<T extends string>({
  label,
  tabs,
  active,
  onSelect,
  panelId,
}: {
  label: string;
  tabs: TabDef<T>[];
  active: T;
  onSelect(id: T): void;
  panelId: string;
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    const next =
      e.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : e.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
      : e.key === 'Home' ? 0
      : e.key === 'End' ? last
      : null;
    if (next === null) return;
    e.preventDefault();
    onSelect(tabs[next]!.id);
    document.getElementById(`${panelId}-tab-${tabs[next]!.id}`)?.focus();
  };

  return (
    <div className="splunk-tabs" role="tablist" aria-label={label}>
      {tabs.map((t, i) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          id={`${panelId}-tab-${t.id}`}
          className="splunk-tab"
          aria-selected={active === t.id}
          aria-controls={panelId}
          tabIndex={active === t.id ? 0 : -1}
          onClick={() => onSelect(t.id)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

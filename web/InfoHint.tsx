import { useEffect, useRef, type ReactNode } from 'react';

/** Botão ⓘ ao lado de um rótulo; abre um modal informativo no padrão dos diálogos do app. */
export function InfoHint({
  label,
  title,
  text,
  open,
  onOpen,
  onClose,
  children,
}: {
  label: string;
  title: string;
  /** Texto visível ao lado do ícone (padrão: só o ícone). */
  text?: string;
  open: boolean;
  onOpen(): void;
  onClose(): void;
  children: ReactNode;
}) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) close.current?.focus();
  }, [open]);
  return (
    <>
      <button type="button" className={text ? "splunk-info-btn splunk-info-btn--text" : "splunk-info-btn"} aria-label={label} onClick={onOpen}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4">
          <circle cx="8" cy="8" r="6.5" />
          <path d="M8 7.2v4M8 4.8v.1" strokeLinecap="round" />
        </svg>
        {text && <span>{text}</span>}
      </button>
      {open && (
        <div
          className="ui-overlay"
          onClick={onClose}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
          }}
        >
          <div
            className="ui-dialog splunk-info-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            onClick={(e) => e.stopPropagation()}
          >
            <h2>{title}</h2>
            <div className="splunk-info-body">{children}</div>
            <div className="ui-dialog-actions">
              <button type="button" className="btn primary" ref={close} onClick={onClose}>
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

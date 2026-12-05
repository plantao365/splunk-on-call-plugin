import type { ReactNode } from 'react';

export type RowTone = 'ok' | 'warn';

/** Linha de estado da integração: rótulo, valor, tag de situação e uma ação. */
export function StateRow({
  label,
  tag,
  tone = 'ok',
  action,
  children,
}: {
  label: string;
  tag?: string;
  tone?: RowTone;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="splunk-row" role="group" aria-label={label}>
      <span className="splunk-row-k">{label}</span>
      <span className="splunk-row-v">{children}</span>
      {tag && <span className={`splunk-state splunk-state--${tone}`}>{tag}</span>}
      {action && <span className="splunk-row-a">{action}</span>}
    </div>
  );
}

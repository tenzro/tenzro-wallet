'use client';

import { Badge, Button, Card, cn } from '@tenzro/ui';
import { useEffect, useId, useState } from 'react';

/** A card that opens and closes, and remembers which way it was left. */
export function IdentityCard({
  id,
  name,
  what,
  status,
  total,
  openByDefault = false,
  marks,
  children,
}: {
  id: string;
  name: string;
  what: string;
  status: string;
  total: string;
  openByDefault?: boolean;
  marks?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(openByDefault);
  const region = useId();
  const key = `wallet.card.${id}`;
  useEffect(() => {
    const saved = localStorage.getItem(key);
    if (saved !== null) setOpen(saved === '1');
  }, [key]);
  return (
    <Card variant="raised" className="w-full min-w-0 p-0">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={region}
          className="flex w-full min-w-0 cursor-pointer items-start justify-between gap-3 rounded-sm p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          onClick={() => {
            localStorage.setItem(key, open ? '0' : '1');
            setOpen(!open);
          }}
        >
          <span className="min-w-0">
            <span className="block break-words text-base font-medium">{name}</span>
            <span className="block text-xs text-foreground-muted">
              {what} · {status}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2 text-sm">
            {marks}
            <span className="tabular">{total}</span>
            <span aria-hidden className={cn('transition-transform', open && 'rotate-90')}>
              ›
            </span>
          </span>
        </button>
      </h2>
      {open ? (
        <div id={region} className="min-w-0 space-y-4 border-t border-border-subtle p-4">
          {children}
        </div>
      ) : null}
    </Card>
  );
}

export function Details({ rows }: { rows: [string, string][] }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        Details
      </Button>
      {open
        ? rows.map(([label, value]) => (
            <div key={label} className="flex items-start justify-between gap-2">
              <p className="min-w-0 text-xs">
                <span className="text-foreground-muted">{label}: </span>
                <span className="break-all font-mono">{value}</span>
              </p>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Copy ${label}`}
                onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(label))}
              >
                {copied === label ? 'Copied' : 'Copy'}
              </Button>
            </div>
          ))
        : null}
    </div>
  );
}

export const OwnMark = () => <Badge variant="warning">On its own</Badge>;

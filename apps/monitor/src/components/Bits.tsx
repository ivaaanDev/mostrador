import type { ReactNode } from 'react';
import { Button } from '@pos/ui';
import { dayLabel, shiftDay } from '../data/format';

export const Notice = ({ error }: { readonly error: string | null }) => (error ? <p className="m-error" role="status">{error}</p> : null);

export function Row({ label, value, strong }: { readonly label: string; readonly value: ReactNode; readonly strong?: boolean }) {
  return (
    <div className={strong ? 'm-kv m-kv-strong' : 'm-kv'}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

export function DayPicker({ date, today, onChange }: { readonly date: string; readonly today: string; readonly onChange: (d: string) => void }) {
  return (
    <div className="m-day">
      <Button variant="secondary" aria-label="Día anterior" onPress={() => onChange(shiftDay(date, -1))}>‹</Button>
      <strong>{date === today ? 'Hoy' : dayLabel(date)}</strong>
      <Button variant="secondary" aria-label="Día siguiente" isDisabled={date >= today} onPress={() => onChange(shiftDay(date, 1))}>›</Button>
    </div>
  );
}

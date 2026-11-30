import { describe, expect, it } from 'vitest';
import { cashLinkStatus, latestHeartbeat, shouldWarnBeforeSend } from './device';

const NOW = Date.parse('2026-11-25T20:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe('estado de la caja', () => {
  it('conectada con latido reciente y hasta 2 minutos', () => {
    expect(cashLinkStatus(ago(0), NOW)).toMatchObject({ connected: true, label: 'Caja conectada' });
    expect(cashLinkStatus(ago(119_000), NOW).connected).toBe(true);
    expect(cashLinkStatus(ago(120_000), NOW).connected).toBe(true);
  });

  it('sin conexión pasados 2 minutos, con los minutos en el texto', () => {
    expect(cashLinkStatus(ago(121_000), NOW)).toMatchObject({ connected: false, minutes: 2, label: 'Caja sin conexión desde hace 2 min' });
    expect(cashLinkStatus(ago(45 * 60_000), NOW).label).toBe('Caja sin conexión desde hace 45 min');
    expect(cashLinkStatus(ago(3 * 3_600_000), NOW).label).toBe('Caja sin conexión desde hace 3 h');
    expect(cashLinkStatus(ago(2 * 86_400_000), NOW).label).toBe('Caja sin conexión desde hace 2 días');
  });

  it('nunca ha latido', () => {
    expect(cashLinkStatus(null, NOW)).toMatchObject({ connected: false, minutes: null, label: 'Caja sin conexión' });
  });

  it('un reloj del teléfono atrasado no da minutos negativos', () => {
    expect(cashLinkStatus(new Date(NOW + 60_000).toISOString(), NOW).connected).toBe(true);
  });

  it('con varios equipos cuenta el latido más reciente', () => {
    expect(latestHeartbeat([{ id: 'a', last_seen_at: ago(600_000) }, { id: 'b', last_seen_at: ago(5_000) }, { id: 'c', last_seen_at: null }])).toBe(ago(5_000));
    expect(latestHeartbeat([])).toBeNull();
  });

  it('avisa antes de mandar solo si la caja no está conectada', () => {
    expect(shouldWarnBeforeSend(ago(30_000), NOW)).toBe(false);
    expect(shouldWarnBeforeSend(ago(121_000), NOW)).toBe(true);
    expect(shouldWarnBeforeSend(null, NOW)).toBe(true);
  });
});

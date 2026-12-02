import { describe, expect, it } from 'vitest';
import { backupDue } from './backup';

describe('backupDue', () => {
  it('sin respaldo previo toca', () => expect(backupDue(null)).toBe(true));
  it('fecha inválida toca', () => expect(backupDue('no es fecha')).toBe(true));
  it('del mismo día de negocio no toca', () => {
    expect(backupDue('2026-12-01T16:00:00Z', new Date('2026-12-02T05:00:00Z'))).toBe(false);
  });
  it('usa el día de México, no el de UTC', () => {
    // 2026-12-02 03:00Z = 1 dic 21:00 en México; 2026-12-02 07:00Z = 2 dic 01:00 en México.
    expect(backupDue('2026-12-02T03:00:00Z', new Date('2026-12-02T07:00:00Z'))).toBe(true);
    expect(backupDue('2026-12-02T01:00:00Z', new Date('2026-12-02T03:00:00Z'))).toBe(false);
  });
});

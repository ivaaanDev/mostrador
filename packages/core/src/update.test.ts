import { describe, expect, it } from 'vitest';
import { restartBlockReason, UPDATE_CHECK_EVERY_MS } from './update';

describe('restartBlockReason', () => {
  it('se puede reiniciar sin tickets con renglones ni cobro', () => {
    expect(restartBlockReason({ ticketsWithLines: 0, chargeOpen: false })).toBeNull();
  });
  it('no con un ticket con renglones, y dice por qué', () => {
    const r = restartBlockReason({ ticketsWithLines: 1, chargeOpen: false });
    expect(r).toContain('1 ticket con artículos');
    expect(r).toContain('al cerrar Mostrador');
  });
  it('no con varios tickets', () => {
    expect(restartBlockReason({ ticketsWithLines: 3, chargeOpen: false })).toContain('3 tickets con artículos');
  });
  it('no con el cobro abierto, aunque no haya otros tickets', () => {
    expect(restartBlockReason({ ticketsWithLines: 0, chargeOpen: true })).toContain('cobro abierto');
    expect(restartBlockReason({ ticketsWithLines: 2, chargeOpen: true })).toContain('cobro abierto');
  });
  it('se revisa cada 6 horas', () => {
    expect(UPDATE_CHECK_EVERY_MS).toBe(21_600_000);
  });
});

import { describe, expect, it } from 'vitest';
import { COMMAND_ERRORS, CommandSendError, GENERIC_COMMAND_ERROR, OFFLINE_MESSAGE, sendCommand } from './commands';
import { emptyData, fakeSource } from './fake-source';
import { SourceError } from './source';

const SESSION = 'c5000000-0000-0000-0000-000000000001';
const P1 = 'e0000000-0000-0000-0000-000000000001';
const noSleep = async () => undefined;
const failure = async (p: Promise<unknown>): Promise<CommandSendError> => {
  try { await p; } catch (e) { if (e instanceof CommandSendError) return e; throw e; }
  throw new Error('no falló');
};

describe('comandos', () => {
  it('manda con un id del celular y el payload validado', async () => {
    const src = fakeSource();
    const row = await sendCommand(src, 'comanda.crear', { lines: [{ productId: P1, qty: 2 }], note: 'Para Juan' }, { newId: () => '11111111-1111-4111-8111-111111111111' });
    expect(row.status).toBe('pendiente');
    expect(src.calls.submit).toEqual([{ id: '11111111-1111-4111-8111-111111111111', kind: 'comanda.crear', payload: { lines: [{ productId: P1, qty: 2 }], note: 'Para Juan' } }]);
  });

  it('SIN_ACCESO se reintenta con el MISMO id y espera cada vez más; al fin funciona', async () => {
    const src = fakeSource();
    src.submitScript = [{ ok: false, code: 'SIN_ACCESO' }, { ok: false, code: 'SIN_ACCESO' }];
    const waits: number[] = [];
    await sendCommand(src, 'caja.entrada', { cashSessionId: SESSION, amountCents: 1000, reason: 'Cambio' }, { sleep: async (ms) => { waits.push(ms); } });
    expect(src.calls.submit).toHaveLength(3);
    expect(new Set(src.calls.submit.map((c) => c.id)).size).toBe(1);
    expect(waits).toEqual([1000, 2000]);
  });

  it('si SIN_ACCESO no se arregla, deja de intentar y lo dice', async () => {
    const src = fakeSource();
    src.submitScript = Array.from({ length: 10 }, () => ({ ok: false as const, code: 'SIN_ACCESO' }));
    const e = await failure(sendCommand(src, 'caja.salida', { cashSessionId: SESSION, amountCents: 100, reason: 'x' }, { sleep: noSleep }));
    expect(e.text).toBe(COMMAND_ERRORS['SIN_ACCESO']);
    expect(src.calls.submit).toHaveLength(4); // el primero + 3 reintentos
  });

  it.each(['SIN_PERMISO', 'FORMATO', 'NO_EXISTE', 'ID_OCUPADO', 'DEMASIADOS_PENDIENTES'])('%s no se reintenta y sale en español', async (code) => {
    const src = fakeSource();
    src.submitScript = [{ ok: false, code }];
    const e = await failure(sendCommand(src, 'comanda.cancelar', { commandId: SESSION }, { sleep: noSleep }));
    expect(e.text).toBe(COMMAND_ERRORS[code]);
    expect(e.code).toBe(code);
    expect(src.calls.submit).toHaveLength(1);
  });

  it('un código desconocido da un mensaje genérico', async () => {
    const src = fakeSource();
    src.submitScript = [{ ok: false, code: 'RARO' }];
    expect((await failure(sendCommand(src, 'comanda.cancelar', { commandId: SESSION }))).text).toBe(GENERIC_COMMAND_ERROR);
  });

  it('SIN INTERNET no manda nada', async () => {
    const src = fakeSource();
    const e = await failure(sendCommand(src, 'caja.entrada', { cashSessionId: SESSION, amountCents: 1000, reason: 'x' }, { online: false }));
    expect(e.text).toBe(OFFLINE_MESSAGE);
    expect(src.calls.submit).toHaveLength(0);
  });

  it('si la red falla a media petición, lo dice como sin internet', async () => {
    const src = fakeSource();
    src.submitThrows = new SourceError('network');
    expect((await failure(sendCommand(src, 'caja.entrada', { cashSessionId: SESSION, amountCents: 1000, reason: 'x' }))).text).toBe(OFFLINE_MESSAGE);
  });

  it('un payload inválido no se manda (la caja no recibe precios ni totales)', async () => {
    const src = fakeSource();
    const bad = [
      sendCommand(src, 'comanda.crear', { lines: [] }),
      sendCommand(src, 'comanda.crear', { lines: [{ productId: P1, qty: 1, grams: 5 }] }),
      sendCommand(src, 'comanda.crear', { lines: [{ productId: P1, qty: 1, priceCents: 1 }] } as never),
      sendCommand(src, 'caja.salida', { cashSessionId: SESSION, amountCents: 0, reason: 'x' }),
      sendCommand(src, 'caja.salida', { cashSessionId: SESSION, amountCents: 10.5, reason: 'x' }),
      sendCommand(src, 'caja.entrada', { cashSessionId: SESSION, amountCents: 100, reason: '   ' }),
    ];
    for (const p of bad) expect((await failure(p)).code).toBe('FORMATO');
    expect(src.calls.submit).toHaveLength(0);
  });

  it('un id repetido manda el mismo id (reenviar no duplica)', async () => {
    const src = fakeSource(emptyData());
    const id = '22222222-2222-4222-8222-222222222222';
    const payload = { cashSessionId: SESSION, amountCents: 500, reason: 'x' };
    await sendCommand(src, 'caja.entrada', payload, {}, id);
    await sendCommand(src, 'caja.entrada', payload, {}, id);
    expect(src.calls.submit.map((c) => c.id)).toEqual([id, id]);
  });
});

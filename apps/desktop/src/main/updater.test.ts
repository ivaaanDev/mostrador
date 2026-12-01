import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateState } from '@pos/contracts';
import { Updater, type UpdaterBackend } from './updater';

vi.mock('electron', () => ({ app: { isPackaged: true } }));
vi.mock('electron-updater', () => ({ autoUpdater: {} }));

class FakeBackend implements UpdaterBackend {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  checks = 0;
  installs = 0;
  handlers = new Map<string, (...a: any[]) => void>(); // eslint-disable-line @typescript-eslint/no-explicit-any
  on(event: string, l: (...a: any[]) => void) { this.handlers.set(event, l); } // eslint-disable-line @typescript-eslint/no-explicit-any
  checkForUpdates() { this.checks += 1; return Promise.resolve(); }
  quitAndInstall() { this.installs += 1; }
  fire(event: string, ...args: unknown[]) { this.handlers.get(event)?.(...args); }
}

const log = { info() {}, warn() {}, error() {} } as never;

function setup(tickets = { n: 0 }) {
  const backend = new FakeBackend();
  const states: UpdateState[] = [];
  const updater = new Updater(log, (s) => states.push(s), () => tickets.n, backend, { unavailableReason: () => null });
  return { backend, states, updater, tickets };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Updater', () => {
  it('revisa al arrancar y cada 6 horas', () => {
    const { backend, updater } = setup();
    updater.start();
    expect(backend.checks).toBe(1);
    vi.advanceTimersByTime(6 * 3_600_000 - 1);
    expect(backend.checks).toBe(1);
    vi.advanceTimersByTime(1);
    expect(backend.checks).toBe(2);
    vi.advanceTimersByTime(6 * 3_600_000);
    expect(backend.checks).toBe(3);
    updater.stop();
  });

  it('descarga sola e instala al cerrar; nunca reinicia al terminar de descargar', () => {
    const { backend, updater } = setup();
    updater.start();
    expect(backend.autoDownload).toBe(true);
    expect(backend.autoInstallOnAppQuit).toBe(true);
    backend.fire('update-downloaded', { version: '0.2.0' });
    vi.advanceTimersByTime(10);
    expect(backend.installs).toBe(0);
    expect(updater.state()).toEqual({ kind: 'lista', version: '0.2.0', blockedReason: null });
    updater.stop();
  });

  it('no reinicia con un ticket con renglones, y dice por qué', () => {
    const { backend, updater, tickets } = setup({ n: 2 });
    updater.start();
    backend.fire('update-downloaded', { version: '0.2.0' });
    const s = updater.state();
    expect(s.kind === 'lista' && s.blockedReason).toContain('2 tickets con artículos');
    expect(() => updater.installNow()).toThrow(/2 tickets con artículos/);
    vi.advanceTimersByTime(10);
    expect(backend.installs).toBe(0);
    tickets.n = 0;
    updater.refresh();
    expect(updater.state()).toMatchObject({ blockedReason: null });
    updater.installNow();
    vi.advanceTimersByTime(10);
    expect(backend.installs).toBe(1);
    updater.stop();
  });

  it('no reinicia con el cobro abierto aunque no haya otros tickets', () => {
    const { backend, updater } = setup();
    updater.start();
    backend.fire('update-downloaded', { version: '0.2.0' });
    updater.setChargeOpen(true);
    expect(() => updater.installNow()).toThrow(/cobro abierto/);
    vi.advanceTimersByTime(10);
    expect(backend.installs).toBe(0);
    updater.setChargeOpen(false);
    updater.installNow();
    vi.advanceTimersByTime(10);
    expect(backend.installs).toBe(1);
    updater.stop();
  });

  it('sin actualización descargada no hay nada que instalar', () => {
    const { updater } = setup();
    updater.start();
    expect(() => updater.installNow()).toThrow(/No hay una actualización/);
    updater.stop();
  });

  it('avisa a la ventana cuando cambia el motivo, y solo entonces', () => {
    const { backend, states, updater, tickets } = setup();
    updater.start();
    backend.fire('update-downloaded', { version: '0.2.0' });
    const n = states.length;
    updater.refresh();
    expect(states.length).toBe(n);
    tickets.n = 1;
    updater.refresh();
    expect(states.length).toBe(n + 1);
    updater.stop();
  });

  it('un error o una revisión nueva no borra la actualización ya descargada', () => {
    const { backend, updater } = setup();
    updater.start();
    backend.fire('update-downloaded', { version: '0.2.0' });
    backend.fire('error', new Error('sin red'));
    backend.fire('checking-for-update');
    backend.fire('update-not-available');
    expect(updater.state().kind).toBe('lista');
    updater.stop();
  });

  it('en desarrollo (sin app instalada) no revisa nada', () => {
    const backend = new FakeBackend();
    const updater = new Updater(log, () => {}, () => 0, backend, { unavailableReason: () => 'Las actualizaciones solo funcionan en la app instalada.' });
    updater.start();
    expect(backend.checks).toBe(0);
    expect(updater.state().kind).toBe('inactivo');
  });
});

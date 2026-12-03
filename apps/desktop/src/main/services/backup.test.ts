import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileStamp } from '../db';
import { BackupService } from './backup';
import { createSettings, type Settings } from './settings';
import { openTestDb, removeDir, type TestDb } from './test-db';

let t: TestDb;
let settings: Settings;
let clock: number;
let external: string; // carpeta elegida
let defaultFolder: string;
let events: number;

const log = { info() {}, warn() {}, error() {} } as never;

const make = (): BackupService => new BackupService({
  sqlite: t.sqlite, dir: join(t.root, 'datos-respaldos'), defaultFolder, dataDir: join(t.root, 'datos'),
  settings, log, emit: () => { events += 1; }, now: () => new Date(clock++ * 1000),
});

beforeEach(() => {
  t = openTestDb();
  settings = createSettings(t.db);
  clock = Date.parse('2026-12-01T12:00:00Z') / 1000;
  events = 0;
  external = join(t.root, 'usb');
  defaultFolder = join(t.root, 'Documentos', 'Mostrador', 'Respaldos');
  mkdirSync(external, { recursive: true });
});
afterEach(() => t.cleanup());

const backups = (dir: string) => readdirSync(dir).filter((f) => f.startsWith('respaldo-') && f.endsWith('.db'));

describe('BackupService', () => {
  it('el respaldo es una base válida: abre, pasa integrity_check y trae los datos', async () => {
    settings.set('store_name', 'Abarrotes Mary');
    const svc = make();
    const status = await svc.now('manual');
    const copies = [join(t.root, 'datos-respaldos'), defaultFolder].flatMap((dir) => backups(dir).map((f) => join(dir, f)));
    expect(copies).toHaveLength(2);
    for (const file of copies) {
      const db = new Database(file, { readonly: true });
      try {
        expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }]);
        expect((db.prepare("SELECT value FROM settings WHERE key = 'store_name'").get() as { value: string }).value).toBe('Abarrotes Mary');
      } finally { db.close(); }
    }
    expect(status.last?.reason).toBe('manual');
    expect(status.warning).toBeNull();
    expect(events).toBe(1);
  });

  it('no deja archivos .tmp ni WAL sueltos en las carpetas de respaldo', async () => {
    await make().now('manual');
    for (const dir of [join(t.root, 'datos-respaldos'), defaultFolder]) {
      expect(readdirSync(dir).filter((f) => !f.endsWith('.db'))).toEqual([]);
    }
  });

  it('con una carpeta elegida, respalda ahí y no toca la de por omisión', async () => {
    const svc = make();
    svc.setFolder(external);
    const status = await svc.now('manual');
    expect(backups(external)).toHaveLength(1);
    expect(existsSync(defaultFolder)).toBe(false);
    expect(status.folder).toBe(external);
    expect(status.warning).toBeNull();
  });

  it('conserva los últimos 30 en cada carpeta, sin tocar otros archivos', async () => {
    const svc = make();
    svc.setFolder(external);
    writeFileSync(join(external, 'notas.txt'), 'mía');
    mkdirSync(join(t.root, 'datos-respaldos'), { recursive: true });
    writeFileSync(join(t.root, 'datos-respaldos', 'antes-de-actualizar-2026.db'), 'x');
    // 29 respaldos «anteriores» ya en las carpetas (la rotación solo mira el nombre) y 6 de verdad: 35 en total.
    for (let i = 0; i < 29; i += 1) {
      const name = `respaldo-${fileStamp(new Date(clock * 1000))}-auto.db`;
      clock += 2;
      for (const dir of [external, join(t.root, 'datos-respaldos')]) writeFileSync(join(dir, name), 'anterior');
    }
    for (let i = 0; i < 6; i += 1) await svc.now('auto');
    for (const dir of [external, join(t.root, 'datos-respaldos')]) {
      const kept = backups(dir).sort();
      expect(kept).toHaveLength(30);
      // Se quedan los 30 más nuevos: el primero que se conserva es el 6.º que se hizo (cada respaldo gasta 2 segundos del reloj de prueba).
      expect(kept[0]).toContain('2026-12-01T12-00-10');
    }
    expect(existsSync(join(external, 'notas.txt'))).toBe(true);
    expect(existsSync(join(t.root, 'datos-respaldos', 'antes-de-actualizar-2026.db'))).toBe(true);
  });

  it('carpeta no disponible (USB desconectada): respalda en la de por omisión, avisa y no lanza error', async () => {
    const svc = make();
    svc.setFolder(external);
    // La USB se desconecta: la carpeta ya no existe, y NO se vuelve a crear.
    removeDir(external);
    const status = await svc.now('manual');
    expect(existsSync(external)).toBe(false);
    expect(backups(defaultFolder)).toHaveLength(1);
    expect(status.folder).toBe(defaultFolder);
    expect(status.warning).toContain('no está disponible');
    expect(status.warning).toContain(defaultFolder);
    // La carpeta elegida se recuerda: al volver la USB, vuelve a usarse.
    mkdirSync(external);
    const again = await svc.now('manual');
    expect(backups(external)).toHaveLength(1);
    expect(again.folder).toBe(external);
    expect(again.warning).toBeNull();
  });

  it('una carpeta de solo lectura o que no es carpeta cuenta como no disponible', async () => {
    const svc = make();
    const file = join(t.root, 'archivo.txt');
    writeFileSync(file, 'x');
    settings.set('backup_secondary_dir', file);
    const status = await svc.now('manual');
    expect(status.warning).toContain('no está disponible');
    expect(backups(defaultFolder)).toHaveLength(1);
  });

  it('no acepta una carpeta dentro de los datos de la app ni una que no exista', () => {
    const svc = make();
    expect(() => svc.setFolder(join(t.root, 'datos'))).toThrow(/fuera de los datos/);
    expect(() => svc.setFolder(join(t.root, 'datos', 'sub'))).toThrow(/fuera de los datos/);
    expect(() => svc.setFolder(join(t.root, 'no-existe'))).toThrow(/No se puede guardar/);
    expect(settings.get('backup_secondary_dir')).toBeNull();
  });

  it('volver a la carpeta por omisión borra la elegida', async () => {
    const svc = make();
    svc.setFolder(external);
    expect(svc.status().customFolder).toBe(external);
    const s = svc.useDefaultFolder();
    expect(s.customFolder).toBeNull();
    expect(s.folder).toBe(defaultFolder);
  });

  it('un respaldo a la vez: dos pedidos juntos comparten el mismo', async () => {
    const svc = make();
    await Promise.all([svc.now('manual'), svc.now('auto')]);
    expect(backups(join(t.root, 'datos-respaldos'))).toHaveLength(1);
  });

  it('respalda mientras la base se sigue escribiendo (WAL abierto)', async () => {
    const svc = make();
    t.sqlite.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('x', '1', 'now')").run();
    await svc.now('manual');
    const [file] = backups(join(t.root, 'datos-respaldos'));
    const db = new Database(join(t.root, 'datos-respaldos', file!), { readonly: true });
    try {
      expect(db.prepare("SELECT value FROM settings WHERE key = 'x'").get()).toEqual({ value: '1' });
    } finally { db.close(); }
  });
});

// El catálogo de permisos de SQL (supabase/migrations/…_permisos.sql) debe ser idéntico al de TypeScript.
// Si cambia una clave, una regla o un valor por defecto en un lado y no en el otro, esta prueba falla.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, PERMISSIONS, can } from './index';

const dir = fileURLToPath(new URL('../../../supabase/migrations/', import.meta.url));

interface SqlRow { readonly rule: string; readonly isDefault: boolean }

function readSqlCatalog(): Map<string, SqlRow> {
  const file = readdirSync(dir).find((f) => f.endsWith('_permisos.sql'));
  if (!file) throw new Error('No encuentro la migración de permisos en supabase/migrations.');
  const sql = readFileSync(dir + file, 'utf8');
  const insert = sql.match(/insert into public\.permission_catalog[^;]*?values([\s\S]*?);/i);
  if (!insert?.[1]) throw new Error('No encuentro el insert de permission_catalog.');
  const rows = new Map<string, SqlRow>();
  // Una fila por línea: ('clave', 'regla', true|false)
  for (const m of insert[1].matchAll(/\(\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*(true|false)\s*\)/g)) {
    const [, key, rule, def] = m;
    if (rows.has(key!)) throw new Error(`Clave repetida en SQL: ${key}`);
    rows.set(key!, { rule: rule!, isDefault: def === 'true' });
  }
  return rows;
}

describe('catálogo de permisos: TypeScript = SQL', () => {
  const sql = readSqlCatalog();

  it('mismas claves, en los dos sentidos', () => {
    expect([...sql.keys()].sort()).toEqual([...ALL_PERMISSIONS].sort());
    expect(sql.size).toBe(21);
  });

  it('misma regla para el cajero en cada clave', () => {
    for (const key of ALL_PERMISSIONS) {
      expect(sql.get(key)?.rule, key).toBe(PERMISSIONS[key].cajero);
    }
  });

  it('mismo valor por defecto en cada clave', () => {
    for (const key of ALL_PERMISSIONS) {
      expect(sql.get(key)?.isDefault, key).toBe('defaultForCashier' in PERMISSIONS[key]);
    }
  });

  it('la lógica de role_has_permission (SQL) equivale a can(): se evalúa aquí con las reglas del SQL', () => {
    // Misma tabla de decisión que el CASE del SQL, escrita a partir de las filas leídas del SQL.
    const sqlCan = (role: string, perms: readonly string[], key: string): boolean => {
      const row = sql.get(key);
      if (!row) return false;
      if (role === 'admin') return true;
      if (role !== 'cajero') return false;
      return row.rule === 'siempre' ? true : row.rule === 'nunca' ? false : perms.includes(key);
    };
    for (const key of ALL_PERMISSIONS) {
      for (const perms of [[], [key]] as const) {
        for (const role of ['admin', 'cajero'] as const) {
          expect(sqlCan(role, perms, key), `${role} ${key} ${perms.length}`).toBe(can({ role, permissions: perms }, key));
        }
      }
    }
  });
});

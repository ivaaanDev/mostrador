// Los tipos de comando de SQL (supabase/migrations/…_comandos.sql) deben ser idénticos a los de TypeScript:
// el mismo conjunto de tipos y el mismo permiso para cada uno. Si cambia uno y no el otro, esta prueba falla.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, COMMAND_KINDS, COMMAND_PERMISSION, MAX_PENDING_COMMANDS, isCommandKind } from './index';

const dir = fileURLToPath(new URL('../../../supabase/migrations/', import.meta.url));

function readSql(): string {
  const file = readdirSync(dir).find((f) => f.endsWith('_comandos.sql'));
  if (!file) throw new Error('No encuentro la migración de comandos en supabase/migrations.');
  return readFileSync(dir + file, 'utf8');
}

function readSqlKinds(sql: string): Map<string, string> {
  const insert = sql.match(/insert into public\.command_kinds[^;]*?values([\s\S]*?);/i);
  if (!insert?.[1]) throw new Error('No encuentro el insert de command_kinds.');
  const rows = new Map<string, string>();
  // Una fila por línea: ('tipo', 'permiso')
  for (const m of insert[1].matchAll(/\(\s*'([^']+)'\s*,\s*'([^']+)'\s*\)/g)) {
    const [, kind, permission] = m;
    if (rows.has(kind!)) throw new Error(`Tipo repetido en SQL: ${kind}`);
    rows.set(kind!, permission!);
  }
  return rows;
}

describe('comandos del celular: TypeScript = SQL', () => {
  const sql = readSql();
  const kinds = readSqlKinds(sql);

  it('mismos tipos, en los dos sentidos', () => {
    expect([...kinds.keys()].sort()).toEqual([...COMMAND_KINDS].sort());
    expect(kinds.size).toBe(5);
  });

  it('mismo permiso para cada tipo', () => {
    for (const kind of COMMAND_KINDS) expect(kinds.get(kind), kind).toBe(COMMAND_PERMISSION[kind]);
  });

  it('cada permiso existe en el catálogo', () => {
    for (const kind of COMMAND_KINDS) expect(ALL_PERMISSIONS, kind).toContain(COMMAND_PERMISSION[kind]);
  });

  it('isCommandKind distingue los tipos de cualquier otro texto', () => {
    expect(isCommandKind('caja.cerrar')).toBe(true);
    expect(isCommandKind('toString')).toBe(false);
    expect(isCommandKind('reporte.todo')).toBe(false);
  });

  it('el tope de pendientes de SQL es el mismo', () => {
    expect(sql).toMatch(new RegExp(`>= ${MAX_PENDING_COMMANDS} then\\s+raise exception 'DEMASIADOS_PENDIENTES'`));
  });
});

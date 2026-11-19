// Departamentos del importador: nombre del archivo → uno de los 9 sembrados por la migración 0002.
// Los UUID son los mismos de `apps/desktop/drizzle/0002_catalogo.sql`; hay una prueba en main que lo verifica.

import { normalizeText } from '../text';

/** «Sin departamento»: sembrado por la migración 0002. No se desactiva. */
export const NO_DEPARTMENT_ID = '79eaec9c-0e3e-4b07-b3e3-b9820bdb2a88';

/** `name_key` → UUID de los 9 departamentos reales. */
export const SEEDED_DEPARTMENTS: ReadonlyMap<string, string> = new Map([
  ['abarrotes', 'e73b06d4-34e2-409b-a6a3-e593301c670c'],
  ['botanas y dulces', '62d29d47-3195-44fb-984f-0e547b00b3e7'],
  ['limpieza e higiene', '6df9e9d0-eb59-4800-9cb1-cc73df870bee'],
  ['jugos y refrescos', '4edf87c1-566d-4c16-99bb-c98650280730'],
  ['cremeria y lacteos', '148185bc-bdcf-455c-86b7-97a5ac9a369b'],
  ['galletas', '0e12a75d-38e1-476d-943b-13ba8965699c'],
  ['otros', 'f4d4107d-a6d7-4232-9751-8bbd485079ce'],
  ['desechables', '5c6765d1-0f00-4b9f-a86b-e44235d6cb5d'],
  ['suavizantes', '265590c7-da0b-46c3-a17c-8cd31f3063c6'],
]);

/** Cómo vienen escritos en Abarrotes PDV algunos nombres (con falta de ortografía), ya normalizados. */
export const DEPARTMENT_ALIASES: ReadonlyMap<string, string> = new Map([
  ['jugos y refresco', 'jugos y refrescos'],
  ['suavisantes', 'suavizantes'],
]);

/** El texto del archivo → UUID. «3», «0», vacío, eliminados y desconocidos van a «Sin departamento». */
export function mapDepartment(raw: string): { id: string; known: boolean } {
  const key = normalizeText(raw);
  const id = SEEDED_DEPARTMENTS.get(DEPARTMENT_ALIASES.get(key) ?? key);
  return id ? { id, known: true } : { id: NO_DEPARTMENT_ID, known: false };
}

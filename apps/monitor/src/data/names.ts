// Nombres de usuarios, departamentos y productos para armar reportes.

import type { MonitorSource } from './source';

export async function userNameMap(source: MonitorSource): Promise<Map<string, string>> {
  return new Map((await source.userNames()).map((u) => [u.id, u.name]));
}

export const nameOf = (names: ReadonlyMap<string, string>, id: string): string => names.get(id) ?? 'Usuario';

export const uniq = (ids: readonly (string | null)[]): string[] => [...new Set(ids.filter((id): id is string => id !== null))];

// Texto para buscar: minúsculas y sin acentos. Se usa para `products.search_text` y `departments.name_key`.
// Si esta función cambia, hay que recalcular lo ya guardado (ver docs/TRAMPAS.md).

/** «Café  Molido» → «cafe molido». Quita acentos y diéresis, pasa a minúsculas y junta los espacios. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('es-MX')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Los códigos son texto: nunca se convierten a número. Solo se recortan los espacios de los lados. */
export const normalizeBarcode = (code: string): string => code.trim();

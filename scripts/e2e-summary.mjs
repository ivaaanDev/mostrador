// Escribe en el resumen del job de GitHub las pruebas de punta a punta que fallaron o que solo pasaron al reintentar
// (flaky), leídas del reporte JSON de Playwright. No cambia el color del job: eso lo decide la salida de Playwright.

import console from 'node:console';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import process from 'node:process';
import { stripVTControlCharacters } from 'node:util';

const REPORT = process.argv[2] ?? 'playwright-report/results.json';

const write = (text) => {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  console.log(text);
};
const output = (line) => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
};

/** Primer renglón del error, sin los códigos de color de la terminal. */
const firstLine = (message = '') => stripVTControlCharacters(message).split('\n')[0].slice(0, 200).replaceAll('`', "'");

function collect(suite, found) {
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests) {
      if (test.status !== 'flaky' && test.status !== 'unexpected') continue;
      const failed = test.results.find((r) => r.status !== 'passed' && r.status !== 'skipped');
      found[test.status].push(`- \`${spec.file}:${spec.line}\` ${spec.title}\n  - \`${firstLine(failed?.error?.message) || failed?.status}\``);
    }
  }
  for (const child of suite.suites ?? []) collect(child, found);
}

write('## Pruebas de punta a punta');
if (!existsSync(REPORT)) {
  write('No hay reporte: las e2e no llegaron a correr o se cortaron antes de terminar.');
} else {
  const report = JSON.parse(readFileSync(REPORT, 'utf8'));
  const found = { flaky: [], unexpected: [] };
  for (const suite of report.suites ?? []) collect(suite, found);
  const { expected, unexpected, flaky, skipped } = report.stats;
  write(`Pasaron: ${expected} · Flaky: ${flaky} · Fallaron: ${unexpected} · Sin correr: ${skipped}`);
  if (found.unexpected.length) write(`\n### Fallaron\n${found.unexpected.join('\n')}`);
  if (found.flaky.length) {
    write(`\n### Flaky (pasaron al segundo intento): revisarlas, no ignorarlas\n${found.flaky.join('\n')}`);
    // Sale también como aviso en la portada de la corrida.
    console.log(`::warning title=Pruebas flaky::${found.flaky.length} prueba(s) solo pasaron al reintentar. Ver el resumen del job.`);
    output('flaky=true');
  }
  const errors = report.errors ?? [];
  if (errors.length) write(`\n### Errores fuera de las pruebas\n${errors.map((e) => `- \`${firstLine(e.message)}\``).join('\n')}`);
}

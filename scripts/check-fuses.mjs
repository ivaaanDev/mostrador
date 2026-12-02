// Revisa el .exe EMPAQUETADO (CI de Windows, después de `dist:win` o `dist:release`). ADR-018.
//
//   node scripts/check-fuses.mjs [ruta-al-Mostrador.exe]   revisa fuses, que no corra como Node y que arranque
//   node scripts/check-fuses.mjs <ruta> --only-fuses       solo lee los fuses (corre en cualquier sistema)
//
// 1. Los 6 fuses tienen el valor pedido.
// 2. Con ELECTRON_RUN_AS_NODE=1 el .exe NO corre como Node: el código de `-e` no se ejecuta.
// 3. Humo: el .exe arranca de verdad (better-sqlite3 desempacado, asar con integridad) y crea su base.
// Si un fuse rompe algo, falla aquí. No se quita sin avisar a Ivan.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import console from 'node:console';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import fuses from '@electron/fuses';

const { FuseV1Options, getCurrentFuseWire } = fuses;
// `FuseState` no sale del índice del paquete: son los valores de `dist/constants` (1.8.0).
const FuseState = { DISABLE: 48, ENABLE: 49, REMOVED: 114, INHERIT: 144 };
const FUSE_STATE_NAME = Object.fromEntries(Object.entries(FuseState).map(([k, v]) => [v, k]));

const EXPECTED = {
  [FuseV1Options.RunAsNode]: FuseState.DISABLE,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: FuseState.DISABLE,
  [FuseV1Options.EnableNodeCliInspectArguments]: FuseState.DISABLE,
  [FuseV1Options.OnlyLoadAppFromAsar]: FuseState.ENABLE,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: FuseState.ENABLE,
  [FuseV1Options.EnableCookieEncryption]: FuseState.ENABLE,
};
const label = (option) => FuseV1Options[option];
const stateName = (state) => FUSE_STATE_NAME[state] ?? String(state);

const args = process.argv.slice(2);
const onlyFuses = args.includes('--only-fuses');
const given = args.find((a) => !a.startsWith('--'));

function defaultExe() {
  const pkg = JSON.parse(readFileSync(resolve('apps/desktop/package.json'), 'utf8'));
  return resolve('apps/desktop/release', pkg.version, 'win-unpacked', 'Mostrador.exe');
}

const exe = resolve(given ?? defaultExe());
if (!existsSync(exe)) {
  console.error(`No se encontró el ejecutable: ${exe}`);
  process.exit(1);
}

const failures = [];

// 1. Fuses
const wire = await getCurrentFuseWire(exe);
for (const [option, expected] of Object.entries(EXPECTED)) {
  const actual = wire[option];
  const ok = actual === expected;
  console.log(`${ok ? 'ok   ' : 'FALLA'} fuse ${label(Number(option))}: ${stateName(actual)} (se espera ${stateName(expected)})`);
  if (!ok) failures.push(`fuse ${label(Number(option))} está ${stateName(actual)}, debía estar ${stateName(expected)}`);
}

// ---------------------------------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function kill(child) {
  if (child.pid === undefined) return;
  spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
}

/** Lanza el .exe con una carpeta de datos propia (no toca %APPDATA% del runner). Devuelve el hijo y su carpeta. */
function launch(extraEnv) {
  const userData = mkdtempSync(join(tmpdir(), 'mostrador-fuses-'));
  const child = spawn(exe, [`--user-data-dir=${userData}`], { env: { ...process.env, ...extraEnv }, stdio: 'ignore', windowsHide: true });
  const state = { exited: null };
  child.on('exit', (code) => { state.exited = code ?? -1; });
  return { child, userData, state };
}

async function runChecks() {
  // 2. ELECTRON_RUN_AS_NODE=1 no debe volverlo un Node: el marcador no puede existir.
  {
    const dir = mkdtempSync(join(tmpdir(), 'mostrador-marker-'));
    const marker = join(dir, 'corrio-como-node.txt');
    const userData = mkdtempSync(join(tmpdir(), 'mostrador-fuses-'));
    const code = `require('fs').writeFileSync(${JSON.stringify(marker)}, 'corrio como Node')`;
    const child = spawn(exe, ['-e', code, `--user-data-dir=${userData}`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore', windowsHide: true });
    let exited = null;
    child.on('exit', (c) => { exited = c ?? -1; });
    await sleep(15_000);
    const ranAsNode = existsSync(marker);
    const stillRunning = exited === null;
    kill(child);
    await sleep(1_000);
    console.log(`${ranAsNode ? 'FALLA' : 'ok   '} con ELECTRON_RUN_AS_NODE=1 ${ranAsNode ? 'CORRIÓ como Node' : 'no corre como Node'}`);
    if (ranAsNode) failures.push('el .exe corrió como Node con ELECTRON_RUN_AS_NODE=1');
    // Si se hubiera cerrado solo, la prueba no demuestra nada: la app tiene que haber arrancado normal e ignorado la variable.
    console.log(`${stillRunning ? 'ok   ' : 'FALLA'} con ELECTRON_RUN_AS_NODE=1 la app arrancó normal (siguió abierta a los 15 s)`);
    if (!stillRunning) failures.push(`con ELECTRON_RUN_AS_NODE=1 el .exe se cerró solo (código ${exited}); la prueba no es concluyente`);
    rmSync(dir, { recursive: true, force: true });
    rmSync(userData, { recursive: true, force: true });
  }

  // 3. Humo: arranca normal y crea su base (better-sqlite3 carga desde app.asar.unpacked con los fuses puestos).
  {
    const { child, userData, state } = launch({});
    const db = join(userData, 'datos', 'tienda.db');
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && !existsSync(db) && state.exited === null) await sleep(500);
    const ok = existsSync(db);
    kill(child);
    await sleep(1_000);
    console.log(`${ok ? 'ok   ' : 'FALLA'} el .exe arranca y crea tienda.db${ok ? '' : state.exited !== null ? ` (se cerró con código ${state.exited})` : ' (no apareció en 60 s)'}`);
    if (!ok) failures.push('el .exe empaquetado no arrancó o no creó su base de datos');
    rmSync(userData, { recursive: true, force: true });
  }
}

if (!onlyFuses) {
  if (process.platform !== 'win32') {
    console.error('Las revisiones de arranque solo corren en Windows. Usa --only-fuses en otros sistemas.');
    process.exit(1);
  }
  await runChecks();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} revisión(es) fallaron:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('\nTodo bien.');

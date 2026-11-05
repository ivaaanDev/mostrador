// Candado de `dist:win`: el instalador solo se arma en Windows (CI: windows-latest).
import process from 'node:process'

if (process.platform !== 'win32') {
  process.stderr.write(
    'dist:win solo corre en Windows (en CI: windows-latest). ' +
      `Aquí es ${process.platform}, así que no se genera el instalador.\n`
  )
  process.exit(1)
}

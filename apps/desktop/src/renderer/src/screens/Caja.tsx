// Caja y corte — ESQUELETO. Paso 5 de docs/PLAN.md: apertura con fondo y prueba del escáner,
// gastos y pagos a proveedor (según permiso), retiros parciales, corte con diferencia.

export function Caja() {
  return (
    <div className="page">
      <header className="page-head">
        <h1>Caja y corte</h1>
        <p className="muted">Esqueleto. Aquí van la apertura de caja, gastos, retiros y el corte.</p>
      </header>
      <div className="card">
        <ol className="steps">
          <li>Apertura: fondo inicial y prueba del escáner (calibra el umbral de tiempo).</li>
          <li>Movimientos: gasto (sale dinero), pago a proveedor (sale dinero; la entrada de mercancía la confirma el admin), retiro parcial.</li>
          <li>Corte: lo esperado contra lo contado, por cajero o con caja compartida según configure el admin.</li>
        </ol>
      </div>
    </div>
  );
}

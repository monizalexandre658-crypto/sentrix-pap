import type { ComparisonFieldResult, ComparisonRow } from "../../types/vehicle";

const RESULT_LABELS: Record<ComparisonFieldResult, string> = {
  match: "Coincide",
  mismatch: "Diferente",
  unreadable: "Por confirmar",
  not_compared: "Não comparado",
};

export default function ComparisonTable({ rows }: { rows: ComparisonRow[] }) {
  return (
    <div className="cc-compare-scroll">
      <table className="cc-compare-table">
        <thead>
          <tr>
            <th scope="col">Campo</th>
            <th scope="col">No SentriX</th>
            <th scope="col">No documento</th>
            <th scope="col">Resultado</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.field}>
              <th scope="row">{row.label}</th>
              <td>{row.vehicleValue ?? "—"}</td>
              <td>{row.documentValue ?? "—"}</td>
              <td className={`cc-compare-result is-${row.result}`}>{RESULT_LABELS[row.result]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

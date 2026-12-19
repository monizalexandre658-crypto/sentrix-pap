import "./drawn-check.css";

/** O certo que se desenha: primeiro o círculo, depois o visto. Só para o que já ficou mesmo feito. */
export default function DrawnCheck({ size = 24, label }: { size?: number; label?: string }) {
  return (
    <svg className="sx-check" viewBox="0 0 52 52" width={size} height={size} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <circle cx="26" cy="26" r="23" pathLength={1} />
      <path d="M15 27l8 8 15-17" pathLength={1} />
    </svg>
  );
}

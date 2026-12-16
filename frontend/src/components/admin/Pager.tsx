export default function Pager({ page, pageSize, total, onPage, noun }: {
  page: number; pageSize: number; total: number; onPage: (page: number) => void; noun: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  return (
    <nav className="adm-pager" aria-label="Paginação">
      <span className="adm-muted">{total === 0 ? `0 ${noun}` : `${first}–${last} de ${total} ${noun}`}</span>
      <div>
        <button type="button" className="cc-button" onClick={() => onPage(page - 1)} disabled={page <= 1}>Anterior</button>
        <span className="adm-pager-page">{page} / {pages}</span>
        <button type="button" className="cc-button" onClick={() => onPage(page + 1)} disabled={page >= pages}>Seguinte</button>
      </div>
    </nav>
  );
}

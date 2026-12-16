import type { BookingDay } from "../../services/bookings";

// Calendário das vagas: as semanas inteiras, de segunda a domingo, com os dias livres em destaque.
// Ver o mês como num calendário ajuda a escolher ("na quinta da próxima semana") melhor do que uma fila de botões.
const WEEKDAYS = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"];
const MONTH = new Intl.DateTimeFormat("pt-PT", { month: "long", year: "numeric" });
const FULL_DAY = new Intl.DateTimeFormat("pt-PT", { weekday: "long", day: "numeric", month: "long" });

function parseDay(value: string): Date {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function key(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

interface BookingCalendarProps {
  days: BookingDay[];
  selected: string | null;
  onSelect: (date: string) => void;
}

export default function BookingCalendar({ days, selected, onSelect }: BookingCalendarProps) {
  const free = new Map(days.map((d) => [d.date, d.slots.length]));
  const first = parseDay(days[0].date);
  const last = parseDay(days[days.length - 1].date);
  // Da segunda-feira da primeira semana ao domingo da última.
  const start = new Date(first);
  start.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  const end = new Date(last);
  end.setDate(last.getDate() + (6 - ((last.getDay() + 6) % 7)));

  const cells: Date[] = [];
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) cells.push(new Date(d));

  // "dezembro de 2026" → "Dezembro de 2026" (só a primeira letra; o "de" fica minúsculo).
  const months = [...new Set([first, last].map((d) => MONTH.format(d)))].map((m) => m.charAt(0).toUpperCase() + m.slice(1));

  return (
    <div className="bk-cal">
      <p className="bk-cal-month">{months.join(" – ")}</p>
      <div className="bk-cal-grid" role="radiogroup" aria-label="Dia">
        {WEEKDAYS.map((name) => <span key={name} className="bk-cal-head" aria-hidden="true">{name}</span>)}
        {cells.map((date) => {
          const id = key(date);
          const count = free.get(id);
          if (!count) {
            return <span key={id} className="bk-cal-day bk-cal-off" aria-hidden="true">{date.getDate()}</span>;
          }
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={selected === id}
              aria-label={`${FULL_DAY.format(date)}, ${count} ${count === 1 ? "vaga" : "vagas"}`}
              className="bk-cal-day"
              onClick={() => onSelect(id)}
            >
              {date.getDate()}
              <span className="bk-cal-dots" aria-hidden="true">{"•".repeat(Math.min(count, 3))}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { COUNTRIES, countryForNumber, fold, type Country } from "../lib/countries";
import "./PhoneInput.css";

function FlagImg({ code, name }: { code: string; name: string }) {
  return (
    <img
      src={`https://flagcdn.com/20x15/${code.toLowerCase()}.png`}
      srcSet={`https://flagcdn.com/40x30/${code.toLowerCase()}.png 2x`}
      width="20"
      height="15"
      alt={name}
      className="phi-flag-img"
    />
  );
}


interface PhoneInputProps {
  id: string;
  value: string;
  onChange: (fullNumber: string) => void;
  disabled?: boolean;
  required?: boolean;
  autoComplete?: string;
}

export default function PhoneInput({ id, value, onChange, disabled, required, autoComplete }: PhoneInputProps) {
  const [country, setCountry] = useState<Country>(COUNTRIES[0]);
  const [localNumber, setLocalNumber] = useState("");
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [dropPos, setDropPos] = useState({ top: 0, left: 0, width: 280 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const prefixRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const dropRef = useRef<HTMLDivElement>(null);

  // Parse the incoming value once on mount
  useEffect(() => {
    if (value && value.startsWith("+")) {
      const matched = countryForNumber(value);
      if (matched) {
        setCountry(matched);
        setLocalNumber(value.slice(matched.dial.length).replace(/^\s+/, ""));
        return;
      }
    }
    setLocalNumber(value || "");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      const t = e.target as Node;
      // O menu é desenhado fora do formulário (portal), por isso conta como "dentro" também.
      if (wrapRef.current && !wrapRef.current.contains(t) && !dropRef.current?.contains(t)) {
        setOpen(false);
        setSearch("");
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  // Focus search on open
  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  // Recalculate dropdown position on open or window resize/scroll
  useEffect(() => {
    if (!open || !wrapRef.current) return;
    function calcPos() {
      if (!wrapRef.current) return;
      const rect = wrapRef.current.getBoundingClientRect();
      setDropPos({
        top: rect.bottom + 6,
        left: rect.left,
        width: Math.max(280, rect.width),
      });
    }
    calcPos();
    window.addEventListener("scroll", calcPos, true);
    window.addEventListener("resize", calcPos);
    return () => {
      window.removeEventListener("scroll", calcPos, true);
      window.removeEventListener("resize", calcPos);
    };
  }, [open]);

  function handleNumberChange(raw: string) {
    // Allow digits, spaces, hyphens only (strip any accidental + or letters)
    const cleaned = raw.replace(/[^\d\s\-]/g, "");
    setLocalNumber(cleaned);
    const digits = cleaned.replace(/[\s\-]/g, "");
    onChange(digits ? country.dial + digits : "");
  }

  function selectCountry(c: Country) {
    setCountry(c);
    setOpen(false);
    setSearch("");
    const digits = localNumber.replace(/[\s\-]/g, "");
    onChange(digits ? c.dial + digits : "");
  }

  const q = fold(search.trim());
  const qDial = q.replace(/^\+/, "");
  const filtered = q
    ? COUNTRIES.filter(c =>
        fold(c.name).includes(q) ||
        (qDial !== "" && /^\d+$/.test(qDial) && c.dial.slice(1).startsWith(qDial)) ||
        c.code.toLowerCase() === q)
    : COUNTRIES;

  return (
    <div className="phi-wrap" ref={wrapRef}>
      <button
        type="button"
        className="phi-prefix"
        ref={prefixRef}
        onClick={() => !disabled && setOpen(o => !o)}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Indicativo: ${country.name} ${country.dial}`}
        tabIndex={0}
      >
        <FlagImg code={country.code} name={country.name} />
        <span className="phi-dial">{country.dial}</span>
        <svg className={`phi-chevron${open ? " open" : ""}`} width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 3.5L5 6.5L8 3.5" />
        </svg>
      </button>

      <input
        id={id}
        type="tel"
        className="phi-number"
        value={localNumber}
        onChange={e => handleNumberChange(e.target.value)}
        placeholder="910 000 000"
        disabled={disabled}
        required={required}
        autoComplete={autoComplete}
      />

      {open && createPortal(
        <div
          ref={dropRef}
          className="phi-dropdown"
          role="listbox"
          aria-label="Selecionar país"
          style={{ position: "fixed", top: dropPos.top, left: dropPos.left, width: dropPos.width }}
        >
          <div className="phi-search-wrap">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8" /><path d="M21 21l-4.35-4.35" />
            </svg>
            <input
              ref={searchRef}
              type="text"
              className="phi-search"
              placeholder="Pesquisar país ou indicativo…"
              value={search}
              onChange={e => setSearch(e.target.value)}
              aria-label="Pesquisar país"
            />
          </div>
          <ul className="phi-list">
            {filtered.length === 0 && (
              <li className="phi-empty">Nenhum resultado</li>
            )}
            {filtered.map(c => (
              <li key={c.code + c.dial}>
                <button
                  type="button"
                  className={`phi-option${c.code === country.code && c.dial === country.dial ? " active" : ""}`}
                  onClick={() => selectCountry(c)}
                  role="option"
                  aria-selected={c.code === country.code}
                >
                  <FlagImg code={c.code} name={c.name} />
                  <span className="phi-name">{c.name}</span>
                  <span className="phi-code">{c.dial}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>,
        // Fora do formulário: um antepassado com overflow, transform ou filtro escondia o menu.
        document.body,
      )}
    </div>
  );
}

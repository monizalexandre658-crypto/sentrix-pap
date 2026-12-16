import type { FieldFlags } from "../../lib/documentExtraction";
import type { VehicleFormValues } from "../../types/vehicle";
import VehiclePreview from "./VehiclePreview";

interface VehicleFieldsProps {
  values: VehicleFormValues;
  onChange: (values: VehicleFormValues) => void;
  disabled: boolean;
  // Assinala os campos lidos de um documento que precisam da atenção do utilizador.
  flags?: FieldFlags;
  onFieldEdited?: (key: keyof VehicleFormValues) => void;
}

export default function VehicleFields({ values, onChange, disabled, flags = {}, onFieldEdited }: VehicleFieldsProps) {
  function update(key: keyof VehicleFormValues, value: string) {
    onChange({ ...values, [key]: value });
    onFieldEdited?.(key);
  }

  function field<K extends keyof VehicleFormValues>(key: K) {
    return {
      value: values[key],
      disabled,
      "aria-invalid": flags[key] ? true : undefined,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => update(key, event.target.value),
    };
  }

  function flagOf(key: keyof VehicleFormValues) {
    const flag = flags[key];
    if (!flag) return null;
    return (
      <span className="cc-field-flag" role="note">
        {flag.status === "missing"
          ? "Não identificado no documento. Preencha este campo."
          : flag.status === "unreadable"
            ? "O campo está no documento, mas não se consegue ler. Preencha este campo."
            : flag.note ?? "Confirme o valor."}
        {flag.status === "ambiguous" && (
          <span className="cc-field-options">
            {flag.alternatives.map((option) => (
              <button
                type="button"
                key={option}
                className="cc-field-option"
                disabled={disabled}
                aria-pressed={values[key] === option}
                onClick={() => update(key, option)}
              >
                {option}
              </button>
            ))}
          </span>
        )}
      </span>
    );
  }

  const fieldClass = (key: keyof VehicleFormValues) => `cc-field${flags[key] ? " cc-field-flagged" : ""}`;
  const maxYear = new Date().getFullYear() + 1;

  return (
    <>
    <VehiclePreview brand={values.brand} model={values.model} color={values.color} year={values.year} />
    <div className="cc-field-grid">
      <label className={fieldClass("brand")}>
        <span>Marca</span>
        <input required maxLength={60} autoComplete="off" {...field("brand")} />
        {flagOf("brand")}
      </label>
      <label className={fieldClass("model")}>
        <span>Modelo</span>
        <input required maxLength={60} autoComplete="off" {...field("model")} />
        {flagOf("model")}
      </label>
      <label className={fieldClass("plate")}>
        <span>Matrícula</span>
        <input required maxLength={16} autoComplete="off" className="cc-input-upper" {...field("plate")} />
        {flagOf("plate")}
      </label>
      <label className={fieldClass("color")}>
        <span>Cor <em>(opcional)</em></span>
        <input maxLength={40} autoComplete="off" {...field("color")} />
        {flagOf("color")}
      </label>
      <label className="cc-field">
        <span>Alcunha <em>(opcional)</em></span>
        <input maxLength={40} autoComplete="off" {...field("nickname")} />
      </label>
      <label className={fieldClass("year")}>
        <span>Ano <em>(opcional)</em></span>
        <input type="number" min={1900} max={maxYear} step={1} {...field("year")} />
        {flagOf("year")}
      </label>
    </div>
    </>
  );
}

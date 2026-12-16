import { useState } from "react";
import { resolveBrandLogo } from "../../lib/brandLogo";

export default function BrandLogo({ brand, size = "medium" }: { brand: string; size?: "small" | "medium" }) {
  const logo = resolveBrandLogo(brand);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (!logo.url || failedUrl === logo.url) {
    return (
      <span className={`cc-brand-logo cc-brand-logo-${size} cc-brand-initial`} role="img" aria-label={`Marca ${logo.name}`}>
        {logo.initial}
      </span>
    );
  }

  return (
    <img
      className={`cc-brand-logo cc-brand-logo-${size}`}
      src={logo.url}
      alt={`Símbolo ${logo.name}`}
      onError={() => setFailedUrl(logo.url)}
    />
  );
}

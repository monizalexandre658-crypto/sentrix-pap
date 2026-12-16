// Morada devolvida pela pesquisa ("Praceta de São Lázaro, Marvila, Santarém, 2000-230") → campos da tarefa.
export interface AddressLike { name: string; address: string }

/** Código postal e localidade a partir da morada devolvida pela pesquisa ("…, Santarém, 2000-230"). */
export function splitAddress(result: AddressLike): { address: string; postalCode: string; locality: string } {
  const parts = result.address.split(",").map((part) => part.trim()).filter(Boolean).filter((part) => part !== "Portugal");
  const postalIndex = parts.findIndex((part) => /^\d{4}-\d{3}$/.test(part));
  const postalCode = postalIndex >= 0 ? parts[postalIndex] : "";
  const rest = parts.filter((_, index) => index !== postalIndex);
  // Sem os códigos de distrito de duas letras ("PO", "LI") que alguns resultados trazem.
  const named = rest.filter((part) => !/^[A-Z]{2}$/.test(part));
  const locality = named.length > 1 ? named[named.length - 1] : "";
  return { address: named.slice(0, Math.max(1, named.length - 1)).join(", "), postalCode, locality };
}


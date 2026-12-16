const SERIAL_PATTERN = /^[A-Z0-9-]{4,32}$/;
const CODE_PATTERN = /^[0-9A-Za-z -]{16,24}$/;

export interface ClaimPayload {
  serial: string;
  code: string;
}

// O QR só preenche o formulário: quem decide se os dados são válidos é sempre o backend.
export function parseClaimPayload(raw: string): ClaimPayload | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }

  if (url.protocol !== "sentrix:" || url.hostname !== "claim") return null;
  if (url.searchParams.get("v") !== "1") return null;

  const serial = url.searchParams.get("serial")?.trim().toUpperCase() ?? "";
  const code = url.searchParams.get("code")?.trim() ?? "";

  if (!SERIAL_PATTERN.test(serial) || !CODE_PATTERN.test(code)) return null;

  return { serial, code };
}

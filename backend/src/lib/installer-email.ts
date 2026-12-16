import { randomInt } from "crypto";

// Domínio exclusivo das contas de instalador. Não tem caixa de correio: o email só serve para entrar em /instalador.
// Nenhum cliente se pode registar com ele (app e Google), e quem repõe a palavra-passe é a administração.
export const INSTALLER_EMAIL_DOMAIN = "inst.sentrixguard.pt";

const LOCAL_REGEX = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const LOCAL_MAX = 48;

export function isInstallerEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${INSTALLER_EMAIL_DOMAIN}`);
}

// "Tiago", "Simões da Silva" → "tiago.simoes-da-silva" (sem acentos, só letras/dígitos, pontos e hífenes).
export function emailLocalPart(firstName: string, lastName: string): string {
  const clean = (v: string) =>
    v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const local = [clean(firstName), clean(lastName)].filter(Boolean).join(".").slice(0, LOCAL_MAX).replace(/[.-]+$/, "");
  return local || "instalador";
}

export function validInstallerLocalPart(local: string): boolean {
  return local.length >= 2 && local.length <= LOCAL_MAX + 4 && LOCAL_REGEX.test(local);
}

// Palavra-passe gerada para a primeira entrada (mostrada uma vez à administração e trocada logo pelo instalador).
// Sem caracteres que se confundem (0/O, 1/l/I). 3 grupos de 4 → ~70 bits.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

export function generateInstallerPassword(): string {
  const group = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  return `${group()}-${group()}-${group()}`;
}

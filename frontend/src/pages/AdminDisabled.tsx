// Substitui pages/Admin nas compilações com VITE_ADMIN=off (ver vite.config.ts): o painel não entra no pacote.
export default function AdminDisabled(_props: { onExit?: () => void }) {
  return null;
}

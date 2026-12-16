# SentriX — publicar o servidor na internet (HTTPS)

Objetivo: o site em `https://app.<domínio>` e a API em `https://api.<domínio>`, com certificados HTTPS automáticos
(Let's Encrypt). Assim a app Android, o site e os dispositivos funcionam em qualquer rede (dados móveis, escola, rua)
e deixam de depender do PC de casa.

> Estado (2026-11-24): os ficheiros estão preparados, mas **ainda não foram executados num servidor**: falta o VPS e
> o domínio. Docker não está instalado neste PC, por isso `docker compose config` e a construção da imagem não foram
> validados aqui. O gerador de segredos foi testado numa cópia do `.env.example`.

| Ficheiro | Para quê |
|---|---|
| `docker-compose.yml` | Caddy (HTTPS), backend, PostgreSQL 18 e Redis 7, numa rede interna |
| `Caddyfile` | Certificados automáticos, cabeçalhos de segurança, `app.` e `api.` |
| `.env.example` | Modelo das variáveis (copiar para `.env` **no servidor**) |
| `gerar-segredos.mjs` | Preenche os segredos vazios do `.env` sem os mostrar no ecrã |
| `backup.sh` | Cópia diária da base de dados e dos ficheiros enviados |
| `../backend/Dockerfile` | Imagem do backend (utilizador sem privilégios) |
| `../frontend/.env.production.example` | Endereço da API para compilar o site |

## 1. Escolhas (decisão e pagamento são teus)

**Servidor (VPS):** Linux Ubuntu 24.04, de preferência com 2 vCPU, 4 GB de RAM e 40 GB de disco. O OCR dos documentos
gasta memória; com 2 GB funciona, mas pode ficar lento. Escolher um centro de dados na UE (RGPD). Exemplos de
fornecedores com planos baratos: Hetzner, Contabo, OVHcloud e netcup. Confirma o preço atual no site de cada um;
costumam ficar entre ~4 e ~8 € por mês.

**Domínio:**
- **Pago** (ex.: `sentrix.pt` ou `.com`, ~10–20 €/ano): é a opção mais profissional para a PAP.
- **Grátis para testar:** um subdomínio DuckDNS (`nome.duckdns.org`). Os nomes `app.nome.duckdns.org` e
  `api.nome.duckdns.org` também apontam para o mesmo IP, e o Caddy obtém os certificados à mesma.

**DNS:** dois registos `A`, `app` e `api`, ambos com o IP do servidor.

**Firewall:** abrir só as portas 22 (SSH, de preferência só com chave), 80 e 443.

## 2. Preparar o servidor (uma vez)

```bash
# Docker oficial (https://docs.docker.com/engine/install/ubuntu/), depois:
sudo mkdir -p /opt/sentrix && sudo chown $USER /opt/sentrix
git clone <repositório> /opt/sentrix          # ou copiar a pasta do projeto com scp
```

## 3. Configurar

```bash
cd /opt/sentrix/deploy
cp .env.example .env
docker run --rm -v "$PWD":/w -w /w node:24-bookworm-slim node gerar-segredos.mjs .env
nano .env        # preencher DOMAIN, SMTP_*, GOOGLE_CLIENT_ID (os segredos já estão preenchidos)
chmod 600 .env
```

**Guarda uma cópia do `.env` fora do servidor**, num local seguro. Sem o `PHONE_KEY_ENC_KEY` os telemóveis-chave
têm de ser registados de novo. Sem o `REPORT_SIGNING_SEED` os relatórios antigos deixam de se verificar.

Contas externas a atualizar com o domínio novo:
- **Google Cloud (Entrar com Google):** juntar `https://app.<domínio>` às origens JavaScript autorizadas.
- **Fornecedor de email (Brevo):**
  - Remetente autorizado = `SMTP_FROM`.
  - Webhook de entregas = `https://api.<domínio>/api/webhooks/delivery`, com o mesmo `WEBHOOK_SECRET`.

## 4. Compilar o site

O site é compilado com o endereço da API dentro, e o Caddy serve a pasta `frontend/dist`:

```bash
cd /opt/sentrix/frontend
cp .env.production.example .env.production && nano .env.production     # trocar <dominio>
docker run --rm -v "$PWD":/app -w /app node:24-bookworm-slim sh -c "npm ci && npm run build"
```

Se a pasta `dist` for **substituída** (apagada e criada de novo, ou trocada com `mv`) em vez de reescrita por
dentro, o Caddy continua a servir a pasta antiga até ser reiniciado: `docker compose restart caddy`.

## 4.1 Contas da equipa (administração e instalador)

Duas áreas da equipa, **separadas da app de cliente e uma da outra**:

| Área | Endereço | Contas | API |
|---|---|---|---|
| Administração | `http://localhost:8443/admin`, só por túnel SSH (ver 4.2) | só administrador | `/api/admin` (só pelo túnel) |
| Instalador | `https://app.<domínio>/instalador` | só instalador | `/api/installer` |

- Entra-se com **email e palavra-passe** (sem Google, sem PIN). O token emitido só serve na sua área: um
  administrador não entra em `/instalador` nem um instalador em `/admin`.
- Na **administração**, o **PIN** continua a ser pedido nas ações sensíveis (resolver ocorrência, gerar código, criar
  instalador, …). A **área do instalador** não usa PIN: só email e palavra-passe (concluir uma instalação não pede PIN).
- O instalador faz as instalações (verificar dispositivo, montagem, teste final, concluir, certificado); a
  administração só as acompanha (ver, cancelar, certificado).
- Contas da equipa **não entram na app de cliente**: o login, o Google e o desbloqueio respondem
  `403 STAFF_ACCOUNT`. Clientes não entram em nenhuma das áreas.
- A sessão fica só nesse separador e fecha após 15 minutos sem uso ou em **Sair**.
- Entradas e tentativas ficam na auditoria (`ADMIN_LOGIN`/`ADMIN_LOGOUT`, `INSTALLER_LOGIN`/`INSTALLER_LOGOUT`).

**Criar uma conta da equipa:** no servidor, num terminal. A palavra-passe e o PIN não aparecem no ecrã:

```bash
cd /opt/sentrix/deploy
sudo docker compose exec backend npx tsx src/scripts/create-staff.ts
```

Para repor a palavra-passe e o PIN de uma conta da equipa (por exemplo, esquecidos):

```bash
sudo docker compose exec backend npx tsx src/scripts/create-staff.ts --reset
```

O email de uma conta da equipa não pode ser o de um cliente.

**Instaladores:** criam-se no painel, em **Instaladores → Novo instalador** (nome, apelido, telefone, morada). O sistema
sugere o email `nome.apelido@inst.sentrixguard.pt` (domínio sem caixa de correio: só serve para entrar em `/instalador`;
nenhum cliente se pode registar com ele) e gera a palavra-passe, mostrada **uma única vez**. Na primeira entrada o
instalador troca-a por uma sua; até lá o servidor recusa o resto (`SETUP_REQUIRED`). Se a esquecer: ficha do
instalador → **Repor palavra-passe**, que fecha as sessões abertas. Para lhe tirar o
acesso: **Suspender**. Um cliente já não passa a instalador. Migração: `20261128000002_installer_accounts`.

**Entrada:** email e palavra-passe abrem uma sessão ligada a esse separador; cada área tem a sua.

**Dispositivos para venda:** em **Dispositivos**, criar ou gerar o código e, no mesmo ecrã, **Imprimir etiqueta (PDF)**.
A etiqueta é A6: em cima a etiqueta exterior (só a série) e, depois da linha de corte, o cartão com o QR e o código, para
dentro da caixa. A etiqueta só se gera nesse momento (o servidor não guarda o código). Ao despachar a caixa: **Marcar
enviado** (com referência da encomenda, opcional). Migrações: `20261127000001_installer_role` e
`20261127000002_device_shipping`.

## 4.2 Administração fora da internet (túnel SSH)

A administração **não existe para a internet**. Em `https://app.<domínio>/admin` e em `https://api.<domínio>/api/admin/*`
o Caddy responde 404. O Caddy só a serve na porta 8443, ligada a `127.0.0.1` no `docker-compose.yml`: não há porta
pública nova e a firewall continua só com 22, 80 e 443. Para lá chegar é preciso entrar no servidor por SSH, e o SSH só
aceita a chave (sem palavra-passe).

**Entrar (no PC com a chave SSH):**

    ssh -N -L 8443:127.0.0.1:8443 ubuntu@<IP do servidor>

Deixa esse terminal aberto e abre `http://localhost:8443/admin`. Fechar o terminal fecha o acesso. Sem HTTPS neste
endereço: o tráfego já vai cifrado dentro do SSH, e o browser trata `localhost` como seguro. Depois, a entrada normal
(email, palavra-passe e o PIN nas ações sensíveis).

**Compilar e enviar os dois sites:** `npm run build:sites` em `frontend/` gera `dist` (site público, sem a
administração) e `dist-admin` (administração, com a API no mesmo endereço). As duas pastas vão para
`/opt/sentrix/frontend/`. A área do instalador (`/instalador`, `/api/installer`) continua pública: os técnicos usam-na
no telemóvel.

**Verificação em dois passos** (quando o backend com o 2FA for publicado): na primeira entrada cada administrador ativa-a
(QR na app autenticadora, código e PIN) e recebe 8 códigos de recuperação, que só aparecem nessa altura. Telemóvel
perdido e sem códigos: `docker compose exec backend npx tsx src/scripts/create-staff.ts --reset` repõe a palavra-passe e
o PIN e desliga a verificação dessa conta.

## 5. Primeira publicação (base de dados nova)

```bash
cd /opt/sentrix/deploy
docker compose up -d postgres redis
docker compose run --rm backend npx prisma migrate deploy --config prisma7.config.ts
docker compose up -d
```

Verificar:

```bash
curl https://api.<domínio>/health                 # {"success":true,"message":"SentriX API está online"}
docker compose ps                                  # backend "healthy"
docker compose logs --tail=50 backend
```

Depois abrir `https://app.<domínio>` e criar a conta.

## 6. Dados que já existem (a base `sentrix` local)

Duas opções. **A decisão é tua**, e nenhuma se faz sem um backup verificado:

1. **Base nova no servidor** (sem os utilizadores e veículos de teste locais). É a mais simples e a recomendada
   para a PAP.
2. **Levar a `sentrix` local:**
   1. Confirmar que tem todas as migrações aplicadas (`npx prisma migrate status`).
   2. Fazer `pg_dump -Fc` no PC.
   3. Fazer `pg_restore` no servidor, numa base vazia, **antes** do `migrate deploy`.
   4. **Antes** de correr o gerador de segredos, preparar o `.env` do servidor:
      - copiar do `backend/.env` do PC o mesmo `JWT_SECRET` e o mesmo `PHONE_KEY_ENC_KEY`, para os
        telemóveis-chave já registados continuarem a funcionar;
      - apagar a linha `REPORT_SIGNING_SEED`. No PC os relatórios são assinados com uma chave derivada do
        `JWT_SECRET`, e com uma semente nova os relatórios antigos deixariam de se verificar.

      O gerador mantém os valores copiados e avisa que falta `REPORT_SIGNING_SEED`; esse aviso é esperado.

## 7. App Android a apontar para o servidor

No PC, antes de compilar a APK:

1. Em `frontend/.env.android`:
   ```
   VITE_API_URL=https://api.<domínio>
   VITE_PUBLIC_URL=https://app.<domínio>
   ```
2. Em `frontend/android/app/src/main/res/xml/network_security_config.xml`, apagar o bloco `<domain-config>` do IP
   de casa (fica só HTTPS). Em `frontend/capacitor.config.ts`, tirar `cleartext: true`.
3. Compilar e instalar: `npm run build:android`, depois `gradlew assembleDebug` e `adb install -r` (como até agora).

O CORS não afeta a app: os pedidos saem pelo lado nativo (CapacitorHttp).

## 8. Dispositivos (aprovisionamento)

No NVS do dispositivo (namespace `cfg`):

| Chave | Valor |
|---|---|
| `url` | `https://api.<domínio>` (sem `/` no fim) |
| `apn` | APN do cartão SIM (dado pela operadora ou pelo fornecedor IoT) |
| `token` | Token do dispositivo (gerado no registo do dispositivo no backend) |

Carregar também no modem a CA que assina o certificado do servidor, com o nome `sx_ca.pem`
(`ModemHttps::uploadCaCert`). Com Let's Encrypt, a raiz atual é a **ISRG Root X1**. Obter o PEM só da fonte oficial
(`https://letsencrypt.org/certificates/`) e confirmar a impressão digital antes de o usar.

## 9. Operação

**Backups diários.** No `crontab -e` do servidor:

```
15 3 * * * cd /opt/sentrix/deploy && ./backup.sh >> /var/log/sentrix-backup.log 2>&1
```

O script guarda as cópias em `/opt/sentrix-backups` durante 14 dias e confirma que cada cópia da base se lê. Copia-as
também para fora do servidor (ex.: `scp` para o PC, ou `rclone` para um armazenamento externo).

**Atualizar:**
1. `git pull`.
2. Recompilar o site se mudou (secção 4).
3. `docker compose build backend && docker compose up -d`.
4. Migrações novas: backup primeiro, depois `migrate deploy`.

**Registos:** `docker compose logs -f backend`. Os registos nunca contêm palavras-passe nem tokens.

## 10. Segurança aplicada

- HTTPS obrigatório (HSTS), com TLS 1.2 ou 1.3 (o modem SIM7600 usa TLS 1.2).
- PostgreSQL e Redis sem portas expostas à internet; Redis com palavra-passe.
- `TRUST_PROXY=1`: os limites por IP usam o IP real do cliente (atrás do Caddy).
- Backend sem privilégios (utilizador `sentrix` dentro do contentor) e com verificação de saúde.
- Segredos só no `deploy/.env` do servidor (`chmod 600`, ignorado pelo git), nunca no repositório.

## 11. App Android para download (`https://app.<domínio>/download/`)

A página está em `frontend/public/download/` e entra no site compilado. A APK e o `version.json` ficam fora do site,
em `deploy/downloads/` (ignorada pelo git), servidos pelo Caddy com o tipo `application/vnd.android.package-archive`.

**Uma vez só: criar a chave de assinatura.** Faz isto tu, no teu PC. A chave e as palavras-passe ficam só contigo:
guarda uma cópia da pasta `SENTRIX-keys` fora do PC. Sem ela, nenhuma atualização instala por cima da app já
instalada.

```powershell
New-Item -ItemType Directory -Force C:\Users\user\SENTRIX-keys
& C:\Android\jdk-21\bin\keytool.exe -genkeypair -v -keystore C:\Users\user\SENTRIX-keys\sentrix-release.jks -alias sentrix -keyalg RSA -keysize 4096 -validity 10000
```

O `keytool` pede as palavras-passe e o nome (pode ser "SentriX"). Depois cria
`frontend/android/keystore.properties` (ignorado pelo git) com:

```
storeFile=C:/Users/user/SENTRIX-keys/sentrix-release.jks
storePassword=<a palavra-passe que escolheste>
keyAlias=sentrix
keyPassword=<a palavra-passe da chave>
```

**Cada versão nova:**

1. Subir o `versionCode` (e o `versionName`) em `frontend/android/app/build.gradle`.
2. `frontend/.env.android-production`: copiar de `.env.android-production.example` (endereços do domínio).
3. Compilar a versão release:
   ```powershell
   cd C:\Users\user\SENTRIX\frontend
   npm run build:android:release
   cd android; $env:JAVA_HOME='C:\Android\jdk-21'; $env:ANDROID_HOME='C:\Android\sdk'; .\gradlew.bat assembleRelease
   cd ..; npm run publish:apk
   ```
   O `publish:apk` recusa APKs sem assinatura, assinadas com a chave de debug ou "debuggable".
4. Enviar para o servidor: `scp -r C:\Users\user\SENTRIX\deploy\downloads <utilizador>@<IP>:/opt/sentrix/deploy/`.
   O Caddy serve logo a versão nova (sem reiniciar).

A versão release só fala HTTPS (`src/main/res/xml/network_security_config.xml`). A versão debug continua a poder
ligar ao PC de casa (`src/debug/res/xml/`).

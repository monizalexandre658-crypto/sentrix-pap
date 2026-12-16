# SentriX — Estado técnico para a PAP

Atualizado em 2026-11-04. Este documento descreve o que existe de facto, não o que está previsto.

Legenda: **IMPLEMENTADO** (código escrito) · **TESTADO** (testes automáticos ou no navegador) · **VALIDADO** (confirmado em condições reais) · **SIMULADO** · **DEPENDENTE DE HARDWARE** · **PLANEADO** · **PENDENTE**.

## 1. O que é o SentriX

Um sistema de segurança automóvel com três partes:

- **Dispositivo** (ESP32 com módulo SIM7600G-H): vai dentro do carro e regista eventos.
- **Servidor** (Node.js, Express, PostgreSQL, Redis): recebe e guarda os dados e aplica as regras de segurança.
- **Aplicação web** (React, TypeScript, Vite): é o que o dono do carro usa.

```mermaid
flowchart LR
  D[Dispositivo ESP32] -- "HTTP com token do dispositivo" --> S[Servidor Express]
  U[Navegador do dono] -- "HTTP com sessão JWT" --> S
  S --> P[(PostgreSQL)]
  S --> R[(Redis: limites de pedidos)]
  U --> M[Mapas: OpenFreeMap / OpenStreetMap]
```

## 2. Tecnologias, em linguagem simples

| Tecnologia | Para que serve |
|---|---|
| React + TypeScript | Constrói o site em peças reutilizáveis; o TypeScript apanha erros antes de correr |
| Vite | Prepara o site; só carrega as partes pesadas quando são precisas |
| Node.js + Express | O programa do servidor, que responde aos pedidos |
| PostgreSQL + Prisma | A base de dados e a forma organizada de lhe aceder |
| Redis | Memória rápida que conta pedidos e trava abusos |
| JWT | "Bilhete" temporário (1 hora) que prova quem iniciou sessão |
| bcrypt / SHA-256 | Transformam segredos em hashes, para nunca os guardar em texto simples |
| Three.js | Desenha o modelo 3D do carro no navegador |
| MapLibre GL JS | Desenha o mapa e os edifícios 3D |
| Leaflet | Mapa alternativo, usado se o principal falhar |
| jsQR | Lê QR Codes nos navegadores sem leitor próprio |

## 3. Estado por funcionalidade

| Funcionalidade | Estado | Observação |
|---|---|---|
| Centro de controlo no Dashboard | IMPLEMENTADO, TESTADO | Computador, tablet e telemóvel, por emulação no navegador |
| Modelo 3D | IMPLEMENTADO, TESTADO | **Modelo genérico provisório**, gerado por `frontend/scripts/generate-car-model.mjs`; não representa o modelo real |
| Mapa MapLibre com 2D/3D | IMPLEMENTADO, TESTADO | 3D significa edifícios e inclinação; não há relevo do terreno |
| Alternativa Leaflet | IMPLEMENTADO, TESTADO | Entrou sozinha numa falha real do MapLibre durante o desenvolvimento |
| Vários veículos e edição | IMPLEMENTADO, TESTADO | Sem interface para eliminar veículos |
| Associação segura de dispositivos | IMPLEMENTADO, TESTADO | Incluindo pedidos simultâneos |
| Leitura de QR Code | IMPLEMENTADO, **PENDENTE de teste** | A leitura com câmara real nunca foi testada; testados o formato do QR e a recusa da câmara |
| Declaração de roubo | IMPLEMENTADO, TESTADO | Não contacta autoridades nem imobiliza o veículo |
| Fiabilidade temporal da localização | IMPLEMENTADO, TESTADO | Ver secção 6 |
| Histórico de eventos | IMPLEMENTADO, TESTADO | Últimos 50, no painel Histórico |
| SOS | IMPLEMENTADO, parcial | Só oferece ligar para o 112 e para o contacto de emergência; **não avisa ninguém automaticamente nem fica registado** |
| Mapas offline | **PENDENTE** | Ver secção 8 |
| Imobilizador | SIMULADO | Comandos exigem PIN; não atua em hardware |
| GNSS, LTE, acelerómetro | DEPENDENTE DE HARDWARE | Ainda sem código no firmware |

## 4. Associar um dispositivo

Conhecer o número de série não basta. Cada dispositivo tem um **código secreto de associação** com 80 bits de aleatoriedade, impresso numa etiqueta ou num QR Code.

```mermaid
sequenceDiagram
  participant U as Utilizador
  participant S as Servidor
  participant B as Base de dados
  U->>S: Dados do veículo, número de série e código
  S->>S: Verifica a sessão e o limite de tentativas
  S->>B: Bloqueia a linha do dispositivo
  S->>S: Compara o hash do código
  S->>B: Cria o veículo, associa e marca o código como usado
  S-->>U: Veículo criado
```

Regras:

- A base de dados só guarda o hash SHA-256 do código.
- Série inexistente e código errado dão exatamente a mesma resposta, para não revelar que dispositivos existem.
- Um utilizador tem no máximo 10 tentativas falhadas em 15 minutos. Não há bloqueio por dispositivo, porque isso permitiria a alguém impedir o verdadeiro dono de associar o seu aparelho.
- O código só serve uma vez e pode expirar ou ser revogado.
- O QR Code e a introdução manual usam a mesma validação no servidor.
- As tentativas ficam na tabela `AuditLog`, sem o código.

O código é emitido por `backend/scripts/issue-claim-code.ts`. Por omissão escreve em `sentrix_test`; para escrever na base principal é preciso pedir `--target sentrix`. Um dispositivo sem código emitido não pode ser associado.

## 5. Declarar roubo

1. O utilizador carrega em **Declarar roubo** e confirma.
2. O servidor verifica a sessão e a propriedade do veículo e bloqueia a linha do veículo.
3. Regista o evento `THEFT_BUTTON`, com a hora e a última posição conhecida, sem inventar coordenadas se não houver nenhuma.
4. O estado de confiança passa a Crítico e a declaração fica no histórico e na auditoria.

Repetir o pedido com a mesma chave devolve o mesmo registo, mesmo que a primeira resposta se tenha perdido. Terminar a declaração exige o PIN e a declaração continua no histórico.

Um veículo com roubo ativo não pode ser eliminado, porque isso apagaria a prova.

## 6. As horas de uma localização

| Hora | Campo | Quem a define |
|---|---|---|
| Medição | `deviceTimestamp` | O dispositivo |
| Receção | `receivedAt` | O servidor, quando chega o pedido |
| Armazenamento | `createdAt` | A base de dados |
| Última sincronização | `Device.lastSyncAt` | O servidor |

A posição mais recente é escolhida pela **hora da medição**. Assim, uma posição antiga enviada depois de uma falha de rede não substitui uma mais recente nem parece atual: aparece como "Última posição conhecida · recebida com atraso". Só uma medição recente declara o GNSS recuperado.

**Limite conhecido:** o servidor recusa horas sem fuso, horas no futuro acima de 5 minutos e posições com mais de 72 horas, mas não consegue detetar um relógio do dispositivo com um erro pequeno. A perda de GNSS também não prova interferência intencional, e a interface nunca o afirma.

## 7. Segurança

- **Sessões:** JWT de 1 hora. Ao expirar, o utilizador volta ao login com um aviso.
- **Registo incompleto:** os erros `EMAIL_NOT_VERIFIED` e `PIN_NOT_SET` levam ao passo em falta.
- **PIN:** agora é verificado ao terminar uma declaração de roubo e nos comandos do imobilizador simulado. Antes, `verifyPin` só era chamado num script de teste.
- **Propriedade:** todos os pedidos por veículo confirmam o dono; um veículo alheio devolve 404.
- **Limites de pedidos:** por IP e, na associação, por utilizador, guardados em Redis. Se o Redis falhar, os pedidos são recusados.

## 8. Mapas offline: porque ainda não existem

- **Não é permitido** usar os servidores do OpenStreetMap para descarregar mapas para uso offline.
- O OpenFreeMap permite descargas até 3.000 tiles ou 50 MB, com um máximo de 4 pedidos paralelos e um User-Agent próprio.
- A solução proposta é um ficheiro PMTiles com a região pretendida, servido pelo próprio site, mais um service worker para o site abrir sem rede.
- **Falta:** obter o ficheiro de dados e medir o seu tamanho. Até passar um teste sem Internet, esta funcionalidade não pode ser apresentada como existente.
- Mapa offline e localização offline são coisas diferentes: sem rede, o mapa pode abrir, mas a posição continua a ser a última recebida.

## 9. Firmware: o que existe

**Existe, por testar em hardware:** caixa negra em LittleFS, gravação com verificação CRC, identidade e sequência monótona em NVS, gestão de espaço e sincronização de eventos por WiFi (prova de conceito).

**Não existe:** comandos para o SIM7600G-H, leitura de GNSS, acelerómetro, envio de posições, criação de eventos no ciclo principal, e nenhuma fonte de hora.

Problemas a resolver quando houver ferramentas para compilar:

1. **Sem fonte de hora:** sem NTP ou GNSS, os eventos sairiam com a hora errada e seriam recusados pelo servidor.
2. **Resposta `error` do servidor:** o firmware volta a enviar para sempre, em vez de pôr em quarentena erros definitivos como `INVALID_TYPE`.
3. **Velocidade:** o módulo devolve nós, o servidor espera km/h, e não existe conversão.
4. **Endereço fixo:** `192.168.1.100` só funciona na rede local.

O PlatformIO não está instalado neste computador: **nenhum teste de firmware foi executado** e o firmware não foi alterado nesta fase.

## 10. Testes

```bash
# Backend, só em sentrix_test
npx tsx --env-file=.env.test --test --test-concurrency=1 tests/unit/*.test.ts tests/integration/*.test.ts

# Frontend
npm run test
npx oxlint .
npm run build
```

Último resultado (2026-11-04): backend com 260 testes, 260 aprovados; frontend com 7 testes de lógica, 7 aprovados; TypeScript e build sem erros; o lint só tem avisos.

**Por testar:** rotação do 3D por toque (com rato está testada), chamadas a partir do botão SOS, leitura do QR com câmara real, telemóveis e tablets reais (só emulação), atualização do marcador no mapa em movimento, e firmware.

O simulador (`simulator/`) exercita a API como se fosse um dispositivo. Os dados dele são **SIMULADOS** e a interface identifica-os.

Dados de demonstração: `npx tsx scripts/seed-demo.ts` (recusa correr fora de `sentrix_test`).

## 11. Custos e dependências externas

| Serviço | Custo | Risco |
|---|---|---|
| OpenFreeMap | Gratuito, sem chave | Sem garantia de serviço; existe a alternativa Leaflet |
| Tiles OpenStreetMap | Gratuito, com regras | Pode bloquear uso abusivo; só usado na alternativa |
| Brevo | Gratuito até 300 emails por dia | Limite diário |

## 12. Limitações atuais

- O modelo 3D é genérico: muda a cor, não a forma, consoante o veículo.
- O 3D do mapa não inclui relevo.
- Desvio antigo entre o schema e a base de dados: a chave `Device_vehicleId_fkey` impede eliminar um veículo com dispositivo associado.
- As tentativas de PIN ficam em memória do servidor e perdem-se ao reiniciar.
- Uma posição manual (`POST /api/vehicles/:id/location`) pode ser enviada pelo dono; a interface identifica-a como manual.

# SentriX: telemóvel do dono como chave

Estado: fases 1 a 3 feitas (lógica e serviço Bluetooth do firmware, backend). A fase 2 compila no ambiente `lilygo-ble` (NimBLE, ESP-IDF 5.5), mas ainda não foi testada na placa. Fase 4 (app Android) feita (2026-11-24): registo, cofre, Bluetooth, revogação e chave em segundo plano (serviço com notificação). Falta o teste com a placa e no telemóvel.

## Ideia

Em modo Protegido, a ignição ligada só é "normal" se o telemóvel do dono, **desbloqueado pelo dono**, estiver no carro. Cobre o relay attack, a programação de chaves pela OBD e a injeção CAN sem os ter de reconhecer: todos acabam com o motor ligado sem o dono. Custo de hardware: 0 € (o ESP32 tem Bluetooth).

## Protocolo (lib/sxkey)

- O dispositivo envia um desafio: contador + 16 bytes aleatórios. Vale 5 s e é usado uma vez por tipo de prova.
- A app responde com HMAC-SHA256 sobre `"SXK2" | tipo | id do dispositivo (16 B) | desafio (16 B) | contador (4 B) | flags | latE7 | lonE7 | precisão (m) | velocidade (dm/s)` (54 bytes). O contexto do telemóvel (posição e movimento) vai dentro da parte assinada, por isso quem retransmite o sinal não o consegue alterar.
  - **PRESENCE**: chave sem exigência de desbloqueio. Prova só que o telemóvel está perto.
  - **AUTH**: chave no Android Keystore com `setUnlockedDeviceRequired(true)` (só com o ecrã desbloqueado) e `setUserAuthenticationParameters(120, …)` (até 2 min depois da autenticação). A app pede ao dono que ative o "Bloqueio por deteção de roubo" do Android: arrancar o telemóvel da mão bloqueia o ecrã e a chave deixa de funcionar.
- Os segredos (32 B cada) são gerados pelo servidor. A app importa-os para o Keystore e apaga a cópia em claro. O dispositivo recebe a lista de telemóveis autorizados pela sincronização que já existe com o servidor (a mesma dos modos). Para revogar, o servidor deixa de enviar esse telemóvel.

## Regras (KeyMonitor)

| Evento | Quando |
|---|---|
| `IGNITION_WITHOUT_KEY` | Ignição ligada e nenhuma prova AUTH até 30 s depois (conta uma AUTH até 60 s antes). Indica se o telemóvel do dono estava presente mas bloqueado. |
| `PHONE_FORGOTTEN` | Estacionado há 5 min, sem movimento, com o telemóvel do dono presente desde que estacionou. |
| `PHONE_LEFT_MOVING` | Ciclo autorizado, carro em andamento, e o telemóvel deixou de responder há 20 s (roubo com violência, relay que perdeu o alcance, ou telemóvel sem bateria). |
| `RELAY_SUSPECTED` | Durante o uso: 2 respostas seguidas com o telemóvel a mais de max(300 m, precisões + 100 m) do carro, ou 3 respostas seguidas com o carro a ≥ 20 km/h (GNSS) e o telemóvel parado. Anula a autorização do ciclo. |
| `MOVING_WITHOUT_KEY` | Sem sensor de tensão: o carro anda (acelerómetro ou GNSS ≥ 10 km/h) há 60 s sem prova AUTH. O episódio só acaba após 5 min parado. |

A regra "sair e voltar" deixou de contar para a chave. Com a exigência de desbloqueio já não é precisa, e daria falsos alarmes quando o dono desliga e volta a ligar o motor sem sair do carro. Fica só como `PHONE_FORGOTTEN`.

## Fases

1. **Firmware, lógica (feito)**: `lib/sxkey` (SHA-256, HMAC, desafio-resposta v2 com contexto assinado, regras incluindo relay e "em movimento sem chave") e `test/test_phonekey.cpp` (K01–K25, vetores NIST e RFC 4231). Mutações: 45/46 apanhadas na v2; a que resta (L8) é equivalente.
2. **Firmware, serviço**: servidor GATT Bluetooth (BLE) no ESP32, gerador aleatório do hardware, eventos novos na caixa negra com modo e alerta, receção da lista de telemóveis. Desligado por defeito (`PHONEKEY_ENABLED 0`). Em modo Oficina não há alerta.
3. **Backend**:
   - Telemóveis registados (registar, listar, revogar, segredos cifrados em repouso).
   - Lista enviada ao dispositivo.
   - Tipos de evento novos (migração).
   - Emails.
   - PIN de coação (parece desligar a proteção, mas põe o carro em modo roubo e avisa em silêncio).
   - Guardiões e cadeia de avisos.
   - Revogação "telemóvel roubado" a partir de outro aparelho.
4. **App Android (Capacitor)**:
   - Embrulha a app React que já existe.
   - Plugin próprio em Kotlin para o Keystore (HMAC com exigência de desbloqueio).
   - Bluetooth em segundo plano com serviço em primeiro plano (notificação permanente).
   - Precisa de instalar Capacitor, o plugin BLE, o JDK e o Android SDK (Android Studio): instalação autorizada pelo utilizador.
   - **Feito (2026-11-24):**
     - `frontend/src/lib/phoneKeyProtocol.ts`: desafio, mensagem SXK2 e prova de 47 bytes. Um vetor de referência
       foi aceite pelo verificador do firmware (`KeyVerifier`, compilado com g++): 40/40 provas aceites, e as
       adulteradas e repetidas recusadas.
     - Plugin do cofre em Java (`android/app/src/main/java/pt/sentrix/app/PhoneKeyPlugin.java`, sem dependências
       novas). PRESENCE sem exigências; AUTH com desbloqueio obrigatório e janela de 120 s após a impressão digital
       ou o código. Só Android 11 ou mais recente, e só com bloqueio de ecrã.
     - Os segredos vão da resposta do registo diretamente para o cofre. No telemóvel fica só o índice, o
       identificador do dispositivo e o número de série. Se o cofre recusar, a chave criada é revogada logo.
     - `frontend/src/services/phoneKey.ts`: procura "SentriX-XXXX" e lê os desafios notificados. Envia PRESENCE em
       cada desafio novo; "Sou o dono" envia AUTH duas vezes (no desafio atual e no seguinte).
     - Painel "Chave" no menu: registar este telemóvel, ligar e desligar, provas enviadas e revogação com PIN (com
       "roubado").
   - **Feito (fase 5, 2026-11-24): chave em segundo plano**
     - `PhoneKeyService.java`: serviço em primeiro plano (tipo connectedDevice, e location se houver permissão), com
       Bluetooth nativo. Procura de baixo consumo pelo "SentriX-XXXX" e liga-se sozinho. Responde a cada desafio
       com PRESENCE, que funciona com o ecrã bloqueado. Se a ligação cair, volta a procurar. A posição usada é a
       última conhecida (com menos de 2 min); não pede posições novas.
     - Notificação com "Desbloquear" (`UnlockActivity`: impressão digital ou código; a seguir sai a prova AUTH,
       no desafio atual e no seguinte) e "Parar".
     - `PhoneKeyProtocol.java`: o mesmo protocolo, testado em JUnit com o vetor aceite pelo firmware.
     - No ecrã "Chave", o interruptor "Chave em segundo plano". Revogar a chave deste telemóvel também pára o
       serviço.
   - **Falta:**
     - Ligar sozinho depois de reiniciar o telemóvel (de momento é preciso abrir a app e ligar o interruptor).
     - Testar com a placa (o firmware não confirma por Bluetooth se aceitou a prova: vê-se no Serial e nos Eventos).

## Limites e como foram reduzidos (sem custo)

- **Telemóvel desbloqueado roubado:** chave só com o ecrã desbloqueado, janela de 2 min e bloqueio do Android por deteção de roubo. Sobra o dono ser obrigado a desbloquear: PIN de coação (fase 3).
- **Relay:** não é impedido; é detetado quando o carro arranca (`PHONE_LEFT_MOVING` ou `RELAY_SUSPECTED`). Sobram os segundos antes de o carro andar, com o telemóvel a poucos metros.
- **Segredos no ESP32:** segredos únicos por carro e por telemóvel, rodados pelo servidor (fase 3), e o alerta da caixa aberta antes de alguém chegar à placa. Encriptação da flash e arranque seguro só nas unidades finais (queimam fusíveis, irreversível). Proteção total só com chip seguro (ATECC608, versão comercial).
- **Sem sensor de tensão:** regra `MOVING_WITHOUT_KEY` pelo acelerómetro e pelo GNSS. Reconhecer o motor ligado pela vibração fica para medições num carro real.
- iPhone fica para depois: precisa de Mac e de conta de programador Apple, e o Secure Enclave usa ECDSA P-256 em vez de HMAC.
- A posição do telemóvel é usada só para comparar com a do carro no próprio dispositivo; não precisa de ir para o servidor (RGPD: minimização).

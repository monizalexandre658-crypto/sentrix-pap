# Como testar a deteção de adulteração (caixa negra verificável)

Objetivo: mostrar, por exemplo na PAP, que **se alguém mexer num evento depois de ele ser selado, o QR denuncia**. A página de verificação passa de **"Íntegro"** para **"Adulterado, evento n.º X"**. Quando se desfaz a alteração, volta a dizer "Íntegro".

> Faz isto **num veículo de demonstração**, nunca num caso real. A alteração é feita à mão na base de dados e desfaz-se no fim (passo 6). **Não apagues eventos**: um evento apagado não se recupera.

## O que vais precisar

- O backend e o site a correr, como de costume.
- O `psql`, que vem com o PostgreSQL 18: `C:\Program Files\PostgreSQL\18\bin\psql.exe`.
- A palavra-passe do utilizador da base de dados (és tu que a escreves; o `psql` pede-a).

## Passo 1: gerar o relatório

1. Na app, carrega em **Relatório**, escolhe o período e depois **Gerar relatório**.
2. Copia o **link de verificação**. Tem este formato:
   `https://…/verificar/AbCdEfGhIjKlMnOpQrStUv#h=…`
   O **token** é a parte entre `/verificar/` e `#`. Neste exemplo é `AbCdEfGhIjKlMnOpQrStUv`.
3. Abre o link (ou lê o QR com o telemóvel). Deve aparecer **"Íntegro"**.

## Passo 2: entrar na base de dados

Numa janela do PowerShell:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h localhost -U postgres -d sentrix
```

Se usas outro utilizador da base, troca `postgres`. Escreve a palavra-passe quando for pedida. O cursor passa a ser `sentrix=#`.

## Passo 3: ver os eventos do relatório

Cola isto, trocando `O_TEU_TOKEN` pelo token do passo 1:

```sql
SELECT s.seq AS "n.º", e.id, e.type, e."occurredAt"
FROM "OccurrenceReport" r
JOIN "EventSeal" s ON s."vehicleId" = r."vehicleId" AND s.seq BETWEEN r."fromSeq" AND r."toSeq"
JOIN "VehicleEvent" e ON e.id = s."eventId"
WHERE r.token = 'O_TEU_TOKEN'
ORDER BY s.seq;
```

Aparece uma tabela. A coluna **n.º** é o número que a página de verificação mostra; a coluna **id** é o número interno do evento. **Escolhe um evento e aponta o id.** Por exemplo, n.º 4 com id 1234.

## Passo 4: adulterar (mudar a hora do evento em 1 minuto)

Troca `1234` pelo id que apontaste:

```sql
UPDATE "VehicleEvent" SET "occurredAt" = "occurredAt" + interval '1 minute' WHERE id = 1234;
```

Deve responder `UPDATE 1`. É o tipo de alteração que um batoteiro faria: "o carro só se mexeu um minuto depois".

## Passo 5: ver a deteção

Recarrega a página do link (ou lê outra vez o QR). Agora mostra:

- **"Adulterado, evento n.º 4"** a vermelho;
- a linha 4 e as seguintes assinaladas: a corrente partiu-se a partir dali.

Porque funciona: a página recalcula no próprio navegador o código (SHA-256) de cada evento a partir dos dados. A hora mudou, por isso o código já não bate com o selo, e o fim da corrente já não bate com o código que está **dentro do QR**. Esse código nunca esteve no servidor, por isso quem mexeu na base não o consegue acertar.

## Passo 6: desfazer (obrigatório)

```sql
UPDATE "VehicleEvent" SET "occurredAt" = "occurredAt" - interval '1 minute' WHERE id = 1234;
```

Recarrega a página: volta a **"Íntegro"**. Para sair do `psql`, escreve `\q`.

## Variações para a demonstração

| Alteração | SQL (adulterar) | SQL (desfazer) |
|---|---|---|
| Hora do evento | `… "occurredAt" = "occurredAt" + interval '1 minute' …` | `… - interval '1 minute' …` |
| Tipo do evento (ex.: esconder uma ignição sem chave) | `UPDATE "VehicleEvent" SET type = 'IGNITION_ON' WHERE id = 1234;` | voltar a pôr o tipo original, que viste no passo 3 (o tipo novo tem de ser diferente do original, senão nada muda) |

Evita mudar a posição (latitude/longitude) somando e subtraindo um número: as contas com casas decimais podem não voltar exatamente ao valor inicial, e o relatório ficaria "Adulterado" para sempre.

## E o PDF enviado por email?

O PDF tem a frase "Verificação feita pelo servidor ao gerar este PDF: Íntegro". Isso é só a fotografia do momento do envio. Se alguém adulterar depois, o PDF continua a dizer "Íntegro". No entanto, **o QR desse mesmo PDF** abre a página, e a página mostra "Adulterado". É por isso que o PDF diz que a prova é a verificação pelo QR e não o papel. É um bom ponto para explicar ao júri.

## Testar sem tocar na base principal

Os testes automáticos fazem o mesmo na base `sentrix_test`, sem tocar na tua:

```powershell
cd C:\Users\user\SENTRIX\backend; Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue; npx tsx --env-file=.env.test --test tests/integration/event-ledger.test.ts
```

Os testes LG6 e LG7 alteram um evento, apagam outro e reescrevem tudo no servidor, e confirmam que cada caso é detetado (no último, é o código do QR que denuncia).

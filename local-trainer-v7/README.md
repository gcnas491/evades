## v7 - cerebro NEURAL

A Jogadora agora tem uma rede neural de verdade (108 entradas -> 64 -> 64 -> 9 acoes), treinada no navegador.
A VISAO transforma os pixels em numeros (inimigos em 16 direcoes, paredes, objetivo) e a rede decide a tecla.

Fases (trocam sozinhas; da para travar no painel):
1. **imitacao** - o brain.js (professor) joga e a rede copia cada decisao. A Examinadora ainda conserta o professor a cada morte.
2. **dagger** - a rede joga e o professor corrige cada decisao dela.
3. **reforco** - a rede joga sozinha e aprende com recompensa (avancar, sobreviver, nao chegar perto, nao morrer, nao parar).

A Examinadora (Qwen no Ollama) vira PROFESSORA da rede: a cada 10 vidas ela le as estatisticas e ajusta
hiperparametros e recompensas (aula). Se a aula piorar a rede, e desfeita sozinha. No chat, fora da imitacao,
o que voce escreve vira um pedido de aula. Pesos ficam em data/neural (versoes, melhor cerebro, rollback).


# Laboratório Evades IA v5: IA Jogadora + IA Examinadora

Treino 100% local. A **Jogadora** joga o sandbox Ravel olhando só os pixels da tela. A cada morte, a **Examinadora** (o seu `qwen2.5-coder:7b` no Ollama) descobre por que ela morreu, reescreve o cérebro da Jogadora, testa a mudança, guarda um backup e desfaz sozinha se a versão nova jogar pior.

## Instalação

1. Coloque esta pasta ao lado da sua `ravel-sandbox` (ex.: `evades/local-trainer-v5/` e `evades/ravel-sandbox/ravel-main/`). Se ficar em outro lugar, ajuste `ravel_dir` no `config.json`.
2. Precisa de: Python 3.10+, Node.js LTS (`node` no PATH), Ollama com `qwen2.5-coder:7b`.
3. Rode `iniciar-laboratorio.bat`. Ele abre o painel e o jogo em modo treino.

Não precisa do Tampermonkey: o servidor carrega a Jogadora v5 no lugar do `ai-pixel-test.user.js` antigo quando você abre o jogo por `http://127.0.0.1:8766/jogo/index.html?train=1`.

## Como funciona o ciclo

1. **Jogadora** (`player/evades-ai-jogadora.user.js`): visão por pixels, movimento e upgrades. Guarda uma *caixa-preta* com os últimos ~4 s do que viu (inimigos detectados, velocidades estimadas, paredes ao redor, direção escolhida e custos).
2. **Observador** (dentro da Jogadora): lê **só** `deathCounter` e `inMenu`. Quando o contador sobe, envia a caixa-preta para `POST /api/death`. Se cair no menu, clica em "Enter game" sozinho (auto-reset).
3. **Examinadora** (`examiner/`):
   - faz um diagnóstico rápido da causa (inimigo rápido, encurralada na parede, reação tardia, cercada, indecisa, parada, não vista...);
   - manda ao modelo o diagnóstico, os últimos quadros e o `brain.js` atual, pedindo a correção no formato `SEARCH/REPLACE`;
   - valida: tokens proibidos (nada de `game`, `fetch`, `eval`, `deathCounter`...), limites dos `OVERRIDES`, `plan()` executando;
   - roda um **replay** da morte atual + as últimas 40 mortes + 4 cenários sintéticos (dasher frontal, cruzamento rápido, corredor estreito, encurralada na parede). Só aceita se melhorar a morte atual sem criar colisão nova nas outras e sem ficar lenta;
   - se o modelo errar 3 vezes, aplica um ajuste numérico de reserva para aquela causa (também testado).
4. **Versão nova**: backup da atual em `backups/brain_vNNNN_data.js`, grava `player/brain.js` com `// @brain-version N+1` e registra em `changelog.jsonl`. O navegador baixa e troca o cérebro sozinho em até 3 s, sem recarregar a página.
5. **Observação no jogo**: as próximas 6 mortes da versão nova são comparadas com a anterior. Se ela viver menos de 85% do tempo (mediana), volta sozinha. Se o navegador recusar o código, também volta na hora.

## Desfazer (rollback)

- Pelo painel: lista de backups → "Voltar para vN".
- Pelo terminal: `python examiner/examiner.py rollback 7`
- Histórico: `python examiner/examiner.py historico`

Rollback nunca apaga nada: ele vira uma versão nova com o conteúdo antigo.

## Onde o Cline entra

O Cline com o Llama serve para **você** evoluir o código do laboratório. A Examinadora automática roda sozinha pelo `examiner/server.py`, chamando o Ollama direto. O arquivo `.clinerules` passa ao Cline as regras do projeto (só pixels, portas, limites, upgrades).

## Comandos úteis

| Comando | O que faz |
|---|---|
| `python examiner/examiner.py testar` | replay da versão atual em todos os cenários |
| `python examiner/examiner.py analisar data/deaths/00012.json` | reexamina uma morte manualmente |
| `node tools/brain_tool.js check player/brain.js` | valida o cérebro |
| `python -m unittest discover tests` | testes do laboratório |

## Configuração (`config.json`)

`model`, `num_ctx` (12288, igual ao seu Ollama), `llm_timeout_s` (900: na CPU uma resposta leva alguns minutos), `probation_deaths`, `probation_min_ratio`, `regression_scenarios`, `max_plan_ms`, `heuristic_fallback`, `git_commit` (desligado).

Enquanto a Examinadora pensa, ou enquanto uma versão está em observação, as mortes novas são guardadas como cenários de teste mas não geram mudança. Assim, cada mudança é julgada isoladamente.

## Limitações conhecidas

- **Calibração da visão**: no teste automático a escala foi estimada em 18 px/tile. Se as mortes aparecerem como "não_visto" ou com folga alta no instante da morte, fixe a escala no campo px/tile do painel da IA.
- **Upgrades**: a compra é confirmada comparando os pixels da barra inferior antes e depois da tecla. Ajuste `upgradeSpeedBuys` e `upgradeRegenBuys` no `CFG` se o seu nível inicial for diferente de 1.
- **Replay**: é uma reconstrução aproximada (inimigos em linha reta e paredes vistas em 8 direções). Por isso existe a observação no jogo como juiz final.
- Esta versão é só para o laboratório local. O servidor oficial não faz parte dela.

---

## Novidades da v5.1: a Examinadora agora também mexe na VISÃO

A Jogadora passou a ter **dois arquivos editáveis**, cada um com versão e backup próprios:

| Arquivo | O que controla | Quando a Examinadora mexe |
|---|---|---|
| `player/brain.js` | como ela se move (desvio, paredes, objetivo) | mortes com inimigo visto (margem curta, encurralada, dasher…) |
| `player/vision.js` | como ela enxerga a tela (só pixels) | mortes `nao_visto` (o inimigo que matou não foi detectado) |

- Toda mudança grava o arquivo anterior em `backups/` (`brain_v0031_….js`, `vision_v0002_….js`) e entra no `changelog.jsonl`.
- A visão nova só é aceita se, nos quadros de teste (`tools/vision_tool.js`), achar mais inimigos sem criar inimigos falsos, sem piorar as paredes e sem ficar lenta. Depois ela fica em observação no jogo (6 mortes) e volta sozinha se a Jogadora viver menos.
- Na morte, a Jogadora agora manda as **cores que estavam perto dela** e quanto de cada cor a visão marcou como inimigo. É assim que o qwen descobre qual cor ela não está enxergando.
- Observer, telemetria, servidor e portas continuam travados: o qwen não consegue editar nada disso.

Voltar uma versão:
```powershell
python examiner\examiner.py historico
python examiner\examiner.py rollback 12          # cérebro
python examiner\examiner.py rollback visao 3     # visão
python examiner\examiner.py testar-visao         # nota da visão atual
```
Ou pelo painel, na tabela de backups.

Outras correções da v5.1:
- Visão nova (v1): enxerga inimigos encostados na parede e inimigos encostados uns nos outros (antes sumiam), e ignora a faixa amarela de saída e auras.
- Caixa-preta: descarta os 120 ms finais (o sandbox teletransporta o jogador no instante da morte, o que estragava o diagnóstico).
- Upgrades: quando Speed chega no máximo, passa para Regen e depois habilidades (antes podia ficar travado tentando Speed).

## Novidades da v5.2: o OLHEIRO assiste os 4 segundos antes da morte

- A cada 0,5 s a Jogadora guarda um quadro da tela do jogo (só pixels do canvas). Na morte, os ~8 quadros
  dos últimos 4 s vão para o servidor e ficam em `data/clips/<morte>/`.
- O **olheiro** (`qwen2.5vl:7b`, modelo de visão do Ollama) assiste esses quadros e descreve o que
  aconteceu: qual inimigo matou, de onde veio, qual foi o erro dela e o que ela devia ter feito.
- A **Examinadora** (`qwen2.5-coder:7b`) lê essa descrição junto com a caixa-preta e agora responde
  só **números em JSON** (ex.: `{"motivo": "...", "mudancas": {"hardMargin": 0.34}}`). O laboratório
  escreve o código, testa, faz backup e coloca em observação, como antes. Isso acaba com as rejeições
  "resposta sem blocos SEARCH/REPLACE válidos", que eram o motivo de quase nada mudar.
- O painel mostra o vídeo da última morte e o que o olheiro viu, para você conferir se ele entendeu certo.

Configuração nova (`config.json`):
- `vision_model`: modelo do olheiro. `""` desliga o olheiro.
- `vision_keep_alive`: `0` descarrega o olheiro da memória logo depois de usar (bom para 16 GB de RAM).
- `edit_mode`: `"json"` (padrão, só números), `"misto"` (números e, na última tentativa, código livre)
  ou `"livre"` (só código, como na v5.1).

Na CPU o olheiro leva de 1 a 4 minutos por morte. Para testar só ele numa morte salva:
`python examiner\examiner.py olhar 03100`


## Novidades da v5.3: juiz honesto

Na v5.2 o teste que julga as mudanças da Examinadora estava viciado dos dois lados:
- **morte impossível** (a reconstrução por pixels já começava com a Jogadora *dentro* de um inimigo, folga -2.96):
  toda resposta do qwen era reprovada, até uma resposta perfeita, e a mesma morte voltava várias vezes;
- **morte não reproduzida** no replay: toda mudança era aprovada "se não piorasse", e quem decidia era o sorteio das 6 mortes de observação.

O que mudou:
1. **Auditoria de cada morte** (`node tools/brain_tool.js audit`), sem depender do cérebro: o caminho real bateu? começou dentro de um inimigo? alguma direção escapa?
2. **Morte impossível** → não vai pro qwen (economiza minutos de CPU), sai dos testes (`data/scenarios_descartados/`, nada é apagado).
   Se havia um "inimigo gigante" colado nela e o olheiro **não** viu um inimigo gigante no vídeo, a visão recebe um ajuste de `maxTiles` para baixo desse tamanho (testado nos quadros de teste e em observação no jogo como qualquer versão).
3. **Morte não reproduzida** → não promove nada; fica só como teste de regressão.
4. **Só promove** quando o cérebro atual *repete* a morte no replay e o novo *sobrevive*, sem criar colisão nas mortes antigas válidas.
5. **Replay com atraso de reação** (`replay_delay_ms`, padrão 72 ms): no jogo a tecla só faz efeito depois da captura da tela + decisão. Sem isso o replay era otimista e o cérebro "desviava" de mortes que foram reais.
6. O olheiro agora responde também `inimigo_gigante_perto` (true/false).

Comandos novos:
```powershell
python examiner\examiner.py auditar          # quantas mortes salvas sao testes validos
python examiner\examiner.py auditar mover    # tira as impossiveis dos testes (rode uma vez depois de atualizar)
```

Configuração nova (`config.json`):
- `replay_delay_ms` (72): atraso de reação no replay. Se o `auditar` disser que o cérebro atual repete poucas das mortes válidas, suba para 100–150.
- `repro_tol` (0.1): folga abaixo da qual o caminho real conta como batida.
- `impossible_early_ms` (300): se nenhuma direção escapa antes disso, a morte é impossível.
- `max_enemy_r` (2.5): raio (tiles) a partir do qual um inimigo é suspeito de ser falso.

Espere **menos versões novas** que antes: agora cada uma é provada no replay em vez de sorteada.

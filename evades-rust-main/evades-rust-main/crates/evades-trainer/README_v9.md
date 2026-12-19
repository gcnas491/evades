# v9 — Etapa 1: simulador sem tela

O `evades-trainer` roda o Central Core do evades-rust sem tela, 100% local. Ele não conecta em nenhum servidor.

## O que mudou no evades-rust
- `evades-sim`: o mundo agora é **copiável** (`Clone`), a base da Professora Vidente e do rebobinar. Os mapas ficam compartilhados entre as cópias, então copiar sai barato.
- O catálogo de mapas (`regions.json`) é lido uma vez só. Antes, cada mundo novo relia 5 MB.
- `set_max_stats`: o herói começa com velocidade 510 (17) e regen 7, sem pontos.
- Novo programa `crates/evades-trainer` (licença MIT; o aviso de autoria do evades-rust foi mantido).

## Comandos (na pasta do evades-rust)
| Comando | O que faz |
|---|---|
| `target\release\evades-trainer determinismo` | Confere: mesma semente + mesmas teclas = mesmo jogo; uma cópia segue igual ao original; mexer na cópia não muda o original |
| `target\release\evades-trainer prova --sementes 1-20 --politica deriva` | Banca fixa: cada prova começa na Área 1 e para na 1ª morte ou nas 40 áreas |
| `target\release\evades-trainer velocidade --mundos 12` | Mede passos por segundo e cópias por segundo no seu 5700G |
| `cargo test --release -p evades-trainer` | Testes automáticos da etapa 1 |

As políticas `direita`, `aleatoria` e `deriva` são linhas de base burras, só para testar o motor. Quem joga de verdade vem nas etapas 3 e 4.

Cada resultado sai como uma linha JSON. O atualizador guarda as medições em `data/v9/etapa1.jsonl`.

# v9 — Etapa 2: tela desenhada + visão em pixels

- `render.rs` desenha o quadro que o Tampermonkey capturaria: chão branco com grade, zona segura cinza, faixas amarelas, fora-da-área cinza escuro, inimigos com as cores reais do jogo (`data/render.json`) e contorno, pellets coloridos, herói com nome e barra, HUD e minimapa. Ele também suja a imagem: bordas suavizadas, variação de brilho e ruído.
- Câmera igual à do jogo: 1280 px = 40 tiles. A 720 px de largura (`visionMaxWidth`) dá 18 px por tile.
- A Jogadora recebe só os pixels (`.rgba`). A verdade (`.json`) fica separada e só a calibração lê.

| Comando | O que faz |
|---|---|
| `evades-trainer quadros --saida ..\data\v9\quadros --areas 1-40 --por-area 30` | Gera quadros desenhados das 40 áreas do Central Core (alguns também em `.png` para você olhar) |
| `evades-trainer reais --entrada ..\data\clips --saida ..\data\v9\reais` | Converte os JPG dos clipes reais para a calibração |
| `node v9\calibrar_visao.js` (na pasta evades) | Passa os dois pela MESMA `player/vision.js` e salva `data/v9/calibracao.json` |

Atraso de 50 a 150 ms e quadros perdidos entram no laço de treino, na etapa 4.

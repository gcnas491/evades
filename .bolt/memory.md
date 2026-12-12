# Project memory

## Product intent & audience

- Projeto: simulação de rede neural que aprende a jogar um jogo bullet hell, rodando no navegador (framework Vite + React, sem backend de treino).
- Público: o próprio desenvolvedor/usuário assistindo a IA aprender; valor está em observar a evolução ao vivo (apelo visual e didático).
- Escopo proposto (pendente de confirmação): jogo de sobrevivência (nave desvia de padrões de balas, sem tiro do jogador) + rede neural evolutiva (neuroevolução por gerações) rodando localmente no browser.
- Entradas da rede planejadas: posição do jogador, direções/distâncias das balas mais próximas (radar setorial), proximidade das bordas. Saída: movimento em 8 direções.
- Treino paralelo: dezenas de agentes simultâneos na tela; modos "Treinar" (multiagente + gráfico de evolução) e "Assistir" (melhor cérebro em arena grande).
- Persistência planejada em banco de dados: histórico de gerações (pontuação média/recorde), melhor cérebro por sessão, continuação de treino entre sessões, ranking de sobrevivência.

## Brand personality & voice

- Tom do produto: técnico mas acessível, focado em "ver a IA ficar boa" — progresso visível gera engajamento.
- Comunicação na interface em português (usuário escreve em português).

## Visual design & UX direction

- Estética arcade/neon inferida: balas com efeito de brilho (glow), arena em tela cheia, fundo escuro de alto contraste para legibilidade dos projéteis.
- HUD do jogo: barra de vida, cronômetro de sobrevivência, pontuação por sobrevivência/graus de risco.
- Painel de estatísticas ao vivo: geração atual, recorde, pontuação média, gráfico de progresso por geração.
- Controles de treino: velocidade (normal/rápido/ultrarrápido), pausar, salvar melhor cérebro, resetar.
- Dois modos de tela distintos (treino multiagente vs. visualização single-agent) — layout deve acomodar densidade visual alta sem poluir.

## Decisions, constraints & rationale

- Neuroevolução genética proposta (população paralela + reprodução dos melhores) por ser eficaz e visualmente atrativa no navegador; alternativa (RL por recompensas) ainda não descartada — aguardando resposta do usuário.
- Stack: manter Tailwind + lucide-react (conforme instruções globais em `.bolt/prompt`); sem pacotes extras de UI/ícones; alias `@/` para imports.
- Rede neural deve ser leve e rodar no cliente (sem dependências de ML server-side); implementação própria ou mínima preferida.
- Dificuldade do jogo escala com o tempo; padrões de bala variados (leques, espirais, mirados, paredes).

## Open questions & assumptions

- Pendente confirmação do usuário: (1) aprendizado por gerações vs. outra abordagem; (2) jogo só de sobrevivência ou com inimigos/tiros do jogador; (3) visualização multiagente vs. tela limpa com um agente.
- Assume-se que "salvar no banco de dados" se refere à camada de persistência disponível no ambiente Bolt; mecanismo exato ainda não definido.
- Não há requisitos de autenticação aparentes; credenciais de banco, se existirem, devem ficar em storage seguro (nunca no código ou memória).
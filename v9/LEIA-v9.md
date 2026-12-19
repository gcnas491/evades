# Laboratório v9 — etapas 3 a 6 (Escola no simulador)

## Rodar
1. Na pasta `evades`, depois do `atualizar_para_v9.py`: `py atualizar_para_v9_3.py` (uma vez; faz backup, compila e testa).
2. Depois, sempre: `v9\iniciar-v9.bat`. O painel abre em http://127.0.0.1:8767/
3. Fechar a janela (ou Ctrl+C) para. O progresso fica salvo em `data\v9`.

## O que acontece
- **Professora Vidente** (só no simulador): a cada 0,1 s ela copia o mundo e testa 9 primeiras ações e, para as 3 melhores, mais 9 segundas, em 2 futuros com sorte diferente dos inimigos. Fica com o caminho que sobrevive nos dois.
- **Jogadoras J1..J4**: cada uma tem a sua rede (mesmo formato do Tampermonkey, v84-216), a mesma visão (`player/vision.js`) e o mesmo rastreio do userscript. Elas recebem SÓ os pixels.
- **Imitação** (primeiros 6000 exemplos): a Professora joga e a rede copia.
- **DAgger**: a rede joga e a Professora assume uma parte das vezes. Essa parte cai conforme a rede concorda com ela no perigo.
- **Aula da morte**: volta 2 s, a Professora mostra a saída (exemplo com peso maior) e a Jogadora tenta sair sozinha, até 3 vezes.
- **Banca fixa**: sementes 101 a 106, 90 s cada, rede sozinha e sem ajuda. A melhor nota vira a campeã. A Jogadora que fica muito atrás copia a campeã.
- **Exportar**: o botão grava a campeã em `local-trainer-v7/data/neural/campea.json`, com backup em `backup_v9`. Abra o jogo com `?w=c` para ver só ela.

## Configuração
`data\v9\config.json` (apague para voltar ao padrão): `jogadoras`, `rapidos_por_jogadora` ("auto" ou um número), `imitacao_exemplos`, `banca_sementes`, `banca_segundos`, `futuros`, `feixe`.
PC fraco ou lento: `"jogadoras": 2` e `"rapidos_por_jogadora": 0`.

## Comandos úteis
- Testes: `node v9\testes_v9.js`
- Só a Professora: `evades-rust-main\target\release\evades-trainer.exe prova --politica vidente --sementes 1-8 --segundos 300 --paralelo 4`

## v9.6 — o que mudou
- **Treino pelas notas**: a rede aprende com as notas das 9 teclas (não só a melhor). Momento decisivo (uma tecla salva, outra mata) pesa até 8× mais que um quadro calmo.
- **Memória de 3 quadros**: a entrada passou de 216 para 326 números (agora + mudança em 0,15 s + mudança em 0,3 s + energia). As redes antigas são alargadas sem perder nada.
- **Energia pelos pixels**: o simulador desenha a barra azul de energia como no jogo e a visão lê quanto tem (e se dá para o Voidborne, 5 de energia).
- **Currículo por falha**: 55% das vidas começam nas áreas onde ela mais morre (`curriculo_fracao`).
- **Banca por faixas**: 3 sementes começando nas áreas 1, 10, 20 e 30 (12 provas de 60 s). A nota é quantas áreas ela atravessa desde o início.
- **Trava de regressão**: só troca de campeã se passar a atual por mais que o ruído da banca. Três bancas ruins seguidas: a Jogadora volta sozinha para a melhor versão dela.
- **Avisos no painel**: entropia perto de 0 cedo demais e "no perigo" parado.
- **Mais realista**: tela 16:10 (720×450) em metade das vidas, atraso de 0 a 200 ms, tranco de câmera em 3% dos quadros.
- **Câmera lenta** na tela grande (0,5×, 0,25×, 0,1×).
- **Sem painel aberto**, os mundos visíveis não desenham nem esperam o relógio: treinam mais rápido.
- **Teto da Professora**: `node v9\teto_professora.js` mede em quais áreas nem ela passa. Lá os exemplos valem 30%.
- **Relatório diário** em `data\v9\relatorios\AAAA-MM-DD.md` (a cada 30 min).

# enviar-github.ps1 (v4: mostra cada arquivo, apagados vao por git rm)
# Envia as mudancas do projeto para o GitHub aos poucos (em lotes pequenos).
#  - Respeita o .gitignore
#  - Pode ser interrompido (Ctrl+C) e executado de novo: continua de onde parou
#  - Pula arquivos maiores que o limite do GitHub (100 MB)
#  - Tenta de novo sozinho se a internet falhar
#
# Uso (no PowerShell, dentro da pasta do projeto):
#   .\enviar-github.bat                          envia tudo, em lotes
#   .\enviar-github.bat -SoMostrar               so mostra o plano, nao envia nada
#   .\enviar-github.bat -MaxArquivos 100 -MaxMB 30
#   .\enviar-github.bat -Mensagem "v9.5"
#
# Observacao: este arquivo usa so caracteres ASCII de proposito (sem acentos),
# para funcionar em qualquer PowerShell do Windows.

param(
    [int]$MaxArquivos = 200,        # maximo de arquivos por lote
    [int]$MaxMB = 50,               # tamanho maximo de cada lote, em MB
    [int]$LimiteArquivoMB = 95,     # arquivos maiores que isso sao pulados (limite do GitHub: 100 MB)
    [string]$Mensagem = "atualizacao",
    [switch]$SoMostrar,             # so mostra o que faria
    [switch]$SemPerguntas           # nao pergunta nada (modo automatico)
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Continue'

function Falha($texto) {
    Write-Host ""
    Write-Host "ERRO: $texto" -ForegroundColor Red
    exit 1
}

function Confirmar($texto) {
    if ($SemPerguntas) { return $true }
    $r = Read-Host "$texto [s/N]"
    return ($r -match '^(s|S|y|Y)')
}

function Enviar {
    for ($t = 1; $t -le 3; $t++) {
        git -c http.postBuffer=524288000 push --progress -u origin HEAD | Out-Host
        if ($LASTEXITCODE -eq 0) { return $true }
        Write-Host "Falha ao enviar (tentativa $t de 3). Aguardando 10 segundos..." -ForegroundColor Yellow
        Start-Sleep -Seconds 10
    }
    return $false
}

# ---------- verificacoes iniciais ----------
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Falha "Git nao encontrado. Instale o Git for Windows." }

Set-Location -LiteralPath $PSScriptRoot
$null = git rev-parse --is-inside-work-tree 2>$null
if ($LASTEXITCODE -ne 0) { Falha "Esta pasta nao e um repositorio Git. Coloque este arquivo na pasta do projeto." }
Set-Location -LiteralPath (git rev-parse --show-toplevel)

$ramo = (git rev-parse --abbrev-ref HEAD).Trim()
if ($ramo -eq 'HEAD') { Falha "Voce esta em 'HEAD desanexado'. Troque para uma branch primeiro." }

$null = git remote get-url origin 2>$null
if ($LASTEXITCODE -ne 0) { Falha "Este repositorio nao tem 'origin' (endereco do GitHub). Publique-o pelo GitHub Desktop primeiro." }

if (-not (git config user.name) -or -not (git config user.email)) {
    Falha 'Configure seu nome e e-mail: git config --global user.name "Seu Nome"  e  git config --global user.email "seu@email.com"'
}

if (-not (Test-Path -LiteralPath ".gitignore")) {
    Write-Host "AVISO: nao existe .gitignore. Pastas de dados e backups podem entrar no envio." -ForegroundColor Yellow
}

Write-Host "Branch: $ramo" -ForegroundColor Cyan

# ---------- 1) arquivos ja preparados (staged) numa execucao anterior ----------
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
    Write-Host "Ha arquivos ja preparados (staged). Eles vao num commit proprio." -ForegroundColor Cyan
    if (-not $SoMostrar) {
        git commit -q -m "$Mensagem - arquivos ja preparados"
        if ($LASTEXITCODE -ne 0) { Falha "Nao consegui fazer o commit dos arquivos preparados." }
    }
}

# ---------- 2) commits locais que ainda nao foram para o GitHub ----------
$commitsPend = @(git log --branches --not --remotes --oneline)
if ($commitsPend.Count -gt 0) {
    $arqsPend = @(git -c core.quotepath=false log --branches --not --remotes --name-only --pretty=format: | Where-Object { $_ -ne '' } | Select-Object -Unique)
    Write-Host ("Commits locais ainda nao enviados: {0} (cobrindo {1} arquivos)" -f $commitsPend.Count, $arqsPend.Count) -ForegroundColor Cyan
    if ($arqsPend.Count -gt ($MaxArquivos * 3)) {
        Write-Host "ATENCAO: sao muitos arquivos para um unico envio. Pode ser o commit gigante antigo." -ForegroundColor Yellow
        Write-Host "Se for, cancele e desfaca com:  git reset --mixed origin/main   (troque main pelo nome da branch principal)" -ForegroundColor Yellow
        if (-not (Confirmar "Enviar esses commits mesmo assim?")) { Write-Host "Cancelado. Nada foi enviado."; exit 0 }
    }
    if (-not $SoMostrar) {
        Write-Host "Enviando commits pendentes..." -ForegroundColor Cyan
        if (-not (Enviar)) { Falha "Nao consegui enviar. Verifique a internet e rode de novo: ele continua de onde parou." }
    }
}

# ---------- 3) lista de arquivos novos / alterados / apagados ----------
$lista = @(git -c core.quotepath=false ls-files -o -m -d --exclude-standard | Where-Object { $_ -ne '' } | Select-Object -Unique)

$limiteArq = [int64]$LimiteArquivoMB * 1MB
$limiteLote = [int64]$MaxMB * 1MB
$lotes = New-Object System.Collections.ArrayList
$atual = New-Object System.Collections.ArrayList
$bytes = [int64]0
$pulados = New-Object System.Collections.ArrayList
$total = 0

Write-Host ("Lendo {0} arquivos para montar os lotes..." -f $lista.Count) -ForegroundColor Cyan
$lidos = 0
foreach ($p in $lista) {
    $lidos++
    if (($lidos % 250) -eq 0) { Write-Host ("  lidos {0} de {1}" -f $lidos, $lista.Count) }
    if ($p.StartsWith('"')) { [void]$pulados.Add("$p (nome com caractere especial)"); continue }
    if ($p.EndsWith('/')) { [void]$pulados.Add("$p (pasta com outro repositorio Git dentro)"); continue }

    $tam = [int64]0
    if (Test-Path -LiteralPath $p -PathType Leaf) {
        try { $tam = (Get-Item -LiteralPath $p -Force).Length } catch { $tam = 0 }
    }
    if ($tam -gt $limiteArq) {
        [void]$pulados.Add(("{0} ({1:N0} MB, acima de {2} MB)" -f $p, ($tam / 1MB), $LimiteArquivoMB))
        continue
    }

    if (($atual.Count -ge $MaxArquivos) -or ((($bytes + $tam) -gt $limiteLote) -and ($atual.Count -gt 0))) {
        [void]$lotes.Add($atual)
        $atual = New-Object System.Collections.ArrayList
        $bytes = [int64]0
    }
    [void]$atual.Add($p)
    $bytes += $tam
    $total++
}
if ($atual.Count -gt 0) { [void]$lotes.Add($atual) }

Write-Host ""
Write-Host ("Arquivos a enviar: {0} em {1} lote(s) de ate {2} arquivos / {3} MB" -f $total, $lotes.Count, $MaxArquivos, $MaxMB) -ForegroundColor Cyan

if ($pulados.Count -gt 0) {
    Write-Host ""
    Write-Host "Arquivos PULADOS (nao serao enviados):" -ForegroundColor Yellow
    $pulados | Select-Object -First 20 | ForEach-Object { Write-Host "  $_" -ForegroundColor Yellow }
    if ($pulados.Count -gt 20) { Write-Host ("  ... e mais {0}" -f ($pulados.Count - 20)) -ForegroundColor Yellow }
    Write-Host "Dica: coloque esses caminhos no .gitignore para o aviso sumir." -ForegroundColor Yellow
}

if ($lotes.Count -eq 0) {
    Write-Host ""
    Write-Host "Nada novo para enviar. Tudo em dia." -ForegroundColor Green
    exit 0
}

if ($SoMostrar) {
    $n = 0
    foreach ($lote in $lotes) {
        $n++
        Write-Host ("  lote {0}/{1}: {2} arquivos (primeiro: {3})" -f $n, $lotes.Count, $lote.Count, $lote[0])
    }
    Write-Host "Modo -SoMostrar: nada foi enviado." -ForegroundColor Cyan
    exit 0
}

# ---------- 4) envio em lotes ----------
$n = 0
$totalLotes = $lotes.Count
$feitos = 0
foreach ($lote in $lotes) {
    $n++
    Write-Host ""
    Write-Host ("=== Lote {0} de {1} ({2} arquivos) ===" -f $n, $totalLotes, $lote.Count) -ForegroundColor Green

    # v2: o treino apaga versoes antigas enquanto roda. Tira do lote o que sumiu do disco
    # (a nao ser que o Git ja rastreie, ai e uma exclusao de verdade e precisa ir).
    $rastreados = @{}
    git -c core.quotepath=false ls-files | ForEach-Object { $rastreados[$_] = $true }
    $lote = @($lote | Where-Object { (Test-Path -LiteralPath $_) -or $rastreados.ContainsKey($_) })
    if ($lote.Count -eq 0) { Write-Host "Os arquivos deste lote sumiram do disco, pulando."; continue }

    $i = 0
    foreach ($arq in $lote) {
        $i++; $feitos++
        if (-not (Test-Path -LiteralPath $arq)) { $tipo = 'apagado'; $cor = 'DarkYellow'; $tamTxt = '' }
        else {
            $tipo = $(if ($rastreados.ContainsKey($arq)) { 'alterado' } else { 'novo' })
            $cor = $(if ($tipo -eq 'novo') { 'Green' } else { 'Gray' })
            try { $tamTxt = "{0:N0} KB" -f ((Get-Item -LiteralPath $arq -Force -ErrorAction Stop).Length / 1KB) } catch { $tamTxt = "" }
        }
        Write-Host ("  [{0}/{1}] {2,-8} {3}  {4}" -f $feitos, $total, $tipo, $arq, $tamTxt) -ForegroundColor $cor
    }
    Write-Host "  preparando o commit..." -ForegroundColor Cyan

    # v4: apagados vao por "git rm --cached" (o "git add" recusa caminhos que o .gitignore cobre);
    # o resto vai por "git add -f": a lista ja veio filtrada pelo .gitignore, entao o -f so
    # serve para os arquivos que o Git ja rastreia dentro de pastas ignoradas.
    $apagados = @($lote | Where-Object { -not (Test-Path -LiteralPath $_) })
    $existem = @($lote | Where-Object { Test-Path -LiteralPath $_ })
    $okAdd = $true
    foreach ($grupo in @(@{ cmd = 'rm'; itens = $apagados }, @{ cmd = 'add'; itens = $existem })) {
        if ($grupo.itens.Count -eq 0) { continue }
        $tmp = [System.IO.Path]::GetTempFileName()
        $conteudo = (($grupo.itens -join [string][char]0) + [char]0)
        [System.IO.File]::WriteAllText($tmp, $conteudo, (New-Object System.Text.UTF8Encoding($false)))
        $argLista = "--pathspec-from-file=$tmp"
        if ($grupo.cmd -eq 'rm') {
            git --literal-pathspecs rm --cached -q --ignore-unmatch $argLista --pathspec-file-nul
        } else {
            git -c core.safecrlf=false -c advice.addIgnoredFile=false --literal-pathspecs add -A -f $argLista --pathspec-file-nul
        }
        if ($LASTEXITCODE -ne 0) { $okAdd = $false }
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        if (-not $okAdd) { break }
    }
    if (-not $okAdd) { Falha "Nao consegui preparar o lote $n (git add). Rode de novo." }

    git diff --cached --quiet
    if ($LASTEXITCODE -eq 0) {
        Write-Host "Nada mudou neste lote, pulando."
        continue
    }

    git commit -q -m ("{0} - parte {1} de {2} ({3} arquivos)" -f $Mensagem, $n, $totalLotes, $lote.Count)
    if ($LASTEXITCODE -ne 0) { Falha "Nao consegui fazer o commit do lote $n." }

    Write-Host "  enviando para o GitHub..." -ForegroundColor Cyan
    if (-not (Enviar)) {
        Write-Host ""
        Write-Host "Nao consegui enviar o lote $n. Nada se perdeu: rode o comando de novo e ele continua de onde parou." -ForegroundColor Yellow
        exit 1
    }
}

Write-Host ""
Write-Host "PRONTO! Tudo enviado para a branch '$ramo'." -ForegroundColor Green
if ($ramo -ne 'main' -and $ramo -ne 'master') {
    Write-Host "Para aparecer na pagina principal do GitHub, abra o Pull Request da branch '$ramo' e clique em Merge." -ForegroundColor Cyan
}

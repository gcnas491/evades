//! v9 etapa 3 — PROFESSORA VIDENTE (só existe no simulador).
//! A cada decisão ela copia o mundo e joga o futuro: 9 primeiras ações, e para as melhores
//! (feixe) mais 9 segundas ações. Faz isso em `futuros` mundos com sorte diferente para os
//! inimigos e fica com a ação que sobrevive em TODOS (pior caso), com mais folga e mais avanço.
//! Ela usa a verdade do simulador (posição dos inimigos) — isso nunca vai para a Jogadora,
//! que só recebe pixels. A Professora serve só para dar o exemplo do que fazer.
use crate::World;

#[derive(Clone, Copy, Debug)]
pub struct Config {
    pub futuros: usize,
    /// ticks segurando a 1ª ação
    pub h1: u64,
    /// ticks segurando a 2ª ação
    pub h2: u64,
    pub feixe: usize,
    /// de quantos em quantos ticks mede a folga
    pub amostra: u64,
    /// v9.7: sem inimigo a menos de `calmo` tiles, ela pensa rápido (1 futuro, feixe 1). 0 = desliga
    pub calmo: f64,
    /// v9.7: modo fundo (áreas onde ela costuma falhar): mais futuros, feixe maior e olha 2x mais longe
    pub fundo: bool,
}
impl Default for Config {
    fn default() -> Self { Self { futuros: 2, h1: 9, h2: 30, feixe: 3, amostra: 3, calmo: 6.0, fundo: false } }
}
impl Config {
    /// v9.7: a configuração que ela usa NESTE quadro (rápida no calmo, funda onde ela falha)
    pub fn para(&self, folga_agora: f64) -> (Config, u8) {
        let mut c = *self;
        if self.fundo {
            c.futuros = self.futuros.max(3); c.feixe = self.feixe.max(4); c.h2 = self.h2 * 2;
            (c, 2)
        } else if self.calmo > 0. && folga_agora > self.calmo {
            c.futuros = 1; c.feixe = 1;
            (c, 0)
        } else { (c, 1) }
    }
}

pub struct Plano {
    pub acao: usize,
    pub notas: [f64; 9],
    pub perigo: bool,
    /// menor distância (em tiles) até um inimigo agora
    pub folga: f64,
    /// caminhos de cada 1ª ação no futuro 0 (em tiles, relativos ao herói) e se sobreviveu
    pub leque: Option<Vec<(Vec<[f32; 2]>, bool)>>,
    /// v9.7: 0 = pensou rápido (calmo), 1 = normal, 2 = fundo
    pub modo: u8,
}

fn folga(w: &World) -> f64 {
    let Some((x, y)) = w.position() else { return 0. };
    let r = w.radius();
    let mut m = f64::INFINITY;
    for [ex, ey, er] in w.threats() {
        let d = (((ex - x) as f64).powi(2) + ((ey - y) as f64).powi(2)).sqrt() - (er + r) as f64;
        m = m.min(d / 32.);
    }
    m
}

struct Trecho { vivo: bool, ticks: u64, folga: f64, fim: World, caminho: Vec<[f32; 2]> }

fn segurar(mut w: World, a: usize, ticks: u64, cfg: &Config, x0: Option<(f32, f32)>) -> Trecho {
    let mut f = f64::INFINITY;
    let mut caminho = vec![];
    let _ = w.act(a);
    for t in 1..=ticks {
        if w.step().is_err() || !w.alive() { return Trecho { vivo: false, ticks: t, folga: -1., fim: w, caminho }; }
        if w.completed() { break; }
        if t % cfg.amostra == 0 || t == ticks {
            f = f.min(folga(&w));
            if let (Some((ox, oy)), Some((x, y))) = (x0, w.position()) { caminho.push([(x - ox) / 32., (y - oy) / 32.]); }
        }
    }
    Trecho { vivo: true, ticks, folga: f, fim: w, caminho }
}

/// nota de um futuro: morrer é muito ruim (quanto antes, pior); folga até 2 tiles vale; avançar vale.
fn nota(vivo: bool, ticks: u64, f: f64, avanco: f64) -> f64 {
    if !vivo { return -1_000_000. + ticks as f64 * 1000.; }
    let folga = f.clamp(-1., 2.);
    let perto = if f < 0.6 { (0.6 - f) * 40. } else { 0. };
    folga * 6. - perto + avanco.clamp(-50., 50.) * 4.
}

pub fn planejar(w: &World, cfg0: &Config, com_leque: bool) -> Plano {
    let f_agora = folga(w);
    let (cfg_q, modo) = cfg0.para(if f_agora.is_finite() { f_agora } else { 99. });
    let cfg = &cfg_q;
    let mut notas = [f64::INFINITY; 9];
    let x0 = w.position();
    let p0 = w.progress();
    let held = w.held();
    let mut leque: Vec<(Vec<[f32; 2]>, bool)> = vec![];
    for fut in 0..cfg.futuros.max(1) {
        let mut base = w.clone();
        if fut > 0 { base.perturb(fut as u64 * 7919 + w.tick()); }
        // 1ª ação
        let primeiros: Vec<Trecho> = (0..9).map(|a| segurar(base.clone(), a, cfg.h1, cfg, if fut == 0 && com_leque { x0 } else { None })).collect();
        let mut rank: Vec<(usize, f64)> = primeiros.iter().enumerate()
            .map(|(a, t)| (a, nota(t.vivo, t.ticks, t.folga, (t.fim.progress() - p0).min(1e4))))
            .collect();
        rank.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        let top: Vec<usize> = rank.iter().take(cfg.feixe.max(1)).map(|r| r.0).collect();
        let mut caminhos: Vec<(Vec<[f32; 2]>, bool)> = vec![(vec![], false); 9];
        for (a, t) in primeiros.into_iter().enumerate() {
            let mut melhor;
            if !t.vivo {
                melhor = nota(false, t.ticks, -1., 0.);
                caminhos[a] = (t.caminho, false);
            } else {
                let segundas: Vec<usize> = if top.contains(&a) { (0..9).collect() } else { vec![a] };
                melhor = f64::NEG_INFINITY;
                let mut melhor_cam = t.caminho.clone();
                let mut ok = false;
                for b in segundas {
                    let s = segurar(t.fim.clone(), b, cfg.h2, cfg, if fut == 0 && com_leque { x0 } else { None });
                    let n = nota(s.vivo, cfg.h1 + s.ticks, t.folga.min(s.folga), (s.fim.progress() - p0).min(1e4));
                    if n > melhor { melhor = n; ok = s.vivo; let mut c = t.caminho.clone(); c.extend(s.caminho); melhor_cam = c; }
                }
                caminhos[a] = (melhor_cam, ok);
            }
            // trocar de tecla à toa custa um pouco (fica mais parecido com gente)
            if a != held { melhor -= 0.5; }
            notas[a] = notas[a].min(melhor);
        }
        if fut == 0 && com_leque { leque = caminhos; }
    }
    let mut acao = 0;
    for a in 1..9 { if notas[a] > notas[acao] { acao = a; } }
    let f0 = f_agora;
    let morre = notas.iter().filter(|&&n| n < -500_000.).count();
    let perigo = f0 < 1.5 || morre > 0;
    Plano { acao, notas, perigo, folga: if f0.is_finite() { f0 } else { 99. }, leque: if com_leque { Some(leque) } else { None }, modo }
}

/// prova só da Professora (para ver se ela sabe jogar antes de ensinar)
pub struct Prova { pub semente: u64, pub area_max: usize, pub morreu: bool, pub completou: bool, pub segundos: f64 }
pub fn prova(semente: u64, segundos: f64, cada: u64, cfg: &Config) -> Result<Prova, String> {
    let mut w = World::new(semente)?;
    let max = (segundos * 60.) as u64;
    let mut area_max = w.area();
    let mut morreu = false;
    while w.tick() < max {
        let p = planejar(&w, cfg, false);
        w.act(p.acao)?;
        for _ in 0..cada { w.step()?; if !w.alive() { break; } }
        if w.in_start_region() { area_max = area_max.max(w.area()); }
        if !w.alive() { morreu = true; break; }
        if w.completed() || (w.in_start_region() && w.area() > 40) { break; }
    }
    Ok(Prova { semente, area_max, morreu, completou: w.completed() || area_max > 40, segundos: w.seconds() })
}

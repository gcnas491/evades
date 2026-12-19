//! Laboratório Evades IA v9.5 — simulador sem tela, herói Veydris.
//! Baseado no evades-sim do projeto evades-rust (MIT, © 2026 Evades Rust contributors).
//! Roda 100% local. Não conecta em nenhum servidor.
//!
//! v9.5:
//!  * herói Veydris, começa sem habilidades. Só o Voidborne (passivo) é usado; a Umbrel não.
//!  * nada de status no máximo: a XP vem da descoberta de cada área (12 × (área − 1) no Central Core,
//!    lida do data/regions.json do jogo) e os pontos vão: Velocidade até 17 → Regen até 3 →
//!    habilidade 1 e 2 alternando.
//!  * Voidborne (começa no nível 1, como no jogo): ao cair, e houver 5 de energia, ela
//!    vai para uma área do mapa Voidborne. Passou → volta onde caiu com 0,4/0,7/1,0/1,3/1,6 s de
//!    invulnerabilidade. Falhou → volta caída (fim da vida, ela joga sozinha).
//!    Cada uso deixa o Voidborne mais difícil (área seguinte do mapa Voidborne).
pub mod render;
pub mod vidente;
pub mod servir;
use evades_sim::{
    proto::{ClientPayload, Key, key_event, key_type, zone_type},
    region_simulation::RegionSimulation,
    regions::Catalog,
    simulation::{EntityId, TICK_RATE},
};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

pub const HERO: i32 = evades_sim::proto::hero_type::VEYDRIS;
pub const REGION: &str = "Central Core";
pub const VOID_REGION: &str = "Voidborne";
/// Invulnerabilidade ao voltar do Voidborne, por nível 1..5 (tooltip atual do jogo).
pub const VOID_INVULN_S: [f64; 5] = [0.4, 0.7, 1.0, 1.3, 1.6];
pub const VOID_ENERGIA: f32 = 5.;
/// Velocidade 17 e regen 3 (no jogo a velocidade aparece dividida por 30).
pub const SPEED_ALVO: f32 = 17. * 30.;
pub const REGEN_ALVO: f32 = 3.;

/// 9 ações, na mesma ordem da rede da v8.4: 0 = parada, depois 8 direções (sentido horário a partir da direita).
pub const ACTIONS: [(i8, i8); 9] = [(0, 0), (1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)];

fn region(name: &str) -> Result<&'static evades_sim::regions::Region, String> {
    static C: std::sync::OnceLock<Result<Vec<evades_sim::regions::Region>, String>> = std::sync::OnceLock::new();
    let all = C.get_or_init(|| Catalog::load().map(|c| c.regions.into_values().collect())).as_ref().map_err(|e| e.clone())?;
    all.iter().find(|r| r.name == name).ok_or_else(|| format!("{name} não encontrado no catálogo"))
}
fn central_core() -> Result<&'static evades_sim::regions::Region, String> { region(REGION) }

/// Uma ida ao Voidborne (um mundo à parte, só com a Jogadora).
#[derive(Clone)]
pub struct Trip {
    pub sim: RegionSimulation,
    pub id: EntityId,
    pub area: usize,
    exit: [f32; 4],
}

pub struct World {
    pub sim: RegionSimulation,
    pub id: EntityId,
    held: (i8, i8),
    seed: u64,
    pub void: Option<Trip>,
    /// quantas vezes o Voidborne foi usado nesta vida (dificuldade)
    pub void_usos: u32,
    pub void_passou: u32,
    invuln: u32,
    alterna: bool,
    morto: bool,
    /// para o treino só de Voidborne: voltar = fim da vida
    pub so_void: bool,
    /// relógio próprio (no treino de Voidborne o Central Core fica parado)
    t: u64,
}

impl Clone for World {
    fn clone(&self) -> Self {
        Self { sim: self.sim.clone(), id: self.id, held: self.held, seed: self.seed, void: self.void.clone(),
               void_usos: self.void_usos, void_passou: self.void_passou, invuln: self.invuln, alterna: self.alterna,
               morto: self.morto, so_void: self.so_void, t: self.t }
    }
}

fn key(kind: i32, down: bool) -> Key {
    let mut k = Key::default();
    k.key_type = kind;
    k.key_event = if down { key_event::KEY_DOWN } else { key_event::KEY_UP };
    k.set(Key::FIELD_KEY_TYPE);
    k.set(Key::FIELD_KEY_EVENT);
    k
}
fn keys(dx: i8, dy: i8) -> ClientPayload {
    let mut p = ClientPayload::default();
    p.keys.push(key(key_type::RIGHT_KEY, dx > 0));
    p.keys.push(key(key_type::LEFT_KEY, dx < 0));
    p.keys.push(key(key_type::DOWN_KEY, dy > 0));
    p.keys.push(key(key_type::UP_KEY, dy < 0));
    p.set(ClientPayload::FIELD_KEYS);
    p
}

/// Gasta os pontos (v9.5): Voidborne até o nível 5 alternando com Velocidade → Velocidade até 17
/// → Regen até 3 (por último, pesa pouco) → Umbrel (ela não usa a Umbrel; só para não sobrar ponto).
fn investir(sim: &mut RegionSimulation, id: EntityId, alterna: &mut bool) {
    use evades_sim::progression::upgrade;
    let Some(e) = sim.player_entity_mut(id) else { return };
    let mut guarda = 0;
    while e.upgrade_points > 0 && guarda < 200 {
        guarda += 1;
        let vb = e.ability_one.as_ref().map(|a| a.level).unwrap_or(0);
        let vel_ok = e.speed >= SPEED_ALVO - 0.01;
        if vb < 5 && (*alterna || vel_ok) {
            if upgrade(e, key_type::UPGRADE_ABILITY_ONE_KEY) { *alterna = false; continue; }
        }
        if !vel_ok && upgrade(e, key_type::UPGRADE_SPEED_KEY) { *alterna = true; continue; }
        if vb < 5 && upgrade(e, key_type::UPGRADE_ABILITY_ONE_KEY) { continue; }
        if e.energy_regen < REGEN_ALVO - 0.001 && upgrade(e, key_type::UPGRADE_ENERGY_REGEN_KEY) { continue; }
        if upgrade(e, key_type::UPGRADE_ABILITY_TWO_KEY) { continue; }
        if upgrade(e, key_type::UPGRADE_SPEED_KEY) || upgrade(e, key_type::UPGRADE_ENERGY_REGEN_KEY) || upgrade(e, key_type::UPGRADE_MAX_ENERGY_KEY) { continue; }
        break;
    }
}

impl World {
    fn montar(seed: u64, area: usize) -> Result<Self, String> {
        let cc = central_core()?;
        let mut sim = RegionSimulation::new(cc, seed)?;
        let id = if area <= 1 {
            let spawn = sim.default_spawn();
            sim.spawn_player(HERO, "Jogadora", spawn)?
        } else {
            let spawn = evades_sim::simulation::Simulation::from_region(cc, area - 1, 0)?.default_spawn();
            sim.spawn_at(area - 1, HERO, "Jogadora", spawn)?
        };
        let mut w = Self { sim, id, held: (0, 0), seed, void: None, void_usos: 0, void_passou: 0, invuln: 0,
                           alterna: true, morto: false, so_void: false, t: 0 };
        // Veydris começa sem habilidades, como todos os heróis: o Voidborne só vale depois do 1º ponto
        // começando direto numa área: a XP de ter descoberto todas as anteriores, como no jogo
        if area > 1 {
            let xp: f32 = (1..area).map(|i| cc.discovery_experience(i)).sum();
            if let Some(e) = w.sim.player_entity_mut(id) { evades_sim::progression::grant_experience(e, xp); }
        }
        investir(&mut w.sim, w.id, &mut w.alterna);
        Ok(w)
    }
    pub fn new(seed: u64) -> Result<Self, String> { Self::montar(seed, 1) }
    /// Começa direto na área `area` (1 = primeira) do Central Core, com a XP das áreas anteriores.
    pub fn new_at(seed: u64, area: usize) -> Result<Self, String> { Self::montar(seed, area) }
    /// Treino direto no Voidborne: cai na área `nivel` (1..20) do mapa Voidborne com os status
    /// que ela teria chegando na área `area` do Central Core. Passar = fim da vida (com sucesso).
    pub fn new_void(seed: u64, area: usize, nivel: usize) -> Result<Self, String> {
        let mut w = Self::montar(seed, area)?;
        w.so_void = true;
        w.void_usos = nivel.saturating_sub(1) as u32;
        w.abrir_void(true)?;
        Ok(w)
    }

    fn nivel_voidborne(&self) -> i32 {
        self.sim.player_entity(self.id).and_then(|e| e.ability_one.as_ref()).map(|a| a.level).unwrap_or(0)
    }
    /// Caiu no Central Core: vai para o Voidborne (se puder).
    fn abrir_void(&mut self, forcar: bool) -> Result<bool, String> {
        let Some(base) = self.sim.player_entity(self.id).cloned() else { return Ok(false) };
        if !forcar && (self.nivel_voidborne() < 1 || base.energy < VOID_ENERGIA) { return Ok(false); }
        let vb = region(VOID_REGION)?;
        let idx = (self.void_usos as usize).min(vb.areas.len().saturating_sub(1));
        let mut sim = RegionSimulation::new(vb, self.seed ^ 0x766f_6964 ^ ((self.void_usos as u64 + 1) << 20) ^ self.t)?;
        let spawn = evades_sim::simulation::Simulation::from_region(vb, idx, 0)?.default_spawn();
        let id = sim.spawn_at(idx, HERO, "Jogadora", spawn)?;
        if let Some(e) = sim.player_entity_mut(id) {
            e.speed = base.speed; e.energy_regen = base.energy_regen; e.max_energy = base.max_energy;
            e.energy = (base.energy - if forcar { 0. } else { VOID_ENERGIA }).max(0.);
            e.level = base.level; e.ability_one = base.ability_one.clone(); e.ability_two = base.ability_two.clone();
        }
        if let Some(e) = self.sim.player_entity_mut(self.id) { e.energy = (e.energy - VOID_ENERGIA).max(0.); }
        let a = vb.protocol_area(idx)?;
        let exit = a.zones.iter().filter(|z| z.r#type == zone_type::EXIT_ZONE)
            .max_by_key(|z| z.x)
            .map(|z| [z.x as f32, z.y as f32, z.width as f32, z.height as f32])
            .unwrap_or([f32::MAX, f32::MAX, 0., 0.]);
        let (dx, dy) = self.held;
        sim.apply_input(id, &keys(dx, dy))?;
        self.void_usos += 1;
        self.void = Some(Trip { sim, id, area: idx + 1, exit });
        Ok(true)
    }

    /// Desenha o que a Jogadora veria agora (pixels) e a verdade separada (para calibrar).
    pub fn draw(&self, view: render::View, dirt: &render::Dirt, rng: &mut Lcg) -> (Vec<u8>, serde_json::Value) {
        match &self.void {
            Some(t) => render::render(&t.sim.snapshot(t.id), t.id as u32, HERO, view, dirt, rng),
            None => render::render(&self.sim.snapshot(self.id), self.id as u32, HERO, view, dirt, rng),
        }
    }
    /// Segura a ação (0..9) até a próxima chamada, como teclas WASD.
    pub fn act(&mut self, action: usize) -> Result<(), String> {
        let (dx, dy) = ACTIONS[action % 9];
        if (dx, dy) == self.held { return Ok(()); }
        let p = keys(dx, dy);
        self.sim.apply_input(self.id, &p)?;
        if let Some(t) = self.void.as_mut() { t.sim.apply_input(t.id, &p)?; }
        self.held = (dx, dy);
        Ok(())
    }
    pub fn step(&mut self) -> Result<(), String> {
        if self.morto || self.void_concluido() { return Ok(()); }
        self.t += 1;
        // no treino só de Voidborne o Central Core fica parado (ela não está lá)
        if !(self.so_void && self.void.is_some()) { self.sim.step()?; }
        if let Some(t) = self.void.as_mut() {
            // o corpo fica caído onde morreu enquanto ela atravessa o Voidborne
            if let Some(e) = self.sim.player_entity_mut(self.id) { if e.death_timer >= 0. { e.death_timer = e.death_timer.max(5.); } }
            let passo = t.sim.step();
            let saiu_da_area = t.sim.region_name(t.id) != Some(VOID_REGION) || t.sim.area_index(t.id) != Some(t.area - 1);
            let tocou = t.sim.player_entity(t.id).is_some_and(|e| {
                let [x, y, w, h] = t.exit;
                e.x + e.radius >= x && e.x - e.radius <= x + w && e.y + e.radius >= y && e.y - e.radius <= y + h
            });
            let falhou = passo.is_err();
            if falhou && !(saiu_da_area || tocou) { passo?; }
            if saiu_da_area || tocou || falhou {
                // passou: volta onde caiu, invulnerável por um tempo
                self.void = None;
                self.void_passou += 1;
                if self.so_void { self.morto = false; return Ok(()); }
                let nv = self.nivel_voidborne().clamp(1, 5) as usize;
                self.invuln = (VOID_INVULN_S[nv - 1] * TICK_RATE as f64).round() as u32;
                if let Some(e) = self.sim.player_entity_mut(self.id) { e.death_timer = -1.; }
                let (dx, dy) = self.held;
                self.sim.apply_input(self.id, &keys(dx, dy))?;
                return Ok(());
            }
            if !t.sim.is_alive(t.id) { self.void = None; self.morto = true; }
            return Ok(());
        }
        if self.invuln > 0 {
            self.invuln -= 1;
            if let Some(e) = self.sim.player_entity_mut(self.id) { if e.death_timer >= 0. { e.death_timer = -1.; } }
        } else if !self.sim.is_alive(self.id) {
            if !self.abrir_void(false)? { self.morto = true; }
            return Ok(());
        }
        investir(&mut self.sim, self.id, &mut self.alterna);
        Ok(())
    }
    pub fn alive(&self) -> bool {
        if self.morto { return false; }
        if self.void_concluido() { return true; }
        match &self.void { Some(t) => t.sim.is_alive(t.id), None => self.invuln > 0 || self.sim.is_alive(self.id) }
    }
    pub fn in_void(&self) -> bool { self.void.is_some() }
    pub fn void_area(&self) -> usize { self.void.as_ref().map(|t| t.area).unwrap_or(0) }
    pub fn invulneravel(&self) -> bool { self.invuln > 0 }
    /// Treino só de Voidborne terminado com sucesso.
    pub fn void_concluido(&self) -> bool { self.so_void && self.void.is_none() && self.void_passou > 0 }
    /// Área atual do Central Core, começando em 1 (no Voidborne: a área onde ela caiu).
    pub fn area(&self) -> usize {
        self.sim.area_index(self.id).map(|i| i + 1).unwrap_or(0)
    }
    pub fn in_start_region(&self) -> bool {
        self.sim.region_name(self.id) == Some(REGION)
    }
    pub fn completed(&self) -> bool {
        self.sim.completed(self.id) || self.void_concluido()
    }
    pub fn tick(&self) -> u64 {
        self.t
    }
    pub fn seconds(&self) -> f64 {
        self.tick() as f64 / TICK_RATE as f64
    }
    /// Posição do herói no mundo onde ele está agora (Central Core ou Voidborne).
    pub fn position(&self) -> Option<(f32, f32)> {
        match &self.void {
            Some(t) => t.sim.player_entity(t.id).map(|e| (e.x, e.y)),
            None => self.sim.player_entity(self.id).map(|e| (e.x, e.y)),
        }
    }
    /// Status atuais (para o placar): nível, velocidade (÷30), regen, nível das habilidades.
    pub fn status(&self) -> serde_json::Value {
        let Some(e) = self.sim.player_entity(self.id) else { return serde_json::Value::Null };
        serde_json::json!({"nivel": e.level, "vel": (e.speed / 30. * 10.).round() / 10., "regen": (e.energy_regen * 10.).round() / 10.,
            "energia": e.energy.round(), "h1": e.ability_one.as_ref().map(|a| a.level).unwrap_or(0),
            "h2": e.ability_two.as_ref().map(|a| a.level).unwrap_or(0), "pontos": e.upgrade_points})
    }
    /// Impressão digital do que a Jogadora vê agora (para o teste de determinismo).
    pub fn fingerprint(&self) -> u64 {
        let mut h = DefaultHasher::new();
        match &self.void {
            Some(t) => format!("{:?}", t.sim.snapshot(t.id)).hash(&mut h),
            None => format!("{:?}", self.sim.snapshot(self.id)).hash(&mut h),
        }
        h.finish()
    }
    /// v9 etapa 3: o que pode matar, em coordenadas do mundo. SÓ a Professora usa.
    pub fn threats(&self) -> Vec<[f32; 3]> {
        match &self.void {
            Some(t) => t.sim.threats(t.id),
            None if self.invuln > 0 => Vec::new(),
            None => self.sim.threats(self.id),
        }
    }
    /// v9 etapa 3: outra sorte para os inimigos daqui para frente (futuros diferentes da Vidente).
    pub fn perturb(&mut self, salt: u64) {
        self.sim.perturb(salt);
        if let Some(t) = self.void.as_mut() { t.sim.perturb(salt ^ 0x5151); }
    }
    pub fn radius(&self) -> f32 {
        match &self.void {
            Some(t) => t.sim.player_entity(t.id).map(|e| e.radius).unwrap_or(15.),
            None => self.sim.player_entity(self.id).map(|e| e.radius).unwrap_or(15.),
        }
    }
    pub fn held(&self) -> usize { ACTIONS.iter().position(|&a| a == self.held).unwrap_or(0) }
    /// Progresso: área do Central Core (peso grande) + quanto andou para a direita, em tiles.
    /// No Voidborne: abaixo de "já voltou", crescendo para a direita (em direção à saída).
    pub fn progress(&self) -> f64 {
        let a = if self.in_start_region() { self.area() as f64 } else { 0. };
        if let Some(t) = &self.void {
            let x = t.sim.player_entity(t.id).map(|e| e.x).unwrap_or(0.) as f64;
            return a * 100_000. - 50_000. + x / 32.;
        }
        let x = self.sim.player_entity(self.id).map(|e| e.x).unwrap_or(0.) as f64;
        a * 100_000. + x / 32.
    }
}
/// Gerador simples e repetível (as "teclas" das provas de teste).
pub struct Lcg(pub u64);
impl Lcg {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 33
    }
}

#[derive(Clone, Copy, Debug)]
pub enum Policy {
    /// segura "direita" o tempo todo (linha de base burra)
    Right,
    /// troca de ação a cada 0,25 s, sorteada pela semente
    Random,
    /// 70% para a direita, 30% outra direção, troca a cada 0,25 s
    Drift,
}
impl Policy {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "direita" => Some(Self::Right),
            "aleatoria" | "aleatória" => Some(Self::Random),
            "deriva" => Some(Self::Drift),
            _ => None,
        }
    }
    pub fn choose(self, rng: &mut Lcg) -> usize {
        match self {
            Self::Right => 1,
            Self::Random => (rng.next() % 9) as usize,
            Self::Drift => {
                if rng.next() % 10 < 7 { [1, 2, 8][(rng.next() % 3) as usize] } else { (rng.next() % 9) as usize }
            }
        }
    }
}

pub struct RunResult {
    pub seed: u64,
    pub max_area: usize,
    pub died: bool,
    pub completed: bool,
    pub seconds: f64,
    pub ticks: u64,
}

/// Uma prova: começa na Área 1 e termina na primeira morte, ao completar as 40 áreas ou no limite de tempo.
pub fn run(seed: u64, policy: Policy, max_seconds: f64) -> Result<RunResult, String> {
    let mut w = World::new(seed)?;
    let mut rng = Lcg(seed ^ 0x5eed);
    let decide_every = (TICK_RATE / 4).max(1) as u64;
    let max_ticks = (max_seconds * TICK_RATE as f64) as u64;
    let mut max_area = w.area();
    let mut died = false;
    while w.tick() < max_ticks {
        if w.tick() % decide_every == 0 {
            w.act(policy.choose(&mut rng))?;
        }
        w.step()?;
        if w.in_start_region() {
            max_area = max_area.max(w.area());
        }
        if !w.alive() {
            died = true;
            break;
        }
        if w.completed() || (w.in_start_region() && w.area() > 40) {
            break;
        }
    }
    Ok(RunResult { seed, max_area, died, completed: w.completed() || max_area > 40, seconds: w.seconds(), ticks: w.tick() })
}

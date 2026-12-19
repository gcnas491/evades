//! v9 etapa 2 — tela desenhada.
//! Desenha o quadro que o Tampermonkey capturaria no sandbox (chão branco, grade, zona segura
//! cinza, faixas amarelas, fora-da-área cinza escuro, inimigos com as cores do jogo e contorno,
//! pellets coloridos, jogador com nome e barra, HUD em cima e embaixo, minimapa) e "suja" a
//! imagem (bordas suavizadas, variação de brilho, ruído).
//! A Jogadora recebe SÓ os pixels. A verdade (onde estão os inimigos) sai separada, para a
//! calibração e para a Professora, e nunca entra na visão.
use crate::Lcg;
use evades_sim::proto::{Entity, Frame, zone_type};
use serde_json::{Value, json};

/// Câmera igual à do jogo: 1280 px de largura de tela = 40 tiles. A captura do Tampermonkey
/// reduz para `visionMaxWidth` (720), então ppt = 32 * largura / 1280.
#[derive(Clone, Copy, Debug)]
pub struct View { pub w: usize, pub h: usize }
impl Default for View { fn default() -> Self { Self { w: 720, h: 405 } } }
impl View {
    pub fn ppt(&self) -> f32 { 32. * self.w as f32 / 1280. }
}

#[derive(Clone, Debug)]
pub struct Dirt { pub noise: i32, pub jitter: f32, pub names: bool, pub hud: bool }
impl Default for Dirt { fn default() -> Self { Self { noise: 4, jitter: 0.03, names: true, hud: true } } }
impl Dirt {
    pub fn clean() -> Self { Self { noise: 0, jitter: 0., names: false, hud: false } }
}

struct Palette { fills: Vec<(u32, u32, String)>, heroes: Vec<(u32, u32)> }
fn palette() -> &'static Palette {
    static P: std::sync::OnceLock<Palette> = std::sync::OnceLock::new();
    P.get_or_init(|| {
        let v: Value = serde_json::from_str(include_str!("../../../data/render.json")).unwrap_or(Value::Null);
        let fills = v["visuals"].as_array().map(|a| a.iter().map(|x| (
            x["fill"].as_u64().unwrap_or(0x939393) as u32,
            x["stroke"].as_u64().unwrap_or(0x515151) as u32,
            x["kind"].as_str().unwrap_or("Enemy").to_string())).collect()).unwrap_or_default();
        let heroes = v["heroes"].as_array().map(|a| a.iter().map(|x| (
            x["fill"].as_u64().unwrap_or(0xff0000) as u32, x["stroke"].as_u64().unwrap_or(0x800000) as u32)).collect()).unwrap_or_default();
        Palette { fills, heroes }
    })
}
fn rgb(c: u32) -> [f32; 3] { [((c >> 16) & 255) as f32, ((c >> 8) & 255) as f32, (c & 255) as f32] }

pub const OUTSIDE: [f32; 3] = [51., 51., 51.];
const FLOOR: [f32; 3] = [248., 248., 248.];
const SAFE: [f32; 3] = [195., 195., 195.];
const STRIP: [f32; 3] = [255., 244., 120.];
const PELLETS: [u32; 8] = [0x9b30d9, 0x3c8de0, 0x58c43a, 0xf08a5d, 0xc23bd4, 0x2fb39a, 0xe0559a, 0xb0d03a];

pub struct Canvas { pub w: usize, pub h: usize, px: Vec<[f32; 3]> }
impl Canvas {
    fn new(v: View) -> Self { Self { w: v.w, h: v.h, px: vec![OUTSIDE; v.w * v.h] } }
    fn blend(&mut self, x: usize, y: usize, c: [f32; 3], a: f32) {
        let p = &mut self.px[y * self.w + x];
        for k in 0..3 { p[k] += (c[k] - p[k]) * a; }
    }
    fn rect(&mut self, x0: f32, y0: f32, x1: f32, y1: f32, c: [f32; 3], a: f32) {
        let (xa, xb) = (x0.max(0.) as usize, (x1.min(self.w as f32)).max(0.) as usize);
        let (ya, yb) = (y0.max(0.) as usize, (y1.min(self.h as f32)).max(0.) as usize);
        for y in ya..yb { for x in xa..xb { self.blend(x, y, c, a); } }
    }
    /// círculo com borda suavizada (cobertura por subamostras) e contorno
    fn circle(&mut self, cx: f32, cy: f32, r: f32, fill: [f32; 3], stroke: Option<([f32; 3], f32)>, a: f32) {
        let sw = stroke.map_or(0., |s| s.1);
        let ro = r + sw * 0.5;
        let (xa, xb) = ((cx - ro - 1.).max(0.) as usize, ((cx + ro + 2.).min(self.w as f32)).max(0.) as usize);
        let (ya, yb) = ((cy - ro - 1.).max(0.) as usize, ((cy + ro + 2.).min(self.h as f32)).max(0.) as usize);
        for y in ya..yb { for x in xa..xb {
            let d = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
            if d > ro + 0.75 { continue; }
            if d < r - sw * 0.5 - 0.75 { self.blend(x, y, fill, a); continue; }
            let (mut cf, mut cs) = (0., 0.);
            for sy in 0..4 { for sx in 0..4 {
                let dx = x as f32 + (sx as f32 + 0.5) / 4. - cx; let dy = y as f32 + (sy as f32 + 0.5) / 4. - cy;
                let dd = (dx * dx + dy * dy).sqrt();
                if dd <= r - sw * 0.5 { cf += 1. / 16.; } else if dd <= ro { cs += 1. / 16.; }
            }}
            if sw == 0. { cf += cs; cs = 0.; }
            if cf > 0. { self.blend(x, y, fill, a * cf); }
            if let Some((sc, _)) = stroke { if cs > 0. { self.blend(x, y, sc, a * cs / (1. - cf * a).max(0.01).min(1.)); } }
        }}
    }
    /// "texto" falso: traços finos no lugar das letras (a visão precisa aprender a ignorar)
    fn text(&mut self, cx: f32, cy: f32, chars: usize, size: f32, c: [f32; 3], rng: &mut Lcg) {
        let cw = size * 0.6; let x0 = cx - cw * chars as f32 / 2.;
        for i in 0..chars {
            let bx = x0 + i as f32 * cw;
            for _ in 0..3 {
                let r = rng.next();
                let (vx, vy) = ((r % 3) as f32 * cw * 0.3, ((r >> 3) % 3) as f32 * size * 0.3);
                if r & 64 == 0 { self.rect(bx + vx, cy - size / 2. + vy, bx + vx + (size * 0.12).max(1.), cy - size / 2. + vy + size * 0.45, c, 1.); }
                else { self.rect(bx + vx * 0.5, cy - size / 2. + vy, bx + vx * 0.5 + cw * 0.5, cy - size / 2. + vy + (size * 0.12).max(1.), c, 1.); }
            }
        }
    }
    pub fn rgba(&self, dirt: &Dirt, rng: &mut Lcg) -> Vec<u8> {
        let k = 1. + ((rng.next() % 2001) as f32 / 1000. - 1.) * dirt.jitter;
        let off = ((rng.next() % 2001) as f32 / 1000. - 1.) * dirt.jitter * 40.;
        let mut out = Vec::with_capacity(self.w * self.h * 4);
        for p in &self.px {
            for c in p {
                let n = if dirt.noise > 0 { (rng.next() % (2 * dirt.noise as u64 + 1)) as f32 - dirt.noise as f32 } else { 0. };
                out.push((c * k + off + n).round().clamp(0., 255.) as u8);
            }
            out.push(255);
        }
        out
    }
}

/// Desenha o quadro do jogador `me`. Devolve (pixels RGBA, verdade em JSON).
pub fn render(frame: &Frame, me: u32, hero: i32, view: View, dirt: &Dirt, rng: &mut Lcg) -> (Vec<u8>, Value) {
    let pal = palette();
    let s = view.ppt() / 32.;
    let mut cv = Canvas::new(view);
    let player = frame.entities.iter().find(|e| e.id as u32 == me);
    let (px, py) = player.map_or((0., 0.), |e| (e.x, e.y));
    let (ox, oy) = (view.w as f32 / 2., view.h as f32 / 2.);
    let sx = |x: f32| (x - px) * s + ox;
    let sy = |y: f32| (y - py) * s + oy;
    let a = &frame.area;
    let mut floor_rects: Vec<[f32; 4]> = vec![];
    for z in &a.zones {
        if z.r#type == zone_type::DUMMY_ZONE { continue; }
        let c = match z.r#type {
            zone_type::SAFE_ZONE => SAFE,
            zone_type::EXIT_ZONE | zone_type::TELEPORT_ZONE | zone_type::VICTORY_ZONE => STRIP,
            _ => FLOOR,
        };
        let (x0, y0) = (z.x as f32, z.y as f32); // zonas já vêm em coordenadas do mundo
        let (x1, y1) = (x0 + z.width as f32, y0 + z.height as f32);
        floor_rects.push([x0, y0, x1, y1]);
        cv.rect(sx(x0), sy(y0), sx(x1), sy(y1), c, 1.);
        // grade: uma linha por tile, um pouco mais escura que o chão
        let g = [c[0] * 0.91, c[1] * 0.91, c[2] * 0.91];
        let mut t = (x0 / 32.).ceil() * 32.;
        while t < x1 { let gx = sx(t); cv.rect(gx.floor(), sy(y0), gx.floor() + 1., sy(y1), g, 1.); t += 32.; }
        let mut t = (y0 / 32.).ceil() * 32.;
        while t < y1 { let gy = sy(t); cv.rect(sx(x0), gy.floor(), sx(x1), gy.floor() + 1., g, 1.); t += 32.; }
    }
    let mut walls: Vec<[f32; 4]> = vec![];
    let mut truth_enemies = vec![];
    let kind = |e: &Entity| pal.fills.get(e.entity_type as usize).map(|f| f.2.as_str()).unwrap_or("Enemy");
    // paredes primeiro, depois pellets, depois inimigos (mesma ordem de camadas do jogo)
    for e in &frame.entities {
        if kind(e) == "Wall" {
            let (w, h) = (if e.width > 0. { e.width } else { e.radius * 2. }, if e.height > 0. { e.height } else { e.radius * 2. });
            let r = [e.x - w / 2., e.y - h / 2., e.x + w / 2., e.y + h / 2.];
            walls.push(r);
            cv.rect(sx(r[0]), sy(r[1]), sx(r[2]), sy(r[3]), OUTSIDE, 1.);
        }
    }
    for pass in 0..2 {
        for e in &frame.entities {
            if e.id as u32 == me { continue; }
            let k = kind(e);
            if matches!(k, "Wall" | "Region" | "Decor" | "Invisible" | "Player") { continue; }
            let pellet = k == "Item";
            if (pass == 0) != pellet { continue; }
            let r = (if e.visual_radius > 0. { e.visual_radius } else { e.radius }) * s;
            let (cx, cy) = (sx(e.x), sy(e.y));
            if cx + r < 0. || cy + r < 0. || cx - r > view.w as f32 || cy - r > view.h as f32 || r <= 0. { continue; }
            let (fill, stroke) = if pellet {
                let c = rgb(PELLETS[(e.id as usize * 2654435761usize >> 7) % PELLETS.len()]);
                (c, None)
            } else {
                let f = pal.fills.get(e.entity_type as usize).map_or((0x939393, 0x515151), |f| (f.0, f.1));
                let fill = if e.is_harmless { [110., 114., 124.] } else { rgb(f.0) };
                (fill, Some((rgb(f.1), (2. * s).max(1.))))
            };
            let alpha = if e.is_harmless { 0.45 } else if e.alpha > 0. && e.alpha < 1. { e.alpha.max(0.2) } else { 1. };
            cv.circle(cx, cy, r, fill, stroke, alpha);
            truth_enemies.push(json!({"cx": cx, "cy": cy, "r": r, "tipo": e.entity_type, "classe": k,
                "pellet": pellet, "inofensivo": e.is_harmless}));
        }
    }
    // jogador: cor do herói, nome em cima, barra de energia azul
    if let Some(e) = player {
        let (f, st) = pal.heroes.get(hero as usize).copied().unwrap_or((0xff0000, 0x800000));
        let r = e.radius * s;
        cv.circle(ox, oy, r, rgb(f), Some((rgb(st), (2. * s).max(1.))), 1.);
        if dirt.names {
            cv.text(ox, oy - r - 9. * s * 2., e.name.chars().count().max(4), 12. * s * 1.5, [20., 20., 20.], rng);
            // v9.6: barra de energia de verdade (enche conforme a energia, como no jogo): a Jogadora
            // lê pelos pixels quanto tem e sabe se o Voidborne (5 de energia) está disponível
            let frac = if e.max_energy > 0 { (e.energy / e.max_energy as f32).clamp(0., 1.) } else { 0. };
            cv.rect(ox - 16. * s, oy - r - 7. * s, ox + 16. * s, oy - r - 3. * s, [70., 70., 90.], 0.35);
            cv.rect(ox - 16. * s, oy - r - 7. * s, ox - 16. * s + 32. * s * frac, oy - r - 3. * s, [0., 0., 255.], 1.);
        }
    }
    // HUD: título em cima, painel do herói e minimapa embaixo, texto no canto
    if dirt.hud {
        let (w, h) = (view.w as f32, view.h as f32);
        cv.text(w / 2., h * 0.035, 18, h * 0.05, [255., 255., 255.], rng);
        cv.text(w / 2., h * 0.085, 6, h * 0.04, [255., 255., 255.], rng);
        cv.text(w * 0.09, h * 0.02, 22, h * 0.03, [200., 200., 200.], rng);
        cv.rect(w * 0.3, h * 0.865, w * 0.7, h, [30., 30., 30.], 1.);
        cv.rect(w * 0.3, h * 0.855, w * 0.7, h * 0.87, [200., 20., 20.], 1.);
        cv.circle(w * 0.34, h * 0.93, h * 0.035, [220., 0., 0.], Some(([120., 0., 0.], 1.)), 1.);
        for i in 0..2 { let x = w * (0.6 + i as f32 * 0.05); cv.rect(x, h * 0.9, x + h * 0.045, h * 0.96, [200., 180., 20.], 1.); }
        cv.rect(0., h * 0.92, w * 0.3, h, [200., 200., 200.], 0.85);
    }
    // amostras de parede "de verdade" ao redor do jogador (raio do corpo 0.47 tile)
    let mut wall_samples = vec![];
    for _ in 0..48 {
        let tx = ((rng.next() % 1201) as f32 / 100.) - 6.; let ty = ((rng.next() % 801) as f32 / 100.) - 4.;
        let (wx, wy) = (px + tx * 32., py + ty * 32.); let br = 0.47 * 32.;
        let inside = floor_rects.iter().any(|r| wx - br >= r[0] - 0.01 && wx + br <= r[2] + 0.01 && wy - br >= r[1] - 0.01 && wy + br <= r[3] + 0.01)
            || floor_covers(&floor_rects, wx, wy, br);
        let hit_wall = walls.iter().any(|r| wx + br > r[0] && wx - br < r[2] && wy + br > r[1] && wy - br < r[3]);
        wall_samples.push(json!([tx, ty, !inside || hit_wall]));
    }
    let rgba = cv.rgba(dirt, rng);
    let truth = json!({"w": view.w, "h": view.h, "ppt": view.ppt(), "jogador": [ox, oy],
        "area": a.number, "inimigos": truth_enemies, "paredes": wall_samples});
    (rgba, truth)
}

/// o corpo pode ficar em cima de duas zonas encostadas (ex.: zona segura + área ativa)
fn floor_covers(rects: &[[f32; 4]], x: f32, y: f32, br: f32) -> bool {
    let pts = [(x - br, y), (x + br, y), (x, y - br), (x, y + br), (x, y),
        (x - br * 0.7, y - br * 0.7), (x + br * 0.7, y - br * 0.7), (x - br * 0.7, y + br * 0.7), (x + br * 0.7, y + br * 0.7)];
    pts.iter().all(|&(a, b)| rects.iter().any(|r| a >= r[0] - 0.01 && a <= r[2] + 0.01 && b >= r[1] - 0.01 && b <= r[3] + 0.01))
}

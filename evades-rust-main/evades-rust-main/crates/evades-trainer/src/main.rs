//! evades-trainer — etapa 1 da v9 (simulador sem tela).
//!   evades-trainer determinismo [--semente 7] [--segundos 30]
//!   evades-trainer prova [--sementes 1-20] [--politica deriva] [--segundos 120]
//!   evades-trainer velocidade [--mundos 12] [--segundos 20]
//!   evades-trainer quadros [--saida pasta] [--areas 1-40] [--por-area 30] [--largura 720] [--limpo] [--png 6]
//!   evades-trainer prova --politica vidente [--sementes 1-8] [--segundos 120] [--paralelo 4]
//!   evades-trainer servir [--futuros 2] [--feixe 3] [--calmo 6] (v9.7: 0 desliga a pressa no calmo)     (um mundo para a escola v9, via stdin/stdout)
//!   evades-trainer reais --entrada data/clips --saida pasta     (converte os JPG dos clipes para a visão)
//! Toda saída é uma linha JSON por resultado (o laboratório lê isso).
use evades_trainer::*;
use serde_json::json;
use std::time::Instant;

fn arg(args: &[String], name: &str, default: &str) -> String {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned().unwrap_or(default.into())
}
fn seeds(spec: &str) -> Vec<u64> {
    let mut out = vec![];
    for part in spec.split(',') {
        if let Some((a, b)) = part.split_once('-') {
            let (a, b): (u64, u64) = (a.trim().parse().unwrap_or(1), b.trim().parse().unwrap_or(1));
            out.extend(a..=b);
        } else if let Ok(v) = part.trim().parse() {
            out.push(v);
        }
    }
    out
}

/// Mesmas teclas nos dois mundos, a cada 0,25 s.
fn drive(a: &mut World, b: &mut World, rng: &mut Lcg, ticks: u64) -> Result<Option<u64>, String> {
    for _ in 0..ticks {
        if a.tick() % 15 == 0 {
            let act = Policy::Drift.choose(rng);
            a.act(act)?;
            b.act(act)?;
        }
        a.step()?;
        b.step()?;
        if a.fingerprint() != b.fingerprint() {
            return Ok(Some(a.tick()));
        }
    }
    Ok(None)
}

fn determinism(args: &[String]) -> Result<bool, String> {
    let seed: u64 = arg(args, "--semente", "7").parse().unwrap_or(7);
    let secs: f64 = arg(args, "--segundos", "30").parse().unwrap_or(30.);
    let ticks = (secs * 60.) as u64;
    // 1) mesma semente + mesmas teclas = mesmo jogo
    let mut a = World::new(seed)?;
    let mut b = World::new(seed)?;
    let t1 = drive(&mut a, &mut b, &mut Lcg(seed), ticks)?;
    // 2) cópia no meio do jogo: original e cópia seguem iguais (base da Professora Vidente)
    let mut c = a.clone();
    let mut d = a.clone();
    let t2 = drive(&mut c, &mut d, &mut Lcg(seed + 1), ticks)?;
    // 3) a cópia é independente: mexer na cópia não muda o original
    let before = a.fingerprint();
    let mut e = a.clone();
    for _ in 0..120 { e.act(5)?; e.step()?; }
    let independent = a.fingerprint() == before;
    // 4) sementes diferentes dão jogos diferentes
    let x = World::new(seed)?;
    let mut y = World::new(seed + 1000)?;
    let mut xx = x.clone();
    for _ in 0..60 { xx.step()?; y.step()?; }
    let differ = xx.fingerprint() != y.fingerprint();
    let ok = t1.is_none() && t2.is_none() && independent && differ;
    println!("{}", json!({
        "teste": "determinismo", "ok": ok, "semente": seed, "segundos": secs,
        "mesma_semente_mesmo_jogo": t1.is_none(), "divergiu_no_tick": t1,
        "copia_segue_igual": t2.is_none(), "copia_divergiu_no_tick": t2,
        "copia_independente": independent, "sementes_diferentes_diferem": differ,
        "area_final": a.area()
    }));
    Ok(ok)
}

fn vcfg(args: &[String]) -> vidente::Config {
    let d = vidente::Config::default();
    vidente::Config {
        futuros: arg(args, "--futuros", &d.futuros.to_string()).parse().unwrap_or(d.futuros),
        h1: arg(args, "--h1", &d.h1.to_string()).parse().unwrap_or(d.h1),
        h2: arg(args, "--h2", &d.h2.to_string()).parse().unwrap_or(d.h2),
        feixe: arg(args, "--feixe", &d.feixe.to_string()).parse().unwrap_or(d.feixe),
        amostra: d.amostra,
        calmo: arg(args, "--calmo", &d.calmo.to_string()).parse().unwrap_or(d.calmo),
        fundo: arg(args, "--fundo", "0") == "1",
    }
}

/// v9 etapa 3: só a Professora Vidente joga (várias sementes em paralelo).
fn prova_vidente(args: &[String]) -> Result<bool, String> {
    let list = seeds(&arg(args, "--sementes", "1-8"));
    let secs: f64 = arg(args, "--segundos", "120").parse().unwrap_or(120.);
    let par: usize = arg(args, "--paralelo", "4").parse().unwrap_or(4).max(1);
    let cada: u64 = arg(args, "--cada", "6").parse().unwrap_or(6);
    let cfg = vcfg(args);
    let t0 = Instant::now();
    let fila = std::sync::Arc::new(std::sync::Mutex::new(list.clone()));
    let (tx, rx) = std::sync::mpsc::channel();
    let hs: Vec<_> = (0..par).map(|_| { let f = fila.clone(); let tx = tx.clone(); std::thread::spawn(move || loop {
        let s = { let mut q = f.lock().unwrap(); if q.is_empty() { break; } q.remove(0) };
        let r = vidente::prova(s, secs, cada, &cfg);
        let _ = tx.send((s, r));
    }) }).collect();
    drop(tx);
    let (mut mortes, mut soma, mut n) = (0, 0, 0);
    for (s, r) in rx {
        let r = r?;
        n += 1; soma += r.area_max; if r.morreu { mortes += 1; }
        println!("{}", json!({"teste": "prova_vidente", "semente": s, "area_max": r.area_max, "morreu": r.morreu, "completou_40": r.completou,
            "segundos_jogo": (r.segundos * 10.).round() / 10.}));
    }
    for h in hs { let _ = h.join(); }
    println!("{}", json!({"teste": "prova_vidente_resumo", "provas": n, "mortes": mortes, "media_area": soma as f64 / n.max(1) as f64,
        "segundos_reais": t0.elapsed().as_secs_f64().round()}));
    Ok(true)
}

fn prova(args: &[String]) -> Result<bool, String> {
    if arg(args, "--politica", "") == "vidente" { return prova_vidente(args); }
    let list = seeds(&arg(args, "--sementes", "1-20"));
    let policy = Policy::parse(&arg(args, "--politica", "deriva")).ok_or("política: direita | aleatoria | deriva")?;
    let secs: f64 = arg(args, "--segundos", "120").parse().unwrap_or(120.);
    let mut total = 0;
    let mut wins = 0;
    for s in &list {
        let r = run(*s, policy, secs)?;
        total += r.max_area;
        if r.completed && !r.died { wins += 1; }
        println!("{}", json!({"teste": "prova", "semente": r.seed, "area_max": r.max_area, "morreu": r.died,
            "completou_40": r.completed, "segundos_jogo": r.seconds, "ticks": r.ticks}));
    }
    println!("{}", json!({"teste": "prova_resumo", "provas": list.len(), "sem_morte_40": wins,
        "media_area": total as f64 / list.len().max(1) as f64, "politica": format!("{policy:?}")}));
    Ok(true)
}

fn velocidade(args: &[String]) -> Result<bool, String> {
    let worlds: usize = arg(args, "--mundos", "12").parse().unwrap_or(12);
    let secs: f64 = arg(args, "--segundos", "20").parse().unwrap_or(20.);
    let start = Instant::now();
    let handles: Vec<_> = (0..worlds).map(|i| std::thread::spawn(move || -> Result<(u64, u64, f64), String> {
        let mut ticks = 0u64;
        let mut resets = 0u64;
        let mut seed = 100 + i as u64;
        let mut w = World::new(seed)?;
        let mut rng = Lcg(seed);
        let t0 = Instant::now();
        while t0.elapsed().as_secs_f64() < secs {
            if w.tick() % 15 == 0 { w.act(Policy::Drift.choose(&mut rng))?; }
            w.step()?;
            ticks += 1;
            if !w.alive() || w.completed() {
                resets += 1; seed += 1000; w = World::new(seed)?;
            }
        }
        // custo de copiar o mundo (cada passo da Vidente copia o mundo)
        let c0 = Instant::now();
        let mut n = 0;
        while c0.elapsed().as_secs_f64() < 1. { let c = w.clone(); std::hint::black_box(&c); n += 1; }
        Ok((ticks, resets, n as f64 / c0.elapsed().as_secs_f64()))
    })).collect();
    let mut ticks = 0;
    let mut resets = 0;
    let mut clones = 0.;
    for h in handles {
        let (t, r, c) = h.join().map_err(|_| "thread caiu")??;
        ticks += t; resets += r; clones += c;
    }
    let wall = start.elapsed().as_secs_f64() - 1.;
    let tps = ticks as f64 / wall;
    println!("{}", json!({"teste": "velocidade", "mundos": worlds, "ticks_por_segundo_total": tps.round(),
        "ticks_por_segundo_por_mundo": (tps / worlds as f64).round(),
        "vezes_tempo_real_por_mundo": (tps / worlds as f64 / 60.).round(),
        "vezes_tempo_real_total": (tps / 60.).round(), "copias_por_segundo_por_mundo": (clones / worlds as f64).round(),
        "recomecos": resets}));
    Ok(true)
}

/// Etapa 2: telas desenhadas pelo simulador. Para cada área, joga com a política burra e
/// guarda um quadro a cada 0,1 s: NNNNN.rgba (só pixels, o que a Jogadora recebe) e
/// NNNNN.json (a verdade, que só a calibração lê).
fn quadros(args: &[String]) -> Result<bool, String> {
    let out = std::path::PathBuf::from(arg(args, "--saida", "quadros_v9"));
    std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    let areas = seeds(&arg(args, "--areas", "1-40"));
    let per: usize = arg(args, "--por-area", "30").parse().unwrap_or(30);
    let width: usize = arg(args, "--largura", "720").parse().unwrap_or(720);
    let pngs: usize = arg(args, "--png", "6").parse().unwrap_or(6);
    let view = render::View { w: width, h: width * 9 / 16 };
    let dirt = if args.iter().any(|a| a == "--limpo") { render::Dirt::clean() } else { render::Dirt::default() };
    let mut rng = Lcg(arg(args, "--semente", "1").parse().unwrap_or(1));
    let (mut n, start) = (0usize, Instant::now());
    let mut draw_ms = 0f64;
    let mut index = vec![];
    for &area in &areas {
        let mut got = 0;
        let mut seed = area * 1000;
        let mut tries = 0;
        while got < per && tries < 20 {
            tries += 1; seed += 1;
            let mut w = match World::new_at(seed, area as usize) { Ok(w) => w, Err(_) => break };
            // espera os inimigos se espalharem e anda um pouco
            let mut act = 1;
            for t in 0..(per as u64 * 6 + 60) {
                if t % 15 == 0 { act = Policy::Drift.choose(&mut rng); w.act(act)?; }
                w.step()?;
                if !w.alive() || w.area() != area as usize { break; }
                if t >= 60 && t % 6 == 0 && got < per {
                    let t0 = Instant::now();
                    let (px, truth) = w.draw(view, &dirt, &mut rng);
                    draw_ms += t0.elapsed().as_secs_f64() * 1000.;
                    let name = format!("{n:05}");
                    std::fs::write(out.join(format!("{name}.rgba")), &px).map_err(|e| e.to_string())?;
                    let mut truth = truth; truth["acao"] = json!(act); truth["semente"] = json!(seed); truth["tick"] = json!(w.tick());
                    std::fs::write(out.join(format!("{name}.json")), truth.to_string()).map_err(|e| e.to_string())?;
                    if n < pngs || (got == 0 && area % 10 == 0) {
                        image::save_buffer(out.join(format!("{name}.png")), &px, view.w as u32, view.h as u32, image::ColorType::Rgba8).map_err(|e| e.to_string())?;
                    }
                    index.push(json!({"arquivo": name, "area": area}));
                    n += 1; got += 1;
                }
            }
        }
    }
    std::fs::write(out.join("indice.json"), json!({"w": view.w, "h": view.h, "ppt": view.ppt(), "quadros": index}).to_string()).map_err(|e| e.to_string())?;
    println!("{}", json!({"teste": "quadros", "quadros": n, "areas": areas.len(), "largura": view.w, "altura": view.h,
        "ppt": view.ppt(), "ms_por_quadro_desenho": (draw_ms / n.max(1) as f64 * 100.).round() / 100.,
        "segundos": (start.elapsed().as_secs_f64() * 10.).round() / 10., "pasta": out.display().to_string()}));
    Ok(n > 0)
}

/// Converte os quadros reais gravados pelo laboratório (data/clips/*/NN.jpg) para RGBA cru,
/// no mesmo formato que a calibração lê. Assim a visão é testada nos dois tipos de quadro.
fn reais(args: &[String]) -> Result<bool, String> {
    let inp = std::path::PathBuf::from(arg(args, "--entrada", "data/clips"));
    let out = std::path::PathBuf::from(arg(args, "--saida", "reais_v9"));
    let max: usize = arg(args, "--max", "400").parse().unwrap_or(400);
    std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    let mut files = vec![];
    let mut stack = vec![inp.clone()];
    while let Some(d) = stack.pop() {
        if let Ok(rd) = std::fs::read_dir(&d) {
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() { stack.push(p); }
                else if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("jpg") || x.eq_ignore_ascii_case("png")) { files.push(p); }
            }
        }
    }
    files.sort();
    // espalha a amostra pelos clipes em vez de pegar só os primeiros
    let step = (files.len() / max.max(1)).max(1);
    let mut index = vec![];
    for (n, p) in files.iter().step_by(step).take(max).enumerate() {
        let img = match image::open(p) { Ok(i) => i.to_rgba8(), Err(_) => continue };
        let name = format!("{n:05}");
        std::fs::write(out.join(format!("{name}.rgba")), img.as_raw()).map_err(|e| e.to_string())?;
        index.push(json!({"arquivo": name, "w": img.width(), "h": img.height(), "origem": p.display().to_string()}));
    }
    std::fs::write(out.join("indice.json"), json!({"quadros": index}).to_string()).map_err(|e| e.to_string())?;
    println!("{}", json!({"teste": "reais", "quadros": index.len(), "encontrados": files.len(), "pasta": out.display().to_string()}));
    Ok(true)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let cmd = args.get(1).map(String::as_str).unwrap_or("ajuda");
    let res = match cmd {
        "determinismo" => determinism(&args),
        "prova" => prova(&args),
        "velocidade" => velocidade(&args),
        "quadros" => quadros(&args),
        "reais" => reais(&args),
        "servir" => servir::servir(vcfg(&args), arg(&args, "--cada", "6").parse().unwrap_or(6)).map(|_| true),
        _ => {
            eprintln!("uso: evades-trainer determinismo | prova | velocidade | quadros | reais   (veja o README_v9.md)");
            Ok(true)
        }
    };
    match res {
        Ok(true) => {}
        Ok(false) => std::process::exit(1),
        Err(e) => { eprintln!("erro: {e}"); std::process::exit(2) }
    }
}

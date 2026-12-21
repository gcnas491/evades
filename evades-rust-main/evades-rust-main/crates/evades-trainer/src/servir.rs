//! v9 — um mundo servido pela entrada/saída padrão para o Node (mundo.js).
//! Entrada: uma linha JSON por comando. Saída: uma linha JSON e, se "bytes" > 0, os pixels RGBA crus.
//!   {"c":"novo","semente":7,"area":1,"alto":405}
//!   {"c":"passo","acao":3,"ticks":6,"quadro":true,"prof":true,"leque":false}
//!       -> cabeçalho + pixels (o que a Jogadora vê) e, com prof, UMA LINHA A MAIS com o plano
//!          da Professora (sai depois, para a visão da Jogadora rodar enquanto ela pensa)
//!   {"c":"voltar","s":2.0}     (rebobina até 2 s, para a aula da morte)
//!   {"c":"sair"}
//! O cabeçalho NÃO leva inimigos: posição/área do herói servem só para o placar e o replay.
use crate::{render, vidente, Lcg, World};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{BufRead, Write};

pub fn servir(cfg: vidente::Config, cada: u64) -> Result<(), String> {
    let _ = cada;
    let stdin = std::io::stdin();
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    let mut view = render::View { w: 720, h: 405 };
    let dirt = render::Dirt::default();
    let mut rng = Lcg(12345);
    let mut w: Option<World> = None;
    let mut hist: VecDeque<World> = VecDeque::new();
    let cabe = |w: &World, extra: Value| -> Value {
        let mut h = json!({"ok": true, "tick": w.tick(), "area": w.area(), "regiao_ok": w.in_start_region(), "vivo": w.alive(),
            "completo": w.completed() || (w.in_start_region() && w.area() > 40), "segurando": w.held(),
            "pos": w.position().map(|(x, y)| [x / 32., y / 32.]), "bytes": 0,
            "void": w.in_void(), "void_area": w.void_area(), "void_usos": w.void_usos, "void_passou": w.void_passou,
            "invuln": w.invulneravel(), "status": w.status()});
        if let (Value::Object(a), Value::Object(b)) = (&mut h, extra) { for (k, v) in b { a.insert(k, v); } }
        h
    };
    for linha in stdin.lock().lines() {
        let linha = linha.map_err(|e| e.to_string())?;
        if linha.trim().is_empty() { continue; }
        let m: Value = match serde_json::from_str(&linha) { Ok(v) => v, Err(e) => { writeln!(out, "{}", json!({"erro": e.to_string(), "bytes": 0})).ok(); out.flush().ok(); continue; } };
        let c = m["c"].as_str().unwrap_or("");
        match c {
            "sair" => break,
            "novo" => {
                let s = m["semente"].as_u64().unwrap_or(1);
                let a = m["area"].as_u64().unwrap_or(1) as usize;
                let v = m["void"].as_u64().unwrap_or(0) as usize;
                // v9.6: altura da tela (405 = 16:9; 450 = janela 16:10 como 1152x720). Mesma escala: 18 px/tile
                view.h = m["alto"].as_u64().map(|x| x.clamp(300, 600) as usize).unwrap_or(405);
                match if v > 0 { World::new_void(s, a, v) } else { World::new_at(s, a) } {
                    Ok(nw) => { hist.clear(); hist.push_back(nw.clone()); writeln!(out, "{}", cabe(&nw, json!({}))).ok(); w = Some(nw); }
                    Err(e) => { writeln!(out, "{}", json!({"erro": e, "bytes": 0})).ok(); }
                }
            }
            "passo" | "voltar" => {
                let Some(mundo) = w.as_mut() else { writeln!(out, "{}", json!({"erro": "sem mundo (mande novo)", "bytes": 0})).ok(); out.flush().ok(); continue; };
                if c == "voltar" {
                    let alvo = mundo.tick().saturating_sub((m["s"].as_f64().unwrap_or(2.) * 60.) as u64);
                    while hist.len() > 1 && hist.back().is_some_and(|h| h.tick() > alvo) { hist.pop_back(); }
                    if let Some(h) = hist.back() { *mundo = h.clone(); }
                    writeln!(out, "{}", cabe(mundo, json!({}))).ok();
                    out.flush().ok();
                    continue;
                }
                let a = m["acao"].as_u64().unwrap_or(0) as usize;
                let n = m["ticks"].as_u64().unwrap_or(6).max(1);
                if let Err(e) = mundo.act(a) { writeln!(out, "{}", json!({"erro": e, "bytes": 0})).ok(); out.flush().ok(); continue; }
                for _ in 0..n { if mundo.step().is_err() || !mundo.alive() { break; } }
                if mundo.alive() { hist.push_back(mundo.clone()); if hist.len() > 100 { hist.pop_front(); } }
                if m["quadro"].as_bool().unwrap_or(true) {
                    let (px, _verdade) = mundo.draw(view, &dirt, &mut rng);   // a verdade fica aqui dentro
                    writeln!(out, "{}", cabe(mundo, json!({"w": view.w, "h": view.h, "bytes": px.len()}))).ok();
                    out.write_all(&px).ok();
                } else {
                    writeln!(out, "{}", cabe(mundo, json!({}))).ok();
                }
                out.flush().ok();
                if m["prof"].as_bool().unwrap_or(false) {
                    let prof = if mundo.alive() {
                        // v9.7: "fundo": true nas áreas onde a Professora costuma falhar
                        let mut c = cfg;
                        if m["fundo"].as_bool().unwrap_or(false) { c.fundo = true; }
                        let p = vidente::planejar(mundo, &c, m["leque"].as_bool().unwrap_or(false));
                        json!({"a": p.acao, "notas": p.notas.iter().map(|n| (n * 10.).round() / 10.).collect::<Vec<_>>(), "perigo": p.perigo, "modo": p.modo,
                            "folga": (p.folga * 100.).round() / 100.,
                            "leque": p.leque.map(|l| l.into_iter().map(|(c, ok)| json!({"p": c.iter().map(|q| [(q[0] * 100.).round() / 100., (q[1] * 100.).round() / 100.]).collect::<Vec<_>>(), "ok": ok})).collect::<Vec<_>>())})
                    } else { Value::Null };
                    writeln!(out, "{}", json!({"prof": prof, "bytes": 0})).ok();
                }
            }
            _ => { writeln!(out, "{}", json!({"erro": format!("comando desconhecido: {c}"), "bytes": 0})).ok(); }
        }
        out.flush().ok();
    }
    Ok(())
}

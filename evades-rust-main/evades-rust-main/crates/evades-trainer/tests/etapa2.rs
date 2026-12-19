use evades_trainer::{render::{Dirt, View}, *};

#[test]
fn tela_desenhada_tem_jogador_no_centro_e_chao_branco() {
    let mut w = World::new(2).unwrap();
    for _ in 0..30 { w.step().unwrap(); }
    let v = View::default();
    let (px, truth) = w.draw(v, &Dirt::clean(), &mut Lcg(1));
    assert_eq!(px.len(), v.w * v.h * 4);
    let at = |x: usize, y: usize| { let i = (y * v.w + x) * 4; (px[i], px[i + 1], px[i + 2]) };
    let (r, g, b) = at(v.w / 2, v.h / 2);
    assert!(r > 150 && g < 80 && b < 80, "o centro deveria ser o herói vermelho: {r} {g} {b}");
    assert_eq!(truth["ppt"], 18.0);
    assert!(truth["inimigos"].as_array().unwrap().iter().any(|e| !e["pellet"].as_bool().unwrap()));
    let floor = (0..v.w).filter(|&x| at(x, v.h / 2 + 40) == (248, 248, 248)).count();
    assert!(floor > v.w / 4, "chão branco quase não apareceu: {floor}");
}

#[test]
fn mesma_semente_mesma_tela() {
    let a = World::new_at(9, 12).unwrap();
    let b = World::new_at(9, 12).unwrap();
    assert_eq!(a.area(), 12);
    let (pa, _) = a.draw(View::default(), &Dirt::default(), &mut Lcg(5));
    let (pb, _) = b.draw(View::default(), &Dirt::default(), &mut Lcg(5));
    assert!(pa == pb);
}

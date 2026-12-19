use evades_trainer::*;

#[test]
fn mesma_semente_mesmas_teclas_mesmo_jogo() {
    let mut a = World::new(3).unwrap();
    let mut b = World::new(3).unwrap();
    let mut r = Lcg(3);
    for t in 0..900 {
        if t % 15 == 0 { let x = Policy::Drift.choose(&mut r); a.act(x).unwrap(); b.act(x).unwrap(); }
        a.step().unwrap(); b.step().unwrap();
        assert_eq!(a.fingerprint(), b.fingerprint(), "divergiu no tick {t}");
    }
}

#[test]
fn copia_do_mundo_e_identica_e_independente() {
    let mut a = World::new(11).unwrap();
    for _ in 0..300 { a.act(1).unwrap(); a.step().unwrap(); }
    let before = a.fingerprint();
    let mut c = a.clone();
    assert_eq!(c.fingerprint(), before);
    for _ in 0..120 { c.act(5).unwrap(); c.step().unwrap(); }
    assert_eq!(a.fingerprint(), before, "mexer na cópia mudou o original");
    let mut d = a.clone();
    for _ in 0..120 { a.act(3).unwrap(); a.step().unwrap(); d.act(3).unwrap(); d.step().unwrap(); }
    assert_eq!(a.fingerprint(), d.fingerprint());
}

#[test]
fn comeca_na_area_1_do_central_core_com_status_maximo() {
    let w = World::new(1).unwrap();
    assert_eq!(w.area(), 1);
    assert!(w.in_start_region());
    assert!(w.alive());
    let e = w.sim.player_entity(w.id).unwrap();
    assert_eq!(e.speed, 510.);
    assert_eq!(e.energy_regen, 7.);
}

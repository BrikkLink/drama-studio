"""
Test navigateur (phase 4.8) : lip sync et performance de personnage. Aucun modèle, aucun appel réel, aucun crédit.
Parcours S26 : plan à trois personnages (Lina à l'image, Sami qui l'interrompt, Nora hors champ) + plan suivant qui
continue la réplique de Lina → éditeur de performance → réglages (rythme, pause, émotion) → audio importé (durée
mesurée) → piste labiale (visèmes) → piste obsolète après modification → recalcul et validation → aperçu schématique
→ directions de jeu → version verrouillée → tâches de lip sync simulées (reprise, résultat inconnu, annulation)
→ plan verrouillé. Puis Chrome PC : même page, lisible, aucune erreur. Aucune requête hors du serveur local.
Usage : python3 tests/e2e/performance.py <url> <code_installation> [dossier_captures]
"""
import os
import re
import sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

BASE, CODE = sys.argv[1], sys.argv[2]
SHOTS = (sys.argv[3].rstrip("/") + "/") if len(sys.argv) > 3 else None
WAV = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../apps/backend/test/fixtures/a.wav")


def shot(page, name):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}{name}.png", full_page=True)


SEED = """async () => {
  const j = async (method, url, body) => {
    const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error(url + ' ' + r.status + ' ' + await r.text());
    return r.json();
  };
  const project = (await j('POST', '/api/projects', { name: 'Le Café du Coin' })).project.id;
  const bible = (await j('POST', `/api/projects/${project}/art-directions`, { name: 'Toon cinéma', styleFamily: '3d_toon', stylePrompt: 'Animation 3D toon cinématographique', aspectRatio: '9:16' })).artDirection;
  await j('POST', `/api/art-directions/${bible.id}/versions/${bible.versions[0].id}/validate`, { makeCurrent: true });
  const season = (await j('POST', `/api/projects/${project}/seasons`, { number: 1 })).season.id;
  const episode = (await j('POST', `/api/seasons/${season}/episodes`, { number: 1, title: 'Retard' })).episode.id;
  const ids = {};
  for (const name of ['Lina', 'Sami', 'Nora']) {
    ids[name] = (await j('POST', '/api/characters', { name })).character.id;
    await j('POST', `/api/characters/${ids[name]}/projects`, { projectId: project });
  }
  const voice = (await j('POST', `/api/characters/${ids.Lina}/voices`, { name: 'Voix de Lina', isPrimary: true })).item.id;
  const v = (await j('POST', `/api/characters/${ids.Lina}/voices/${voice}/versions`, { model: 'simulated-media/voice-free', voiceKey: 'sim-fr-b' })).voice.versions[0].id;
  await j('POST', `/api/characters/${ids.Lina}/voices/${voice}/versions/${v}/validate`, { makeCurrent: true });
  const seq = (await j('POST', `/api/episodes/${episode}/sequences`, { title: 'Ouverture' })).sequence.id;
  const scene = (await j('POST', `/api/sequences/${seq}/scenes`, { title: 'Le café' })).scene.id;
  for (const n of ['Lina', 'Sami', 'Nora']) await j('POST', `/api/scenes/${scene}/characters`, { characterId: ids[n] });
  const s1 = (await j('POST', `/api/scenes/${scene}/shots`, { title: 'Plan dialogue', durationMs: 6000, shotSize: 'medium' })).shot.id;
  await j('POST', `/api/shots/${s1}/characters`, { characterId: ids.Lina, screenPosition: 'left' });
  await j('POST', `/api/shots/${s1}/characters`, { characterId: ids.Sami, screenPosition: 'right' });
  await j('POST', `/api/shots/${s1}/characters`, { characterId: ids.Nora, screenPosition: 'off_screen' });
  const lina = (await j('POST', `/api/shots/${s1}/beats`, { kind: 'line', characterId: ids.Lina, targetCharacterId: ids.Sami, line: { text: 'Tu es encore en retard, Sami.' } })).beatId;
  await j('POST', `/api/shots/${s1}/beats`, { kind: 'reaction', characterId: ids.Sami, timing: 'with_previous', description: 'lève les yeux au ciel' });
  await j('POST', `/api/shots/${s1}/beats`, { kind: 'line', characterId: ids.Sami, timing: 'with_previous', line: { text: 'Le bus ne passait plus !', pauseBeforeMs: 900 } });
  await j('POST', `/api/shots/${s1}/beats`, { kind: 'line', characterId: ids.Nora, line: { text: 'On ferme dans cinq minutes.', lipSync: 'off_screen' } });
  const s2 = (await j('POST', `/api/scenes/${scene}/shots`, { title: 'Contrechamp', durationMs: 3000, shotSize: 'close' })).shot.id;
  await j('POST', `/api/shots/${s2}/characters`, { characterId: ids.Lina, screenPosition: 'center' });
  await j('POST', `/api/shots/${s2}/beats`, { kind: 'line', characterId: ids.Lina, line: { text: 'Comme hier.', continuesFromBeatId: lina } });
  return { s1, s2 };
}"""

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errors, outside = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    host = urlparse(BASE).hostname
    page.on("request", lambda r: outside.append(r.url) if urlparse(r.url).hostname not in (host, None) and not r.url.startswith("data:") else None)
    page.on("dialog", lambda d: d.accept())

    page.goto(BASE)
    page.fill("#setupCode", CODE)
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    page.click("text=Plus tard")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()
    seed = page.evaluate(SEED)

    # --- 1. Depuis le plan, ouvrir l'éditeur de performance
    page.goto(f"{BASE}/shots/{seed['s1']}")
    page.get_by_role("link", name="Performance").click()
    expect(page.get_by_role("heading", name="Performance", exact=True)).to_be_visible()
    expect(page.get_by_role("note")).to_contain_text("aucune vidéo n'est animée")
    lines = page.get_by_test_id("line")
    expect(lines).to_have_count(3)
    lina, sami, nora = lines.nth(0), lines.nth(1), lines.nth(2)
    expect(lina).to_contain_text("Durée estimée")
    expect(lina).to_contain_text("Voix de Lina v1")
    expect(sami).to_contain_text("Aucune voix validée")
    expect(lina).to_contain_text("Coupé·e par Sami")  # interruption : Sami commence pendant la réplique de Lina
    expect(nora).to_contain_text("hors champ")
    expect(nora).to_contain_text("non nécessaire")
    issues = page.locator("section[aria-labelledby='issues-title']")
    expect(issues).to_contain_text("hors champ")
    expect(page.get_by_test_id("face")).to_have_count(3)
    shot(page, "performance-1-ouverture")

    # --- 2. Réglages d'interprétation de Lina
    lina.get_by_role("button", name="Réglages").click()
    dlg = page.get_by_role("dialog")
    dlg.get_by_label("Rythme (×)").fill("1.1")
    dlg.get_by_label("Pause avant (ms)").fill("200")
    dlg.get_by_label("Émotion").fill("agacée")
    dlg.get_by_role("button", name="Enregistrer").click()
    expect(page.get_by_role("dialog")).to_have_count(0)
    expect(lina).to_contain_text("Émotion : agacée")
    expect(lina).to_contain_text("Rythme ×1.1")

    # --- 3. Audio importé → durée MESURÉE
    lina.get_by_role("button", name="Réglages").click()
    page.get_by_role("dialog").get_by_role("button", name="Associer un audio").click()
    page.get_by_role("dialog").last.locator("input[type=file]").set_input_files(WAV)
    expect(page.get_by_role("dialog")).to_have_count(0, timeout=15000)
    expect(lina).to_contain_text("Durée mesurée : 1,00 s")
    expect(lina).to_contain_text("Audio v1")

    # --- 4. Piste labiale : calcul, visèmes, validation
    lina.get_by_role("button", name="Calculer la piste").click()
    expect(lina).to_contain_text("v1 · Brouillon")
    lina.get_by_role("button", name="Voir les visèmes").click()
    expect(lina.get_by_test_id("track-view")).to_contain_text("visèmes")
    expect(lina.get_by_role("img", name="Courbe d'ouverture de la bouche")).to_be_visible()
    shot(page, "performance-2-visemes")
    lina.get_by_role("button", name="Valider la piste").click()
    expect(lina).to_contain_text("v1 · Validée (figée)")

    # --- 5. Modifier le rythme rend la piste obsolète ; recalcul → v2 validée
    lina.get_by_role("button", name="Réglages").click()
    page.get_by_role("dialog").get_by_label("Rythme (×)").fill("1.2")
    page.get_by_role("dialog").get_by_role("button", name="Enregistrer").click()
    expect(lina).to_contain_text("obsolète")
    lina.get_by_role("button", name="Recalculer la piste").click()
    expect(lina).to_contain_text("v2 · Brouillon")
    lina.get_by_role("button", name="Valider la piste").click()
    expect(lina).to_contain_text("v2 · Validée (figée)")
    sami.get_by_role("button", name="Calculer la piste").click()
    sami.get_by_role("button", name="Valider la piste").click()
    expect(sami).to_contain_text("v1 · Validée (figée)")

    # --- 6. Aperçu schématique : la lecture avance, le libellé est honnête
    preview = page.locator("section[aria-labelledby='preview-title']")
    expect(preview).to_contain_text("schéma, pas une animation")
    preview.get_by_role("button", name="Lecture").click()
    page.wait_for_timeout(700)
    preview.get_by_role("button", name="Pause").click()
    assert page.get_by_test_id("preview-time").inner_text() != "0,00 s"
    expect(page.locator("section[aria-labelledby='tl-title']")).to_contain_text("écoute Lina")

    # --- 7. Directions de jeu → version → verrouillage
    dirs = page.locator("section[aria-labelledby='dir-title']")
    dirs.get_by_label("Posture").nth(1).fill("avachi sur la chaise")
    dirs.get_by_label("Clignements / minute").nth(1).fill("0")
    dirs.get_by_role("button", name="Créer une version avec ces directions").click()
    versions = page.locator("section[aria-labelledby='versions-title']")
    expect(versions.get_by_test_id("perf-version")).to_contain_text("v1 · Brouillon")
    expect(dirs.get_by_role("button", name="Enregistrer et recalculer le brouillon")).to_be_visible()
    versions.get_by_role("button", name="Valider et verrouiller").click()
    expect(versions.get_by_test_id("perf-version")).to_contain_text("v1 · Verrouillée")
    expect(versions.get_by_role("button", name="Valider et verrouiller")).to_have_count(0)
    shot(page, "performance-3-verrouillee")

    # --- 8. Tâches de lip sync simulées
    jobs = page.locator("section[aria-labelledby='jobs-title']")
    expect(jobs).to_contain_text("jamais une vidéo")
    jobs.get_by_label("Scénario de test").select_option("fail_retry")
    jobs.get_by_role("button", name="Lancer (simulation)").click()
    first = jobs.get_by_test_id("lipsync-job").first
    expect(first).to_contain_text("Terminée", timeout=30000)
    expect(first).to_contain_text("tentative 2/")
    expect(first).to_contain_text("Données SIMULÉES")
    jobs.get_by_label("Scénario de test").select_option("lost")
    jobs.get_by_role("button", name="Lancer (simulation)").click()
    lost = jobs.get_by_test_id("lipsync-job").first
    expect(lost).to_contain_text("Résultat inconnu", timeout=30000)
    lost.get_by_role("button", name="Non exécutée").click()
    expect(lost).to_contain_text("Ta décision : non exécutée")
    expect(lost.get_by_role("button", name="Non exécutée")).to_have_count(0)
    jobs.get_by_label("Scénario de test").select_option("slow")
    jobs.get_by_role("button", name="Lancer (simulation)").click()
    slow = jobs.get_by_test_id("lipsync-job").first
    slow.get_by_role("button", name="Annuler").click()
    expect(slow).to_contain_text("Annulée", timeout=30000)
    shot(page, "performance-4-taches")

    # --- 9. Moteurs étudiés : Wav2Lip exclu, rien d'activable
    eng = page.locator("section[aria-labelledby='eng-title']")
    eng.get_by_role("button", name=re.compile("Moteurs étudiés")).click()
    expect(eng).to_contain_text("Wav2Lip")
    expect(eng).to_contain_text("exclu")

    # --- 10. Plan suivant : la réplique continue celle de Lina
    page.goto(f"{BASE}/shots/{seed['s2']}/performance")
    expect(page.get_by_test_id("line").first).to_contain_text("Suite d'un plan précédent")

    # --- 11. Plan verrouillé : réglages fermés, calcul toujours possible
    page.goto(f"{BASE}/shots/{seed['s1']}")
    page.get_by_role("button", name="Verrouiller").click()
    expect(page.get_by_text("Verrouillé", exact=True)).to_be_visible()
    page.get_by_role("link", name="Performance").click()
    expect(page.get_by_text("Le plan est verrouillé")).to_be_visible()
    expect(page.get_by_role("button", name="Réglages")).to_have_count(0)
    shot(page, "performance-5-plan-verrouille")

    # --- 12. Chrome PC
    pc = browser.new_context(viewport={"width": 1440, "height": 900}, storage_state=ctx.storage_state())
    pcp = pc.new_page()
    pcp.on("pageerror", lambda e: errors.append(str(e)))
    pcp.goto(f"{BASE}/shots/{seed['s1']}/performance")
    expect(pcp.get_by_test_id("face")).to_have_count(3)
    expect(pcp.locator("section[aria-labelledby='tl-title']")).to_be_visible()
    expect(pcp.get_by_test_id("perf-version")).to_contain_text("Verrouillée")
    shot(pcp, "performance-6-pc")

    assert not errors, errors
    assert not outside, outside
    browser.close()
    print("OK performance")

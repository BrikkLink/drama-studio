"""
Test navigateur (phase 4.7) : mise en scène. Aucun modèle, aucun appel réel, aucun crédit.
Parcours S26 : bible artistique de la série (préréglage 3D toon modifiable) → validation → épisode → nouveau plan →
personnages du plan (tenue, position) → temps de jeu (action, regard, réplique à voix figée, réaction simultanée) →
minutage → recette à blanc (étapes futures sans moteur) → verrouillage → continuité → export JSON.
Puis Chrome PC : même plan, lisible, aucune erreur.
Usage : python3 tests/e2e/storyboard.py <url> <code_installation> [dossier_captures]
"""
import json
import re
import sys
from playwright.sync_api import sync_playwright, expect

BASE, CODE = sys.argv[1], sys.argv[2]
SHOTS = (sys.argv[3].rstrip("/") + "/") if len(sys.argv) > 3 else None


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
  const season = (await j('POST', `/api/projects/${project}/seasons`, { number: 1 })).season.id;
  const episode = (await j('POST', `/api/seasons/${season}/episodes`, { number: 1, title: 'Retrouvailles' })).episode.id;
  const ids = {};
  for (const name of ['Lina', 'Sami']) {
    ids[name] = (await j('POST', '/api/characters', { name })).character.id;
    await j('POST', `/api/characters/${ids[name]}/projects`, { projectId: project });
  }
  await j('POST', `/api/characters/${ids.Lina}/outfits`, { name: 'Manteau rouge' });
  await j('POST', `/api/characters/${ids.Sami}/expressions`, { name: 'Gêne' });
  const voice = (await j('POST', `/api/characters/${ids.Lina}/voices`, { name: 'Voix de Lina', isPrimary: true })).item.id;
  const v = (await j('POST', `/api/characters/${ids.Lina}/voices/${voice}/versions`, { model: 'simulated-media/voice-free', voiceKey: 'sim-fr-b' })).voice.versions[0].id;
  await j('POST', `/api/characters/${ids.Lina}/voices/${voice}/versions/${v}/validate`, { makeCurrent: true });
  const seq = (await j('POST', `/api/episodes/${episode}/sequences`, { title: 'Ouverture' })).sequence.id;
  const scene = (await j('POST', `/api/sequences/${seq}/scenes`, { title: 'Le café' })).scene.id;
  for (const n of ['Lina', 'Sami']) await j('POST', `/api/scenes/${scene}/characters`, { characterId: ids[n] });
  return { project, episode, scene };
}"""

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True, accept_downloads=True)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    prompts = {"Titre du plan": "Plan 1 — entrée"}
    page.on("dialog", lambda d: d.accept(prompts.get(d.message, "")) if d.type == "prompt" else d.accept())

    page.goto(BASE)
    page.fill("#setupCode", CODE)
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    page.click("text=Plus tard")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()
    seed = page.evaluate(SEED)

    # --- 1. Bible artistique : préréglage 3D toon proposé, modifiable, puis validé
    page.goto(f"{BASE}/projects/{seed['project']}")
    bible = page.locator("section[aria-labelledby='bible-title']")
    expect(bible).to_contain_text("Aucune bible")
    bible.get_by_role("button", name="Nouvelle bible").click()
    expect(page.get_by_label("Famille de style", exact=True)).to_have_value("3d_toon")
    expect(page.get_by_label("Prompt de style permanent (obligatoire)", exact=True)).to_contain_text("Animation 3D stylisée")
    page.get_by_label("Palette", exact=True).fill("Ocres chauds, rouge du manteau de Lina")
    page.get_by_role("button", name="Enregistrer le brouillon").click()
    expect(bible).to_contain_text("Aucune version validée en service")
    shot(page, "storyboard-1-bible-brouillon")
    bible.get_by_role("button", name="Valider").click()
    expect(bible).to_contain_text("En service : version 1")
    shot(page, "storyboard-2-bible-validee")

    # --- 2. Épisode → nouveau plan (depuis la scène)
    page.goto(f"{BASE}/episodes/{seed['episode']}")
    page.get_by_role("button", name="Nouveau plan").click()
    page.wait_for_url(f"{BASE}/shots/**")
    expect(page.get_by_role("heading", name="Plan 1 — entrée")).to_be_visible()

    # --- 3. Personnages du plan
    page.get_by_role("button", name="Ajouter", exact=True).click()
    page.get_by_label("Personnage", exact=True).select_option(label="Lina")
    page.get_by_label("Position à l'image", exact=True).select_option(label="À gauche")
    expect(page.get_by_label("Tenue", exact=True).locator("option", has_text="Manteau rouge")).to_have_count(1)
    page.get_by_label("Tenue", exact=True).select_option(label="Manteau rouge")
    page.get_by_label("Accessoires (en main, portés)", exact=True).fill("Tasse de café")
    page.get_by_role("button", name="Enregistrer").click()
    page.get_by_role("button", name="Ajouter", exact=True).click()
    page.get_by_label("Position à l'image", exact=True).select_option(label="À droite")
    page.get_by_role("button", name="Enregistrer").click()
    cast = page.locator("section[aria-labelledby='cast-title']")
    expect(cast).to_contain_text("Lina · À gauche")
    expect(cast).to_contain_text("Tenue : Manteau rouge")
    expect(cast).to_contain_text("Sami · À droite")

    # --- 4. Temps de jeu : action, regard, réplique, réaction simultanée
    def beat(kind, who=None, **fields):
        page.get_by_role("button", name="Ajouter un temps de jeu").click()
        page.get_by_label("Type", exact=True).select_option(label=kind)
        if who:
            page.get_by_label("Qui joue", exact=True).select_option(label=who)
        for label, value in fields.items():
            el = page.get_by_label(label, exact=True)
            if el.evaluate("e => e.tagName") == "SELECT":
                el.select_option(label=value)
            else:
                el.fill(value)
        page.get_by_role("button", name="Enregistrer").click()
        expect(page.get_by_role("dialog")).to_have_count(0)

    beat("Action", "Lina", **{"Ce qui se passe": "pose sa tasse sur le comptoir", "Partie du corps": "Mains"})
    beat("Regard", "Lina", **{"Vers / en réaction à": "Sami", "Intention / sous-texte": "elle le jauge"})
    beat("Réplique", "Lina", **{"Réplique": "Tu es en retard, encore.", "Jeu / ton (ex. amusée, à voix basse)": "amusée"})
    beat("Réaction", "Sami", **{"Vers / en réaction à": "Lina", "Expression": "Gêne", "Enchaînement": "En même temps que le précédent"})
    beats = page.locator("section[aria-labelledby='beats-title']")
    expect(beats.locator("li")).to_have_count(4)
    expect(beats).to_contain_text("« Tu es en retard, encore. »")
    expect(beats).to_contain_text("Voix : Voix de Lina v1")
    expect(beats).to_contain_text("en même temps")
    expect(beats).to_contain_text("Réaction · Sami → Lina")
    shot(page, "storyboard-3-mise-en-scene")

    # --- 5. Recette à blanc : prompts compilés + étapes futures sans moteur
    page.get_by_role("button", name="Recette").click()
    dlg = page.get_by_role("dialog")
    expect(dlg).to_contain_text("Aucun envoi")
    expect(dlg).to_contain_text("Bible : 3D toon cinématographique v1")
    expect(dlg).to_contain_text("DÉROULÉ")
    expect(dlg).to_contain_text("Synchronisation labiale — Lina")
    expect(dlg).to_contain_text("Aucun moteur branché — prévu en phase 4.8")
    shot(page, "storyboard-4-recette")
    dlg.get_by_role("button", name="Fermer").click()

    # --- 6. Verrouillage : plus d'édition possible
    page.get_by_role("button", name="Verrouiller").click()
    expect(page.get_by_text("Verrouillé", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Ajouter un temps de jeu")).to_have_count(0)
    expect(page.get_by_role("button", name="Déverrouiller")).to_be_visible()
    shot(page, "storyboard-5-verrouille")
    shot_url = page.url

    # --- 7. Épisode : continuité + export JSON
    page.goto(f"{BASE}/episodes/{seed['episode']}")
    expect(page.get_by_role("link", name="Plan 1 · Plan 1 — entrée")).to_be_visible()
    page.get_by_role("button", name=re.compile(r"^Continuité")).click()
    expect(page.get_by_role("dialog")).to_contain_text("tenue de Sami non précisée")
    shot(page, "storyboard-6-continuite")
    page.get_by_role("dialog").get_by_role("button", name="Fermer").click()
    with page.expect_download() as dl:
        page.get_by_role("link", name="Exporter (JSON)").click()
    doc = json.loads(open(dl.value.path(), encoding="utf-8").read())
    assert doc["format"] == "drama-storyboard/1", doc["format"]
    s1 = doc["sequences"][0]["scenes"][0]["shots"][0]
    assert s1["status"] == "locked" and len(s1["beats"]) == 4, s1["status"]
    assert doc["bible"]["styleFamily"] == "3d_toon"

    # --- 8. Chrome PC
    desk = browser.new_context(viewport={"width": 1366, "height": 900}, storage_state=ctx.storage_state())
    dp = desk.new_page()
    dp.on("pageerror", lambda e: errors.append(str(e)))
    dp.goto(shot_url)
    expect(dp.locator("section[aria-labelledby='beats-title'] li")).to_have_count(4)
    shot(dp, "storyboard-7-pc-plan")
    dp.goto(BASE + "/storyboard")
    expect(dp.get_by_role("link", name="S1E1 · Retrouvailles")).to_be_visible()
    shot(dp, "storyboard-8-pc-entree")

    assert not errors, errors
    print("OK — mise en scène : bible 3D toon validée, plan, personnages, jeu ordonné, réplique à voix figée, recette à blanc, verrouillage, continuité, export ; téléphone + PC ; rien de réel")
    browser.close()

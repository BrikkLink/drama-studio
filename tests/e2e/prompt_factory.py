"""
Test navigateur (format téléphone) : Prompt Factory (phase 4.2), adaptateurs SIMULÉS uniquement.
Fiches de départ créées par l'API (déjà couvertes par les autres tests) ; toute la Prompt Factory est pilotée par l'interface :
création, insertion de variables, saisie libre, valeur par défaut, modèle compatible, versions (validation, confirmation
avant remplacement d'une version validée), aperçu avec une vraie scène, variables manquantes, copie du prompt final.
Usage : python3 tests/e2e/prompt_factory.py <url> <code_installation> <dossier_fixtures> [dossier_captures]
"""
import sys
from playwright.sync_api import sync_playwright, expect

BASE, CODE, FX = sys.argv[1], sys.argv[2], sys.argv[3].rstrip("/") + "/"
SHOTS = (sys.argv[4].rstrip("/") + "/") if len(sys.argv) > 4 else None


def shot(page, name):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}{name}.png", full_page=True)


SEED = """async () => {
  const j = async (method, url, body) => {
    const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error(url + ' ' + r.status + ' ' + await r.text());
    return r.json();
  };
  const char = (await j('POST', '/api/characters', { name: 'Yasmine', fictionalAge: '28 ans', identityPrompt: 'yeux verts, cheveux bouclés' })).character.id;
  const env = (await j('POST', '/api/environments', { name: 'Le Resto', lighting: 'néons chauds' })).environment.id;
  const variant = (await j('POST', `/api/environments/${env}/variants`, { name: 'Nuit', timeOfDay: 'night', weather: 'rain' })).item.id;
  const project = (await j('POST', '/api/projects', { name: 'Série Resto' })).project.id;
  const season = (await j('POST', `/api/projects/${project}/seasons`, { number: 1 })).season.id;
  const ep = (await j('POST', `/api/seasons/${season}/episodes`, { number: 1, title: 'Pilote' })).episode.id;
  await j('POST', `/api/characters/${char}/projects`, { projectId: project });
  await j('POST', `/api/environments/${env}/projects`, { projectId: project });
  await j('POST', `/api/episodes/${ep}/characters`, { characterId: char });
  const seq = (await j('POST', `/api/episodes/${ep}/sequences`, { title: 'Ouverture' })).sequence.id;
  const scene = (await j('POST', `/api/sequences/${seq}/scenes`, { title: 'Coup de feu', description: 'elle esquive un client pressé', environmentId: env, environmentVariantId: variant })).scene.id;
  await j('POST', `/api/scenes/${scene}/characters`, { characterId: char });
  return { char, env, scene };
}"""

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True)
    ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=BASE)
    page = ctx.new_page()
    errors, dialogs = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def on_dialog(d):
        dialogs.append(d.message)
        d.accept()
    page.on("dialog", on_dialog)

    page.goto(BASE)
    page.fill("#setupCode", CODE)
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    page.click("text=Plus tard")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()
    page.evaluate(SEED)

    # --- la section n'est plus « Non disponible »
    page.goto(BASE + "/prompts")
    expect(page.get_by_role("heading", name="Prompt Factory")).to_be_visible()
    expect(page.get_by_text("Aucun modèle pour l'instant")).to_be_visible()

    # --- création
    page.get_by_role("button", name="Nouveau").click()
    sheet = page.locator("[role=dialog]")
    sheet.locator("#name").fill("Portrait de scène")
    sheet.locator("#category").select_option("portrait")
    sheet.locator("#body").fill("Portrait de {{character.name}}, {{character.identity_prompt}}.\n")
    sheet.get_by_role("button", name="Créer").click()
    expect(page.get_by_role("heading", name="Portrait de scène")).to_be_visible()
    expect(page.get_by_text("version en usage : v1")).to_be_visible()

    # --- édition : insertion de variables depuis la liste + saisie libre, avec analyse en direct
    area = page.get_by_label("Texte du prompt")
    area.click()
    area.press("End")
    area.press("Control+End")
    page.get_by_label("Variable à insérer").select_option("environment.variant")
    page.get_by_role("button", name="Insérer").click()
    area.press("Control+End")
    area.type(" — Action : ")
    page.get_by_label("Variable à insérer").select_option("scene.description")
    page.get_by_role("button", name="Insérer").click()
    area.press("Control+End")
    area.type(". Style : ")
    page.get_by_label("Nom de la saisie libre").fill("style")
    page.get_by_role("button", name="Saisie").click()
    expect(page.get_by_test_id("variable-row")).to_have_count(5)
    page.get_by_label("Valeur par défaut de input.style").fill("film noir")
    # erreur de syntaxe détectée en direct, bouton bloqué, puis corrigée
    area.press("Control+End")
    area.type(" {{camera.")
    expect(page.get_by_role("alert")).to_contain_text("sans « }} »")
    expect(page.get_by_role("button", name="Enregistrer une nouvelle version")).to_be_disabled()
    for _ in range(10):
        area.press("Backspace")
    expect(page.get_by_role("alert")).to_have_count(0)
    page.get_by_text("Simulé image (gratuit)").click()
    shot(page, "prompt-1-edition")
    page.get_by_role("button", name="Enregistrer une nouvelle version").click()
    expect(page.get_by_text("Version 2 enregistrée et mise en usage.")).to_be_visible()

    # --- versions : valider v2 puis une nouvelle version demande confirmation
    page.get_by_role("tab", name="Versions").click()
    expect(page.get_by_test_id("version-card")).to_have_count(2)
    page.get_by_test_id("version-card").first.get_by_role("button", name="Valider").click()
    expect(page.get_by_test_id("version-card").first.get_by_text("Validée")).to_be_visible()
    page.get_by_role("tab", name="Éditer").click()
    page.get_by_label("Texte du prompt").press("Control+End")
    page.get_by_label("Texte du prompt").type(" Lumière cinéma.")
    page.get_by_role("button", name="Enregistrer une nouvelle version").click()
    expect(page.get_by_text("Version 3 enregistrée et mise en usage.")).to_be_visible()
    assert any("validée" in d for d in dialogs), dialogs  # confirmation demandée avant de remplacer la version validée

    # --- aperçu : sans contexte → variables manquantes nommées
    page.get_by_role("tab", name="Aperçu").click()
    page.get_by_role("button", name="Voir le prompt final").click()
    expect(page.get_by_test_id("preview-status")).to_contain_text("Il manque")
    expect(page.get_by_text("Manque : Nom du personnage")).to_be_visible()
    expect(page.get_by_role("button", name="Copier le prompt")).to_be_disabled()

    # --- aperçu avec une vraie scène : tout est rempli, modèle simulé, copie du prompt final
    page.get_by_label("Projet").select_option(label="Série Resto")
    page.get_by_label("Épisode").select_option(label="S1 · É1 — Pilote")
    page.get_by_label("Scène").select_option(label="Ouverture › Coup de feu")
    page.get_by_label("Modèle").select_option("simulated-image/image-free")
    page.get_by_role("button", name="Voir le prompt final").click()
    expect(page.get_by_test_id("preview-status")).to_contain_text("Prompt complet")
    text = page.get_by_test_id("preview-text")
    expect(text).to_contain_text("Portrait de Yasmine, yeux verts, cheveux bouclés.")
    expect(text).to_contain_text("Nuit, moment : Nuit, météo : Pluie")
    expect(text).to_contain_text("Action : elle esquive un client pressé. Style : film noir Lumière cinéma.")
    expect(page.get_by_text("Modèle : Simulé image (gratuit) (simulé)")).to_be_visible()
    shot(page, "prompt-2-apercu")
    page.get_by_role("button", name="Copier le prompt").click()
    expect(page.get_by_role("button", name="Copié !")).to_be_visible()
    clip = page.evaluate("() => navigator.clipboard.readText()")
    assert clip.startswith("Portrait de Yasmine") and "⟦" not in clip and "{{" not in clip, clip

    # --- NON-RÉGRESSION (échec intermittent 4.4) : un aperçu n'est jamais montré pour une autre sélection que la sienne
    # a) toute modification (ici une saisie libre) efface aussitôt l'aperçu affiché
    page.get_by_label("Saisie : style").fill("pastel")
    expect(page.get_by_test_id("preview-status")).to_have_count(0)
    page.get_by_label("Saisie : style").fill("")
    # b) réponse DÉSORDONNÉE : la 1re demande répond après la 2de → seule la plus récente est affichée
    import time
    state = {"n": 0}
    def slow_first(route):
        state["n"] += 1
        if state["n"] == 1:
            time.sleep(1.5)
        route.continue_()
    page.route("**/preview", slow_first)
    page.get_by_label("Modèle").select_option("")
    page.get_by_role("button", name="Voir le prompt final").click()          # lente, sans modèle
    page.get_by_label("Modèle").select_option("simulated-image/image-free")
    page.get_by_role("button", name="Voir le prompt final").click()          # rapide, avec modèle
    expect(page.get_by_text("Modèle : Simulé image (gratuit) (simulé)")).to_be_visible()
    page.wait_for_timeout(2500)                                               # la réponse lente est arrivée entre-temps
    expect(page.get_by_text("Modèle : Simulé image (gratuit) (simulé)")).to_be_visible()
    page.unroute("**/preview")

    # --- la saisie libre remplace la valeur par défaut
    page.get_by_label("Saisie : style").fill("aquarelle")
    page.get_by_role("button", name="Voir le prompt final").click()
    expect(page.get_by_test_id("preview-text")).to_contain_text("Style : aquarelle Lumière cinéma.")

    # --- bibliothèque : le modèle apparaît avec sa version et son statut ; duplication ; archivage confirmé
    page.goto(BASE + "/prompts")
    expect(page.get_by_text("Image · Portrait · v3 (3 versions)")).to_be_visible()
    page.get_by_role("link", name="Portrait de scène").click()
    page.get_by_role("button", name="Dupliquer").click()
    expect(page.get_by_role("heading", name="Portrait de scène (copie)")).to_be_visible()
    page.get_by_role("button", name="Archiver").click()
    expect(page.get_by_text("Modèle archivé.")).to_be_visible()
    page.goto(BASE + "/prompts")
    expect(page.get_by_role("link", name="Portrait de scène (copie)")).to_have_count(0)
    shot(page, "prompt-3-bibliotheque")

    assert not errors, errors
    print("OK — Prompt Factory validée de bout en bout")
    browser.close()

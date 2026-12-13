"""
Test navigateur (format téléphone) du Character Vault, de bout en bout, sur une base vide.
Usage : python3 tests/e2e/character_vault.py <url> <code_installation> <dossier_fixtures> [dossier_captures]
"""
import re
import sys
from playwright.sync_api import sync_playwright, expect

BASE, CODE, FX = sys.argv[1], sys.argv[2], sys.argv[3].rstrip("/") + "/"
SHOTS = (sys.argv[4].rstrip("/") + "/") if len(sys.argv) > 4 else None


def shot(page, name, full=False):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}{name}.png", full_page=full)


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(ignore_https_errors=True, viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errors, dialogs = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def on_dialog(d):
        dialogs.append(d.message)
        d.accept("Principal" if d.type == "prompt" else None)
    page.on("dialog", on_dialog)
    sheet = page.locator("[role=dialog]")
    bottom = page.locator("nav.fixed")

    # --- compte
    page.goto(BASE)
    page.fill("#setupCode", CODE)
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    page.click("text=Plus tard")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()

    # --- un projet pour plus tard
    page.goto(BASE + "/projects?new=1")
    page.fill("#name", "Le Resto")
    page.click("button:has-text('Créer')")
    expect(page.locator("h2", has_text="Le Resto")).to_be_visible()

    # --- 1. créer un personnage
    bottom.get_by_text("Personnages").click()
    page.click("button:has-text('Nouveau')")
    sheet.locator("#name").fill("Yasmine")
    sheet.locator("#nickname").fill("Yas")
    sheet.locator("button:has-text('Créer et compléter la fiche')").click()
    expect(page.locator("h1", has_text="Yasmine")).to_be_visible()
    expect(page.get_by_text("révision 1")).to_be_visible()

    # --- 2. identité et personnalité
    page.fill("#fictionalAge", "34 ans")
    page.fill("#accent", "Bruxellois")
    page.fill("#personality", "Déterminée, drôle, loyale")
    page.fill("#speechStyle", "Phrases courtes")
    page.click("button:has-text('Enregistrer')")
    expect(page.get_by_text("Enregistré.")).to_be_visible()
    expect(page.get_by_text("révision 2")).to_be_visible()
    shot(page, "cv-1-identite", full=True)

    # --- 3. portrait importé depuis le téléphone
    page.get_by_role("button", name="Références").click()
    page.locator("button", has_text="Portrait principal").click()
    sheet.locator("input[type=file]").set_input_files(FX + "img.png")
    expect(sheet).to_have_count(0, timeout=15000)
    expect(page.locator("button:has(img[alt='Portrait principal'])")).to_be_visible()

    # --- 4. vues face / profil / dos / corps entier
    for title, fx in [("Vue de face", "face.png"), ("Vue de profil", "profile.jpg"), ("Vue de dos", "back.png")]:
        page.locator("button", has_text=title).click()
        sheet.locator("input[type=file]").set_input_files(FX + fx)
        expect(sheet).to_have_count(0, timeout=15000)
    # Corps entier : réutilise une image déjà dans l'Asset Vault (aucune copie).
    page.locator("button", has_text="Corps entier").click()
    sheet.get_by_role("button", name="Depuis l'Asset Vault").click()
    sheet.locator("button[title='face']").click()
    expect(sheet).to_have_count(0)
    expect(page.locator("img[alt='Corps entier']")).to_be_visible()

    # --- versions : valider puis remplacer avec confirmation
    page.locator("button:has(img[alt='Vue de face'])").click()
    sheet.get_by_role("button", name="Valider la version 1").click()
    expect(sheet).to_have_count(0)
    page.locator("button:has(img[alt='Vue de face'])").click()
    expect(sheet.get_by_text("Validée")).to_be_visible()
    sheet.get_by_role("button", name="Nouvelle version").click()
    picker = page.locator("[role=dialog]").last
    picker.get_by_role("button", name="Depuis l'Asset Vault").click()
    picker.locator("button[title='back']").click()
    expect(page.locator("[role=dialog]")).to_have_count(0)
    assert any("validée" in m.lower() for m in dialogs), dialogs  # confirmation demandée
    page.locator("button:has(img[alt='Vue de face'])").click()
    expect(sheet.locator("li")).to_have_count(2)
    expect(sheet.locator("li").first).to_contain_text("v2")
    expect(sheet.locator("li").first).to_contain_text("utilisée")
    expect(sheet.get_by_text("Validée")).to_be_visible()  # la v1 validée est conservée
    shot(page, "cv-2-versions")
    sheet.get_by_role("button", name="Fermer").click()
    shot(page, "cv-3-references", full=True)

    # --- 5. tenues
    page.get_by_role("button", name="Tenues").click()
    page.click("button:has-text('Ajouter une tenue')")
    sheet.locator("#name").fill("Tenue de service")
    sheet.locator("#shoes").fill("Baskets noires")
    sheet.locator("button:has-text('Enregistrer')").click()
    expect(page.get_by_text("Tenue de service")).to_be_visible()
    page.locator("li.card button", has_text="Image").click()
    sheet.get_by_role("button", name="Depuis l'Asset Vault").click()
    sheet.locator("button[title='img']").click()
    expect(page.locator("li.card img")).to_have_count(1)

    # --- 6. expressions
    page.get_by_role("button", name="Expressions").click()
    page.click("button:has-text('Ajouter une expression')")
    sheet.locator("#name").fill("Colère froide")
    sheet.locator("button:has-text('Enregistrer')").click()
    expect(page.get_by_text("Colère froide")).to_be_visible()

    # --- 7. voix avec échantillon
    page.get_by_role("button", name="Voix", exact=True).click()
    page.click("button:has-text('Associer une voix')")
    sheet.locator("#name").fill("Voix principale")
    sheet.locator("#provider").fill("ElevenLabs")
    sheet.locator("#speed").fill("1.1")
    sheet.locator("button:has-text('Choisir un échantillon')").click()
    page.locator("[role=dialog]").last.locator("input[type=file]").set_input_files(FX + "a.wav")
    expect(sheet.get_by_text("Nouvel échantillon choisi")).to_be_visible(timeout=15000)
    sheet.locator("input[name=isPrimary]").check()
    sheet.locator("button:has-text('Enregistrer')").click()
    expect(page.get_by_text("Principale", exact=True)).to_be_visible()
    expect(page.locator("audio")).to_have_count(1)

    # --- 8. cohérence visuelle
    page.get_by_role("button", name="Cohérence").click()
    page.fill("#identityPrompt", "Femme de 34 ans, cheveux bouclés noirs, cicatrice au sourcil gauche")
    page.get_by_placeholder("ex. Cicatrice au sourcil gauche").fill("Cicatrice au sourcil gauche")
    page.get_by_placeholder("ex. Cicatrice au sourcil gauche").press("Enter")
    page.click("button:has-text('Enregistrer')")
    expect(page.get_by_text("Enregistré.")).to_be_visible()
    expect(page.get_by_text("révision 3")).to_be_visible()
    shot(page, "cv-4-coherence", full=True)

    # --- 9. projets
    page.get_by_role("button", name="Projets").click()
    page.get_by_label("Ajouter à un projet").select_option(label="Le Resto")
    expect(page.locator("a", has_text="Le Resto")).to_be_visible()

    # --- 10. épisodes
    page.locator("a", has_text="Le Resto").click()
    page.click("button:has-text('Saison')")
    sheet.locator("button:has-text('Créer la saison')").click()
    for n, title in [(1, "Le premier service"), (2, "Le critique")]:
        page.locator("button", has_text="Épisode").click()
        sheet.locator("#title").fill(title)
        sheet.locator("button:has-text(\"Créer l'épisode\")").click()
        expect(page.get_by_text(f"É{n} · {title}")).to_be_visible()
        page.get_by_label(f"Ajouter un personnage à l'épisode {n}").select_option(label="Yasmine")
        expect(page.locator("li", has_text=f"É{n} · {title}").get_by_text("Yasmine (Principal)")).to_be_visible()
    shot(page, "cv-5-projet", full=True)

    page.locator("a", has_text="Yasmine").first.click()
    page.get_by_role("button", name="Projets").click()
    expect(page.get_by_text("S1E1 · Le premier service")).to_be_visible()
    expect(page.get_by_text("S1E2 · Le critique")).to_be_visible()

    # Liste : le portrait s'affiche
    bottom.get_by_text("Personnages").click()
    expect(page.locator("img[alt='Yasmine']")).to_be_visible()
    page.wait_for_function("() => [...document.querySelectorAll('img')].every(i => i.complete && i.naturalWidth > 0)")
    shot(page, "cv-6-liste")

    # Vue ordinateur de la fiche
    page.set_viewport_size({"width": 1280, "height": 900})
    page.locator("a", has_text="Yasmine").click()
    page.get_by_role("button", name="Références").click()
    page.wait_for_timeout(500)
    shot(page, "cv-7-desktop")

    assert not errors, errors
    print("OK — Character Vault validé de bout en bout")
    browser.close()

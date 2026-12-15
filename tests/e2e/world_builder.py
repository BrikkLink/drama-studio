"""
Test navigateur (format téléphone) : World Builder + séquences/scènes, sur une base vide.
Usage : python3 tests/e2e/world_builder.py <url> <code_installation> <dossier_fixtures> [dossier_captures]
"""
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
        d.accept(d.default_value or "Détail" if d.type == "prompt" else None)
    page.on("dialog", on_dialog)
    sheet = page.locator("[role=dialog]")

    # --- compte, projet, personnage relié au projet
    page.goto(BASE)
    page.fill("#setupCode", CODE)
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    page.click("text=Plus tard")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()
    page.goto(BASE + "/projects?new=1")
    page.fill("#name", "Le Resto")
    page.click("button:has-text('Créer')")
    expect(page.locator("h2", has_text="Le Resto")).to_be_visible()
    page.goto(BASE + "/characters?new=1")
    sheet.locator("#name").fill("Yasmine")
    sheet.locator("button:has-text('Créer et compléter la fiche')").click()
    page.get_by_role("button", name="Références").click()
    page.locator("button", has_text="Portrait principal").click()
    sheet.locator("input[type=file]").set_input_files(FX + "face.png")
    expect(sheet).to_have_count(0, timeout=15000)
    page.get_by_role("button", name="Projets").click()
    page.get_by_label("Ajouter à un projet").select_option(label="Le Resto")
    expect(page.locator("a", has_text="Le Resto")).to_be_visible()

    # --- décor
    page.goto(BASE + "/environments?new=1")
    sheet.locator("#name").fill("Restaurant de Yasmine")
    sheet.locator("#category").select_option("restaurant")
    sheet.locator("button:has-text('Créer et compléter')").click()
    expect(page.locator("h1", has_text="Restaurant de Yasmine")).to_be_visible()
    page.fill("#mood", "Chaleureux, bruyant")
    page.click("button:has-text('Enregistrer')")
    expect(page.get_by_text("révision 2")).to_be_visible()

    # références : plan d'ensemble importé, puis validé et remplacé avec confirmation
    page.get_by_role("button", name="Références").click()
    page.locator("button", has_text="Plan d'ensemble").last.click()
    sheet.locator("input[type=file]").set_input_files(FX + "img.png")
    expect(sheet).to_have_count(0, timeout=15000)
    page.locator("button:has(img[alt=\"Plan d'ensemble\"])").click()
    sheet.get_by_role("button", name="Valider la version 1").click()
    expect(sheet).to_have_count(0)
    page.locator("button:has(img[alt=\"Plan d'ensemble\"])").click()
    sheet.get_by_role("button", name="Nouvelle version").click()
    picker = page.locator("[role=dialog]").last
    picker.get_by_role("button", name="Depuis l'Asset Vault").click()
    picker.locator("button[title='face']").click()
    expect(page.locator("[role=dialog]")).to_have_count(0)
    assert any("validée" in m.lower() for m in dialogs), dialogs

    # variantes jour / nuit pluvieuse
    page.get_by_role("button", name="Variantes").click()
    for name, tod, weather, default in [("Midi ensoleillé", "day", "clear", False), ("Soir de pluie", "night", "rain", True)]:
        page.click("button:has-text('Ajouter une variante')")
        sheet.locator("#name").fill(name)
        sheet.locator("#timeOfDay").select_option(tod)
        sheet.locator("#weather").select_option(weather)
        if default:
            sheet.locator("input[name=isDefault]").check()
        sheet.locator("button:has-text('Enregistrer')").click()
        expect(page.get_by_text(name, exact=True)).to_be_visible()
    expect(page.get_by_text("Nuit · Pluie · par défaut")).to_be_visible()
    page.locator("li.card", has_text="Soir de pluie").locator("button", has_text="Image").click()
    sheet.get_by_role("button", name="Depuis l'Asset Vault").click()
    sheet.locator("button[title='img']").click()
    expect(page.locator("li.card", has_text="Soir de pluie").locator("img")).to_have_count(1)
    shot(page, "wb-1-variantes", full=True)

    # angle et objet fixe
    page.get_by_role("button", name="Angles").click()
    page.click("button:has-text('Ajouter un angle')")
    sheet.locator("#name").fill("Entrée vers comptoir")
    sheet.locator("#shotType").select_option("wide")
    sheet.locator("#lens").fill("24 mm")
    sheet.locator("button:has-text('Enregistrer')").click()
    expect(page.get_by_text("Plan large · 24 mm")).to_be_visible()
    page.get_by_role("button", name="Objets").click()
    page.click("button:has-text('Ajouter un objet')")
    sheet.locator("#name").fill("Comptoir en zinc")
    sheet.locator("#category").select_option("furniture")
    sheet.locator("input[name=isFixed]").check()
    sheet.locator("button:has-text('Enregistrer')").click()
    expect(page.get_by_text("Mobilier · fixe (continuité)")).to_be_visible()

    # cohérence : palette + invariants
    page.get_by_role("button", name="Cohérence").click()
    page.fill("#identityPrompt", "Petit restaurant bruxellois, murs en brique, comptoir en zinc")
    page.click("button:has-text('Ajouter la couleur')")
    page.get_by_placeholder("ex. Comptoir en zinc à gauche").fill("Comptoir en zinc à gauche")
    page.get_by_placeholder("ex. Comptoir en zinc à gauche").press("Enter")
    page.click("button:has-text('Enregistrer')")
    expect(page.get_by_text("Enregistré.")).to_be_visible()
    shot(page, "wb-2-coherence", full=True)

    # lien projet
    page.get_by_role("button", name="Projets & scènes").click()
    page.get_by_label("Ajouter à un projet").select_option(label="Le Resto")
    expect(page.locator("a", has_text="Le Resto")).to_be_visible()

    # --- épisode, séquences, scènes
    page.locator("a", has_text="Le Resto").click()
    page.click("button:has-text('Saison')")
    sheet.locator("button:has-text('Créer la saison')").click()
    page.locator("button", has_text="Épisode").click()
    sheet.locator("#title").fill("Le premier service")
    sheet.locator("button:has-text(\"Créer l'épisode\")").click()
    page.locator("a", has_text="É1 · Le premier service").click()
    expect(page.locator("h1", has_text="S1E1 · Le premier service")).to_be_visible()
    for title in ["Le coup de feu", "La fermeture"]:
        page.click("button:has-text('Séquence')")
        sheet.locator("#title").fill(title)
        sheet.locator("button:has-text('Enregistrer')").click()
        expect(page.get_by_text(title)).to_be_visible()
    # réordonner : « La fermeture » passe en premier
    page.get_by_role("button", name="Monter la séquence La fermeture").click()
    expect(page.locator("h3").first).to_contain_text("La fermeture")

    seq = page.locator("li.card", has_text="Le coup de feu")
    seq.locator("button", has_text="Ajouter une scène").click()
    sheet.locator("#title").fill("Service de midi")
    sheet.locator("#env").select_option(label="Restaurant de Yasmine")
    expect(sheet.locator("#variant")).to_be_visible()
    sheet.locator("#variant").select_option(label="Midi ensoleillé")
    sheet.locator("#angle").select_option(label="Entrée vers comptoir")
    sheet.locator("button:has-text('Enregistrer')").click()
    expect(page.get_by_text("Restaurant de Yasmine · Midi ensoleillé")).to_be_visible()
    expect(page.get_by_text("Entrée vers comptoir")).to_be_visible()

    scene = page.locator("li", has_text="Scène 1 · Service de midi").last
    scene.get_by_role("button", name="Personnages").click()
    sheet.get_by_role("button", name="Yasmine").click()
    expect(scene.get_by_text("Yasmine")).to_be_visible()
    scene.get_by_role("button", name="Références").click()
    sheet.locator("section", has_text="Décor").locator("li button").first.click()
    expect(scene.locator("img")).to_have_count(1)
    scene.get_by_role("button", name="Références").click()
    sheet.locator("section", has_text="Yasmine").locator("li button").first.click()
    expect(scene.locator("img")).to_have_count(2)
    shot(page, "wb-3-episode", full=True)

    # --- réutilisation : le décor liste la scène et l'épisode
    page.goto(BASE + "/environments")
    page.locator("a", has_text="Restaurant de Yasmine").click()
    page.get_by_role("button", name="Projets & scènes").click()
    expect(page.locator("a", has_text="S1E1 · Le premier service")).to_be_visible()
    expect(page.locator("a", has_text="Service de midi")).to_be_visible()

    # tableau de bord
    page.goto(BASE + "/")
    stats = page.get_by_test_id("stats")
    expect(stats.locator("[data-stat]", has_text="Décors")).to_contain_text("1")
    expect(stats.locator("[data-stat]", has_text="Scènes")).to_contain_text("1")

    # vue ordinateur
    page.set_viewport_size({"width": 1280, "height": 900})
    page.goto(BASE + "/environments")
    page.locator("a", has_text="Restaurant de Yasmine").click()
    page.get_by_role("button", name="Références").click()
    page.wait_for_timeout(500)
    shot(page, "wb-4-desktop")

    assert not errors, errors
    print("OK — World Builder et scènes validés de bout en bout")
    browser.close()

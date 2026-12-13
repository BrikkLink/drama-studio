"""
Test navigateur (format téléphone) : Provider Hub de la phase 4.1, uniquement avec les adaptateurs SIMULÉS.
Vérifie : clé bonne → Actif, clé fausse → En erreur (sans bloquer l'autre), clé jamais renvoyée ni conservée
dans la page / le stockage du navigateur, test, révocation, persistance après rechargement.
Usage : python3 tests/e2e/providers.py <url> <code_installation> [dossier_captures]
"""
import sys
from playwright.sync_api import sync_playwright, expect

BASE, CODE = sys.argv[1], sys.argv[2]
SHOTS = (sys.argv[3].rstrip("/") + "/") if len(sys.argv) > 3 else None
GOOD = "fake_ok_cle-navigateur-SECRETE-123456"
BAD = "fake_invalid_cle-fausse-SECRETE-987654"


def shot(page, name):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}{name}.png", full_page=True)


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errors, bodies = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())

    def keep(res):
        if "/api/" in res.url:
            try:
                bodies.append(res.text())
            except Exception:
                pass
    page.on("response", keep)

    page.goto(BASE)
    page.fill("#setupCode", CODE)
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    page.click("text=Plus tard")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()

    page.goto(BASE + "/settings")
    page.click("text=Gérer les fournisseurs")
    expect(page.get_by_role("heading", name="Fournisseurs IA")).to_be_visible()
    img = page.locator("section[aria-label='Simulateur images']")
    media = page.locator("section[aria-label='Simulateur vidéo et voix']")
    expect(img.get_by_text("Simulateur de test : aucune génération réelle")).to_be_visible()
    expect(img.get_by_test_id("provider-status")).to_have_text("Non configuré")
    shot(page, "providers-1-vide")

    # Bonne clé sur le simulateur d'images
    img.locator("input[name=apiKey]").fill(GOOD)
    img.get_by_role("button", name="Enregistrer la clé").click()
    expect(img.get_by_test_id("provider-status")).to_have_text("Actif")
    expect(img.get_by_text("Connexion vérifiée.")).to_be_visible()
    expect(img.get_by_text("••••3456")).to_be_visible()
    assert img.locator("input[name=apiKey]").input_value() == "", "le champ doit être vidé"

    # Mauvaise clé sur l'autre simulateur : il passe en erreur, le premier reste actif
    media.locator("input[name=apiKey]").fill(BAD)
    media.get_by_role("button", name="Enregistrer la clé").click()
    expect(media.get_by_test_id("provider-status")).to_have_text("En erreur")
    expect(media.get_by_text("Clé refusée par le fournisseur")).to_have_count(1)
    expect(media.get_by_role("button", name="Tester")).to_be_enabled()
    expect(media.get_by_role("button", name="Révoquer")).to_be_enabled()
    expect(img.get_by_test_id("provider-status")).to_have_text("Actif")
    shot(page, "providers-2-actif-et-erreur")

    # Test de connexion
    img.get_by_role("button", name="Tester").click()
    expect(img.get_by_text("Connexion vérifiée.")).to_be_visible()

    # Persistance après rechargement
    page.reload()
    expect(img.get_by_test_id("provider-status")).to_have_text("Actif")
    expect(media.get_by_test_id("provider-status")).to_have_text("En erreur")

    # Révocation (confirmation acceptée) : seul ce fournisseur change
    media.get_by_role("button", name="Révoquer").click()
    expect(media.get_by_test_id("provider-status")).to_have_text("Non configuré")
    expect(media.get_by_text("Aucune clé enregistrée.")).to_be_visible()
    expect(img.get_by_test_id("provider-status")).to_have_text("Actif")
    shot(page, "providers-3-revoque")

    # La clé n'apparaît nulle part côté navigateur
    html = page.content()
    storage = page.evaluate("() => JSON.stringify({ l: {...localStorage}, s: {...sessionStorage}, c: document.cookie })")
    for secret in (GOOD, BAD):
        assert secret not in html, "clé dans la page"
        assert secret not in storage, "clé dans le stockage du navigateur"
        assert not any(secret in b for b in bodies), "clé renvoyée par l'API"
    assert len(bodies) >= 8, bodies
    assert not errors, errors
    print(f"OK providers : {len(bodies)} réponses API contrôlées, aucune ne contient la clé")
    browser.close()

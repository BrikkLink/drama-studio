"""
Test navigateur : moteur de génération (phase 4.3), fournisseur SIMULÉ uniquement (aucun appel externe, aucun crédit).
Téléphone (S26, 412 px) pour tout le parcours, puis contrôle de la même application sur Chrome PC (1366 px).
Parcours : lancement depuis l'Aperçu (estimation, badge simulé), suivi en direct jusqu'au résultat, historique, coût constaté,
budget simulé dépassé → blocage puis confirmation explicite, échec définitif puis relance, annulation d'une tâche bloquée,
file de production filtrée, résumé des coûts (réel et simulé séparés), création d'un budget depuis l'interface.
Usage : python3 tests/e2e/generations.py <url> <code_installation> [dossier_captures]
"""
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
  await j('POST', '/api/provider-accounts', { adapterId: 'simulated-image', apiKey: 'fake_ok_e2e-123456' });
  await j('POST', '/api/characters', { name: 'Yasmine', identityPrompt: 'yeux verts' });
  await j('POST', '/api/projects', { name: 'Série Resto' });
  const t = (await j('POST', '/api/prompts', { name: 'Portrait simulé', category: 'portrait',
    body: 'Portrait de {{character.name}}, {{character.identity_prompt}}. {{input.mode}}', compatibleModels: ['simulated-image/image-free'] })).template.id;
  await j('POST', '/api/budgets', { scope: 'user', period: 'month', nature: 'simulated', limitAmount: 0.05 });
  return t;
}"""

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errors, dialogs = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))

    page.goto(BASE)
    page.fill("#setupCode", CODE)
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    page.click("text=Plus tard")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()
    tpl = page.evaluate(SEED)

    def launch_from_preview(mode):
        page.goto(f"{BASE}/prompts/{tpl}")
        page.get_by_role("tab", name="Aperçu").click()
        page.get_by_label("Personnage").select_option(label="Yasmine")
        page.get_by_label("Saisie : mode").fill(mode)
        page.get_by_label("Modèle").select_option("simulated-image/image-free")
        page.get_by_role("button", name="Voir le prompt final").click()
        expect(page.get_by_test_id("preview-status")).to_contain_text("Prompt complet")
        page.get_by_role("button", name="Lancer la génération…").click()
        panel = page.get_by_test_id("launch-panel")
        expect(panel).to_contain_text("0,04 € (simulé)")
        expect(panel).to_contain_text("SIMULÉ")
        expect(panel).to_contain_text("aucun crédit consommé")
        return panel

    # --- 1. Lancement nominal, suivi en direct jusqu'au résultat
    panel = launch_from_preview("lumière douce")
    shot(page, "gen-1-estimation")
    panel.get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    first_url = page.url
    expect(page.get_by_test_id("generation-status")).to_have_text("Terminé", timeout=20000)
    expect(page.get_by_test_id("generation-result").locator("img")).to_be_visible()
    expect(page.get_by_test_id("actual-cost")).to_have_text("0,04 € (simulé)")
    events = page.get_by_test_id("generation-events")
    for s in ["Création →", "Préparation", "En cours", "Terminé"]:
        expect(events).to_contain_text(s)
    expect(page.get_by_role("button", name="Relancer")).to_be_disabled()
    expect(page.get_by_role("button", name="Annuler")).to_be_disabled()
    shot(page, "gen-2-resultat")

    # --- 2. Budget simulé de 0,05 € : 0,04 dépensé + 0,04 demandé → bloqué, puis dépassement confirmé explicitement
    panel = launch_from_preview("contre-jour")
    expect(panel).to_contain_text("0.08 / 0.05")
    panel.get_by_role("button", name="Confirmer").click()
    expect(panel.get_by_role("alert")).to_contain_text("dépassé")
    expect(page).to_have_url(f"{BASE}/prompts/{tpl}")  # rien n'a été créé
    shot(page, "gen-3-budget-bloque")
    panel.get_by_role("button", name="Dépasser le budget").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("generation-status")).to_have_text("Terminé", timeout=20000)
    expect(page.get_by_text("dépassement confirmé")).to_be_visible()

    # Budget relevé pour la suite (depuis l'interface)
    page.goto(BASE + "/settings")
    page.get_by_test_id("budget-list").get_by_role("button", name="Modifier le plafond").click()
    page.locator("[role=dialog] #b-limit").fill("5")
    page.locator("[role=dialog]").get_by_role("button", name="Enregistrer").click()
    expect(page.get_by_test_id("budget-list")).to_contain_text("0.08 / 5.00 €")

    # --- 3. Échec définitif (contenu refusé), affiché clairement, puis relance
    launch_from_preview("[[fail:content_refused]]").get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("generation-status")).to_have_text("Échoué", timeout=20000)
    expect(page.get_by_text("(définitif)")).to_be_visible()
    shot(page, "gen-4-echec")
    page.get_by_role("button", name="Relancer").click()
    expect(page.get_by_test_id("generation-events")).to_contain_text("Échoué → En attente", timeout=10000)
    expect(page.get_by_test_id("generation-status")).to_have_text("Échoué", timeout=20000)

    # --- 4. Tâche bloquée annulée (confirmation demandée)
    launch_from_preview("[[hang]]").get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("generation-status")).to_have_text("En cours", timeout=20000)
    page.get_by_role("button", name="Annuler").click()
    assert any("Annuler cette génération" in d for d in dialogs), dialogs
    expect(page.get_by_test_id("generation-status")).to_have_text("Annulé", timeout=20000)

    # --- 5. File de production : 4 générations, filtre par état
    page.goto(BASE + "/production")
    expect(page.get_by_role("heading", name="Production Room")).to_be_visible()
    expect(page.get_by_test_id("generation-list").locator("li")).to_have_count(4)
    page.get_by_label("Filtrer par état").select_option("succeeded")
    expect(page.get_by_test_id("generation-list").locator("li")).to_have_count(2)
    page.get_by_label("Filtrer par état").select_option("")
    shot(page, "gen-5-file")
    # pas de défilement horizontal sur téléphone
    assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth"), "débordement horizontal"

    # --- 6. Réglages : réel et simulé séparés ; nouveau budget réel sur un projet
    page.goto(BASE + "/settings")
    summary = page.get_by_test_id("cost-summary")
    expect(summary).to_contain_text("Dépenses réelles")
    expect(summary).to_contain_text("0,00 €")
    expect(summary).to_contain_text("0,08 € (simulé)")
    expect(summary).to_contain_text("Aucune somme n'a été dépensée.")
    page.get_by_role("button", name="Ajouter un budget").click()
    sheet = page.locator("[role=dialog]")
    sheet.locator("#b-scope").select_option("project")
    sheet.locator("#b-project").select_option(label="Série Resto")
    sheet.locator("#b-period").select_option("total")
    sheet.locator("#b-limit").fill("12,50")
    sheet.get_by_role("button", name="Enregistrer").click()
    expect(page.get_by_test_id("budget-list")).to_contain_text("Projet « Série Resto »")
    expect(page.get_by_test_id("budget-list")).to_contain_text("0.00 / 12.50 €")
    shot(page, "gen-6-reglages")
    assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth"), "débordement horizontal"

    # --- 7. La MÊME application sur Chrome PC : mêmes écrans, mise en page sur deux colonnes
    desk = browser.new_context(viewport={"width": 1366, "height": 900}, storage_state=ctx.storage_state())
    dp = desk.new_page()
    dp.on("pageerror", lambda e: errors.append(str(e)))
    dp.goto(BASE + "/production")
    expect(dp.get_by_test_id("generation-list").locator("li")).to_have_count(4)
    boxes = [dp.get_by_test_id("generation-list").locator("li").nth(i).bounding_box() for i in range(2)]
    assert abs(boxes[0]["y"] - boxes[1]["y"]) < 1 and abs(boxes[0]["height"] - boxes[1]["height"]) < 1, boxes  # 2 colonnes alignées
    shot(dp, "gen-7-pc-file")
    dp.goto(first_url)
    expect(dp.get_by_test_id("generation-status")).to_have_text("Terminé")
    shot(dp, "gen-8-pc-detail")

    assert not errors, errors
    print("OK — moteur de génération validé de bout en bout (téléphone + PC), fournisseur simulé")
    browser.close()

"""
Test navigateur (phase 4.4) : VRAIS adaptateurs Cloudflare et Hugging Face, branchés sur des FAUX SERVEURS LOCAUX
(dev-stack.sh avec E2E_REAL_FAKES=1). Le serveur tourne avec la garde réseau : aucune connexion hors 127.0.0.1.
Jetons de test inventés : aucune clé réelle, aucun appel réel, aucun crédit.
Parcours (S26) : identifiants à 2 champs, capacités et limites, génération Cloudflare (coût réel en $), même prompt via
Hugging Face (prix non communiqué), « résultat inconnu » → résolution « rien n'a tourné » → relance ; coûts par devise.
Puis la même application sur Chrome PC.
Usage : python3 tests/e2e/real_providers.py <url> <code_installation> [dossier_captures]
"""
import sys
from playwright.sync_api import sync_playwright, expect

BASE, CODE = sys.argv[1], sys.argv[2]
SHOTS = (sys.argv[3].rstrip("/") + "/") if len(sys.argv) > 3 else None
CF_ACCOUNT = "0123456789abcdef0123456789abcdef"
CF_TOKEN = "cfok_test_token_abcdefghijklmnopqrstuvwxyz"
HF_TOKEN = "hf_testtokenabcdefghijklmnopqrstuv"


def shot(page, name):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}{name}.png", full_page=True)


SEED = """async () => {
  const j = async (method, url, body) => {
    const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error(url + ' ' + r.status + ' ' + await r.text());
    return r.json();
  };
  await j('POST', '/api/characters', { name: 'Yasmine', identityPrompt: 'yeux verts' });
  return (await j('POST', '/api/prompts', { name: 'Portrait réel', category: 'portrait',
    body: 'Portrait de {{character.name}}, {{character.identity_prompt}}. {{input.mode}}',
    compatibleModels: ['cloudflare/flux-1-schnell', 'huggingface/flux-1-schnell'] })).template.id;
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

    # --- 1. Identifiants : Cloudflare demande 2 champs ; capacités et limites visibles ; avertissement « pas d'idempotence »
    page.goto(BASE + "/settings/providers")
    cf = page.locator("section[aria-label='Cloudflare Workers AI']")
    hf = page.locator("section[aria-label='Hugging Face Inference']")
    expect(cf.get_by_label("Account ID Cloudflare")).to_be_visible()
    expect(cf.get_by_text("Pas de protection contre les doublons")).to_be_visible()
    cf.get_by_test_id("provider-capabilities").locator("summary").click()
    expect(cf.get_by_test_id("provider-capabilities")).to_contain_text("720/min")
    expect(cf.get_by_test_id("provider-capabilities")).to_contain_text("10 000 neurones")
    cf.get_by_label("Account ID Cloudflare").fill(CF_ACCOUNT)
    cf.locator("input[name=apiKey]").fill(CF_TOKEN)
    cf.get_by_role("button", name="Enregistrer la clé").click()
    expect(cf.get_by_test_id("provider-status")).to_have_text("Actif")
    expect(cf.locator("input[name=apiKey]")).to_have_value("")  # rien ne reste dans la page
    hf.locator("input[name=apiKey]").fill(HF_TOKEN)
    hf.get_by_role("button", name="Enregistrer la clé").click()
    expect(hf.get_by_test_id("provider-status")).to_have_text("Actif")
    assert CF_TOKEN not in page.content() and CF_ACCOUNT not in page.content()
    shot(page, "real-1-fournisseurs")

    def launch(mode, model):
        page.goto(f"{BASE}/prompts/{tpl}")
        page.get_by_role("tab", name="Aperçu").click()
        page.get_by_label("Personnage").select_option(label="Yasmine")
        page.get_by_label("Saisie : mode").fill(mode)
        page.get_by_label("Modèle").select_option(model)
        page.get_by_role("button", name="Voir le prompt final").click()
        expect(page.get_by_test_id("preview-status")).to_contain_text("Prompt complet")
        page.get_by_role("button", name="Lancer la génération…").click()
        panel = page.get_by_test_id("launch-panel")
        expect(panel).to_contain_text("Fournisseur réel")
        return panel

    # --- 2. Cloudflare : coût estimé en dollars, résultat JPEG dans l'Asset Vault
    panel = launch("au marché", "cloudflare/flux-1-schnell")
    expect(panel).to_contain_text("$")
    shot(page, "real-2-estimation")
    panel.get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("generation-status")).to_have_text("Terminé", timeout=20000)
    expect(page.get_by_test_id("generation-result").locator("img")).to_be_visible()
    expect(page.get_by_test_id("actual-cost")).to_contain_text("$")
    shot(page, "real-3-resultat-cloudflare")

    # --- 3. Même prompt, même personnage, autre fournisseur : prix non communiqué
    panel = launch("au marché", "huggingface/flux-1-schnell")
    expect(panel).to_contain_text("prix non communiqué")
    panel.get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("generation-status")).to_have_text("Terminé", timeout=20000)
    expect(page.get_by_text("Portrait de Yasmine, yeux verts. au marché")).to_be_visible()

    # --- 4. Réponse perdue (coupure) : « résultat inconnu », relance bloquée, résolution explicite
    launch("#hangup coupure", "cloudflare/flux-1-schnell").get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("unknown-outcome")).to_be_visible(timeout=20000)
    expect(page.get_by_role("button", name="Relancer", exact=True)).to_be_disabled()
    shot(page, "real-4-resultat-inconnu")
    page.get_by_role("button", name="Rien n'a tourné").click()
    expect(page.get_by_test_id("unknown-resolution")).to_contain_text("rien n'a tourné")
    expect(page.get_by_role("button", name="Relancer", exact=True)).to_be_enabled()
    assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth"), "débordement horizontal"

    # --- 5. Coûts par nature ET par devise
    page.goto(BASE + "/settings")
    summary = page.get_by_test_id("cost-summary")
    expect(summary).to_contain_text("Dépenses réelles · USD")
    expect(summary).to_contain_text("Dépenses réelles · EUR")
    shot(page, "real-5-couts")

    # --- 6. La même application sur Chrome PC
    desk = browser.new_context(viewport={"width": 1366, "height": 900}, storage_state=ctx.storage_state())
    dp = desk.new_page()
    dp.on("pageerror", lambda e: errors.append(str(e)))
    dp.goto(BASE + "/settings/providers")
    cards = dp.locator("section[aria-label]")
    expect(cards).to_have_count(7)  # + PixVerse (4.5) + Kokoro et Piper locaux (4.6, faux exécutable)
    shot(dp, "real-6-pc-fournisseurs")
    dp.goto(BASE + "/production")
    expect(dp.get_by_test_id("generation-list").locator("li")).to_have_count(3)
    shot(dp, "real-7-pc-file")

    assert not errors, errors
    print("OK — vrais adaptateurs validés contre faux serveurs locaux (téléphone + PC), aucun appel réel")
    browser.close()

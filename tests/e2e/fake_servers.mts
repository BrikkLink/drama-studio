/** Lance les faux serveurs Cloudflare / Hugging Face (127.0.0.1) pour les tests navigateur. Usage : tsx fake_servers.mts <portCF> <portHF> */
import http from "node:http";
import { startFakeCloudflare, startFakeHuggingFace } from "../../apps/backend/test/fake-provider-servers.ts";

const [cfPort, hfPort] = process.argv.slice(2).map(Number);
const cf = await startFakeCloudflare();
const hf = await startFakeHuggingFace();
// Relais simples sur des ports fixes (les faux serveurs choisissent un port libre).
for (const [port, target] of [[cfPort, cf.url], [hfPort, hf.url]] as const) {
  http.createServer((req, res) => {
    const up = http.request(`${target}${req.url}`, { method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
    up.on("error", () => res.destroy());
    req.pipe(up);
  }).listen(port, "127.0.0.1");
}
console.log(`faux serveurs prêts : cloudflare=${cfPort} huggingface=${hfPort}`);

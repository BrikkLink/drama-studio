/**
 * GARDE RÉSEAU DES TESTS — appliquée au niveau des sockets, pas par configuration.
 * Chargée avant tout test (vitest setupFiles) et dans chaque processus lancé par les tests (`node --import`).
 *
 * Tout ce qui sort du processus passe par l'un de ces points ; chacun est verrouillé sur la boucle locale :
 *  - net.Socket#connect     (TCP : http, https, tls, fetch/undici, pg…)  → refus si l'hôte n'est pas local
 *  - dns.lookup / resolve*  (aucune requête DNS pour un nom externe)
 *  - dgram.Socket#send/connect (UDP)
 *  - mandataires (proxy) : un proxy LOCAL peut relayer vers Internet. Les variables *_PROXY sont effacées au
 *    chargement et les ports des proxys locaux qu'elles désignaient sont bloqués eux aussi.
 * Une tentative refusée n'ouvre AUCUNE connexion : le socket est détruit avant l'appel système, avec le code
 * ERR_NETWORK_GUARD, et elle est notée dans globalThis.__networkGuard.blocked (les tests vérifient qu'elle est vide).
 */
import dgram from "node:dgram";
import dns from "node:dns";
import net from "node:net";

const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0", "::"]);
export const isLocal = (host) => {
  if (host === undefined || host === null || host === "") return true; // défaut Node : localhost
  const h = String(host).toLowerCase();
  if (LOCAL_NAMES.has(h) || h.endsWith(".localhost")) return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^::ffff:127\./.test(h)) return true;
  return false;
};

const state = globalThis.__networkGuard ?? (globalThis.__networkGuard = { installed: false, blocked: [] });
const guardError = (what) => Object.assign(new Error(`Garde réseau des tests : connexion refusée vers ${what} (seule la boucle locale est autorisée)`), { code: "ERR_NETWORK_GUARD" });

if (!state.installed) {
  state.installed = true;

  // --- mandataires : on retient leurs ports locaux (à bloquer) puis on efface les variables
  state.proxyPorts = new Set();
  for (const k of Object.keys(process.env)) {
    if (/(^|_)(https?|all|no)_proxy$/i.test(k) || /^(GLOBAL_AGENT_|NODE_USE_ENV_PROXY|npm_config_(https?_)?proxy|YARN_HTTPS?_PROXY|DOCKER_HTTPS?_PROXY)/i.test(k)) {
      const m = /^https?:\/\/[^/]*?:(\d+)/.exec(process.env[k] ?? "");
      if (m) state.proxyPorts.add(Number(m[1]));
      delete process.env[k];
    }
  }

  // --- TCP
  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(...args) {
    let opts = args[0];
    if (Array.isArray(opts)) opts = opts[0]; // forme interne normalisée
    let host; let path;
    if (opts && typeof opts === "object") { host = opts.host; path = opts.path; }
    else if (typeof opts === "string" && Number.isNaN(Number(opts))) path = opts; // socket unix
    else host = typeof args[1] === "string" ? args[1] : undefined;
    const port0 = opts && typeof opts === "object" ? Number(opts.port) : Number(args[0]);
    if (!path && isLocal(host) && state.proxyPorts.has(port0)) {
      state.blocked.push({ kind: "proxy", host: String(host ?? "localhost"), port: port0, at: new Date().toISOString() });
      const err = guardError(`mandataire local ${host ?? "localhost"}:${port0}`);
      process.nextTick(() => this.destroy(err));
      return this;
    }
    if (!path && !isLocal(host)) {
      const port = opts && typeof opts === "object" ? opts.port : args[0];
      state.blocked.push({ kind: "tcp", host: String(host), port, at: new Date().toISOString() });
      const err = guardError(`${host}:${port}`);
      process.nextTick(() => this.destroy(err));
      return this;
    }
    return origConnect.apply(this, args);
  };

  // --- DNS (aucune résolution d'un nom externe)
  const block = (name, cb) => {
    state.blocked.push({ kind: "dns", host: String(name), at: new Date().toISOString() });
    const err = guardError(`résolution DNS de ${name}`);
    if (typeof cb === "function") { process.nextTick(() => cb(err)); return undefined; }
    return Promise.reject(err);
  };
  for (const fn of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCname", "resolveMx", "resolveTxt", "resolveSrv", "resolveNs"]) {
    const orig = dns[fn];
    if (typeof orig === "function") {
      dns[fn] = function guardedDns(name, ...rest) {
        if (isLocal(name)) return orig.call(this, name, ...rest);
        return block(name, rest.find((a) => typeof a === "function"));
      };
    }
    const origP = dns.promises?.[fn];
    if (typeof origP === "function") {
      dns.promises[fn] = function guardedDnsP(name, ...rest) {
        if (isLocal(name)) return origP.call(this, name, ...rest);
        return block(name);
      };
    }
  }

  // --- UDP
  const origSend = dgram.Socket.prototype.send;
  dgram.Socket.prototype.send = function guardedSend(...args) {
    const host = args.find((a, i) => i > 0 && typeof a === "string");
    if (host !== undefined && !isLocal(host)) {
      state.blocked.push({ kind: "udp", host, at: new Date().toISOString() });
      const cb = args.find((a) => typeof a === "function");
      if (cb) process.nextTick(() => cb(guardError(host)));
      return;
    }
    return origSend.apply(this, args);
  };
  const origUdpConnect = dgram.Socket.prototype.connect;
  if (origUdpConnect) {
    dgram.Socket.prototype.connect = function guardedUdpConnect(port, address, cb) {
      if (!isLocal(typeof address === "string" ? address : undefined)) {
        state.blocked.push({ kind: "udp", host: String(address), port, at: new Date().toISOString() });
        throw guardError(`${address}:${port}`);
      }
      return origUdpConnect.call(this, port, address, cb);
    };
  }
}

export const networkGuard = state;

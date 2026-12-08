/*
 * Edge Service - Client Profile Builders
 */

import { state, fetchT, getAlpha, getBeta } from "../config.js";
import { STEALTH_PROFILE, TOK } from "../stealth.js";
import {
    getFakeConfigNames,
    generateUnifiedProxies,
    parseVlessUri,
    upstreamToClashProxy,
    upstreamToSingboxOb,
    upstreamToV2RayOb,
    buildSegFragmentParam,
    buildTlsMaskParam,
    getSegStreamExtra,
} from "./transformers.js";

const DEFAULT_SINGBOX_TEMPLATE = {
  log: { level: "info", timestamp: true },
  dns: {
    servers: [
      { tag: "remote", address: "tls://8.8.8.8", detour: "select" },
      { tag: "local", address: "8.8.8.8", detour: "direct" }
    ],
    rules: [{ outbound: ["any"], server: "local" }],
    final: "remote",
    strategy: "prefer_ipv4",
    optimistic: true,
    reverse_mapping: true
  },
  inbounds: [{ type: "mixed", tag: "mixed-in", listen: "127.0.0.1", listen_port: 2080, set_system_proxy: false }],
  outbounds: ["__OUTBOUNDS__"],
  route: {
    rules: [
      { action: "sniff" },
      { protocol: "dns", action: "hijack-dns" },
      { ip_is_private: true, outbound: "direct" },
      { action: "route", outbound: "select" }
    ],
    final: "select",
    auto_detect_interface: true
  },
  experimental: {
    cache_file: { enabled: true, path: "cache.db", store_dns: true },
    [`${TOK.cl()}_api`]: { external_controller: "127.0.0.1:9090", access_control_allow_origin: ["*"], access_control_allow_private_network: true }
  }
};

const DEFAULT_V_TEMPLATE = {
  log: { loglevel: "warning" },
  inbounds: [
    { tag: "socks-in", port: 10808, listen: "127.0.0.1", protocol: "socks", settings: { auth: "noauth", udp: true }, sniffing: { enabled: true, destOverride: ["http", "tls", "quic"] } },
    { tag: "http-in", port: 10809, listen: "127.0.0.1", protocol: "http", settings: { auth: "noauth" }, sniffing: { enabled: true, destOverride: ["http", "tls", "quic"] } }
  ],
  outbounds: ["__OUTBOUNDS__"],
  routing: {
    domainStrategy: "AsIs",
    rules: [
      { type: "field", outboundTag: "block", protocol: ["bittorrent"] },
      { type: "field", outboundTag: "direct", ip: ["geoip:private", "geoip:cn"], domain: ["geosite:cn"] }
    ],
    strategy: "rules"
  }
};


// ---------------------------------------------------------------------------------------------
// Client-config options (all stored in sysConfig, editable from the dashboard)
// ---------------------------------------------------------------------------------------------
const BYPASS_SETS = {
    ir: { domains: ["domain:ir", "geosite:category-ir"], ips: ["geoip:ir"], clash: ["DOMAIN-SUFFIX,ir,DIRECT", "GEOIP,IR,DIRECT"] },
    cn: { domains: ["geosite:cn"], ips: ["geoip:cn"], clash: ["GEOSITE,CN,DIRECT", "GEOIP,CN,DIRECT"] },
    ru: { domains: ["domain:ru", "geosite:category-ru"], ips: ["geoip:ru"], clash: ["DOMAIN-SUFFIX,ru,DIRECT", "GEOIP,RU,DIRECT"] },
};
const DNS_HOSTS = {
    "dns.google": ["8.8.8.8", "8.8.4.4"],
    "cloudflare-dns.com": ["104.16.248.249", "104.16.249.249"],
    "dns.quad9.net": ["9.9.9.9", "149.112.112.112"],
    "one.one.one.one": ["1.1.1.1", "1.0.0.1"],
};

export function getClientOpts() {
    const c = state.sysConfig;
    const allowIpv4 = c.allowIpv4 !== false;
    const allowIpv6 = typeof c.allowIpv6 === "boolean" ? c.allowIpv6 : c.blockIpv6 !== true;
    const pick = (v, list, d) => (list.includes(String(v || "").toLowerCase()) ? String(v).toLowerCase() : d);
    const bypass = String(c.clientBypass ?? "ir")
        .toLowerCase()
        .split(/[\s,;]+/)
        .filter((k) => BYPASS_SETS[k]);
    const isUrl = (u) => /^https:\/\/[^\s]+$/i.test(String(u || "").trim());
    return {
        allowIpv4,
        allowIpv6,
        remoteDns: isUrl(c.clientRemoteDns) ? String(c.clientRemoteDns).trim() : "https://dns.google/dns-query",
        localDns: String(c.clientLocalDns || "8.8.8.8").trim() || "8.8.8.8",
        sniffing: pick(c.clientSniffing, ["routeonly", "override", "off"], "routeonly"),
        udpPolicy: pick(c.clientUdpPolicy, ["block-all", "block-quic", "allow"], "block-all"),
        bypass: [...new Set(bypass)],
        blockAds: Boolean(c.clientBlockAds),
        balancer: c.clientBalancer !== false,
    };
}

/** Full Xray-core client config with working DNS, sniffing and routing. */
export function buildXrayDefaultConfig(outboundsArr, o = getClientOpts()) {
    const proxyTags = outboundsArr.map((ob) => ob.tag).filter(Boolean);
    const dnsHost = (() => { try { return new URL(o.remoteDns).hostname; } catch (e) { return ""; } })();
    const hosts = { "domain:googleapis.cn": "googleapis.com" };
    // Pin the DoH host to IPs so DNS never needs DNS (no bootstrap loop).
    if (DNS_HOSTS[dnsHost]) hosts[dnsHost] = DNS_HOSTS[dnsHost];

    const directDomains = o.bypass.flatMap((k) => BYPASS_SETS[k].domains);
    const directIps = o.bypass.flatMap((k) => BYPASS_SETS[k].ips);

    const servers = [o.remoteDns];
    const domesticTags = [];
    o.bypass.forEach((k) => {
        const tag = `domestic-dns-${k}`;
        servers.push({ address: o.localDns, domains: BYPASS_SETS[k].domains, expectIPs: BYPASS_SETS[k].ips, skipFallback: true, tag });
        domesticTags.push(tag);
    });

    const sniffing =
        o.sniffing === "off"
            ? { enabled: false }
            : {
                  enabled: true,
                  destOverride: o.udpPolicy === "allow" ? ["http", "tls", "quic"] : ["http", "tls"],
                  routeOnly: o.sniffing === "routeonly",
              };

    const useBalancer = o.balancer && proxyTags.length > 1;
    const finalRule = useBalancer
        ? { type: "field", network: "tcp,udp", balancerTag: "proxy-round" }
        : { type: "field", network: "tcp,udp", outboundTag: proxyTags[0] || "direct" };

    const rules = [
        { type: "field", inboundTag: ["mixed-in"], port: "53", outboundTag: "dns-out" },
        { type: "field", inboundTag: ["dns-in"], outboundTag: "dns-out" },
        { type: "field", ip: ["geoip:private"], outboundTag: "direct" },
        { type: "field", domain: ["geosite:private"], outboundTag: "direct" },
        { type: "field", protocol: ["bittorrent"], outboundTag: "block" },
    ];
    if (o.blockAds) rules.push({ type: "field", domain: ["geosite:category-ads-all"], outboundTag: "block" });
    if (directDomains.length) rules.push({ type: "field", domain: directDomains, outboundTag: "direct" });
    if (directIps.length) rules.push({ type: "field", ip: directIps, outboundTag: "direct" });
    if (domesticTags.length) rules.push({ type: "field", inboundTag: domesticTags, outboundTag: "direct" });
    // The tunnel only carries UDP/53 (answered by DoH inside the Worker); everything else would hang.
    if (o.udpPolicy === "block-all") rules.push({ type: "field", network: "udp", outboundTag: "block" });
    else if (o.udpPolicy === "block-quic") rules.push({ type: "field", network: "udp", port: "443", outboundTag: "block" });
    rules.push({ type: "field", inboundTag: ["dns-module"], ...(useBalancer ? { balancerTag: "proxy-round" } : { outboundTag: proxyTags[0] || "direct" }) });
    rules.push(finalRule);

    const cfg = {
        log: { loglevel: "warning" },
        dns: { hosts, servers, queryStrategy: o.allowIpv6 ? "UseIP" : "UseIPv4", tag: "dns-module" },
        inbounds: [
            { tag: "mixed-in", listen: "127.0.0.1", port: 10808, protocol: "mixed", settings: { auth: "noauth", udp: true }, sniffing },
            { tag: "dns-in", listen: "127.0.0.1", port: 10853, protocol: "dokodemo-door", settings: { address: "1.1.1.1", network: "tcp,udp", port: 53 } },
        ],
        outbounds: [
            ...outboundsArr,
            { tag: "direct", protocol: "freedom", settings: { domainStrategy: "UseIP" } },
            { tag: "block", protocol: "blackhole", settings: { response: { type: "http" } } },
            { tag: "dns-out", protocol: "dns" },
        ],
        routing: { domainStrategy: "IPIfNonMatch", rules },
    };
    if (useBalancer) {
        cfg.routing.balancers = [{ tag: "proxy-round", selector: proxyTags, strategy: { type: "leastPing" }, fallbackTag: proxyTags[0] }];
        cfg.observatory = { subjectSelector: proxyTags, probeUrl: "https://www.gstatic.com/generate_204", probeInterval: "60s", enableConcurrency: true };
    }
    return cfg;
}

/** Repairs an externally supplied Xray template that references tags it never defines. */
export function ensureXrayBasics(tpl, o = getClientOpts()) {
    tpl.outbounds = Array.isArray(tpl.outbounds) ? tpl.outbounds : [];
    const has = (t) => tpl.outbounds.some((ob) => ob && ob.tag === t);
    const used = new Set();
    (tpl.routing?.rules || []).forEach((r) => { if (r.outboundTag) used.add(r.outboundTag); });
    if (used.has("direct") && !has("direct")) tpl.outbounds.push({ tag: "direct", protocol: "freedom", settings: { domainStrategy: "UseIP" } });
    if (used.has("block") && !has("block")) tpl.outbounds.push({ tag: "block", protocol: "blackhole", settings: { response: { type: "http" } } });
    if (used.has("dns-out") && !has("dns-out")) tpl.outbounds.push({ tag: "dns-out", protocol: "dns" });
    return tpl;
}

function buildClashDnsParts(o = getClientOpts()) {
    const policy = {};
    o.bypass.forEach((k) => {
        if (k === "ir") policy["+.ir"] = [o.localDns];
        if (k === "ru") policy["+.ru"] = [o.localDns];
        if (k === "cn") policy["geosite:cn"] = [o.localDns];
    });
    const dns = {
        enable: true,
        ipv6: o.allowIpv6,
        "enhanced-mode": "fake-ip",
        "fake-ip-range": "198.18.0.1/16",
        "default-nameserver": [o.localDns],
        nameserver: [`${o.remoteDns}#✅ Selector`],
        "proxy-server-nameserver": [o.localDns],
    };
    if (Object.keys(policy).length) dns["nameserver-policy"] = policy;
    const sniffer = o.sniffing === "off"
        ? { enable: false }
        : { enable: true, "parse-pure-ip": true, "force-dns-mapping": true, sniff: { HTTP: { ports: [80, "8080-8880"] }, TLS: { ports: [443, 8443] } } };
    const rules = [];
    o.bypass.forEach((k) => rules.push(...BYPASS_SETS[k].clash));
    return { dns, sniffer, bypassRules: rules };
}

function clashUdpRules(o = getClientOpts()) {
    if (o.udpPolicy === "block-all") return ["NETWORK,udp,REJECT"];
    if (o.udpPolicy === "block-quic") return ["AND,((NETWORK,UDP),(DST-PORT,443)),REJECT"];
    return [];
}

function yamlFromObject(obj, indent = 0) {
    const pad = " ".repeat(indent);
    const sc = (v) => (typeof v === "string" ? JSON.stringify(v) : String(v));
    return Object.entries(obj).map(([k, v]) => {
        const key = /^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k);
        if (Array.isArray(v)) return `${pad}${key}:\n${v.map((x) => `${pad}  - ${sc(x)}`).join("\n")}`;
        if (v && typeof v === "object") return `${pad}${key}:\n${yamlFromObject(v, indent + 2)}`;
        return `${pad}${key}: ${sc(v)}`;
    }).join("\n");
}

let yamlTemplate = null;
let singboxTemplate = DEFAULT_SINGBOX_TEMPLATE;
let VTemplate = DEFAULT_V_TEMPLATE;

export async function fetchTemplates() {
    const repo = (state.sysConfig.githubRepo || "").trim();
    if (!repo) return;
    if (!yamlTemplate) {
        try {
            const res = await fetchT(`https://raw.githubusercontent.com/${repo}/main/${TOK.cl()}.yml`);
            if (res.ok) yamlTemplate = await res.text();
        } catch (e) {}
    }
    try {
        const res = await fetchT(`https://raw.githubusercontent.com/${repo}/main/${TOK.sb2()}.json`);
        if (res.ok) singboxTemplate = await res.json();
    } catch (e) {}
    try {
        const res = await fetchT(`https://raw.githubusercontent.com/${repo}/main/v.json`);
        if (res.ok) VTemplate = await res.json();
    } catch (e) {}
}

export function getCustomRouting() {
    const cr = state.sysConfig.customRouting || "";
    const lines = cr.split("\n").map((l) => l.trim()).filter(Boolean);
    const domains = [];
    const ips = [];
    const geoips = [];
    const geosites = [];
    for (const l of lines) {
        const low = l.toLowerCase();
        if (low.startsWith("geoip:")) geoips.push(l.substring(6).trim().toUpperCase());
        else if (low.startsWith("geosite:")) geosites.push(l.substring(8).trim().toLowerCase());
        else if (l.match(/^[0-9\.\/:]+$/)) ips.push(l);
        else domains.push(l);
    }
    return { domains, ips, geoips, geosites };
}

export async function buildUriProfile(hostName, targetSub = null, allowInsecure = false, transportOverride = null, includeXhttp = false) {
    const lines = [];
    const fakeNames = getFakeConfigNames(targetSub);
    fakeNames.forEach((name) => {
        lines.push(`${getBeta()}://00000000-0000-0000-0000-000000000000@127.0.0.1:1080?security=none#${encodeURIComponent(name)}`);
    });

    const unified = await generateUnifiedProxies(hostName, targetSub, allowInsecure);

    // xhttp needs its own TLS certificate (custom domain) for SNI/Host: Xray-core's xhttp transport
    // does not negotiate correctly behind a shared/default workers.dev certificate, so without a
    // configured custom domain xhttp is left out of the subscription entirely, however the two
    // toggles below are set, and only WS is emitted.
    const xhttpDomain = String(state.sysConfig.xhttpDomain || "").trim().replace(/\.+$/, "").replace(/^https?:\/\//, "");
    const xhttpAllowed = Boolean(xhttpDomain);
    const override = (transportOverride || "").toLowerCase();
    let wantWs = override === "xhttp" ? false : override === "ws" ? true : state.sysConfig.subWs !== false;
    let wantXhttp =
        xhttpAllowed &&
        (override === "xhttp" ? true : override === "ws" ? false : Boolean(state.sysConfig.subXhttp) || Boolean(includeXhttp));
    if (!wantWs && !wantXhttp) wantWs = true; // never emit zero transports

    unified.forEach((p) => {
        const cleanHost = String(p.servername || "").replace(/\.+$/, "");
        const wsPathEncoded = encodeURIComponent(p.path);
        const xhttpCleanPath = p.xhttpPath || String(p.path || "/").split("?")[0] || "/";
        const xhttpPathEncoded = encodeURIComponent(xhttpCleanPath);
        const fp = state.sysConfig.agent || "chrome";

        const buildCommonTail = () => {
            let tail = "";
            if (state.sysConfig.enableOpt2) tail += "&pbk=enabled";
            tail += `&allowInsecure=${allowInsecure ? "1" : "0"}`;
            tail += buildSegFragmentParam(p.profile);
            tail += buildTlsMaskParam(p.profile);
            return tail;
        };

        const tail = buildCommonTail();
        // xhttp always uses the dedicated custom domain for sni/host; without it xhttp is skipped above.
        const xhttpExt = `security=tls&sni=${xhttpDomain}&alpn=h2&fp=${fp}&type=xhttp&mode=stream-one&host=${xhttpDomain}&path=${xhttpPathEncoded}${tail}`;
        const wsExt = `security=${p.tls ? "tls" : "none"}&sni=${cleanHost}&alpn=http%2F1.1&fp=${fp}&type=ws&host=${cleanHost}&path=${wsPathEncoded}${tail}`;

        if (p.proto === "alpha") {
            if (wantWs) lines.push(`${getAlpha()}://${p.uuid}@${p.server}:${p.port}?encryption=none&${wsExt}#${p.tag}`);
            if (wantXhttp && p.tls) lines.push(`${getAlpha()}://${p.uuid}@${p.server}:${p.port}?encryption=none&${xhttpExt}#${p.tag}-XH`);
        } else {
            // xhttp is VLESS-only; Trojan always uses WebSocket, regardless of the toggles above.
            lines.push(`${getBeta()}://${p.password}@${p.server}:${p.port}?${wsExt}#${p.tag}`);
        }
    });

    const parsedUpstream = parseVlessUri(state.sysConfig.upstreamUri);
    if (parsedUpstream) lines.unshift(parsedUpstream.raw);
    return lines.join("\n");
}

export async function buildYamlProfile(hostName, targetSub = null, allowInsecure = false) {
    const proxies = [];
    const proxyNames = [];
    const fakeNames = getFakeConfigNames(targetSub);
    fakeNames.forEach((name) => {
        proxies.push(
            `- name: "${name}"\n  type: ${getBeta()}\n  server: 127.0.0.1\n  port: 80\n  password: "${state.activeDeviceId}"\n  udp: true\n  tls: false`,
        );
    });

    const unified = await generateUnifiedProxies(hostName, targetSub, allowInsecure);
    const countryGroups = new Map();

    unified.forEach((p) => {
        proxyNames.push(`"${p.tag}"`);
        const cKey = p.geo.country || "Unknown";
        if (!countryGroups.has(cKey)) countryGroups.set(cKey, { flag: p.geo.flag || "🌐", proxies: [] });
        countryGroups.get(cKey).proxies.push(p.tag);

        if (p.proto === "alpha") {
            proxies.push(
                `- name: "${p.tag.replace(/"/g, '""')}"\n  type: ${getAlpha()}\n  server: ${p.server}\n  port: ${p.port}\n  uuid: ${p.uuid}\n  udp: true\n  tls: ${p.tls}\n  servername: ${p.servername}\n  client-fingerprint: ${state.sysConfig.agent || "random"}\n  network: ws\n  ws-opts:\n    path: "${p.path}"\n    headers:\n      Host: ${p.servername}\n  skip-cert-verify: ${allowInsecure}\n${state.sysConfig.enableOpt1 ? "  tfo: true" : ""}`,
            );
        } else {
            proxies.push(
                `- name: "${p.tag.replace(/"/g, '""')}"\n  type: ${getBeta()}\n  server: ${p.server}\n  port: ${p.port}\n  password: "${p.password}"\n  udp: true\n  tls: ${p.tls}\n  sni: ${p.servername}\n  client-fingerprint: ${state.sysConfig.agent || "random"}\n  network: ws\n  ws-opts:\n    path: "${p.path}"\n    headers:\n      Host: ${p.servername}\n  skip-cert-verify: ${allowInsecure}\n${state.sysConfig.enableOpt1 ? "  tfo: true" : ""}`,
            );
        }
    });

    const parsedUpstreamYaml = parseVlessUri(state.sysConfig.upstreamUri);
    if (parsedUpstreamYaml) {
        const upProxy = upstreamToClashProxy(parsedUpstreamYaml);
        const upYaml = `- name: "${upProxy.name.replace(/"/g, '""')}"\n  type: ${getAlpha()}\n  server: ${upProxy.server}\n  port: ${upProxy.port}\n  uuid: ${upProxy.uuid}\n  udp: true\n  tls: ${upProxy.tls}\n  servername: ${upProxy.servername}\n  client-fingerprint: ${upProxy["client-fingerprint"] || "random"}\n  skip-cert-verify: ${upProxy["skip-cert-verify"]}\n  network: ${upProxy.network}\n  ws-opts:\n    path: "${upProxy["ws-opts"]?.path || "/"}"\n    headers:\n      Host: ${upProxy["ws-opts"]?.headers?.Host || upProxy.servername}`;
        proxies.unshift(upYaml);
        proxyNames.unshift(`"${upProxy.name}"`);
    }

    const sortedCountries = Array.from(countryGroups.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    let groupsYaml =
        'proxy-groups:\n  - name: "✅ Selector"\n    type: select\n    proxies:\n      - "⚡ Fastest"\n      - "🖐 Manual"\n';
    sortedCountries.forEach(([country, info]) => {
        groupsYaml += `      - "${info.flag} ${country}"\n`;
    });

    groupsYaml += '\n  - name: "⚡ Fastest"\n    type: url-test\n    url: "https://www.gstatic.com/generate_204"\n    interval: 30\n    tolerance: 50\n    proxies:\n';
    proxyNames.forEach((n) => { groupsYaml += `      - ${n}\n`; });

    groupsYaml += '\n  - name: "🖐 Manual"\n    type: select\n    proxies:\n';
    proxyNames.forEach((n) => { groupsYaml += `      - ${n}\n`; });

    sortedCountries.forEach(([country, info]) => {
        groupsYaml += `\n  - name: "${info.flag} ${country}"\n    type: url-test\n    url: "https://www.gstatic.com/generate_204"\n    interval: 30\n    tolerance: 50\n    proxies:\n`;
        info.proxies.forEach((name) => { groupsYaml += `      - "${name}"\n`; });
    });

    const cr = getCustomRouting();
    const customRules = [];
    cr.domains.forEach((d) => { customRules.push(`  - DOMAIN,${d},DIRECT`); customRules.push(`  - DOMAIN-SUFFIX,${d},DIRECT`); });
    cr.ips.forEach((ip) => customRules.push(`  - IP-CIDR,${ip},DIRECT`));
    cr.geoips.forEach((g) => customRules.push(`  - GEOIP,${g},DIRECT`));
    cr.geosites.forEach((g) => customRules.push(`  - GEOSITE,${g},DIRECT`));

    const allowIpv6 =
        typeof state.sysConfig.allowIpv6 === "boolean"
            ? state.sysConfig.allowIpv6
            : state.sysConfig.blockIpv6 !== true;
    const co = getClientOpts();
    const cp = buildClashDnsParts(co);
    const udpRules = clashUdpRules(co).map((r) => `  - ${r}`);
    const finalRules = customRules.length > 0 ? customRules : cp.bypassRules.map((r) => `  - ${r}`);
    return `mixed-port: 7890\nipv6: ${allowIpv6 ? "true" : "false"}\nallow-lan: false\nmode: rule\nlog-level: warning\n${yamlFromObject({ dns: cp.dns, sniffer: cp.sniffer })}\nproxies:\n${proxies.join("\n")}\n\n${groupsYaml}\nrules:\n${[...finalRules, ...udpRules].join("\n")}\n  - MATCH,✅ Selector\n`;
}

export async function buildClashJsonProfile(hostName, targetSub = null, allowInsecure = false) {
    const proxiesArr = [];
    const dynamicTags = [];
    const fakeNames = getFakeConfigNames(targetSub);
    fakeNames.forEach((name) => {
        proxiesArr.push({ name, type: getBeta(), server: "127.0.0.1", port: 80, password: state.activeDeviceId, tls: false, udp: true });
    });

    const unified = await generateUnifiedProxies(hostName, targetSub, allowInsecure);
    const countryGroups = new Map();

    unified.forEach((p) => {
        dynamicTags.push(p.tag);
        const cKey = p.geo.country || "Unknown";
        if (!countryGroups.has(cKey)) countryGroups.set(cKey, { flag: p.geo.flag || "🌐", proxies: [] });
        countryGroups.get(cKey).proxies.push(p.tag);

        if (p.proto === "alpha") {
            proxiesArr.push({
                name: p.tag,
                type: getAlpha(),
                server: p.server,
                port: p.port,
                uuid: p.uuid,
                udp: true,
                tls: p.tls,
                servername: p.servername,
                "client-fingerprint": state.sysConfig.agent || "random",
                "skip-cert-verify": allowInsecure,
                network: "ws",
                "ws-opts": { path: p.path, headers: { Host: p.servername } },
            });
        } else {
            proxiesArr.push({
                name: p.tag,
                type: getBeta(),
                server: p.server,
                port: p.port,
                password: p.password,
                udp: true,
                tls: p.tls,
                sni: p.servername,
                "client-fingerprint": state.sysConfig.agent || "random",
                "skip-cert-verify": allowInsecure,
                network: "ws",
                "ws-opts": { path: p.path, headers: { Host: p.servername } },
            });
        }
    });

    const parsedUpstream = parseVlessUri(state.sysConfig.upstreamUri);
    if (parsedUpstream) {
        const upProxy = upstreamToClashProxy(parsedUpstream);
        proxiesArr.unshift(upProxy);
        dynamicTags.unshift(upProxy.name);
    }

    const groupsJson = [
        { name: "✅ Selector", type: "select", proxies: ["⚡ Fastest", "🖐 Manual"] },
        { name: "⚡ Fastest", type: "url-test", url: "https://www.gstatic.com/generate_204", interval: 30, proxies: [...dynamicTags] },
        { name: "🖐 Manual", type: "select", proxies: [...dynamicTags] },
    ];

    countryGroups.forEach((info, country) => {
        const groupName = `${info.flag} ${country}`;
        groupsJson[0].proxies.push(groupName);
        groupsJson.push({ name: groupName, type: "url-test", url: "https://www.gstatic.com/generate_204", interval: 30, proxies: info.proxies });
    });

    const allowIpv6 =
        typeof state.sysConfig.allowIpv6 === "boolean"
            ? state.sysConfig.allowIpv6
            : state.sysConfig.blockIpv6 !== true;
    const co = getClientOpts();
    const cp = buildClashDnsParts(co);
    return {
        "mixed-port": 7890,
        ipv6: allowIpv6,
        mode: "rule",
        dns: cp.dns,
        sniffer: cp.sniffer,
        proxies: proxiesArr,
        "proxy-groups": groupsJson,
        rules: [...cp.bypassRules, ...clashUdpRules(co), "MATCH,✅ Selector"],
    };
}


/** Adds the outbounds the template routes to (select/auto/direct) and the QUIC/UDP policy. */
function applySingboxOptions(tpl, o, proxyTags) {
    tpl.outbounds = Array.isArray(tpl.outbounds) ? tpl.outbounds : [];
    const has = (t) => tpl.outbounds.some((ob) => ob && ob.tag === t);
    const refs = JSON.stringify(tpl.route || {}) + JSON.stringify(tpl.dns || {});
    if (!has("direct")) tpl.outbounds.push({ type: "direct", tag: "direct" });
    if (refs.includes('"select"') && !has("select") && proxyTags.length) {
        if (!has("auto")) tpl.outbounds.push({ type: "urltest", tag: "auto", outbounds: [...proxyTags], url: "https://www.gstatic.com/generate_204", interval: "3m" });
        tpl.outbounds.push({ type: "selector", tag: "select", outbounds: ["auto", ...proxyTags], default: "auto" });
    }
    if (tpl.route && Array.isArray(tpl.route.rules)) {
        let rules = tpl.route.rules.filter((r) => !(r && r.action === "sniff"));
        if (o.sniffing !== "off") rules.unshift({ action: "sniff" });
        const already = rules.some((r) => r && r.action === "reject" && (r.network === "udp" || r.protocol === "quic"));
        const extra = [];
        if (o.udpPolicy === "block-all") extra.push({ network: "udp", action: "reject" });
        else if (o.udpPolicy === "block-quic") extra.push({ protocol: "quic", action: "reject" });
        if (extra.length && !already) {
            // after DNS hijack and private-IP direct, before the catch-all route
            let at = rules.findIndex((r) => r && r.action === "route" && !r.protocol && !r.ip_is_private);
            if (at < 0) at = rules.length;
            rules.splice(at, 0, ...extra);
        }
        tpl.route.rules = rules;
    }
    return tpl;
}

export async function buildSingBoxJsonProfile(hostName, targetSub = null, allowInsecure = false) {
    const outboundsArr = [];
    const dynamicTags = [];
    const fakeNames = getFakeConfigNames(targetSub);
    fakeNames.forEach((name) => {
        outboundsArr.push({ type: "direct", tag: name });
    });

    const unified = await generateUnifiedProxies(hostName, targetSub, allowInsecure);
    unified.forEach((p) => {
        dynamicTags.push(p.tag);
        if (p.proto === "alpha") {
            outboundsArr.push({
                type: getAlpha(),
                tag: p.tag,
                server: p.server,
                server_port: p.port,
                uuid: p.uuid,
                network: "tcp",
                tls: { enabled: p.tls, server_name: p.servername, insecure: allowInsecure, utls: { enabled: true, fingerprint: "randomized" } },
                transport: { type: "ws", path: p.path, headers: { Host: p.servername } },
            });
        } else {
            outboundsArr.push({
                type: getBeta(),
                tag: p.tag,
                server: p.server,
                server_port: p.port,
                password: p.password,
                network: "tcp",
                tls: { enabled: p.tls, server_name: p.servername, insecure: allowInsecure, utls: { enabled: true, fingerprint: "randomized" } },
                transport: { type: "ws", path: p.path, headers: { Host: p.servername } },
            });
        }
    });

    const parsedUpstream = parseVlessUri(state.sysConfig.upstreamUri);
    if (parsedUpstream) {
        const upstreamOb = upstreamToSingboxOb(parsedUpstream);
        outboundsArr.forEach((ob) => { if (ob.type !== "direct") ob.detour = upstreamOb.tag; });
        outboundsArr.unshift(upstreamOb);
    }

    await fetchTemplates();
    if (singboxTemplate) {
        const tpl = JSON.parse(JSON.stringify(singboxTemplate));
        const newOutbounds = [];
        const allProxies = outboundsArr.map((o) => o.tag);
        for (const ob of tpl.outbounds || []) {
            if (ob === "__OUTBOUNDS__") newOutbounds.push(...outboundsArr);
            else if (ob.outbounds && ob.outbounds.includes("{all_proxies}")) {
                const obCpy = { ...ob, outbounds: ob.outbounds.flatMap((t) => t === "{all_proxies}" ? allProxies : [t]) };
                newOutbounds.push(obCpy);
            } else {
                newOutbounds.push(ob);
            }
        }
        tpl.outbounds = newOutbounds;
        const allowIpv4 = state.sysConfig.allowIpv4 !== false;
        const allowIpv6 =
            typeof state.sysConfig.allowIpv6 === "boolean"
                ? state.sysConfig.allowIpv6
                : state.sysConfig.blockIpv6 !== true;
        if (tpl.dns && typeof tpl.dns === "object") {
            if (allowIpv4 && !allowIpv6) tpl.dns.strategy = "ipv4_only";
            else if (!allowIpv4 && allowIpv6) tpl.dns.strategy = "ipv6_only";
            const co = getClientOpts();
            (tpl.dns.servers || []).forEach((sv) => {
                if (sv && sv.tag === "local" && !sv.__custom) sv.address = co.localDns;
                if (sv && (sv.tag === "remote" || sv.tag === "google" || sv.detour === "select") && /^https:/i.test(co.remoteDns)) sv.address = co.remoteDns;
            });
        }
        applySingboxOptions(tpl, getClientOpts(), outboundsArr.map((o) => o.tag).filter((t) => !fakeNames.includes(t)));
        return tpl;
    }

    return { log: { disabled: false, level: "warn" }, inbounds: [], outbounds: outboundsArr, route: { rules: [] } };
}

export async function buildVJsonProfile(hostName, targetSub = null, allowInsecure = false, transportOverride = null) {
    const outboundsArr = [];
    const unified = await generateUnifiedProxies(hostName, targetSub, allowInsecure);
    const desiredTransport = (transportOverride || STEALTH_PROFILE.transport || "xhttp").toLowerCase();
    const fp = state.sysConfig.agent || "chrome";

    unified.forEach((p) => {
        const cleanHost = String(p.servername || "").replace(/\.+$/, "");
        const xhttpCleanPath = p.xhttpPath || String(p.path || "/").split("?")[0] || "/";
        // xhttp is delivered through URI links only; the Xray JSON profile always uses WebSocket.
        const useXhttp = false;
        void desiredTransport;
        const streamSettings = useXhttp
            ? {
                  network: "xhttp",
                  security: "tls",
                  tlsSettings: { serverName: cleanHost, alpn: ["h2"], fingerprint: fp, allowInsecure },
                  xhttpSettings: { host: cleanHost, path: xhttpCleanPath, mode: "stream-one" },
                  ...getSegStreamExtra(p.profile),
              }
            : {
                  network: "ws",
                  security: p.tls ? "tls" : "none",
                  tlsSettings: p.tls ? { serverName: cleanHost, alpn: ["http/1.1"], fingerprint: fp, allowInsecure } : undefined,
                  wsSettings: { path: p.path, headers: { Host: cleanHost } },
                  ...getSegStreamExtra(p.profile),
              };

        if (p.proto === "alpha") {
            outboundsArr.push({
                tag: p.tag,
                protocol: getAlpha(),
                settings: { vnext: [{ address: p.server, port: p.port, users: [{ id: p.uuid, encryption: "none" }] }] },
                streamSettings,
                mux: { enabled: false }, // the tunnel refuses VLESS MUX (cmd 3)
            });
        } else {
            outboundsArr.push({
                tag: p.tag,
                protocol: getBeta(),
                settings: { servers: [{ address: p.server, port: p.port, password: p.password }] },
                streamSettings,
            });
        }
    });

    const parsedUpstream = parseVlessUri(state.sysConfig.upstreamUri);
    if (parsedUpstream) {
        const upstreamOb = upstreamToV2RayOb(parsedUpstream);
        outboundsArr.forEach((ob) => { ob.proxySettings = { tag: upstreamOb.tag }; });
        outboundsArr.unshift(upstreamOb);
    }

    await fetchTemplates();
    // A custom v.json from the GitHub repo still wins, but is repaired if it points to missing tags.
    // Otherwise the built-in template (DNS + sniffing + routing driven by the dashboard options) is used.
    // A template without a "dns" block is the old stock one (which routed to undefined "direct"/"block"
    // tags and had no DNS handling), so it is replaced by the built-in template as well.
    if (VTemplate && VTemplate !== DEFAULT_V_TEMPLATE && VTemplate.dns) {
        const tpl = JSON.parse(JSON.stringify(VTemplate));
        tpl.outbounds = tpl.outbounds?.flatMap((ob) => ob === "__OUTBOUNDS__" ? outboundsArr : [ob]) || outboundsArr;
        return ensureXrayBasics(tpl);
    }
    return buildXrayDefaultConfig(outboundsArr);
}

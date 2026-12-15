// DNS 泄漏检测小组件（Egern generic 脚本）
// 原理：向 dnsleak.dev 申请测试，请求全部唯一子域名（A+AAAA）触发 DNS 解析，
// 再取回实际递归解析器列表；出现中国运营商 DNS 判泄漏。
const TEXT = "#1E293B";
const SUBTEXT = "#64748B";
const OK_C = "#0A9D6C";
const BAD_C = "#E11D48";
const WARN_C = "#D97706";

function text(value, size, color, weight) {
  return {
    type: "text",
    text: String(value),
    font: { size, weight: weight || "semibold" },
    textColor: color,
    textAlign: "left",
    minScale: 0.7,
    maxLines: 2
  };
}

const COUNTRY = {
  JP: "日本", US: "美国", HK: "香港", TW: "台湾", SG: "新加坡",
  KR: "韩国", GB: "英国", DE: "德国", FR: "法国", CA: "加拿大",
  AU: "澳大利亚", NL: "荷兰", CH: "瑞士", CN: "中国", MO: "澳门"
};

function flagEmoji(code) {
  if (!/^[A-Z]{2}$/.test(code || "")) return "";
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

function maskIp(ip) {
  const parts = String(ip || "").split(".");
  if (parts.length !== 4) return ip || "—";
  return parts[0] + ".***.***." + parts[3];
}

async function get(ctx, url, timeout) {
  const res = await ctx.http.get(url, {
    timeout: timeout || 9000,
    headers: { Accept: "application/json" }
  });
  return { status: res.status, body: await res.text() };
}

export default async function (ctx) {
  const startedAt = Date.now();
  let servers = [];
  let exitIp = "";
  let exitCode = "";
  let exitCity = "";
  let exitOrg = "";
  let conclusion = "";
  try {
    const startRes = await get(ctx, "https://dnsleak.dev/api/new");
    let testId = "";
    let hostnames = [];
    try {
      const startData = typeof startRes.body === "object" && startRes.body ? startRes.body : JSON.parse(startRes.body || "{}");
      testId = startData.testId || "";
      hostnames = startData.hostnames || [];
      exitIp = (startData.client && startData.client.ip) || "";
      exitCode = (startData.client && startData.client.countryCode) || "";
      exitCity = (startData.client && startData.client.city) || "";
      exitOrg = (startData.client && startData.client.org) || "";
    } catch (e) {
      const body = String(startRes.body || "");
      const idMatch = body.match(/test id:\s*(\S+)/i);
      testId = idMatch ? idMatch[1] : "";
      hostnames = body.match(/[a-z0-9]+-[aq]\d+\.t\.dnsleak\.dev/g) || [];
    }
    if (testId && hostnames.length) {
      await Promise.all(
        hostnames.map((h) => get(ctx, "https://" + h + "/", 6000).catch(() => null))
      );
      const res = await get(ctx, "https://dnsleak.dev/api/result/" + testId);
      let parsed = false;
      try {
        const data = typeof res.body === "object" && res.body ? res.body : JSON.parse(res.body || "{}");
        for (const r of data.resolvers || []) {
          servers.push({
            ip: r.ip || r.address || "",
            country: r.countryCode || r.country_code || "",
            asn: r.operator || r.org || "",
            asnum: r.asn || ""
          });
        }
        parsed = servers.length > 0;
      } catch (e) {}
      if (!parsed) {
        const body = String(res.body || "");
        const conn = body.match(/Your connection\s*:\s*(\S+)/);
        if (conn && !exitIp) exitIp = conn[1];
        const loc = body.match(/\n\s+([^,\n]+),\s*([A-Za-z ]+)\s*\(([^)]+)\)/);
        if (loc) {
          if (!exitCity) exitCity = loc[1].trim();
          if (!exitOrg) exitOrg = loc[3].trim();
          const rev = Object.entries(COUNTRY).find(([, v]) => v === loc[2].trim());
          if (!exitCode && rev) exitCode = rev[0];
          if (!exitCode && /United States/i.test(loc[2])) exitCode = "US";
          if (!exitCode && /Germany/i.test(loc[2])) exitCode = "DE";
          if (!exitCode && /China/i.test(loc[2])) exitCode = "CN";
        }
        const blocks = body.split(/\n(?=  \S)/);
        for (const block of blocks) {
          const nameMatch = block.match(/^  (.+)\n\s+[^,\n]+,\s*([A-Za-z ]+?)(?:\s*·|\n)/);
          const asMatch = block.match(/AS(\d+)\s+(.+)/);
          const ips = block.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) || [];
          if (nameMatch && ips.length) {
            let code = "";
            if (/United States/i.test(nameMatch[2])) code = "US";
            else if (/Germany/i.test(nameMatch[2])) code = "DE";
            else if (/China/i.test(nameMatch[2])) code = "CN";
            else if (/Switzerland/i.test(nameMatch[2])) code = "CH";
            else if (/Netherlands/i.test(nameMatch[2])) code = "NL";
            else if (/Japan/i.test(nameMatch[2])) code = "JP";
            else if (/Singapore/i.test(nameMatch[2])) code = "SG";
            else if (/Hong Kong/i.test(nameMatch[2])) code = "HK";
            servers.push({
              ip: ips[0],
              country: code,
              asn: asMatch ? asMatch[2].trim() : nameMatch[1].trim(),
              asnum: asMatch ? asMatch[1] : ""
            });
          }
        }
      }
    } else {
      conclusion = "接口异常 " + (startRes.status || "") + " " +
        typeof startRes.body + " " +
        (startRes.body && typeof startRes.body === "object"
          ? Object.keys(startRes.body).join(",").slice(0, 60)
          : String(startRes.body || "").slice(0, 60));
    }
  } catch (e) {
    conclusion = "检测失败 " + String(e && e.message || e).slice(0, 40);
  }

  let doh = "DoH 未测到";
  try {
    const dohRes = await get(ctx,
      "https://cloudflare-dns.com/dns-query?name=example.com&type=A", 6000);
    if (dohRes && dohRes.status === 200) doh = "DoH 可达";
  } catch (e) {}

  const leak = servers.some(
    (s) => s.country === "CN" || /china|telecom|unicom|mobile/i.test(s.asn || "")
  );
  const verdict = !servers.length
    ? { label: "未测到", color: WARN_C }
    : leak
      ? { label: "有泄漏", color: BAD_C }
      : { label: "无泄漏", color: OK_C };

  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");

  const cards = servers.slice(0, 4).map((s) => {
    const bad = s.country === "CN";
    return {
      type: "stack",
      direction: "column",
      alignItems: "start",
      gap: 4,
      flex: 1,
      padding: 14,
      backgroundColor: "#FFFFFF9E",
      borderColor: "#FFFFFF",
      borderWidth: 1,
      borderRadius: 20,
      children: [
        {
          type: "stack", direction: "row", alignItems: "center", gap: 7,
          children: [
            {
              type: "image",
              src: "data:image/svg+xml," + encodeURIComponent(
                "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'>" +
                "<circle cx='10' cy='10' r='9' fill='" + (bad ? "#FB7185" : "#34D399") + "' fill-opacity='0.35'/>" +
                "<circle cx='10' cy='10' r='5.5' fill='" + (bad ? "#FB7185" : "#34D399") + "' fill-opacity='0.55'/>" +
                "<circle cx='10' cy='10' r='3.2' fill='" + (bad ? BAD_C : "#059669") + "'/></svg>"),
              width: 16, height: 16
            },
            text(String(s.asn || "未知").replace(/^AS\d+\s*/, "").slice(0, 16),
              14, bad ? BAD_C : TEXT, "bold")
          ]
        },
        text((flagEmoji(s.country) ? flagEmoji(s.country) + " " : "") +
          (COUNTRY[s.country] || s.country || "—"), 12, SUBTEXT, "semibold"),
        text(maskIp(s.ip), 12, TEXT, "bold")
      ]
    };
  });
  const cardRows = [];
  for (let i = 0; i < cards.length; i += 2) {
    cardRows.push({ type: "stack", direction: "row", gap: 12, children: cards.slice(i, i + 2) });
  }
  if (!cardRows.length) cardRows.push(text(conclusion || "未获取到解析器", 13, SUBTEXT, "medium"));

  const ringColor = verdict.color === OK_C ? "#059669" : verdict.color;
  const ringBorder = verdict.color === OK_C ? "#34D399" : verdict.color;

  return {
    type: "widget",
    backgroundColor: "#FDF4FF",
    backgroundGradient: {
      type: "linear",
      colors: ["#FDF4FF", "#EDE9FE", "#DBEAFE", "#CFFAFE"],
      stops: [0, 0.45, 0.8, 1],
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 1, y: 1 }
    },
    padding: 22,
    gap: 14,
    refreshAfter: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    children: [
      {
        type: "stack",
        direction: "row",
        alignItems: "center",
        children: [
          text("DNS LEAK", 12, "#7C3AED", "bold"),
          { type: "spacer" },
          text(hh + ":" + mm, 12, "#475569", "bold")
        ]
      },
      {
        type: "stack",
        direction: "row",
        alignItems: "center",
        children: [
          { type: "spacer" },
          {
            type: "stack",
            direction: "column",
            alignItems: "center",
            gap: 4,
            width: 112,
            height: 112,
            padding: 18,
            backgroundColor: "#FFFFFFB8",
            borderColor: ringBorder,
            borderWidth: 3,
            borderRadius: 56,
            children: [
              { type: "spacer" },
              { ...text(verdict.label, 22, ringColor, "heavy"), textAlign: "center" },
              { ...text("✓ 已检测", 11, ringColor, "bold"), textAlign: "center" },
              { type: "spacer" }
            ]
          },
          { type: "spacer" }
        ]
      },
      {
        ...text(
          "出口 " + (flagEmoji(exitCode) ? flagEmoji(exitCode) + " " : "") +
            (COUNTRY[exitCode] || exitCode || "—") +
            (exitCity ? " · " + exitCity : "") + " · " + maskIp(exitIp),
          13, "#475569", "semibold"),
        textAlign: "center"
      },
      ...cardRows,
      {
        type: "stack",
        direction: "row",
        alignItems: "center",
        gap: 8,
        children: [
          { type: "spacer" },
          ...[
            servers.length + " 个解析器",
            new Set(servers.map((x) => x.country).filter(Boolean)).size + " 个国家",
            doh,
            ((Date.now() - startedAt) / 1000).toFixed(1) + "s"
          ].map((label) => ({
            type: "stack",
            direction: "row",
            alignItems: "center",
            padding: 7,
            backgroundColor: "#FFFFFF8C",
            borderColor: "#FFFFFF",
            borderWidth: 1,
            borderRadius: 999,
            children: [text(label, 11, "#475569", "bold")]
          })),
          { type: "spacer" }
        ]
      },
      { type: "spacer" }
    ]
  };
}

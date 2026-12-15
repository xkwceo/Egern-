/**
 * 解锁检测 · Egern 小组件
 *
 * 检测当前策略组节点对各服务的解锁状态与识别地区：
 * AI 8 个走 AI 组，流媒体 8 个走流媒体组，共 16 个。
 * 样式：I 信号格风 + 6 薄荷拟态玻璃背景（竖着两排、满格=已解锁）。
 *
 * 环境变量（不填用默认值）：
 * STREAMING_POLICY  流媒体策略组名，默认 Streaming
 * AI_POLICY         AI 策略组名，默认 AiTk
 */

const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
  "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

const TIMEOUT = 9000;





function result(name, status, detail) {
  return { name, status, detail: detail || "" };
}

async function get(ctx, url, policy, options) {
  const opts = options || {};
  return ctx.http.get(url, {
    timeout: TIMEOUT,
    policy: policy || undefined,
    redirect: opts.redirect || "follow",
    credentials: "omit",
    headers: {
      "User-Agent": UA,
      "Accept-Language": "en-US,en;q=0.9",
      ...(opts.headers || {})
    }
  });
}

async function bodyText(resp) {
  try {
    return await resp.text();
  } catch (_) {
    return "";
  }
}

function header(resp, name) {
  try {
    return resp.headers.get(name) || "";
  } catch (_) {
    return "";
  }
}

function regionFromLocale(url) {
  const m = String(url || "").match(/\/[a-z]{2}-([a-z]{2})(?:\/|$)/i);
  return m ? m[1].toUpperCase() : "";
}

// ---------- Netflix：双片源状态码 ----------
async function checkNetflix(ctx, policy) {
  try {
    const [a, b] = await Promise.all([
      get(ctx, "https://www.netflix.com/title/81280792", policy),
      get(ctx, "https://www.netflix.com/title/70143836", policy)
    ]);
    const codes = [a.status, b.status];
    let region = "";
    if (codes.includes(200)) {
      const body = await bodyText(a.status === 200 ? a : b);
      const m = body.match(/"requestCountry"\s*:\s*"([A-Z]{2})"/);
      if (m) region = m[1];
      return result("Netflix", "ok", region ? "地区 " + region : "完整片库");
    }
    if (codes.every((c) => c === 404)) {
      return result("Netflix", "partial", "仅自制剧");
    }
    if (codes.includes(403)) {
      return result("Netflix", "no", "IP 被识别为代理");
    }
    return result("Netflix", "fail", "HTTP " + codes.join("/"));
  } catch (_) {
    return result("Netflix", "fail", "网络超时");
  }
}

// ---------- Disney+：跳转地区 / unavailable ----------
async function checkDisney(ctx, policy) {
  try {
    const resp = await get(ctx, "https://www.disneyplus.com/", policy, {
      redirect: "manual"
    });
    const loc = header(resp, "location");
    if (/unavailable|preview/i.test(loc)) {
      return result("Disney+", "no", "该地区未开通");
    }
    const region = regionFromLocale(loc);
    if (region) return result("Disney+", "ok", "地区 " + region);
    if (resp.status === 403) return result("Disney+", "no", "IP 被拦截");
    if (resp.status >= 200 && resp.status < 400) {
      return result("Disney+", "ok", "可访问");
    }
    return result("Disney+", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Disney+", "fail", "网络超时");
  }
}

// ---------- YouTube Premium：页面地区与可用提示 ----------
async function checkYouTube(ctx, policy) {
  try {
    const resp = await get(ctx, "https://www.youtube.com/premium", policy, {
      headers: { Cookie: "SOCS=CAI" }
    });
    const body = await bodyText(resp);
    if (/Premium is not available in your country/i.test(body)) {
      const m = body.match(/"contentRegion"\s*:\s*"([A-Z]{2})"/);
      return result("YouTube", "no", m ? "地区 " + m[1] + " 无 Premium" : "该地区无 Premium");
    }
    const m =
      body.match(/"contentRegion"\s*:\s*"([A-Z]{2})"/) ||
      body.match(/"gl"\s*:\s*"([A-Z]{2})"/);
    if (m) return result("YouTube", "ok", "Premium · " + m[1]);
    if (resp.status === 200) return result("YouTube", "partial", "地区待确认");
    return result("YouTube", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("YouTube", "fail", "网络超时");
  }
}

// ---------- HBO Max：跳转地区 / unavailable ----------
async function checkMax(ctx, policy) {
  try {
    const resp = await get(ctx, "https://www.max.com/", policy, {
      redirect: "manual"
    });
    const loc = header(resp, "location");
    if (/unavailable|not-available|geo/i.test(loc)) {
      return result("HBO Max", "no", "该地区未开通");
    }
    const region = regionFromLocale(loc);
    if (region) return result("HBO Max", "ok", "地区 " + region);
    if (resp.status === 403) return result("HBO Max", "no", "IP 被拦截");
    if (resp.status >= 200 && resp.status < 400) {
      return result("HBO Max", "ok", "可访问");
    }
    return result("HBO Max", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("HBO Max", "fail", "网络超时");
  }
}

// ---------- TikTok：页面识别地区 ----------
async function checkTikTok(ctx, policy) {
  try {
    const resp = await get(ctx, "https://www.tiktok.com/explore", policy);
    const body = await bodyText(resp);
    const m = body.match(/"region"\s*:\s*"([A-Z]{2})"/);
    if (!m) return result("TikTok", "fail", "地区待确认");
    if (m[1] === "CN" || m[1] === "HK") {
      return result("TikTok", "no", "识别为 " + m[1]);
    }
    return result("TikTok", "ok", "地区 " + m[1]);
  } catch (_) {
    return result("TikTok", "fail", "网络超时");
  }
}

// ---------- ChatGPT：API 地区校验 + 出口地区 ----------
async function checkChatGPT(ctx, policy) {
  try {
    const [api, trace] = await Promise.allSettled([
      get(ctx, "https://api.openai.com/v1/models", policy),
      get(ctx, "https://chatgpt.com/cdn-cgi/trace", policy)
    ]);
    let region = "";
    if (trace.status === "fulfilled") {
      const t = await bodyText(trace.value);
      const m = t.match(/^loc=([A-Z]{2})/m);
      if (m) region = m[1];
    }
    if (api.status !== "fulfilled") {
      return result("ChatGPT", "fail", "网络超时");
    }
    const resp = api.value;
    if (resp.status === 401) {
      return result("ChatGPT", "ok", region ? "地区 " + region : "可访问");
    }
    if (resp.status === 403) {
      const body = await bodyText(resp);
      if (/unsupported_country/i.test(body)) {
        return result("ChatGPT", "no", region ? "地区 " + region + " 不支持" : "地区不支持");
      }
      return result("ChatGPT", "partial", "IP 疑似被风控");
    }
    if (resp.status === 429) return result("ChatGPT", "partial", "IP 疑似被风控");
    return result("ChatGPT", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("ChatGPT", "fail", "网络超时");
  }
}


// ---------- Claude：地区封锁页 ----------
async function checkClaude(ctx, policy) {
  try {
    const [page, trace] = await Promise.allSettled([
      get(ctx, "https://claude.ai/", policy),
      get(ctx, "https://claude.ai/cdn-cgi/trace", policy)
    ]);
    let region = "";
    if (trace.status === "fulfilled") {
      const t = await bodyText(trace.value);
      const m = t.match(/^loc=([A-Z]{2})/m);
      if (m) region = m[1];
    }
    if (page.status !== "fulfilled") return result("Claude", "fail", "网络超时");
    const body = await bodyText(page.value);
    if (/not available in your (region|country)|unavailable in your region/i.test(body)) {
      return result("Claude", "no", region ? "地区 " + region + " 不支持" : "地区不支持");
    }
    if (page.value.status === 200) return result("Claude", "ok", region ? "地区 " + region : "可访问");
    if (page.value.status === 403) return result("Claude", "partial", "IP 疑似被风控");
    return result("Claude", "fail", "HTTP " + page.value.status);
  } catch (_) {
    return result("Claude", "fail", "网络超时");
  }
}

// ---------- Gemini：地区封锁提示 ----------
async function checkGemini(ctx, policy) {
  try {
    const resp = await get(ctx, "https://gemini.google.com/app", policy, {
      headers: { Cookie: "SOCS=CAI" }
    });
    const body = await bodyText(resp);
    if (/not available in your (country|region)/i.test(body)) {
      return result("Gemini", "no", "地区不支持");
    }
    if (resp.status === 200 && /gemini/i.test(body)) return result("Gemini", "ok", "可访问");
    if (resp.status === 403) return result("Gemini", "partial", "IP 疑似被风控");
    return result("Gemini", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Gemini", "fail", "网络超时");
  }
}

// ---------- Grok：地区封锁提示 ----------
async function checkGrok(ctx, policy) {
  try {
    const resp = await get(ctx, "https://grok.com/", policy);
    const body = await bodyText(resp);
    if (/not available in your (region|country)|unavailable in your region/i.test(body)) {
      return result("Grok", "no", "地区不支持");
    }
    if (resp.status === 200) return result("Grok", "ok", "可访问");
    if (resp.status === 403) return result("Grok", "partial", "IP 疑似被风控");
    return result("Grok", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Grok", "fail", "网络超时");
  }
}


// ---------- Prime Video：跳转地区 ----------
async function checkPrime(ctx, policy) {
  try {
    const resp = await get(ctx, "https://www.primevideo.com/", policy, {
      redirect: "manual"
    });
    const loc = header(resp, "location");
    const region = regionFromLocale(loc);
    if (region) return result("Prime Video", "ok", "地区 " + region);
    if (resp.status === 403) return result("Prime Video", "no", "IP 被拦截");
    if (resp.status >= 200 && resp.status < 400) {
      return result("Prime Video", "ok", "可访问");
    }
    return result("Prime Video", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Prime Video", "fail", "网络超时");
  }
}

// ---------- Apple TV+：跳转地区 ----------
async function checkAppleTV(ctx, policy) {
  try {
    const resp = await get(ctx, "https://tv.apple.com/", policy, {
      redirect: "manual"
    });
    const loc = header(resp, "location");
    const m = String(loc).match(/\/([a-z]{2})(?:\/|$)/i);
    if (m) return result("Apple TV+", "ok", "地区 " + m[1].toUpperCase());
    if (resp.status === 403) return result("Apple TV+", "no", "IP 被拦截");
    if (resp.status >= 200 && resp.status < 400) {
      return result("Apple TV+", "ok", "可访问");
    }
    return result("Apple TV+", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Apple TV+", "fail", "网络超时");
  }
}

// ---------- Spotify：跳转地区 ----------
async function checkSpotify(ctx, policy) {
  try {
    const resp = await get(ctx, "https://www.spotify.com/", policy, {
      redirect: "manual"
    });
    const loc = header(resp, "location");
    if (/not-available|unavailable/i.test(loc)) {
      return result("Spotify", "no", "该地区未开通");
    }
    const m = String(loc).match(/\/([a-z]{2})(?:-[a-z]{2})?(?:\/|$)/i);
    if (m) return result("Spotify", "ok", "地区 " + m[1].toUpperCase());
    if (resp.status >= 200 && resp.status < 400) {
      return result("Spotify", "ok", "可访问");
    }
    return result("Spotify", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Spotify", "fail", "网络超时");
  }
}

// ---------- Copilot：地区封锁提示 ----------
async function checkCopilot(ctx, policy) {
  try {
    const resp = await get(ctx, "https://copilot.microsoft.com/", policy);
    const body = await bodyText(resp);
    if (/not available in your (region|country)|isn.t available in your region/i.test(body)) {
      return result("Copilot", "no", "地区不支持");
    }
    if (resp.status === 200) return result("Copilot", "ok", "可访问");
    if (resp.status === 403) return result("Copilot", "partial", "IP 疑似被风控");
    return result("Copilot", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Copilot", "fail", "网络超时");
  }
}

// ---------- Perplexity：地区封锁提示 ----------
async function checkPerplexity(ctx, policy) {
  try {
    const resp = await get(ctx, "https://www.perplexity.ai/", policy);
    const body = await bodyText(resp);
    if (/not available in your (region|country)|unavailable in your region/i.test(body)) {
      return result("Perplexity", "no", "地区不支持");
    }
    if (resp.status === 200) return result("Perplexity", "ok", "可访问");
    if (resp.status === 403) return result("Perplexity", "partial", "IP 疑似被风控");
    return result("Perplexity", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Perplexity", "fail", "网络超时");
  }
}


// ---------- 通用页面检测（封锁文案 / 状态码） ----------
async function checkPage(ctx, policy, name, url, blockPattern) {
  try {
    const resp = await get(ctx, url, policy);
    const body = await bodyText(resp);
    if (blockPattern && blockPattern.test(body)) {
      return result(name, "no", "地区不支持");
    }
    if (resp.status === 200) return result(name, "ok", "可访问");
    if (resp.status === 403) return result(name, "partial", "IP 疑似被风控");
    return result(name, "fail", "HTTP " + resp.status);
  } catch (_) {
    return result(name, "fail", "网络超时");
  }
}

const BLOCK_RE =
  /not available in your (region|country)|unavailable in your region|not available in your area/i;

function checkOpenAI(ctx, policy) {
  return checkPage(ctx, policy, "OpenAI", "https://openai.com/", BLOCK_RE);
}
function checkAnthropic(ctx, policy) {
  return checkPage(ctx, policy, "Anthropic", "https://www.anthropic.com/", BLOCK_RE);
}
function checkPoe(ctx, policy) {
  return checkPage(ctx, policy, "Poe", "https://poe.com/", BLOCK_RE);
}
function checkMuse(ctx, policy) {
  return checkPage(ctx, policy, "Muse", "https://muse.ai/", BLOCK_RE);
}
function checkCrunchy(ctx, policy) {
  return checkPage(ctx, policy, "Crunchy", "https://www.crunchyroll.com/", BLOCK_RE);
}
function checkBahamut(ctx, policy) {
  return checkPage(
    ctx, policy, "巴哈", "https://ani.gamer.com.tw/",
    /僅限台灣|仅限台湾|不在服務範圍|不在服务范围|海外地區|海外地区/
  );
}
function checkAbema(ctx, policy) {
  return checkPage(
    ctx, policy, "Abema", "https://abema.tv/",
    /not available in your|日本国内|海外から|ご利用いただけません/
  );
}
function checkHulu(ctx, policy) {
  return checkPage(
    ctx, policy, "Hulu", "https://www.hulu.com/",
    /not available in your|only available in the (us|united states)|outside the united states/i
  );
}
function checkBBC(ctx, policy) {
  return checkPage(
    ctx, policy, "BBC", "https://www.bbc.co.uk/iplayer",
    /not available in your|only available in the uk|outside the uk/i
  );
}

// ---------- 出口信息（流媒体组）：国家 / 城市 / IP / ASN / 类型 ----------
async function exitInfo(ctx, policy) {
  try {
    const resp = await get(
      ctx,
      "http://ip-api.com/json/?fields=status,countryCode,city,query,as,isp,hosting,proxy,mobile",
      policy
    );
    const data = JSON.parse(await bodyText(resp));
    if (data && data.status === "success") {
      const asn = (String(data.as || "").match(/^AS\d+/) || [])[0] || "";
      const type = data.hosting
        ? "机房/云"
        : data.mobile
          ? "移动网络"
          : "住宅/宽带";
      return {
        code: data.countryCode || "",
        city: data.city || "",
        ip: data.query || "",
        asn,
        isp: data.isp || "",
        type,
        proxy: !!data.proxy
      };
    }
  } catch (_) {}
  try {
    const resp = await get(ctx, "https://www.cloudflare.com/cdn-cgi/trace", policy);
    const t = await bodyText(resp);
    return {
      code: (t.match(/^loc=([A-Z]{2})/m) || [])[1] || "",
      city: "",
      ip: (t.match(/^ip=([0-9.]+)/m) || [])[1] || "",
      asn: "",
      isp: "",
      type: "",
      proxy: false
    };
  } catch (_) {
    return { code: "", city: "", ip: "", asn: "", isp: "", type: "", proxy: false };
  }
}

// ---------- 渲染（I · 信号格风） ----------
const TEXT = "#134E3A";
const SUBTEXT = "#4D7A68";
const LINE = "#FFFFFF38";
const OK_C = "#0A9D6C";
const PART_C = "#D97706";
const BAD_C = "#FF3B30";
const ERR_C = "#9AA0AA";

const VERDICT = {
  ok: { bars: 4, color: OK_C },
  partial: { bars: 2, color: PART_C },
  no: { bars: 1, color: BAD_C },
  fail: { bars: 0, color: ERR_C }
};

const ICONS = {
  "Netflix": ["N", "#E50914"],
  "Disney+": ["D+", "#113CCF"],
  "YouTube": ["\u25B6", "#FF0000"],
  "HBO Max": ["max", "#5822B4"],
  "TikTok": ["\u266A", "#161823"],
  "ChatGPT": ["\u2726", "#10A37F"],
  "Claude": ["C", "#D97757"],
  "Gemini": ["\u2726", "#4796E3"],
  "Grok": ["X", "#000000"],
  "Prime Video": ["P", "#00A8E1"],
  "Apple TV+": ["\uF8FF", "#000000"],
  "Spotify": ["S", "#1DB954"],
  "Copilot": ["Co", "#7C3AED"],
  "Perplexity": ["Px", "#20808D"],
  "OpenAI": ["OA", "#000000"],
  "Anthropic": ["A", "#191919"],
  "Poe": ["Po", "#5B21B6"],
  "Muse": ["M", "#2563EB"],
  "Crunchy": ["Cr", "#F47521"],
  "巴哈": ["巴", "#00A0E9"],
  "Abema": ["Ab", "#00B900"],
  "Hulu": ["h", "#1CE783"],
  "BBC": ["BBC", "#B80000"]
};

function text(value, size, color, weight) {
  return {
    type: "text",
    text: String(value),
    font: { size, weight: weight || "semibold" },
    textColor: color,
    minScale: 0.7,
    maxLines: 1
  };
}

function icon(name, size) {
  const conf = ICONS[name] || ["?", "#666666"];
  const fontSize = conf[0].length > 1 ? 11 : 15;
  const svg =
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 26 26'>" +
    "<rect width='26' height='26' rx='7' fill='" + conf[1] + "'/>" +
    "<text x='13' y='18' font-family='-apple-system,Helvetica' font-size='" + fontSize +
    "' font-weight='800' fill='#FFFFFF' text-anchor='middle'>" + conf[0] + "</text></svg>";
  return {
    type: "image",
    src: "data:image/svg+xml," + encodeURIComponent(svg),
    width: size || 24,
    height: size || 24,
    borderRadius: 6
  };
}

function signal(status) {
  const v = VERDICT[status] || VERDICT.fail;
  let rects = "";
  for (let i = 0; i < 4; i++) {
    const h = 6 + i * 4;
    const fill = i < v.bars ? v.color : "#00000024";
    rects += "<rect x='" + i * 7 + "' y='" + (18 - h) + "' width='4.5' height='" + h +
      "' rx='2' fill='" + fill + "'/>";
  }
  const svg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 26 18'>" + rects + "</svg>";
  return {
    type: "image",
    src: "data:image/svg+xml," + encodeURIComponent(svg),
    width: 26,
    height: 18
  };
}


function titleIcon() {
  const svg =
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 28 28'>" +
    "<rect width='28' height='28' rx='8' fill='#00000055'/>" +
    "<rect x='5' y='17' width='3.6' height='6' rx='1.6' fill='#6EE7B7'/>" +
    "<rect x='10.2' y='13.5' width='3.6' height='9.5' rx='1.6' fill='#6EE7B7'/>" +
    "<rect x='15.4' y='10' width='3.6' height='13' rx='1.6' fill='#6EE7B7'/>" +
    "<rect x='20.6' y='6.5' width='3.6' height='16.5' rx='1.6' fill='#FFFFFF'/>" +
    "</svg>";
  return {
    type: "image",
    src: "data:image/svg+xml," + encodeURIComponent(svg),
    width: 26,
    height: 26,
    borderRadius: 8
  };
}


const COUNTRY = {
  JP: "日本", US: "美国", HK: "香港", TW: "台湾", SG: "新加坡",
  KR: "韩国", GB: "英国", DE: "德国", FR: "法国", CA: "加拿大",
  AU: "澳大利亚", NL: "荷兰", CH: "瑞士", IN: "印度", BR: "巴西",
  MX: "墨西哥", ES: "西班牙", IT: "意大利", SE: "瑞典", NO: "挪威",
  DK: "丹麦", FI: "芬兰", PL: "波兰", TR: "土耳其", AE: "阿联酋",
  TH: "泰国", VN: "越南", MY: "马来西亚", ID: "印度尼西亚",
  PH: "菲律宾", NZ: "新西兰", IE: "爱尔兰", PT: "葡萄牙",
  AT: "奥地利", BE: "比利时", CZ: "捷克", HU: "匈牙利",
  RO: "罗马尼亚", BG: "保加利亚", HR: "克罗地亚", SK: "斯洛伐克",
  SI: "斯洛文尼亚", LT: "立陶宛", LV: "拉脱维亚", EE: "爱沙尼亚",
  IS: "冰岛", LU: "卢森堡", MT: "马耳他", CY: "塞浦路斯",
  GR: "希腊", UA: "乌克兰", RU: "俄罗斯", AR: "阿根廷",
  CL: "智利", CO: "哥伦比亚", PE: "秘鲁", ZA: "南非", EG: "埃及",
  NG: "尼日利亚", KE: "肯尼亚", IL: "以色列", SA: "沙特阿拉伯",
  QA: "卡塔尔", KW: "科威特", PK: "巴基斯坦", BD: "孟加拉国",
  LK: "斯里兰卡", NP: "尼泊尔", MM: "缅甸", KH: "柬埔寨",
  LA: "老挝", MN: "蒙古", KZ: "哈萨克斯坦", CN: "中国", MO: "澳门"
};

function flagEmoji(code) {
  if (!/^[A-Z]{2}$/.test(code || "")) return "";
  return String.fromCodePoint(
    ...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)
  );
}


function maskIp(ip) {
  const parts = String(ip || "").split(".");
  if (parts.length !== 4) return ip || "—";
  return parts[0] + ".***.***." + parts[3];
}

function signalRow(item) {
  const detail = (item.detail || "").replace("地区 ", "") || "—";
  const v = VERDICT[item.status] || VERDICT.fail;
  const conf = ICONS[item.name] || ["?", "#666666"];
  let bars = "";
  for (let i = 0; i < 4; i++) {
    const h = 6 + i * 4;
    const fill = i < v.bars ? v.color : "#00000024";
    bars +=
      "<rect x='" + (138 + i * 7) + "' y='" + (26 - h) + "' width='4.5' height='" + h +
      "' rx='2' fill='" + fill + "'/>";
  }
  const svg =
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 172 40'>" +
    "<defs><filter id='s' x='-20%' y='-40%' width='140%' height='180%'>" +
    "<feDropShadow dx='3' dy='3' stdDeviation='3' flood-color='#6EB496' flood-opacity='0.55'/>" +
    "<feDropShadow dx='-3' dy='-3' stdDeviation='3' flood-color='#FFFFFF' flood-opacity='0.95'/>" +
    "</filter></defs>" +
    "<rect x='4' y='4' width='164' height='32' rx='13' fill='#E4F5EC' filter='url(#s)'/>" +
    "<circle cx='21' cy='20' r='10.5' fill='" + conf[1] + "'/>" +
    "<text x='21' y='24' font-family='-apple-system,Helvetica' font-size='" +
    (conf[0].length > 1 ? 8 : 11) +
    "' font-weight='800' fill='#FFFFFF' text-anchor='middle'>" + conf[0] + "</text>" +
    "<text x='38' y='24' font-family='-apple-system,Helvetica' font-size='12' " +
    "font-weight='700' fill='#134E3A'>" + item.name + "</text>" +
    "<text x='132' y='24' font-family='-apple-system,Helvetica' font-size='10' " +
    "font-weight='700' fill='" + v.color + "' text-anchor='end'>" + detail + "</text>" +
    bars +
    "</svg>";
  return {
    type: "image",
    src: "data:image/svg+xml," + encodeURIComponent(svg),
    flex: 1,
    height: 40
  };
}

export default async function (ctx) {
  const streamingPolicy =
    (ctx.env && ctx.env.STREAMING_POLICY) || "Streaming";
  const aiPolicy = (ctx.env && ctx.env.AI_POLICY) || "AiTk";

  const [items, exit] = await Promise.all([
    Promise.all([
      checkChatGPT(ctx, aiPolicy),
      checkClaude(ctx, aiPolicy),
      checkGemini(ctx, aiPolicy),
      checkGrok(ctx, aiPolicy),
      checkPerplexity(ctx, aiPolicy),
      checkPoe(ctx, aiPolicy),
      checkOpenAI(ctx, aiPolicy),
      checkAnthropic(ctx, aiPolicy),
      checkNetflix(ctx, streamingPolicy),
      checkDisney(ctx, streamingPolicy),
      checkYouTube(ctx, streamingPolicy),
      checkMax(ctx, streamingPolicy),
      checkTikTok(ctx, streamingPolicy),
      checkPrime(ctx, streamingPolicy),
      checkSpotify(ctx, streamingPolicy),
      checkHulu(ctx, streamingPolicy)
    ]),
    exitInfo(ctx, streamingPolicy)
  ]);

  const okCount = items.filter((i) => i.status === "ok").length;
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const family = ctx.widgetFamily || "systemLarge";

  const headerRow = {
    type: "stack",
    direction: "row",
    alignItems: "center",
    gap: 10,
    children: [
      {
        type: "stack",
        direction: "column",
        gap: 3,
        flex: 1,
        children: [
          text(
            (flagEmoji(exit.code) ? flagEmoji(exit.code) + " " : "") +
              (COUNTRY[exit.code] || exit.code || "—") +
              (exit.city ? " · " + exit.city : ""),
            14, TEXT, "bold"
          ),
          text(maskIp(exit.ip), 21, TEXT, "heavy")
        ]
      },
      {
        type: "stack",
        direction: "column",
        gap: 3,
        children: [
          text(okCount + "/" + items.length + " 已解锁", 12, TEXT, "bold"),
          text(hh + ":" + mm, 11, SUBTEXT, "medium")
        ]
      }
    ]
  };


  let children;
  if (family === "systemLarge") {
    const ai = items.slice(0, 8);
    const streaming = items.slice(8, 16);
    const pairRows = streaming.map((item, i) => ({
      type: "stack",
      direction: "row",
      alignItems: "center",
      gap: 16,
      children: [
        ai[i] ? signalRow(ai[i]) : { type: "spacer", flex: 1 },
        signalRow(item)
      ]
    }));
    children = [headerRow, ...pairRows];
  } else {
    children = [headerRow, ...items.map(signalRow)];
  }

  return {
    type: "widget",
    backgroundColor: "#E6F7F0",
    backgroundGradient: {
      type: "linear",
      colors: ["#E6F7F0", "#CDEEDD"],
      stops: [0, 0.55, 1],
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 1, y: 1 }
    },
    padding: 16,
    gap: 7,
    refreshAfter: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    children
  };
}

/**
 * 解锁检测 · Egern 小组件
 *
 * 检测当前策略组节点对各服务的解锁状态与识别地区：
 * AI 8 个走 AI 组，流媒体 8 个走流媒体组，共 16 个。
 * 样式：I 信号格风 + 玻璃拟态背景（半透明卡片近似）（竖着两排、满格=已解锁）。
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
    return result("Netflix", "fail", "超时");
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
    return result("Disney+", "fail", "超时");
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
      return result("YouTube", "no", m ? m[1] + " 无" : "无");
    }
    const m =
      body.match(/"contentRegion"\s*:\s*"([A-Z]{2})"/) ||
      body.match(/"gl"\s*:\s*"([A-Z]{2})"/);
    if (m) return result("YouTube", "ok", m[1]);
    if (resp.status === 200) return result("YouTube", "partial", "待确认");
    return result("YouTube", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("YouTube", "fail", "超时");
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
    return result("HBO Max", "fail", "超时");
  }
}

// ---------- TikTok：页面识别地区 ----------
async function checkTikTok(ctx, policy) {
  try {
    const resp = await get(ctx, "https://www.tiktok.com/explore", policy);
    const body = await bodyText(resp);
    const m = body.match(/"region"\s*:\s*"([A-Z]{2})"/);
    if (!m) return result("TikTok", "fail", "待确认");
    if (m[1] === "CN" || m[1] === "HK") {
      return result("TikTok", "no", "识别为 " + m[1]);
    }
    return result("TikTok", "ok", "地区 " + m[1]);
  } catch (_) {
    return result("TikTok", "fail", "超时");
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
      return result("ChatGPT", "fail", "超时");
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
      return result("ChatGPT", "partial", "风控");
    }
    if (resp.status === 429) return result("ChatGPT", "partial", "风控");
    return result("ChatGPT", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("ChatGPT", "fail", "超时");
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
    if (page.status !== "fulfilled") return result("Claude", "fail", "超时");
    const body = await bodyText(page.value);
    if (/not available in your (region|country)|unavailable in your region/i.test(body)) {
      return result("Claude", "no", region ? "地区 " + region + " 不支持" : "地区不支持");
    }
    if (page.value.status === 200) return result("Claude", "ok", region ? "地区 " + region : "可访问");
    if (page.value.status === 403) return result("Claude", "partial", "风控");
    return result("Claude", "fail", "HTTP " + page.value.status);
  } catch (_) {
    return result("Claude", "fail", "超时");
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
    if (resp.status === 403) return result("Gemini", "partial", "风控");
    return result("Gemini", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Gemini", "fail", "超时");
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
    if (resp.status === 403) return result("Grok", "partial", "风控");
    return result("Grok", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Grok", "fail", "超时");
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
    return result("Prime Video", "fail", "超时");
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
    return result("Apple TV+", "fail", "超时");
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
    return result("Spotify", "fail", "超时");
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
    if (resp.status === 403) return result("Copilot", "partial", "风控");
    return result("Copilot", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Copilot", "fail", "超时");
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
    if (resp.status === 403) return result("Perplexity", "partial", "风控");
    return result("Perplexity", "fail", "HTTP " + resp.status);
  } catch (_) {
    return result("Perplexity", "fail", "超时");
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
    if (resp.status === 403) return result(name, "partial", "风控");
    return result(name, "fail", "HTTP " + resp.status);
  } catch (_) {
    return result(name, "fail", "超时");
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
    const resp = await get(ctx, "https://ipapi.co/json/", policy);
    const data = JSON.parse(await bodyText(resp));
    if (data && data.ip) {
      return {
        code: data.country_code || "",
        city: data.city || "",
        ip: data.ip || "",
        asn: data.asn || "",
        isp: data.org || "",
        type: "",
        proxy: false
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
const TEXT = "#1E293B";
const SUBTEXT = "#64748B";
const LINE = "#FFFFFF38";
const OK_C = "#0A9D6C";
const PART_C = "#D97706";
const BAD_C = "#E11D48";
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
    textAlign: "left",
    minScale: 0.7,
    maxLines: 1
  };
}

const LOGO_PATHS = {"Spotify": "M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z", "TikTok": "M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z", "HBO Max": "M3.784 8.716c-.655 0-1.32.29-2.173.946v-.78H0v6.236h1.715V11.24c.749-.592 1.091-.78 1.372-.78.333 0 .551.209.551.729v3.928h1.715V11.23c.748-.582 1.081-.769 1.372-.769.333 0 .55.208.55.728v3.928H8.99v-4.53c0-1.403-.8-1.871-1.57-1.871-.654 0-1.32.27-2.192.936-.28-.697-.894-.936-1.444-.936zm8.689 0c-1.705 0-3.118 1.466-3.118 3.284 0 1.82 1.413 3.285 3.118 3.285.842 0 1.57-.312 2.131-.988v.82h1.632V8.883h-1.632v.822c-.561-.676-1.29-.988-2.131-.988zm4.064.166c.707 1.102 1.507 2.09 2.443 3.077a26.593 26.593 0 0 0-2.443 3.16h2.069a13.603 13.603 0 0 1 1.673-2.183 14.067 14.067 0 0 1 1.632 2.182H24a25.142 25.142 0 0 0-2.432-3.16A23.918 23.918 0 0 0 24 8.883h-2.047a14.65 14.65 0 0 1-1.674 2.11 13.357 13.357 0 0 1-1.674-2.11zm-3.804 1.279c1.018 0 1.84.82 1.84 1.84a1.837 1.837 0 0 1-1.84 1.839c-1.019 0-1.84-.82-1.84-1.84 0-1.018.821-1.84 1.84-1.84zm0 .415c-.78 0-1.414.633-1.414 1.423s.634 1.424 1.413 1.424c.78 0 1.414-.634 1.414-1.424s-.634-1.424-1.414-1.424z", "YouTube": "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z", "Netflix": "m5.398 0 8.348 23.602c2.346.059 4.856.398 4.856.398L10.113 0H5.398zm8.489 0v9.172l4.715 13.33V0h-4.715zM5.398 1.5V24c1.873-.225 2.81-.312 4.715-.398V14.83L5.398 1.5z", "Anthropic": "M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z", "Poe": "M24 12.513V8.36c0-.888-.717-1.608-1.603-1.615h-.013c-.498-.009-1.194-.123-1.688-.619-.44-.439-.584-1.172-.622-1.783l-.001.003c-.002-.014-.002-.03-.003-.044l-.001-.03a1.616 1.616 0 0 0-1.607-1.45H5.54a1.59 1.59 0 0 0-.164.008l-.055.009c-.034.004-.068.008-.102.015l-.069.017c-.028.008-.056.013-.083.022-.024.007-.045.015-.07.024-.026.01-.053.018-.08.03-.021.008-.042.02-.063.029-.027.013-.054.024-.08.038l-.059.034c-.025.015-.052.03-.077.047a.967.967 0 0 0-.061.045c-.021.015-.044.03-.065.05a1.21 1.21 0 0 0-.099.09c-.006.005-.013.01-.018.016l-.014.016a1.59 1.59 0 0 0-.094.102c-.017.02-.03.042-.046.062-.016.021-.033.042-.047.063l-.045.074-.037.062-.036.076a.682.682 0 0 0-.058.143l-.027.075-.02.074a.773.773 0 0 0-.018.078c-.006.03-.009.058-.013.088-.003.022-.008.045-.01.069-.003.022-.003.045-.004.068l-.002-.002c-.036.61-.182 1.345-.62 1.784-.496.495-1.191.61-1.69.618h-.012c-.05 0-.1.003-.147.007a1.27 1.27 0 0 0-.072.012c-.029.004-.057.007-.084.012l-.082.02-.072.018c-.026.009-.052.019-.079.027-.024.009-.048.016-.07.026-.024.01-.048.022-.072.034a.767.767 0 0 0-.072.033l-.068.04-.068.041a1.228 1.228 0 0 0-.072.054c-.018.014-.037.026-.053.04a1.627 1.627 0 0 0-.226.227c-.015.016-.027.036-.041.053a1.398 1.398 0 0 0-.054.074c-.016.022-.028.045-.041.067L.19 7.6c-.012.023-.022.047-.033.07l-.034.073c-.01.024-.017.046-.026.07-.01.027-.02.053-.027.08-.007.023-.012.047-.018.071l-.02.082-.012.084c-.003.024-.009.048-.01.072-.007.052-.01.106-.01.16v4.152c0 .888.717 1.609 1.603 1.616h.01c.5.008 1.196.123 1.69.618.43.43.577 1.143.618 1.746v4.13c0 .524.66.754.986.346l2.333-2.92h11.22c.861 0 1.563-.675 1.611-1.524l.001.003c.037-.61.183-1.344.622-1.783.495-.496 1.19-.61 1.689-.619h.012c.044 0 .088-.003.132-.007l.022-.001A1.613 1.613 0 0 0 24 12.513zm-3.85 1.69c-.502.503-1.215.613-1.717.619H5.566c-.501-.006-1.215-.114-1.717-.618-.408-.409-.565-1.117-.618-1.744V8.415c.052-.627.209-1.337.618-1.745.503-.503 1.216-.613 1.717-.619h12.867c.502.006 1.216.115 1.718.619.409.41.564 1.117.618 1.744v4.041c-.052.63-.209 1.339-.618 1.749zM8.424 7.99c-.892 0-1.615.723-1.615 1.615v1.616a1.615 1.615 0 1 0 3.23 0V9.604c0-.892-.723-1.615-1.615-1.615Zm7.154 0c-.893 0-1.616.723-1.616 1.615v1.616a1.615 1.615 0 1 0 3.231 0V9.604c0-.892-.723-1.615-1.615-1.615z", "Perplexity": "M22.3977 7.0896h-2.3106V.0676l-7.5094 6.3542V.1577h-1.1554v6.1966L4.4904 0v7.0896H1.6023v10.3976h2.8882V24l6.932-6.3591v6.2005h1.1554v-6.0469l6.9318 6.1807v-6.4879h2.8882V7.0896zm-3.4657-4.531v4.531h-5.355l5.355-4.531zm-13.2862.0676 4.8691 4.4634H5.6458V2.6262zM2.7576 16.332V8.245h7.8476l-6.1149 6.1147v1.9723H2.7576zm2.8882 5.0404v-3.8852h.0001v-2.6488l5.7763-5.7764v7.0111l-5.7764 5.2993zm12.7086.0248-5.7766-5.1509V9.0618l5.7766 5.7766v6.5588zm2.8882-5.0652h-1.733v-1.9723L13.3948 8.245h7.8478v8.087z", "Grok": "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z", "Gemini": "M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81", "Claude": "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z", "OpenAI": "M22.282 9.821a6 6 0 0 0-.516-4.91a6.05 6.05 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a6 6 0 0 0-3.998 2.9a6.05 6.05 0 0 0 .743 7.097a5.98 5.98 0 0 0 .51 4.911a6.05 6.05 0 0 0 6.515 2.9A6 6 0 0 0 13.26 24a6.06 6.06 0 0 0 5.772-4.206a6 6 0 0 0 3.997-2.9a6.06 6.06 0 0 0-.747-7.073M13.26 22.43a4.48 4.48 0 0 1-2.876-1.04l.141-.081l4.779-2.758a.8.8 0 0 0 .392-.681v-6.737l2.02 1.168a.07.07 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494M3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085l4.783 2.759a.77.77 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646M2.34 7.896a4.5 4.5 0 0 1 2.366-1.973V11.6a.77.77 0 0 0 .388.677l5.815 3.354l-2.02 1.168a.08.08 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.08.08 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667m2.01-3.023l-.141-.085l-4.774-2.782a.78.78 0 0 0-.785 0L9.409 9.23V6.897a.07.07 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.8.8 0 0 0-.393.681zm1.097-2.365l2.602-1.5l2.607 1.5v2.999l-2.597 1.5l-2.607-1.5Z", "Hulu": "M14.707 15.957h1.912V8.043h-1.912zm-3.357-2.256a.517.517 0 0 1-.512.511H9.727a.517.517 0 0 1-.512-.511v-3.19H7.303v3.345c0 1.368.879 2.09 2.168 2.09h1.868c1.189 0 1.912-.856 1.912-2.09V10.51h-1.912c.01 0 .01 3.09.01 3.19zm10.75-3.19v3.19a.517.517 0 0 1-.512.511h-1.112a.517.517 0 0 1-.511-.511v-3.19h-1.912v3.345c0 1.368.878 2.09 2.167 2.09h1.868c1.19 0 1.912-.856 1.912-2.09V10.51zm-18.32 0H2.557c-.434 0-.645.11-.645.11V8.044H0v7.903h1.9v-3.179c0-.278.234-.511.512-.511h1.112c.278 0 .511.233.511.511v3.19h1.912v-3.446c0-1.445-.967-2-2.167-2Z", "ChatGPT": "M22.282 9.821a6 6 0 0 0-.516-4.91a6.05 6.05 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a6 6 0 0 0-3.998 2.9a6.05 6.05 0 0 0 .743 7.097a5.98 5.98 0 0 0 .51 4.911a6.05 6.05 0 0 0 6.515 2.9A6 6 0 0 0 13.26 24a6.06 6.06 0 0 0 5.772-4.206a6 6 0 0 0 3.997-2.9a6.06 6.06 0 0 0-.747-7.073M13.26 22.43a4.48 4.48 0 0 1-2.876-1.04l.141-.081l4.779-2.758a.8.8 0 0 0 .392-.681v-6.737l2.02 1.168a.07.07 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494M3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085l4.783 2.759a.77.77 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646M2.34 7.896a4.5 4.5 0 0 1 2.366-1.973V11.6a.77.77 0 0 0 .388.677l5.815 3.354l-2.02 1.168a.08.08 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.08.08 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667m2.01-3.023l-.141-.085l-4.774-2.782a.78.78 0 0 0-.785 0L9.409 9.23V6.897a.07.07 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.8.8 0 0 0-.393.681zm1.097-2.365l2.602-1.5l2.607 1.5v2.999l-2.597 1.5l-2.607-1.5Z"};

const LOGO_PNG = {"Disney+": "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", "Prime Video": "iVBORw0KGgoAAAANSUhEUgAAADQAAAA0CAYAAADFeBvrAAASG0lEQVR42u1ae5SUxZX/3arv6+55wPAQEEGMCoqMbz15SeIQMcbNrquu02uCCUk0K0TFo5hzZE/Wno57DOYYiYGQDKKj2TXZdOdkV7LxsWIGjbo+QKMyqICoOIA8hpl+f1/VV/fuH909DDAoydE9Obup/7q+W7fu41f3UdXAX8b/w9GeEX1ut3hIifqLNf6shghBhGY8G1198ity/4xnZQYA/Hl5qibkB9LVhD7tGZk040WR0/eITH/a/BIA0C3eYfH9oL0Gvx+axjuUYGhFdRGRG2TWAUKaeJCuA0BHbV0HCBA1EKIvzuG9stX7OAnfDwDYDRlc3wpCOxhEUuOrkM0S0L7/XtW999FUf/OgnBnRSNbo/5hx1qptjdOfk7H7WelDGKe8IqNPfEpGDJ079VFpmvHMwJj9DZxS+77vqH6vyzCMLDQ0MmWT5KY9Ub5Jj41/0fVV7hOiU8j3vyw28lXMe4lYFr7x6firAHD8mvJXY1MarrC95RXaV2vhed/jim3wPfMN62J36DHxVtcXLtn02cZ/m7qmcL43ofmWaFfxSRK1ljx9s7A7geLxIsJgpQg9TJ5/szCfAwIJ6ClwePXmz4zYAyKZujo/g5oaO+Ci2WDXSH78NQmCuzbNar4PIjToyaGQy45bQwDAkM9prdrEj7fBhODQ9Kl4Yiwl9PkuX/7tcU/L2VvOoV0CNxOE8+F4euT4yPixCd+962C9+Ci2bqbXpKbJbj6hakhMB2EmdGymiEDYvSss0NCTxUt0CEcdHEX9JFyE5x2tx8QuiXbZt0F047FP5k4Q5a/RI/Q4t7vyohB5SuvT0dTUddzj/Vu3EP0OmYxGMukA4KDoI+zyzsJxGD5JEU2mctNxUinfbPNBhIbGo8UWrwAAOA5tH5wTHg/BymBLYR6bYI7sKe0R54KoAMfMYY1rEBXh2IQVOPv5zY83fgzkvugqpUAUmI1dHO7cM6mluWk6W/siGzhmPgkAiNVN3hGJcWZn7vbNs0ac9WZb82lRMbcBCUQCdQEAYFw7HTIoiBOCgmZ2726Z3bINAKY+JD/keG6BakpMhOOPVz0JKA8aLJvenD3iW/X1Ux/aGBce7wlDQ5gAwAmTB2gWsdboHqSJ7eeKb+koqiitEwLZ3JucUukFcOzqgV5ROFOELQCwc+dGOSdEtP3Y1XtPJa1ahfVRIHgEebu665pB+Q/yEAuDGRCWOEQUMqI3XwgjLAMMEDM3VBVnEQEYoiY/Iw3ndouH7m7PNvjkhCEMuHpMcq7Ok4RtI0RIRSYmwiQMgDlRD8ki4gkD4oRTIkqYR7tySCy4C7GGlyUx8udC1Gx35n9eiio/gwihrc0dUiGBQAQQsAURoweCjjWa2TUKQ4S5rxZOiBkQxxjZC/fELIowa1ZUhW2VR12jqjKAiIPS1ZCtGOK4ajwrLCASEImwiDAgcCpNxMJcQiIu7OQ6Z8vnuHzuPFU0x789u2XOzgsmlurrDgk5ZgZHgESuBQCQJj7m0f6/dR5N5DAiUrS6CoWIwXDCwphxYP5zzAwncFKFnBNiOGZ2SusqUaUCxGJO2DlyblAgJxGTYxau5h4RWYu4/hjnovNH+u6+DRdMKALA5Ed2TsXIcFvvp6dUhu59cEnCrLlkIMIXTn5o11uTHtr1TCRRVo9sibt8/zOuqfjvNS/EKQ7NcCOwYd9yt3sHgWUEEtAMiQMAOYkjAQ3mFvaqe5acUuy4BQmtmat0NYg0oUEpYW6q5lIsjvpyRT127EW5gHZNemjXpkkP7XyPEiM28V51RjXJZvShzxCzSMwDC14Q4d8J0UnCvCvq23t/TDdcMmgRwVqXM89D6LFWYBDDx48LrQhWu5x5Tlg2AICDvOFywX+z4OGoUs4BQNw3OQAPu1zlWUj0xj596PduwLwgzL8HgK0XjFsnNjg/2juwSlhKLDIJpMpcyt8rTSM3VpNoOx+curu7PQCY+Jv3fjn5WZGJv9n+nwAwY73EJme2NnzYlcJhjyGF7cRV2xrHde9sHlo9vM/CqkJHrtr2y0lPOzfhwe2PIiN6iCKqrkwqlVKda9f6mUxGD6vgAaVJKtXtZUR0+xBoDEf3PnPqoIo9I/r9jVtTaPyDvdmj1omM/4/exw9U5H9x0J9abe9vGSIZ/6t3jlMTp0y2u9/a2XfxcW/sz0+IiGTVqlVTYonGS4v5wmuXXXbJo/X5YXhLZv36mHp98ydjjbFEFARvX3rppRsPQf+hjH1urG2w67Jjtrx3Dj15oDJ15VPd3V4lNL9SSi/RvvdI5te/nklEkjkATqlUqmqsTZtOFJInfB171Drc8b4e+DAVkmqWplStOhiKWRGhVCpFHR0ddNTGjRSGdlSlUg12YSlsPBgZQq2trdViN2QVBIErFgtibLW06+g4GClShTW9f68plEqlVCqVUnKIY+Dtc9AgBA6CTu1bfZ7vu+/nl0U2mDPQn3/9G9+Y+9gVV1xOROREhLLZrKJqo+YAoFwua5DA05qMMYPdYD24tLa2UjKZdERUSykZnUwmeagcIkIdHR1E1QZPACCdTg9L69UZj5k6tbkxCLyWlpZiMpk0Qw3zg0ymIbZzZyMRhddee23xa1/78isA1gPgK6/82n7nC4Dr6uoaBSDx9a9//b3Ik36uhEpphcjYoZBU6XSaqxmj2+vt7W284oorCkT7d6FD+EpnZ+dEpdRRWmtT8P13kslkflgPjRo1aiTlC09Gnn/kzl171t91110XXn/99QaALFu27EjeuXt1LNE03oTB0wAu+dHy5fcmYomLgyDod5rOu2H+/LeJSDo7Oyc6xvfLQdjmnDti2bLlGyq5wuNEZDzPi+/zEFQ6nY7uWLr0hMZY4qYNb2w8x9noiJ/8dMX2pUt//CBz9L0FCxaYulfuvPPOifGGpjsc40IGRpvIwrfR1qU//knXhHFjb+3p6ZGOjg4hIvFqbhv4wZIfvh2PxU5hkVkR0WkAngcAY8x5DU3NrRCH0JgXAcCF5hj48dHWmhaO0AwAnZ2dLcVS8MjIkc2nhsbCGLtXEU1vbGw8s1QqulArGBNSDS5uyZJlp4N5dcz3xxaLBTjn+pRSpzc2N50+MJCbSERXiwhNmDBhdBDa//I97+TQhDCV8k6AGuOJxJREIp56d9v2Sel0+pu1eCCqp6eHACAy7qeFfB7MTqKKmV03pTHRBdZa7u/vz0cmuB8AwtAE5XJZrDEBbBVG/f35b/m+d+rAwAAXivkfUc5Nyw3wpFx+4KvOOTLGwEa2fk5UYMo/9n1/7O7du3oqpeKZJqhMKxYK3y4UCs6E4ZduvfXWo4mIc4XC9Z7vnZzL5bhSLt1lwuAkE8qppVLh6Xwu5yBy1eLFd8xMp9OcyWS0SqfTDgDee6+3u1Qub2LnENrw/BrOm401n4msJWPsYzfffPNWALDOirWGrLXKGMMAYKy5KAgDrgRBLiiVUgvTC/em0zcMlIvFJ4IgYGstrDEKADZu3HhaZKNPlkol4Yi/u2jRopcWLVrUb4zdbsIQNjK+iCQAwJrob4JKwEFQybu+KL1o0aL+RYtueDusVL5vjNHOObE2vAgAenp6SAGQTCajlyxZUrE2yhpjyITh2alUahQrdYqIfKxUKpE1wb/UvWZDA2MMwjCEMSYSEbLWTrHGKGvMdnR05FMpUSJCzukR1kZVemOp5vWTiKCKhaJUgnLqn2655dHv3JJaY2zYRUQ6MvblV1+dviWVSjVG1kwwJlTGmG3Hn3l8vh62AbxVKpUiYwwZGx4LABs2bKjmmp6enmrfYuWBfD4X+p7XXLH2E6YczvQ8D8Vi4U2l1GP12G9MVaHIWgrDENlsVhkTesaEsNbUEk0HiAjGFGFMCGtCRLWgEEWmwTknYRhE1toTAPo8Aec654oDuYFMGAaXZ7NJFwSBH4ahssbAGiv141FtpypkrUHtmwaAGTNmVG800+k018LohhtvXPj7WCx+XmTM34vIFGvjcFGUSS9eXAYQq+pjobSCsVYgrJLJpLvxxoU5AOOstUebMBxz55137qklsYIxBkoRjKkm1sDaHIuQc5HniNoQ8jvM3OCc66uvA0CLFy/OL1z47X5S4ZHG2kkirun222/PAcDChQuP0Z7nGWvEWvNePXp6B1QN7Fz0QKlYnG2CMElEeu/evZFT6hcAsGPHDgEAa60oRWJNKETkVefMOlI0jdmNdJG77ZprrlnU3NwclUqlNlKaTEiwUcQAEJRKLxnlhfF4zHehmXv70ruuqgtxww03NARBPLFnz5t5InLXLljwlFKYwS4aVbHmO9ddd92tke+3WBt92zE7rbU2xvzuoEqhHhyKxeIq7XkDvueNUtpDUKk8vWLFildruHVVyIUxrYmstTFrrarBcBkzX87MIKW+6Zy7cGBgQBKJxNGhMQDEmdAKACxfvnzzvHnz/tWPeVcyR1fOmz//U8KyERDPRtGJLJXXs9nsRQDIMC9xpdIcrb0mZncTM/+dRFFTRGq8r3wUi8XnYr7/GwCUTqfd0B5D2tvb9T333LPXRlGnMSZfqVT6mPlHALBmzRq1L5SH28vlSsla2ysiuVoeejoIgnnOuYCdg6e9yYro6EKhsNqE4Q4CaVur5drb23WxWLw+n8v9IggC8bSekUjEL47FYn/NzNMia3fXoqxesWzZ68aYS8Iw2OKcg+d5x2qi8dYalEulx10UXbZ06dKwXt0PU+AJAYSvfOUrY5RS7v777x84kGLu3LkJY0yzUso88MAD+aGlzJw5c2Z4njdTax0XkVe6urqemDt37ula6+NF5LWurq4NQ9uHuXPnngXgLIAbnZO9WutXyuXyq9lslgFIne8X5lw38oh4cD5BjhGRSJF+9Wf3ruge2qocVtv7x5T6qcNqjQ+qsN9/ZESnhrvMqRn/QB4HM+xc6+Pqs6spvbPTx/btDrUi8hDr5EClqvBsw/jxGySbzbr6XFtbG6cP4FUzglqzpnr7ORwNADR3rZ1OEU1jdk1K6zKsea0w/1ObDt2x1i68YytfuVg8fSVVwhvN/DM3DfbvPR0yjGIf3SMbgJEre0YHHq4R5m+qxuajEW+oXmCW8wA4FBPMt1ee0TX0sn5f2E62M1IpZfSIR2JcmI2mhh6/a8Ptvtm9vJykHfvuv9qx34PVRzGSWYVs0lVW/uGLgHeeiHtUigNvSjG3Fwonw0mSWsZOQKXcCgDoGffB0PU6X7rW/8UW8e55ueCvfOm22L0vTtsf2xmNVLdXu1KiD9U7mYze78YJwMi714/Rd6/7AgDoFeu+6z+42/l3v3jV0Aue4Z8ka8JGyTOWeUufWofGET/DmImLuG/HAm/lHx5Sih4wxE8gecbAcLdGaN0t6GkXdECqatKwXTBEgI4OQmsrDVo43eZqnq82ecvWN+t4NIvgvlSOe1+iSlhC11tHwPY3o1JUgLw0uOcHRrBUt4f0rAidj7VodcRiKD2PmlqAch4SRe8QeI2I+q2v+fngqrPeOSzLVxV8X6g2LnvuyDDmf0KBLmCR89DYfAI1NAEDux6JAp6Ha8/cqn/yQg+AFje9dAxmzXJVnnIYIXnoYVu57rMi+rvwvHOh/epzQhQBJiyD0MPCL5PyXiLi13XE24wf7UZvmEe6+iJxUFo4al0CFE3w4E1mpqkkfBaUOhXCJ8OPj0ZDc1W84sCbAvwz/8MZ99Wi8PE60byZysV/jOaf/b0DH4/psCybzaq6YvruP1wqwtcBaIMfByILEAFKA6QAZwETBiAqAdIPQR5EgYiERKTAEgdhFAijABlB2m8SL1blQQQoVTNUZSNUbCWX9t6NG2YN1NJJpJY/9x14setZlY7FlecU93st/6MO8xBvAQCWPz+bgMsh8leIJyaS0oCzkGgfAohUVUBQrSYhEARghkCqBiACaQ/CDESmH4qeIFCGE2oVvnp6aRD+HW0O2R6f+sqPK+tucws+9TDaMxrZpMOfUgUcWrFXRkOCmSD5LJH6NIAThd1oJBoVkUI1cQwzTAiwGwDwjih6QSn9OEOewdVnb93v/npoikitj2FscRIWfPKtWokmh3eHfLiKAdhPOQBYumEsMHAMlJoCqKMAbobwSIB8kC5BuABFvWDeAd9/E1efveOg83XgnzOGO4Np4o8uq9dz0p9sHKnmncOpBT+Ahj4SBet/gelZc2j+rbsF7e0MGjZP/WX8nx3/AxOvaoffIs4WAAAAAElFTkSuQmCC"};

function icon(name, size) {
  if (LOGO_PNG[name]) {
    return {
      type: "image",
      src: "data:image/png;base64," + LOGO_PNG[name],
      width: size || 24,
      height: size || 24,
      borderRadius: 6
    };
  }
  const conf = ICONS[name] || ["?", "#666666"];
  const fontSize = conf[0].length > 1 ? 11 : 15;
  const logo = LOGO_PATHS[name];
  const inner = logo
    ? "<path transform='translate(2 2) scale(0.917)' d='" + logo + "' fill='" + conf[1] + "'/>"
    : "<text x='13' y='18' font-family='-apple-system,Helvetica' font-size='" + fontSize +
      "' font-weight='800' fill='#FFFFFF' text-anchor='middle'>" + conf[0] + "</text>";
  const svg =
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 26 26'>" +
    (logo ? "" : "<rect width='26' height='26' rx='7' fill='" + conf[1] + "'/>") +
    inner + "</svg>";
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
    const fill = i < v.bars ? v.color : "#CBD5E1";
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
  const detail = (item.detail || "").replace("地区 ", "");
  const displayName = { "Prime Video": "Prime", "HBO Max": "Max" }[item.name] || item.name;
  return {
    type: "stack",
    direction: "column",
    gap: 0,
    children: [
      {
        type: "stack",
        direction: "row",
        alignItems: "center",
        gap: 6,
        height: 21,
        children: [
          icon(item.name, 19),
          { ...text(displayName, 11, TEXT, "bold"), flex: 1 },
          text(detail || "—", 10, (VERDICT[item.status] || VERDICT.fail).color, "bold"),
          signal(item.status)
        ]
      }
    ]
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
        alignItems: "start",
        gap: 3,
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
      { type: "spacer" },
      {
        type: "stack",
        direction: "column",
        alignItems: "center",
        gap: 1,
        width: 64,
        height: 64,
        padding: [8, 0, 8, 0],
        backgroundColor: "#0A9D6C",
        borderRadius: 32,
        children: [
          text(okCount + "/" + items.length, 13, "#FFFFFF", "heavy"),
          text("已解锁", 10, "#FFFFFF", "bold"),
          text(hh + ":" + mm, 10, "#FFFFFF", "bold")
        ]
      }
    ]
  };


  let children;
  if (family === "systemLarge") {
    const ai = items.slice(0, 8);
    const streaming = items.slice(8, 16);
    const glassCard = (title, list) => ({
      type: "stack",
      direction: "column",
      alignItems: "start",
      gap: 4,
      flex: 1,
      padding: 10,
      backgroundColor: "#FFFFFF8C",
      borderRadius: 18,
      borderWidth: 1,
      borderColor: "#FFFFFF",
      children: [
        text(
          title + " · " + list.filter((i) => i.status === "ok").length + "/" + list.length,
          12, TEXT, "bold"
        ),
        ...list.map(signalRow)
      ]
    });
    children = [
      headerRow,
      {
        type: "stack",
        direction: "row",
        gap: 12,
        children: [glassCard("AI 检测", ai), glassCard("流媒体", streaming)]
      },
      { type: "spacer" }
    ];
  } else {
    children = [headerRow, ...items.map(signalRow)];
  }

  return {
    type: "widget",
    backgroundColor: "#DBEAFE",
    backgroundGradient: {
      type: "linear",
      colors: ["#DBEAFE", "#E0E7FF", "#FCE7F3"],
      stops: [0, 0.52, 1],
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 1, y: 1 }
    },
    padding: 14,
    gap: 8,
    refreshAfter: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    children
  };
}

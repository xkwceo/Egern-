/**
 * 解锁检测 · Egern 小组件
 *
 * 检测当前策略组节点对各服务的解锁状态与识别地区：
 * Netflix / Disney+ / YouTube Premium / HBO Max / TikTok 走流媒体组，
 * ChatGPT 走 AI 组。
 *
 * 环境变量（不填用默认值）：
 * STREAMING_POLICY  流媒体策略组名，默认 Streaming
 * AI_POLICY         AI 策略组名，默认 AiTk
 */

const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
  "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

const TIMEOUT = 9000;

// 颜色（与 Jade 服务器监控同系：浅翡翠绿 × 乳白）
const BG = "#83BFA5";
const CARD = "#EAF4EE";
const TEXT = "#245B43";
const SUBTEXT = "#527C66";
const OK = "#16875D";
const WARN = "#B68A32";
const BAD = "#D45E57";
const UNKNOWN = "#7A8B81";

const STATUS = {
  ok: { label: "已解锁", color: OK, bg: "#CDE8D8" },
  partial: { label: "部分解锁", color: WARN, bg: "#F4E8CA" },
  no: { label: "未解锁", color: BAD, bg: "#F5DDDA" },
  fail: { label: "检测失败", color: UNKNOWN, bg: "#E2E8E4" }
};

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

// ---------- 出口信息（流媒体组） ----------
async function exitInfo(ctx, policy) {
  try {
    const resp = await get(ctx, "https://www.cloudflare.com/cdn-cgi/trace", policy);
    const t = await bodyText(resp);
    const loc = (t.match(/^loc=([A-Z]{2})/m) || [])[1] || "";
    const ip = (t.match(/^ip=([0-9.]+)/m) || [])[1] || "";
    const masked = ip ? ip.split(".").slice(0, 2).join(".") + ".*.*" : "";
    return [loc, masked].filter(Boolean).join(" · ");
  } catch (_) {
    return "";
  }
}

// ---------- 渲染 ----------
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

function badge(status) {
  const s = STATUS[status] || STATUS.fail;
  return {
    type: "stack",
    direction: "row",
    alignItems: "center",
    padding: [3, 8],
    backgroundColor: s.bg,
    borderRadius: 20,
    children: [text(s.label, 11, s.color, "bold")]
  };
}

function card(item) {
  const s = STATUS[item.status] || STATUS.fail;
  return {
    type: "stack",
    direction: "column",
    gap: 4,
    flex: 1,
    padding: 10,
    backgroundColor: CARD,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: "#B9D9C7",
    children: [
      {
        type: "stack",
        direction: "row",
        alignItems: "center",
        gap: 5,
        flex: 1,
        children: [
          { ...text(item.name, 14, TEXT, "bold"), flex: 1 },
          badge(item.status)
        ]
      },
      text(item.detail || "—", 11, s.color, "medium")
    ]
  };
}

function row(items) {
  return {
    type: "stack",
    direction: "row",
    alignItems: "center",
    gap: 8,
    children: items.map(card)
  };
}

export default async function (ctx) {
  const streamingPolicy =
    (ctx.env && ctx.env.STREAMING_POLICY) || "Streaming";
  const aiPolicy = (ctx.env && ctx.env.AI_POLICY) || "AiTk";

  const [items, exit] = await Promise.all([
    Promise.all([
      checkNetflix(ctx, streamingPolicy),
      checkDisney(ctx, streamingPolicy),
      checkYouTube(ctx, streamingPolicy),
      checkMax(ctx, streamingPolicy),
      checkTikTok(ctx, streamingPolicy),
      checkChatGPT(ctx, aiPolicy)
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
    gap: 5,
    flex: 1,
    children: [
      { ...text("解锁检测", 16, "#FFFFFF", "bold"), flex: 1 },
      text(okCount + "/6 已解锁 · " + hh + ":" + mm, 11, "#EAF4EE", "medium")
    ]
  };

  const subRow = text(
    streamingPolicy + " / " + aiPolicy + (exit ? " · 出口 " + exit : ""),
    11,
    "#DDEEE3",
    "medium"
  );

  let children;
  if (family === "systemSmall") {
    children = [
      headerRow,
      subRow,
      ...items.map((item) => {
        const s = STATUS[item.status] || STATUS.fail;
        return {
          type: "stack",
          direction: "row",
          alignItems: "center",
          gap: 5,
          flex: 1,
          children: [
            { ...text(item.name, 12, "#FFFFFF", "bold"), flex: 1 },
            text(s.label, 11, s.bg, "bold")
          ]
        };
      })
    ];
  } else {
    children = [
      headerRow,
      subRow,
      row(items.slice(0, 2)),
      row(items.slice(2, 4)),
      row(items.slice(4, 6))
    ];
  }

  return {
    type: "widget",
    backgroundColor: BG,
    padding: 14,
    gap: 8,
    refreshAfter: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    children
  };
}

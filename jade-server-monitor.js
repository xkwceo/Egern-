/**
 * JADE NETWORK MONITOR V3
 * 大号组件版 · 浅翡翠绿 × 乳白玻璃拟态
 * 四服务器 2×2 整齐四宫格
 *
 * 布局：
 * 四张卡片等宽
 * 百分比左对齐
 * 进度条左对齐
 * 右上角剩余天数加大
 * 已用 / 剩余流量左右对齐
 *
 * 环境变量：
 * SERVER_1_NAME / SERVER_1_URL
 * SERVER_2_NAME / SERVER_2_URL
 * SERVER_3_NAME / SERVER_3_URL
 * SERVER_4_NAME / SERVER_4_URL
 *
 * 可选：
 * SUBSCRIPTION_USER_AGENT
 */

// =====================================
// 基础颜色
// =====================================

const BG = "#83BFA5";
const CARD = "#E0F0E7";
const TRACK = "#B8D5C5";

const TEXT = "#245B43";
const SUBTEXT = "#527C66";
const REMAIN = "#16875D";

const COLOR_NORMAL = "#16875D";
const COLOR_WARN = "#B68A32";
const COLOR_DANGER = "#D45E57";

// =====================================
// 刷新与缓存
// =====================================

const CACHE_TIME = 30 * 60 * 1000;
const COOLDOWN_TIME = 5 * 60 * 1000;
const REQUEST_TIMEOUT = 15000;

const STORAGE_PREFIX = "JADE_NETWORK_V3_";

// =====================================
// User-Agent
// =====================================

const USER_AGENTS = [
  "clash.meta",
  "Clash",
  "v2rayN",
  "Surge",
  "Egern",
  "Mozilla/5.0"
];

function getUserAgents(ctx) {
  const list = [];
  const custom = ctx.env.SUBSCRIPTION_USER_AGENT || "";

  if (custom.trim()) {
    list.push(custom.trim());
  }

  for (const ua of USER_AGENTS) {
    if (!list.includes(ua)) {
      list.push(ua);
    }
  }

  return list;
}

// =====================================
// 使用率颜色
// =====================================

function getColor(percent) {
  if (percent >= 85) return COLOR_DANGER;
  if (percent >= 70) return COLOR_WARN;
  return COLOR_NORMAL;
}

// =====================================
// 流量格式
// =====================================

function formatGB(bytes) {
  const value = bytes / (1024 * 1024 * 1024);
  return value.toFixed(2).replace(/\.?0+$/, "") + " GB";
}

// =====================================
// 剩余天数
// =====================================

function getDays(expire) {
  if (!expire || expire <= 0) return "—";

  const diff = expire * 1000 - Date.now();

  if (diff <= 0) return "已过期";
  if (diff < 86400000) return "今天到期";

  const days = Math.ceil(diff / 86400000);

  return days + "天";
}

function getDaysColor(daysText) {
  if (
    daysText === "已过期" ||
    daysText === "今天到期"
  ) {
    return COLOR_DANGER;
  }

  const match = daysText.match(/^(\d+)天$/);

  if (!match) return COLOR_NORMAL;

  const days = Number(match[1]);

  if (days <= 7) return COLOR_DANGER;
  if (days <= 14) return COLOR_WARN;

  return COLOR_NORMAL;
}

function getDaysBackground(color) {
  if (color === COLOR_DANGER) return "#F5DDDA";
  if (color === COLOR_WARN) return "#F4E8CA";
  return "#CDE8D8";
}

// =====================================
// 持久化缓存
// =====================================

function readCache(ctx, index, url) {
  try {
    if (!ctx.storage) return null;

    const saved = ctx.storage.getJSON(
      STORAGE_PREFIX + index
    );

    if (!saved || saved.url !== url) return null;

    return saved;
  } catch (_) {
    return null;
  }
}

function writeCache(ctx, index, data) {
  try {
    if (!ctx.storage) return;

    ctx.storage.setJSON(
      STORAGE_PREFIX + index,
      data
    );
  } catch (_) {}
}

// =====================================
// 解析字段
// =====================================

function parseFields(source) {
  const data = {};

  if (!source) return data;

  const regex =
    /([a-zA-Z][a-zA-Z0-9_-]*)\s*[:=]\s*["']?(\d+)["']?/g;

  let match;

  while ((match = regex.exec(String(source))) !== null) {
    const key = match[1].toLowerCase();
    const value = Number(match[2]);

    if (Number.isFinite(value)) {
      data[key] = value;
    }
  }

  return data;
}

// =====================================
// 解析订阅流量信息
// =====================================

function parseUserInfo(header, body) {
  const headerData = parseFields(header);
  const bodyData = parseFields(body);

  const data = {
    ...bodyData,
    ...headerData
  };

  if (data.upload === undefined && data.up !== undefined) {
    data.upload = data.up;
  }

  if (data.download === undefined && data.down !== undefined) {
    data.download = data.down;
  }

  if (data.total === undefined && data.limit !== undefined) {
    data.total = data.limit;
  }

  if (data.expire === undefined && data.expiration !== undefined) {
    data.expire = data.expiration;
  }

  if (
    data.upload === undefined ||
    data.download === undefined ||
    data.total === undefined
  ) {
    throw new Error("订阅信息格式不完整");
  }

  if (
    !Number.isFinite(data.upload) ||
    !Number.isFinite(data.download) ||
    !Number.isFinite(data.total)
  ) {
    throw new Error("流量数据无效");
  }

  data.expire = data.expire || 0;

  return data;
}

// =====================================
// 响应头读取
// =====================================

function getSubscriptionHeader(response) {
  try {
    return (
      response.headers.get("subscription-userinfo") ||
      response.headers.get("x-subscription-userinfo") ||
      ""
    );
  } catch (_) {
    return "";
  }
}

// =====================================
// 构造服务数据
// =====================================

function buildService(name, info) {
  const upload = info.upload;
  const download = info.download;
  const total = info.total;
  const expire = info.expire || 0;

  const used = upload + download;
  const unlimited = total <= 0;

  const remaining = unlimited
    ? 0
    : Math.max(total - used, 0);

  const percent = unlimited
    ? 0
    : Math.min((used / total) * 100, 100);

  return {
    name,
    upload,
    download,
    total,
    used,
    remaining,
    percent,
    expire,
    unlimited,
    days: getDays(expire)
  };
}

// =====================================
// 缓存数据显示
// =====================================

function cachedService(name, saved, retryAt) {
  if (!saved || !saved.data) return null;

  const service = buildService(name, saved.data);

  service.stale = true;
  service.retryAt = retryAt || 0;

  return service;
}

// =====================================
// 获取单个服务
// =====================================

async function fetchService(ctx, index) {
  const name =
    ctx.env["SERVER_" + index + "_NAME"] ||
    "服务 " + index;

  const url = ctx.env["SERVER_" + index + "_URL"];

  if (!url || !/^https?:\/\//i.test(url)) {
    return {
      name,
      error: "请配置订阅链接"
    };
  }

  const now = Date.now();
  const saved = readCache(ctx, index, url);

  if (saved && saved.cooldownUntil > now) {
    const cached = cachedService(
      name,
      saved,
      saved.cooldownUntil
    );

    if (cached) return cached;

    return {
      name,
      error: "请求频繁，请稍后重试",
      retryAt: saved.cooldownUntil
    };
  }

  const userAgents = getUserAgents(ctx);

  let lastError = "获取失败";
  let lastParseError = "";
  let hit429 = false;

  for (const ua of userAgents) {
    try {
      const response = await ctx.http.get(url, {
        timeout: REQUEST_TIMEOUT,
        redirect: "follow",
        headers: {
          "User-Agent": ua,
          "Accept": "*/*",
          "Cache-Control": "no-cache"
        }
      });

      if (response.status === 429) {
        hit429 = true;
        lastError = "HTTP 429";
        break;
      }

      if (
        response.status < 200 ||
        response.status >= 400
      ) {
        lastError = "HTTP " + response.status;

        if (
          response.status === 401 ||
          response.status === 403
        ) {
          continue;
        }

        break;
      }

      const header = getSubscriptionHeader(response);

      let body = "";

      try {
        body = await response.text();
      } catch (_) {}

      let info;

      try {
        info = parseUserInfo(header, body);
      } catch (error) {
        lastParseError = error.message;
        lastError = error.message;
        continue;
      }

      const data = {
        upload: info.upload,
        download: info.download,
        total: info.total,
        expire: info.expire || 0
      };

      writeCache(ctx, index, {
        url,
        fetchedAt: Date.now(),
        cooldownUntil: 0,
        data
      });

      return buildService(name, data);

    } catch (error) {
      lastError = error.message || "请求失败";
      break;
    }
  }

  const retryAt = Date.now() + COOLDOWN_TIME;

  writeCache(ctx, index, {
    url,
    fetchedAt: saved ? saved.fetchedAt : 0,
    cooldownUntil: retryAt,
    data: saved ? saved.data : null
  });

  const cached = cachedService(
    name,
    saved,
    retryAt
  );

  if (cached) return cached;

  if (hit429) {
    return {
      name,
      error: "请求频繁，请稍后重试",
      retryAt
    };
  }

  return {
    name,
    error: lastParseError || lastError,
    retryAt
  };
}

// =====================================
// 创建文本
// =====================================

function text(value, size, color, weight) {
  return {
    type: "text",
    text: String(value),
    font: {
      size,
      weight: weight || "semibold"
    },
    textColor: color,
    minScale: 0.7,
    maxLines: 1
  };
}

// =====================================
// 日历图标
// =====================================

function createCalendarIcon(color) {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'>` +
    `<rect x='3.5' y='5' width='17' height='16' rx='3' fill='none' stroke='${color}' stroke-width='1.8'/>` +
    `<path d='M7.5 3.5v4M16.5 3.5v4M4 9.5h16' fill='none' stroke='${color}' stroke-width='1.8' stroke-linecap='round'/>` +
    `<path d='M8 13h2M14 13h2M8 17h2' stroke='${color}' stroke-width='1.6' stroke-linecap='round'/>` +
    `</svg>`;

  return {
    type: "image",
    src: "data:image/svg+xml," + encodeURIComponent(svg),
    width: 15,
    height: 15
  };
}

// =====================================
// 左对齐容器
// =====================================

function leftAligned(item) {
  return {
    type: "stack",
    direction: "row",
    alignItems: "center",
    gap: 0,
    flex: 1,
    children: [
      item,
      {
        type: "spacer"
      }
    ]
  };
}

// =====================================
// 横向进度条
// =====================================

function createProgressBar(percent, color, unlimited) {
  const width = 240;
  const height = 18;
  const barHeight = 14;

  const value = Math.max(
    0,
    Math.min(Number(percent) || 0, 100)
  );

  const fill = unlimited
    ? width
    : width * value / 100;

  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${width} ${height}'>` +
    `<rect x='0' y='2' width='${width}' height='${barHeight}' rx='7' fill='${TRACK}'/>` +
    `<rect x='0' y='2' width='${fill}' height='${barHeight}' rx='7' fill='${color}'/>` +
    `</svg>`;

  return {
    type: "image",
    src: "data:image/svg+xml," + encodeURIComponent(svg),
    width: 150,
    height: 12
  };
}

// =====================================
// 流量信息行
// =====================================

function dataRow(label, value, color) {
  return {
    type: "stack",
    direction: "row",
    alignItems: "center",
    gap: 3,
    flex: 1,
    children: [
      text(label, 13, SUBTEXT, "semibold"),
      {
        type: "spacer"
      },
      text(value, 13, color, "bold")
    ]
  };
}

// =====================================
// 服务卡片
// =====================================

function createCard(service) {
  if (service.error) {
    return {
      type: "stack",
      direction: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: 10,
      flex: 1,
      padding: 12,
      backgroundColor: CARD,
      borderRadius: 17,
      borderWidth: 1,
      borderColor: "#B9D9C7",
      children: [
        text(service.name, 16, TEXT, "bold"),
        text(
          service.error.includes("频繁")
            ? "请求受限"
            : "获取失败",
          14,
          COLOR_DANGER
        ),
        text(service.error, 11, SUBTEXT, "medium")
      ]
    };
  }

  const color = getColor(service.percent);
  const daysColor = getDaysColor(service.days);
  const dayBackground = getDaysBackground(daysColor);

  return {
    type: "stack",
    direction: "column",
    alignItems: "center",
    gap: 10,
    flex: 1,
    padding: 12,
    backgroundColor: CARD,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: "#B9D9C7",

    children: [

      // 服务器名称 + 剩余天数
      {
        type: "stack",
        direction: "row",
        alignItems: "center",
        gap: 5,
        flex: 1,
        children: [
          {
            ...text(service.name, 16, TEXT, "bold"),
            flex: 1
          },

          // 右上角放大的天数徽章
          {
            type: "stack",
            direction: "row",
            alignItems: "center",
            gap: 5,
            padding: [6, 10],
            backgroundColor: dayBackground,
            borderRadius: 20,
            children: [
              createCalendarIcon(daysColor),
              text(service.days, 14, daysColor, "bold")
            ]
          }
        ]
      },

      // 百分比左对齐
      leftAligned(
        text(
          service.unlimited
            ? "∞"
            : Math.round(service.percent) + "%",
          27,
          color,
          "bold"
        )
      ),

      // 进度条左对齐
      leftAligned(
        createProgressBar(
          service.percent,
          color,
          service.unlimited
        )
      ),

      // 已用流量
      dataRow(
        "已用流量",
        formatGB(service.used),
        color
      ),

      // 剩余流量
      dataRow(
        "剩余流量",
        service.unlimited
          ? "不限量"
          : formatGB(service.remaining),
        REMAIN
      )
    ]
  };
}

// =====================================
// 主程序
// =====================================

export default async function(ctx) {

  const services = await Promise.all([
    fetchService(ctx, 1),
    fetchService(ctx, 2),
    fetchService(ctx, 3),
    fetchService(ctx, 4)
  ]);

  const cards = services.map(createCard);

  // 第一排
  const row1 = {
    type: "stack",
    direction: "row",
    alignItems: "center",
    gap: 10,
    children: [
      cards[0],
      cards[1]
    ]
  };

  // 第二排
  const row2 = {
    type: "stack",
    direction: "row",
    alignItems: "center",
    gap: 10,
    children: [
      cards[2],
      cards[3]
    ]
  };

  const now = Date.now();

  let nextRefresh = now + CACHE_TIME;

  for (const service of services) {
    if (
      service.retryAt &&
      service.retryAt > now &&
      service.retryAt < nextRefresh
    ) {
      nextRefresh = service.retryAt;
    }
  }

  return {
    type: "widget",
    backgroundColor: BG,
    padding: 16,
    gap: 10,
    refreshAfter: new Date(nextRefresh).toISOString(),

    children: [
      row1,
      row2
    ]
  };
}

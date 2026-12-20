// プロバイダー: DeepL API（BYOK・DeepL に送信）
(function (global) {
  "use strict";
  if (global.SJT_DEEPL) return;

  const C = global.SJT_CONFIG;
  const LLM = global.SJT_LLM;
  const { ApiError, requestWithRetry, readErrorDetail } = global.SJT_HTTP;

  function httpError(status, detail) {
    const suffix = detail ? `: ${detail}` : "";
    if (status === 401 || status === 403) {
      return new ApiError("AUTH", `DeepL の APIキーが無効か、権限がありません（HTTP ${status}${suffix}）。`, { status, fatal: true });
    }
    if (status === 456) {
      return new ApiError("QUOTA", "DeepL の利用上限（文字数の割り当て）に達しました。", { status, fatal: true });
    }
    if (status === 429 || status === 529) {
      return new ApiError("RATE_LIMIT", `DeepL へのリクエストが多すぎます（HTTP ${status}）。しばらく待ってから再実行してください。`, { status });
    }
    if (status === 413) return new ApiError("TOO_LARGE", "DeepL へのリクエストが大きすぎます。", { status });
    if (status >= 500) return new ApiError("SERVER", `DeepL のサーバーエラーです（HTTP ${status}${suffix}）。`, { status });
    return new ApiError("HTTP", `DeepL HTTP ${status}${suffix}`, { status });
  }

  function targetCode(targetLang) {
    const info = C.TARGET_LANGS[targetLang] || C.TARGET_LANGS[C.DEFAULT_TARGET_LANG];
    return info.deepl;
  }

  // params: { texts, format: "plain"|"markup", targetLang, apiKey, beforeAttempt }
  // format が markup のときは XML タグ処理を使う（<c> の中身は翻訳させない）
  async function translate({ texts, format, targetLang, apiKey, beforeAttempt }) {
    const attemptChars = texts.reduce((sum, t) => sum + t.length, 0);
    const body = { text: texts, target_lang: targetCode(targetLang), show_billed_characters: true };
    if (format === "markup") {
      body.tag_handling = "xml";
      body.ignore_tags = ["c"];
    }
    const payload = JSON.stringify(body);

    const { res, gate } = await requestWithRetry(
      String(apiKey || "").trim().endsWith(":fx") ? C.ENDPOINTS.deeplFree : C.ENDPOINTS.deeplPro,
      (g) => {
        const key = String((g && g.apiKey) || apiKey || "").trim();
        return {
          method: "POST",
          headers: { Authorization: "DeepL-Auth-Key " + key, "Content-Type": "application/json" },
          body: payload
        };
      },
      { beforeAttempt: beforeAttempt ? () => beforeAttempt(attemptChars) : null }
    );

    try {
      if (!res.ok) {
        if (gate) {
          if (res.status === 429 || res.status === 529 || res.status >= 500) await gate.onSent({ apiCalls: 1 });
          else await gate.onAbort();
        }
        throw httpError(res.status, await readErrorDetail(res));
      }

      let data;
      try {
        data = await res.json();
      } catch {
        if (gate) await gate.onSent({ apiCalls: 1 });
        throw new ApiError("BAD_RESPONSE", "DeepL の応答が JSON ではありませんでした。");
      }
      const list = data && Array.isArray(data.translations) ? data.translations : null;
      if (!list || list.length !== texts.length) {
        if (gate) await gate.onSent({ apiCalls: 1 });
        throw new ApiError("BAD_RESPONSE", "DeepL の応答の形式が想定と異なります。");
      }

      let billedChars = 0;
      const translations = list.map((item, i) => {
        if (item && Number.isFinite(item.billed_characters)) billedChars += item.billed_characters;
        const text = item && typeof item.text === "string" ? item.text : null;
        return text && text.trim() && !LLM.isAbnormalLength(text, texts[i]) ? text : null;
      });
      if (gate) await gate.onSent({ apiCalls: 1, billedChars });
      return {
        translations,
        usage: { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 },
        apiCalls: 1,
        billedChars
      };
    } finally {
      if (gate) await gate.onAbort();
    }
  }

  // --- プロバイダー契約（SJT_PROVIDERS）---

  // ctx: { settings, blocked, hasPermission }
  async function checkAvailability({ settings, blocked = false, hasPermission = null } = {}) {
    const ST = global.SJT_SETTINGS;
    if (!settings) return { status: "unavailable" };
    if (blocked) return { status: "blocked" };
    if (!ST.apiKeyFor(settings, "deepl")) return { status: "needs_key" };
    if (!ST.hasConsent(settings, "deepl")) return { status: "needs_consent" };
    const granted = hasPermission === null ? await ST.hasPermission("deepl", settings) : hasPermission;
    return { status: granted ? "available" : "needs_permission" };
  }

  global.SJT_PROVIDERS.register({
    id: "deepl",
    capabilities: C.PROVIDERS.deepl,
    checkAvailability,
    translate: (req) =>
      translate({ texts: req.texts, format: req.format, targetLang: req.targetLang, apiKey: req.apiKey, beforeAttempt: req.beforeAttempt }),
    cacheNamespace: (req) => ["deepl", "v2", targetCode(req.targetLang), req.format].join("|")
  });

  global.SJT_DEEPL = Object.freeze({ translate, targetCode });
})(globalThis);

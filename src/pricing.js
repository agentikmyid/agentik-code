export const CACHE_DISCOUNT_RATE = 0.5;

// Tarif riil paket AGENTIK per 1 juta token dalam Rupiah (IDR):
// - Gemini 4 Token Mode: berbasis paket Builder (Rp 333/1M) & Powerhouse (Rp 300/1M untuk neon-thinking),
//   bobot Output 4x, dan Prompt Prefix Cache -50% (cacheEligible: true).
// - Bundle USD (DeepSeek & GLM): tarif 1:1 Vibi dikali kurs paket Rp 2.000/$1 USD, tanpa diskon cache lokal.
export const MODEL_PRICING_IDR = Object.freeze({
  "gemini-4-hydrogen": { inputPer1M: 333, outputPer1M: 1333, cacheEligible: true },
  "gemini-4-hydrogen-thinking": { inputPer1M: 667, outputPer1M: 2667, cacheEligible: true },
  "gemini-4-neon": { inputPer1M: 1333, outputPer1M: 5333, cacheEligible: true },
  "gemini-4-neon-thinking": { inputPer1M: 1500, outputPer1M: 6000, cacheEligible: true },
  "deepseek-v4.1-flash": { inputPer1M: 10000, outputPer1M: 40000, cacheEligible: false },
  "glm-5.3-flash": { inputPer1M: 4000, outputPer1M: 14000, cacheEligible: false },
  "glm-5.3-flashx": { inputPer1M: 10000, outputPer1M: 35000, cacheEligible: false },
  "glm-5.3": { inputPer1M: 40000, outputPer1M: 140000, cacheEligible: false },
});

const DEFAULT_PRICING_IDR = Object.freeze({ inputPer1M: 333, outputPer1M: 1333, cacheEligible: true });

export function getModelPricingIdr(model, customPricing = null) {
  const key = String(model || "").trim().toLowerCase();
  if (customPricing && typeof customPricing === "object") {
    const direct = customPricing[model] || customPricing[key];
    if (direct && Number.isFinite(Number(direct.inputPer1M)) && Number.isFinite(Number(direct.outputPer1M))) {
      return {
        inputPer1M: Math.max(0, Number(direct.inputPer1M)),
        outputPer1M: Math.max(0, Number(direct.outputPer1M)),
        cacheEligible: direct.cacheEligible !== false,
      };
    }
  }
  if (MODEL_PRICING_IDR[key]) return MODEL_PRICING_IDR[key];
  if (/neon.*thinking/.test(key)) return MODEL_PRICING_IDR["gemini-4-neon-thinking"];
  if (/neon|pro/.test(key)) return MODEL_PRICING_IDR["gemini-4-neon"];
  if (/hydrogen.*thinking/.test(key)) return MODEL_PRICING_IDR["gemini-4-hydrogen-thinking"];
  if (/deepseek/.test(key)) return MODEL_PRICING_IDR["deepseek-v4.1-flash"];
  if (/glm-5\.3-flashx/.test(key)) return MODEL_PRICING_IDR["glm-5.3-flashx"];
  if (/glm-5\.3-flash/.test(key)) return MODEL_PRICING_IDR["glm-5.3-flash"];
  if (/glm/.test(key)) return MODEL_PRICING_IDR["glm-5.3"];
  return DEFAULT_PRICING_IDR;
}

export function estimateSessionCostIdr(usage = {}, model = "gemini-4-hydrogen", opts = {}) {
  const prompt = Math.max(0, Number(usage?.prompt ?? usage?.prompt_tokens ?? 0) || 0);
  const completion = Math.max(0, Number(usage?.completion ?? usage?.completion_tokens ?? 0) || 0);
  const rawCached = Math.max(
    0,
    Number(
      usage?.cached ??
        usage?.prompt_tokens_details?.cached_tokens ??
        usage?.cache_read_input_tokens ??
        0
    ) || 0
  );
  const pricing = getModelPricingIdr(model, opts.customPricing);
  const cacheEligible = pricing.cacheEligible !== false;
  const cached = cacheEligible ? Math.min(prompt, rawCached) : 0;
  const uncachedPrompt = Math.max(0, prompt - cached);

  const cacheDiscount = !cacheEligible
    ? 0
    : Number.isFinite(Number(opts.cacheDiscount))
      ? Math.min(0.95, Math.max(0, Number(opts.cacheDiscount)))
      : CACHE_DISCOUNT_RATE;

  const uncachedInputIdr = (uncachedPrompt / 1_000_000) * pricing.inputPer1M;
  const cachedInputIdr = (cached / 1_000_000) * pricing.inputPer1M * (1 - cacheDiscount);
  const inputIdr = uncachedInputIdr + cachedInputIdr;
  const outputIdr = (completion / 1_000_000) * pricing.outputPer1M;
  const totalIdr = inputIdr + outputIdr;
  const savedIdr = (cached / 1_000_000) * pricing.inputPer1M * cacheDiscount;
  const withoutCacheIdr = totalIdr + savedIdr;

  return {
    model: String(model || ""),
    pricing,
    cacheDiscount,
    prompt,
    completion,
    cached,
    inputIdr,
    outputIdr,
    totalIdr,
    savedIdr,
    withoutCacheIdr,
  };
}

function formatThousandsDot(intVal) {
  return String(Math.max(0, Math.round(intVal))).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

export function formatIdr(amount, opts = {}) {
  const val = Math.max(0, Number(amount) || 0);
  if (val === 0) return "Rp0";
  if (val < 1) {
    if (opts.precise) {
      return `Rp${val.toFixed(2).replace(".", ",")}`;
    }
    return "<Rp1";
  }
  return `Rp${formatThousandsDot(val)}`;
}

export function formatTokenSummary(usage = {}, model = "gemini-4-hydrogen", opts = {}) {
  const prompt = Math.max(0, Number(usage?.prompt) || 0);
  const completion = Math.max(0, Number(usage?.completion) || 0);
  const total = Math.max(0, Number(usage?.total) || prompt + completion);
  const cached = Math.max(0, Number(usage?.cached) || 0);
  const cost = estimateSessionCostIdr({ prompt, completion, cached }, model, opts);
  const discountPct = Math.round(cost.cacheDiscount * 100);
  const cachedNote = cached > 0 ? `, cached=${cached} (-${discountPct}%)` : "";
  const costNote = ` | Est. biaya: ~${formatIdr(cost.totalIdr)}${cost.savedIdr > 0 ? ` (hemat cache ~${formatIdr(cost.savedIdr)})` : ""}`;
  return `Pemakaian token sesi: prompt=${prompt}, completion=${completion}, total=${total}${cachedNote}${costNote}`;
}
